/**
 * Contrato HTTP de la API v1: única fuente para validación (Fastify), OpenAPI
 * y tipos de los clientes. La APK puede generar su cliente desde docs/openapi.yaml.
 */

import { Type as T, type Static, type TSchema } from '@sinclair/typebox';
import { TABLE_EMOJIS } from './emojis';

const Nullable = <S extends TSchema>(s: S) => T.Union([s, T.Null()]);
const Obj = <P extends Parameters<typeof T.Object>[0]>(p: P, id?: string) =>
  T.Object(p, { additionalProperties: false, ...(id ? { title: id } : {}) });

const Name = T.String({ minLength: 1, maxLength: 120 });
/** Monto > 0 con hasta 2 decimales (lo último se valida en la API). */
const PositiveAmount = T.Number({ exclusiveMinimum: 0, maximum: 9_999_999_999.99 });
const Amount = T.Number({ minimum: -9_999_999_999.99, maximum: 9_999_999_999.99 });

export const ErrorResponse = T.Object(
  { error: T.String(), message: T.String() },
  { additionalProperties: true, title: 'Error' },
);

// ─── Auth y grupos ───────────────────────────────────────────────────────────
export const Role = T.Union([T.Literal('master'), T.Literal('admin'), T.Literal('reader')]);
export const User = Obj({ id: T.String(), name: T.String(), email: T.String(), pictureUrl: Nullable(T.String()), role: Role }, 'User');
/** playerId: el jugador del usuario en ese grupo; null si todavía no eligió su nick. */
export const GroupRef = Obj({ id: T.String(), name: T.String(), playerId: Nullable(T.String()) }, 'GroupRef');
export const AuthResponse = Obj({ token: T.String(), user: User, groups: T.Array(GroupRef) }, 'AuthResponse');
export const GoogleLoginBody = Obj({ idToken: T.String({ minLength: 1 }) });
export const TokenResponse = Obj({ token: T.String() }, 'TokenResponse');
export const MeResponse = Obj({ user: User, groups: T.Array(GroupRef) }, 'MeResponse');

/** email e inviteCode solo llegan a master y admins. */
export const GroupMember = Obj({
  id: T.String(), name: T.String(), email: T.Optional(T.String()), joinedAt: T.String(), playerId: Nullable(T.String()),
}, 'GroupMember');
export const Group = Obj({
  id: T.String(), name: T.String(), inviteCode: Nullable(T.String()), timezone: T.String(), createdAt: T.String(),
  isMember: T.Boolean(), members: T.Array(GroupMember),
}, 'Group');
export const CreateGroupBody = Obj({ name: Name, timezone: T.Optional(T.String({ minLength: 1, maxLength: 64 })) });
export const UpdateGroupBody = Obj({ name: T.Optional(Name), timezone: T.Optional(T.String({ minLength: 1, maxLength: 64 })) });
export const JoinGroupBody = Obj({ inviteCode: T.String({ minLength: 4, maxLength: 16 }) });

// ─── Administradores ─────────────────────────────────────────────────────────
const Email = T.String({ maxLength: 320, pattern: '^[^\\s@]+@[^\\s@]+$' });
export const AdminOverview = Obj({
  users: T.Array(Obj({ id: T.String(), name: T.String(), email: T.String(), role: Role })),
  pending: T.Array(Obj({ email: T.String(), createdAt: T.String() })),
}, 'AdminOverview');
export const GrantAdminBody = Obj({ email: Email });
export const AdminEmailParams = Obj({ email: T.String() });

// ─── Jugadores ───────────────────────────────────────────────────────────────
export const PlayerAdjustment = Obj({ id: T.String(), description: T.String(), amount: T.Number(), date: T.String() }, 'PlayerAdjustment');
export const Player = Obj({
  id: T.String(), name: T.String(), createdAt: T.String(), archivedAt: Nullable(T.String()),
  linked: T.Boolean(), adjustments: T.Array(PlayerAdjustment),
}, 'Player');
export const CreatePlayerBody = Obj({ name: Name });
/** Exactamente uno: elegir un jugador libre o crear uno nuevo con ese nick. */
export const ClaimPlayerBody = Obj({ playerId: T.Optional(T.String()), name: T.Optional(Name) });
/** null primero: con coerceTypes, un string antes convertiría null en ''. */
export const LinkPlayerBody = Obj({ userId: T.Union([T.Null(), T.String()]) });
export const UpdatePlayerBody = Obj({ name: Name });
export const DeletePlayerResponse = Obj({ archived: T.Boolean() }, 'DeletePlayerResponse');
export const AdjustmentBody = Obj({ description: T.String({ maxLength: 200 }), amount: Amount });

const HistoryEntry = Obj({
  sessionId: T.String(), sessionName: T.String(), date: T.String(),
  totalBought: T.Number(), finalAmount: T.Number(), balance: T.Number(),
}, 'PlayerHistoryEntry');
const statsProps = {
  totalGames: T.Number(), wins: T.Number(), losses: T.Number(), ties: T.Number(), winRate: T.Number(),
  totalBalance: T.Number(), sessionBalance: T.Number(), adjustmentsTotal: T.Number(), manualDebtsNet: T.Number(),
  adjustments: T.Array(PlayerAdjustment), bestGame: Nullable(HistoryEntry), worstGame: Nullable(HistoryEntry),
  history: T.Array(HistoryEntry),
};
export const PlayerStats = Obj(statsProps, 'PlayerStats');
export const PlayerStatsResponse = Nullable(PlayerStats);
export const RankingEntry = Obj({ playerId: T.String(), name: T.String(), ...statsProps }, 'RankingEntry');

const SessionRef = Obj({ sessionId: T.String(), sessionName: T.String(), date: T.String() }, 'SessionRef');
export const PlayerReport = Obj({
  playerId: T.String(), games: T.Number(), avgBuysPerGame: T.Number(), rebuyRate: T.Number(), roi: T.Number(),
  lowestCumulative: T.Number(),
  recoveries: T.Array(Obj({
    lowestBalance: T.Number(), lowestAt: SessionRef, recoveredAt: SessionRef, gamesToRecover: T.Number(),
  })),
  nightComebacks: T.Number(), longestWinStreak: T.Number(), longestLossStreak: T.Number(),
  currentStreak: Obj({ type: T.Union([T.Literal('win'), T.Literal('loss'), T.Literal('none')]), count: T.Number() }),
}, 'PlayerReport');
export const PlayerReportResponse = Nullable(PlayerReport);

export const BalanceEvolution = Obj({
  sessions: T.Array(Obj({ id: T.String(), name: T.String(), date: T.String() })),
  players: T.Array(Obj({
    playerId: T.String(), name: T.String(), games: T.Number(),
    deltas: T.Array(Nullable(T.Number())), cumulative: T.Array(T.Number()),
  })),
  /** Saldo pendiente: partidas, pagos y ajustes (lo que muestra la pantalla Saldos). */
  pending: Obj({
    points: T.Array(Obj({
      id: T.String(), kind: T.Union([T.Literal('session'), T.Literal('payment'), T.Literal('adjustment'), T.Literal('opening')]),
      label: T.String(), date: T.String(),
    })),
    players: T.Array(Obj({ playerId: T.String(), name: T.String(), values: T.Array(T.Number()), changes: T.Array(T.Number()) })),
  }),
}, 'BalanceEvolution');

export const SeasonQuery = Obj({ seasonId: T.Optional(T.String()) });
export const PlayersQuery = Obj({ includeArchived: T.Optional(T.Boolean()) });

// ─── Temporadas ──────────────────────────────────────────────────────────────
const Status = T.Union([T.Literal('active'), T.Literal('closed')]);
const SessionStatus = T.Union([T.Literal('active'), T.Literal('closed'), T.Literal('voided')]);
export const Season = Obj({
  id: T.String(), name: T.String(), createdAt: T.String(), closedAt: Nullable(T.String()), status: Status,
  sessionCount: T.Number(), openSessionCount: T.Number(),
  leader: Nullable(Obj({ playerId: T.String(), name: T.String(), sessionBalance: T.Number() })),
}, 'Season');
export const CreateSeasonBody = Obj({ name: T.Optional(T.String({ maxLength: 120 })) });
export const RenameSeasonBody = Obj({ name: Name });

// ─── Partidas ────────────────────────────────────────────────────────────────
export const Buy = Obj({ id: T.String(), amount: T.Number(), timestamp: T.String() }, 'Buy');
export const Participant = Obj({
  playerId: T.String(), name: T.String(), buys: T.Array(Buy), finalAmount: Nullable(T.Number()),
}, 'Participant');
export const SessionCalc = Obj({
  totalPot: T.Number(), totalOut: T.Number(), diff: T.Number(),
  status: T.Union([T.Literal('ok'), T.Literal('faltan'), T.Literal('sobran')]),
}, 'SessionCalc');
/** Qué se jugó en la partida. El blackjack se registra aparte: no cuenta en el ranking ni en las estadísticas. */
export const SessionGame = T.Union([T.Literal('poker'), T.Literal('blackjack'), T.Literal('roulette'), T.Literal('slots')]);
export const Session = Obj({
  id: T.String(), name: T.String(), createdAt: T.String(), closedAt: Nullable(T.String()), status: SessionStatus, game: SessionGame,
  seasonId: T.String(), participants: T.Array(Participant), calc: SessionCalc, missingResults: T.Array(T.String()),
}, 'Session');
export const SessionSummary = Obj({
  id: T.String(), name: T.String(), createdAt: T.String(), status: SessionStatus, game: SessionGame, pot: T.Number(), playerCount: T.Number(),
}, 'SessionSummary');
export const CreateSessionBody = Obj({
  name: T.Optional(T.String({ maxLength: 120 })),
  playerIds: T.Array(T.String()),
  initialBuyIn: T.Optional(PositiveAmount),
  /** Saldo real de cada jugador antes de empezar; los que no vengan quedan en su último saldo conocido. */
  balances: T.Optional(T.Array(Obj({ playerId: T.String(), amount: Amount }))),
});
export const AddParticipantBody = Obj({ playerId: T.String() });
export const SetFinalAmountBody = Obj({ finalAmount: T.Number({ minimum: 0, maximum: 9_999_999_999.99 }) });
export const AddBuyBody = Obj({ playerId: T.String(), amount: PositiveAmount });
/** confirmedDiff: la diferencia que vio el usuario; si cambió, el cierre se rechaza. */
export const CloseSessionBody = Obj({
  confirmedDiff: T.Optional(T.Number()),
  /** Saldo real de cada jugador tras la partida; el resto queda en saldo previo + resultado. */
  balances: T.Optional(T.Array(Obj({ playerId: T.String(), amount: Amount }))),
});

// ─── Deudas ──────────────────────────────────────────────────────────────────
const PlayerRef = Obj({ id: T.String(), name: T.String() }, 'PlayerRef');
export const DebtPayment = Obj({ amount: T.Number(), date: T.String(), note: T.String() }, 'DebtPayment');
export const DebtStatus = T.Union([T.Literal('pending'), T.Literal('partial'), T.Literal('paid')]);
export const Debt = Obj({
  id: T.String(), fromPlayer: PlayerRef, toPlayer: PlayerRef, sessionId: Nullable(T.String()),
  sourceType: T.Union([T.Literal('session'), T.Literal('manual'), T.Literal('consolidated')]),
  label: T.String(), originalAmount: T.Number(), pendingAmount: T.Number(), status: DebtStatus,
  payments: T.Array(DebtPayment), createdAt: T.String(), isConsolidated: T.Boolean(), manualAmount: T.Number(),
}, 'Debt');
export const CloseSessionResponse = Obj({ session: Session }, 'CloseSessionResponse');

// ─── Saldos y pagos ──────────────────────────────────────────────────────────
/** balance > 0: le deben; < 0: debe. */
export const PlayerBalance = Obj({
  playerId: T.String(), name: T.String(), balance: T.Number(), archived: T.Boolean(),
}, 'PlayerBalance');
export const BalancePayment = Obj({
  id: T.String(), fromPlayer: PlayerRef, toPlayer: PlayerRef, amount: T.Number(), note: T.String(), createdAt: T.String(),
}, 'BalancePayment');
export const CreatePaymentBody = Obj({
  fromPlayerId: T.String(), toPlayerId: T.String(), amount: PositiveAmount, note: T.Optional(T.String({ maxLength: 200 })),
});
export const UpdateBalancesBody = Obj({
  balances: T.Array(Obj({ playerId: T.String(), amount: Amount }), { minItems: 1 }),
  note: T.Optional(T.String({ maxLength: 200 })),
});
export const PaymentParams = Obj({ groupId: T.String(), paymentId: T.String() });
export const DebtorGroup = Obj({ player: PlayerRef, debts: T.Array(Debt), totalPending: T.Number() }, 'DebtorGroup');
export const PlayerDebts = Obj({ owes: T.Array(Debt), owed: T.Array(Debt) }, 'PlayerDebts');
export const DebtsQuery = Obj({ sessionId: T.Optional(T.String()), status: T.Optional(DebtStatus) });
export const PaymentBody = Obj({ amount: PositiveAmount, note: T.Optional(T.String({ maxLength: 200 })) });
export const MarkPaidManyBody = Obj({ debtIds: T.Array(T.String(), { minItems: 1 }) });
export const ManualDebtBody = Obj({
  fromPlayerId: T.String(), toPlayerId: T.String(), amount: PositiveAmount,
  description: T.Optional(T.String({ maxLength: 200 })),
});
export const ReorganizeStatus = Obj({
  canReorganize: T.Boolean(), canUndo: T.Boolean(),
  reason: Nullable(T.Union([T.Literal('no_backup'), T.Literal('has_payments')])),
}, 'ReorganizeStatus');
export const SessionDebtsView = Obj({
  balances: T.Array(Obj({
    playerId: T.String(), name: T.String(),
    /** Resultado de la partida; null si no tiene resultado cargado. */
    result: Nullable(T.Number()),
    /** Saldo antes y después de la partida; null mientras está abierta. */
    before: Nullable(T.Number()), after: Nullable(T.Number()),
  })),
  allHaveResult: T.Boolean(),
  sessionStatus: SessionStatus,
}, 'SessionDebtsView');

// ─── Sala remota (partidas presenciales) ─────────────────────────────────────
export const LiveCodeParams = Obj({ groupId: T.String(), code: T.String({ minLength: 4, maxLength: 16 }) });
export const LivePhotoParams = Obj({ groupId: T.String(), code: T.String({ minLength: 4, maxLength: 16 }), photoId: T.String() });
/** Dónde está cada uno: `table` en la mesa física, `remote` jugando a distancia. */
export const LiveMode = T.Union([T.Literal('table'), T.Literal('remote')]);
export const LiveStreet = T.Union([T.Literal('flop'), T.Literal('turn'), T.Literal('river')]);
export const LiveRoomRef = Obj({ id: T.String(), code: T.String(), status: T.Union([T.Literal('open'), T.Literal('closed')]) }, 'LiveRoomRef');
/** La partida presencial abierta del grupo (si hay) y su sala. */
export const LiveCurrent = Obj({
  session: Nullable(Obj({ id: T.String(), name: T.String() })),
  room: Nullable(LiveRoomRef),
}, 'LiveCurrent');
export const LiveMember = Obj({ playerId: T.String(), name: T.String(), online: T.Boolean(), mode: LiveMode, userId: T.String() }, 'LiveMember');
export const LivePhotoMeta = Obj({
  id: T.String(), at: T.String(), handNo: T.Integer(),
  /** Calle de una foto de la mesa. */
  street: Nullable(LiveStreet),
}, 'LivePhotoMeta');
export const LiveView = Obj({
  id: T.String(), code: T.String(), status: T.Union([T.Literal('open'), T.Literal('closed')]),
  sessionId: T.String(), sessionName: T.String(),
  /** Cambia con cada novedad (fotos, mano nueva, gente que entra). */
  version: T.Integer(), handNo: T.Integer(),
  /** Tu lugar en la sala: null si todavía no entraste. */
  me: Nullable(Obj({ userId: T.String(), playerId: Nullable(T.String()), mode: LiveMode })),
  /** Quien armó la sala o un administrador: puede cerrarla. */
  canManage: T.Boolean(),
  members: T.Array(LiveMember),
  /** Fotos de la mesa en esta mano, una por calle, en orden (flop, turn, river). */
  board: T.Array(LivePhotoMeta),
  /** Tus fotos de cartas en esta mano (las de otros no salen). */
  myCards: T.Array(LivePhotoMeta),
  /** Cuántas fotos de cartas se mandó a cada remoto en esta mano (para saber a quién falta). */
  sent: T.Record(T.String(), T.Integer()),
}, 'LiveView');
export const LiveJoinBody = Obj({ mode: T.Optional(LiveMode) }, 'LiveJoinBody');
export const LivePhotoBody = Obj({
  kind: T.Union([T.Literal('board'), T.Literal('hole')]),
  /** Calle de la foto de la mesa (solo con `board`). */
  street: T.Optional(LiveStreet),
  /** Dueño de las cartas (solo con `hole`). */
  playerId: T.Optional(T.String()),
  /** JPEG en base64 (con o sin el prefijo data:). */
  image: T.String({ minLength: 100, maxLength: 600_000 }),
}, 'LivePhotoBody');

// ─── Análisis de la partida (historial de manos) ────────────────────────────
const Street = T.Union([T.Literal('preflop'), T.Literal('flop'), T.Literal('turn'), T.Literal('river')]);
const ActionKindSchema = T.Union([T.Literal('fold'), T.Literal('check'), T.Literal('call'), T.Literal('raise')]);
const Cards = T.Array(T.String());
/** n de d oportunidades (d = 0: sin datos). */
const Rate = Obj({ n: T.Integer(), d: T.Integer() });

export const PlayerInsights = Obj({
  playerId: T.String(),
  hands: T.Integer(),
  net: T.Number(),
  bb100: T.Number(),
  vpip: Rate, pfr: Rate, threeBet: Rate, foldToThreeBet: Rate, cbet: Rate, foldToCbet: Rate, steal: Rate, bbDefend: Rate,
  aggression: Obj({ raises: T.Integer(), calls: T.Integer() }),
  aggressionFreq: Rate,
  wtsd: Rate, wsd: Rate, wwsf: Rate,
  avgPot: T.Number(),
  avgThinkMs: Nullable(T.Number()),
  avgCardScore: Nullable(T.Number()),
  byPosition: T.Array(Obj({ position: T.String(), hands: T.Integer(), net: T.Number(), netBB: T.Number() })),
  allIn: Obj({ hands: T.Integer(), net: T.Number(), evNet: T.Number() }),
}, 'PlayerInsights');

const SeriesPoint = Obj({ handNo: T.Integer(), values: T.Record(T.String(), T.Number()) });

export const HandRow = Obj({
  id: T.Integer(), handNo: T.Integer(), pot: T.Number(), board: Cards, endedOn: Street, wentToShowdown: T.Boolean(), bigBlind: T.Number(),
  players: T.Array(Obj({
    playerId: T.String(), position: Nullable(T.String()), hole: Cards, net: T.Number(), foldedStreet: Nullable(Street),
    showdown: T.Boolean(), pending: T.Boolean(),
  })),
  actions: T.Array(Obj({
    playerId: T.String(), street: Nullable(Street), kind: Nullable(ActionKindSchema), amount: Nullable(T.Number()),
    auto: T.Boolean(), allIn: T.Boolean(),
  })),
}, 'HandRow');

export const SessionAnalysis = Obj({
  /** Nombre de cada jugador por id. */
  names: T.Record(T.String(), T.String()),
  hands: T.Integer(),
  handsWithRunout: T.Integer(),
  players: T.Array(PlayerInsights),
  handRows: T.Array(HandRow),
  series: Obj({
    net: T.Array(SeriesPoint),
    evNet: T.Array(SeriesPoint),
    pot: T.Array(Obj({ handNo: T.Integer(), pot: T.Number(), endedOn: Street, showdown: T.Boolean() })),
    endedOn: Obj({ preflop: T.Integer(), flop: T.Integer(), turn: T.Integer(), river: T.Integer() }),
  }),
  whatIf: Obj({
    allIns: T.Array(Obj({
      handNo: T.Integer(), playerId: T.String(), equity: T.Number(), net: T.Number(), evNet: T.Number(), hole: Cards, board: Cards,
    })),
    folds: T.Array(Obj({
      handNo: T.Integer(), playerId: T.String(), street: Street, toCall: T.Number(), hole: Cards, board: Cards,
      result: T.Union([T.Literal('win'), T.Literal('tie'), T.Literal('lose')]), delta: T.Number(), auto: T.Boolean(),
    })),
    calls: T.Array(Obj({
      handNo: T.Integer(), playerId: T.String(), street: Street, toCall: T.Number(), committed: T.Number(), net: T.Number(), won: T.Boolean(),
    })),
    luck: T.Array(Obj({
      playerId: T.String(), allInHands: T.Integer(), net: T.Number(), evNet: T.Number(), luck: T.Number(),
      avgCardScore: Nullable(T.Number()), cardScoreVsTable: Nullable(T.Number()), vpipRate: Nullable(T.Number()),
    })),
  }),
}, 'SessionAnalysis');


// ─── Backup ──────────────────────────────────────────────────────────────────
/** Formato del backup de la APK. Los datos legacy se validan en la API. */
export const BackupFile = T.Object({
  exportedAt: T.Optional(T.String()),
  appVersion: T.Optional(T.String()),
  data: T.Object({
    poker_players: T.Array(T.Any()),
    poker_sessions: T.Array(T.Any()),
    poker_debts: T.Array(T.Any()),
    poker_seasons: T.Optional(T.Array(T.Any())),
  }, { additionalProperties: true }),
}, { additionalProperties: true, title: 'BackupFile' });
export const ImportQuery = Obj({ dryRun: T.Optional(T.Boolean()) });
export const ImportResult = Obj({
  dryRun: T.Boolean(),
  counts: Obj({
    players: T.Number(), archivedPlayers: T.Number(), adjustments: T.Number(), seasons: T.Number(),
    sessions: T.Number(), debts: T.Number(),
  }),
  warnings: T.Array(T.String()),
}, 'ImportResult');

// ─── Parámetros y respuestas simples ─────────────────────────────────────────
export const GroupParams = Obj({ groupId: T.String() });
export const IdParams = Obj({ groupId: T.String(), id: T.String() });
export const SeasonParams = Obj({ groupId: T.String(), seasonId: T.String() });
export const AdjustmentParams = Obj({ groupId: T.String(), id: T.String(), adjustmentId: T.String() });
export const ParticipantParams = Obj({ groupId: T.String(), id: T.String(), playerId: T.String() });
export const SeatParams = Obj({ groupId: T.String(), playerId: T.String() });
/** Una mesa concreta del grupo (cada partida en curso tiene la suya, más la sala de espera). */
export const TableParams = Obj({ groupId: T.String(), tableId: T.String({ maxLength: 64 }) });
export const TableSeatParams = Obj({ groupId: T.String(), tableId: T.String({ maxLength: 64 }), playerId: T.String() });
export const BuyParams = Obj({ groupId: T.String(), id: T.String(), buyId: T.String() });
export const Ok = Obj({ ok: T.Boolean() }, 'Ok');
export const Deleted = Obj({ deleted: T.Boolean() }, 'Deleted');

// ─── Mesa online (Texas Hold'em) ─────────────────────────────────────────────
const Chips = T.Integer({ minimum: 1, maximum: 1_000_000_000 });
export const TableStatus = T.Union([T.Literal('waiting'), T.Literal('playing')]);
export const TableSeat = Obj({
  playerId: T.String(), name: T.String(), stack: T.Integer(),
  status: T.Union([T.Literal('sitting'), T.Literal('out')]),
  /** Conectado: renovó su presencia hace pocos segundos (o lo sentó un administrador). */
  online: T.Boolean(), isYou: T.Boolean(),
  /** Un administrador puede jugar por él: es un jugador sin usuario. */
  managed: T.Boolean(),
  /** En esta partida: recompras (compras después de la entrada), fichas compradas en total y neto (fichas ahora menos compradas). */
  rebuys: T.Integer(), bought: T.Integer(), net: T.Integer(),
}, 'TableSeat');
export const HandPlayerView = Obj({
  playerId: T.String(), stack: T.Integer(), bet: T.Integer(), totalBet: T.Integer(),
  folded: T.Boolean(), allIn: T.Boolean(),
  /** Sin fichas: se le repartió pero no ve sus cartas ni juega hasta recomprar (solo puede retirarse). */
  pending: T.Boolean(),
  /** Tus cartas, las mostradas en el showdown, o "??" si están ocultas. */
  hole: T.Array(T.String()),
  /** Índices de `hole` que ven todos los de la mesa: el showdown o lo que el jugador decidió mostrar. */
  shown: T.Array(T.Integer()),
}, 'HandPlayerView');
export const LegalActionsView = Obj({
  toCall: T.Integer(), canCheck: T.Boolean(), canCall: T.Boolean(), callAmount: T.Integer(),
  canRaise: T.Boolean(), minRaiseTo: T.Integer(), maxRaiseTo: T.Integer(),
  /** Sin fichas: solo puede retirarse, o recomprar para jugar la mano. */
  mustBuy: T.Boolean(),
}, 'LegalActions');
export const HandView = Obj({
  handNo: T.Integer(),
  /** Número de la mano dentro de la partida en curso (1 = la primera). */
  gameHandNo: T.Integer(),
  street: T.Union([T.Literal('preflop'), T.Literal('flop'), T.Literal('turn'), T.Literal('river'), T.Literal('done')]),
  board: T.Array(T.String()),
  /** Cuántas de las últimas cartas de `board` no salieron en la mano: se muestran porque quien ganó por abandono mostró las suyas. */
  runout: T.Integer(),
  pot: T.Integer(), currentBet: T.Integer(), minRaise: T.Integer(),
  button: T.Integer(), toActPlayerId: Nullable(T.String()),
  players: T.Array(HandPlayerView),
  /** Solo viene si es tu turno, o el de un jugador que manejás. */
  legal: Nullable(LegalActionsView),
  /** De quién son las acciones de `legal`: vos o un jugador sin usuario que manejás como administrador. */
  actingPlayerId: Nullable(T.String()),
  /** Última jugada de la mano. amount: lo igualado (call) o el total al que subió (raise, allin). */
  lastAction: Nullable(Obj({
    playerId: T.String(),
    type: T.Union([T.Literal('fold'), T.Literal('check'), T.Literal('call'), T.Literal('raise'), T.Literal('allin')]),
    amount: T.Optional(T.Integer()),
    /** true si la jugó el servidor por tiempo agotado. */
    auto: T.Optional(T.Boolean()),
  })),
  /**
   * Solo si hubo showdown: `reason`, por qué ganó, con la carta que desempata si hizo falta ("Doble par de jotas y
   * ochos, con as de kicker"); `cards`, las 5 cartas que forman su jugada (de la mesa y de su mano, que se muestra).
   */
  payouts: T.Array(Obj({
    playerId: T.String(), amount: T.Integer(), reason: T.Optional(T.String()), cards: T.Optional(T.Array(T.String())),
  })),
  showdown: T.Array(Obj({ playerId: T.String(), hole: T.Array(T.String()), handName: T.String() })),
}, 'HandView');
export const BjResult = T.Union([
  T.Literal('blackjack'), T.Literal('win'), T.Literal('push'), T.Literal('lose'), T.Literal('bust'), T.Literal('skipped'),
]);
/** Análisis mínimo de la partida de blackjack: cómo les fue a quienes jugaron su mano contra el croupier. */
export const BjStats = Obj({
  hands: T.Integer(), wins: T.Integer(), pushes: T.Integer(), losses: T.Integer(), blackjacks: T.Integer(), busts: T.Integer(),
  best: Nullable(Obj({ playerId: T.String(), name: T.String(), delta: T.Integer() })),
  worst: Nullable(Obj({ playerId: T.String(), name: T.String(), delta: T.Integer() })),
}, 'BjStats');
/** Una mano de blackjack «contra todos»: un jugador contra el croupier y, por cabeza, contra todos los demás. */
export const BjView = Obj({
  handId: T.Integer(),
  /** solo: blackjack contra todos. interlude: la mano de cada jugador cuando suben las ciegas. */
  kind: T.Union([T.Literal('solo'), T.Literal('interlude')]),
  /** Interludio: qué mano es (1 de N) y el nivel de ciegas que lo disparó. */
  position: Nullable(Obj({ index: T.Integer(), total: T.Integer(), level: T.Integer() })),
  /** Quien juega la mano; los demás son sus rivales. */
  playerId: T.String(),
  /** Fichas de quien juega al empezar la mano (en el interludio, las virtuales de la partida de blackjack). */
  playerStack: T.Integer(),
  /** Partida en la que se registra la mano (aparte de la de póker) y si ya se cerró al terminar la vuelta. */
  sessionId: T.String(), sessionClosed: T.Boolean(),
  phase: T.Union([T.Literal('betting'), T.Literal('player'), T.Literal('done')]),
  /** Apuesta por cabeza (ya duplicada si dobló), mínima y tope: con el tope nadie queda debiendo más de lo que tiene. */
  bet: T.Integer(), minBet: T.Integer(), maxBet: T.Integer(),
  player: T.Array(T.String()),
  /** El croupier: su segunda carta va como "??" hasta que la muestra. */
  dealer: T.Array(T.String()),
  playerTotal: T.Integer(),
  /** Total de las cartas del croupier que se ven. */
  dealerTotal: Nullable(T.Integer()),
  result: Nullable(BjResult),
  canDouble: T.Boolean(),
  /** Tu jugador (o uno que manejás) si te toca apostar o jugar. */
  actingPlayerId: Nullable(T.String()),
  rivals: T.Array(Obj({ playerId: T.String(), stack: T.Integer() })),
  /** Al terminar: lo que ganó o perdió cada uno (el jugador y sus rivales). */
  deltas: T.Array(Obj({ playerId: T.String(), delta: T.Integer() })),
  /** Análisis de la partida en la que se registra la mano. */
  stats: BjStats,
}, 'BjView');
/** Una apuesta de ruleta: el pleno (`n` de 0 a 36), docena y columna (`n` de 1 a 3) o una de las externas. */
export const RouletteBet = Obj({
  type: T.Union([
    T.Literal('straight'), T.Literal('red'), T.Literal('black'), T.Literal('odd'), T.Literal('even'),
    T.Literal('low'), T.Literal('high'), T.Literal('dozen'), T.Literal('column'),
  ]),
  n: T.Optional(T.Integer({ minimum: 0, maximum: 36 })),
  amount: T.Integer({ minimum: 1, maximum: 1_000_000 }),
}, 'RouletteBet');
/** Análisis mínimo de la partida de ruleta. */
export const RouletteStats = Obj({
  rounds: T.Integer(), red: T.Integer(), black: T.Integer(), zero: T.Integer(),
  /** Los números que más salieron (al menos 2 veces). */
  hot: T.Array(Obj({ n: T.Integer(), count: T.Integer() })),
  /** Rondas seguidas, hasta la última, con el mismo color. */
  streak: Nullable(Obj({ color: T.Union([T.Literal('red'), T.Literal('black'), T.Literal('green')]), count: T.Integer() })),
  wagered: T.Integer(),
  best: Nullable(Obj({ playerId: T.String(), name: T.String(), net: T.Integer() })),
  worst: Nullable(Obj({ playerId: T.String(), name: T.String(), net: T.Integer() })),
}, 'RouletteStats');
/** La ronda de ruleta en curso (o la última, hasta que se abre otra con la primera apuesta). */
export const RouletteView = Obj({
  roundNo: T.Integer(),
  status: T.Union([T.Literal('betting'), T.Literal('done')]),
  /** Cuándo se cierran las apuestas y gira; null si todavía no hay apuestas o la ronda terminó. */
  deadline: Nullable(T.String()),
  /** Tus apuestas en la ronda que se está jugando (o las del jugador que manejás); vacío si no apostaste o la ronda ya giró. */
  mine: T.Array(RouletteBet),
  /** Tus apuestas de la última ronda que giró, para repetirlas; vacío si no apostaste. */
  last: T.Array(RouletteBet),
  /** Tu jugador (o uno que manejás) si podés apostar ahora; null si estás afuera o sos solo espectador. */
  actingPlayerId: Nullable(T.String()),
  /** Total apostado por jugador (y si tocó «Listo», que ya no se usa desde la web). El detalle de cada apuesta se ve recién cuando gira. */
  totals: T.Array(Obj({ playerId: T.String(), total: T.Integer(), ready: T.Boolean() })),
  /** Al girar: el detalle de las apuestas de cada jugador. */
  bets: T.Array(Obj({ playerId: T.String(), bets: T.Array(RouletteBet) })),
  /** Número sorteado; null mientras se apuesta. */
  result: Nullable(T.Integer({ minimum: 0, maximum: 36 })),
  /** Al girar: lo que ganó o perdió cada apostador con sus apuestas, lo que ganó la casa y el cambio de saldo de cada uno. */
  nets: T.Array(Obj({ playerId: T.String(), net: T.Integer() })),
  house: Nullable(T.Integer()),
  deltas: T.Array(Obj({ playerId: T.String(), delta: T.Integer() })),
  /** Los últimos 10 números que salieron en esta mesa (también de partidas anteriores), del más nuevo al más viejo. */
  history: T.Array(T.Integer()),
  /** Análisis de la partida en curso. */
  stats: RouletteStats,
  minBet: T.Integer(), maxBet: T.Integer(),
}, 'RouletteView');
/** Jugadas del tragamonedas, de la mejor a la peor. */
export const SlotHand = T.Union([
  T.Literal('five'), T.Literal('royal'), T.Literal('straightFlush'), T.Literal('four'), T.Literal('full'), T.Literal('flush'),
  T.Literal('straight'), T.Literal('three'), T.Literal('twoPair'), T.Literal('jacks'),
]);
/** Un giro del tragamonedas. Cartas como en el póker («As», «Th»); «JK» es el Joker y «PC» una ficha (giros gratis). */
export const SlotSpin = Obj({
  spinNo: T.Integer(),
  playerId: T.String(),
  bet: T.Integer(),
  /** Giro gratis: no se pagó la apuesta. */
  free: T.Boolean(),
  /** 5 rodillos, cada uno con 3 lugares de arriba a abajo; la fila del medio es la línea de pago. */
  reels: T.Array(T.Array(T.String())),
  /** Jugada de la línea; null si no pagó. */
  hand: Nullable(SlotHand),
  /** La carta que hizo el Joker, si sirvió. */
  jokerAs: Nullable(T.String()),
  /** Lo que ganó o perdió quien giró (lo ponen o se lo llevan los demás del grupo). */
  net: T.Integer(),
  /** Lo que se llevó del pozo del grupo (escalera real sin Joker). */
  potWon: T.Integer(),
  /** Giros gratis que ganó con este giro (3 fichas PC). */
  freeWon: T.Integer(),
  /** Giros gratis que le quedaban después de este giro. */
  freeLeft: T.Integer(),
}, 'SlotSpin');
/** El tragamonedas de la partida en curso. */
export const SlotsView = Obj({
  minBet: T.Integer(), maxBet: T.Integer(),
  /** Pozo del grupo, en pesos con centavos: crece con cada giro pago y se lo lleva (en pesos enteros) la escalera real sin Joker. Sigue de una partida a otra. */
  pot: T.Number(),
  /** Tu jugador (o uno que manejás) si podés girar ahora; null si estás afuera o sos solo espectador. */
  actingPlayerId: Nullable(T.String()),
  /** Giros gratis que le quedan a ese jugador y con qué apuesta. */
  freeLeft: T.Integer(),
  freeBet: Nullable(T.Integer()),
  /** El último giro de ese jugador en esta partida. */
  last: Nullable(SlotSpin),
  /** Los últimos giros de la partida, de todos, del más nuevo al más viejo. */
  feed: T.Array(SlotSpin),
  /** Giros de la partida. */
  spins: T.Integer(),
}, 'SlotsView');
export const TableView = Obj({
  id: T.String(), status: TableStatus, sessionId: Nullable(T.String()),
  /** Ciegas de la mano en curso (o las que se usarán en la próxima). */
  smallBlind: T.Integer(), bigBlind: T.Integer(), buyIn: T.Integer(),
  /** Ciegas por tiempo: lo que se usará en la próxima mano, el nivel y cuándo sube (null si no hay más subidas). */
  blinds: Obj({
    minutes: T.Integer(), level: T.Integer(), small: T.Integer(), big: T.Integer(), atCap: T.Boolean(), nextAt: Nullable(T.String()),
  }, 'TableBlinds'),
  /** Cambia con cada acción: se envía de vuelta en POST /table/action. */
  version: T.Integer(),
  /** Segundos por turno (0 = sin límite) y vencimiento del turno en curso. */
  turnSeconds: T.Integer(),
  /** Al terminar cada mano se muestran las cartas de todos. */
  showAllCards: T.Boolean(),
  turnDeadline: Nullable(T.String()),
  /** Hora del servidor, para calcular la cuenta regresiva sin depender del reloj del cliente. */
  serverTime: T.String(),
  seats: T.Array(TableSeat),
  /** Tope de una recompra: la mitad de las fichas de quien más tiene en la mesa. */
  maxRebuy: T.Integer(),
  /** Tu jugador en este grupo; null si todavía no elegiste nick. */
  myPlayerId: Nullable(T.String()),
  /** Nombre de quien inició la partida, que es quien reparte y la cierra; null sin partida. */
  host: Nullable(T.String()),
  /** Si podés repartir la próxima mano y cerrar la partida: sos administrador o quien la inició (o esa persona ya no está en la mesa). */
  canHost: T.Boolean(),
  /** Vos iniciaste la partida: tu pantalla avisa que seguís (POST /table/ping) aunque no estés sentado. */
  isHost: T.Boolean(),
  hand: Nullable(HandView),
  /** Juego de la mesa en curso: póker, blackjack o ruleta contra todos. */
  game: T.Union([T.Literal('holdem'), T.Literal('blackjack'), T.Literal('roulette'), T.Literal('slots')]),
  /** Apuestas mínima y máxima del blackjack contra todos. */
  bjMinBet: T.Integer(),
  bjMaxBet: T.Integer(),
  /** En el póker: al subir las ciegas, todos juegan una mano de blackjack. */
  bjInterlude: T.Boolean(),
  /** La mano de blackjack en curso (o la última, hasta que se reparta otra cosa); null si no corresponde mostrarla. */
  blackjack: Nullable(BjView),
  /** Ruleta: ficha mínima, apuesta máxima por jugador y por ronda, y segundos para apostar. */
  rouMinBet: T.Integer(), rouMaxBet: T.Integer(), rouBetSeconds: T.Integer(),
  /** La ronda de ruleta en curso o la última; null si no se juega a la ruleta o todavía no hubo apuestas. */
  roulette: Nullable(RouletteView),
  /** Tragamonedas: apuesta mínima y máxima por giro. */
  slotMinBet: T.Integer(), slotMaxBet: T.Integer(),
  /** El tragamonedas de la partida en curso; null si no se juega. */
  slots: Nullable(SlotsView),
}, 'TableView');
// ─── Video de la mesa (señalización WebRTC por el WebSocket) ─────────────────
/**
 * start/stop: un jugador empieza o corta su transmisión (sin `to`: les llega a todos).
 * watch: un espectador le pide a quien transmite que le mande el video.
 * offer/answer/ice: negociación WebRTC punto a punto (con `to`).
 */
export const RtcKind = T.Union([
  T.Literal('start'), T.Literal('stop'), T.Literal('watch'),
  T.Literal('offer'), T.Literal('answer'), T.Literal('ice'),
]);
export const RtcClientMessage = Obj({
  type: T.Literal('rtc'), kind: RtcKind,
  /** Conexión destino (el `from` de un mensaje anterior). */
  to: T.Optional(T.String({ maxLength: 64 })),
  /** Solo con `start`: «face» es la cara de un jugador; «table» es la cámara de la mesa (la manda un operador de una sala remota). */
  source: T.Optional(T.Union([T.Literal('face'), T.Literal('table')])),
  data: T.Optional(T.Unknown()),
}, 'RtcClientMessage');
export const RtcServerMessage = Obj({
  type: T.Literal('rtc'), kind: RtcKind,
  /** Conexión que lo envió, asignada por el servidor. */
  from: T.String(),
  /** Jugador de esa conexión; null si es un administrador sin jugador propio. */
  playerId: Nullable(T.String()),
  /** De qué es el video de esa conexión (por defecto, la cara de su jugador). */
  source: T.Optional(T.Union([T.Literal('face'), T.Literal('table')])),
  data: T.Optional(T.Unknown()),
}, 'RtcServerMessage');

/**
 * Paleta fija de emojis animados que se pueden mandar a la mesa. `id` es el código Unicode: así se llama su animación
 * en Noto Emoji Animation (Google). Solo viajan estos ids: nunca texto libre.
 */
export { TABLE_EMOJIS, type TableEmojiId } from './emojis';
const EmojiId = T.Union(TABLE_EMOJIS.map(e => T.Literal(e.id)));
export const EmojiClientMessage = Obj({ type: T.Literal('emoji'), id: EmojiId }, 'EmojiClientMessage');
export const EmojiServerMessage = Obj({
  type: T.Literal('emoji'), id: EmojiId,
  /** Jugador del que lo manda; null si no tiene (p. ej. un administrador que mira). */
  playerId: Nullable(T.String()),
  name: T.String({ maxLength: 60 }),
}, 'EmojiServerMessage');

export const StartTableBody = Obj({
  smallBlind: T.Optional(Chips), bigBlind: T.Optional(Chips), buyIn: T.Optional(Chips),
  /** 0 = sin límite; si no, entre 10 y 300 segundos. */
  turnSeconds: T.Optional(T.Integer({ minimum: 0, maximum: 300 })),
  /** Cada cuántos minutos se duplican las ciegas: 0 (nunca) o entre 5 y 120. */
  blindMinutes: T.Optional(T.Integer({ minimum: 0, maximum: 120 })),
  /** Al terminar cada mano se muestran las cartas de todos, también las de quienes se retiraron. */
  showAllCards: T.Optional(T.Boolean()),
  /** Juego de la mesa: póker (por defecto), blackjack contra todos o ruleta. */
  game: T.Optional(T.Union([T.Literal('holdem'), T.Literal('blackjack'), T.Literal('roulette'), T.Literal('slots')])),
  /** Blackjack contra todos: apuesta mínima y máxima (no hay compra inicial: el saldo de cada uno arranca en 0). */
  bjMinBet: T.Optional(Chips),
  bjMaxBet: T.Optional(Chips),
  /** Ruleta: ficha mínima, apuesta máxima por jugador y por ronda, y segundos para apostar (entre 10 y 300). */
  rouMinBet: T.Optional(Chips), rouMaxBet: T.Optional(Chips), rouBetSeconds: T.Optional(T.Integer({ minimum: 10, maximum: 300 })),
  /** Tragamonedas: apuesta mínima y máxima por giro (la máxima la fija un administrador). */
  slotMinBet: T.Optional(Chips), slotMaxBet: T.Optional(Chips),
  /** Póker: cada vez que suben las ciegas, todos juegan una mano de blackjack (por defecto sí). */
  bjInterlude: T.Optional(T.Boolean()),
});
/** Tragamonedas: girar. Con giros gratis pendientes se ignora la apuesta (se usa la que los ganó). */
export const SlotSpinBody = Obj({
  bet: Chips,
  /** Solo administradores: girar por un jugador sin usuario. */
  playerId: T.Optional(T.String()),
});
/** Ruleta: las apuestas de un jugador en la ronda (reemplazan a las anteriores). */
export const RouletteBetsBody = Obj({
  bets: T.Array(RouletteBet, { maxItems: 20 }),
  /** Opcional: dar la ronda por lista (gira cuando lo están todos los conectados). La web ya no lo manda. */
  ready: T.Optional(T.Boolean()),
  /** Solo administradores: apostar por un jugador sin usuario. */
  playerId: T.Optional(T.String()),
});
export const BjBetBody = Obj({
  version: T.Integer(),
  amount: Chips,
  /** Solo administradores: jugar por un jugador sin usuario. */
  playerId: T.Optional(T.String()),
});
export const BjActBody = Obj({
  version: T.Integer(),
  action: T.Union([T.Literal('hit'), T.Literal('stand'), T.Literal('double')]),
  playerId: T.Optional(T.String()),
});
export const TableActionBody = Obj({
  version: T.Integer(),
  /** Solo administradores: jugar por un jugador sin usuario. */
  playerId: T.Optional(T.String()),
  action: T.Union([
    Obj({ type: T.Literal('fold') }), Obj({ type: T.Literal('check') }), Obj({ type: T.Literal('call') }),
    Obj({ type: T.Literal('allin') }), Obj({ type: T.Literal('raise'), to: Chips }),
  ]),
});
export const RebuyBody = Obj({
  /** Fichas a comprar (hasta `maxRebuy`); si falta, la entrada o el tope si es menor. */
  amount: T.Optional(Chips),
});
export const RevealBody = Obj({
  /** Qué cartas mostrar (0 y/o 1); si falta, las dos. Mostrar una sola es solo del único jugador que queda. */
  cards: T.Optional(T.Array(T.Integer({ minimum: 0, maximum: 1 }), { minItems: 1, maxItems: 2, uniqueItems: true })),
  /** Solo administradores: mostrar las cartas de un jugador sin usuario. */
  playerId: T.Optional(T.String()),
});
export const CloseTableResponse = Obj({ sessionId: T.String(), table: TableView }, 'CloseTableResponse');
/** Una partida en curso del grupo, como se ve en la lista de «Mesa». */
export const TableGame = Obj({
  id: T.String(),
  game: T.Union([T.Literal('holdem'), T.Literal('blackjack'), T.Literal('roulette'), T.Literal('slots')]),
  /** Quien la inició; null si ya no se sabe. */
  host: Nullable(T.String()),
  /** Los que están sentados jugando, en orden de asiento. */
  players: T.Array(T.String()),
  /** Si podés cerrarla: sos administrador o quien la inició (o esa persona ya no está). */
  canClose: T.Boolean(),
  startedAt: Nullable(T.String()),
}, 'TableGame');
/** Las mesas del grupo: las partidas en curso, la sala de espera para armar otra y en cuál estás jugando vos. */
export const TablesView = Obj({
  games: T.Array(TableGame),
  /** La sala de espera: donde se sientan los que van a iniciar la próxima partida. */
  waitingRoomId: T.String(),
  /** La partida en curso en la que estás sentado (solo se juega una a la vez) o, si no, la que iniciaste sin
   * lugar en ella (p. ej. un administrador que juega por otros); null si ninguna. */
  myTableId: Nullable(T.String()),
}, 'TablesView');

// ─── Tipos para clientes ─────────────────────────────────────────────────────
export type ApiRole = Static<typeof Role>;
export type ApiAdminOverview = Static<typeof AdminOverview>;
export type ApiUser = Static<typeof User>;
export type ApiGroupRef = Static<typeof GroupRef>;
export type ApiGroup = Static<typeof Group>;
export type ApiAuthResponse = Static<typeof AuthResponse>;
export type ApiPlayer = Static<typeof Player>;
export type ApiPlayerAdjustment = Static<typeof PlayerAdjustment>;
export type ApiPlayerStats = Static<typeof PlayerStats>;
export type ApiPlayerReport = Static<typeof PlayerReport>;
export type ApiBalanceEvolution = Static<typeof BalanceEvolution>;
export type ApiRankingEntry = Static<typeof RankingEntry>;
export type ApiSeason = Static<typeof Season>;
export type ApiSession = Static<typeof Session>;
export type ApiParticipant = Static<typeof Participant>;
export type ApiSessionSummary = Static<typeof SessionSummary>;
export type ApiPlayerBalance = Static<typeof PlayerBalance>;
export type ApiBalancePayment = Static<typeof BalancePayment>;
export type ApiDebt = Static<typeof Debt>;
export type ApiDebtorGroup = Static<typeof DebtorGroup>;
export type ApiPlayerDebts = Static<typeof PlayerDebts>;
export type ApiReorganizeStatus = Static<typeof ReorganizeStatus>;
export type ApiSessionDebtsView = Static<typeof SessionDebtsView>;
export type ApiSessionAnalysis = Static<typeof SessionAnalysis>;
export type ApiLiveView = Static<typeof LiveView>;
export type ApiLiveRoomRef = Static<typeof LiveRoomRef>;
export type ApiLivePhotoMeta = Static<typeof LivePhotoMeta>;
export type ApiLiveCurrent = Static<typeof LiveCurrent>;
export type ApiLiveMode = Static<typeof LiveMode>;
export type ApiLiveStreet = Static<typeof LiveStreet>;
export type ApiPlayerInsights = Static<typeof PlayerInsights>;
export type ApiHandRow = Static<typeof HandRow>;
export type ApiImportResult = Static<typeof ImportResult>;
export type ApiCloseSessionResponse = Static<typeof CloseSessionResponse>;
export type ApiTableView = Static<typeof TableView>;
export type ApiTablesView = Static<typeof TablesView>;
export type ApiTableGame = Static<typeof TableGame>;
export type ApiHandView = Static<typeof HandView>;
export type ApiBjView = Static<typeof BjView>;
export type ApiRouletteView = Static<typeof RouletteView>;
export type ApiRouletteBet = Static<typeof RouletteBet>;
export type ApiSlotsView = Static<typeof SlotsView>;
export type ApiSlotSpin = Static<typeof SlotSpin>;
export type ApiSlotHand = Static<typeof SlotHand>;
export type ApiTableAction = Static<typeof TableActionBody>['action'];
export type ApiRtcKind = Static<typeof RtcKind>;
export type ApiRtcClientMessage = Static<typeof RtcClientMessage>;
export type ApiRtcServerMessage = Static<typeof RtcServerMessage>;
export type ApiEmojiServerMessage = Static<typeof EmojiServerMessage>;
