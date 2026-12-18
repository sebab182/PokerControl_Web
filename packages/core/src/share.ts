import { calcDebts, calcParticipant } from './calc';
import type { DebtorGroup, Session } from './types';

export function formatDate(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleDateString('es-AR', { timeZone });
}

export function buildWhatsAppSummary(session: Session, timeZone?: string): string {
  let text = `🃏 *${session.name}* — ${formatDate(session.createdAt, timeZone)}\n\n`;

  const sorted = [...session.participants].sort(
    (a, b) => calcParticipant(b).balance - calcParticipant(a).balance,
  );

  sorted.forEach(p => {
    const { balance } = calcParticipant(p);
    if (p.finalAmount === null) {
      text += `👤 ${p.name}: sin resultado\n`;
    } else {
      const emoji = balance > 0 ? '🏆' : balance < 0 ? '💸' : '🤝';
      const sign = balance > 0 ? '+' : '';
      text += `${emoji} ${p.name}: ${sign}${balance.toLocaleString('es-AR')}$\n`;
    }
  });

  const debts = calcDebts(session);
  if (debts.length > 0) {
    text += `\n💳 *Pagos pendientes:*\n`;
    debts.forEach(d => {
      text += `• ${d.from} le paga $${d.amount.toLocaleString('es-AR')} a ${d.to}\n`;
    });
  }

  const pot = session.participants.reduce((sum, p) => sum + p.buys.reduce((s, b) => s + b.amount, 0), 0);
  text += `\n📊 Pozo total: $${pot.toLocaleString('es-AR')}`;
  return text;
}

export function buildPendingDebtsText(groups: DebtorGroup[]): string {
  if (groups.length === 0) return '🤝 No hay deudas pendientes.';

  let text = `💳 RESUMEN DE PAGOS PENDIENTES\n`;
  groups.forEach(group => {
    text += `\n${group.player.name} paga: $${group.totalPending.toLocaleString('es-AR')}\n`;
    const byCreditor: Record<string, { name: string; total: number }> = {};
    group.debts.forEach(d => {
      const key = d.toPlayer.id;
      if (!byCreditor[key]) byCreditor[key] = { name: d.toPlayer.name, total: 0 };
      byCreditor[key].total += d.pendingAmount;
    });
    Object.values(byCreditor).forEach(creditor => {
      text += `•  A ${creditor.name}: $${creditor.total.toLocaleString('es-AR')}\n`;
    });
  });
  return text;
}

const signed = (n: number) => (n < 0 ? '-' : n > 0 ? '+' : '') + '$' + Math.abs(n).toLocaleString('es-AR');

/** Ranking del alcance elegido (temporada o histórico) listo para WhatsApp. */
export function buildRankingText(
  entries: { name: string; balance: number }[],
  scopeName: string,
  groupName?: string,
): string {
  const MEDALS = ['🥇', '🥈', '🥉'];
  let text = `🏆 *Ranking${groupName ? ` — ${groupName}` : ''}*\n_${scopeName}_\n\n`;
  if (entries.length === 0) return text + 'Todavía no hay partidas cerradas.';
  entries.forEach((e, i) => {
    text += `${MEDALS[i] ?? `${i + 1}.`} ${e.name}: ${signed(e.balance)}\n`;
  });
  return text.trimEnd();
}

export interface PlayerShareInput {
  name: string;
  scopeName: string;
  seasonScoped: boolean;
  balance: number;
  best: { balance: number; sessionName: string } | null;
  worst: { balance: number; sessionName: string } | null;
  report: {
    avgBuysPerGame: number; rebuyRate: number; roi: number;
    longestWinStreak: number; longestLossStreak: number;
    currentStreak: { type: 'win' | 'loss' | 'none'; count: number };
  } | null;
}

/** Estadísticas de un jugador (balance, mejor/peor, compras y rachas) para WhatsApp. */
export function buildPlayerStatsText(p: PlayerShareInput): string {
  let text = `📊 *${p.name}* — ${p.scopeName}\n\n`;
  text += `${p.seasonScoped ? 'Balance de la temporada' : 'Balance histórico'}: *${signed(p.balance)}*\n`;
  if (p.best) text += `🏆 Mejor: ${signed(p.best.balance)} (${p.best.sessionName})\n`;
  if (p.worst) text += `💸 Peor: ${signed(p.worst.balance)} (${p.worst.sessionName})\n`;
  if (p.report) {
    const r = p.report;
    text += `\n🃏 *Compras y rachas*\n`;
    text += `• Compras por partida: ${r.avgBuysPerGame.toLocaleString('es-AR')}\n`;
    text += `• Recompra: ${r.rebuyRate}%\n`;
    text += `• Retorno: ${r.roi > 0 ? '+' : ''}${r.roi}%\n`;
    text += `• Mejor racha: ${r.longestWinStreak}\n`;
    text += `• Peor racha: ${r.longestLossStreak}\n`;
    if (r.currentStreak.count >= 2) {
      text += `• Racha actual: ${r.currentStreak.type === 'win' ? '🔥' : '🥶'} ${r.currentStreak.count}\n`;
    }
  }
  return text.trimEnd();
}
