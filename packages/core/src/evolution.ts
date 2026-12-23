import { calcParticipant } from './calc';
import { isSideGameSession } from './stats';
import type { Player, Session } from './types';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface EvolutionSession { id: string; name: string; date: string }
export interface EvolutionSeries {
  playerId: string;
  name: string;
  /** Partidas jugadas en el alcance. */
  games: number;
  /** Resultado en cada partida del alcance; null si no jugó esa. */
  deltas: (number | null)[];
  /** Saldo acumulado después de cada partida (si no jugó, repite el anterior). */
  cumulative: number[];
}
export interface BalanceEvolution { sessions: EvolutionSession[]; players: EvolutionSeries[] }

/**
 * Evolución del saldo de partidas, de la más vieja a la más nueva. Con `seasonId` solo cuenta esa temporada; sin él,
 * todo el historial. Igual que el ranking: solo póker cerrado y jugadores sin archivar; los ajustes y las deudas
 * previas no son partidas y quedan afuera.
 */
export function balanceEvolution(players: Player[], sessions: Session[], seasonId?: string): BalanceEvolution {
  const scoped = sessions
    .filter(s => s.status === 'closed' && !isSideGameSession(s) && (!seasonId || s.seasonId === seasonId))
    .filter(s => s.participants.some(p => p.finalAmount !== null))
    .sort((a, b) => new Date(a.closedAt || a.createdAt).getTime() - new Date(b.closedAt || b.createdAt).getTime());

  const series = players
    .filter(p => !p.archivedAt)
    .map((p): EvolutionSeries | null => {
      let running = 0;
      let games = 0;
      const deltas: (number | null)[] = [];
      const cumulative: number[] = [];
      for (const s of scoped) {
        const part = s.participants.find(x => x.playerId === p.id);
        if (part && part.finalAmount !== null) {
          const { balance } = calcParticipant(part);
          running = Math.round((running + balance + Number.EPSILON) * 100) / 100;
          games++;
          deltas.push(balance);
        } else {
          deltas.push(null);
        }
        cumulative.push(running);
      }
      return games > 0 ? { playerId: p.id, name: p.name, games, deltas, cumulative } : null;
    })
    .filter((x): x is EvolutionSeries => x !== null)
    .sort((a, b) => (b.cumulative.at(-1) ?? 0) - (a.cumulative.at(-1) ?? 0) || b.games - a.games || a.name.localeCompare(b.name));

  return {
    sessions: scoped.map(s => ({ id: s.id, name: s.name, date: s.closedAt || s.createdAt })),
    players: series,
  };
}

// ─── Saldo pendiente: partidas + pagos + ajustes (lo que muestra la pantalla Saldos) ─────────────────────────────

/** Un movimiento del libro de saldos (+ cobra, − debe). */
export interface LedgerEntry {
  id: number;
  playerId: string;
  kind: 'session' | 'payment' | 'adjustment';
  amount: number;
  sessionId: string | null;
  paymentId: string | null;
  note: string;
  createdAt: string;
}
export type LedgerSession = Pick<Session, 'id' | 'name' | 'status' | 'seasonId' | 'createdAt' | 'closedAt'>;

export interface PendingPoint { id: string; kind: 'session' | 'payment' | 'adjustment' | 'opening'; label: string; date: string }
export interface PendingSeries {
  playerId: string;
  name: string;
  /** Saldo pendiente después de cada movimiento. */
  values: number[];
  /** Cuánto cambió con cada movimiento (0 si no lo afectó). */
  changes: number[];
}
export interface PendingEvolution { points: PendingPoint[]; players: PendingSeries[] }

const AR_OFFSET_MS = 3 * 3600_000;

/** Último instante del día (en Argentina, UTC−3) en que cae `iso`: el cierre de una temporada incluye los pagos de ese día. */
export function endOfDayAR(iso: string): string {
  const local = new Date(new Date(iso).getTime() - AR_OFFSET_MS);
  const nextMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1);
  return new Date(nextMidnight + AR_OFFSET_MS - 1).toISOString();
}

/**
 * Período del libro de saldos que le corresponde a una temporada: arranca donde terminó la anterior (el final del día en
 * que se cerró) y, si ya está cerrada, termina al final del día de su cierre. Los saldos se trasladan: lo anterior al
 * inicio es el saldo inicial.
 */
export function seasonLedgerWindow(
  seasons: { id: string; createdAt: string; closedAt: string | null }[],
  seasonId: string,
): { from?: string; to: string | null } {
  const ordered = [...seasons].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const i = ordered.findIndex(s => s.id === seasonId);
  if (i < 0) return { to: null };
  const prev = ordered[i - 1];
  const cur = ordered[i];
  return {
    from: prev?.closedAt ? endOfDayAR(prev.closedAt) : prev ? prev.createdAt : undefined,
    to: cur.closedAt ? endOfDayAR(cur.closedAt) : null,
  };
}

/**
 * Evolución del saldo pendiente a partir del libro de movimientos: resultados de partidas, pagos y ajustes, en orden.
 * Sin alcance, termina exactamente en el saldo de cada jugador. Con `seasonId` cuenta las partidas de esa temporada y los
 * pagos y ajustes de su período (`from`, `to`], y arranca del saldo con que llegó (todo lo anterior a `from`), que aparece
 * como «Saldo inicial». Las partidas anuladas no aparecen: su resultado y su anulación se compensan.
 */
export function pendingEvolution(
  entries: LedgerEntry[],
  sessions: LedgerSession[],
  players: Player[],
  scope: { seasonId?: string; from?: string; to?: string | null } = {},
): PendingEvolution {
  const sess = new Map(sessions.map(s => [s.id, s]));
  const name = new Map(players.map(p => [p.id, p.name]));
  const from = scope.from ? new Date(scope.from).getTime() : -Infinity;
  const to = scope.to ? new Date(scope.to).getTime() : Infinity;
  const seasonSession = (e: LedgerEntry) => {
    const s = e.sessionId ? sess.get(e.sessionId) : undefined;
    return e.kind === 'session' && !!s && s.seasonId === scope.seasonId;
  };

  // Cuándo ocurrió cada movimiento: el de una partida, cuando se cerró (la fecha del registro puede ser posterior, por ejemplo si el libro se completó después).
  const timeOf = (e: LedgerEntry): number => {
    const s = e.kind === 'session' && e.sessionId ? sess.get(e.sessionId) : undefined;
    return new Date(s ? s.closedAt ?? s.createdAt ?? e.createdAt : e.createdAt).getTime();
  };
  const dateOf = (e: LedgerEntry): string => new Date(timeOf(e)).toISOString();

  const live = entries.filter(e => (e.sessionId ? sess.get(e.sessionId)?.status : undefined) !== 'voided');
  const inScope = live.filter(e => {
    if (e.kind === 'session') return !!sess.get(e.sessionId as string) && (!scope.seasonId || seasonSession(e));
    if (!scope.seasonId) return true;
    const t = timeOf(e);
    return t > from && t <= to;
  }).sort((a, b) => timeOf(a) - timeOf(b) || a.id - b.id);

  // Saldo con el que llegó a la temporada: todo lo anterior al inicio (que no sea de esta temporada).
  const opening = new Map<string, number>();
  if (scope.seasonId && scope.from) {
    for (const e of live) {
      if (seasonSession(e) || timeOf(e) > from) continue;
      opening.set(e.playerId, round2((opening.get(e.playerId) ?? 0) + e.amount));
    }
  }
  const hasOpening = [...opening.values()].some(v => v !== 0);

  const points: PendingPoint[] = [];
  const index = new Map<string, number>();
  const changes: Map<string, number>[] = [];
  if (hasOpening) {
    points.push({ id: 'opening', kind: 'opening', label: 'Saldo inicial', date: scope.from as string });
    changes.push(new Map([...opening].filter(([, v]) => v !== 0)));
  }
  for (const e of inScope) {
    const key = e.kind === 'session' ? `s:${e.sessionId}` : e.kind === 'payment' ? `p:${e.paymentId ?? e.id}` : `a:${e.createdAt}|${e.note}`;
    let i = index.get(key);
    if (i === undefined) {
      i = points.length;
      index.set(key, i);
      const label = e.kind === 'session' ? sess.get(e.sessionId as string)?.name ?? 'Partida'
        : e.kind === 'payment' ? 'Pago'
        : !e.note || e.note === 'actualización manual' ? 'Ajuste de saldos' : e.note;
      points.push({ id: e.kind === 'session' ? (e.sessionId as string) : key, kind: e.kind, label, date: dateOf(e) });
      changes.push(new Map());
    }
    changes[i].set(e.playerId, round2((changes[i].get(e.playerId) ?? 0) + e.amount));
  }
  // El pago se rotula con quién pagó (la fila positiva) y a quién.
  points.forEach((p, i) => {
    if (p.kind !== 'payment') return;
    const rows = [...changes[i]];
    const payer = rows.find(([, v]) => v > 0)?.[0];
    const payee = rows.find(([, v]) => v < 0)?.[0];
    if (payer && payee) p.label = `Pago: ${name.get(payer) ?? '?'} → ${name.get(payee) ?? '?'}`;
  });

  const series = players
    .filter(p => !p.archivedAt && changes.some(c => c.has(p.id)))
    .map((p): PendingSeries => {
      let run = 0;
      const ch = changes.map(c => c.get(p.id) ?? 0);
      return { playerId: p.id, name: p.name, changes: ch, values: ch.map(d => (run = round2(run + d))) };
    })
    .sort((a, b) => (b.values.at(-1) ?? 0) - (a.values.at(-1) ?? 0) || a.name.localeCompare(b.name, 'es'));
  return { points, players: series };
}

// ─── Vista común para el gráfico, las estadísticas y el texto compartido ─────────────────────────────────────────

export interface EvolutionView {
  points: { id: string; kind: 'session' | 'payment' | 'adjustment' | 'opening'; label: string; date: string }[];
  players: { playerId: string; name: string; values: number[]; /** null: no lo afectó. */ changes: (number | null)[] }[];
}

export function resultsView(evo: BalanceEvolution): EvolutionView {
  return {
    points: evo.sessions.map(s => ({ id: s.id, kind: 'session' as const, label: s.name, date: s.date })),
    players: evo.players.map(p => ({ playerId: p.playerId, name: p.name, values: p.cumulative, changes: p.deltas })),
  };
}

export function pendingView(p: PendingEvolution): EvolutionView {
  return {
    points: p.points,
    players: p.players.map(s => ({ playerId: s.playerId, name: s.name, values: s.values, changes: s.changes.map(c => (c === 0 ? null : c)) })),
  };
}

export interface SeriesStats {
  /** Saldo actual (el último). */
  last: number;
  /** Promedio del saldo a lo largo del período. */
  avg: number;
  /** Variación: desvío estándar del saldo (cuánto se mueve alrededor del promedio). */
  variation: number;
  min: number;
  max: number;
}

export function seriesStats(values: number[]): SeriesStats {
  if (values.length === 0) return { last: 0, avg: 0, variation: 0, min: 0, max: 0 };
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, v) => a + (v - avg) ** 2, 0) / values.length;
  return { last: values[values.length - 1], avg: round2(avg), variation: round2(Math.sqrt(variance)), min: Math.min(...values), max: Math.max(...values) };
}

const signed = (n: number) => (n < 0 ? '-' : n > 0 ? '+' : '') + '$' + Math.abs(n).toLocaleString('es-AR');

/** Texto para WhatsApp: todos, los jugadores elegidos (comparación) o, con uno solo, su detalle. */
export function buildEvolutionText(view: EvolutionView, scopeName: string, modeName: string, playerIds: string[] = [], groupName?: string): string {
  const chosen = view.players.filter(p => playerIds.includes(p.playerId));
  const one = chosen.length === 1 ? chosen[0] : undefined;
  const list = chosen.length > 1 ? chosen : view.players;
  // Si el primer punto es el saldo con que se llegó a la temporada, se muestra aparte.
  const hasOpening = view.points[0]?.kind === 'opening';
  const opening = (p: EvolutionView['players'][number]) => (hasOpening ? p.values[0] : null);
  if (one) {
    const st = seriesStats(one.values);
    const start = opening(one);
    let text = `📈 *${one.name}* — evolución de saldo\n_${scopeName} · ${modeName}_\n\n`;
    if (start !== null) text += `🏁 Saldo inicial: ${signed(start)}\n`;
    text += `Saldo actual: *${signed(st.last)}*\n`;
    text += `🔝 Punto más alto: ${signed(Math.max(0, st.max))}\n`;
    text += `🔻 Punto más bajo: ${signed(Math.min(0, st.min))}\n`;
    text += `Saldo promedio: ${signed(st.avg)}\n`;
    const recent = view.points.map((p, i) => ({ p, d: one.changes[i] })).filter(x => x.d !== null && x.p.kind !== 'opening').slice(-5).reverse();
    if (recent.length > 0) {
      text += `\n🃏 *Últimos cambios*\n`;
      recent.forEach(x => { text += `• ${x.p.label}: ${signed(x.d as number)}\n`; });
    }
    return text.trimEnd();
  }
  let text = `📈 *Evolución de saldos${groupName ? ` — ${groupName}` : ''}*\n_${scopeName} · ${modeName}_${chosen.length > 1 ? `\nComparación de ${chosen.length} jugadores` : ''}\n\n`;
  if (list.length === 0) return text + 'Todavía no hay datos.';
  list.forEach((p, i) => {
    const st = seriesStats(p.values);
    const start = opening(p);
    text += `${i + 1}. *${p.name}*: ${signed(st.last)}\n`;
    text += `   ${start !== null ? `Inicial ${signed(start)} · ` : ''}Promedio ${signed(st.avg)}\n`;
  });
  return text.trimEnd();
}
