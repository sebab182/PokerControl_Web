import type { ApiBalanceEvolution, ApiSeason } from '@pokercontrol/contracts';
import { buildEvolutionText, formatMoney, formatSigned, pendingView, resultsView, seriesStats, type EvolutionView } from '@pokercontrol/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { LineChart } from '../components/LineChart';
import { MultiLineChart, seriesStyle } from '../components/MultiLineChart';
import { RangeChart, type RangeRow } from '../components/RangeChart';
import { LinesImage, RangeImage, renderPng } from '../components/shareImages';
import { Avatar, Btn, Emoji, Empty, Loading, Money, QueryError, useFeedback } from '../components/ui';
import { useGroup } from '../context';
import { shareImageWithText, shareText } from '../share';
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
  const mode = params.get('mode') === 'results' ? 'results' : 'pending';
  const { group, path, key } = useGroup();
  // Zona que el usuario acercó en el gráfico: lo que se comparte como imagen.
  const [zoom, setZoom] = useState<[number, number] | null>(null);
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

  const set = (next: { seasonId?: string; ids?: string[]; view?: string; mode?: string }) => {
    const s = next.seasonId ?? seasonId;
    const ids = next.ids ?? idsParam;
    const v = next.view ?? view;
    const m = next.mode ?? mode;
    setParams({
      seasonId: s || HISTORIC, ...(ids.length > 0 ? { playerId: ids.join(',') } : {}),
      ...(v === 'avg' ? { view: 'avg' } : {}), ...(m === 'results' ? { mode: 'results' } : {}),
    }, { replace: true });
  };

  const evo = query.data;
  const data: EvolutionView = !evo ? { points: [], players: [] } : mode === 'results' ? resultsView(evo) : pendingView(evo.pending);
  const points = data.points;
  const players = data.players;
  const selected = idsParam.filter(id => players.some(p => p.playerId === id));
  const toggle = (id: string) => set({ ids: selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id] });
  const one = selected.length === 1 ? players.find(p => p.playerId === selected[0]) ?? null : null;
  const shown = selected.length >= 2 ? players.filter(p => selected.includes(p.playerId)) : players;
  // El color de cada jugador no depende del modo: se toma de su lugar en el listado de partidas.
  const colorOrder = evo?.players.map(p => p.playerId) ?? [];
  const colorIndex = (id: string) => { const i = colorOrder.indexOf(id); return i >= 0 ? i : players.findIndex(p => p.playerId === id); };
  const statsOf = (values: number[]) => seriesStats(values);
  const stats = one ? statsOf(one.values) : statsOf([]);
  const last = (p: { values: number[] }) => p.values[p.values.length - 1] ?? 0;
  const labels = points.map(p => shortDate(p.date));
  const titles = points.map(p => `${p.label} (${longDate(p.date)})`);
  const scopeName = seasonId ? seasons.data?.find(s => s.id === seasonId)?.name ?? 'Temporada' : 'Histórico';
  const modeName = mode === 'pending' ? 'Saldo pendiente' : 'Resultados de partidas';
  const rows: RangeRow[] = shown.map(p => {
    const st = statsOf(p.values);
    return { id: p.playerId, name: p.name, colorIndex: colorIndex(p.playerId), min: st.min, max: st.max, avg: st.avg, variation: st.variation, last: st.last };
  });
  const gamesCount = points.filter(p => p.kind === 'session').length;
  const count = (n: number) => `${n} ${n === 1 ? 'partida' : 'partidas'}`;
  const onlyOpening = points.length === 1 && points[0].kind === 'opening';

  const shareImage = async () => {
    const footer = `${group.name} · PokerControl`;
    const title = one ? `${one.name} · evolución de saldo` : 'Evolución de saldos';
    const subtitle = `${scopeName} · ${modeName}`;
    const lines = (list: typeof shown) => list.map(p => ({ name: p.name, colorIndex: colorIndex(p.playerId), values: p.values }));
    const node = view === 'avg' && !one
      ? <RangeImage title="Promedio y variación de saldos" subtitle={subtitle} rows={rows} footer={footer} />
      : <LinesImage title={title} subtitle={subtitle} series={lines(one ? [one] : shown)} labels={labels} footer={footer} range={zoom} />;
    try {
      const png = await renderPng(node);
      await shareImageWithText(buildEvolutionText(data, scopeName, modeName, selected, group.name), png, 'saldos.png', notify);
    } catch {
      notify('No se pudo generar la imagen.');
    }
  };

  return (
    <>
      <Link className="breadcrumb" to={`/ranking${seasonId ? `?seasonId=${seasonId}` : `?seasonId=${HISTORIC}`}`}>← Ranking</Link>
      <h1 className="ellipsis">{group.name}</h1>
      <h2 style={{ marginBottom: 12 }}>Evolución de saldos</h2>
      <SeasonSelect value={seasonId} onChange={id => set({ seasonId: id })} />
      <label className="field">
        Saldo
        <select value={mode} onChange={e => set({ mode: e.target.value })} data-testid="evolution-mode">
          <option value="pending">Saldo pendiente (partidas, pagos y ajustes)</option>
          <option value="results">Resultados de partidas</option>
        </select>
      </label>
      {players.length > 0 && (
        <div className="field" style={{ marginBottom: 14 }} role="group" aria-label="Jugadores" data-testid="evolution-players">
          <span className="field-label">Jugadores <span className="xs muted">· elegí uno o varios para compararlos</span></span>
          <div className="sel-chips">
            <button type="button" className="sel-chip" aria-pressed={selected.length === 0} onClick={() => set({ ids: [] })} data-testid="evolution-chip-all">Todos</button>
            {players.map(p => (
              <button key={p.playerId} type="button" className="sel-chip" aria-pressed={selected.includes(p.playerId)} onClick={() => toggle(p.playerId)}
                data-testid={`evolution-chip-${p.name}`}>
                <span className="legend-dot" style={{ background: seriesStyle(colorIndex(p.playerId)).color }} aria-hidden="true" />{p.name}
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
        <div className="row" style={{ gap: 8, marginBottom: 12 }}>
          <Btn variant="ghost" block data-testid="share-evolution"
            onClick={() => { void shareText(buildEvolutionText(data, scopeName, modeName, selected, group.name), notify); }}>
            <Emoji>📤</Emoji> Texto
          </Btn>
          <Btn variant="ghost" block data-testid="share-evolution-image" onClick={() => { void shareImage(); }}>
            <Emoji>🖼️</Emoji> Con gráfico
          </Btn>
        </div>
      )}
      {query.isLoading && <Loading />}
      {query.error && <QueryError error={query.error} onRetry={() => { void query.refetch(); }} />}
      {evo && players.length === 0 && (
        <Empty icon="📈" title="Sin datos aún">
          <p>{seasonId ? 'Todavía no hay partidas cerradas ni pagos en esta temporada.' : 'Aparece cuando se cierre la primera partida.'}</p>
        </Empty>
      )}

      {evo && players.length > 0 && !one && view === 'avg' && (
        <>
          <div className="card">
            <h3>Promedio y variación · {scopeName}{selected.length >= 2 ? ' · comparación' : ''}</h3>
            <p className="xs muted" style={{ marginBottom: 8 }}>{count(gamesCount)} · {modeName.toLowerCase()}</p>
            <RangeChart rows={rows} summary={`Rango, promedio y variación del saldo de ${rows.length} jugadores`} />
          </div>
          <div className="card table-wrap" tabIndex={0} role="group" aria-label="Promedio y variación de saldos" data-testid="evolution-avg">
            <table style={{ fontSize: 13 }}>
              <thead>
                <tr><th>Jugador</th><th className="right">Hoy</th><th className="right">Prom.</th><th className="right">Variación</th><th className="right">Mín.</th><th className="right">Máx.</th></tr>
              </thead>
              <tbody>
                {shown.map(p => {
                  const st = statsOf(p.values);
                  return (
                    <tr key={p.playerId}>
                      <td><button type="button" className="legend-btn" onClick={() => set({ ids: [p.playerId] })}>{p.name}</button></td>
                      <td className="right"><Money amount={st.last} signed tone className="strong" /></td>
                      <td className="right"><Money amount={st.avg} signed tone /></td>
                      <td className="right">±{formatMoney(st.variation)}</td>
                      <td className="right"><Money amount={st.min} signed tone /></td>
                      <td className="right"><Money amount={st.max} signed tone /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="xs muted">
            <b>Prom.</b>: promedio del saldo a lo largo del período. <b>Variación</b>: cuánto se mueve el saldo alrededor de ese promedio (desvío estándar):
            más alta, más grandes son sus subas y bajas. {mode === 'pending' && 'Con el saldo pendiente sirve para ver quién suele quedar a cobrar y quién suele deber.'}
          </p>
        </>
      )}

      {evo && players.length > 0 && !one && view === 'balance' && (
        <>
          <div className="card">
            <h3>{mode === 'pending' ? 'Saldo pendiente' : 'Saldo acumulado'} · {scopeName}{selected.length >= 2 ? ' · comparación' : ''}</h3>
            <p className="xs muted" style={{ marginBottom: 8 }}>{onlyOpening ? 'Saldo con el que arrancó la temporada' : `${count(gamesCount)} · todo el período a la vista; acercá la zona que quieras ver en detalle`}</p>
            {points.length >= 2
              ? <MultiLineChart series={shown.map(p => ({ id: p.playerId, name: p.name, values: p.values, index: colorIndex(p.playerId) }))} labels={labels} titles={titles} onViewChange={setZoom} />
              : <p className="small muted" data-testid="evolution-opening-note">{onlyOpening ? 'Todavía no hay partidas ni pagos en esta temporada: este es el saldo con el que arrancó, trasladado de la anterior.' : 'Con un solo punto todavía no hay evolución: se ve cuando haya dos o más.'}</p>}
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
          <p className="xs muted" data-testid="evolution-note">
            {mode === 'pending'
              ? `Incluye los resultados de las partidas, los pagos registrados y los ajustes de saldos${seasonId ? ', y parte del saldo con que se llegó a la temporada (los saldos se trasladan)' : ''}: el último punto es el saldo que figura en Saldos. `
              : 'Cuenta solo el resultado de las partidas de póker cerradas; no incluye pagos, ajustes ni deudas previas. '}
            Elegí un jugador para ver su detalle, o varios para compararlos.
          </p>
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
            <div className="xs muted strong">{mode === 'pending' ? 'SALDO PENDIENTE' : seasonId ? 'SALDO DE LA TEMPORADA' : 'SALDO HISTÓRICO'}</div>
            <div className="big" data-testid="evolution-final"><Money amount={last(one)} signed tone /></div>
            <div className="stats-row num">
              <div className="stat"><b>{one.changes.filter((c, i) => c !== null && points[i].kind === 'session').length}</b><span>Partidas</span></div>
              <div className="stat"><b className="pos">{formatSigned(Math.max(0, stats.max))}</b><span>Punto más alto</span></div>
              <div className="stat"><b className="neg">{formatSigned(Math.min(0, stats.min))}</b><span>Punto más bajo</span></div>
            </div>
            <div className="stats-row num" data-testid="evolution-avg-one">
              <div className="stat"><b>{formatSigned(stats.avg)}</b><span>Saldo promedio</span></div>
              <div className="stat"><b>±{formatMoney(stats.variation)}</b><span>Variación</span></div>
            </div>
          </div>
          {points.length >= 2 && (
            <div className="card">
              <h3>{mode === 'pending' ? 'Saldo pendiente' : 'Saldo acumulado'}</h3>
              <p className="xs muted" style={{ marginBottom: 8 }}>Todo el período a la vista; acercá la zona que quieras ver en detalle</p>
              <LineChart data={one.values} labels={labels} titles={titles} onViewChange={setZoom} />
            </div>
          )}
          <h2 className="section-title">{mode === 'pending' ? 'Detalle del saldo' : 'Partida por partida'}</h2>
          <div className="card table-wrap" tabIndex={0} role="group" aria-label="Detalle del saldo" data-testid="evolution-table">
            <table>
              <thead>
                <tr><th>{mode === 'pending' ? 'Concepto' : 'Partida'}</th><th>Fecha</th><th className="right">Cambio</th><th className="right">Saldo</th></tr>
              </thead>
              <tbody>
                {points.map((pt, i) => ({ pt, i })).reverse().map(({ pt, i }) => (
                  <tr key={`${pt.id}-${i}`}>
                    <td>{pt.kind === 'session' ? <Link to={`/sessions/${pt.id}`}>{pt.label}</Link> : <span>{pt.kind === 'payment' ? '💸 ' : pt.kind === 'opening' ? '🏁 ' : '✏️ '}{pt.label}</span>}</td>
                    <td>{longDate(pt.date)}</td>
                    <td className="right">{one.changes[i] === null ? <span className="muted">—</span> : <Money amount={one.changes[i] as number} signed tone />}</td>
                    <td className="right"><Money amount={one.values[i]} signed tone className="strong" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="xs muted" style={{ marginTop: 8 }}><Emoji>ℹ️</Emoji> «—» es algo que no lo afectó: el saldo se mantiene.</p>
        </>
      )}
    </>
  );
}
