import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BatteryCharging, BrainCircuit, MapPin, PlugZap, Search, WifiOff } from 'lucide-react';
import type { DriverLocation, FogCapacity, FogId, Station, TerritoryForecast, UserPreferences } from '../types';
import { PRESET_LOCATIONS, rankFogStations } from '../services/recommendationEngine';
import { FogDataService, type ChargingBooking } from '../services/api';

const FOGS: FogId[] = ['fog-a', 'fog-b', 'fog-c'];
const names: Record<FogId, string> = { 'fog-a': 'Fog A · Centre', 'fog-b': 'Fog B · Est', 'fog-c': 'Fog C · Ouest' };
const fmt = (value: number) => Math.round(value).toLocaleString('fr-FR');

interface Props {
  stations: Station[];
  stationDataLive: Record<FogId, boolean>;
  capacities: Record<FogId, FogCapacity>;
  forecasts: Record<FogId, TerritoryForecast>;
  loading: boolean;
  refreshData: () => void;
}

/** Réservations réelles par API du Fog d’origine, sans démarrage de recharge. */
export const UserDashboard: React.FC<Props> = ({ stations, stationDataLive, capacities, forecasts, loading, refreshData }) => {
  const [fogId, setFogId] = useState<FogId>('fog-a');
  const [location, setLocation] = useState<DriverLocation>(PRESET_LOCATIONS[0]);
  const [connector, setConnector] = useState<UserPreferences['vehicleType']>('ALL');
  const [minPowerKw, setMinPowerKw] = useState(0);
  const [maxDistanceKm, setMaxDistanceKm] = useState(25);
  const [vehicleId, setVehicleId] = useState(() => `ev-${crypto.randomUUID().slice(0,8)}`);
  const [booking, setBooking] = useState<ChargingBooking | null>(null);
  const [bookingFog, setBookingFog] = useState<FogId | null>(null);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const requestInFlight = useRef(false);

  useEffect(() => {
    const saved = window.localStorage.getItem('multi-fog-last-booking');
    if (!saved) return;
    try {
      const data = JSON.parse(saved) as { fog: FogId; requestId: string };
      if (!FOGS.includes(data.fog) || !data.requestId) return;
      setBookingFog(data.fog);
      FogDataService.findChargingBooking(data.fog, data.requestId)
        .then(setBooking)
        .catch(() => setBookingError('Ancienne demande : état non récupéré. Vérifier le Fog avant de réserver à nouveau.'));
    } catch { /* value from previous interface */ }
  }, []);

  const reserve = async () => {
    if (!capacities[fogId]?.isOnline || requestInFlight.current || (booking && ['PENDING','UNKNOWN','CONFIRMED'].includes(booking.status))) return;
    if (!window.confirm(`Réserver une borne ${connector === 'ALL' ? 'AC ou DC' : connector === 'AC_SLOW' ? 'AC' : 'DC'} (au moins ${minPowerKw || 7} kW) chez ${names[fogId]} ? Cette action modifie réellement SQLite.`)) return;
    const requestId = crypto.randomUUID();
    requestInFlight.current = true;
    setBookingBusy(true);
    setBookingError(null);
    setBookingFog(fogId);
    window.localStorage.setItem('multi-fog-last-booking', JSON.stringify({ fog: fogId, requestId }));
    try {
      const result = await FogDataService.createChargingBooking(fogId, {
        request_id: requestId, vehicle_id: vehicleId.trim(),
        connector_type: connector === 'AC_SLOW' ? 'AC' : connector === 'DC_FAST' ? 'DC' : 'ALL',
        required_power_kw: minPowerKw || 7,
      });
      setBooking(result);
      refreshData();
    } catch (cause) {
      setBookingError(`Réponse incertaine : ${String(cause)}. Ne refais pas une nouvelle demande avant de consulter son état.`);
    } finally { requestInFlight.current = false; setBookingBusy(false); }
  };

  const lookup = async () => {
    const saved = window.localStorage.getItem('multi-fog-last-booking');
    if (!saved) return;
    setBookingBusy(true);
    try {
      const data = JSON.parse(saved) as { fog: FogId; requestId: string };
      setBookingFog(data.fog);
      setBooking(await FogDataService.findChargingBooking(data.fog, data.requestId));
      setBookingError(null);
    } catch (cause) { setBookingError(`État non confirmé : ${String(cause)}`); }
    finally { setBookingBusy(false); }
  };

  const cancel = async () => {
    if (!booking || !bookingFog || bookingBusy || !window.confirm('Annuler la réservation confirmée dans SQLite ?')) return;
    setBookingBusy(true);
    try {
      setBooking(await FogDataService.cancelChargingBooking(bookingFog, booking.request_id));
      setBookingError(null);
      refreshData();
    } catch (cause) { setBookingError(`Annulation non confirmée : ${String(cause)}. Consulte son statut avant toute action.`); }
    finally { setBookingBusy(false); }
  };


  const forecast = forecasts[fogId];
  const capacity = capacities[fogId];
  const fogOnline = capacity?.isOnline === true;
  const stationAvailable = stationDataLive[fogId];
  const preferences = useMemo<UserPreferences>(() => ({
    vehicleType: connector, minPowerKw, maxDistanceKm, selectedFog: fogId, onlyAvailable: true,
  }), [connector, minPowerKw, maxDistanceKm, fogId]);
  const recommendations = useMemo(() => rankFogStations(
    fogId, stations, location, forecast,
    { travelTime: 0.45, predictedOccupancy: 0.35, waitingTime: 0.20 }, preferences,
  ).slice(0, 5), [fogId, stations, location, forecast, preferences]);

  return (
    <div className="space-y-6 animate-fadeIn">
      <section className="rounded-3xl bg-slate-900 px-6 py-7 sm:px-8 text-white">
        <p className="text-cyan-300 text-xs uppercase font-bold tracking-widest">Espace conducteur · Données de simulation UrbanEV</p>
        <h2 className="text-2xl sm:text-3xl font-bold mt-2">Trouver une borne disponible</h2>
        <p className="text-slate-300 text-sm mt-2 max-w-2xl">Disponibilités actuelles depuis les SQLite des Fog. Prévisions d’occupation du territoire calculées par Chronos-2 avec l’historique PostgreSQL.</p>
      </section>

      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5" aria-label="Recherche de stations">
        <div className="flex items-center gap-2"><Search className="w-5 h-5 text-cyan-700"/><h3 className="font-bold text-lg">Ma recherche</h3></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <label className="block text-sm font-medium text-slate-700 sm:col-span-2">Position de départ
            <select aria-label="Position de départ" className="mt-1.5 w-full border border-slate-300 rounded-xl p-2.5 bg-white" value={location.label} onChange={e => {
              const next = PRESET_LOCATIONS.find(p => p.label === e.target.value);
              if (next) setLocation(next);
            }}>
              {PRESET_LOCATIONS.map(p => <option key={p.label} value={p.label}>{p.label}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium text-slate-700">Territoire
            <select aria-label="Territoire" className="mt-1.5 w-full border border-slate-300 rounded-xl p-2.5 bg-white" value={fogId} onChange={e => setFogId(e.target.value as FogId)}>
              {FOGS.map(id => <option key={id} value={id}>{names[id]}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium text-slate-700">Connecteur
            <select aria-label="Connecteur" className="mt-1.5 w-full border border-slate-300 rounded-xl p-2.5 bg-white" value={connector} onChange={e => setConnector(e.target.value as UserPreferences['vehicleType'])}>
              <option value="ALL">Tous</option><option value="AC_SLOW">AC disponible</option><option value="DC_FAST">DC disponible</option>
            </select>
          </label>
          <label className="block text-sm font-medium text-slate-700">Distance maximale
            <select aria-label="Distance maximale" className="mt-1.5 w-full border border-slate-300 rounded-xl p-2.5 bg-white" value={maxDistanceKm} onChange={e => setMaxDistanceKm(Number(e.target.value))}>
              {[10, 25, 50, 100].map(n => <option key={n} value={n}>{n} km</option>)}
            </select>
          </label>
        </div>
        <label className="flex flex-wrap items-center gap-3 text-sm font-medium text-slate-700">Puissance minimale de la borne libre
          <select aria-label="Puissance minimale" className="border border-slate-300 rounded-xl p-2 bg-white" value={minPowerKw} onChange={e => setMinPowerKw(Number(e.target.value))}>
            {[0, 7, 11, 22, 50, 120].map(n => <option key={n} value={n}>{n === 0 ? 'Sans minimum' : `${n} kW`}</option>)}
          </select>
        </label>
      </section>

      <section className="grid grid-cols-1 md:grid-cols-3 gap-4" aria-label="Prévision d'occupation territoriale">
        <div className="md:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex items-center gap-2"><BrainCircuit className="w-5 h-5 text-cyan-700"/><h3 className="font-bold">Chronos-2 · Prévision du territoire</h3></div>
          <p className="text-xs text-slate-500 mt-1">{names[fogId]} · occupation de l'ensemble des bornes au prochain tick, pas d'une station particulière</p>
          {forecast?.isLive ? (
            <>
              <div className="grid grid-cols-3 gap-3 mt-5">
                {([['Q10', forecast.forecastBusyQ10], ['Q50', forecast.forecastBusyQ50], ['Q90', forecast.forecastBusyQ90]] as const).map(([label, value]) => (
                  <div key={label} className={`rounded-xl p-3 ${label === 'Q50' ? 'bg-cyan-50 border border-cyan-200' : 'bg-slate-50'}`}>
                    <div className="text-xs font-bold text-slate-500">{label}{label === 'Q50' ? ' · médiane' : ''}</div>
                    <div className="text-xl sm:text-2xl font-black text-slate-900 mt-1 tabular-nums">{fmt(value)}</div>
                    <div className="text-xs text-slate-500">bornes occupées</div>
                  </div>
                ))}
              </div>
              <p className="text-sm text-slate-700 mt-4">Occupation médiane prévue : <strong>{forecast.expectedOccupancyPercent.toFixed(2)} %</strong> du territoire.</p>
              <p className="text-xs text-slate-500 mt-1">Basée sur {forecast.historyPoints ?? forecast.history?.length ?? '—'} ticks de l'exécution en cours (PostgreSQL). Q10 et Q90 représentent les bornes basse et haute de la distribution prédite, pas une garantie.</p>
            </>
          ) : (
            <div className="mt-5 rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
              <strong>Prévision indisponible.</strong> {forecast?.reason === 'insufficient_history'
                ? 'Il faut 12 ticks consécutifs historisés pour lancer Chronos-2.'
                : 'Vérifier la passerelle Cloud, PostgreSQL et Chronos-2.'}
              <span className="block mt-1">Aucune valeur de prévision artificielle n'est affichée.</span>
            </div>
          )}
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex items-center gap-2"><BatteryCharging className="w-5 h-5 text-emerald-700"/><h3 className="font-bold">État actuel</h3></div>
          <p className="text-xs text-slate-500 mt-1">Source : API SQLite du {names[fogId]}</p>
          {capacity?.isOnline && stationAvailable ? (
            <div className="mt-5 space-y-4">
              <div><div className="text-3xl font-black text-emerald-700 tabular-nums">{fmt(capacity.available_piles)}</div><div className="text-sm text-slate-600">bornes disponibles sur {fmt(capacity.total_piles)}</div></div>
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${Math.max(0, Math.min(100, (capacity.available_piles / (capacity.total_piles || 1)) * 100))}%` }}/></div>
              <p className="text-xs text-slate-500">{fmt(capacity.occupied_piles)} occupées · capacité du territoire entier</p>
            </div>
          ) : <div className="mt-5 flex gap-2 text-sm text-amber-900"><WifiOff className="w-5 h-5 shrink-0"/>Capacités non confirmées : vérifie l’API de ce Fog.</div>}
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6" aria-label="Stations recommandées">
        <div className="flex items-start justify-between flex-wrap gap-2">
          <div><div className="flex items-center gap-2"><PlugZap className="w-5 h-5 text-emerald-700"/><h3 className="font-bold text-lg">Stations recommandées</h3></div><p className="text-xs text-slate-500 mt-1">Classement indicatif calculé dans React à partir des données du Fog sélectionné. Aucune réservation déclenchée.</p></div>
          <span className="text-xs bg-slate-100 text-slate-700 font-bold rounded-lg px-3 py-2">{recommendations.length} résultat(s) affiché(s)</span>
        </div>
        {!stationAvailable && <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-900">Les stations de ce Fog ne sont pas accessibles. Aucune disponibilité statique de remplacement.</div>}
        {stationAvailable && recommendations.length === 0 && <p className="mt-4 text-sm text-slate-600 rounded-xl bg-slate-50 p-4">Aucune station disponible ne correspond aux filtres. Essaie une autre zone ou une distance plus grande.</p>}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 mt-4">
          {recommendations.map(rec => {
            const s = rec.station;
            const power = connector === 'DC_FAST' ? s.maxAvailableDcKw : connector === 'AC_SLOW' ? s.maxAvailableAcKw : s.maxAvailablePowerKw;
            return <article key={`${s.fogId}-${s.id}`} className="border border-slate-200 rounded-xl p-4 flex flex-col gap-2">
              <div className="flex justify-between items-start gap-3"><div><p className="text-xs font-bold text-cyan-700">#{rec.rank} · {names[s.fogId]}</p><h4 className="font-bold text-slate-900 mt-1">{s.name}</h4></div><span className="px-2 py-1 text-xs rounded-lg bg-emerald-50 text-emerald-800 font-bold whitespace-nowrap">{s.availablePiles} libre(s)</span></div>
              <div className="flex flex-wrap gap-3 text-xs text-slate-600"><span className="flex items-center gap-1"><MapPin className="w-3.5 h-3.5"/>{rec.distanceKm.toFixed(1)} km à vol d'oiseau</span><span>{s.availableAcPiles ?? '—'} AC libres</span><span>{s.availableDcPiles ?? '—'} DC libres</span>{power !== undefined && <span>Max libre : {power} kW</span>}</div>
            </article>;
          })}
        </div>
        <p className="text-xs text-slate-500 mt-4">Données de simulation : ce résultat ne réserve pas de borne, ne calcule pas un itinéraire routier et ne garantit pas qu'une borne restera libre.</p>
        {loading && <p className="text-xs text-cyan-700 mt-2">Actualisation des données…</p>}
      </section>

      <section aria-label="Réserver une borne" className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
        <div><h3 className="font-bold text-lg">Réservation de recharge · simulation réelle</h3>
          <p className="text-sm text-slate-600 mt-1">La demande est adressée à <strong>{names[fogId]}</strong>. Ce Fog cherche une borne compatible dans sa SQLite ; seulement s'il n'en trouve pas, il contacte directement les autres Fog. Le classement ci-dessus ne réserve pas une station précise.</p>
        </div>
        <div className="grid sm:grid-cols-2 gap-3 items-end">
          <label className="text-sm font-medium text-slate-700">Identifiant de véhicule simulé
            <input className="block mt-1 border border-slate-300 p-2.5 rounded-xl w-full" value={vehicleId}
              maxLength={80} onChange={e => setVehicleId(e.target.value)} disabled={bookingBusy}/>
          </label>
          <div className="text-sm text-slate-600">Connecteur demandé : <strong>{connector === 'AC_SLOW' ? 'AC' : connector === 'DC_FAST' ? 'DC' : 'AC ou DC'}</strong> · puissance minimale : <strong>{minPowerKw || 7} kW</strong></div>
        </div>
        {!fogOnline && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{names[fogId]} est injoignable : aucune nouvelle réservation depuis ce Fog. Choisis un Fog en ligne ou attends le retour du réseau. Une demande CONFIRMED existante doit être vérifiée avant une nouvelle tentative.</p>}
        <button type="button" onClick={() => void reserve()}
          disabled={bookingBusy || !fogOnline || !stationAvailable || !vehicleId.trim() || Boolean(booking && ['PENDING','UNKNOWN','CONFIRMED'].includes(booking.status)) || Boolean(bookingError && !booking)}
          className="rounded-xl bg-cyan-700 text-white px-4 py-2.5 font-bold disabled:opacity-40">
          {bookingBusy ? 'Traitement…' : 'Réserver une borne compatible'}
        </button>
        <p className="text-xs text-amber-900">Cette action crée une réservation CONFIRMED (borne bloquée) mais ne démarre pas la recharge : ACTIVATE est une étape distincte. Il s'agit de bornes simulées, pas d'une réservation publique.</p>
        {bookingError && <div role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">{bookingError}<button type="button" className="underline font-semibold ml-2" onClick={() => void lookup()} disabled={bookingBusy}>Vérifier la demande</button></div>}
        {booking && <div role="status" className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-sm space-y-2">
          <p><strong>Statut : {booking.status}</strong> · origine : {booking.origin_fog} {booking.destination_fog && `· destination : ${booking.destination_fog}`}</p>
          <p>Demande : <code>{booking.request_id}</code> {booking.hold_id && <>· réservation : <code>{booking.hold_id}</code></>}</p>
          {booking.pile_ids.length > 0 && <p>Borne attribuée : {booking.pile_ids.join(', ')}</p>}
          {booking.status === 'UNKNOWN' && <p className="text-amber-900">Statut incertain : ne soumets pas une deuxième réservation avant réconciliation.</p>}
          {booking.status === 'UNAVAILABLE' && <p>Aucune borne compatible proposée par les Fog consultés.</p>}
          {booking.status === 'NETWORK_UNAVAILABLE' && <p className="text-amber-900">Aucune réservation créée : au moins un Fog voisin n’a pas pu être interrogé. La disponibilité globale est inconnue. Une nouvelle demande ne sera pertinente qu’après le retour du réseau.</p>}
          {booking.status === 'CONFIRMED' && <p className="text-emerald-800">Réservation confirmée ; recharge non démarrée. Elle bloque la borne jusqu'à annulation ou activation par le système.</p>}
          <div className="flex gap-3 flex-wrap">
            <button type="button" onClick={() => void lookup()} disabled={bookingBusy} className="px-3 py-1.5 border rounded-lg font-semibold">Actualiser le statut</button>
            {(booking.status === 'CONFIRMED' || (booking.status === 'UNKNOWN' && booking.hold_id)) && <button type="button" onClick={() => void cancel()} disabled={bookingBusy} className="px-3 py-1.5 bg-slate-900 text-white rounded-lg font-semibold">Annuler la réservation</button>}
          </div>
          {booking.trace.length > 0 && <details><summary className="font-semibold cursor-pointer">Échanges réels de cette demande ({booking.trace.length})</summary><div className="mt-2 space-y-1">
            {booking.trace.map((event, i) => <p key={i} className="text-xs font-mono">{event.from_fog || '—'} → {event.to_fog || '—'} : {event.stage} ({event.result})</p>)}
          </div></details>}
        </div>}
      </section>
    </div>
  );
};
