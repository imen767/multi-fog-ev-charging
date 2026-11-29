"""Driver booking coordinated by the ORIGIN Fog, never by React or Cloud.

User request only confirms a reservation; it does NOT activate a charging session.
Ambiguous remote outcomes are kept UNKNOWN and must not be retried automatically.
"""
import json
import sqlite3
from contextlib import contextmanager

import httpx

from fog.settings import DB_PATH, FOG_ID
from fog.services.reservation_service import (
    create_temporary_hold, confirm_temporary_hold, cancel_temporary_hold,
)
from fog.services.peer_communication_service import FOG_URLS, send_help_request_to_peers
from shared.schemas import HelpRequest, HoldRequest


@contextmanager
def _connection():
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.close()


def _record(row) -> dict:
    record = dict(row)
    record['pile_ids'] = json.loads(record.pop('pile_ids_json'))
    record['trace'] = json.loads(record.pop('trace_json'))
    record['origin_fog'] = FOG_ID
    return record


def get_request(request_id: str) -> dict | None:
    with _connection() as db:
        row = db.execute('SELECT * FROM user_charging_requests WHERE request_id=?', (request_id,)).fetchone()
        return _record(row) if row else None


def recent_requests(limit: int = 20) -> list[dict]:
    with _connection() as db:
        rows = db.execute('SELECT * FROM user_charging_requests ORDER BY created_at DESC, rowid DESC LIMIT ?', (limit,)).fetchall()
        return [_record(row) for row in rows]


def _claim(request) -> bool:
    # UNIQUE request_id and transactional insert protect against concurrent double clicks.
    with _connection() as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            db.execute('''INSERT INTO user_charging_requests
                (request_id, vehicle_id, connector_type, required_power_kw, status)
                VALUES (?, ?, ?, ?, 'PENDING')''',
                (request.request_id, request.vehicle_id, request.connector_type, request.required_power_kw))
        except sqlite3.IntegrityError:
            return False
        return True


def _save(request_id: str, *, status: str, destination_fog: str | None,
          hold_id: str | None, pile_ids: list[str], trace: list[dict]):
    with _connection() as db:
        db.execute('''UPDATE user_charging_requests
            SET status=?, destination_fog=?, hold_id=?, pile_ids_json=?, trace_json=?,
                updated_at=CURRENT_TIMESTAMP WHERE request_id=?''',
            (status, destination_fog, hold_id, json.dumps(pile_ids), json.dumps(trace), request_id))
    return get_request(request_id)


def book(request) -> dict:
    if not _claim(request):
        # Never allocate a second pile or contact a second peer for a repeated request_id.
        return get_request(request.request_id)

    trace = []
    destination = None
    hold_id = None
    pile_ids = []
    try:
        hold_request = HoldRequest(
            request_id=request.request_id, origin_fog=FOG_ID, required_piles=1,
            required_power_kw=request.required_power_kw,
            min_power_kw=request.required_power_kw,
            connector_type=request.connector_type,
        )
        trace.append({'stage': 'LOCAL_CHECK', 'from_fog': FOG_ID, 'to_fog': FOG_ID,
                      'result': 'CHECKING', 'connector_type': request.connector_type})
        local_hold = create_temporary_hold(hold_request)
        if local_hold:
            destination = FOG_ID
            hold_id = local_hold['hold_id']
            pile_ids = local_hold['pile_ids']
            trace.append({'stage': 'HOLD_GRANTED', 'from_fog': FOG_ID, 'to_fog': FOG_ID,
                          'result': 'HOLD', 'hold_id': hold_id})
            confirmed = confirm_temporary_hold(hold_id)
            if not confirmed:
                cancel_temporary_hold(hold_id)
                trace.append({'stage': 'CONFIRM_FAILED', 'from_fog': FOG_ID, 'to_fog': FOG_ID,
                              'result': 'FAILED'})
                return _save(request.request_id, status='UNKNOWN', destination_fog=destination,
                             hold_id=hold_id, pile_ids=pile_ids, trace=trace)
            trace.append({'stage': 'CONFIRMED', 'from_fog': FOG_ID, 'to_fog': FOG_ID,
                          'result': 'CONFIRMED', 'hold_id': hold_id})
            return _save(request.request_id, status='CONFIRMED', destination_fog=destination,
                         hold_id=hold_id, pile_ids=pile_ids, trace=trace)

        trace.append({'stage': 'LOCAL_UNAVAILABLE', 'from_fog': FOG_ID, 'to_fog': FOG_ID,
                      'result': 'UNAVAILABLE'})
        peer_result = send_help_request_to_peers(HelpRequest(
            request_id=request.request_id, origin_fog=FOG_ID, required_piles=1,
            required_power_kw=request.required_power_kw,
            min_power_kw=request.required_power_kw, connector_type=request.connector_type,
        ))
        trace.extend(peer_result.get('trace', []))
        peer_hold = peer_result.get('hold') or {}
        peer = peer_result.get('selected_proposal') or {}
        destination = peer.get('proposer_fog')
        hold_id = peer_hold.get('hold_id')
        pile_ids = peer_hold.get('pile_ids') or []
        if not destination or not hold_id:
            # Aucune reservation n'a ete creee. Distinguer panne reseau et manque
            # confirme de bornes; ne jamais deduire la disponibilite d'un Fog muet.
            peer_status = peer_result.get('status')
            network_unavailable = peer_status in ('PEERS_UNREACHABLE', 'PARTIAL_NETWORK_UNAVAILABLE')
            if network_unavailable:
                trace.append({'stage': 'NETWORK_UNAVAILABLE', 'from_fog': FOG_ID,
                              'to_fog': None, 'result': 'PEER_CONNECTIVITY_FAILURE'})
            return _save(request.request_id,
                         status='NETWORK_UNAVAILABLE' if network_unavailable else 'UNAVAILABLE',
                         destination_fog=None, hold_id=None, pile_ids=[], trace=trace)

        url = FOG_URLS.get(destination)
        if not url or destination == FOG_ID:
            trace.append({'stage': 'PEER_ERROR', 'result': 'INVALID_DESTINATION'})
            return _save(request.request_id, status='UNKNOWN', destination_fog=destination,
                         hold_id=hold_id, pile_ids=pile_ids, trace=trace)

        trace.append({'stage': 'CONFIRM_REQUEST', 'from_fog': FOG_ID, 'to_fog': destination,
                      'result': 'SENT', 'hold_id': hold_id})
        # NO ACTIVATE: the pile is reserved, not yet in use.
        response = httpx.post(f'{url}/api/v1/reservations/confirm',
                              json={'hold_id': hold_id}, timeout=5.0)
        response.raise_for_status()
        if response.json().get('status') != 'CONFIRMED':
            raise ValueError('Peer did not confirm the reservation')
        trace.append({'stage': 'CONFIRMED', 'from_fog': destination, 'to_fog': FOG_ID,
                      'result': 'CONFIRMED', 'hold_id': hold_id})
        return _save(request.request_id, status='CONFIRMED', destination_fog=destination,
                     hold_id=hold_id, pile_ids=pile_ids, trace=trace)
    except (httpx.HTTPError, ValueError, sqlite3.Error) as exc:
        # A remote timeout may happen after the peer committed. Never reallocate.
        trace.append({'stage': 'REQUEST_UNCERTAIN', 'from_fog': FOG_ID,
                      'to_fog': destination, 'result': 'UNKNOWN', 'detail': type(exc).__name__})
        return _save(request.request_id, status='UNKNOWN', destination_fog=destination,
                     hold_id=hold_id, pile_ids=pile_ids, trace=trace)


def cancel_request(request_id: str) -> dict | None:
    record = get_request(request_id)
    if not record:
        return None
    if record['status'] == 'CANCELLED':
        return record
    if record['status'] not in ('CONFIRMED', 'UNKNOWN') or not record['hold_id']:
        raise ValueError('La demande ne peut pas être annulée automatiquement dans cet état')
    destination = record['destination_fog']
    trace = record['trace']
    try:
        if destination == FOG_ID:
            result = cancel_temporary_hold(record['hold_id'])
        else:
            url = FOG_URLS.get(destination)
            if not url:
                raise ValueError('Destinataire inconnu')
            response = httpx.post(f'{url}/api/v1/reservations/cancel',
                                  json={'hold_id': record['hold_id']}, timeout=5.0)
            response.raise_for_status()
            result = response.json()
        if not result or result.get('status') != 'CANCELLED':
            raise ValueError('Annulation non confirmée')
        trace.append({'stage': 'CANCELLED', 'from_fog': destination, 'to_fog': FOG_ID,
                      'result': 'CANCELLED', 'hold_id': record['hold_id']})
        return _save(request_id, status='CANCELLED', destination_fog=destination,
                     hold_id=record['hold_id'], pile_ids=record['pile_ids'], trace=trace)
    except (httpx.HTTPError, ValueError):
        trace.append({'stage': 'CANCEL_UNCERTAIN', 'from_fog': FOG_ID, 'to_fog': destination,
                      'result': 'UNKNOWN'})
        return _save(request_id, status='UNKNOWN', destination_fog=destination,
                     hold_id=record['hold_id'], pile_ids=record['pile_ids'], trace=trace)
