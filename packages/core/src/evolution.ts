import { calcParticipant } from './calc';
import { isSideGameSession } from './stats';
import type { Player, Session } from './types';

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

export interface EvolutionStats {
  /** Promedio del saldo acumulado a lo largo de las partidas del alcance. */
  avgBalance: number;
  /** Resultado medio por partida jugada. */
  avgResult: number;
  /** Variación: desvío estándar de los resultados por partida (cuánto oscilan alrededor del promedio). */
  variation: number;
  /** Cambio del saldo en la última partida del alcance (0 si no jugó esa). */
  lastChange: number;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function evolutionStats(s: Pick<EvolutionSeries, 'deltas' | 'cumulative'>): EvolutionStats {
  const played = s.deltas.filter((d): d is number => d !== null);
  const mean = played.length ? played.reduce((a, b) => a + b, 0) / played.length : 0;
  const variance = played.length ? played.reduce((a, d) => a + (d - mean) ** 2, 0) / played.length : 0;
  const avgBalance = s.cumulative.length ? s.cumulative.reduce((a, b) => a + b, 0) / s.cumulative.length : 0;
  return {
    avgBalance: r2(avgBalance),
    avgResult: r2(mean),
    variation: r2(Math.sqrt(variance)),
    lastChange: s.deltas.length ? s.deltas[s.deltas.length - 1] ?? 0 : 0,
  };
}

const signed = (n: number) => (n < 0 ? '-' : n > 0 ? '+' : '') + '$' + Math.abs(n).toLocaleString('es-AR');
const plain = (n: number) => '$' + Math.abs(n).toLocaleString('es-AR');

/** Texto para WhatsApp: todos, los jugadores elegidos (comparación) o, con uno solo, su detalle. */
export function buildEvolutionText(evo: BalanceEvolution, scopeName: string, playerIds: string[] = [], groupName?: string): string {
  const chosen = evo.players.filter(p => playerIds.includes(p.playerId));
  const one = chosen.length === 1 ? chosen[0] : undefined;
  const list = chosen.length > 1 ? chosen : evo.players;
  if (one) {
    const st = evolutionStats(one);
    const final = one.cumulative[one.cumulative.length - 1] ?? 0;
    let text = `📈 *${one.name}* — evolución de saldo\n_${scopeName}_\n\n`;
    text += `Saldo: *${signed(final)}* en ${one.games} ${one.games === 1 ? 'partida' : 'partidas'}\n`;
    text += `🔝 Punto más alto: ${signed(Math.max(0, ...one.cumulative))}\n`;
    text += `🔻 Punto más bajo: ${signed(Math.min(0, ...one.cumulative))}\n`;
    text += `\n📊 *Promedio y variación*\n`;
    text += `• Saldo promedio: ${signed(st.avgBalance)}\n`;
    text += `• Resultado medio por partida: ${signed(st.avgResult)}\n`;
    text += `• Variación (±): ${plain(st.variation)}\n`;
    const recent = evo.sessions.map((s, i) => ({ s, d: one.deltas[i] })).filter(x => x.d !== null).slice(-5).reverse();
    if (recent.length > 0) {
      text += `\n🃏 *Últimas partidas*\n`;
      recent.forEach(x => { text += `• ${x.s.name}: ${signed(x.d as number)}\n`; });
    }
    return text.trimEnd();
  }
  let text = `📈 *Evolución de saldos${groupName ? ` — ${groupName}` : ''}*\n_${scopeName}_\n\n`;
  if (list.length === 0) return text + 'Todavía no hay partidas cerradas.';
  text += `${evo.sessions.length} ${evo.sessions.length === 1 ? 'partida' : 'partidas'}${chosen.length > 1 ? ` · comparación de ${chosen.length} jugadores` : ''}\n\n`;
  list.forEach((p, i) => {
    const st = evolutionStats(p);
    const final = p.cumulative[p.cumulative.length - 1] ?? 0;
    text += `${i + 1}. ${p.name}: ${signed(final)} (prom. ${signed(st.avgResult)}/partida, ±${plain(st.variation)})\n`;
  });
  return text.trimEnd();
}
