import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, ArrowLeftRight, Database, RefreshCw, Server, SkipForward } from 'lucide-react';
import type { FogCapacity, FogId, SimulatorStatus } from '../types';
import type { ChargingBooking } from '../services/api';
import { FogDataService } from '../services/api';
import { CooperationDemoPanel } from './CooperationDemoPanel';

const FOGS: FogId[] = ['fog-a', 'fog-b', 'fog-c'];
const label = (id: FogId) => `Fog ${id.slice(-1).toUpperCase()}`;
const format = (n: number) => n.toLocaleString('fr-FR');
type DurationChoice = 'individual' | '1' | '2' | '3' | '4';

interface Props {
  capacities: Record<FogId, FogCapacity>;
  refreshData: () => void;
}

/** Commandes réservées à la démonstration administrateur, sans authentification réelle. */
export const AdminDashboard: React.FC<Props> = ({ capacities, refreshData }) => {
  const [status, setStatus] = useState<SimulatorStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedFog, setSelectedFog] = useState<FogId>('fog-b');
  const [arrivals, setArrivals] = useState(10);
  const [durationChoice, setDurationChoice] = useState<DurationChoice>('individual');
  const [userBookings, setUserBookings] = useState<ChargingBooking[]>([]);
  const [missingBookingFogs, setMissingBookingFogs] = useState<FogId[]>([]);
  const [bookingAuditError, setBookingAuditError] = useState<string | null>(null);
  const refreshBookings = useCallback(async () => {
    try { const data = await FogDataService.getRecentBookings(); setUserBookings(data.records); setMissingBookingFogs(data.unavailableFogs); setBookingAuditError(null); }
    catch (cause) { setBookingAuditError(`Journal indisponible : ${String(cause)}`); }
  }, []);
  useEffect(() => {
    void refreshBookings();
    const interval = window.setInterval(() => { void refreshBookings(); }, 12000);
    return () => window.clearInterval(interval);
  }, [refreshBookings]);


  const fetchStatus = useCallback(async () => {
    const next = await FogDataService.getSimulatorStatus();
    setStatus(next);
    return next;
  }, []);

  useEffect(() => {
    let mounted = true;
    const update = async () => {
      if (busy) return;
      try {
        const next = await FogDataService.getSimulatorStatus();
        if (mounted) { setStatus(next); setError(null); }
      } catch (cause) {
        if (mounted) {
          setStatus(null); // Ne pas montrer un tick ancien comme etant confirme.
          setError(`Simulateur principal indisponible : ${String(cause)}`);
        }
      }
    };
    if (!busy) void update();
    const interval = window.setInterval(() => { if (!busy) void update(); }, 8000);
    return () => { mounted = false; window.clearInterval(interval); };
  }, [busy]);

  const refresh = async () => {
    try {
      await fetchStatus();
      setError(null);
    } catch (cause) {
      setStatus(null);
      setError(`Vérification impossible : ${String(cause)}`);
    } finally {
      // Meme en mode degrade, les Fog restes accessibles doivent etre actualises.
      refreshData();
    }
  };

  const run = async (kind: 'inject' | 'step') => {
    if (busy || !status || error || status.history_pending_tick != null || status.is_running || FOGS.some(id => !capacities[id]?.isOnline)) return;
    const durationLabel = durationChoice === 'individual' ? 'durées individuelles de 1 à 4 ticks' : `durée fixe de ${durationChoice} tick(s) par voiture`;
    const description = kind === 'inject' ? `${arrivals} voiture(s) chez ${label(selectedFog)} (${durationLabel}), puis avancer d'un tick` : 'un tick sans nouvelle arrivée';
    if (!window.confirm(`Exécuter ${description} sur les trois Fog PRINCIPAUX ? Cette action modifie les SQLite et l'historique.`)) return;
    setBusy(true);
    try {
      const next = kind === 'inject'
        ? await FogDataService.injectSimulatorTraffic(selectedFog, arrivals, durationChoice === 'individual' ? null : Number(durationChoice))
        : await FogDataService.stepSimulator();
      setStatus(next);
      setError(null);
      refreshData();
    } catch (cause) {
      setError(`Résultat incertain : ${String(cause)}. Vérifie les trois Fog et le tick avant toute nouvelle action.`);
    } finally { setBusy(false); }
  };

  // Capacity responses from /api/v1/piles/capacity include an explicit isOnline flag.
  // Orchestrator snapshots do not necessarily expose it; do not label healthy Fog as offline.
  const effectiveCapacities = capacities;
  const offlineFogs = FOGS.filter(id => !capacities[id]?.isOnline);
  const canRun = status != null && offlineFogs.length === 0 && !busy && !error && status.history_pending_tick == null && !status.is_running;
  const lastRound = status?.last_round;
  const stats = status?.historical_stats;

  return (
    <div className="space-y-7 animate-fadeIn">
      <section className="rounded-3xl bg-slate-900 px-6 py-7 sm:px-8 text-white">
        <p className="text-cyan-300 text-xs uppercase font-bold tracking-widest">Espace administrateur · Sans authentification</p>
        <h2 className="text-2xl sm:text-3xl font-bold mt-2">Supervision & coopération Multi-Fog</h2>
        <p className="text-sm text-slate-300 mt-2 max-w-3xl">Les états du cluster principal et le laboratoire de coopération utilisent des environnements différents. La sélection d'espace ne constitue pas un contrôle d'accès.</p>
      </section>

      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4" aria-label="Capacité des Fog principaux">
        <div className="flex justify-between gap-3 items-center flex-wrap">
          <div><h3 className="font-bold text-lg flex items-center gap-2"><Server className="w-5 h-5 text-indigo-700"/>État des trois Fog principaux</h3><p className="text-xs text-slate-500 mt-1">Capacités lues via les API Fog ; ne pas confondre avec le laboratoire isolé.</p></div>
          <button type="button" onClick={() => void refresh()} disabled={busy} className="inline-flex items-center gap-2 px-3 py-2 border rounded-xl text-sm font-semibold hover:bg-slate-50 disabled:opacity-50"><RefreshCw className="w-4 h-4"/>Actualiser</button>
        </div>
        {offlineFogs.length > 0 && (
          <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <strong>Réseau dégradé : {3 - offlineFogs.length}/3 Fog joignables.</strong>{' '}
            Inaccessibles : {offlineFogs.map(label).join(', ')}. Les données de ces Fog ne sont pas remplacées par des valeurs fictives.
            Les réservations chez les Fog encore joignables restent possibles, mais les ticks globaux sont bloqués
            jusqu’au retour et à la vérification des trois Fog.
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {FOGS.map(id => {
            const cap = effectiveCapacities[id];
            return <div key={id} className="rounded-xl p-4 border border-slate-200 bg-slate-50">
              <div className="flex justify-between items-center gap-2"><strong>{label(id)}</strong><span className={`text-xs font-semibold ${cap?.isOnline ? 'text-emerald-700' : 'text-amber-700'}`}>{cap?.isOnline ? 'API accessible' : 'Hors ligne / injoignable'}</span></div>
              <div className="text-2xl font-black text-slate-900 mt-3">{cap?.isOnline ? format(cap.available_piles) : '—'}</div><p className="text-xs text-slate-500">libres / {cap?.isOnline ? format(cap.total_piles) : '—'} bornes</p>
              <p className="text-xs text-slate-600 mt-2">Occupées : {cap?.isOnline ? format(cap.occupied_piles) : '—'}</p>
            </div>;
          })}
        </div>
      </section>

      <section aria-label="Réservations utilisateur réelles" className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex justify-between gap-3 items-center flex-wrap"><div><h3 className="font-bold text-lg">Demandes utilisateur · trois Fog principaux</h3><p className="text-xs text-slate-500 mt-1">Journal conservé dans la SQLite du Fog d'origine. Les réservations CONFIRMED ne sont pas encore des recharges ACTIVE.</p></div><button type="button" className="text-sm border rounded-lg px-3 py-2" onClick={() => void refreshBookings()}>Actualiser</button></div>
        {bookingAuditError && <p role="alert" className="text-sm text-amber-900">{bookingAuditError}</p>}
        {missingBookingFogs.length > 0 && <p className="text-sm text-amber-900">Journal partiel : {missingBookingFogs.join(', ')} indisponible(s).</p>}
        {userBookings.length === 0 ? <p className="text-sm text-slate-500">Aucune demande enregistrée dans ce journal pour le moment.</p> : <div className="space-y-2">
          {userBookings.map(req => <details key={`${req.origin_fog}-${req.request_id}`} className="rounded-xl border border-slate-200 p-3">
            <summary className="text-sm cursor-pointer"><strong>{req.origin_fog} → {req.destination_fog || 'aucune destination'}</strong> · {req.status} · {req.vehicle_id} · {req.connector_type} {req.required_power_kw} kW</summary>
            <p className="text-xs text-slate-600 my-2">ID demande : {req.request_id} {req.hold_id && `· HOLD : ${req.hold_id}`}</p>
            <div className="space-y-1">{req.trace.map((event,i) => <p key={i} className="font-mono text-xs text-slate-600">{event.from_fog || '—'} → {event.to_fog || '—'} · {event.stage} · {event.result}</p>)}</div>
          </details>)}
        </div>}
      </section>

      <section aria-label="Démonstration de coopération isolée" className="space-y-3">
        <div className="flex items-center gap-2"><ArrowLeftRight className="w-5 h-5 text-cyan-700"/><h3 className="font-bold text-lg">Coopération Fog ↔ Fog</h3><span className="px-2 py-1 rounded-lg text-xs bg-cyan-50 text-cyan-900 border border-cyan-200">Laboratoire isolé</span></div>
        <p className="text-sm text-slate-600">Pour observer facilement HELP_REQUEST, PROPOSAL, HOLD, CONFIRM et ACTIVATE avec de vraies API, sans saturer les 22 138 bornes du projet principal.</p>
        <CooperationDemoPanel />
      </section>

      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4" aria-label="Simulation principale">
        <div className="flex items-center gap-2"><Activity className="w-5 h-5 text-indigo-700"/><h3 className="font-bold text-lg">Simulation principale · 3 Fog</h3></div>
        <p className="text-sm text-slate-600">Les commandes ci-dessous exécutent de vrais rounds sur les SQLite principales et historisent les résultats dans PostgreSQL. À utiliser uniquement pour les tests administrateur.</p>
        <div className="flex flex-wrap items-center gap-3">
          <span className="bg-slate-100 rounded-xl px-3 py-2 text-sm font-bold">Tick confirmé : {status?.tick ?? '— (non vérifiable)'} </span>
          <span className="text-xs text-slate-500">Mode manuel · pas de reset de la simulation principale</span>
        </div>
        {offlineFogs.length > 0 && <p role="status" className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">Simulation suspendue : impossible de garantir PREPARE/SETTLE sur les trois Fog. Ne pas rejouer un tick après un échec réseau sans réconciliation.</p>}
        {status?.history_pending_tick != null && <div role="alert" className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-900">Historique PostgreSQL en attente pour le tick {status.history_pending_tick}. Pas de nouveau tick avant réconciliation.</div>}
        {error && <div role="alert" className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-sm text-rose-900 flex gap-2"><AlertTriangle className="w-5 h-5 shrink-0"/><p>{error} Utilise « Actualiser » seulement après vérification de l'état.</p></div>}
        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-sm font-semibold">Fog d'arrivée
            <select aria-label="Fog d'arrivée principal" value={selectedFog} onChange={e => setSelectedFog(e.target.value as FogId)} className="mt-1 block border border-slate-300 rounded-xl px-3 py-2 bg-white">
              {FOGS.map(f => <option key={f} value={f}>{label(f)}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold">Arrivées
            <select aria-label="Arrivées principales" value={arrivals} onChange={e => setArrivals(Number(e.target.value))} className="mt-1 block border border-slate-300 rounded-xl px-3 py-2 bg-white">
              {[1, 5, 10, 25, 50].map(n => <option key={n} value={n}>{n} véhicules</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold">Durée de recharge par voiture
            <select aria-label="Durée de recharge des voitures" value={durationChoice} onChange={e => setDurationChoice(e.target.value as DurationChoice)} className="mt-1 block border border-slate-300 rounded-xl px-3 py-2 bg-white">
              <option value="individual">Individuelle · 1 à 4 ticks</option>
              {[1, 2, 3, 4].map(n => <option key={n} value={String(n)}>Fixe · {n} tick{n > 1 ? 's' : ''}</option>)}
            </select>
          </label>
          <button disabled={!canRun} onClick={() => void run('inject')} className="px-4 py-2.5 bg-cyan-700 text-white font-bold rounded-xl disabled:opacity-40 disabled:cursor-not-allowed">Injecter et avancer</button>
          <button disabled={!canRun} onClick={() => void run('step')} className="px-4 py-2.5 bg-slate-900 text-white font-bold rounded-xl disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2"><SkipForward className="w-4 h-4"/>Pas +1 · 0 arrivée</button>
        </div>
        <p className="text-xs text-slate-500">Chaque clic fait avancer la simulation principale d’un seul tick. La durée choisie concerne la recharge de chaque nouvelle voiture, pas le nombre de ticks exécutés. « Pas +1 » n’injecte aucune voiture.</p>
        {lastRound && <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-sm">
          <strong>Dernier round réel · tick {lastRound.tick}</strong>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-3">
            <p>Demandées <strong className="block text-lg">{lastRound.arrivals_requested}</strong></p>
            <p>Locales <strong className="block text-lg">{lastRound.locally_started}</strong></p>
            <p>Distantes <strong className="block text-lg">{lastRound.remote_started}</strong></p>
            <p>Non servies <strong className="block text-lg">{lastRound.unserved}</strong></p>
            <p>Fins auto <strong className="block text-lg">{lastRound.auto_completed ?? '—'}</strong></p>
          </div>
        </div>}
        {stats && <div className="rounded-xl border border-slate-200 p-4 text-sm flex gap-2"><Database className="w-4 h-4 shrink-0 text-indigo-700"/><p>PostgreSQL : {stats.recorded_rounds} round(s) avec statistiques persistées pour l'exécution {stats.simulation_run_id.slice(0, 8)}. {stats.complete ? 'Couverture complète.' : 'Couverture partielle : les anciens rounds ne sont pas reconstitués.'}</p></div>}
      </section>
    </div>
  );
};
