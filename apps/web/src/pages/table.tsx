import type {
  ApiEmojiServerMessage, ApiGroup, ApiLiveCurrent, ApiLiveRoomRef, ApiPlayer, ApiRouletteBet, ApiRtcServerMessage, ApiTableAction, ApiTableGame, ApiTableView,
  ApiTablesView,
} from '@pokercontrol/contracts';
import { formatMoney, parseAmount } from '@pokercontrol/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { ApiRequestError, api, storageGet, storageSet } from '../api';
import { EmptyCard, PlayerSeat, PokerCard, SeatScore, cardText, markOf, seatPosition, winningCards } from '../components/poker';
import {
  Avatar, Btn, Emoji, Loading, Modal, QueryError, TextField, useAction, useFeedback,
} from '../components/ui';
import { useGroup } from '../context';
import { BjDock, BjFelt, bjAsHand } from './blackjack';
import { RouletteStage, rouAsHand, useRouletteSounds, withoutRound } from './roulette';
import { SlotsStage, slotsAsHand } from './slots';
import { LiveRoom } from './live';
import { useTableSounds, useTickTock } from '../tableSounds';
import { DECKS, FELTS, type Deck, type FeltTheme, type TablePrefs, primeHandSound, useTablePrefs, useTurnAlert, useWakeLock } from '../tablePrefs';
import { shareInvite } from '../share';
import { EmojiFab, EmojiLayer } from '../components/emoji';
import { useTableSocket } from '../useTableSocket';
import { VideoControls, VideoMenu, VideoProvider, useTableVideo } from '../video';
import { NickChooser } from './auth';

const HEARTBEAT_MS = 20_000;
const HAND_POLL_MS = 2_000;
const WAIT_POLL_MS = 3_000;
/** Con el socket en vivo, el polling queda como red de seguridad (y renueva quién está conectado). */
const LIVE_POLL_MS = 15_000;

type Hand = NonNullable<ApiTableView['hand']>;

/** Celular en horizontal: la mesa ocupa toda la pantalla y se oculta el menú (clase en <html>, ver styles.css). */
const LANDSCAPE = '(orientation: landscape) and (max-height: 600px) and (pointer: coarse)';

function useLandscapeTable(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const mq = window.matchMedia(LANDSCAPE);
    const touch = window.matchMedia('(pointer: coarse)');
    const root = document.documentElement;
    let asked = false;
    const apply = () => {
      // table-active: celular o tablet, la mesa llena el alto; table-landscape: además horizontal y a pantalla completa.
      root.classList.toggle('table-active', touch.matches);
      root.classList.toggle('table-landscape', mq.matches);
      if (!mq.matches) {
        asked = false;
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      }
    };
    // El navegador solo permite pantalla completa tras un toque: se pide una vez por cada vez que se gira.
    const onTap = () => {
      if (!mq.matches || asked || document.fullscreenElement) return;
      asked = true;
      void root.requestFullscreen?.().catch(() => {});
    };
    apply();
    mq.addEventListener('change', apply);
    window.addEventListener('click', onTap);
    return () => {
      mq.removeEventListener('change', apply);
      window.removeEventListener('click', onTap);
      root.classList.remove('table-active', 'table-landscape');
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [active]);
}

/** Solo se ve con la mesa en horizontal: entra o sale de pantalla completa. */
function FullscreenButton() {
  const toggle = () => {
    const root = document.documentElement;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void root.requestFullscreen?.().catch(() => {});
  };
  return (
    <button type="button" className="tool-btn fs-btn" aria-label="Pantalla completa" onClick={toggle}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
      </svg>
    </button>
  );
}

const PrefsIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" />
  </svg>
);

/**
 * Barra de la mesa mientras se juega una mano (celular y compu): el estado de la mano y las herramientas
 * (video, preferencias). En el celular reemplaza al menú de abajo, así que lleva una flecha para volver.
 */
function TableBar({ view, hand, updatedAt, live, onPrefs, status, back = false }: {
  view: ApiTableView; hand: Hand; updatedAt: number; live: boolean; onPrefs: () => void; status?: ReactNode;
  /** Mesa elegida de la lista: la flecha vuelve a las partidas del grupo (si no, al menú). */
  back?: boolean;
}) {
  return (
    <div className="table-bar">
      <h1 className="sr-only">Mesa</h1>
      <Link to={back ? '/table' : '/ranking'} className="tool-btn table-back" aria-label={back ? 'Volver a las partidas del grupo' : 'Volver al menú'}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
      </Link>
      {status ?? <Status view={view} hand={hand} updatedAt={updatedAt} />}
      <div className="table-tools">
        {live && <span className="live-dot" role="img" aria-label="En vivo" title="En vivo: recibís los cambios al instante" />}
        <VideoMenu />
        <FullscreenButton />
        <button type="button" className="tool-btn tool-btn-plain" aria-label="Preferencias de la mesa" onClick={onPrefs}><PrefsIcon /></button>
      </div>
    </div>
  );
}

/**
 * «Mesa»: si hay una partida presencial abierta, la conexión remota reemplaza a la mesa online (salvo que se esté jugando
 * una mano online en ese momento). Sin partida presencial, es la mesa online de siempre.
 */
export function TablePage() {
  const { path, key } = useGroup();
  const current = useQuery({
    queryKey: key('live-current'),
    queryFn: () => api<ApiLiveCurrent>(path('/live/current')),
    refetchInterval: 15_000,
  });
  const sessionId = current.data?.session?.id;
  // Solo hace falta saber si la mesa online está en juego cuando hay una partida presencial.
  const online = useQuery({
    queryKey: key('tables'),
    queryFn: () => api<ApiTablesView>(path('/tables')),
    enabled: !!sessionId,
  });
  const playingOnline = (online.data?.games.length ?? 0) > 0;
  const room = useQuery({
    queryKey: key('live-ensure', sessionId ?? ''),
    queryFn: () => api<ApiLiveRoomRef>(path(`/sessions/${sessionId}/live`), { method: 'POST', body: {} }),
    enabled: !!sessionId && online.data !== undefined && !playingOnline,
    staleTime: 5 * 60_000,
  });
  if (current.isLoading || (sessionId && online.isLoading)) return <Loading />;
  if (sessionId && online.data && !playingOnline) {
    if (room.data) return <LiveRoom code={room.data.code} />;
    if (room.error) return <QueryError error={room.error} onRetry={() => { void room.refetch(); }} />;
    return <Loading />;
  }
  return <OnlineTablePage />;
}

function OnlineTablePage() {
  const { group, canEdit } = useGroup();
  // Un administrador puede manejar la mesa sin tener jugador propio.
  if (!group.playerId && !canEdit) {
    return (
      <>
        <div className="page-head"><h1 className="grow">Mesa</h1></div>
        <p className="muted" style={{ marginBottom: 16 }}>Elegí tu jugador para sentarte a la mesa.</p>
        <NickChooser />
      </>
    );
  }
  return <TableLobby />;
}

/** Cada cuánto se revisa la lista de partidas del grupo (las demás mesas no avisan por el socket de la tuya). */
const LOBBY_POLL_MS = 5_000;

/**
 * Las mesas del grupo: si estás jugando una partida, es esa. Si no, las partidas en curso (para entrar a mirar, sumarte
 * o cerrarlas) y debajo la sala de espera para armar otra.
 */
function TableLobby() {
  const { path, key } = useGroup();
  const tables = useQuery({
    queryKey: key('tables'),
    queryFn: () => api<ApiTablesView>(path('/tables')),
    refetchInterval: LOBBY_POLL_MS,
  });
  if (tables.isLoading) return <Loading />;
  if (tables.error || !tables.data) return <QueryError error={tables.error} onRetry={() => { void tables.refetch(); }} />;
  const { games, waitingRoomId, myTableId } = tables.data;
  if (myTableId) return <TableView key={myTableId} tableId={myTableId} />;
  return <TableView key={waitingRoomId} tableId={waitingRoomId} games={games} />;
}

/** Una mesa elegida de la lista (/table/:tableId): para mirar una partida en curso o sumarse. */
export function TableByIdPage() {
  const { tableId = '' } = useParams();
  const { group, canEdit } = useGroup();
  if (!group.playerId && !canEdit) return <Navigate to="/table" replace />;
  return <TableView key={tableId} tableId={tableId} picked />;
}

const GAME_NAMES: Record<ApiTableGame['game'], string> = { holdem: 'Póker', blackjack: 'Blackjack', roulette: 'Ruleta', slots: 'Tragamonedas' };

/** Las partidas en curso del grupo, cada una con su mesa: entrar (mirar o sumarse) y, quien puede, cerrarla. */
function GamesInProgress({ games }: { games: ApiTableGame[] }) {
  const { path, key, invalidate } = useGroup();
  const qc = useQueryClient();
  const { confirm } = useFeedback();
  const { busy, run } = useAction();
  const navigate = useNavigate();
  if (games.length === 0) return null;
  const close = async (g: ApiTableGame) => {
    const ok = await confirm({
      title: `¿Cerrar ${GAME_NAMES[g.game].toLowerCase() === 'póker' ? 'el póker' : `${g.game === 'slots' ? 'el' : 'la'} ${GAME_NAMES[g.game].toLowerCase()}`}?`,
      message: 'Lo que ganó o perdió cada uno pasa a ser su resultado final y se suma a los saldos. No se puede deshacer.',
      confirmLabel: 'Cerrar partida',
    });
    if (!ok) return;
    void run(async () => {
      await api(path(`/tables/${g.id}/close`), { method: 'POST', idempotent: true });
      await qc.invalidateQueries({ queryKey: key('tables') });
      await invalidate();
    });
  };
  return (
    <section className="card games-list" aria-labelledby="games-title" data-testid="games-in-progress">
      <h2 id="games-title">Partidas en curso</h2>
      <ul>
        {games.map(g => (
          <li key={g.id} data-testid="game-in-progress">
            <div className="grow">
              <b>{GAME_NAMES[g.game]}</b>
              <p className="small muted">
                {g.host ? `La inició ${g.host}` : 'En curso'}
                {' · '}{g.players.length === 0 ? 'nadie sentado' : g.players.join(', ')}
              </p>
            </div>
            <Btn variant="ghost" onClick={() => navigate(`/table/${g.id}`)}>Entrar</Btn>
            {g.canClose && <Btn variant="danger" busy={busy} onClick={() => { void close(g); }}>Cerrar</Btn>}
          </li>
        ))}
      </ul>
      <p className="small muted">Se juega una partida a la vez: para sumarte a otra, salí de la tuya. Abajo podés armar una nueva.</p>
    </section>
  );
}

function TableView({ tableId, games, picked = false }: { tableId: string; games?: ApiTableGame[]; picked?: boolean }) {
  const { group, canEdit, path: groupPath, key, invalidate } = useGroup();
  /** Las rutas de esta mesa: /tables/:tableId/... */
  const path = (suffix: string) => groupPath(suffix.replace(/^\/table(?=\/|$)/, `/tables/${tableId}`));
  const qc = useQueryClient();
  const { confirm, notify } = useFeedback();
  const { busy, run } = useAction();
  const queryKey = key('table', tableId);
  const [standing, setStanding] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  // La ruleta avisa cuando gira: hasta que termina no se muestran saldos que adelanten el resultado.
  const [rouSpinning, setRouSpinning] = useState(false);
  // Tragamonedas: mientras giran los rodillos, «Administrar mesa» muestra los saldos de antes (sin adelantar el resultado).
  const [slotSpinning, setSlotSpinning] = useState(false);
  const [closedId, setClosedId] = useState<string | null>(null);
  const [prefs, setPrefs] = useTablePrefs();

  // Cualquier aviso refresca la mesa. No se compara la versión: sentarse o levantarse cambia lo que
  // se ve sin cambiar la versión de la mano (que solo protege las jugadas). Un GET repetido sale barato.
  // El socket necesita el manejador de video y el video necesita el socket: se une por ref.
  const signal = useRef<(msg: ApiRtcServerMessage) => void>(() => {});
  const emojiHandler = useRef<(m: ApiEmojiServerMessage) => void>(() => {});
  const socket = useTableSocket(group.id, () => {
    void qc.invalidateQueries({ queryKey });
    void qc.invalidateQueries({ queryKey: key('tables') });
  }, msg => signal.current(msg), msg => emojiHandler.current(msg), { table: tableId });
  const { live } = socket;
  const video = useTableVideo(socket, group.playerId);
  signal.current = video.onSignal;
  const query = useQuery({
    queryKey,
    queryFn: () => api<ApiTableView>(path('/table')),
    refetchInterval: q => (live ? LIVE_POLL_MS : q.state.data?.status === 'playing' ? HAND_POLL_MS : WAIT_POLL_MS),
    staleTime: 0,
  });
  const view = query.data;
  const [slotHeld, setSlotHeld] = useState(query.data);
  useEffect(() => { if (!slotSpinning && view) setSlotHeld(view); }, [slotSpinning, view]);
  const me = view?.seats.find(s => s.isYou);
  // Mientras se muestra una mano de blackjack, la mano de póker (si la hay) queda de fondo.
  const tableHand = view ? (view.blackjack ? bjAsHand(view, view.blackjack) : view.roulette ? rouAsHand(view, view.roulette) : view.slots ? slotsAsHand(view, view.slots) : view.hand) : null;

  // Con la pestaña en segundo plano, el título avisa cuando te toca.
  const myTurn = !!view?.hand?.legal || (!!view?.blackjack?.actingPlayerId && view.blackjack.phase !== 'done');
  useEffect(() => {
    if (!myTurn) return;
    const original = document.title;
    document.title = '🃏 Tu turno · ' + original;
    return () => { document.title = original; };
  }, [myTurn]);
  useTurnAlert(myTurn, prefs);
  useWakeLock(prefs.keepAwake && view?.status === 'playing');
  const log = useHandLog(view);
  // Las ciegas suben entre manos: al empezar la que ya las trae más altas, un aviso.
  const lastHand = useRef<number | null>(null);
  const lastBig = useRef<number | null>(null);
  const handNo = view?.hand?.handNo;
  // Mezclar, repartir, retirarse, mostrar y el aviso de mano nueva (ver tableSounds.ts).
  useTableSounds(view, prefs);
  useRouletteSounds(view?.roulette ?? null, prefs.sound);
  useEffect(() => {
    document.addEventListener('pointerdown', primeHandSound, { once: true });
    return () => document.removeEventListener('pointerdown', primeHandSound);
  }, []);
  const bigBlind = view?.bigBlind;
  const smallBlind = view?.smallBlind;
  useEffect(() => {
    if (handNo === undefined || bigBlind === undefined || handNo === lastHand.current) return;
    lastHand.current = handNo;
    if (lastBig.current !== null && bigBlind > lastBig.current) notify(`Las ciegas subieron a ${formatMoney(smallBlind ?? 0)}/${formatMoney(bigBlind)}.`);
    lastBig.current = bigBlind;
  }, [handNo, bigBlind, smallBlind, notify]);

  useLandscapeTable(view?.status === 'playing' && !!tableHand);
  // En la compu la mesa usa más ancho que el resto de las páginas (ver styles.css).
  useEffect(() => {
    document.documentElement.classList.add('table-page');
    return () => document.documentElement.classList.remove('table-page');
  }, []);

  /** Cada operación devuelve la mesa ya actualizada. */
  const post = async (suffix: string, body?: unknown, opts: { idempotent?: boolean; refresh?: boolean } = {}) => {
    const next = await api<ApiTableView>(path(`/table/${suffix}`), { method: 'POST', body, idempotent: opts.idempotent });
    qc.setQueryData(queryKey, next);
    if (opts.refresh) await invalidate();
    return next;
  };

  // Presencia: en la sala de espera se sienta solo al entrar; con partida en curso solo
  // renueva a quien ya está sentado (sumarse tiene costo: una nueva entrada).
  // En el blackjack contra todos el jugador del grupo ya tiene sus fichas: al conectarse se sienta solo y entra a jugar.
  // Quien salió de un blackjack o una ruleta no vuelve a sentarse solo al volver a la mesa (lo recuerda por partida).
  const stoodKey = view?.sessionId ? `pc_stood_${view.sessionId}` : null;
  const stood = !!stoodKey && storageGet(stoodKey) === '1';
  const canBeat = !!view && !!group.playerId && !standing && (view.status === 'waiting' || me?.status === 'sitting' || (view.game !== 'holdem' && !!me && !stood));
  const beat = useRef<() => void>(() => {});
  beat.current = () => {
    api<ApiTableView>(path('/table/join'), { method: 'POST' }).then(next => qc.setQueryData(queryKey, next)).catch(() => {});
  };
  // También al cambiar de estado la mesa: al cerrar la partida se vacían los asientos y la sala de espera te sienta enseguida.
  const tableStatus = view?.status;
  // Al cerrarse la partida (también si la cerraste al salir), la mesa vuelve a ser sala de espera: te sienta para armar otra.
  const lastStatus = useRef(tableStatus);
  useEffect(() => {
    if (lastStatus.current === 'playing' && tableStatus === 'waiting') setStanding(false);
    lastStatus.current = tableStatus;
  }, [tableStatus]);
  useEffect(() => {
    if (!canBeat) return;
    beat.current();
    const id = setInterval(() => { if (document.visibilityState === 'visible') beat.current(); }, HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [canBeat, tableStatus]);

  // Quien inició la partida reparte: su pantalla avisa que sigue ahí aunque no esté sentado.
  // Si deja de avisar, el servidor habilita a los sentados para que la partida no se trabe.
  const isHost = !!view?.isHost;
  useEffect(() => {
    if (!isHost) return;
    const ping = () => { if (document.visibilityState === 'visible') api<ApiTableView>(path('/table/ping'), { method: 'POST' }).catch(() => {}); };
    ping();
    const id = setInterval(ping, HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [isHost]);

  // Esperando que otro reparta: el permiso puede llegar sin que cambie la mesa (quien inició se fue), así que se consulta cada tanto.
  const waitingDeal = !!view && view.status === 'playing' && !view.canHost && (!view.hand || view.hand.street === 'done');
  useEffect(() => {
    if (!waitingDeal) return;
    const id = setInterval(() => { if (document.visibilityState === 'visible') void query.refetch(); }, HEARTBEAT_MS / 2);
    return () => clearInterval(id);
  }, [waitingDeal]);

  if (query.isLoading) return <Loading />;
  if (query.error || !view) return <QueryError error={query.error} onRetry={() => { void query.refetch(); }} />;

  const join = () => {
    setStanding(false);
    if (stoodKey) storageSet(stoodKey, null);
    void run(() => post('join', undefined, { refresh: true }));
  };
  const leave = () => { setStanding(true); void run(() => post('leave')); };
  /**
   * Salir con la partida en juego (también en medio de una mano). Si sos el último jugador real, la partida se
   * cancela y no se registra; si no, tus fichas siguen en la mesa y te retirás de la mano cuando te toque.
   */
  const leaveGame = async () => {
    const real = view.seats.filter(s => !s.managed && s.status === 'sitting');
    const alone = real.length === 1 && real[0].isYou;
    // Blackjack y ruleta: la banca es todo el grupo, así que la partida no se cancela al irse el último. Quien puede
    // cerrarla la cierra (y se registra); si no, sale y la partida queda abierta hasta que la cierre quien la inició.
    if (view.game !== 'holdem') {
      const closing = alone && view.canHost;
      const ok = await confirm({
        title: closing ? 'Salir y cerrar la partida' : 'Salir de la partida',
        message: closing
          ? 'Sos el último jugador conectado: la partida se cierra. Lo que ganó o perdió cada uno pasa a los saldos. No se puede deshacer.'
          : 'Quedás afuera y no volvés a sentarte solo. La partida sigue abierta hasta que la cierre quien la inició. Podés volver a sentarte.',
        confirmLabel: closing ? 'Cerrar partida' : 'Salir',
      });
      if (!ok) return;
      setStanding(true);
      if (stoodKey) storageSet(stoodKey, '1');
      if (closing) return closeNow();
      void run(() => post('leave', undefined, { refresh: true }));
      return;
    }
    const last = alone;
    const myPlayer = view.hand?.players.find(p => p.playerId === view.myPlayerId);
    const inHand = !!view.hand && view.hand.street !== 'done' && !!myPlayer && !myPlayer.folded;
    const ok = await confirm({
      title: last ? 'Salir y cancelar la partida' : 'Salir de la partida',
      message: last
        ? 'Sos el último jugador: la partida se cancela y no se registra (no suma a saldos, ranking ni historial).'
        : inHand
          ? 'Te retirás de la mano en juego y quedás afuera. Tus fichas siguen en la mesa y cuentan al cerrar. Podés volver a sentarte.'
          : 'Quedás afuera. Tus fichas siguen en la mesa y cuentan al cerrar. Podés volver a sentarte.',
      danger: last, confirmLabel: last ? 'Cancelar partida' : 'Salir',
    });
    if (!ok) return;
    setStanding(true);
    void run(async () => {
      const next = await post('leave', undefined, { refresh: true });
      if (last && next?.status === 'waiting') notify('La partida se canceló y no se registró.');
    });
  };
  const deal = () => run(() => post('deal'));
  /** Ruleta: guarda las apuestas de un jugador (las tuyas o las de uno sin usuario que manejás) y si ya está listo. */
  const rouPut = async (bets: ApiRouletteBet[]) => {
    const acting = view.roulette?.actingPlayerId;
    const next = await api<ApiTableView>(path('/table/roulette/bets'), {
      method: 'PUT', body: { bets, ...(acting && acting !== view.myPlayerId ? { playerId: acting } : {}) },
    });
    qc.setQueryData(queryKey, next);
  };
  /** Tragamonedas: girar (por vos o por el jugador sin usuario que manejás). Los errores los muestra la pantalla del juego. */
  const slotSpin = async (bet: number) => {
    const acting = view.slots?.actingPlayerId;
    const next = await api<ApiTableView>(path('/table/slots/spin'), {
      method: 'POST', body: { bet, ...(acting && acting !== view.myPlayerId ? { playerId: acting } : {}) },
    });
    qc.setQueryData(queryKey, next);
  };
  /** Apostar o jugar la mano de blackjack: si el turno es de un jugador sin usuario que manejás, se juega por él. */
  const bjPost = async (suffix: string, body: object) => {
    try {
      const acting = view.blackjack?.actingPlayerId;
      await post(suffix, { version: view.version, ...body, ...(acting && acting !== view.myPlayerId ? { playerId: acting } : {}) });
    } catch (e) {
      // La mesa cambió mientras decidías: se muestra el estado nuevo, sin molestar.
      if (e instanceof ApiRequestError && e.code === 'stale_state') await query.refetch();
      else throw e;
    }
  };
  const admin = {
    add: (playerId: string) => run(async () => { await post(`seats/${playerId}`, undefined, { refresh: true }); }),
    remove: (playerId: string) => run(async () => {
      const next = await api<ApiTableView>(path(`/table/seats/${playerId}`), { method: 'DELETE' });
      qc.setQueryData(queryKey, next);
    }),
    rebuy: (playerId: string) => run(async () => { await post(`seats/${playerId}/rebuy`, {}, { idempotent: true }); }),
  };
  const close = async () => {
    const ok = await confirm({
      title: '¿Cerrar la partida?',
      message: 'Las fichas de cada uno pasan a ser su resultado final y se suman a los saldos. No se puede deshacer.',
      confirmLabel: 'Cerrar partida',
    });
    if (!ok) return;
    closeNow();
  };
  const closeNow = () => {
    void run(async () => {
      const res = await api<{ sessionId: string; table: ApiTableView }>(path('/table/close'), { method: 'POST', idempotent: true });
      qc.setQueryData(queryKey, res.table);
      await invalidate();
      setClosedId(res.sessionId);
    });
  };

  return (
    <VideoProvider state={video.state}>
      <EmojiLayer handler={emojiHandler} enabled={prefs.emojis} sound={prefs.emojiSound} />
      {/* En el paño el botón va en la esquina del propio paño; en la sala de espera, flotando sobre la página. */}
      {prefs.emojis && !(view.status === 'playing' && tableHand) && <EmojiFab placement="page" live={live} onSend={socket.sendEmoji} />}
      {/* Con una mano en juego, la barra de la mesa reemplaza al encabezado. */}
      {!(view.status === 'playing' && tableHand) && (
        <div className="page-head">
          <h1 className="grow">Mesa</h1>
          {live && <span className="badge badge-muted" title="Recibís los cambios al instante">En vivo</span>}
          {view.status === 'playing' && <span className="badge badge-green">Partida en curso</span>}
          <button type="button" className="icon-btn" aria-label="Preferencias de la mesa" onClick={() => setPrefsOpen(true)}><PrefsIcon /></button>
        </div>
      )}
      <div className={`table-layout${prefs.animations ? ' table-anim' : ''} deck-${prefs.deck} felt-${prefs.felt}`}>
        <div className="table-main">
          {picked && !(view.status === 'playing' && tableHand) && <p className="small"><Link to="/table">← Partidas del grupo</Link></p>}
          {games && games.length > 0 && <GamesInProgress games={games} />}
          {games && games.length > 0 && view.status === 'waiting' && <h2 className="games-next">Armar otra partida</h2>}
          {view.status === 'playing' && !tableHand && <VideoControls />}
          {closedId && view.status === 'waiting' && (
            <div className="notice notice-ok" role="status">
              Partida cerrada. <Link to={`/sessions/${closedId}`}>Ver resultados y saldos</Link>
            </div>
          )}
          {view.status === 'waiting'
            ? <Waiting view={view} canEdit={canEdit} busy={busy} onJoin={join} onLeave={leave} onStart={() => setStartOpen(true)} onAddOpen={() => setAddOpen(true)} />
            : <Playing view={view} updatedAt={query.dataUpdatedAt} busy={busy} sound={prefs.sound}
              fab={prefs.emojis ? <EmojiFab placement="felt" live={live} onSend={socket.sendEmoji} /> : null} onJoin={join} onLeave={leave} onLeaveGame={() => { void leaveGame(); }} onDeal={deal} onClose={close}
              bar={tableHand && <TableBar view={view} hand={tableHand} updatedAt={query.dataUpdatedAt} live={live} back={picked} onPrefs={() => setPrefsOpen(true)}
                status={view.blackjack ? <BjStatus view={view} bj={view.blackjack} updatedAt={query.dataUpdatedAt} /> : view.roulette ? <RouletteStatus view={view} r={view.roulette} updatedAt={query.dataUpdatedAt} /> : view.slots ? <SlotsStatus s={view.slots} /> : undefined} />}
              onReveal={(playerIds, cards) => run(async () => {
                // Varios a la vez (los jugadores que manejás): uno por vez, cada uno con la mesa ya actualizada.
                for (const playerId of playerIds) {
                  await post('reveal', { ...(cards ? { cards } : {}), ...(playerId !== view.myPlayerId ? { playerId } : {}) });
                }
              })}
              onAction={action => run(async () => {
                try {
                  // Si el turno es de un jugador sin usuario que manejás, se juega por él.
                  const acting = view.hand?.actingPlayerId;
                  await post('action', { version: view.version, action, ...(acting && acting !== view.myPlayerId ? { playerId: acting } : {}) });
                } catch (e) {
                  // La mesa cambió mientras decidías: se muestra el estado nuevo, sin molestar.
                  if (e instanceof ApiRequestError && e.code === 'stale_state') await query.refetch();
                  else throw e;
                }
              })}
              onRouBets={rouPut}
              onSlotSpin={slotSpin}
              onRouSpin={() => run(() => post('roulette/spin'))}
              onRouSpinning={setRouSpinning} onSlotSpinning={setSlotSpinning}
              onBjBet={amount => run(() => bjPost('bj/bet', { amount }))}
              onBjAct={action => run(() => bjPost('bj/act', { action }))}
              onRebuy={amount => run(() => post('rebuy', { amount }, { idempotent: true }))} />}
        </div>
        <aside className="table-side" aria-label="Detalle de la mesa">
          {view.status === 'playing' && log.lines.length > 0 && <HandLog handNo={log.handNo} lines={log.lines} />}
          {canEdit && !group.playerId && (
            <details className="card" style={{ marginTop: 16 }}>
              <summary className="strong" style={{ cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center' }}>Quiero jugar yo también</summary>
              <p className="muted small" style={{ margin: '4px 0 12px' }}>Elegí tu jugador para sentarte a la mesa como cualquier otro miembro.</p>
              <NickChooser />
            </details>
          )}
          {canEdit && <AdminSeats view={rouSpinning && view.roulette ? withoutRound(view, view.roulette) : slotSpinning && slotHeld ? slotHeld : view} busy={busy} onAddOpen={() => setAddOpen(true)} {...admin} />}
        </aside>
      </div>
      <PrefsModal open={prefsOpen} onClose={() => setPrefsOpen(false)} prefs={prefs} onChange={setPrefs} />
      {canEdit && <AddPlayerModal view={view} open={addOpen} onClose={() => setAddOpen(false)} busy={busy} onAdd={admin.add} />}
      <StartModal view={view} isAdmin={canEdit} open={startOpen} onClose={() => setStartOpen(false)}
        onStart={cfg => run(async () => {
          await post('start', cfg, { idempotent: true, refresh: true });
          setStartOpen(false);
          setClosedId(null);
        })} busy={busy} />
    </VideoProvider>
  );
}

// ─── Sala de espera ──────────────────────────────────────────────────────────
function Waiting({ view, canEdit, busy, onJoin, onLeave, onStart, onAddOpen }: {
  view: ApiTableView; canEdit: boolean; busy: boolean; onJoin: () => void; onLeave: () => void; onStart: () => void;
  onAddOpen: () => void;
}) {
  const { group, path, key } = useGroup();
  const { notify } = useFeedback();
  const present = view.seats.filter(s => s.online);
  // El botón sigue a tu asiento real (no a lo último que tocaste): al cerrar una partida los asientos se vacían.
  const seated = view.seats.some(s => s.isYou);
  // El blackjack contra todos se juega con uno solo conectado (la banca es todo el grupo); el póker pide 2 (se valida al elegir).
  const canStart = present.length >= 1 && (canEdit || present.some(s => s.isYou));
  // El código de invitación solo les llega a master y admins (misma consulta que Configuración).
  const details = useQuery({ queryKey: key('group-details'), queryFn: () => api<ApiGroup>(path('')), enabled: canEdit });
  const inviteCode = details.data?.inviteCode;
  return (
    <div className="lobby">
      <section className="card" aria-labelledby="lobby-cfg">
        <div className="row-between">
          <h2 id="lobby-cfg">Configuración</h2>
          {inviteCode && <Btn variant="ghost" onClick={() => { void shareInvite(group.name, inviteCode, notify); }}>Invitar</Btn>}
        </div>
        <div className="lobby-cfg">
          <div><span className="xs muted">Entrada</span><strong className="num">{formatMoney(view.buyIn)}</strong></div>
          <div><span className="xs muted">Ciegas</span><strong className="num">{formatMoney(view.smallBlind)}/{formatMoney(view.bigBlind)}</strong></div>
          <div><span className="xs muted">Turno</span><strong className="num">{view.turnSeconds ? `${view.turnSeconds} s` : 'Sin límite'}</strong></div>
          <div><span className="xs muted">Ciegas ×2</span><strong className="num">{view.blinds.minutes ? `cada ${view.blinds.minutes} min` : 'Nunca'}</strong></div>
          <div><span className="xs muted">Cartas al terminar</span><strong className="num">{view.showAllCards ? 'Todas a la vista' : 'Se muestran a pedido'}</strong></div>
          <div><span className="xs muted">Blackjack al subir ciegas</span><strong className="num">{view.bjInterlude ? 'Sí' : 'No'}</strong></div>
        </div>
        <p className="xs muted">Se puede cambiar al iniciar la partida.</p>
      </section>

      <section className="card" aria-labelledby="lobby-seats">
        <div className="row-between">
          <h2 id="lobby-seats">En la mesa <span className="muted num">· {view.seats.length}</span></h2>
          {canEdit && <Btn variant="ghost" onClick={onAddOpen}>+ Agregar</Btn>}
        </div>
        {view.seats.length === 0 && <p className="muted" style={{ padding: '12px 0' }}>Todavía no hay nadie sentado.</p>}
        {view.seats.map(s => (
          <div className="list-row" key={s.playerId}>
            <Avatar name={s.name} />
            <div className="grow">
              <strong>{s.isYou ? `${s.name} (vos)` : s.name}</strong>
              <div className="xs muted">
                <span className={`seat-dot${s.online ? (s.managed ? ' seat-dot-managed' : ' seat-dot-on') : ''}`} aria-hidden="true" />
                {s.online ? (s.managed ? 'Lo jugás vos' : 'Conectado') : 'No conectado'}
              </div>
            </div>
          </div>
        ))}
        <p className="xs muted" style={{ marginTop: 8 }}>Póker: al menos 2 conectados. Blackjack contra todos: alcanza con 1, el resto del grupo es la banca.</p>
      </section>

      <div className="lobby-actions">
        {view.myPlayerId && (seated
          ? <Btn variant="ghost" busy={busy} onClick={onLeave}>Levantarme</Btn>
          : <Btn variant="ghost" busy={busy} onClick={onJoin}>Sentarme</Btn>)}
        <Btn disabled={!canStart || (!seated && !canEdit)} onClick={onStart}>
          Iniciar partida ({present.length} {present.length === 1 ? 'jugador' : 'jugadores'})
        </Btn>
      </div>
      {!canStart && <p className="muted small center">Conectate para iniciar. Los demás miembros pueden sumarse después.</p>}
    </div>
  );
}

type StartConfig = {
  game: 'holdem' | 'blackjack' | 'roulette' | 'slots'; buyIn?: number; turnSeconds: number; smallBlind?: number; bigBlind?: number; blindMinutes?: number;
  showAllCards?: boolean; bjMinBet?: number; bjMaxBet?: number; rouMinBet?: number; rouMaxBet?: number; rouBetSeconds?: number; bjInterlude?: boolean;
  slotMinBet?: number; slotMaxBet?: number;
};

function StartModal({ view, isAdmin, open, onClose, onStart, busy }: {
  view: ApiTableView; isAdmin: boolean; open: boolean; onClose: () => void; busy: boolean;
  onStart: (cfg: StartConfig) => void;
}) {
  const [error, setError] = useState('');
  const [buyIn, setBuyIn] = useState(String(view.buyIn));
  const [sb, setSb] = useState(String(view.smallBlind));
  const [bb, setBb] = useState(String(view.bigBlind));
  const [turn, setTurn] = useState(String(view.turnSeconds));
  const [blindMin, setBlindMin] = useState(String(view.blinds.minutes));
  const [showAll, setShowAll] = useState(view.showAllCards);
  const [game, setGame] = useState<'holdem' | 'blackjack' | 'roulette' | 'slots'>('holdem');
  const [slotMin, setSlotMin] = useState(String(view.slotMinBet));
  const [slotMax, setSlotMax] = useState(String(view.slotMaxBet));
  const [rouMin, setRouMin] = useState(String(view.rouMinBet));
  const [rouMax, setRouMax] = useState(String(view.rouMaxBet));
  const [rouSecs, setRouSecs] = useState(String(view.rouBetSeconds));
  const [bjMin, setBjMin] = useState(String(view.bjMinBet));
  const [bjMax, setBjMax] = useState(String(view.bjMaxBet));
  const [interlude, setInterlude] = useState(view.bjInterlude);
  const submit = () => {
    if (game === 'slots') {
      const min = parseAmount(slotMin);
      const max = isAdmin ? parseAmount(slotMax) : view.slotMaxBet;
      if (min === null || max === null || !Number.isInteger(min) || !Number.isInteger(max) || min <= 0 || max <= 0) return setError('Ingresá montos enteros mayores a 0.');
      if (max < min) return setError('La apuesta máxima no puede ser menor que la mínima.');
      setError('');
      return onStart({ game, slotMinBet: min, ...(isAdmin ? { slotMaxBet: max } : {}), turnSeconds: view.turnSeconds });
    }
    if (game === 'roulette') {
      const min = parseAmount(rouMin);
      const max = isAdmin ? parseAmount(rouMax) : view.rouMaxBet;
      const secs = parseAmount(rouSecs);
      if (min === null || max === null || !Number.isInteger(min) || !Number.isInteger(max) || min <= 0 || max <= 0) return setError('Ingresá montos enteros mayores a 0.');
      if (max < min) return setError('La apuesta máxima no puede ser menor que la ficha mínima.');
      if (secs === null || !Number.isInteger(secs) || secs < 10 || secs > 300) return setError('El tiempo para apostar es de 10 a 300 segundos.');
      setError('');
      // La apuesta máxima la fija solo un administrador: los demás no la mandan.
      return onStart({ game, rouMinBet: min, ...(isAdmin ? { rouMaxBet: max } : {}), rouBetSeconds: secs, turnSeconds: view.turnSeconds });
    }
    if (game === 'blackjack') {
      const min = parseAmount(bjMin);
      const max = parseAmount(bjMax);
      if (min === null || max === null || !Number.isInteger(min) || !Number.isInteger(max) || min <= 0 || max <= 0) return setError('Ingresá montos enteros mayores a 0.');
      if (max < min) return setError('La apuesta máxima no puede ser menor que la mínima.');
      const seconds = parseAmount(turn);
      if (seconds === null || !Number.isInteger(seconds) || (seconds !== 0 && (seconds < 10 || seconds > 300))) {
        return setError('El tiempo por turno es 0 (sin límite) o entre 10 y 300 segundos.');
      }
      setError('');
      return onStart({ game, bjMinBet: min, bjMaxBet: max, turnSeconds: seconds });
    }
    const cfg = { buyIn: parseAmount(buyIn), smallBlind: parseAmount(sb), bigBlind: parseAmount(bb) };
    if ([cfg.buyIn, cfg.smallBlind, cfg.bigBlind].some(n => n === null || n <= 0 || !Number.isInteger(n))) {
      return setError('Ingresá montos enteros mayores a 0.');
    }
    const turnSeconds = parseAmount(turn);
    if (turnSeconds === null || !Number.isInteger(turnSeconds) || (turnSeconds !== 0 && (turnSeconds < 10 || turnSeconds > 300))) {
      return setError('El tiempo por turno es 0 (sin límite) o entre 10 y 300 segundos.');
    }
    const blindMinutes = parseAmount(blindMin);
    if (blindMinutes === null || !Number.isInteger(blindMinutes) || (blindMinutes !== 0 && (blindMinutes < 5 || blindMinutes > 120))) {
      return setError('Las ciegas se duplican cada 0 (nunca) o entre 5 y 120 minutos.');
    }
    if (view.seats.filter(s => s.online).length < 2) return setError('Para jugar al póker hacen falta al menos 2 jugadores conectados.');
    setError('');
    onStart({ ...cfg, game, turnSeconds, blindMinutes, showAllCards: showAll, bjInterlude: interlude } as StartConfig);
  };
  return (
    <Modal open={open} onClose={onClose} title="Iniciar partida"
      description="Se crea una partida con los jugadores conectados. Cada ficha vale $1 y la entrada se registra como compra.">
      <div className="row-wrap" role="group" aria-label="Juego" style={{ marginBottom: 12 }}>
        <Btn variant={game === 'holdem' ? 'primary' : 'ghost'} aria-pressed={game === 'holdem'} onClick={() => setGame('holdem')} data-testid="game-holdem">Póker</Btn>
        <Btn variant={game === 'blackjack' ? 'primary' : 'ghost'} aria-pressed={game === 'blackjack'} onClick={() => setGame('blackjack')} data-testid="game-blackjack">Blackjack contra todos</Btn>
        <Btn variant={game === 'roulette' ? 'primary' : 'ghost'} aria-pressed={game === 'roulette'} onClick={() => setGame('roulette')} data-testid="game-roulette">Ruleta</Btn>
        <Btn variant={game === 'slots' ? 'primary' : 'ghost'} aria-pressed={game === 'slots'} onClick={() => setGame('slots')} data-testid="game-slots">Tragamonedas</Btn>
      </div>
      {game === 'holdem' && <TextField label="Entrada por jugador" value={buyIn} onChange={setBuyIn} decimal />}
      {game === 'slots' ? (
        <>
          <div className="row">
            <TextField label="Apuesta mínima por giro" value={slotMin} onChange={setSlotMin} decimal />
            {isAdmin
              ? <TextField label="Apuesta máxima por giro" value={slotMax} onChange={setSlotMax} decimal />
              : <p className="small" style={{ alignSelf: 'center' }} data-testid="slot-max-fixed">Máximo por giro: <strong className="num">{formatMoney(view.slotMaxBet)}</strong> (lo fija un administrador)</p>}
          </div>
          <p className="xs muted" style={{ marginTop: -6, marginBottom: 12 }}>
            Póker Joker: cada conectado gira cuando quiere. Las 5 cartas de la línea del medio forman una mano de póker, y el Joker reemplaza a cualquier carta.
            Lo que gana o pierde quien gira lo ponen o se lo llevan, en partes iguales, los demás del grupo (estén o no conectados). 3 fichas PC dan 5 giros gratis,
            y el pozo del grupo se lo lleva la escalera real sin Joker. No hay compra inicial: se juega con saldo que arranca en 0 y puede quedar en negativo.
          </p>
        </>
      ) : game === 'roulette' ? (
        <>
          <div className="row">
            <TextField label="Ficha mínima" value={rouMin} onChange={setRouMin} decimal />
            {isAdmin
              ? <TextField label="Apuesta máxima por ronda" value={rouMax} onChange={setRouMax} decimal />
              : <p className="small" style={{ alignSelf: 'center' }} data-testid="rou-max-fixed">Máximo por ronda: <strong className="num">{formatMoney(view.rouMaxBet)}</strong> (lo fija un administrador)</p>}
          </div>
          <TextField label="Segundos para apostar" value={rouSecs} onChange={setRouSecs} decimal />
          <p className="xs muted" style={{ marginTop: -6, marginBottom: 12 }}>
            Todos los conectados apuestan a la vez y gira una sola bola. Lo que gana o pierde cada apostador lo pagan o lo cobran, en partes iguales,
            los demás del grupo (estén o no conectados), sin contar a quien apostó. No hay compra inicial: se juega con saldo que arranca en 0 y puede quedar en negativo.
          </p>
        </>
      ) : game === 'blackjack' ? (
        <>
          <div className="row">
            <TextField label="Apuesta mínima" value={bjMin} onChange={setBjMin} decimal />
            <TextField label="Apuesta máxima" value={bjMax} onChange={setBjMax} decimal />
          </div>
          <p className="xs muted" style={{ marginTop: -6, marginBottom: 12 }}>
            Juega una mano cada conectado, por turnos, contra el croupier y contra la banca: todos los jugadores del grupo, estén o no conectados, ganan o
            pierden la apuesta por cabeza. No hay compra inicial: se juega con saldo que arranca en 0 y puede quedar en negativo.
          </p>
          <TextField label="Tiempo por turno (segundos, 0 = sin límite)" value={turn} onChange={setTurn} decimal />
        </>
      ) : (
        <>
          <div className="row">
            <TextField label="Ciega chica" value={sb} onChange={setSb} decimal />
            <TextField label="Ciega grande" value={bb} onChange={setBb} decimal />
          </div>
          <TextField label="Tiempo por turno (segundos, 0 = sin límite)" value={turn} onChange={setTurn} decimal />
          <TextField label="Duplicar las ciegas cada (minutos, 0 = nunca)" value={blindMin} onChange={setBlindMin} decimal />
          <p className="xs muted" style={{ marginTop: -6, marginBottom: 12 }}>
            Suben entre manos y se frenan cuando la ciega grande llega a la mitad de la entrada.
          </p>
          <label className="check-row">
            <span className="grow">
              <strong>Blackjack cada vez que suben las ciegas</strong>
              <span className="xs muted" style={{ display: 'block' }}>Todos juegan una mano de blackjack, con la ciega grande como apuesta.</span>
            </span>
            <input type="checkbox" role="switch" checked={interlude} onChange={e => setInterlude(e.target.checked)} data-testid="bj-interlude-switch" />
          </label>
          <label className="check-row">
            <span className="grow">
              <strong>Mostrar todas las cartas al terminar la mano</strong>
              <span className="xs muted" style={{ display: 'block' }}>También las de quienes se retiraron.</span>
            </span>
            <input type="checkbox" role="switch" checked={showAll} onChange={e => setShowAll(e.target.checked)} />
          </label>
        </>
      )}
      {error && <p className="notice notice-err" role="alert">{error}</p>}
      <div className="modal-actions">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn busy={busy} onClick={submit}>Iniciar partida</Btn>
      </div>
    </Modal>
  );
}

// ─── Partida en curso ────────────────────────────────────────────────────────
type Seat = ApiTableView['seats'][number];

function Playing({ view, updatedAt, bar, fab, busy, sound, onJoin, onLeave, onLeaveGame, onDeal, onClose, onAction, onBjBet, onBjAct, onRouBets, onRouSpin, onRouSpinning, onSlotSpin, onSlotSpinning, onRebuy, onReveal }: {
  view: ApiTableView; updatedAt: number; bar: ReactNode; fab: ReactNode; busy: boolean; sound: boolean; onJoin: () => void; onLeave: () => void; onLeaveGame: () => void; onDeal: () => void;
  onClose: () => void; onAction: (a: ApiTableAction) => void; onBjBet: (amount: number) => void; onBjAct: (a: 'hit' | 'stand' | 'double') => void; onRouBets: (bets: ApiRouletteBet[]) => Promise<void>; onRouSpin: () => void; onRouSpinning: (spinning: boolean) => void; onSlotSpin: (bet: number) => Promise<void>; onSlotSpinning: (spinning: boolean) => void; onRebuy: (amount: number) => void;
  onReveal: (playerIds: string[], cards?: number[]) => void;
}) {
  const me = view.seats.find(s => s.isYou);
  // Con una mano de blackjack a la vista (juego de la mesa o interludio de las ciegas) no se muestra la de póker.
  const bj = view.blackjack;
  const bjHand = bj ? bjAsHand(view, bj) : null;
  const rou = view.roulette;
  const slots = view.slots;
  const hand = bj || rou || slots ? null : view.hand;
  // La ruleta está en juego mientras haya apuestas hechas en la ronda abierta.
  const rouLive = !!rou && rou.status === 'betting' && rou.totals.some(t => t.total > 0);
  const live = (!!hand && hand.street !== 'done') || (!!bj && bj.phase !== 'done') || rouLive;
  // Sin fichas se puede recomprar entre manos, si ya te retiraste de la que está en juego o mientras seguís pendiente de pagar.
  const myPlayer = hand?.players.find(p => p.playerId === me?.playerId);
  const canRebuy = view.game === 'holdem' && !!me && me.stack === 0 && (!live || !myPlayer || myPlayer.folded || myPlayer.pending);
  // Vos y los jugadores sin usuario que manejás, en el orden de la mesa.
  const mine = (hand?.players ?? [])
    .map(p => view.seats.find(s => s.playerId === p.playerId))
    .filter((s): s is Seat => !!s && (s.isYou || s.managed));
  // Reparte (y cierra) quien inició la partida o un administrador; el resto ve a quién esperan.
  const canDeal = !live && view.canHost;
  const waitingDeal = !live && !view.canHost && !!view.host && <p className="muted small center" data-testid="waiting-deal">Esperando que {view.host} reparta la próxima mano.</p>;
  const waitingSeats = view.seats.filter(s => !hand?.players.some(p => p.playerId === s.playerId));
  // Sumarse, cerrar y salir: debajo de la mesa; en el tragamonedas, al costado (así entra todo sin scroll).
  const extra = (
    <div className="stack table-extra">
      {!hand && !bj && !rou && !slots && canDeal && <Btn block busy={busy} onClick={onDeal}>Repartir</Btn>}
      {!hand && !bj && !rou && !slots && waitingDeal}
      {!me && view.myPlayerId && <Btn variant="ghost" block busy={busy} onClick={onJoin}>{view.game !== 'holdem' ? 'Sumarme a la mesa' : `Sumarme a la mesa por ${formatMoney(view.buyIn)}`}</Btn>}
      {me?.status === 'out' && <Btn variant="ghost" block busy={busy} onClick={onJoin}>Volver a sentarme</Btn>}
      {view.canHost && !live && <Btn variant="danger" block busy={busy} onClick={onClose}>Cerrar partida</Btn>}
      {me?.status === 'sitting' && <Btn variant="ghost" block busy={busy} onClick={onLeaveGame}>Salir de la partida</Btn>}
    </div>
  );

  return (
    <>
      {rou && (
        <div className="table-stage">
          {bar}
          <RouletteStage view={view} r={rou} fab={fab} timer={<TurnTimer view={view} updatedAt={updatedAt} />} onBets={onRouBets} onSpin={onRouSpin} onSpinning={onRouSpinning} />
        </div>
      )}
      {slots && (
        <div className="table-stage">
          {bar}
          <SlotsStage view={view} s={slots} fab={fab} extra={extra} sound={sound} onSpin={onSlotSpin} onSpinning={onSlotSpinning} />
        </div>
      )}
      {bj && (
        <div className="table-stage">
          {bar}
          <BjFelt view={view} bj={bj} hand={bjHand as Hand} fab={fab} />
          <BjDock view={view} bj={bj} busy={busy} sound={sound} canDeal={canDeal} waiting={waitingDeal} onBet={onBjBet} onAct={onBjAct} onDeal={onDeal} />
        </div>
      )}
      {hand && (
        <div className="table-stage">
          {bar}
          <Felt view={view} hand={hand} updatedAt={updatedAt} fab={fab} />
          {/* Tus cartas van en tu asiento; acá solo lo que hay que decidir, siempre en el mismo lugar. */}
          <section className="hand-dock" aria-label="Tus acciones">
            <HandResult view={view} hand={hand} where="dock" />
            {live && hand.legal && <Controls view={view} hand={hand} updatedAt={updatedAt} busy={busy} sound={sound} onAction={onAction} />}
            {hand.street === 'done' && <ShowCards hand={hand} players={mine} busy={busy} onReveal={onReveal} />}
            {canDeal && <Btn block busy={busy} onClick={onDeal}>Repartir próxima mano</Btn>}
            {hand.street === 'done' && waitingDeal}
            {canRebuy && me && <NoChips view={view} sitting={me.status === 'sitting'} pending={!!myPlayer?.pending && !myPlayer.folded} busy={busy} onLeave={onLeave} onRebuy={onRebuy} />}
          </section>
        </div>
      )}

      {!bj && !rou && !slots && waitingSeats.length > 0 && (
        <p className="muted small center" style={{ margin: '12px 0' }}>
          Esperan la próxima mano: {waitingSeats.map(s => `${s.isYou ? 'vos' : s.name} (${formatMoney(s.stack)}${s.status === 'out' ? ', afuera' : ''})`).join(', ')}
        </p>
      )}

      {!slots && extra}
    </>
  );
}

/** Sin saldo: levantarse o recomprar hasta la mitad de lo que tiene quien más fichas tiene. */
function NoChips({ view, sitting, pending, busy, onLeave, onRebuy }: {
  view: ApiTableView; sitting: boolean; pending: boolean; busy: boolean; onLeave: () => void; onRebuy: (amount: number) => void;
}) {
  const { notify } = useFeedback();
  const max = view.maxRebuy;
  const [text, setText] = useState<string | null>(null);
  const value = text ?? String(Math.min(view.buyIn, max));
  const submit = () => {
    const amount = parseAmount(value);
    if (amount === null || !Number.isInteger(amount) || amount < 1) return notify('Ingresá un monto entero mayor a 0.');
    if (amount > max) return notify(`Podés recomprar hasta ${formatMoney(max)}.`);
    onRebuy(amount);
    setText(null);
  };
  return (
    <section className="dock-box" aria-labelledby="no-chips" data-testid="no-chips">
      <h2 id="no-chips" className="dock-title">Sin saldo</h2>
      {pending && (
        <p className="xs" data-testid="pending-note" style={{ marginBottom: 4 }}>
          Te repartieron cartas, pero no las ves hasta que recompres. Si no recomprás en tu turno, te retirás de la mano.
        </p>
      )}
      {max >= 1 ? (
        <>
          <p className="xs muted" style={{ marginBottom: 4 }}>Hasta {formatMoney(max)} (la mitad del que más tiene).</p>
          <TextField label="Fichas a recomprar" value={value} onChange={setText} decimal />
          <div className="controls-row">
            <Btn variant="ghost" onClick={() => setText(String(max))}>Máximo</Btn>
            <Btn busy={busy} onClick={submit}>Recomprar</Btn>
          </div>
        </>
      ) : <p className="xs muted">No hay fichas para recomprar.</p>}
      {sitting && !pending && <Btn variant="ghost" busy={busy} onClick={onLeave}>Levantarme</Btn>}
    </section>
  );
}

/**
 * Al terminar la mano, hasta que se reparta la próxima: un solo panel para decidir qué mostrar,
 * tuyas y de los jugadores que manejás. "No" lo oculta hasta la próxima mano (las cartas siguen ocultas para los demás).
 * Una sola carta solo si todos los demás se retiraron.
 * Los jugadores que manejás van juntos en una fila (con "Elegir" para decidir uno por uno): así el panel
 * mide lo mismo con 2 que con 8 y "Repartir próxima mano" queda a la vista.
 */
function ShowCards({ hand, players, busy, onReveal }: {
  hand: Hand; players: Seat[]; busy: boolean; onReveal: (playerIds: string[], cards?: number[]) => void;
}) {
  const [mucked, setMucked] = useState<Record<string, number>>({});
  const [picking, setPicking] = useState(0);
  const rows = players.flatMap(s => {
    const p = hand.players.find(x => x.playerId === s.playerId);
    if (!p || p.hole.length < 2 || p.hole.includes('??') || p.shown.length >= 2 || mucked[s.playerId] === hand.handNo) return [];
    // Quedó solo porque los demás se retiraron: no hay showdown y decide qué enseñar.
    const alone = hand.showdown.length === 0 && !p.folded && hand.players.filter(x => !x.folded).length === 1;
    return [{ s, p, alone }];
  });
  if (rows.length === 0) return null;
  const muck = (ids: string[]) => setMucked(m => ({ ...m, ...Object.fromEntries(ids.map(id => [id, hand.handNo])) }));
  // Vos y quien quedó solo (puede mostrar una carta) van siempre en su propia fila.
  const group = rows.filter(r => !r.s.isYou && !r.alone);
  const grouped = group.length >= 2 && picking !== hand.handNo;
  const single = grouped ? rows.filter(r => !group.includes(r)) : rows;
  const ids = group.map(r => r.s.playerId);
  return (
    <div className="dock-box show-cards" data-testid="show-cards">
      <h3 className="dock-title">¿Mostrar cartas?</h3>
      {single.map(({ s, p, alone }) => (
        <div className="show-row" key={s.playerId}>
          <span className="grow ellipsis">
            <strong>{s.isYou ? 'Vos' : s.name}</strong>
            {!s.isYou && <span className="xs muted"> · lo jugás vos</span>}
          </span>
          <div className="show-actions">
            <Btn variant="ghost" busy={busy} aria-label={s.isYou ? 'Mostrar mis cartas' : `Mostrar cartas de ${s.name}`}
              onClick={() => onReveal([s.playerId])}>Mostrar</Btn>
            {alone && p.hole.map((c, i) => !p.shown.includes(i) && (
              <Btn key={i} variant="ghost" busy={busy} aria-label={`Mostrar una carta: ${cardText(c)}`} onClick={() => onReveal([s.playerId], [i])}>
                {cardText(c)}
              </Btn>
            ))}
            <Btn variant="ghost" busy={busy} aria-label={s.isYou ? 'No mostrar mis cartas' : `No mostrar las cartas de ${s.name}`}
              onClick={() => muck([s.playerId])}>No</Btn>
          </div>
        </div>
      ))}
      {grouped && (
        <div className="show-row" data-testid="show-group">
          <span className="grow ellipsis">
            <strong>{listNames(group.map(r => r.s.name))}</strong>
            <span className="xs muted"> · los jugás vos</span>
          </span>
          <div className="show-actions">
            <Btn variant="ghost" busy={busy} aria-label="Mostrar las cartas de los jugadores que manejás" onClick={() => onReveal(ids)}>Mostrar</Btn>
            <Btn variant="ghost" busy={busy} aria-label="No mostrar las cartas de los jugadores que manejás" onClick={() => muck(ids)}>No</Btn>
            <Btn variant="ghost" aria-label="Elegir uno por uno" onClick={() => setPicking(hand.handNo)}>Elegir</Btn>
          </div>
        </div>
      )}
    </div>
  );
}

/** "Ana", "Ana y Beto", "Ana, Beto y Caro", "Ana, Beto y 3 más". */
function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(', ')} y ${names.length - 2} más`;
}

/**
 * Resultado de la mano en el centro del paño, en el lugar del pozo y sin tapar las cartas. Queda hasta
 * que se reparte la próxima mano; si se oculta, vuelve el pozo.
 */
function HandResult({ view, hand, fallback = null, where = 'felt' }: {
  view: ApiTableView; hand: Hand; fallback?: ReactNode; where?: 'felt' | 'dock';
}) {
  const [hidden, setHidden] = useState(0);
  if (hand.street !== 'done' || hand.payouts.length === 0 || hidden === hand.handNo) return fallback;
  const alone = hand.showdown.length === 0;
  return (
    // Se dibuja en el paño y en la zona de la mano; el CSS muestra uno solo (en horizontal, el de la zona de la mano).
    <div className={`hand-result hand-result-${where}`} role="status" aria-live="polite" data-testid="hand-result">
      <button type="button" className="hand-result-close" aria-label="Ocultar resultado" onClick={() => setHidden(hand.handNo)}>×</button>
      {groupPayouts(hand.payouts).map(g => (
        <p key={g.ids.join()}>
          <strong>{winnersText(view, g.ids)} <span className="num">{formatMoney(g.amount)}</span>{g.ids.length > 1 && ' cada uno'}</strong>
          {g.reason && <span className="hand-result-reason">{g.reason}</span>}
        </p>
      ))}
      {alone && <span className="hand-result-reason">Los demás se retiraron.</span>}
    </div>
  );
}

/** Un pozo dividido: los que ganan lo mismo por la misma jugada van juntos, así el resultado no ocupa media mesa. */
function groupPayouts(payouts: Hand['payouts']) {
  const groups: { ids: string[]; amount: number; reason?: string }[] = [];
  for (const w of payouts) {
    const g = groups.find(x => x.amount === w.amount && x.reason === w.reason);
    if (g) g.ids.push(w.playerId);
    else groups.push({ ids: [w.playerId], amount: w.amount, reason: w.reason });
  }
  return groups;
}

/** "Nico ganó", "Ganaste", "Ana, Beto y vos ganan"… (vos siempre al final). */
function winnersText(view: ApiTableView, ids: string[]): string {
  const you = ids.includes(view.myPlayerId ?? '');
  const others = ids.filter(id => id !== view.myPlayerId).map(id => nameOf(view, id));
  if (ids.length === 1) return you ? 'Vos ganaste' : `${others[0]} ganó`;
  const names = you ? [...others, 'vos'] : others;
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]} ganan`;
}

function Felt({ view, hand, updatedAt, fab }: { view: ApiTableView; hand: Hand; updatedAt: number; fab: ReactNode }) {
  const players = hand.players;
  const myIdx = Math.max(0, players.findIndex(p => p.playerId === view.myPlayerId));
  // Al terminar con showdown se resaltan las cartas de la jugada ganadora.
  const win = winningCards(hand);
  const heroSeat = view.seats.find(s => s.playerId === players[myIdx]?.playerId);
  const hero = players[myIdx];
  const heroCards = !!heroSeat && (heroSeat.isYou || heroSeat.managed) && !!hero && hero.hole.some(c => c !== '??');
  return (
    <div className="felt-wrap">
      <BlindsChip view={view} updatedAt={updatedAt} />
      {fab}
      <div className={`felt${heroCards ? ' felt-hero' : ''}`} data-testid="felt">
        <div className="felt-center">
          <HandResult view={view} hand={hand} fallback={<div className="pot num" data-testid="pot">Pozo {formatMoney(hand.pot)}</div>} />
          {/* En línea (compu y celular horizontal) separados 3 | 1 | 1; en un paño angosto, flop arriba y turn + river abajo. El pozo va arriba. */}
          <div className="board" role="group" aria-label="Cartas comunitarias">
            <div className="board-row">
              {[0, 1, 2].map(i => hand.board[i] ? <PokerCard key={i} card={hand.board[i]} mark={i >= hand.board.length - hand.runout ? 'dim' : markOf(win, hand.board[i])} /> : <EmptyCard key={i} />)}
            </div>
            <div className="board-row board-late">
              {[3, 4].map(i => hand.board[i] ? <PokerCard key={i} card={hand.board[i]} mark={i >= hand.board.length - hand.runout ? 'dim' : markOf(win, hand.board[i])} /> : <EmptyCard key={i} />)}
            </div>
          </div>
        </div>
        {/* El lugar de las cartas frente a cada uno: tapadas si sigue en la mano, solo el contorno si se retiró. */}
        {players.map((p, i) => {
          const offset = (i - myIdx + players.length) % players.length;
          // Las que se ven (las mostradas y las de los jugadores que manejás) ya van sobre el asiento: ahí no hay lugar aparte.
          const seat = view.seats.find(s => s.playerId === p.playerId);
          const mine = !!seat && (seat.isYou || seat.managed);
          const visible = p.hole.some((c, k) => c !== '??' && (mine || p.shown.includes(k)));
          if (offset === 0 || visible || (!p.folded && p.hole.length === 0)) return null;
          const spot = seatPosition(offset, players.length);
          const at = (v: string) => `${50 + (parseFloat(v) - 50) * 0.64}%`;
          return (
            <div key={`slot-${p.playerId}`} className={`seat-slot${p.folded ? ' seat-slot-empty' : ''}`} style={{ left: at(spot.left), top: at(spot.top) }} aria-hidden="true">
              <span /><span />
            </div>
          );
        })}
        {players.map((p, i) => (
          <PlayerSeat key={p.playerId} view={view} hand={hand} playerId={p.playerId}
            offset={(i - myIdx + players.length) % players.length} total={players.length} />
        ))}
      </div>
    </div>
  );
}

/** "8:31" a partir de milisegundos. */
const clock = (ms: number) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * Ciegas de la mano y cuándo suben. Se calcula contra la hora del servidor, no la del dispositivo.
 * Con "nunca" (0 minutos) muestra solo las ciegas.
 */
function BlindsChip({ view, updatedAt }: { view: ApiTableView; updatedAt: number }) {
  const b = view.blinds;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!b.nextAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [b.nextAt]);
  let note: string | null = null;
  if (b.minutes > 0) {
    if (view.bigBlind !== b.big) note = `Próxima mano: ${formatMoney(b.small)}/${formatMoney(b.big)}`;
    else if (b.nextAt) {
      // En el nivel más alto, el próximo cambio vuelve a las ciegas más bajas (la chica y la grande suben y bajan juntas).
      const next = b.atCap ? [b.small / 2 ** b.level, b.big / 2 ** b.level] : [b.small * 2, b.big * 2];
      const left = Date.parse(b.nextAt) - (now + (Date.parse(view.serverTime) - updatedAt));
      const verb = b.atCap ? 'Vuelven' : 'Suben';
      note = left > 0 ? `${verb} a ${formatMoney(next[0])}/${formatMoney(next[1])} en ${clock(left)}` : `${verb} en la próxima mano`;
    } else if (b.atCap) note = 'Ciegas al máximo';
  }
  return (
    <div className="blinds-chip" data-testid="blinds">
      <strong className="num">Ciegas {formatMoney(view.smallBlind)}/{formatMoney(view.bigBlind)}</strong>
      {note && <span className="blinds-note" data-testid="blinds-note">{note}</span>}
    </div>
  );
}

/** Segundos que quedan del turno. Se calcula contra la hora del servidor, no la del reloj del dispositivo. */
function useSecondsLeft(view: ApiTableView, updatedAt: number): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!view.turnDeadline) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [view.turnDeadline]);
  if (!view.turnDeadline) return null;
  const skew = Date.parse(view.serverTime) - updatedAt;
  return Math.max(0, Math.ceil((Date.parse(view.turnDeadline) - (now + skew)) / 1000));
}

/** Cuenta regresiva del turno. */
function TurnTimer({ view, updatedAt }: { view: ApiTableView; updatedAt: number }) {
  const left = useSecondsLeft(view, updatedAt);
  if (left === null) return null;
  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  return (
    <span role="timer" className={`turn-timer ${left <= 10 ? 'strong' : ''}`} data-testid="turn-timer">
      {' '}· <Emoji>⏱</Emoji> {left > 0 ? clock : 'Tiempo agotado…'}
    </span>
  );
}

function nameOf(view: ApiTableView, id: string) {
  const s = view.seats.find(x => x.playerId === id);
  return s?.isYou ? 'Vos' : s?.name ?? 'Alguien';
}

/** "Nico igualó $40", "Vos subiste a $100"… */
function describeLast(view: ApiTableView, la: NonNullable<Hand['lastAction']>): string {
  const you = la.playerId === view.myPlayerId;
  const who = nameOf(view, la.playerId);
  const money = la.amount !== undefined ? formatMoney(la.amount) : '';
  const verbs: Record<typeof la.type, [string, string]> = {
    fold: ['te retiraste', 'se retiró'],
    check: ['pasaste', 'pasó'],
    call: [`igualaste ${money}`, `igualó ${money}`],
    raise: [`subiste a ${money}`, `subió a ${money}`],
    allin: [`fuiste all-in por ${money}`, `fue all-in por ${money}`],
  };
  return `${you ? 'Vos' : who} ${verbs[la.type][you ? 0 : 1]}${la.auto ? ' (tiempo agotado)' : ''}`;
}

function Status({ view, hand, updatedAt }: { view: ApiTableView; hand: Hand; updatedAt: number }) {
  let text: string;
  if (hand.street === 'done') {
    // Quién ganó y por qué va en el centro del paño (HandResult).
    text = 'Terminada.';
  } else if (hand.legal) {
    text = hand.actingPlayerId === view.myPlayerId ? 'Es tu turno.' : `Te toca jugar por ${nameOf(view, hand.actingPlayerId as string)}.`;
  } else if (hand.toActPlayerId) {
    text = `Turno de ${nameOf(view, hand.toActPlayerId)}.`;
  } else {
    text = 'Repartiendo…';
  }
  return (
    <p className={`table-status ${hand.street === 'done' ? 'notice notice-ok' : 'notice notice-info'}`} role="status" aria-live="polite">
      <span className="xs muted">Mano {hand.handNo} · </span>{text}
      {hand.street !== 'done' && <TurnTimer view={view} updatedAt={updatedAt} />}
      {hand.lastAction && <span className="last-action" data-testid="last-action"> · {describeLast(view, hand.lastAction)}.</span>}
    </p>
  );
}


/** Estado de la barra de la mesa durante el tragamonedas. */
function SlotsStatus({ s }: { s: NonNullable<ApiTableView['slots']> }) {
  return (
    <p className="table-status notice notice-info" role="status" aria-live="polite">
      <span className="xs muted">Tragamonedas · </span>
      {s.freeLeft > 0 ? `Te quedan ${s.freeLeft} giros gratis.` : s.spins > 0 ? `${s.spins} giros en la partida.` : 'Girá para empezar.'}
    </p>
  );
}

/** Estado de la barra de la mesa durante la ruleta. */
function RouletteStatus({ view, r, updatedAt }: { view: ApiTableView; r: NonNullable<ApiTableView['roulette']>; updatedAt: number }) {
  const betting = r.status === 'betting';
  return (
    <p className={`table-status ${betting ? 'notice notice-info' : 'notice notice-ok'}`} role="status" aria-live="polite">
      <span className="xs muted">Ruleta · </span>
      {betting ? 'Se está apostando.' : r.roundNo > 0 ? `Terminó la ronda ${r.roundNo}.` : 'Apostá para empezar.'}
      {betting && <TurnTimer view={view} updatedAt={updatedAt} />}
    </p>
  );
}

/** Estado de la barra de la mesa durante una mano de blackjack. */
function BjStatus({ view, bj, updatedAt }: { view: ApiTableView; bj: NonNullable<ApiTableView['blackjack']>; updatedAt: number }) {
  const done = bj.phase === 'done';
  const text = done ? 'Terminada.'
    : bj.actingPlayerId ? (bj.actingPlayerId === view.myPlayerId ? 'Es tu turno.' : `Te toca jugar por ${nameOf(view, bj.actingPlayerId)}.`)
      : `Turno de ${nameOf(view, bj.playerId)}.`;
  return (
    <p className={`table-status ${done ? 'notice notice-ok' : 'notice notice-info'}`} role="status" aria-live="polite">
      <span className="xs muted">Blackjack · </span>{text}
      {!done && <TurnTimer view={view} updatedAt={updatedAt} />}
    </p>
  );
}

/** Tecla de atajo, solo visible con mouse. No forma parte del nombre del botón. */
function Kbd({ children }: { children: string }) {
  return <kbd className="kbd" aria-hidden="true">{children}</kbd>;
}

function Controls({ view, hand, updatedAt, busy, sound, onAction }: {
  view: ApiTableView; hand: Hand; updatedAt: number; busy: boolean; sound: boolean; onAction: (a: ApiTableAction) => void;
}) {
  const legal = hand.legal;
  const [raising, setRaising] = useState(false);
  const left = useSecondsLeft(view, updatedAt);
  // Tic-tac en los últimos segundos: solo lo oye quien tiene que decidir (estos controles son solo de quien juega).
  useTickTock(left ?? 0, !!view.turnDeadline, sound);
  // Atajos en la compu: F retirarse, C pasar o igualar, R subir. Se ignoran mientras se escribe o hay un diálogo abierto.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = e => {
    if (!legal || busy || raising || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement).closest?.('input, textarea, select, [role="dialog"]')) return;
    const k = e.key.toLowerCase();
    if (k === 'f') onAction({ type: 'fold' });
    else if (legal.mustBuy) return;
    else if (k === 'c') onAction({ type: legal.canCheck ? 'check' : 'call' });
    else if (k === 'r' && legal.canRaise) setRaising(true);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  if (!legal) return null;

  const actorId = hand.actingPlayerId as string;
  const actor = hand.players.find(p => p.playerId === actorId);
  const allInCall = !!actor && legal.canCall && legal.callAmount >= actor.stack;
  const forOther = actorId !== view.myPlayerId;
  const fraction = left !== null && view.turnSeconds > 0 ? Math.min(1, left / view.turnSeconds) : null;

  return (
    <div className="controls" role="group" aria-label={forOther ? `Acciones de ${nameOf(view, actorId)}` : 'Tus acciones'}>
      {forOther && <p className="acting-for">Jugás por <strong>{nameOf(view, actorId)}</strong></p>}
      {fraction !== null && (
        <div className={`turn-bar${left !== null && left <= 10 ? ' turn-bar-low' : ''}`} aria-hidden="true">
          <span style={{ width: `${fraction * 100}%` }} />
        </div>
      )}
      <div className="controls-row">
        <Btn variant="danger" busy={busy} aria-keyshortcuts="F" onClick={() => onAction({ type: 'fold' })}>Retirarme<Kbd>F</Kbd></Btn>
        {legal.mustBuy ? null : legal.canCheck
          ? <Btn busy={busy} aria-keyshortcuts="C" onClick={() => onAction({ type: 'check' })}>Pasar<Kbd>C</Kbd></Btn>
          : (
            <Btn busy={busy} aria-keyshortcuts="C" onClick={() => onAction({ type: 'call' })}>
              {allInCall ? 'All-in' : 'Igualar'} {formatMoney(legal.callAmount)}<Kbd>C</Kbd>
            </Btn>
          )}
        {legal.canRaise && (
          <Btn variant="ghost" busy={busy} aria-keyshortcuts="R" aria-haspopup="dialog" onClick={() => setRaising(true)}>Subir<Kbd>R</Kbd></Btn>
        )}
      </div>
      {legal.mustBuy && <p className="xs muted" style={{ marginTop: 6 }}>Recomprá para jugar esta mano, o retirate.</p>}
      {legal.canRaise && (
        <RaiseSheet view={view} hand={hand} open={raising} onClose={() => setRaising(false)} busy={busy} onAction={onAction} />
      )}
    </div>
  );
}

/** Hoja para subir: monto grande con − / + de a una ciega grande, deslizador y atajos con el monto ya calculado. */
function RaiseSheet({ view, hand, open, onClose, busy, onAction }: {
  view: ApiTableView; hand: Hand; open: boolean; onClose: () => void; busy: boolean; onAction: (a: ApiTableAction) => void;
}) {
  const legal = hand.legal as NonNullable<Hand['legal']>;
  const { notify } = useFeedback();
  const [text, setText] = useState(String(legal.minRaiseTo));
  // Cada vez que se abre arranca en la subida mínima.
  useEffect(() => { if (open) setText(String(legal.minRaiseTo)); }, [open, legal.minRaiseTo]);

  const min = legal.minRaiseTo;
  const max = legal.maxRaiseTo;
  const clamp = (n: number) => Math.min(Math.max(Math.round(n), min), max);
  const parsed = parseAmount(text);
  const value = parsed ?? min;
  const set = (n: number) => setText(String(clamp(n)));
  const quick = [
    { label: 'Mínimo', to: min },
    { label: '½ pozo', to: hand.currentBet + Math.round(hand.pot / 2) },
    { label: 'Pozo', to: hand.currentBet + hand.pot },
    { label: 'All-in', to: max },
  ].map(q => ({ ...q, to: clamp(q.to) }));
  // Si dos atajos dan el mismo monto, se marca solo el primero.
  const pressed = quick.findIndex(q => q.to === value);

  const submit = () => {
    if (parsed === null || !Number.isInteger(parsed)) return notify('Ingresá un monto entero.');
    if (parsed < min && parsed !== max) return notify(`La subida mínima es a ${formatMoney(min)}.`);
    if (parsed > max) return notify(`No tenés fichas para tanto: máximo ${formatMoney(max)}.`);
    onClose();
    onAction(parsed === max ? { type: 'allin' } : { type: 'raise', to: parsed });
  };

  return (
    <Modal open={open} onClose={onClose} title="Subir" className="raise-modal"
      description={`Para igualar: ${formatMoney(legal.callAmount)} · Máximo: ${formatMoney(max)}`}>
      <div className="raise-amount">
        <button type="button" className="raise-step" aria-label={`Bajar ${formatMoney(view.bigBlind)}`}
          disabled={value <= min} onClick={() => set(value - view.bigBlind)}>−</button>
        <label className="raise-input">
          Subir a
          <input type="text" inputMode="numeric" autoComplete="off" className="num" value={text} onChange={e => setText(e.target.value)} />
        </label>
        <button type="button" className="raise-step" aria-label={`Subir ${formatMoney(view.bigBlind)}`}
          disabled={value >= max} onClick={() => set(value + view.bigBlind)}>+</button>
      </div>
      <input type="range" className="raise-range" aria-label="Monto de la subida" min={min} max={max} step={1}
        value={clamp(value)} onChange={e => setText(e.target.value)} />
      <div className="raise-limits xs muted num"><span>Mín {formatMoney(min)}</span><span>All-in {formatMoney(max)}</span></div>
      <div className="raise-quick">
        {quick.map((q, i) => (
          <button type="button" key={q.label} className="raise-chip" aria-pressed={i === pressed} onClick={() => set(q.to)}>
            <span>{q.label}</span>
            <span className="num">{formatMoney(q.to)}</span>
          </button>
        ))}
      </div>
      <div className="modal-actions">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn busy={busy} onClick={submit}>{value >= max ? `All-in ${formatMoney(max)}` : `Subir a ${formatMoney(value)}`}</Btn>
      </div>
    </Modal>
  );
}

/**
 * Historial de la mano en curso. La API solo manda la última acción, así que se arma con cada una que llega
 * (con el socket en vivo llegan todas; sin él puede faltar alguna).
 */
function useHandLog(view: ApiTableView | undefined) {
  const [log, setLog] = useState({ handNo: 0, lines: [] as string[], sig: '', board: 0 });
  const hand = view?.hand;
  const la = hand?.lastAction;
  const sig = hand && la ? [hand.handNo, la.playerId, la.type, la.amount ?? '', hand.board.length, hand.pot].join('|') : '';
  useEffect(() => {
    if (!view || !hand) return;
    setLog(prev => {
      const fresh = prev.handNo !== hand.handNo;
      const lines = fresh ? [] : [...prev.lines];
      if (la && sig !== prev.sig) lines.push(describeLast(view, la));
      const board = fresh ? 0 : prev.board;
      if (hand.board.length > board) {
        const street = hand.board.length === 3 ? 'Flop' : hand.board.length === 4 ? 'Turn' : 'River';
        lines.push(`${street}: ${hand.board.slice(board).map(cardText).join(' ')}`);
      }
      return { handNo: hand.handNo, lines, sig: sig || prev.sig, board: hand.board.length };
    });
    // sig y board resumen todo lo que cambia el historial.
  }, [hand?.handNo, sig, hand?.board.length]);
  return log;
}

function HandLog({ handNo, lines }: { handNo: number; lines: string[] }) {
  // Abierto en la compu, donde va en el panel lateral; plegado en el celular, debajo de todo.
  const [open] = useState(() => window.matchMedia('(min-width: 1200px)').matches);
  return (
    <details className="card hand-log" open={open}>
      <summary className="strong">Mano {handNo}</summary>
      <ol>{lines.map((line, i) => <li key={i}>{line}</li>)}</ol>
    </details>
  );
}

const FELT_LABEL: Record<FeltTheme, string> = { wood: 'Madera', night: 'Noche' };

const DECK_LABEL: Record<Deck, string> = { classic: 'Clásico', four: '4 colores', color: 'Color' };
const DECK_HINT: Record<Deck, string> = {
  classic: 'Picas y tréboles negros; corazones y diamantes rojos.',
  four: 'Diamantes azules y tréboles verdes, para no confundirlos con corazones y picas.',
  color: 'Cada carta con el fondo del color de su palo y el número grande: se distinguen de un vistazo.',
};

function PrefsModal({ open, onClose, prefs, onChange }: {
  open: boolean; onClose: () => void; prefs: TablePrefs; onChange: (patch: Partial<TablePrefs>) => void;
}) {
  const items: { key: 'sound' | 'vibrate' | 'animations' | 'keepAwake' | 'handSound' | 'emojiSound' | 'emojis'; label: string; hint: string }[] = [
    { key: 'sound', label: 'Sonidos', hint: 'Mezclar, repartir, mostrar, retirarse, el tic-tac de tu turno y un tono cuando te toca' },
    { key: 'vibrate', label: 'Vibrar en mi turno', hint: 'Solo en celulares que lo permiten' },
    { key: 'handSound', label: 'Sonido al empezar la mano', hint: 'Suena al repartir cada mano nueva' },
    { key: 'animations', label: 'Animaciones', hint: 'Reparto de cartas y fichas' },
    { key: 'keepAwake', label: 'Mantener la pantalla encendida', hint: 'Mientras haya una partida en juego' },
    { key: 'emojiSound', label: 'Sonido de los emojis', hint: 'Un efecto corto con cada emoji que llega' },
    { key: 'emojis', label: 'Emojis', hint: 'Ver los de los demás y poder mandar los tuyos' },
  ];
  return (
    <Modal open={open} onClose={onClose} title="Preferencias de la mesa" description="Se guardan en este dispositivo.">
      <fieldset className="pref-deck">
        <legend className="strong">Mazo</legend>
        <div className="segmented">
          {DECKS.map(d => (
            <button type="button" key={d} className="btn btn-ghost deck-option" aria-pressed={prefs.deck === d} onClick={() => onChange({ deck: d })}>
              {/* Muestra: trébol y pica, los que más se confunden. */}
              <span className={`deck-sample deck-${d}`} aria-hidden="true"><PokerCard card="Kc" size="sm" /><PokerCard card="As" size="sm" /></span>
              {DECK_LABEL[d]}
            </button>
          ))}
        </div>
        <p className="xs muted">{DECK_HINT[prefs.deck]}</p>
      </fieldset>
      <fieldset className="pref-deck">
        <legend className="strong">Mesa</legend>
        <div className="segmented">
          {FELTS.map(f => (
            <button type="button" key={f} className="btn btn-ghost deck-option" aria-pressed={prefs.felt === f} onClick={() => onChange({ felt: f })}>
              <span className={`felt-sample felt-sample-${f}`} aria-hidden="true" />
              {FELT_LABEL[f]}
            </button>
          ))}
        </div>
        <p className="xs muted">Para el póker y el blackjack. El mazo también se usa en los dos.</p>
      </fieldset>
      {items.map(it => (
        <label className="check-row pref-row" key={it.key}>
          <span className="grow">
            <strong>{it.label}</strong>
            <span className="xs muted" style={{ display: 'block' }}>{it.hint}</span>
          </span>
          <input type="checkbox" role="switch" checked={prefs[it.key]} onChange={e => onChange({ [it.key]: e.target.checked })} />
        </label>
      ))}
      <div className="modal-actions"><Btn onClick={onClose}>Listo</Btn></div>
    </Modal>
  );
}


// ─── Administración manual (master y admins) ─────────────────────────────────
function AdminSeats({ view, busy, onAddOpen, add, remove, rebuy }: {
  view: ApiTableView; busy: boolean; onAddOpen: () => void;
  add: (id: string) => unknown; remove: (id: string) => unknown; rebuy: (id: string) => unknown;
}) {
  const inHand = new Set(view.hand && view.hand.street !== 'done' ? view.hand.players.filter(p => !p.folded).map(p => p.playerId) : []);
  const playing = view.status === 'playing';
  return (
    <section className="card" aria-labelledby="admin-table" style={{ marginTop: 16 }}>
      <div className="row-between" style={{ marginBottom: 8 }}>
        <h2 id="admin-table">Administrar mesa</h2>
        <Btn variant="ghost" onClick={onAddOpen}>+ Agregar jugador</Btn>
      </div>
      <p className="muted small" style={{ marginBottom: 8 }}>
        Los jugadores sin usuario los jugás vos desde tu pantalla; los demás juegan desde la suya.
      </p>
      {view.seats.length === 0 && <p className="muted small">Todavía no hay nadie en la mesa.</p>}
      {view.seats.map(s => (
        <div className="list-row" key={s.playerId} data-testid={`admin-seat-${s.name}`}>
          <Avatar name={s.name} />
          <div className="grow">
            <strong className="ellipsis">{s.name}</strong>
            <div className="xs muted">
              {playing ? formatMoney(s.stack) : 'En la mesa'}{s.managed ? ' · lo jugás vos' : ''}{s.status === 'out' ? ' · afuera' : ''}
              {playing && <> · <SeatScore seat={s} /></>}
            </div>
          </div>
          <div className="row-wrap">
            {/* Solo el póker tiene compras: en el blackjack y la ruleta se juega con saldo, que puede quedar en negativo. */}
            {playing && view.game === 'holdem' && s.stack === 0 && !inHand.has(s.playerId) && (
              <Btn variant="ghost" busy={busy} onClick={() => rebuy(s.playerId)}>Recomprar {formatMoney(view.buyIn)}</Btn>
            )}
            {s.status === 'out' && <Btn variant="ghost" busy={busy} onClick={() => add(s.playerId)}>Volver a sentar</Btn>}
            {s.status !== 'out' && (
              <Btn variant="danger" busy={busy} disabled={inHand.has(s.playerId)} onClick={() => remove(s.playerId)} aria-label={`Quitar a ${s.name}`}>Quitar</Btn>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

function AddPlayerModal({ view, open, onClose, busy, onAdd }: {
  view: ApiTableView; open: boolean; onClose: () => void; busy: boolean; onAdd: (id: string) => unknown;
}) {
  const { path, key } = useGroup();
  const players = useQuery({
    queryKey: key('players'),
    queryFn: () => api<ApiPlayer[]>(path('/players')),
    enabled: open,
  });
  const seated = new Set(view.seats.map(s => s.playerId));
  const free = (players.data ?? []).filter(p => !p.archivedAt && !seated.has(p.id));
  return (
    <Modal open={open} onClose={onClose} title="Agregar jugador a la mesa"
      description={view.status === 'playing'
        ? `Entra con ${formatMoney(view.buyIn)} (se registra como compra) y juega desde la próxima mano.`
        : 'Queda sentado y cuenta como presente para iniciar la partida.'}>
      {players.isLoading && <Loading />}
      {players.error && <QueryError error={players.error} onRetry={() => { void players.refetch(); }} />}
      {players.data && free.length === 0 && <p className="muted">Todos los jugadores del grupo ya están en la mesa.</p>}
      {free.map(p => (
        <div className="list-row" key={p.id}>
          <Avatar name={p.name} />
          <span className="grow ellipsis">{p.name}{!p.linked && <span className="xs muted"> · sin usuario</span>}</span>
          <Btn variant="ghost" busy={busy} aria-label={`Agregar a ${p.name}`} onClick={() => onAdd(p.id)}>Agregar</Btn>
        </div>
      ))}
      <div className="modal-actions"><Btn variant="ghost" onClick={onClose}>Cerrar</Btn></div>
    </Modal>
  );
}
