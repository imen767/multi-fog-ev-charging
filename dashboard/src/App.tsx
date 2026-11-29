import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CarFront, RefreshCw, Server, Zap } from 'lucide-react';
import type { FogCapacity, FogId, Station, TerritoryForecast } from './types';
import { FogDataService, type MultiFogStatus } from './services/api';
import { UserDashboard } from './components/UserDashboard';
import { AdminDashboard } from './components/AdminDashboard';

const FOGS: FogId[] = ['fog-a', 'fog-b', 'fog-c'];
const emptyLive = (): Record<FogId, boolean> => ({ 'fog-a': false, 'fog-b': false, 'fog-c': false });

export const App: React.FC = () => {
  const [page, setPage] = useState<'user' | 'admin'>('user');
  const [stations, setStations] = useState<Station[]>([]);
  const [stationDataLive, setStationDataLive] = useState<Record<FogId, boolean>>(emptyLive());
  const [capacities, setCapacities] = useState<Record<FogId, FogCapacity>>({} as Record<FogId, FogCapacity>);
  const [forecasts, setForecasts] = useState<Record<FogId, TerritoryForecast>>({} as Record<FogId, TerritoryForecast>);
  const [systemStatus, setSystemStatus] = useState<MultiFogStatus>({ isLive: false, activeFogs: [], chronosLive: false, lastUpdated: '—' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshInFlight = useRef(false);

  const refreshData = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setLoading(true);
    try {
      const data = await FogDataService.fetchAllFogData();
      setStations(data.stations);
      setStationDataLive(data.stationDataLive);
      setCapacities(data.capacities);
      setForecasts(data.forecasts);
      setSystemStatus(data.systemStatus);
      setError(null);
    } catch (cause) {
      // Ne jamais garder un ancien état de disponibilité comme s'il était actuel.
      setStations([]);
      setStationDataLive(emptyLive());
      setError(`Actualisation impossible : ${String(cause)}`);
    } finally { setLoading(false); refreshInFlight.current = false; }
  }, []);

  useEffect(() => {
    void refreshData();
    const interval = window.setInterval(() => { void refreshData(); }, 60000);
    return () => window.clearInterval(interval);
  }, [refreshData]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex items-center gap-4 flex-wrap">
          <div className="flex gap-3 items-center min-w-0 mr-auto">
            <div className="w-10 h-10 rounded-xl bg-cyan-700 flex justify-center items-center"><Zap className="w-5 h-5 text-white"/></div>
            <div><h1 className="font-black text-lg leading-tight">Multi-Fog EV</h1><p className="text-xs text-slate-500">Recharge électrique · architecture coopérative</p></div>
          </div>
          <nav aria-label="Espaces du dashboard" className="flex items-center gap-1 bg-slate-100 rounded-xl p-1">
            <button aria-current={page === 'user' ? 'page' : undefined} type="button" onClick={() => setPage('user')} className={`inline-flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold ${page === 'user' ? 'bg-white text-cyan-900 shadow-sm' : 'text-slate-600 hover:bg-slate-200'}`}><CarFront className="w-4 h-4"/>Utilisateur</button>
            <button aria-current={page === 'admin' ? 'page' : undefined} type="button" onClick={() => setPage('admin')} className={`inline-flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg text-sm font-bold ${page === 'admin' ? 'bg-white text-cyan-900 shadow-sm' : 'text-slate-600 hover:bg-slate-200'}`}><Server className="w-4 h-4"/>Administrateur</button>
          </nav>
          <button type="button" onClick={() => void refreshData()} disabled={loading} className="border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold flex items-center gap-2 disabled:opacity-50"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}/>Actualiser</button>
        </div>
      </header>
      <div className="bg-white border-b border-slate-100">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
          <span><span className={`inline-block w-2 h-2 rounded-full mr-2 ${systemStatus.activeFogs.length === FOGS.length ? 'bg-emerald-500' : 'bg-amber-500'}`}/>Fog joignables : <strong>{systemStatus.activeFogs.length} / {FOGS.length}</strong>{systemStatus.activeFogs.length < FOGS.length && <span className="ml-2 text-amber-800 font-semibold">· réseau dégradé</span>}</span>
          <span>Chronos-2 : <strong>{systemStatus.chronosLive ? 'Prévision disponible' : 'Indisponible / historique insuffisant'}</strong></span>
          <span>Actualisé : {systemStatus.lastUpdated}</span>
        </div>
      </div>
      <main className="w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 flex-1">
        {error && <p role="alert" className="mb-5 p-4 border border-amber-200 bg-amber-50 text-amber-900 rounded-xl text-sm">{error}</p>}
        {page === 'user' ? (
          <UserDashboard stations={stations} stationDataLive={stationDataLive} capacities={capacities} forecasts={forecasts} loading={loading} refreshData={() => { void refreshData(); }}/>
        ) : (
          <AdminDashboard capacities={capacities} refreshData={() => { void refreshData(); }}/>
        )}
      </main>
      <footer className="border-t border-slate-200 bg-white px-4 sm:px-6 py-4 text-xs text-slate-500 text-center">Projet académique Multi-Fog · Disponibilités SQLite · Prévisions Chronos-2/PostgreSQL · Coopération Fog ↔ Fog</footer>
    </div>
  );
};
