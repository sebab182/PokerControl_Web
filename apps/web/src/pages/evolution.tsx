import type { ApiBalanceEvolution, ApiSeason } from '@pokercontrol/contracts';
import { formatSigned } from '@pokercontrol/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { LineChart } from '../components/LineChart';
import { MultiLineChart, seriesStyle } from '../components/MultiLineChart';
import { Avatar, Emoji, Empty, Loading, Money, QueryError } from '../components/ui';
import { useGroup } from '../context';
import { SeasonSelect } from './players';

const HISTORIC = 'all';
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' });
const longDate = (iso: string) => new Date(iso).toLocaleDateString('es-AR');

/** Estadística de saldos: cómo fue evolucionando el saldo de partidas de todos en la temporada, o el de uno solo. */
export function EvolutionPage() {
  const [params, setParams] = useSearchParams();
  const param = params.get('seasonId');
  const playerId = params.get('playerId') ?? '';
  const { group, path, key } = useGroup();
  const seasons = useQuery({ queryKey: key('seasons'), queryFn: () => api<ApiSeason[]>(path('/seasons')) });
  const waiting = param === null && !seasons.data;
  const seasonId = param === HISTORIC ? '' : param ?? seasons.data?.find(s => s.status === 'active')?.id ?? '';
  const query = useQuery({
    queryKey: key('evolution', seasonId),
    queryFn: () => api<ApiBalanceEvolution>(path(`/balance-evolution${seasonId ? `?seasonId=${seasonId}` : ''}`)),
    enabled: !waiting,
  });

  if (waiting) {
    return seasons.error ? <QueryError error={seasons.error} onRetry={() => { void seasons.refetch(); }} /> : <Loading />;
  }

  const set = (next: { seasonId?: string; playerId?: string }) => {
    const s = next.seasonId ?? seasonId;
    const p = next.playerId ?? playerId;
    setParams({ seasonId: s || HISTORIC, ...(p ? { playerId: p } : {}) }, { replace: true });
  };

  const evo = query.data;
  const sessions = evo?.sessions ?? [];
  const players = evo?.players ?? [];
  const one = players.find(p => p.playerId === playerId) ?? null;
  const last = (p: { cumulative: number[] }) => p.cumulative[p.cumulative.length - 1] ?? 0;
  const labels = sessions.map(s => shortDate(s.date));
  const titles = sessions.map(s => `${s.name} (${longDate(s.date)})`);
  const scopeName = seasonId ? seasons.data?.find(s => s.id === seasonId)?.name ?? 'Temporada' : 'Histórico';

  return (
    <>
      <Link className="breadcrumb" to={`/ranking${seasonId ? `?seasonId=${seasonId}` : `?seasonId=${HISTORIC}`}`}>← Ranking</Link>
      <h1 className="ellipsis">{group.name}</h1>
      <h2 style={{ marginBottom: 12 }}>Evolución de saldos</h2>
      <SeasonSelect value={seasonId} onChange={id => set({ seasonId: id })} />
      {players.length > 0 && (
        <label className="field">
          Jugador
          <select value={one ? one.playerId : ''} onChange={e => set({ playerId: e.target.value })} data-testid="evolution-player">
            <option value="">Todos</option>
            {players.map(p => <option key={p.playerId} value={p.playerId}>{p.name}</option>)}
          </select>
        </label>
      )}
      {query.isLoading && <Loading />}
      {query.error && <QueryError error={query.error} onRetry={() => { void query.refetch(); }} />}
      {evo && players.length === 0 && (
        <Empty icon="📈" title="Sin partidas aún">
          <p>{seasonId ? 'Todavía no se cerró ninguna partida en esta temporada.' : 'Aparece cuando se cierre la primera partida.'}</p>
        </Empty>
      )}

      {evo && players.length > 0 && !one && (
        <>
          <div className="card">
            <h3>Saldo acumulado · {scopeName}</h3>
            <p className="xs muted" style={{ marginBottom: 8 }}>Escala x1.000 · {sessions.length === 1 ? '1 partida' : `${sessions.length} partidas`} · deslizá para ver todas</p>
            {sessions.length >= 2
              ? <MultiLineChart series={players.map(p => ({ id: p.playerId, name: p.name, values: p.cumulative }))} labels={labels} titles={titles} />
              : <p className="small muted">Con una sola partida todavía no hay evolución: se ve cuando haya dos o más.</p>}
            <ul className="legend" style={{ listStyle: 'none', padding: 0 }} data-testid="evolution-legend">
              {players.map((p, i) => (
                <li key={p.playerId}>
                  <button type="button" className="legend-item legend-btn" onClick={() => set({ playerId: p.playerId })}>
                    <span className="legend-dot" style={{ background: seriesStyle(i).color }} aria-hidden="true" />
                    <span>{p.name}</span>
                    <Money amount={last(p)} signed tone className="strong" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <p className="xs muted">Cuenta solo el resultado de las partidas de póker cerradas; no incluye ajustes ni deudas previas. Tocá un jugador para ver su detalle.</p>
        </>
      )}

      {evo && one && (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <Avatar name={one.name} large />
            <div className="grow">
              <h2 className="ellipsis">{one.name}</h2>
              <Link to={`/players/${one.playerId}/stats${seasonId ? `?seasonId=${seasonId}` : ''}`} className="small">Ver estadísticas completas</Link>
            </div>
          </div>
          <div className="card center">
            <div className="xs muted strong">{seasonId ? 'SALDO DE LA TEMPORADA' : 'SALDO HISTÓRICO'}</div>
            <div className="big" data-testid="evolution-final"><Money amount={last(one)} signed tone /></div>
            <div className="stats-row num">
              <div className="stat"><b>{one.games}</b><span>Partidas</span></div>
              <div className="stat"><b className="pos">{formatSigned(Math.max(0, ...one.cumulative))}</b><span>Punto más alto</span></div>
              <div className="stat"><b className="neg">{formatSigned(Math.min(0, ...one.cumulative))}</b><span>Punto más bajo</span></div>
            </div>
          </div>
          {sessions.length >= 2 && (
            <div className="card">
              <h3>Saldo acumulado</h3>
              <p className="xs muted" style={{ marginBottom: 8 }}>Escala x1.000 · deslizá para ver historial</p>
              <LineChart data={one.cumulative} labels={labels} />
            </div>
          )}
          <h2 className="section-title">Partida por partida</h2>
          <div className="card table-wrap" tabIndex={0} role="group" aria-label="Saldo partida por partida" data-testid="evolution-table">
            <table>
              <thead>
                <tr><th>Partida</th><th>Fecha</th><th className="right">Resultado</th><th className="right">Acumulado</th></tr>
              </thead>
              <tbody>
                {sessions.map((s, i) => ({ s, i })).reverse().map(({ s, i }) => (
                  <tr key={s.id}>
                    <td><Link to={`/sessions/${s.id}`}>{s.name}</Link></td>
                    <td>{longDate(s.date)}</td>
                    <td className="right">{one.deltas[i] === null ? <span className="muted">—</span> : <Money amount={one.deltas[i] as number} signed tone />}</td>
                    <td className="right"><Money amount={one.cumulative[i]} signed tone className="strong" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="xs muted" style={{ marginTop: 8 }}><Emoji>ℹ️</Emoji> «—» es una partida en la que no jugó: el acumulado se mantiene.</p>
        </>
      )}
    </>
  );
}
