/**
 * Esquema PostgreSQL. Parte de PokerControl/db/schema.sql y agrega grupos.
 * Cada tabla de dominio lleva group_id, con FK compuestas (group_id, id) para
 * que la base impida referencias cruzadas entre grupos.
 */

import type { Action, Bet, BjState, HandState } from '@pokercontrol/core';

/** Acción tal como se jugó: `amount` es lo igualado (call) o el total al que subió (raise/allin). */
export type LoggedAction = Action & { amount?: number; auto?: boolean };
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, customType, foreignKey, index, integer, jsonb, pgTable, primaryKey, real, text,
  timestamp, unique, uniqueIndex,
} from 'drizzle-orm/pg-core';

/** NUMERIC(12,2) ↔ number: el driver lo entrega como string. */
export const money = customType<{ data: number; driverData: string }>({
  dataType: () => 'numeric(12, 2)',
  fromDriver: value => Number(value),
  toDriver: value => String(value),
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  googleSub: text('google_sub').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  pictureUrl: text('picture_url'),
  role: text('role').notNull().default('reader').$type<'master' | 'admin' | 'reader'>(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  check('ck_users_role', sql`${t.role} in ('master', 'admin', 'reader')`),
  uniqueIndex('idx_users_single_master').on(t.role).where(sql`role = 'master'`),
]);

/** Admins nombrados por email antes de su primer login. */
export const adminGrants = pgTable('admin_grants', {
  email: text('email').primaryKey(),
  grantedBy: text('granted_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const groups = pgTable('groups', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  inviteCode: text('invite_code').notNull().unique(),
  timezone: text('timezone').notNull().default('America/Argentina/Buenos_Aires'),
  createdBy: text('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** Pozo del tragamonedas, en milésimas de peso: uno por grupo, compartido por todas sus máquinas y de una partida a otra. */
  slotPotMilli: bigint('slot_pot_milli', { mode: 'number' }).notNull().default(0),
});

export const groupMembers = pgTable('group_members', {
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  joinedAt: ts('joined_at').notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.groupId, t.userId] }), index('idx_group_members_user').on(t.userId)]);

export const players = pgTable('players', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
}, t => [
  unique('uq_players_group_id').on(t.groupId, t.id),
  uniqueIndex('idx_players_group_user').on(t.groupId, t.userId),
  index('idx_players_group_archived').on(t.groupId, t.archivedAt),
]);

export const playerAdjustments = pgTable('player_adjustments', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull(),
  playerId: text('player_id').notNull(),
  description: text('description').notNull(),
  amount: money('amount').notNull(),
  occurredAt: ts('occurred_at').notNull(),
}, t => [
  foreignKey({ columns: [t.groupId, t.playerId], foreignColumns: [players.groupId, players.id], name: 'fk_adjustments_player' }).onDelete('cascade'),
  index('idx_player_adjustments_player').on(t.playerId),
]);

export const seasons = pgTable('seasons', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  closedAt: ts('closed_at'),
  status: text('status').notNull().$type<'active' | 'closed'>(),
}, t => [
  unique('uq_seasons_group_id').on(t.groupId, t.id),
  check('ck_seasons_status', sql`${t.status} in ('active', 'closed')`),
  check('ck_seasons_closed', sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
  uniqueIndex('idx_seasons_single_active').on(t.groupId).where(sql`status = 'active'`),
]);

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  seasonId: text('season_id').notNull(),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  closedAt: ts('closed_at'),
  status: text('status').notNull().$type<'active' | 'closed' | 'voided'>(),
  /** Qué se jugó. El blackjack se registra aparte: no entra en el ranking ni en las estadísticas (sí en saldos y deudas). */
  game: text('game').notNull().default('poker').$type<'poker' | 'blackjack' | 'roulette' | 'slots'>(),
}, t => [
  unique('uq_sessions_group_id').on(t.groupId, t.id),
  check('ck_sessions_game', sql`${t.game} in ('poker', 'blackjack', 'roulette', 'slots')`),
  foreignKey({ columns: [t.groupId, t.seasonId], foreignColumns: [seasons.groupId, seasons.id], name: 'fk_sessions_season' }).onDelete('restrict'),
  // Una partida anulada fue cerrada: conserva su fecha de cierre.
  check('ck_sessions_status', sql`${t.status} in ('active', 'closed', 'voided')`),
  check('ck_sessions_closed', sql`(${t.status} in ('closed', 'voided')) = (${t.closedAt} is not null)`),
  index('idx_sessions_group_season').on(t.groupId, t.seasonId),
]);

export const sessionParticipants = pgTable('session_participants', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  groupId: text('group_id').notNull(),
  sessionId: text('session_id').notNull(),
  playerId: text('player_id').notNull(),
  finalAmount: money('final_amount'),
}, t => [
  unique('uq_participants_session_player').on(t.sessionId, t.playerId),
  foreignKey({ columns: [t.groupId, t.sessionId], foreignColumns: [sessions.groupId, sessions.id], name: 'fk_participants_session' }).onDelete('cascade'),
  foreignKey({ columns: [t.groupId, t.playerId], foreignColumns: [players.groupId, players.id], name: 'fk_participants_player' }).onDelete('restrict'),
  index('idx_participants_player').on(t.playerId),
]);

export const buys = pgTable('buys', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  participantId: bigint('participant_id', { mode: 'number' }).notNull()
    .references(() => sessionParticipants.id, { onDelete: 'cascade' }),
  amount: money('amount').notNull(),
  occurredAt: ts('occurred_at').notNull(),
}, t => [
  check('ck_buys_amount', sql`${t.amount} > 0`),
  index('idx_buys_participant').on(t.participantId),
]);

export const debts = pgTable('debts', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  fromPlayerId: text('from_player_id').notNull(),
  toPlayerId: text('to_player_id').notNull(),
  sessionId: text('session_id'),
  sourceType: text('source_type').notNull().$type<'session' | 'manual' | 'consolidated'>(),
  label: text('label').notNull(),
  originalAmount: money('original_amount').notNull(),
  pendingAmount: money('pending_amount').notNull(),
  manualAmount: money('manual_amount').notNull().default(0),
  status: text('status').notNull().$type<'pending' | 'partial' | 'paid'>(),
  isConsolidated: boolean('is_consolidated').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.groupId, t.fromPlayerId], foreignColumns: [players.groupId, players.id], name: 'fk_debts_from' }).onDelete('restrict'),
  foreignKey({ columns: [t.groupId, t.toPlayerId], foreignColumns: [players.groupId, players.id], name: 'fk_debts_to' }).onDelete('restrict'),
  foreignKey({ columns: [t.groupId, t.sessionId], foreignColumns: [sessions.groupId, sessions.id], name: 'fk_debts_session' }).onDelete('restrict'),
  check('ck_debts_source', sql`${t.sourceType} in ('session', 'manual', 'consolidated')`),
  check('ck_debts_status', sql`${t.status} in ('pending', 'partial', 'paid')`),
  check('ck_debts_original', sql`${t.originalAmount} > 0`),
  check('ck_debts_pending', sql`${t.pendingAmount} >= 0 and ${t.pendingAmount} <= ${t.originalAmount}`),
  check('ck_debts_players', sql`${t.fromPlayerId} <> ${t.toPlayerId}`),
  check('ck_debts_session', sql`(${t.sourceType} = 'session') = (${t.sessionId} is not null)`),
  index('idx_debts_group_status').on(t.groupId, t.status),
  index('idx_debts_session').on(t.sessionId),
  index('idx_debts_from').on(t.fromPlayerId),
  index('idx_debts_to').on(t.toPlayerId),
]);

export const debtPayments = pgTable('debt_payments', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  debtId: text('debt_id').notNull().references(() => debts.id, { onDelete: 'cascade' }),
  amount: money('amount').notNull(),
  paidAt: ts('paid_at').notNull(),
  note: text('note').notNull().default(''),
}, t => [
  check('ck_payments_amount', sql`${t.amount} > 0`),
  index('idx_debt_payments_debt').on(t.debtId),
]);

/** Buffer de deshacer de una sola reorganización: como máximo una fila por grupo. */
export const debtBackups = pgTable('debt_backups', {
  groupId: text('group_id').primaryKey().references(() => groups.id, { onDelete: 'cascade' }),
  savedAt: ts('saved_at').notNull().defaultNow(),
  snapshot: jsonb('snapshot').notNull(),
  invalidatedReason: text('invalidated_reason'),
});

/**
 * Libro de saldos: el saldo de un jugador es la suma de sus movimientos (+ cobra, − debe).
 * Un pago entre jugadores son dos filas con el mismo payment_id.
 */
export const balanceEntries = pgTable('balance_entries', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  playerId: text('player_id').notNull(),
  kind: text('kind').notNull().$type<'adjustment' | 'session' | 'payment'>(),
  amount: money('amount').notNull(),
  sessionId: text('session_id'),
  counterpartPlayerId: text('counterpart_player_id'),
  paymentId: text('payment_id'),
  note: text('note').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.groupId, t.playerId], foreignColumns: [players.groupId, players.id], name: 'fk_balance_entries_player' }).onDelete('restrict'),
  foreignKey({ columns: [t.groupId, t.sessionId], foreignColumns: [sessions.groupId, sessions.id], name: 'fk_balance_entries_session' }).onDelete('cascade'),
  check('ck_balance_entries_kind', sql`${t.kind} in ('adjustment', 'session', 'payment')`),
  check('ck_balance_entries_amount', sql`${t.amount} <> 0`),
  index('idx_balance_entries_player').on(t.groupId, t.playerId),
  index('idx_balance_entries_payment').on(t.paymentId),
]);

export const idempotencyKeys = pgTable('idempotency_keys', {
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  status: integer('status'),
  response: jsonb('response'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.groupId, t.key] })]);

// ─── Mesa online (Texas Hold'em) ─────────────────────────────────────────────
// Una única mesa por grupo. Las fichas son enteros y valen 1:1 con pesos al cerrar.

export const pokerTables = pgTable('poker_tables', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('waiting').$type<'waiting' | 'playing'>(),
  /** Partida (sessions) a la que está ligada mientras se juega. */
  sessionId: text('session_id'),
  smallBlind: integer('small_blind').notNull().default(10),
  bigBlind: integer('big_blind').notNull().default(20),
  buyIn: integer('buy_in').notNull().default(1000),
  /** Al terminar cada mano se muestran las cartas de todos, también las de quienes se retiraron. */
  showAllCards: boolean('show_all_cards').notNull().default(false),
  /** Cada cuántos minutos se duplican las ciegas (small_blind/big_blind son las base); 0 = nunca. */
  blindMinutes: integer('blind_minutes').notNull().default(15),
  /** Cuándo empezó la partida en curso: de acá corre el reloj de las ciegas. */
  blindsStartedAt: ts('blinds_started_at'),
  handCount: integer('hand_count').notNull().default(0),
  /** Manos jugadas antes de iniciar la partida en curso: la mano N de la partida es hand_no − session_hand_base. */
  sessionHandBase: integer('session_hand_base').notNull().default(0),
  /** Índice (en orden de asiento) del botón de la última mano. */
  button: integer('button').notNull().default(0),
  /** Se incrementa en cada cambio visible: evita acciones sobre estados viejos. */
  version: integer('version').notNull().default(0),
  /** Segundos por turno; 0 = sin límite. */
  turnSeconds: integer('turn_seconds').notNull().default(45),
  /** Vencimiento del turno en curso; al pasarlo el servidor juega por el jugador. */
  turnDeadline: ts('turn_deadline'),
  /** Quien inició la partida en curso: reparte las manos (además de los administradores). */
  startedBy: text('started_by').references(() => users.id, { onDelete: 'set null' }),
  /** Última vez que quien inició tuvo la mesa abierta (esté sentado o no); si pasa ONLINE_MS, reparte cualquiera. */
  hostSeenAt: ts('host_seen_at'),
  /** Juego de la mesa: póker, o blackjack contra todos (una mano por jugador, en rotación). */
  game: text('game').notNull().default('holdem').$type<'holdem' | 'blackjack' | 'roulette' | 'slots'>(),
  /** Apuesta mínima del blackjack contra todos. */
  bjMinBet: integer('bj_min_bet').notNull().default(10),
  /** Apuesta máxima: el saldo de nadie la limita (no hay compra inicial y el saldo puede quedar en negativo). */
  bjMaxBet: integer('bj_max_bet').notNull().default(100),
  /** En el póker: cada vez que suben las ciegas, todos juegan una mano de blackjack (apuesta fija = ciega grande). */
  bjInterlude: boolean('bj_interlude').notNull().default(true),
  /** Último nivel de ciegas cuyo interludio ya se armó. */
  bjLevel: integer('bj_level').notNull().default(0),
  /** Jugadores que faltan jugar su mano en el interludio en curso, en orden. */
  bjQueue: jsonb('bj_queue').notNull().default(sql`'[]'::jsonb`).$type<string[]>(),
  /** Cuándo empezó el interludio en curso: el reloj de las ciegas se frena hasta que termina. */
  bjStartedAt: ts('bj_started_at'),
  /** Último jugador que jugó una mano del blackjack contra todos, para rotar. */
  bjLast: text('bj_last'),
  /** Ruleta: ficha mínima, apuesta máxima total por jugador y por ronda, y segundos para apostar. */
  rouMinBet: integer('rou_min_bet').notNull().default(10),
  rouMaxBet: integer('rou_max_bet').notNull().default(100),
  rouBetSeconds: integer('rou_bet_seconds').notNull().default(30),
  /** Tragamonedas: apuesta mínima y máxima por giro. */
  slotMinBet: integer('slot_min_bet').notNull().default(5),
  slotMaxBet: integer('slot_max_bet').notNull().default(100),
  /** Partida de blackjack del interludio en curso (aparte de la de póker); se cierra al terminar la vuelta. */
  bjSessionId: text('bj_session_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  check('ck_poker_tables_game', sql`${t.game} in ('holdem', 'blackjack', 'roulette', 'slots')`),
  check('ck_poker_tables_slot_bets', sql`${t.slotMinBet} >= 1 and ${t.slotMaxBet} >= ${t.slotMinBet}`),
  check('ck_poker_tables_rou_bets', sql`${t.rouMinBet} >= 1 and ${t.rouMaxBet} >= ${t.rouMinBet}`),
  check('ck_poker_tables_rou_seconds', sql`${t.rouBetSeconds} between 10 and 300`),
  check('ck_poker_tables_bj_min_bet', sql`${t.bjMinBet} >= 1`),
  check('ck_poker_tables_bj_max_bet', sql`${t.bjMaxBet} >= ${t.bjMinBet}`),
  unique('uq_poker_tables_group_id').on(t.groupId, t.id),
  foreignKey({ columns: [t.groupId, t.sessionId], foreignColumns: [sessions.groupId, sessions.id], name: 'fk_poker_tables_session' }).onDelete('restrict'),
  check('ck_poker_tables_status', sql`${t.status} in ('waiting', 'playing')`),
  check('ck_poker_tables_blinds', sql`${t.smallBlind} > 0 and ${t.bigBlind} >= ${t.smallBlind} and ${t.buyIn} > 0`),
  check('ck_poker_tables_turn', sql`${t.turnSeconds} = 0 or ${t.turnSeconds} between 10 and 300`),
  index('idx_poker_tables_group').on(t.groupId, t.status),
  index('idx_poker_tables_deadline').on(t.turnDeadline).where(sql`turn_deadline is not null`),
  check('ck_poker_tables_blind_minutes', sql`${t.blindMinutes} = 0 or ${t.blindMinutes} between 5 and 120`),
  check('ck_poker_tables_session', sql`(${t.status} = 'playing') = (${t.sessionId} is not null)`),
]);

export const pokerSeats = pgTable('poker_seats', {
  tableId: text('table_id').notNull().references(() => pokerTables.id, { onDelete: 'cascade' }),
  playerId: text('player_id').notNull(),
  groupId: text('group_id').notNull(),
  /** Usuario que juega este asiento; null si el jugador no tiene usuario (lo maneja un administrador). */
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  /** Administrador que lo sentó a mano: cuenta como presente aunque no tenga la pantalla abierta. */
  addedBy: text('added_by').references(() => users.id, { onDelete: 'set null' }),
  /** Fichas en la mesa, fuera de la mano en curso. */
  stack: integer('stack').notNull().default(0),
  /** sitting: juega las próximas manos. out: se levantó pero sus fichas siguen en la mesa. */
  status: text('status').notNull().default('sitting').$type<'sitting' | 'out'>(),
  joinedAt: ts('joined_at').notNull().defaultNow(),
  /** Turnos seguidos que el servidor jugó por él (tiempo agotado); a los 2 se lo saca de la mesa. */
  timeouts: integer('timeouts').notNull().default(0),
  /** Presencia: la web la renueva con cada join (heartbeat). */
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.tableId, t.playerId] }),
  foreignKey({ columns: [t.groupId, t.playerId], foreignColumns: [players.groupId, players.id], name: 'fk_poker_seats_player' }).onDelete('cascade'),
  check('ck_poker_seats_stack', sql`${t.stack} >= 0`),
  check('ck_poker_seats_status', sql`${t.status} in ('sitting', 'out')`),
]);

/** Una fila por mano. `state` guarda el mazo mientras la mano está activa; al terminar se vacía. */
export const pokerHands = pgTable('poker_hands', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tableId: text('table_id').notNull().references(() => pokerTables.id, { onDelete: 'cascade' }),
  handNo: integer('hand_no').notNull(),
  status: text('status').notNull().default('active').$type<'active' | 'done'>(),
  state: jsonb('state').notNull().$type<HandState>(),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
  // Historial para analizar el juego (ver docs/hand-history.md). Null en las manos anteriores a este detalle.
  /** Partida (sessions) en la que se jugó; null si la partida se borró. */
  sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
  smallBlind: integer('small_blind'),
  bigBlind: integer('big_blind'),
  /** Pozo total y cartas comunitarias al terminar. */
  pot: integer('pot'),
  board: jsonb('board').$type<string[]>(),
  /** Calle en la que terminó la mano: preflop, flop, turn o river. */
  endedOn: text('ended_on'),
  wentToShowdown: boolean('went_to_showdown'),
  /** Board completo: el que salió más las cartas que no llegaron a salir (para "y si no te retirabas"). Null en manos viejas. */
  fullBoard: jsonb('full_board').$type<string[]>(),
}, t => [
  unique('uq_poker_hands_table_no').on(t.tableId, t.handNo),
  index('idx_poker_hands_session').on(t.sessionId),
  check('ck_poker_hands_status', sql`${t.status} in ('active', 'done')`),
]);

/** Una fila por mano de blackjack. `state` guarda el mazo mientras la mano está activa; al terminar se vacía. */
export const blackjackHands = pgTable('blackjack_hands', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tableId: text('table_id').notNull().references(() => pokerTables.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  /** solo: blackjack contra todos. interlude: la mano de cada jugador cuando suben las ciegas. */
  kind: text('kind').notNull().$type<'solo' | 'interlude'>(),
  /** Quien juega la mano (los demás son sus rivales). */
  playerId: text('player_id').notNull(),
  /** Nivel de ciegas del interludio. */
  level: integer('level').notNull().default(0),
  status: text('status').notNull().default('active').$type<'active' | 'done'>(),
  state: jsonb('state').notNull().$type<BjState>(),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
}, t => [
  index('idx_blackjack_hands_table').on(t.tableId, t.id),
  check('ck_blackjack_hands_kind', sql`${t.kind} in ('solo', 'interlude')`),
  check('ck_blackjack_hands_status', sql`${t.status} in ('active', 'done')`),
]);

/** Una fila por ronda de ruleta. `bets` guarda las apuestas de cada jugador; al girar se completan `result` y `deltas`. */
export const rouletteRounds = pgTable('roulette_rounds', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tableId: text('table_id').notNull().references(() => pokerTables.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  roundNo: integer('round_no').notNull(),
  status: text('status').notNull().default('betting').$type<'betting' | 'done'>(),
  /** Apuestas de cada jugador en la ronda. */
  bets: jsonb('bets').notNull().default(sql`'{}'::jsonb`).$type<Record<string, Bet[]>>(),
  /** Quiénes tocaron «Listo» (también los que no apuestan). */
  ready: jsonb('ready').notNull().default(sql`'[]'::jsonb`).$type<string[]>(),
  /** Número sorteado (0 a 36); null mientras se apuesta. */
  result: integer('result'),
  /** Cambio de saldo de cada miembro del grupo al girar (suma 0). */
  deltas: jsonb('deltas').notNull().default(sql`'{}'::jsonb`).$type<Record<string, number>>(),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
}, t => [
  unique('uq_roulette_rounds_session_no').on(t.sessionId, t.roundNo),
  index('idx_roulette_rounds_table').on(t.tableId, t.id),
  check('ck_roulette_rounds_status', sql`${t.status} in ('betting', 'done')`),
  check('ck_roulette_rounds_result', sql`${t.result} is null or ${t.result} between 0 and 36`),
]);

/** Un giro del tragamonedas. `reels`: 5 rodillos de 3 cartas (la del medio es la línea de pago). */
export const slotSpins = pgTable('slot_spins', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tableId: text('table_id').notNull().references(() => pokerTables.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  playerId: text('player_id').notNull(),
  spinNo: integer('spin_no').notNull(),
  bet: integer('bet').notNull(),
  /** Giro gratis: no se pagó la apuesta. */
  free: boolean('free').notNull().default(false),
  reels: jsonb('reels').notNull().$type<string[][]>(),
  /** Jugada de la línea, o null si no pagó. */
  hand: text('hand'),
  jokerAs: text('joker_as'),
  /** Lo que ganó o perdió quien giró, antes del reparto con los demás. */
  net: integer('net').notNull(),
  potWon: integer('pot_won').notNull().default(0),
  /** Giros gratis que le quedan a este jugador después de este giro. */
  freeLeft: integer('free_left').notNull().default(0),
  /** Cambio de saldo de cada miembro del grupo (suma 0). */
  deltas: jsonb('deltas').notNull().default(sql`'{}'::jsonb`).$type<Record<string, number>>(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  unique('uq_slot_spins_session_no').on(t.sessionId, t.spinNo),
  index('idx_slot_spins_table').on(t.tableId, t.id),
  index('idx_slot_spins_session_player').on(t.sessionId, t.playerId, t.id),
  check('ck_slot_spins_bet', sql`${t.bet} >= 1`),
  check('ck_slot_spins_free_left', sql`${t.freeLeft} >= 0`),
]);

export const pokerActions = pgTable('poker_actions', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  handId: bigint('hand_id', { mode: 'number' }).notNull().references(() => pokerHands.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  playerId: text('player_id').notNull(),
  action: jsonb('action').notNull().$type<LoggedAction>(),
  createdAt: ts('created_at').notNull().defaultNow(),
  // La situación en que se jugó (ver docs/hand-history.md). Null en las jugadas anteriores a este detalle.
  street: text('street'),
  /** fold, check, call o raise (un all-in cuenta como raise si subía la apuesta, y como call si no). */
  kind: text('kind'),
  /** call: lo igualado; raise: el total al que subió. */
  amount: integer('amount'),
  potBefore: integer('pot_before'),
  toCall: integer('to_call'),
  stackBefore: integer('stack_before'),
  /** Jugadores que seguían en la mano al jugar. */
  playersLeft: integer('players_left'),
  /** La jugó el servidor por tiempo agotado. */
  auto: boolean('auto').notNull().default(false),
  /** Con esta jugada el jugador quedó con todas sus fichas adentro. */
  allIn: boolean('all_in').notNull().default(false),
  /** Milisegundos que tardó en decidir (desde que le tocó); null si la mesa no tiene límite de tiempo. */
  thinkMs: integer('think_ms'),
}, t => [unique('uq_poker_actions_hand_seq').on(t.handId, t.seq)]);

/**
 * Una fila por jugador y mano: dónde estaba sentado, con qué fichas y cartas empezó, y cómo le fue. Se crea al repartir y
 * se completa al terminar la mano. Las filas reconstruidas de manos viejas no tienen el detalle por calle (has_street_data).
 */
export const pokerHandPlayers = pgTable('poker_hand_players', {
  handId: bigint('hand_id', { mode: 'number' }).notNull().references(() => pokerHands.id, { onDelete: 'cascade' }),
  playerId: text('player_id').notNull(),
  groupId: text('group_id').notNull(),
  /** Orden de turnos en la mano, empezando por el primer asiento. */
  seatOrder: integer('seat_order').notNull(),
  /** BTN, SB, BB, UTG…, CO (BTN/SB y BB con dos jugadores); null si no tenía fichas. */
  position: text('position'),
  /** 0 = botón, 1 = ciega chica, 2 = ciega grande, 3 en adelante = primeros en hablar. */
  positionIndex: integer('position_index'),
  startStack: integer('start_stack').notNull(),
  /** Empezó la mano sin fichas (se le repartió pero no veía sus cartas hasta recomprar). */
  pending: boolean('pending').notNull().default(false),
  /** Fichas que recompró durante la mano para jugarla. */
  boughtInHand: integer('bought_in_hand').notNull().default(0),
  hole: jsonb('hole').notNull().$type<string[]>(),
  // Resultado: se completa al terminar la mano.
  invested: integer('invested'),
  won: integer('won'),
  /** won − invested. */
  net: integer('net'),
  foldedStreet: text('folded_street'),
  sawFlop: boolean('saw_flop'),
  /** Puso fichas voluntariamente antes del flop. */
  vpip: boolean('vpip'),
  /** Subió antes del flop. */
  pfr: boolean('pfr'),
  raises: integer('raises'),
  calls: integer('calls'),
  checks: integer('checks'),
  folds: integer('folds'),
  autoActions: integer('auto_actions'),
  allIn: boolean('all_in'),
  showdown: boolean('showdown'),
  wonShowdown: boolean('won_showdown'),
  /** Clase de las dos cartas iniciales ("AKs", "QTo", "88"). */
  handClass: text('hand_class'),
  /** Fuerza de las cartas iniciales, de 0 a 1 (Chen normalizado). */
  cardScore: real('card_score'),
  /** Probabilidad de ganar cuando quedó todo el dinero adentro (solo en manos con all-in y showdown). */
  allInEquity: real('all_in_equity'),
  /** Neto esperado según esa probabilidad (real si no hubo all-in). */
  evNet: real('ev_net'),
  /** false si se reconstruyó de una mano vieja, sin el detalle por calle (vpip, pfr, jugadas…). */
  hasStreetData: boolean('has_street_data').notNull().default(true),
}, t => [
  primaryKey({ columns: [t.handId, t.playerId] }),
  foreignKey({ columns: [t.groupId, t.playerId], foreignColumns: [players.groupId, players.id], name: 'fk_poker_hand_players_player' }).onDelete('cascade'),
  index('idx_poker_hand_players_player').on(t.playerId),
]);

/** bytea como Buffer (fotos de la sala remota). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/**
 * Sala remota de una partida presencial: los jugadores que no están en la mesa se conectan, ven el video de la mesa y
 * reciben fotos de las cartas. Una sala por partida; se cierra con la partida y sus fotos se borran.
 */
export const liveRooms = pgTable('live_rooms', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull().references(() => groups.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull(),
  /** Código corto del link que se comparte. */
  code: text('code').notNull(),
  status: text('status').notNull().default('open').$type<'open' | 'closed'>(),
  /** Mano en curso: «Nueva mano» la suma y borra las fotos de la anterior. */
  handNo: integer('hand_no').notNull().default(1),
  version: integer('version').notNull().default(0),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  unique('uq_live_rooms_session').on(t.sessionId),
  unique('uq_live_rooms_code').on(t.code),
  foreignKey({ columns: [t.groupId, t.sessionId], foreignColumns: [sessions.groupId, sessions.id], name: 'fk_live_rooms_session' }).onDelete('cascade'),
  check('ck_live_rooms_status', sql`${t.status} in ('open', 'closed')`),
]);

/** Quién está en la sala: remotos (juegan a distancia) y gente en la mesa física (`table`). */
export const liveMembers = pgTable('live_members', {
  roomId: text('room_id').notNull().references(() => liveRooms.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Su jugador en el grupo; null para un administrador que mira o saca fotos sin jugar. */
  playerId: text('player_id'),
  role: text('role').notNull().default('remote').$type<'remote' | 'table'>(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.roomId, t.userId] }),
  check('ck_live_members_role', sql`${t.role} in ('remote', 'table')`),
]);

/** Fotos de cartas, solo mientras dura la mano. `hole`: de las cartas de un remoto (solo él la ve); `board`: de la mesa. */
export const livePhotos = pgTable('live_photos', {
  id: text('id').primaryKey(),
  roomId: text('room_id').notNull().references(() => liveRooms.id, { onDelete: 'cascade' }),
  handNo: integer('hand_no').notNull(),
  kind: text('kind').notNull().$type<'board' | 'hole'>(),
  /** Qué parte de la mesa muestra una foto `board`: flop, turn o river (una por calle; la nueva reemplaza a la anterior). */
  street: text('street').$type<'flop' | 'turn' | 'river'>(),
  playerId: text('player_id'),
  bytes: bytea('bytes').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  index('idx_live_photos_room').on(t.roomId),
  check('ck_live_photos_kind', sql`${t.kind} in ('board', 'hole')`),
  check('ck_live_photos_street', sql`${t.street} is null or ${t.street} in ('flop', 'turn', 'river')`),
  check('ck_live_photos_owner', sql`(${t.kind} = 'hole') = (${t.playerId} is not null)`),
]);
