"""Driver-facing booking API. Reservations are confirmed but never auto-activated."""
from typing import Literal
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from fog.services.user_charging_service import book, cancel_request, get_request, recent_requests

router = APIRouter(prefix='/api/v1/charging-requests', tags=['Driver charging requests'])


class DriverBookingRequest(BaseModel):
    request_id: str = Field(min_length=8, max_length=100)
    vehicle_id: str = Field(min_length=1, max_length=80)
    connector_type: Literal['ALL', 'AC', 'DC'] = 'ALL'
    required_power_kw: float = Field(default=22.0, gt=0, le=500)


@router.post('')
def create_user_booking(request: DriverBookingRequest):
    return book(request)


@router.get('/recent')
def list_recent_user_bookings(limit: int = 20):
    return {'requests': recent_requests(min(max(limit, 1), 40))}


@router.get('/{request_id}')
def get_user_booking(request_id: str):
    result = get_request(request_id)
    if not result:
        raise HTTPException(status_code=404, detail='Demande introuvable')
    return result


@router.post('/{request_id}/cancel')
def cancel_user_booking(request_id: str):
    try:
        result = cancel_request(request_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not result:
        raise HTTPException(status_code=404, detail='Demande introuvable')
    return result
