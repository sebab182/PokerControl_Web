import { describe, expect, it } from 'vitest';
import {
  addManualDebt, applyMarkPaid, balanceEvolution, buildEvolutionText, pendingEvolution, seasonLedgerWindow, endOfDayAR, pendingView, resultsView, seriesStats, applyPayment, buildPlayerReport, buildPlayerStatsText, buildRankingText, buildWhatsAppSummary, calcDebts,
  calcParticipant, calcSession, canDeleteManualDebt, closeSeason, createSeason, debtsForPlayer,
  formatDate, generateDebtsFromSession, globalRanking, groupPendingByDebtor, hasDebtsToReorganize,
  MANUAL_DEBT_SESSION_ID, netDebts, parseAmount, pendingDebts, playerHistory, playerStats,
  reopenSeason, round2, SeasonRuleError, buildBalancesText, rankBalances, sumBalances, validatePayment,
} from './index';
import type { Debt, DebtTransaction, DomainContext, Participant, Season, Session } from './types';

let seq = 0;
const ctx: DomainContext = { newId: () => `id-${++seq}`, now: () => '2026-06-01T00:00:00.000Z' };
const ana = { id: '1', name: 'Ana' };
const beto = { id: '2', name: 'Beto' };
const caro = { id: '3', name: 'Caro' };

function participant(playerId: string, name: string, buys: number[], finalAmount: number | null): Participant {
  return {
    playerId, name, finalAmount,
    buys: buys.map(amount => ({ amount, timestamp: '2026-01-01T00:00:00.000Z' })),
  };
}

function closed(id: string, seasonId: string, date: string, participants: Participant[]): Session {
  return { id, name: `Partida ${id}`, createdAt: date, closedAt: date, status: 'closed', seasonId, participants };
}

const tx = (amount: number, from = beto, to = ana): DebtTransaction[] => [
  { from: from.name, fromId: from.id, to: to.name, toId: to.id, amount },
];
const s = (id: string) => ({ id, name: `Sesión ${id}` });

describe('calcParticipant / calcSession', () => {
  it('suma las compras y calcula el balance', () => {
    expect(calcParticipant(participant('1', 'Ana', [100, 50], 200)))
      .toEqual({ totalBought: 150, finalAmount: 200, balance: 50 });
  });
  it('trata finalAmount null como 0', () => {
    expect(calcParticipant(participant('1', 'Ana', [100], null)))
      .toEqual({ totalBought: 100, finalAmount: 0, balance: -100 });
  });
  it('detecta pozo exacto', () => {
    expect(calcSession({ participants: [participant('1', 'A', [100], 150), participant('2', 'B', [100], 50)] }))
      .toEqual({ totalPot: 200, totalOut: 200, diff: 0, status: 'ok' });
  });
  it('detecta sobrantes', () => {
    const r = calcSession({ participants: [participant('1', 'A', [100], 150), participant('2', 'B', [100], 100)] });
    expect(r.diff).toBe(50);
    expect(r.status).toBe('sobran');
  });
  it('detecta faltantes', () => {
    const r = calcSession({ participants: [participant('1', 'A', [100], 50), participant('2', 'B', [100], 100)] });
    expect(r.diff).toBe(-50);
    expect(r.status).toBe('faltan');
  });
});

describe('calcDebts', () => {
  it('genera una transacción entre dos jugadores', () => {
    expect(calcDebts({ participants: [participant('1', 'Ana', [100], 150), participant('2', 'Beto', [100], 50)] }))
      .toEqual([{ from: 'Beto', fromId: '2', to: 'Ana', toId: '1', amount: 50 }]);
  });
  it('minimiza transacciones', () => {
    const debts = calcDebts({
      participants: [participant('1', 'Ana', [100], 250), participant('2', 'Beto', [100], 50), participant('3', 'Caro', [100], 0)],
    });
    expect(debts).toHaveLength(2);
    expect(debts.reduce((sum, d) => sum + d.amount, 0)).toBe(150);
    expect(debts.every(d => d.to === 'Ana')).toBe(true);
  });
  it('ignora a los jugadores sin resultado', () => {
    expect(calcDebts({ participants: [participant('1', 'Ana', [100], 150), participant('2', 'Beto', [100], null)] })).toEqual([]);
  });
  it('no genera deudas si todos quedan saldados', () => {
    expect(calcDebts({ participants: [participant('1', 'Ana', [100], 100), participant('2', 'Beto', [100], 100)] })).toEqual([]);
  });
  it('devuelve vacío sin participantes', () => {
    expect(calcDebts({ participants: [] })).toEqual([]);
  });
});

describe('montos', () => {
  it('acepta coma, punto y miles', () => {
    expect(parseAmount('20,5')).toBe(20.5);
    expect(parseAmount('20.5')).toBe(20.5);
    expect(parseAmount('1.500,50')).toBe(1500.5);
    expect(parseAmount('abc')).toBeNull();
    expect(parseAmount('')).toBeNull();
  });
  it('round2 elimina residuos de punto flotante', () => {
    expect(round2(300.3 - 100.1 - 200.2)).toBe(0);
  });
});

describe('generateDebtsFromSession', () => {
  it('crea una deuda pendiente', () => {
    const debts = generateDebtsFromSession([], s('s1'), tx(50), ctx);
    expect(debts).toHaveLength(1);
    expect(debts[0]).toMatchObject({ sessionId: 's1', fromPlayer: beto, toPlayer: ana, pendingAmount: 50, status: 'pending' });
  });
  it('netea con deudas pendientes del mismo par', () => {
    const first = generateDebtsFromSession([], s('s1'), tx(50), ctx);
    const all = generateDebtsFromSession(first, s('s2'), tx(30), ctx);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ pendingAmount: 80, isConsolidated: true });
  });
  it('invierte el sentido cuando la deuda se da vuelta', () => {
    const first = generateDebtsFromSession([], s('s1'), tx(50), ctx);
    const all = generateDebtsFromSession(first, s('s2'), tx(80, ana, beto), ctx);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ fromPlayer: ana, toPlayer: beto, pendingAmount: 30 });
  });
  it('paridad: un neto menor a 1 elimina el par', () => {
    const first = generateDebtsFromSession([], s('s1'), tx(50), ctx);
    expect(generateDebtsFromSession(first, s('s2'), tx(50, ana, beto), ctx)).toEqual([]);
  });
  it('bug 3: una consolidada que hereda pagos queda partial', () => {
    const [d] = generateDebtsFromSession([], s('s1'), tx(100), ctx);
    const paid = applyPayment(d, 40, '', ctx.now());
    const [merged] = generateDebtsFromSession([paid], s('s2'), tx(30), ctx);
    expect(merged).toMatchObject({ status: 'partial', pendingAmount: 90, originalAmount: 130 });
    expect(merged.payments).toHaveLength(1);
  });
});

describe('pagos', () => {
  const debt = (): Debt => generateDebtsFromSession([], s('s1'), tx(100), ctx)[0];
  it('un pago parcial deja partial', () => {
    const u = applyPayment(debt(), 40, '', ctx.now());
    expect(u).toMatchObject({ status: 'partial', pendingAmount: 60 });
    expect(u.payments).toHaveLength(1);
  });
  it('cubrir todo deja paid', () => {
    expect(applyPayment(debt(), 100, '', ctx.now())).toMatchObject({ status: 'paid', pendingAmount: 0 });
  });
  it('recorta el sobrepago', () => {
    expect(applyPayment(debt(), 999, '', ctx.now())).toMatchObject({ status: 'paid', pendingAmount: 0 });
  });
  it('markPaid salda el resto', () => {
    const u = applyMarkPaid(applyPayment(debt(), 40, '', ctx.now()), ctx.now());
    expect(u).toMatchObject({ status: 'paid', pendingAmount: 0 });
    expect(u.payments[1]).toMatchObject({ amount: 60, note: 'Saldado' });
  });
  it('un residuo de punto flotante no deja la deuda partial', () => {
    let d: Debt = { ...debt(), originalAmount: 300.3, pendingAmount: 300.3 };
    d = applyPayment(d, 100.1, '', ctx.now());
    d = applyPayment(d, 200.2, '', ctx.now());
    expect(d).toMatchObject({ status: 'paid', pendingAmount: 0 });
  });
  it('recorta la nota', () => {
    expect(applyPayment(debt(), 1, '  efectivo ', ctx.now()).payments[0].note).toBe('efectivo');
  });
});

describe('consultas de deudas', () => {
  it('excluye las saldadas', () => {
    const [d] = generateDebtsFromSession([], s('s1'), tx(50), ctx);
    expect(pendingDebts([applyMarkPaid(d, ctx.now())])).toHaveLength(0);
  });
  it('separa lo que debe de lo que le deben', () => {
    const debts = generateDebtsFromSession([], s('s1'), tx(50), ctx);
    expect(debtsForPlayer(debts, ana.id).owed).toHaveLength(1);
    expect(debtsForPlayer(debts, ana.id).owes).toHaveLength(0);
    expect(debtsForPlayer(debts, beto.id).owes).toHaveLength(1);
  });
  it('agrupa por deudor con el mayor total primero', () => {
    const debts = generateDebtsFromSession([], s('s1'), [...tx(50), ...tx(90, caro, ana)], ctx);
    const groups = groupPendingByDebtor(debts);
    expect(groups.map(g => g.player.id)).toEqual([caro.id, beto.id]);
    expect(groups[0].totalPending).toBe(90);
  });
});

describe('hasDebtsToReorganize', () => {
  const raw = (id: string, amount: number): Debt => ({
    id, fromPlayer: beto, toPlayer: ana, sessionId: id, sessionName: id, originalAmount: amount, pendingAmount: amount,
    status: 'pending', payments: [], createdAt: ctx.now(), isConsolidated: false, manualAmount: 0,
  });
  it('da false en el flujo normal', () => {
    const first = generateDebtsFromSession([], s('s1'), tx(50), ctx);
    expect(hasDebtsToReorganize(generateDebtsFromSession(first, s('s2'), tx(30), ctx))).toBe(false);
  });
  it('da false sin deudas', () => {
    expect(hasDebtsToReorganize([])).toBe(false);
  });
  it('da true con 2 o más sin netear del mismo par', () => {
    const debts = [raw('d1', 50), raw('d2', 30)];
    expect(hasDebtsToReorganize(debts)).toBe(true);
    expect(netDebts(debts, ctx)).toHaveLength(1);
  });
});

describe('deudas manuales', () => {
  it('crea una deuda con sessionId de ajuste previo', () => {
    const [d] = addManualDebt([], { fromPlayer: beto, toPlayer: ana, amount: 40, description: 'Asado' }, ctx);
    expect(d).toMatchObject({ sessionId: MANUAL_DEBT_SESSION_ID, sessionName: 'Asado', pendingAmount: 40, status: 'pending', manualAmount: 40 });
    expect(canDeleteManualDebt(d)).toBe(true);
  });
  it('usa "Ajuste previo" sin descripción', () => {
    expect(addManualDebt([], { fromPlayer: beto, toPlayer: ana, amount: 10 }, ctx)[0].sessionName).toBe('Ajuste previo');
  });
  it('se netea y la consolidada conserva la marca, sin poder borrarse', () => {
    const first = generateDebtsFromSession([], s('s1'), tx(30), ctx);
    const [merged, ...rest] = addManualDebt(first, { fromPlayer: beto, toPlayer: ana, amount: 20 }, ctx);
    expect(rest).toHaveLength(0);
    expect(merged).toMatchObject({ pendingAmount: 50, isConsolidated: true, sessionId: MANUAL_DEBT_SESSION_ID, manualAmount: 20 });
    expect(canDeleteManualDebt(merged)).toBe(false);
  });
  it('no se borra una deuda de partida', () => {
    expect(canDeleteManualDebt(generateDebtsFromSession([], s('s1'), tx(30), ctx)[0])).toBe(false);
  });
});

describe('playerStats y ranking', () => {
  const sessions = [
    closed('a', 't1', '2026-01-01T22:00:00.000Z', [participant('1', 'Ana', [100], 200), participant('2', 'Beto', [100], 0)]),
    closed('b', 't2', '2026-02-01T22:00:00.000Z', [participant('1', 'Ana', [100], 50), participant('2', 'Beto', [100], 150)]),
  ];
  const players = [{ id: '1', name: 'Ana', createdAt: '' }, { id: '2', name: 'Beto', createdAt: '' }];

  it('acota el historial a la temporada', () => {
    expect(playerHistory(sessions, '1', 't1').map(h => h.sessionId)).toEqual(['a']);
    expect(playerHistory(sessions, '1').map(h => h.sessionId)).toEqual(['b', 'a']);
  });
  it('una partida anulada no cuenta en el historial ni en el ranking', () => {
    const withVoided = [...sessions, { ...closed('v', 't1', '2026-03-01T22:00:00.000Z', [participant('1', 'Ana', [100], 900), participant('2', 'Beto', [100], 0)]), status: 'voided' as const }];
    expect(playerHistory(withVoided, '1').map(h => h.sessionId)).toEqual(['b', 'a']);
    expect(globalRanking(players, withVoided, [])).toEqual(globalRanking(players, sessions, []));
  });
  it('una partida de blackjack se registra aparte: no cuenta en el historial, el ranking ni las estadísticas', () => {
    const withBlackjack = [...sessions, { ...closed('bj', 't1', '2026-03-01T22:00:00.000Z', [participant('1', 'Ana', [1000], 2000), participant('2', 'Beto', [1000], 0)]), game: 'blackjack' as const }];
    expect(playerHistory(withBlackjack, '1').map(h => h.sessionId)).toEqual(['b', 'a']);
    expect(globalRanking(players, withBlackjack, [])).toEqual(globalRanking(players, sessions, []));
    expect(playerStats(players[0], '1', withBlackjack, [])).toEqual(playerStats(players[0], '1', sessions, []));
    // Quien solo jugó blackjack no tiene estadísticas.
    const onlyBj = [{ ...closed('bj', 't1', '2026-03-01T22:00:00.000Z', [participant('1', 'Ana', [1000], 2000), participant('2', 'Beto', [1000], 0)]), game: 'blackjack' as const }];
    expect(playerStats(players[0], '1', onlyBj, [])).toBeNull();
    expect(buildPlayerReport('1', onlyBj)).toBeNull();
  });
  it('las partidas de ruleta también se registran aparte y no cuentan en las estadísticas', () => {
    const roulette = [{ ...closed('ru', 't1', '2026-03-01T22:00:00.000Z', [participant('1', 'Ana', [], 300), participant('2', 'Beto', [], -300)]), game: 'roulette' as const }];
    expect(playerHistory([...sessions, ...roulette], '1').map(h => h.sessionId)).toEqual(['b', 'a']);
    expect(playerStats(players[0], '1', roulette, [])).toBeNull();
    expect(buildPlayerReport('1', roulette)).toBeNull();
    expect(globalRanking(players, [...sessions, ...roulette], [])).toEqual(globalRanking(players, sessions, []));
  });
  it('devuelve null sin actividad', () => {
    expect(playerStats(undefined, '9', sessions, [])).toBeNull();
  });
  it('calcula totales, mejor y peor partida', () => {
    expect(playerStats(players[0], '1', sessions, [])).toMatchObject({
      totalGames: 2, wins: 1, losses: 1, ties: 0, winRate: 50, sessionBalance: 50, totalBalance: 50,
      bestGame: { sessionId: 'a' }, worstGame: { sessionId: 'b' },
    });
  });
  it('los ajustes y deudas manuales son globales', () => {
    const debts = addManualDebt([], { fromPlayer: beto, toPlayer: ana, amount: 40 }, ctx);
    const adjusted = { ...players[0], adjustments: [{ id: 'x', description: '', amount: 10, date: ctx.now() }] };
    expect(playerStats(adjusted, '1', sessions, debts, 't1')).toMatchObject({
      sessionBalance: 100, adjustmentsTotal: 10, manualDebtsNet: 40, totalBalance: 150,
    });
    expect(playerStats(players[1], '2', sessions, debts)?.manualDebtsNet).toBe(-40);
  });
  it('manualDebtsNet usa lo pendiente', () => {
    const [d] = addManualDebt([], { fromPlayer: beto, toPlayer: ana, amount: 40 }, ctx);
    expect(playerStats(players[0], '1', sessions, [applyPayment(d, 15, '', ctx.now())])?.manualDebtsNet).toBe(25);
    expect(playerStats(players[0], '1', sessions, [applyMarkPaid(d, ctx.now())])?.manualDebtsNet).toBe(0);
  });
  it('bug 9: una consolidada no suma dos veces la parte de partida', () => {
    const one = [closed('c', 't1', '2026-01-01T22:00:00.000Z', [participant('1', 'Ana', [100], 200), participant('2', 'Beto', [100], 0)])];
    const first = generateDebtsFromSession([], s('c'), tx(100), ctx);
    const debts = addManualDebt(first, { fromPlayer: beto, toPlayer: ana, amount: 50 }, ctx);
    expect(playerStats(players[0], '1', one, debts)).toMatchObject({ sessionBalance: 100, manualDebtsNet: 50, totalBalance: 150 });
    expect(playerStats(players[1], '2', one, debts)).toMatchObject({ sessionBalance: -100, manualDebtsNet: -50, totalBalance: -150 });
  });
  it('bug 9: conserva el signo si la manual iba en sentido contrario', () => {
    const first = generateDebtsFromSession([], s('c'), tx(100), ctx); // Beto → Ana 100
    const debts = addManualDebt(first, { fromPlayer: ana, toPlayer: beto, amount: 30 }, ctx); // Ana → Beto 30
    expect(debts[0]).toMatchObject({ fromPlayer: beto, pendingAmount: 70, manualAmount: -30 });
    expect(playerStats(players[0], '1', [], debts)?.manualDebtsNet).toBe(-30);
    expect(playerStats(players[1], '2', [], debts)?.manualDebtsNet).toBe(30);
  });
  it('ranking por temporada usa sessionBalance e incluye solo a quienes jugaron', () => {
    const ranking = globalRanking([...players, { id: '3', name: 'Caro', createdAt: '' }], sessions, [], 't2');
    expect(ranking.map(r => r.playerId)).toEqual(['2', '1']);
  });
  it('ranking histórico incluye ajustes y excluye archivados, sin cambiar los balances de los demás', () => {
    const ranking = globalRanking([
      { ...players[1], archivedAt: ctx.now() },
      { ...players[0], adjustments: [{ id: 'x', description: '', amount: 500, date: ctx.now() }] },
    ], sessions, []);
    expect(ranking).toHaveLength(1);
    expect(ranking[0]).toMatchObject({ playerId: '1', totalBalance: 550 });
  });
});

describe('buildPlayerReport', () => {
  const at = (day: number) => `2026-03-${String(day).padStart(2, '0')}T22:00:00.000Z`;
  const buys = (...minutes: number[]) => minutes.map(m => ({ amount: 100, timestamp: new Date(Date.parse(at(1)) + m * 60000).toISOString() }));
  const sessions: Session[] = [
    closed('1', 't', at(1), [{ playerId: '1', name: 'Ana', finalAmount: 0, buys: buys(0) }]),
    closed('2', 't', at(2), [{ playerId: '1', name: 'Ana', finalAmount: 0, buys: buys(0) }]),
    closed('3', 't', at(3), [{ playerId: '1', name: 'Ana', finalAmount: 700, buys: buys(0, 30) }]),
    closed('4', 't', at(4), [{ playerId: '1', name: 'Ana', finalAmount: 200, buys: buys(0) }]),
  ];
  it('devuelve null si no jugó', () => {
    expect(buildPlayerReport('9', sessions)).toBeNull();
  });
  it('calcula compras, retorno, rachas y remontadas', () => {
    expect(buildPlayerReport('1', sessions)).toMatchObject({
      games: 4, avgBuysPerGame: 1.3, rebuyRate: 25, roi: 80, lowestCumulative: -200,
      nightComebacks: 1, longestWinStreak: 2, longestLossStreak: 2,
      currentStreak: { type: 'win', count: 2 },
      recoveries: [{ lowestBalance: -200, gamesToRecover: 1 }],
    });
  });
});

describe('temporadas', () => {
  const base = (): Season[] => createSeason([], 'Temporada 1', ctx).seasons;
  it('crear cierra la activa', () => {
    const { seasons, created } = createSeason(base(), ' T2 ', ctx);
    expect(created.name).toBe('T2');
    expect(seasons.filter(x => x.status === 'active').map(x => x.id)).toEqual([created.id]);
    expect(seasons[0].closedAt).toBe(ctx.now());
  });
  it('sin nombre usa Temporada N+1', () => {
    expect(createSeason(base(), '  ', ctx).created.name).toBe('Temporada 2');
  });
  it('cerrar deja sin activa y falla si ya está cerrada', () => {
    const list = base();
    const after = closeSeason(list, list[0].id, ctx.now());
    expect(after.every(x => x.status === 'closed')).toBe(true);
    expect(() => closeSeason(after, list[0].id, ctx.now())).toThrow(SeasonRuleError);
    expect(() => closeSeason(list, 'nada', ctx.now())).toThrow('Temporada no encontrada.');
  });
  it('reabrir activa la elegida y cierra la otra', () => {
    const { seasons, created } = createSeason(base(), 'T2', ctx);
    const after = reopenSeason(seasons, seasons[0].id, ctx.now());
    expect(after[0]).toMatchObject({ status: 'active', closedAt: null });
    expect(after.find(x => x.id === created.id)?.status).toBe('closed');
  });
  it('reabrir la activa no cambia nada', () => {
    const list = base();
    expect(reopenSeason(list, list[0].id, ctx.now())).toBe(list);
  });
});

describe('compartir y zona horaria', () => {
  it('antepone + a los balances positivos', () => {
    const text = buildWhatsAppSummary({
      id: 'x', name: 'Viernes', createdAt: '2026-01-01T00:00:00.000Z', status: 'closed',
      participants: [participant('1', 'Ana', [100], 150), participant('2', 'Beto', [100], 50)],
    });
    expect(text).toContain('Ana: +50$');
    expect(text).toContain('Beto: -50$');
  });
  it('una noche de las 22:00 en Buenos Aires conserva su día local con servidor en UTC', () => {
    expect(formatDate('2026-03-07T01:00:00.000Z', 'America/Argentina/Buenos_Aires')).toBe('6/3/2026');
    expect(formatDate('2026-03-07T01:00:00.000Z', 'UTC')).toBe('7/3/2026');
  });
});

describe('saldos', () => {
  const row = (playerId: string, name: string, balance: number) => ({ playerId, name, balance });
  it('ordena del que más cobra al que más debe, desempatando por nombre', () => {
    const ranked = rankBalances([row('1', 'Caro', -30), row('2', 'Beto', 50), row('3', 'Ana', 50), row('4', 'Dani', 0)]);
    expect(ranked.map(r => r.name)).toEqual(['Ana', 'Beto', 'Dani', 'Caro']);
  });
  it('suma movimientos con signo por jugador sin arrastrar error de coma flotante', () => {
    const totals = sumBalances([
      { playerId: 'a', amount: 0.1 }, { playerId: 'a', amount: 0.2 }, { playerId: 'b', amount: -5 },
    ]);
    expect(totals.get('a')).toBe(0.3);
    expect(totals.get('b')).toBe(-5);
  });
  it('un pago solo vale del deudor al acreedor y dentro de ambos saldos', () => {
    expect(validatePayment(-50, 80, 50)).toBeNull();
    expect(validatePayment(-50, 80, 51)).toMatch(/supera/);
    expect(validatePayment(-50, 30, 40)).toMatch(/supera/);
    expect(validatePayment(10, 80, 5)).toMatch(/no tiene deuda/);
    expect(validatePayment(-50, -5, 5)).toMatch(/no tiene saldo/);
  });
  it('el texto para compartir omite los saldos en cero', () => {
    const text = buildBalancesText([row('1', 'Ana', 50), row('2', 'Beto', -50), row('3', 'Caro', 0)], n => `$${n}`);
    expect(text).toContain('Ana: cobra $50');
    expect(text).toContain('Beto: debe $50');
    expect(text).not.toContain('Caro');
    expect(buildBalancesText([row('1', 'Ana', 0)], n => `$${n}`)).toContain('en cero');
  });
});

describe('compartir ranking y estadísticas de jugador', () => {
  it('arma el ranking con medallas y signo', () => {
    const t = buildRankingText([
      { name: 'Ana', balance: 500 }, { name: 'Beto', balance: -200 },
      { name: 'Caro', balance: 0 }, { name: 'Dani', balance: -300 },
    ], 'Temporada 1', 'Los Pibes');
    expect(t).toContain('🥇 Ana: +$500');
    expect(t).toContain('🥈 Beto: -$200');
    expect(t).toContain('🥉 Caro: $0');
    expect(t).toContain('4. Dani: -$300');
    expect(t).toContain('Temporada 1');
  });
  it('estadísticas del jugador sin deudas', () => {
    const t = buildPlayerStatsText({
      name: 'Ana', scopeName: 'Histórico', seasonScoped: false, balance: 1500,
      best: { balance: 800, sessionName: 'Viernes' }, worst: { balance: -300, sessionName: 'Sábado' },
      report: {
        avgBuysPerGame: 1.5, rebuyRate: 50, roi: 12, longestWinStreak: 3, longestLossStreak: 2,
        currentStreak: { type: 'win', count: 2 },
      },
    });
    expect(t).toContain('Balance histórico: *+$1.500*');
    expect(t).toContain('Mejor: +$800 (Viernes)');
    expect(t).toContain('Peor: -$300 (Sábado)');
    expect(t).toContain('Mejor racha: 3');
    expect(t).toContain('Racha actual: 🔥 2');
    expect(t.toLowerCase()).not.toContain('debe');
  });
});

describe('evolución de saldos', () => {
  const players = [{ ...ana, createdAt: '', archivedAt: null, linked: false, adjustments: [] }, { ...beto, createdAt: '', archivedAt: null, linked: false, adjustments: [] }, { ...caro, createdAt: '', archivedAt: '2026-01-01', linked: false, adjustments: [] }];
  const sessions = [
    closed('b', 's1', '2026-02-01T00:00:00.000Z', [participant('1', 'Ana', [100], 50), participant('2', 'Beto', [100], 150)]),
    closed('a', 's1', '2026-01-01T00:00:00.000Z', [participant('1', 'Ana', [100], 130), participant('2', 'Beto', [100], 70)]),
    closed('c', 's2', '2026-03-01T00:00:00.000Z', [participant('1', 'Ana', [100], 200), participant('3', 'Caro', [100], 0)]),
  ];
  it('acumula en orden cronológico y repite el saldo cuando no jugó', () => {
    const e = balanceEvolution(players, sessions);
    expect(e.sessions.map(s => s.id)).toEqual(['a', 'b', 'c']);
    const a = e.players.find(p => p.name === 'Ana')!;
    expect(a.deltas).toEqual([30, -50, 100]);
    expect(a.cumulative).toEqual([30, -20, 80]);
    const b = e.players.find(p => p.name === 'Beto')!;
    expect(b.deltas).toEqual([-30, 50, null]);
    expect(b.cumulative).toEqual([-30, 20, 20]);
    expect(e.players.map(p => p.name)).toEqual(['Ana', 'Beto']); // Caro está archivada; ordena por saldo final
  });
  it('con temporada solo cuenta esa temporada', () => {
    const e = balanceEvolution(players, sessions, 's1');
    expect(e.sessions.map(s => s.id)).toEqual(['a', 'b']);
    expect(e.players.find(p => p.name === 'Ana')!.cumulative).toEqual([30, -20]);
  });
  it('sin partidas devuelve vacío y no cuenta las anuladas ni las abiertas', () => {
    expect(balanceEvolution(players, [])).toEqual({ sessions: [], players: [] });
    const voided = { ...sessions[0], status: 'voided' as const };
    expect(balanceEvolution(players, [voided]).players).toEqual([]);
  });
  it('estadísticas de una serie: promedio, variación, mínimo y máximo', () => {
    expect(seriesStats([30, -20, 80])).toEqual({ last: 80, avg: 30, variation: 40.82, min: -20, max: 80 });
    expect(seriesStats([])).toEqual({ last: 0, avg: 0, variation: 0, min: 0, max: 0 });
  });
  it('arma el texto de todos, de una comparación y de un jugador', () => {
    const view = resultsView(balanceEvolution(players, sessions));
    const all = buildEvolutionText(view, 'Temporada 1', 'Resultados de partidas', [], 'Los Pibes');
    expect(all).toContain('1. *Ana*: +$80');
    expect(all).toContain('Promedio +$');
    expect(all).not.toContain('ariación');
    expect(all).not.toMatch(/movimiento/i);
    expect(all).toContain('2. *Beto*: +$20');
    const one = buildEvolutionText(view, 'Temporada 1', 'Resultados de partidas', ['1']);
    expect(one).toContain('Saldo actual: *+$80*');
    expect(one).toContain('Saldo promedio:');
    expect(one).not.toContain('ariación');
    expect(one).toContain('Últimos cambios');
    const pair = buildEvolutionText(view, 'Temporada 1', 'Resultados de partidas', ['1', '2']);
    expect(pair).toContain('Comparación de 2 jugadores');
    expect(pair).not.toContain('Caro');
    expect(buildEvolutionText({ points: [], players: [] }, 'X', 'Y')).toContain('Todavía no hay datos');
  });
});

describe('saldo pendiente (libro de movimientos)', () => {
  const pl = [
    { ...ana, createdAt: '', archivedAt: null, linked: false, adjustments: [] },
    { ...beto, createdAt: '', archivedAt: null, linked: false, adjustments: [] },
  ];
  const sess = [
    { id: 's1', name: 'Viernes', status: 'closed' as const, seasonId: 't1', createdAt: '2020-01-01T00:00:00.000Z', closedAt: '2026-01-02T00:00:00.000Z' },
    { id: 's2', name: 'Sábado', status: 'closed' as const, seasonId: 't1', createdAt: '2020-01-01T00:00:00.000Z', closedAt: '2026-01-04T00:00:00.000Z' },
    { id: 's3', name: 'Anulada', status: 'voided' as const, seasonId: 't1', createdAt: '2020-01-01T00:00:00.000Z', closedAt: '2026-01-06T00:00:00.000Z' },
    { id: 's4', name: 'Otra temporada', status: 'closed' as const, seasonId: 't0', createdAt: '2020-01-01T00:00:00.000Z', closedAt: '2025-06-01T00:00:00.000Z' },
  ];
  const e = (id: number, playerId: string, kind: 'session' | 'payment' | 'adjustment', amount: number, at: string, extra: object = {}) =>
    ({ id, playerId, kind, amount, sessionId: null, paymentId: null, note: '', createdAt: at, ...extra });
  const ledger = [
    e(1, '1', 'session', 80, '2026-01-02T00:00:00.000Z', { sessionId: 's1' }), e(2, '2', 'session', -80, '2026-01-02T00:00:00.000Z', { sessionId: 's1' }),
    e(3, '2', 'payment', 30, '2026-01-03T00:00:00.000Z', { paymentId: 'p1' }), e(4, '1', 'payment', -30, '2026-01-03T00:00:00.000Z', { paymentId: 'p1' }),
    e(5, '1', 'session', -50, '2026-01-04T00:00:00.000Z', { sessionId: 's2' }), e(6, '2', 'session', 50, '2026-01-04T00:00:00.000Z', { sessionId: 's2' }),
    e(7, '2', 'adjustment', -10, '2026-01-05T00:00:00.000Z', { note: 'actualización manual' }),
    e(8, '1', 'session', 999, '2026-01-06T00:00:00.000Z', { sessionId: 's3' }), e(9, '1', 'adjustment', -999, '2026-01-06T00:00:01.000Z', { sessionId: 's3', note: 'anulación' }),
    e(10, '1', 'session', 5, '2025-06-01T00:00:00.000Z', { sessionId: 's4' }),
  ];
  it('suma partidas, pagos y ajustes en orden y termina en el saldo de cada uno', () => {
    const r = pendingEvolution(ledger, sess, pl);
    expect(r.points.map(p => p.label)).toEqual(['Otra temporada', 'Viernes', 'Pago: Beto → Ana', 'Sábado', 'Ajuste de saldos']);
    const a = r.players.find(p => p.name === 'Ana')!;
    const b = r.players.find(p => p.name === 'Beto')!;
    expect(a.values).toEqual([5, 85, 55, 5, 5]);
    expect(b.values).toEqual([0, -80, -50, 0, -10]);
    // Igual que la pantalla Saldos: la anulada no suma.
    const total = (id: string) => ledger.filter(x => x.playerId === id && x.sessionId !== 's3').reduce((s, x) => s + x.amount, 0);
    expect(a.values.at(-1)).toBe(total('1'));
    expect(b.values.at(-1)).toBe(total('2'));
  });
  it('con temporada arranca del saldo con que llegó y cuenta su período', () => {
    const r = pendingEvolution(ledger, sess, pl, { seasonId: 't1', from: '2026-01-01T00:00:00.000Z', to: null });
    expect(r.points.map(p => p.label)).toEqual(['Saldo inicial', 'Viernes', 'Pago: Beto → Ana', 'Sábado', 'Ajuste de saldos']);
    // Ana llegó con +5 de la temporada anterior.
    expect(r.players.find(p => p.name === 'Ana')!.values).toEqual([5, 85, 55, 5, 5]);
    expect(r.players.find(p => p.name === 'Beto')!.values).toEqual([0, -80, -50, 0, -10]);
    const cut = pendingEvolution(ledger, sess, pl, { seasonId: 't1', from: '2026-01-01T00:00:00.000Z', to: '2026-01-03T12:00:00.000Z' });
    expect(cut.points.map(p => p.label)).toEqual(['Saldo inicial', 'Viernes', 'Pago: Beto → Ana', 'Sábado']);
  });
  it('usa la fecha de la partida, no la del registro, para ubicarla en su temporada', () => {
    const seasons = [
      { id: 't1', createdAt: '2026-01-01T00:00:00.000Z', closedAt: '2026-01-10T15:00:00.000Z' },
      { id: 't2', createdAt: '2026-01-10T16:00:00.000Z', closedAt: null },
    ];
    // El libro se completó mucho después (migración): los registros llevan una fecha posterior a la de las partidas.
    const late = '2026-06-01T00:00:00.000Z';
    const ls = [
      e(1, '1', 'session', 80, late, { sessionId: 'p1' }), e(2, '2', 'session', -80, late, { sessionId: 'p1' }),
      e(3, '1', 'session', 10, late, { sessionId: 'v1' }), e(4, '2', 'session', -10, late, { sessionId: 'v1' }),
    ];
    const ss = [
      { id: 'p1', name: 'P1', status: 'closed' as const, seasonId: 't1', createdAt: '2026-01-05T14:00:00.000Z', closedAt: '2026-01-05T15:00:00.000Z' },
      { id: 'v1', name: 'V1', status: 'closed' as const, seasonId: 't2', createdAt: '2026-01-20T14:00:00.000Z', closedAt: '2026-01-20T15:00:00.000Z' },
    ];
    const empty = pendingEvolution(ls.slice(0, 2), ss, pl, { seasonId: 't2', ...seasonLedgerWindow(seasons, 't2') });
    expect(empty.points.map(p => p.label)).toEqual(['Saldo inicial']);
    expect(empty.players.find(p => p.name === 'Ana')!.values).toEqual([80]);
    const full = pendingEvolution(ls, ss, pl, { seasonId: 't2', ...seasonLedgerWindow(seasons, 't2') });
    expect(full.players.find(p => p.name === 'Ana')!.values).toEqual([80, 90]);
    expect(full.points[1].date).toBe('2026-01-20T15:00:00.000Z');
  });
  it('sin saldo previo no hay «Saldo inicial»', () => {
    const r = pendingEvolution(ledger, sess, pl, { seasonId: 't1', from: '2025-01-01T00:00:00.000Z' });
    expect(r.points[0].label).not.toBe('Saldo inicial');
  });
  it('el período de una temporada va del final del día de cierre de la anterior al final del día de su cierre', () => {
    const seasons = [
      { id: 'a', createdAt: '2025-09-01T12:00:00.000Z', closedAt: '2025-12-20T15:00:00.000Z' },
      { id: 'b', createdAt: '2025-12-20T16:00:00.000Z', closedAt: null },
    ];
    expect(endOfDayAR('2025-12-20T15:00:00.000Z')).toBe('2025-12-21T02:59:59.999Z');
    expect(seasonLedgerWindow(seasons, 'a')).toEqual({ from: undefined, to: '2025-12-21T02:59:59.999Z' });
    expect(seasonLedgerWindow(seasons, 'b')).toEqual({ from: '2025-12-21T02:59:59.999Z', to: null });
  });
  it('un pago del día del cierre queda en la temporada que cerró y la siguiente arranca con ese saldo', () => {
    const seasons = [
      { id: 't1', createdAt: '2026-01-01T00:00:00.000Z', closedAt: '2026-01-10T15:00:00.000Z' },
      { id: 't2', createdAt: '2026-01-10T16:00:00.000Z', closedAt: null },
    ];
    const ls = [
      e(1, '1', 'session', 80, '2026-01-05T15:00:00.000Z', { sessionId: 's1' }), e(2, '2', 'session', -80, '2026-01-05T15:00:00.000Z', { sessionId: 's1' }),
      // Pago el mismo día del cierre, pero después de cerrar (y de crear la temporada nueva).
      e(3, '2', 'payment', 30, '2026-01-10T20:00:00.000Z', { paymentId: 'p' }), e(4, '1', 'payment', -30, '2026-01-10T20:00:00.000Z', { paymentId: 'p' }),
      e(5, '1', 'session', 10, '2026-01-20T15:00:00.000Z', { sessionId: 's5' }), e(6, '2', 'session', -10, '2026-01-20T15:00:00.000Z', { sessionId: 's5' }),
    ];
    const ss = [{ id: 's1', name: 'P1', status: 'closed' as const, seasonId: 't1', createdAt: '2020-01-01T00:00:00.000Z', closedAt: '2026-01-05T15:00:00.000Z' }, { id: 's5', name: 'V1', status: 'closed' as const, seasonId: 't2', createdAt: '2020-01-01T00:00:00.000Z', closedAt: '2026-01-20T15:00:00.000Z' }];
    const first = pendingEvolution(ls, ss, pl, { seasonId: 't1', ...seasonLedgerWindow(seasons, 't1') });
    expect(first.players.find(p => p.name === 'Ana')!.values.at(-1)).toBe(50);
    const next = pendingEvolution(ls, ss, pl, { seasonId: 't2', ...seasonLedgerWindow(seasons, 't2') });
    expect(next.points.map(p => p.label)).toEqual(['Saldo inicial', 'V1']);
    expect(next.players.find(p => p.name === 'Ana')!.values).toEqual([50, 60]);
    expect(next.players.find(p => p.name === 'Beto')!.values).toEqual([-50, -60]);
  });
  it('el texto de una temporada nueva incluye el saldo inicial', () => {
    const seasons = [
      { id: 't1', createdAt: '2026-01-01T00:00:00.000Z', closedAt: '2026-01-10T15:00:00.000Z' },
      { id: 't2', createdAt: '2026-01-10T16:00:00.000Z', closedAt: null },
    ];
    const v = pendingView(pendingEvolution(ledger, sess, pl, { seasonId: 't2', ...seasonLedgerWindow(seasons, 't2') }));
    const all = buildEvolutionText(v, 'Verano', 'Saldo pendiente');
    expect(all).toContain('Inicial ');
    expect(buildEvolutionText(v, 'Verano', 'Saldo pendiente', [v.players[0].playerId])).toContain('Saldo inicial:');
  });
  it('la vista del saldo pendiente muestra «—» donde no hubo cambio', () => {
    const v = pendingView(pendingEvolution(ledger, sess, pl, { seasonId: 't1', from: '2026-01-01T00:00:00.000Z' }));
    expect(v.players.find(p => p.name === 'Ana')!.changes).toEqual([5, 80, -30, -50, null]);
  });
});
