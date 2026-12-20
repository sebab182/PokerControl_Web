import type { ApiBjView, ApiHandView, ApiTableView } from '@pokercontrol/contracts';
import { formatMoney, handValue, parseAmount } from '@pokercontrol/core';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { EmptyCard, PlayerSeat, PokerCard } from '../components/poker';
import { Btn, TextField } from '../components/ui';
import { playSfx } from '../sounds';

type BjAction = 'hit' | 'stand' | 'double';

/** Qué le pasó a quien jugó, en tercera persona o, si sos vos, en segunda. */
const RESULT_LABEL: Record<NonNullable<ApiBjView['result']>, { other: string; you: string }> = {
  blackjack: { other: 'hizo blackjack', you: 'hiciste blackjack' },
  win: { other: 'ganó la mano', you: 'ganaste la mano' },
  push: { other: 'empató con el croupier', you: 'empataste con el croupier' },
  lose: { other: 'perdió la mano', you: 'perdiste la mano' },
  bust: { other: 'se pasó de 21', you: 'te pasaste de 21' },
  skipped: { other: 'no pudo apostar', you: 'no pudiste apostar' },
};

const seatOf = (view: ApiTableView, id: string) => view.seats.find(s => s.playerId === id);
const nameOf = (view: ApiTableView, id: string) => { const s = seatOf(view, id); return s?.isYou ? 'Vos' : s?.name ?? 'Alguien'; };
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatMoney(Math.abs(n))}`;

/**
 * Lo que suman las cartas: un solo valor, o los dos cuando hay un as que cuenta como 11 o como 1 ("7 o 17").
 */
export function bjTotals(cards: string[]): string {
  const real = cards.filter(c => c !== '??');
  if (real.length === 0) return '';
  const { total, soft } = handValue(real);
  if (real.length === 2 && total === 21) return 'Blackjack · 21';
  if (total > 21) return `Se pasó · ${total}`;
  return soft ? `${total - 10} o ${total}` : String(total);
}

/** Fichas de cada uno en el paño: las de la mesa, o en el interludio las virtuales de su partida de blackjack aparte. */
function stackOf(bj: ApiBjView, seat: ApiTableView['seats'][number]): number {
  if (bj.kind !== 'interlude') return seat.stack;
  const delta = bj.phase === 'done' ? bj.deltas.find(d => d.playerId === seat.playerId)?.delta ?? 0 : 0;
  if (seat.playerId === bj.playerId) return bj.playerStack + delta;
  const rival = bj.rivals.find(r => r.playerId === seat.playerId);
  return rival ? rival.stack + delta : seat.stack;
}

/**
 * La mano de blackjack vista como una mano del paño de póker, para dibujarla con los mismos asientos (avatar, video,
 * emojis, posiciones): se sientan los conectados, las cartas del que juega van en su asiento y a la vista de todos.
 */
export function bjAsHand(view: ApiTableView, bj: ApiBjView): ApiHandView {
  const seated = view.seats.filter(s => s.status === 'sitting');
  const seats = seated.some(s => s.playerId === bj.playerId) ? seated : [...seated, ...view.seats.filter(s => s.playerId === bj.playerId)];
  const live = bj.phase !== 'done';
  return {
    handNo: bj.handId,
    gameHandNo: 0,
    street: live ? 'preflop' : 'done',
    board: [],
    pot: 0,
    currentBet: bj.bet,
    minRaise: bj.minBet,
    button: -1,
    toActPlayerId: live ? bj.playerId : null,
    players: seats.map(s => {
      const plays = s.playerId === bj.playerId;
      return {
        playerId: s.playerId, stack: stackOf(bj, s), bet: plays ? bj.bet : 0, totalBet: plays ? bj.bet : 0, folded: false, allIn: false, pending: false,
        hole: plays ? bj.player : [], shown: plays ? bj.player.map((_, i) => i) : [],
      };
    }),
    legal: null,
    actingPlayerId: bj.actingPlayerId,
    lastAction: null,
    payouts: bj.deltas.filter(d => d.delta > 0).map(d => ({ playerId: d.playerId, amount: d.delta })),
    showdown: [],
    runout: 0,
  };
}

/** Mezclar y repartir al empezar la mano, una carta cada vez que se pide y mostrar la carta tapada del croupier. */
function useBjSounds(bj: ApiBjView, enabled: boolean) {
  const seen = useRef<{ id: number; cards: number; revealed: boolean } | null>(null);
  useEffect(() => {
    const cards = bj.player.length + bj.dealer.length;
    const revealed = bj.phase === 'done' || !bj.dealer.includes('??');
    const before = seen.current;
    seen.current = { id: bj.handId, cards, revealed };
    if (!before || !enabled) return; // lo que ya estaba al abrir la página no suena
    if (bj.handId !== before.id) {
      playSfx('shuffle');
      for (let i = 0; i < cards; i++) playSfx('deal', { delayMs: 650 + i * 200, volume: 0.6 });
      return;
    }
    if (cards > before.cards) playSfx('deal', { volume: 0.7 });
    if (revealed && !before.revealed && bj.dealer.length >= 2) playSfx('show');
  }, [bj, enabled]);
}

/**
 * Lugar de cada jugador en la mesa de media luna: sobre el borde curvo, en el orden de la mesa, desde la derecha del
 * croupier (la primera base, a la izquierda de quien mira) hasta su izquierda. `r` es qué tan afuera: 1 es el borde.
 */
function bjSpot(i: number, n: number, r: number): CSSProperties {
  // De 25° a 155° (0° a la derecha, en sentido horario): la primera base a la derecha de la pantalla.
  const deg = n === 1 ? 90 : 25 + (130 * i) / (n - 1);
  const a = (deg * Math.PI) / 180;
  return { left: `${50 + 50 * r * Math.cos(a)}%`, top: `${100 * r * Math.sin(a)}%` };
}

const CHIP_COLORS = ['#2563EB', '#0EA5E9', '#DC2626', '#E11D48', '#111827', '#16A34A', '#84CC16', '#F59E0B'];

/**
 * La mesa del blackjack contra todos, de media luna: el croupier del lado recto (con la bandeja de fichas, el zapato y
 * los límites) y los jugadores por el borde curvo, cada uno con su casillero. Las cartas del que juega van en el suyo.
 * La banca son todos los jugadores del grupo, estén o no conectados.
 */
export function BjFelt({ view, bj, hand, fab }: { view: ApiTableView; bj: ApiBjView; hand: ApiHandView; fab: ReactNode }) {
  const players = hand.players;
  const n = players.length;
  // En los asientos no van las cartas ni la apuesta del que juega: están en su casillero.
  const seatHand: ApiHandView = { ...hand, players: players.map(p => ({ ...p, hole: [], shown: [], bet: 0 })) };
  const hidden = bj.dealer.includes('??');
  return (
    <div className="felt-wrap bj-wrap">
      {fab}
      <div className="bj-table" data-testid="felt">
        <div className="bj-rail" aria-hidden="true" />
        <div className="bj-cloth" aria-hidden="true">
          <svg className="bj-print" viewBox="0 0 200 120" preserveAspectRatio="xMidYMid meet">
            <defs>
              <path id="bj-arc-text" d="M 39 68 Q 100 112 161 68" />
            </defs>
            <text x="100" y="63" className="bj-print-title">BLACKJACK</text>
            <text x="100" y="70.5" className="bj-print-pays">PAGA 3 A 2</text>
            <path d="M 34 68 Q 100 118 166 68" className="bj-print-band" />
            <path d="M 44 68 Q 100 104 156 68" className="bj-print-band" />
            <text className="bj-print-rule"><textPath href="#bj-arc-text" startOffset="50%">EL CROUPIER PIDE HASTA 16 Y SE PLANTA CON 17</textPath></text>
          </svg>
        </div>

        {/* Lado del croupier: descarte y límites a la izquierda, la bandeja de fichas al medio y el zapato a la derecha. */}
        <div className="bj-discard" aria-hidden="true"><span className="pcard pcard-back pcard-sm" /></div>
        <div className="bj-limits num">Mín {formatMoney(bj.minBet)}<br />Máx {formatMoney(bj.maxBet)}</div>
        <div className="bj-tray" aria-hidden="true">
          {CHIP_COLORS.map(c => <span key={c} style={{ '--chip': c } as CSSProperties} />)}
        </div>
        <div className="bj-bank num" data-testid="bj-bank">Contra la banca<br />{bj.rivals.length} {bj.rivals.length === 1 ? 'jugador' : 'jugadores'} del grupo</div>
        <div className="bj-shoe" aria-hidden="true"><span className="pcard pcard-back pcard-sm" /></div>

        <div className="bj-house" data-testid="bj">
          <div className="bj-dealer" role="group" aria-label="Croupier" data-testid="bj-dealer">
            {bj.dealer.length > 0
              ? bj.dealer.map((c, i) => <PokerCard key={`${c}${i}`} card={c} />)
              : [0, 1].map(i => <EmptyCard key={i} />)}
          </div>
          {bj.dealerTotal !== null && bj.dealer.length > 0 && (
            <div className="pot bj-dealer-total num" data-testid="bj-dealer-total">Croupier {bj.dealerTotal}{hidden ? '+' : ''}</div>
          )}
        </div>

        {/* Un casillero por jugador; el del que juega tiene su apuesta, sus cartas y lo que suman. */}
        {players.map((p, i) => {
          const plays = p.playerId === bj.playerId;
          const seat = seatOf(view, p.playerId);
          const mine = !!seat && (seat.isYou || seat.managed);
          const cards = plays ? bj.player : [];
          return (
            <div key={p.playerId} className={`bj-box${plays ? ' bj-box-live' : ''}`} style={bjSpot(i, n, 0.86)} data-testid={`bj-box-${seat?.name ?? p.playerId}`}>
              {plays && bj.bet > 0 && <span className="bj-chip num">{formatMoney(bj.bet)}</span>}
              {cards.length > 0 && (
                <div className="bj-box-cards" {...(mine ? { 'data-testid': 'my-hand' } : {})}>
                  {cards.map((c, k) => <PokerCard key={`${c}${k}`} card={c} />)}
                  {/* Lo que suman, al costado de las cartas (crecen hacia la derecha con cada carta pedida). */}
                  <span className="bj-box-total num" data-testid="hand-total">{bjTotals(cards)}</span>
                </div>
              )}
            </div>
          );
        })}
        {players.map((p, i) => (
          <PlayerSeat key={p.playerId} view={view} hand={seatHand} playerId={p.playerId} offset={0} total={n}
            place={{ ...bjSpot(i, n, 1.1), '--in-x': '0', '--in-y': '-1' } as CSSProperties} />
        ))}
      </div>
    </div>
  );
}

/** Lo que hay que decidir en cada momento, debajo del paño: apostar, pedir / plantarse / doblar, el resultado y repartir la siguiente. */
const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '0%');

/** Análisis mínimo de la partida: cómo les fue a quienes jugaron su mano contra el croupier. */
function BjAnalysis({ stats }: { stats: ApiBjView['stats'] }) {
  if (stats.hands === 0) return null;
  const rows: [string, string][] = [
    ['Manos jugadas', String(stats.hands)],
    ['Ganadas por el jugador', `${stats.wins} (${pct(stats.wins, stats.hands)})`],
    ['Empatadas', `${stats.pushes} (${pct(stats.pushes, stats.hands)})`],
    ['Perdidas', `${stats.losses} (${pct(stats.losses, stats.hands)})`],
    ['Blackjacks', String(stats.blackjacks)],
    ['Pasadas de 21', String(stats.busts)],
  ];
  return (
    <details className="rou-stats" data-testid="bj-stats">
      <summary>Análisis de la partida</summary>
      <dl className="stats-list">
        {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>)}
        {stats.best && <div><dt>Mejor mano</dt><dd className="num pos">{stats.best.name} +{formatMoney(stats.best.delta)}</dd></div>}
        {stats.worst && <div><dt>Peor mano</dt><dd className="num neg">{stats.worst.name} −{formatMoney(-stats.worst.delta)}</dd></div>}
      </dl>
    </details>
  );
}

export function BjDock({ view, bj, busy, sound, canDeal, waiting, onBet, onAct, onDeal }: {
  view: ApiTableView; bj: ApiBjView; busy: boolean; sound: boolean; canDeal: boolean; waiting: ReactNode;
  onBet: (amount: number) => void; onAct: (action: BjAction) => void; onDeal: () => void;
}) {
  useBjSounds(bj, sound);
  const player = nameOf(view, bj.playerId);
  const you = player === 'Vos';
  const youPlay = bj.actingPlayerId !== null;
  const rivals = bj.rivals.length;
  const done = bj.phase === 'done';
  const interlude = bj.kind === 'interlude' && bj.position;
  const lastOfInterlude = !!bj.position && bj.position.index >= bj.position.total;
  const myDelta = bj.deltas.find(d => d.playerId === view.myPlayerId)?.delta;

  return (
    <section className="hand-dock bj-dock" aria-label="Tus acciones">
      <h2 className="bj-title">
        {interlude ? `Subieron las ciegas · blackjack ${bj.position?.index} de ${bj.position?.total}` : 'Blackjack contra todos'}
      </h2>

      {interlude && !bj.sessionClosed && (
        <p className="xs muted" data-testid="bj-aside">Esta vuelta se registra en una partida de blackjack aparte, con todo el grupo y sin compra inicial: no cambia tus fichas ni tus estadísticas del póker.</p>
      )}
      {bj.sessionClosed && (
        <p className="notice notice-ok" role="status" data-testid="bj-closed">
          Terminó la vuelta: la partida de blackjack se cerró. <Link to={`/sessions/${bj.sessionId}`}>Ver resultados y saldos</Link>
        </p>
      )}

      {bj.bet > 0 && (
        <p className="bj-bet" data-testid="bj-bet">
          {you ? 'Apostás' : `Apuesta ${player}:`} <strong className="num">{formatMoney(bj.bet)}</strong> por cabeza · en juego <strong className="num">{formatMoney(bj.bet * rivals)}</strong>
        </p>
      )}

      {bj.phase === 'betting' && (youPlay
        ? <BetControl key={bj.handId} bj={bj} rivals={rivals} busy={busy} onBet={onBet} />
        : <p className="muted center" role="status">{player} está eligiendo su apuesta…</p>)}

      {bj.phase === 'player' && (youPlay
        ? (
          <div className="bj-actions" role="group" aria-label="Tu jugada">
            <Btn busy={busy} onClick={() => onAct('hit')} data-testid="bj-hit">Pedir</Btn>
            <Btn variant="ghost" busy={busy} onClick={() => onAct('stand')} data-testid="bj-stand">Plantarse</Btn>
            {bj.canDouble && <Btn variant="ghost" busy={busy} onClick={() => onAct('double')} data-testid="bj-double">Doblar</Btn>}
          </div>
        )
        : <p className="muted center" role="status">{player} está decidiendo… <span className="num">{bj.playerTotal}</span></p>)}

      {done && (
        <div className="bj-result" role="status" data-testid="bj-result">
          <strong>
            {bj.result === 'skipped'
              ? `${you ? 'No tenías' : `${player} no tenía`} fichas suficientes para apostar: se saltea.`
              : `${you ? RESULT_LABEL[bj.result ?? 'lose'].you.replace(/^./, c => c.toUpperCase()) : `${player} ${RESULT_LABEL[bj.result ?? 'lose'].other}`} (${bj.playerTotal} contra ${bj.dealerTotal ?? '—'}).`}
          </strong>
          {bj.result !== 'skipped' && bj.deltas.length > 0 && (
            <span className="small">
              <BjSettlement delta={bj.deltas.find(d => d.playerId === bj.playerId)?.delta ?? 0} rivals={rivals} you={you} player={player} />
              {myDelta !== undefined && !you && myDelta !== 0 && <> Para vos: <strong className={`num ${myDelta > 0 ? 'pos' : 'neg'}`}>{signed(myDelta)}</strong>.</>}
            </span>
          )}
        </div>
      )}

      {done && canDeal && (
        <Btn block busy={busy} onClick={onDeal} data-testid="bj-next">
          {interlude ? (lastOfInterlude ? 'Seguir con el póker' : 'Siguiente mano de blackjack') : 'Repartir próxima mano'}
        </Btn>
      )}
      {done && !canDeal && waiting}
      <BjAnalysis stats={bj.stats} />
    </section>
  );
}

/** Cuánto gana o pierde quien jugó y cómo se reparte: cobra a cada uno de la banca, le paga a cada uno, o empata. */
function BjSettlement({ delta, rivals, you, player }: { delta: number; rivals: number; you: boolean; player: string }) {
  if (delta === 0) return <>Empate: nadie paga ni cobra.</>;
  const perHead = formatMoney(Math.round(Math.abs(delta) / Math.max(1, rivals)));
  const who = you ? 'vos' : player;
  return delta > 0
    ? <>{signed(delta)} para {who}: {you ? 'cobrás' : 'cobra'} {perHead} a cada uno de la banca.</>
    : <>{signed(delta)} para {who}: le {you ? 'pagás' : 'paga'} {perHead} a cada uno de la banca.</>;
}

function BetControl({ bj, rivals, busy, onBet }: { bj: ApiBjView; rivals: number; busy: boolean; onBet: (amount: number) => void }) {
  const [text, setText] = useState(String(bj.minBet));
  const [error, setError] = useState('');
  const submit = () => {
    const n = parseAmount(text);
    if (n === null || !Number.isInteger(n) || n < bj.minBet || n > bj.maxBet) return setError(`Apostá un monto entero entre ${formatMoney(bj.minBet)} y ${formatMoney(bj.maxBet)}.`);
    setError('');
    onBet(n);
  };
  const n = parseAmount(text);
  const valid = n !== null && Number.isInteger(n) && n >= bj.minBet && n <= bj.maxBet;
  return (
    <div className="bj-bet-box" role="group" aria-label="Tu apuesta">
      <TextField label={`Tu apuesta (mínimo ${formatMoney(bj.minBet)}, tope ${formatMoney(bj.maxBet)})`} value={text} onChange={setText} decimal />
      <div className="row-wrap">
        <Btn variant="ghost" onClick={() => setText(String(bj.minBet))}>Mínima</Btn>
        <Btn variant="ghost" onClick={() => setText(String(Math.max(bj.minBet, Math.floor(bj.maxBet / 2))))}>Mitad del tope</Btn>
        <Btn variant="ghost" onClick={() => setText(String(bj.maxBet))}>Tope</Btn>
      </div>
      <p className="xs muted">
        Cada uno de la banca ({rivals}) pone lo mismo. No hay compra inicial: tu saldo puede quedar en negativo.
        {valid && n !== null && <> Si perdés, pagás {formatMoney(n * rivals)} ({formatMoney(n * rivals * 2)} si doblás).</>}
      </p>
      {error && <p className="notice notice-err" role="alert">{error}</p>}
      <Btn block busy={busy} onClick={submit} data-testid="bj-bet-button">Apostar{valid && n !== null ? ` ${formatMoney(n)}` : ''}</Btn>
    </div>
  );
}
