/**
 * Tragamonedas de póker «contra todos» sobre la mesa online (ver packages/core/src/slots): cada conectado gira cuando
 * quiere, sin turnos ni rondas. Lo que gana o pierde lo ponen o se lo llevan los demás del grupo en partes iguales. El
 * pozo es del grupo (lo comparten todas sus máquinas) y sigue de una partida a la otra. No hay compra inicial (ver game-nets.ts).
 *
 * Este módulo no importa nada de table.ts: table.ts lo llama (girar y vista).
 */

import { randomInt } from 'node:crypto';
import { SlotsError, drawSpin, settleSpin } from '@pokercontrol/core';
import type { ApiSlotSpin, ApiSlotsView } from '@pokercontrol/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import * as schema from '../db/schema';
import { ApiError } from '../errors';
import type { Conn, Tx } from '../repo';
import { gameNets, plays } from './game-nets';

type TableRow = typeof schema.pokerTables.$inferSelect;
type SeatRow = typeof schema.pokerSeats.$inferSelect;
type SpinRow = typeof schema.slotSpins.$inferSelect;

const bump = sql`${schema.pokerTables.version} + 1`;
/** Cuántos giros de la partida se muestran. */
const FEED = 20;

let rand: (n: number) => number = n => randomInt(n);
/** Solo para los tests: fija los rodillos del próximo giro (una vez cada uno). Sin argumento vuelve al sorteo real. */
let forced: string[][][] = [];
export function setSlotsDraw(reels?: string[][][]): void {
  forced = reels ? [...reels] : [];
  rand = n => randomInt(n);
}

const draw = (): string[][] => forced.shift() ?? drawSpin(rand);

async function seatRows(db: Conn, tableId: string): Promise<SeatRow[]> {
  return db.select().from(schema.pokerSeats).where(eq(schema.pokerSeats.tableId, tableId))
    .orderBy(asc(schema.pokerSeats.joinedAt), asc(schema.pokerSeats.playerId));
}

async function lastSpinOf(db: Conn, sessionId: string, playerId: string): Promise<SpinRow | null> {
  const [row] = await db.select().from(schema.slotSpins)
    .where(and(eq(schema.slotSpins.sessionId, sessionId), eq(schema.slotSpins.playerId, playerId)))
    .orderBy(desc(schema.slotSpins.id)).limit(1);
  return row ?? null;
}

/** Gira para un jugador. Si tiene giros gratis pendientes, el giro es gratis y usa la apuesta con la que los ganó. */
export async function spinSlots(tx: Tx, table: TableRow, playerId: string, bet: number): Promise<void> {
  if (table.game !== 'slots' || table.status !== 'playing' || !table.sessionId) {
    throw new ApiError(409, 'not_playing', 'No hay una partida de tragamonedas en juego.');
  }
  const mine = (await seatRows(tx, table.id)).find(s => s.playerId === playerId);
  if (!mine || !plays(mine)) throw new ApiError(409, 'not_seated', 'Sentate en la mesa para girar.');
  const sessionId = table.sessionId;
  const prev = await lastSpinOf(tx, sessionId, playerId);
  const free = !!prev && prev.freeLeft > 0;
  const amount = free ? (prev as SpinRow).bet : bet;
  if (!free && (amount < table.slotMinBet || amount > table.slotMaxBet)) {
    throw new ApiError(422, 'illegal_bet', `La apuesta va de ${table.slotMinBet} a ${table.slotMaxBet}.`);
  }
  const [{ n }] = await tx.select({ n: sql<number>`coalesce(max(${schema.slotSpins.spinNo}), 0)::int` }).from(schema.slotSpins)
    .where(eq(schema.slotSpins.sessionId, sessionId));
  const spinNo = n + 1;
  const members = [...(await gameNets(tx, sessionId)).keys()];
  const reels = draw();
  // El pozo es del grupo: se bloquea su fila para que dos máquinas que giran a la vez no pisen lo que suma la otra.
  const [group] = await tx.select({ pot: schema.groups.slotPotMilli }).from(schema.groups)
    .where(eq(schema.groups.id, table.groupId)).for('update');
  let result;
  try {
    result = settleSpin({ playerId, bet: amount, free, reels, potMilli: group.pot, members, spinNo });
  } catch (e) {
    if (e instanceof SlotsError) throw new ApiError(422, 'illegal_bet', e.message);
    throw e;
  }
  const freeLeft = free ? (prev as SpinRow).freeLeft - 1 : result.freeSpins;
  await tx.insert(schema.slotSpins).values({
    tableId: table.id, sessionId, playerId, spinNo, bet: amount, free,
    reels, hand: result.hand, jokerAs: result.jokerAs, net: result.net, potWon: result.potWon, freeLeft, deltas: result.deltas,
  });
  await tx.update(schema.groups).set({ slotPotMilli: result.potMilli }).where(eq(schema.groups.id, table.groupId));
  await tx.update(schema.pokerTables).set({ version: bump }).where(eq(schema.pokerTables.id, table.id));
}

// ─── Vista ───────────────────────────────────────────────────────────────────

const asSpin = (r: SpinRow): ApiSlotSpin => ({
  spinNo: r.spinNo, playerId: r.playerId, bet: r.bet, free: r.free, reels: r.reels,
  hand: r.hand as ApiSlotSpin['hand'], jokerAs: r.jokerAs, net: r.net, potWon: r.potWon,
  freeWon: r.free ? 0 : r.freeLeft, freeLeft: r.freeLeft,
});

/** El tragamonedas como lo ve cada uno: su último giro, sus giros gratis y los últimos giros de todos. */
export async function slotsView(db: Conn, table: TableRow, me: { myId: string | null; managed: Set<string> }): Promise<ApiSlotsView> {
  const sessionId = table.sessionId as string;
  const seats = await seatRows(db, table.id);
  const ids = [...(me.myId ? [me.myId] : []), ...me.managed];
  const acting = ids.find(id => { const s = seats.find(x => x.playerId === id); return !!s && plays(s); }) ?? null;
  const who = acting ?? me.myId;
  const mine = who ? await lastSpinOf(db, sessionId, who) : null;
  const feed = await db.select().from(schema.slotSpins).where(eq(schema.slotSpins.sessionId, sessionId))
    .orderBy(desc(schema.slotSpins.id)).limit(FEED);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.slotSpins).where(eq(schema.slotSpins.sessionId, sessionId));
  const freeLeft = mine?.freeLeft ?? 0;
  const [group] = await db.select({ pot: schema.groups.slotPotMilli }).from(schema.groups).where(eq(schema.groups.id, table.groupId));
  return {
    minBet: table.slotMinBet,
    maxBet: table.slotMaxBet,
    pot: Math.floor((group?.pot ?? 0) / 10) / 100,
    actingPlayerId: acting,
    freeLeft,
    freeBet: freeLeft > 0 && mine ? mine.bet : null,
    last: mine ? asSpin(mine) : null,
    feed: feed.map(asSpin),
    spins: n,
  };
}
