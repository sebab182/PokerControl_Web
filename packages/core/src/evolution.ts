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
