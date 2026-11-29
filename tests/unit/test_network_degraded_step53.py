"""Offline-only checks for peer failover; no Docker or remote LAN required."""
from types import SimpleNamespace

import httpx

from fog.services import peer_communication_service as peers


class FakeResponse:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


def _request():
    return SimpleNamespace(
        request_id="offline-demo-001", required_piles=1, required_power_kw=22.0,
        model_dump=lambda: {"request_id": "offline-demo-001", "required_piles": 1,
                            "required_power_kw": 22.0},
    )


def test_unreachable_b_falls_back_to_c(monkeypatch):
    monkeypatch.setattr(peers, 'FOG_ID', 'fog-a')
    monkeypatch.setattr(peers, 'FOG_URLS', {
        'fog-a': 'http://a', 'fog-b': 'http://b', 'fog-c': 'http://c'
    })
    calls = []

    def fake_post(url, *, json, timeout):
        calls.append(url)
        if url.startswith('http://b'):
            raise httpx.ConnectError('peer b disconnected')
        if url.endswith('/help-requests'):
            return FakeResponse({'status':'PROPOSAL', 'proposer_fog':'fog-c',
                                 'available_piles': 10, 'available_power_kw': 84.0})
        if url.endswith('/hold'):
            return FakeResponse({'status':'HOLD', 'hold_id':'hold-c', 'pile_ids':['pile-c']})
        raise AssertionError(url)

    monkeypatch.setattr(peers.httpx, 'post', fake_post)
    result = peers.send_help_request_to_peers(_request())
    assert result['status'] == 'HOLD_GRANTED'
    assert result['selected_proposal']['proposer_fog'] == 'fog-c'
    assert any(event['stage'] == 'PEER_ERROR' and event['to_fog'] == 'fog-b'
               for event in result['trace'])
    assert 'http://c/api/v1/reservations/hold' in calls


def test_all_peers_unreachable_is_explicit(monkeypatch):
    monkeypatch.setattr(peers, 'FOG_ID', 'fog-a')
    monkeypatch.setattr(peers, 'FOG_URLS', {
        'fog-a': 'http://a', 'fog-b': 'http://b', 'fog-c': 'http://c'
    })

    def disconnected(url, *, json, timeout):
        raise httpx.ConnectError('test offline')

    monkeypatch.setattr(peers.httpx, 'post', disconnected)
    result = peers.send_help_request_to_peers(_request())
    assert result['status'] == 'PEERS_UNREACHABLE'
    assert result['hold'] is None
    assert len(result['errors']) == 2
    assert len([event for event in result['trace'] if event['stage'] == 'PEER_ERROR']) == 2


def test_partial_peer_response_cannot_prove_global_unavailability(monkeypatch):
    monkeypatch.setattr(peers, 'FOG_ID', 'fog-a')
    monkeypatch.setattr(peers, 'FOG_URLS', {
        'fog-a': 'http://a', 'fog-b': 'http://b', 'fog-c': 'http://c'
    })

    def fake_post(url, *, json, timeout):
        if url.startswith('http://b'):
            return FakeResponse({'status':'DECLINED', 'proposer_fog':'fog-b',
                                 'available_piles': 0, 'available_power_kw': 0.0})
        raise httpx.ConnectError('peer c offline')

    monkeypatch.setattr(peers.httpx, 'post', fake_post)
    result = peers.send_help_request_to_peers(_request())
    assert result['status'] == 'PARTIAL_NETWORK_UNAVAILABLE'
    assert result['hold'] is None
