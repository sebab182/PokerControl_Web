import type { ApiBalanceEvolution, ApiSeason } from '@pokercontrol/contracts';
import { buildEvolutionText, evolutionStats, formatMoney, formatSigned } from '@pokercontrol/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { LineChart } from '../components/LineChart';
import { MultiLineChart, seriesStyle } from '../components/MultiLineChart';
import { Avatar, Btn, Emoji, Empty, Loading, Money, QueryError, useFeedback } from '../components/ui';
import { useGroup } from '../context';
import { shareText } from '../share';
import { SeasonSelect } from './players';

const HISTORIC = 'all';
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' });
const longDate = (iso: string) => new Date(iso).toLocaleDateString('es-AR');

/** Estadística de saldos: cómo fue evolucionando el saldo de partidas de todos en la temporada, o el de uno solo. */
export function EvolutionPage() {
  const [params, setParams] = useSearchParams();
  const param = params.get('seasonId');
  const idsParam = (params.get('playerId') ?? '').split(',').filter(Boolean);
  const view = params.get('view') === 'avg' ? 'avg' : 'balance';
  const { group, path, key } = useGroup();
  const { notify } = useFeedback();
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

  const set = (next: { seasonId?: string; ids?: string[]; view?: string }) => {
    const s = next.seasonId ?? seasonId;
    const ids = next.ids ?? idsParam;
    const v = next.view ?? view;
    setParams({ seasonId: s || HISTORIC, ...(ids.length > 0 ? { playerId: ids.join(',') } : {}), ...(v === 'avg' ? { view: 'avg' } : {}) }, { replace: true });
  };

  const evo = query.data;
  const sessions = evo?.sessions ?? [];
  const players = evo?.players ?? [];
  const selected = idsParam.filter(id => players.some(p => p.playerId === id));
  const toggle = (id: string) => set({ ids: selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id] });
  const one = selected.length === 1 ? players.find(p => p.playerId === selected[0]) ?? null : null;
  const shown = selected.length >= 2 ? players.filter(p => selected.includes(p.playerId)) : players;
  const colorIndex = (id: string) => players.findIndex(p => p.playerId === id);
  const stats = one ? evolutionStats(one) : { avgBalance: 0, avgResult: 0, variation: 0, lastChange: 0 };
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
        <div className="field" style={{ marginBottom: 14 }} role="group" aria-label="Jugadores" data-testid="evolution-players">
          <span className="field-label">Jugadores <span className="xs muted">· elegí uno o varios para compararlos</span></span>
          <div className="sel-chips">
            <button type="button" className="sel-chip" aria-pressed={selected.length === 0} onClick={() => set({ ids: [] })} data-testid="evolution-chip-all">Todos</button>
            {players.map((p, i) => (
              <button key={p.playerId} type="button" className="sel-chip" aria-pressed={selected.includes(p.playerId)} onClick={() => toggle(p.playerId)}
                data-testid={`evolution-chip-${p.name}`}>
                <span className="legend-dot" style={{ background: seriesStyle(i).color }} aria-hidden="true" />{p.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {players.length > 0 && !one && (
        <label className="field">
          Ver
          <select value={view} onChange={e => set({ view: e.target.value })} data-testid="evolution-view">
            <option value="balance">Saldo acumulado</option>
            <option value="avg">Promedio y variación</option>
          </select>
        </label>
      )}
      {evo && players.length > 0 && (
        <Btn variant="ghost" block style={{ marginBottom: 12 }} data-testid="share-evolution"
          onClick={() => { void shareText(buildEvolutionText(evo, scopeName, selected, group.name), notify); }}>
          <Emoji>📤</Emoji> Compartir por WhatsApp
        </Btn>
      )}
      {query.isLoading && <Loading />}
      {query.error && <QueryError error={query.error} onRetry={() => { void query.refetch(); }} />}
      {evo && players.length === 0 && (
        <Empty icon="📈" title="Sin partidas aún">
          <p>{seasonId ? 'Todavía no se cerró ninguna partida en esta temporada.' : 'Aparece cuando se cierre la primera partida.'}</p>
        </Empty>
      )}

      {evo && players.length > 0 && !one && view === 'avg' && (
        <>
          <div className="card table-wrap" tabIndex={0} role="group" aria-label="Promedio y variación de saldos" data-testid="evolution-avg">
            <table style={{ fontSize: 13 }}>
              <thead>
                <tr><th>Jugador</th><th className="right">Saldo</th><th className="right">Prom.</th><th className="right">Por partida</th><th className="right">Variación</th></tr>
              </thead>
              <tbody>
                {shown.map(p => {
                  const st = evolutionStats(p);
                  return (
                    <tr key={p.playerId}>
                      <td><button type="button" className="legend-btn" onClick={() => set({ ids: [p.playerId] })}>{p.name}</button></td>
                      <td className="right"><Money amount={last(p)} signed tone className="strong" /></td>
                      <td className="right"><Money amount={st.avgBalance} signed tone /></td>
                      <td className="right"><Money amount={st.avgResult} signed tone /></td>
                      <td className="right">±{formatMoney(st.variation)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="xs muted">
            <b>Prom.</b>: promedio del saldo acumulado a lo largo de las {sessions.length} partidas. <b>Por partida</b>: resultado medio de las partidas que jugó.
            <b> Variación</b>: cuánto se aleja su resultado del promedio en una partida (desvío estándar): más alto, más parejo a los saltos.
          </p>
        </>
      )}

      {evo && players.length > 0 && !one && view === 'balance' && (
        <>
          <div className="card">
            <h3>Saldo acumulado · {scopeName}{selected.length >= 2 ? ' · comparación' : ''}</h3>
            <p className="xs muted" style={{ marginBottom: 8 }}>{sessions.length === 1 ? '1 partida' : `${sessions.length} partidas`} · todo el período a la vista; acercá la zona que quieras ver en detalle</p>
            {sessions.length >= 2
              ? <MultiLineChart series={shown.map(p => ({ id: p.playerId, name: p.name, values: p.cumulative, index: colorIndex(p.playerId) }))} labels={labels} titles={titles} />
              : <p className="small muted">Con una sola partida todavía no hay evolución: se ve cuando haya dos o más.</p>}
            <ul className="legend" style={{ listStyle: 'none', padding: 0 }} data-testid="evolution-legend">
              {shown.map(p => (
                <li key={p.playerId} className="legend-item">
                  <span className="legend-dot" style={{ background: seriesStyle(colorIndex(p.playerId)).color }} aria-hidden="true" />
                  <span>{p.name}</span>
                  <Money amount={last(p)} signed tone className="strong" />
                </li>
              ))}
            </ul>
          </div>
          <p className="xs muted">Cuenta solo el resultado de las partidas de póker cerradas; no incluye ajustes ni deudas previas. Elegí un jugador para ver su detalle, o varios para compararlos.</p>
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
            <div className="stats-row num" data-testid="evolution-avg-one">
              <div className="stat"><b>{formatSigned(stats.avgBalance)}</b><span>Saldo promedio</span></div>
              <div className="stat"><b>{formatSigned(stats.avgResult)}</b><span>Prom. / partida</span></div>
              <div className="stat"><b>±{formatMoney(stats.variation)}</b><span>Variación</span></div>
            </div>
          </div>
          {sessions.length >= 2 && (
            <div className="card">
              <h3>Saldo acumulado</h3>
              <p className="xs muted" style={{ marginBottom: 8 }}>Todo el período a la vista; acercá la zona que quieras ver en detalle</p>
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
