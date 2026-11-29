"""Step 51: user reservation is real, compatible, idempotent, and NOT ACTIVE."""
import sqlite3
from types import SimpleNamespace

import pytest

import fog.database as db
import fog.repositories.reservation_repository as rr
import fog.services.user_charging_service as svc
from fog.api.user_charging import DriverBookingRequest


@pytest.fixture
def configured_db(tmp_path, monkeypatch):
    path = tmp_path / 'fog_a.db'
    monkeypatch.setattr(db, 'DB_PATH', path)
    monkeypatch.setattr(db, 'DATA_DIR', tmp_path)
    monkeypatch.setattr(rr, 'DB_PATH', path)
    monkeypatch.setattr(svc, 'DB_PATH', path)
    db.init_db()
    with sqlite3.connect(path) as con:
        con.execute("INSERT INTO stations (station_id, longitude, latitude, fog_id) VALUES ('S1', 113, 22, 'fog-a')")
        con.executemany('''INSERT INTO piles(pile_id, station_id, power_kw, pile_type, status, is_reservable)
            VALUES (?, 'S1', ?, ?, 'AVAILABLE', 1)''', [('AC1', 22.0, 'AC'), ('DC1', 50.0, 'DC')])
    return path


def booking(request_id='booking-0001', connector='DC', power=50):
    return DriverBookingRequest(request_id=request_id, vehicle_id='ev-test', connector_type=connector,
                                required_power_kw=power)


def test_local_dc_only_confirms_reservation(configured_db):
    result = svc.book(booking())
    assert result['origin_fog'] == 'fog-a'
    assert result['destination_fog'] == 'fog-a'
    assert result['status'] == 'CONFIRMED'
    assert result['pile_ids'] == ['DC1']
    assert 'LOCAL_CHECK' in [e['stage'] for e in result['trace']]
    with sqlite3.connect(configured_db) as con:
        assert con.execute("SELECT status FROM piles WHERE pile_id='DC1'").fetchone()[0] == 'AVAILABLE'
        assert con.execute("SELECT status FROM reservations WHERE pile_id='DC1'").fetchone()[0] == 'CONFIRMED'
    # unique client ID: no second reservation
    assert svc.book(booking())['hold_id'] == result['hold_id']
    assert len(svc.recent_requests()) == 1


def test_local_cancel_releases_capacity(configured_db):
    result = svc.book(booking())
    cancelled = svc.cancel_request(result['request_id'])
    assert cancelled['status'] == 'CANCELLED'
    assert svc.cancel_request(result['request_id'])['status'] == 'CANCELLED'
    second = svc.book(booking('booking-0002'))
    assert second['status'] == 'CONFIRMED' and second['pile_ids'] == ['DC1']


def test_only_exact_compatible_capacity_counts(configured_db, monkeypatch):
    # 120 kW DC cannot be served by a 50 kW DC, despite total power > 120.
    monkeypatch.setattr(svc, 'send_help_request_to_peers', lambda request: {
        'status': 'NO_PROPOSALS', 'trace': [{'stage':'HELP_REQUEST', 'result':'SENT'}],
        'hold': None, 'selected_proposal': None,
    })
    result = svc.book(booking('booking-0003', 'DC', 120))
    assert result['status'] == 'UNAVAILABLE'
    assert result['destination_fog'] is None
    assert 'LOCAL_UNAVAILABLE' in [e['stage'] for e in result['trace']]


def test_remote_fallback_and_cancel(configured_db, monkeypatch):
    seen = []
    def fake_peers(request):
        assert request.connector_type == 'DC' and request.min_power_kw == 120
        return {
            'trace': [{'stage':'HELP_REQUEST', 'result':'SENT'},
                      {'stage':'PROPOSAL', 'result':'PROPOSAL'},
                      {'stage':'HOLD_GRANTED', 'result':'HOLD'}],
            'hold': {'hold_id':'hold-at-c', 'pile_ids':['C-DC-120']},
            'selected_proposal': {'proposer_fog':'fog-c'},
        }
    class FakeResponse:
        def __init__(self, status): self.status = status
        def raise_for_status(self): pass
        def json(self): return {'status':self.status}
    def fake_post(url, *, json, timeout):
        seen.append((url, json))
        assert timeout == 5.0
        if url.endswith('/confirm'): return FakeResponse('CONFIRMED')
        if url.endswith('/cancel'): return FakeResponse('CANCELLED')
        raise AssertionError(url)
    monkeypatch.setattr(svc, 'send_help_request_to_peers', fake_peers)
    monkeypatch.setattr(svc.httpx, 'post', fake_post)
    result = svc.book(booking('booking-0004', 'DC', 120))
    assert result['status'] == 'CONFIRMED'
    assert result['destination_fog'] == 'fog-c'
    assert result['hold_id'] == 'hold-at-c'
    assert seen[0][0].endswith('/api/v1/reservations/confirm')
    assert not any('activate' in url for url, _ in seen)
    assert svc.book(booking('booking-0004', 'DC', 120))['hold_id'] == 'hold-at-c'
    assert len(seen) == 1  # repeated booking does NOT contact remote again
    assert svc.cancel_request('booking-0004')['status'] == 'CANCELLED'
    assert seen[-1][0].endswith('/api/v1/reservations/cancel')


def test_remote_timeout_stays_unknown(configured_db, monkeypatch):
    monkeypatch.setattr(svc, 'send_help_request_to_peers', lambda req: {
        'hold': {'hold_id': 'maybe-remote', 'pile_ids':['C-DC-120']},
        'selected_proposal': {'proposer_fog':'fog-c'}, 'trace': [],
    })
    import httpx
    def timeout(*args, **kwargs): raise httpx.ReadTimeout('network delay')
    monkeypatch.setattr(svc.httpx, 'post', timeout)
    result = svc.book(booking('booking-0005', 'DC', 120))
    assert result['status'] == 'UNKNOWN'
    assert result['destination_fog'] == 'fog-c'
    assert svc.book(booking('booking-0005', 'DC', 120))['status'] == 'UNKNOWN'


def test_network_outage_is_not_falsely_reported_as_no_capacity(configured_db, monkeypatch):
    monkeypatch.setattr(svc, 'send_help_request_to_peers', lambda req: {
        'status': 'PEERS_UNREACHABLE', 'hold': None, 'selected_proposal': None,
        'trace': [{'stage': 'PEER_ERROR', 'from_fog': 'fog-a', 'to_fog': 'fog-b', 'result': 'ERROR'}],
    })
    result = svc.book(booking('booking-offline', 'AC', 120))
    assert result['status'] == 'NETWORK_UNAVAILABLE'
    assert result['destination_fog'] is None
    assert result['hold_id'] is None
    assert 'NETWORK_UNAVAILABLE' in [event['stage'] for event in result['trace']]
    assert svc.book(booking('booking-offline', 'AC', 120))['status'] == 'NETWORK_UNAVAILABLE'


def test_partial_network_outage_makes_no_claim_about_missing_peer(configured_db, monkeypatch):
    monkeypatch.setattr(svc, 'send_help_request_to_peers', lambda req: {
        'status': 'PARTIAL_NETWORK_UNAVAILABLE', 'hold': None, 'selected_proposal': None,
        'trace': [{'stage':'DECLINED', 'result':'DECLINED'},
                  {'stage':'PEER_ERROR', 'result':'ERROR'}],
    })
    result = svc.book(booking('booking-offline-partial', 'AC', 120))
    assert result['status'] == 'NETWORK_UNAVAILABLE'
    assert result['hold_id'] is None
