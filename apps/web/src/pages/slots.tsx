import type { ApiHandView, ApiSlotHand, ApiSlotSpin, ApiSlotsView, ApiTableView } from '@pokercontrol/contracts';
import { SLOT_HAND_NAMES, SLOT_HAND_ORDER, SLOT_PAYS, formatMoney } from '@pokercontrol/core';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { PokerCard } from '../components/poker';
import { playSfx } from '../sounds';

/** Lo que tarda en frenar el primer rodillo y cuánto después frena cada uno de los siguientes. */
const SPIN_MS = 700;
const STEP_MS = 180;
/** Apuestas posibles (fichas): se muestran las que entran entre la mínima y la máxima de la mesa. */
const CHIPS = [5, 10, 25, 50, 100, 250, 500, 1000];
const CHIP_COLORS = ['#64748b', '#b91c1c', '#15803d', '#1d4ed8', '#111827', '#7c3aed', '#b45309', '#be185d'];
/** Fichas que se muestran a lo sumo. */
/** Giros seguidos de «Auto». */
const AUTO = 10;
const BET_KEY = 'pc_slot_bet';
/** Jugadas que festejan con la animación especial (de full para arriba), con su cartel. */
const BIG_WINS: Partial<Record<ApiSlotHand, string>> = {
  full: '¡Gran premio!', four: '¡Premio mayor!', straightFlush: '¡Jackpot!', royal: '¡Jackpot!', five: '¡Jackpot!',
};
/** Las fichas que caen en el festejo: posición (%) y demora (ms), fijas para que no salten entre renders. */
const COINS = Array.from({ length: 22 }, (_, i) => ({ x: (i * 37) % 100, d: (i * 173) % 1400, c: i % 4 }));
/** Giros de la mesa que se ven sin tocar «Ver más». */
const FEED_SHOWN = 5;
/** Las cartas de adorno mientras giran los rodillos. */
const BLUR = ['As', 'Kh', 'Qd', 'Jc', 'Ts', '9h', 'JK', '8d', '7c', 'PC', 'Ah', 'Ks'];

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatMoney(Math.abs(n))}`;
const handName = (h: ApiSlotHand) => SLOT_HAND_NAMES[h];

function reduceMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** El tragamonedas visto como una mano del paño, para la barra de la mesa (video, emojis): se sientan los conectados. */
export function slotsAsHand(view: ApiTableView, s: ApiSlotsView): ApiHandView {
  const seated = view.seats.filter(x => x.status === 'sitting');
  return {
    handNo: s.spins,
    gameHandNo: 0,
    street: 'done',
    board: [],
    pot: 0,
    currentBet: 0,
    minRaise: s.minBet,
    button: -1,
    toActPlayerId: null,
    players: seated.map(x => ({ playerId: x.playerId, stack: x.stack, bet: 0, totalBet: 0, folded: false, allIn: false, pending: false, hole: [], shown: [] })),
    legal: null,
    actingPlayerId: s.actingPlayerId,
    lastAction: null,
    payouts: [],
    showdown: [],
    runout: 0,
  };
}

/** Los escalones de la apuesta (con + y −): las fichas que entran entre la mínima y la máxima, siempre con las dos puntas. */
function betOptions(min: number, max: number): number[] {
  const inside = CHIPS.filter(c => c >= min && c <= max);
  return [...new Set([min, ...inside, max])].sort((a, b) => a - b);
}

/** La barra espaciadora gira, salvo que estés escribiendo, en un diálogo o en el panel de pagos. */
function spaceSpins(e: KeyboardEvent): boolean {
  if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return false;
  const t = e.target instanceof HTMLElement ? e.target : null;
  if (!t || t === document.body) return true;
  if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return false;
  return !!t.closest('.slot-main') && !t.closest('[role="dialog"], dialog');
}

// ─── Rodillos ────────────────────────────────────────────────────────────────

function Symbol({ card, hit }: { card: string; hit: boolean }) {
  if (card === 'JK') {
    return (
      <span role="img" aria-label="Joker (comodín)" className={`slot-joker${hit ? ' slot-hit' : ''}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.9 6.6 7.1.7-5.4 4.8 1.6 7-6.2-3.7-6.2 3.7 1.6-7L2 9.3l7.1-.7z" /></svg>
        <span>JOKER</span>
      </span>
    );
  }
  if (card === 'PC') {
    return <span role="img" aria-label="Ficha PC" className="slot-chip-card"><span className="slot-chip-sym">PC</span></span>;
  }
  return <span className={hit ? 'slot-hit' : undefined}><PokerCard card={card} /></span>;
}

/** Las cartas de la línea que forman la jugada (por posición). Escalera, color, full y más usan las cinco. */
export function winningCells(line: string[], hand: ApiSlotHand | null, jokerAs: string | null): number[] {
  if (!hand) return [];
  if (!['jacks', 'twoPair', 'three', 'four'].includes(hand)) return [0, 1, 2, 3, 4];
  const cards = line.map(c => (c === 'JK' && jokerAs ? jokerAs : c));
  const count = (r: string) => cards.filter(c => c[0] === r).length;
  const need = hand === 'four' ? 4 : hand === 'three' ? 3 : 2;
  return cards.flatMap((c, i) => {
    const n = count(c[0]);
    if (n < need) return [];
    if (hand === 'jacks' && !'JQKA'.includes(c[0])) return [];
    return [i];
  });
}

/** Sonido de premio hecho con Web Audio: más notas y más agudo cuanto más se gana (1 chico, 2 mediano, 3 grande). */
let audio: AudioContext | null = null;
function winSound(level: 1 | 2 | 3): void {
  try {
    audio ??= new AudioContext();
    const notes = [[523, 659], [523, 659, 784, 1047], [523, 659, 784, 1047, 784, 1047, 1319, 1568]][level - 1];
    const step = level === 3 ? 0.11 : 0.09;
    notes.forEach((f, i) => {
      const o = audio!.createOscillator(); const g = audio!.createGain();
      const t = audio!.currentTime + i * step;
      o.type = level === 3 ? 'square' : 'triangle';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(level === 3 ? 0.12 : 0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + step * 1.8);
      o.connect(g).connect(audio!.destination);
      o.start(t); o.stop(t + step * 2);
    });
  } catch { /* sin audio */ }
}

function Reels({ reels, spinning, stopAt, hits, live, chipsWin }: {
  reels: string[][]; spinning: boolean; stopAt: number; hits: number[]; live: boolean;
  /** Ganó giros gratis: las fichas PC de arriba y abajo salen del rodillo unos segundos. */
  chipsWin: boolean;
}) {
  return (
    <div className={`slot-window${live ? ' slot-window-live' : ''}${chipsWin || hits.length > 0 ? ' slot-window-chips' : ''}`} aria-live="polite">
      {reels.map((reel, i) => {
        const turning = spinning && i >= stopAt;
        return (
          <div key={i} className={`slot-reel${turning ? ' slot-reel-spin' : ''}`} data-testid={`slot-reel-${i}`}>
            {turning
              // Una tira de cartas que corre hacia abajo sin cortes (la segunda mitad repite la primera).
              ? <div className="slot-strip" style={{ animationDelay: `${-i * 70}ms` }}>
                {[0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5].map((n, k) => <div key={k} className="slot-cell"><Symbol card={BLUR[(i * 2 + n) % BLUR.length]} hit={false} /></div>)}
              </div>
              : reel.map((card, row) => (
                <div key={row} className={`slot-cell${row === 1 ? ' slot-line' : ' slot-off'}${row === 0 ? ' slot-top' : row === 2 ? ' slot-bottom' : ''}${chipsWin && row !== 1 && card === 'PC' ? ' slot-chip-out' : ''}${row === 1 && hits.includes(i) ? ' slot-win-out' : ''}`}>
                  <Symbol card={card} hit={row === 1 && hits.includes(i)} />
                </div>
              ))}
          </div>
        );
      })}
      <span className="slot-arrow slot-arrow-l" aria-hidden="true" />
      <span className="slot-arrow slot-arrow-r" aria-hidden="true" />
    </div>
  );
}

/** Rodillos de muestra antes del primer giro. */
const IDLE: string[][] = [['9c', 'As', '3d'], ['PC', 'Ks', 'Qs'], ['Ad', 'JK', '5c'], ['Jh', 'Qh', '2s'], ['Ts', 'Js', '2h']];

// ─── Pantalla ────────────────────────────────────────────────────────────────

export function SlotsStage({ view, s, fab, extra, sound, onSpin, onSpinning }: {
  view: ApiTableView; s: ApiSlotsView; fab: ReactNode; sound: boolean;
  /** Sumarse, cerrar y salir de la partida: van al costado (en el celular, en el menú). */
  extra: ReactNode;
  onSpin: (bet: number) => Promise<void>;
  /** Avisa cuándo giran los rodillos, para no adelantar el resultado fuera de la máquina. */
  onSpinning?: (spinning: boolean) => void;
}) {
  const acting = s.actingPlayerId;
  const options = betOptions(s.minBet, s.maxBet);
  const [bet, setBet] = useState(() => {
    const saved = Number(localStorage.getItem(BET_KEY));
    return options.includes(saved) ? saved : options[0];
  });
  useEffect(() => { if (!options.includes(bet)) setBet(options[0]); }, [options.join()]);
  // El giro a la vista: el tuyo (o el del que manejás); si mirás sin jugar, el último de la mesa.
  const shown: ApiSlotSpin | null = s.last ?? (acting ? null : s.feed[0] ?? null);
  const [spinning, setSpinning] = useState(false);
  const [spun, setSpun] = useState(false);
  useEffect(() => { onSpinning?.(spinning); }, [spinning]);
  useEffect(() => () => onSpinning?.(false), []);
  const [stopAt, setStopAt] = useState(5);
  const [revealed, setRevealed] = useState<number | null>(shown?.spinNo ?? null);
  const [auto, setAuto] = useState(0);
  const [error, setError] = useState('');
  const [paysOpen, setPaysOpen] = useState(false);
  const [feedAll, setFeedAll] = useState(false);
  const autoRef = useRef(0);
  const timers = useRef<number[]>([]);
  useEffect(() => () => { timers.current.forEach(t => window.clearTimeout(t)); autoRef.current = 0; }, []);

  const free = s.freeLeft > 0;
  const showResult = !!shown && !spinning && revealed === shown.spinNo;

  /** Gira una vez y espera a que frenen los rodillos. */
  const once = async (): Promise<boolean> => {
    setError('');
    setSpinning(true);
    setSpun(true);
    setStopAt(0);
    const started = Date.now();
    try {
      localStorage.setItem(BET_KEY, String(bet));
      await onSpin(bet);
    } catch (e) {
      setSpinning(false);
      setStopAt(5);
      setError(e instanceof Error ? e.message : 'No se pudo girar.');
      return false;
    }
    const fast = reduceMotion();
    const wait = fast ? 0 : Math.max(0, SPIN_MS - (Date.now() - started));
    await new Promise<void>(done => {
      for (let i = 1; i <= 5; i++) {
        timers.current.push(window.setTimeout(() => {
          setStopAt(i);
          if (sound && !fast) playSfx('deal', { volume: 0.5 });
          if (i === 5) done();
        }, fast ? 0 : wait + (i - 1) * STEP_MS));
      }
    });
    setSpinning(false);
    return true;
  };

  // Al frenar el último rodillo se muestra el resultado del giro que llegó.
  useEffect(() => {
    if (!spinning && shown) setRevealed(shown.spinNo);
  }, [spinning, shown?.spinNo]);
  // Al mostrar el resultado suena el premio: más grande cuanto más paga.
  useEffect(() => {
    if (!showResult || !shown || !sound || shown.playerId !== acting) return;
    const pays = shown.hand ? SLOT_PAYS[shown.hand] : 0;
    if (shown.potWon > 0 || pays >= 30) { winSound(3); playSfx('show'); }
    else if (pays >= 6 || shown.freeWon > 0) winSound(2);
    else if (pays > 0) winSound(1);
  }, [showResult, shown?.spinNo]);
  // Festejo especial (full o más): unos segundos encima de la máquina; se cierra tocándolo.
  const [party, setParty] = useState<number | null>(null);
  const partied = useRef<number | null>(null);
  const endParty = () => setParty(null);
  useEffect(() => {
    if (!showResult || !shown?.hand || !BIG_WINS[shown.hand] || partied.current === shown.spinNo) return;
    partied.current = shown.spinNo;
    // Primero se ven las cartas ganadoras sacudirse; después arranca el festejo.
    const no = shown.spinNo;
    const on = window.setTimeout(() => setParty(no), 1200);
    const off = window.setTimeout(() => setParty(null), 5400);
    return () => { window.clearTimeout(on); window.clearTimeout(off); };
  }, [showResult, shown?.spinNo]);
  // «En la mesa» y el saldo se actualizan recién cuando frenan los rodillos y se marcó la jugada.
  const mine = view.seats.find(x => x.playerId === acting);
  const [feed, setFeed] = useState(s.feed);
  const [stack, setStack] = useState(mine?.stack ?? 0);
  useEffect(() => { if (!spinning) { setFeed(s.feed); setStack(mine?.stack ?? 0); } }, [spinning, s.feed, mine?.stack]);

  const spin = async () => { if (!spinning) await once(); };
  /** «Auto»: gira varias veces seguidas; frena al ganar el pozo o giros gratis, o si se toca de nuevo. */
  const runAuto = async (count: number) => {
    if (autoRef.current > 0) { autoRef.current = 0; setAuto(0); return; }
    autoRef.current = count;
    setAuto(count);
    while (autoRef.current > 0) {
      const ok = await once();
      autoRef.current = ok ? autoRef.current - 1 : 0;
      setAuto(autoRef.current);
      if (autoRef.current > 0) await new Promise(r => timers.current.push(window.setTimeout(r, 500)));
    }
  };
  // Espacio = Girar (el último giro pedido, por si cambió el estado entre teclas).
  const spinKey = useRef<() => void>(() => {});
  spinKey.current = () => { if (acting && !spinning && autoRef.current === 0) void spin(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setParty(null); return; }
      if (!spaceSpins(e) || document.querySelector('[role="dialog"], dialog[open]')) return;
      e.preventDefault();
      if (document.querySelector('.slot-party')) { setParty(null); return; }
      spinKey.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Si ganás giros gratis o el pozo en «Auto», se frena para que lo veas.
  useEffect(() => {
    if (autoRef.current > 0 && shown && (shown.potWon > 0 || shown.freeWon > 0)) { autoRef.current = 0; setAuto(0); }
  }, [shown?.spinNo]);

  const level = options.indexOf(bet);
  const locked = free || spinning || auto > 0;
  const reels = spinning || !shown ? (shown?.reels ?? IDLE) : shown.reels;
  const lights = Array.from({ length: 15 }, (_, i) => i);
  const name = (id: string) => (id === view.myPlayerId ? 'Vos' : view.seats.find(x => x.playerId === id)?.name ?? 'Un jugador');

  return (
    <div className="slot-stage" data-testid="slots">
      <div className="slot-main">
        <div className="slot-top-row">
          {free
            ? <span className="slot-pill slot-pill-free" data-testid="slot-free">Giros gratis · quedan {s.freeLeft} · apuesta {formatMoney(s.freeBet ?? 0)}</span>
            : <span className="slot-pill">Contra todos · {view.seats.filter(x => x.status === 'sitting').length} en la mesa</span>}
          <span className="slot-top-end">
            {mine && <span className="slot-pill">Tu saldo <b className={stack > 0 ? 'pos' : stack < 0 ? 'neg' : undefined}>{signed(stack)}</b></span>}
            <button type="button" className="slot-pill slot-pays-btn" aria-expanded={paysOpen} aria-controls="slot-aside" onClick={() => setPaysOpen(o => !o)}>Menú</button>
          </span>
        </div>

        <div className={`slot-cabinet${party !== null ? ' slot-cabinet-party' : ''}`}>
          {lights.map(i => (
            <span key={i} className={`slot-light${i % 2 ? ' slot-light-alt' : ''}`} aria-hidden="true"
              style={{ '--a': `${165 - (i * 150) / (lights.length - 1)}deg` } as CSSProperties} />
          ))}
          <div className="slot-marquee">
            <h2 className="slot-title">Póker Joker</h2>
            <p className="slot-pot" data-testid="slot-pot"><span>Pozo</span> <b>${s.pot.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></p>
          </div>
          <Reels reels={reels} spinning={spinning} stopAt={stopAt} live={spun} chipsWin={showResult && !!shown && shown.freeWon > 0} hits={showResult && shown ? winningCells(shown.reels.map(r => r[1]), shown.hand, shown.jokerAs) : []} />
          <div className="slot-result" role="status" aria-live="polite" data-testid="slot-result">
            {spinning ? <span className="slot-pill slot-pill-dim">Girando…</span>
              : showResult && shown ? <SpinResult spin={shown} who={shown.playerId === acting ? null : name(shown.playerId)} />
                : <span className="slot-pill slot-pill-dim">{acting ? 'Elegí la apuesta y girá.' : 'Mirá cómo giran los demás.'}</span>}
          </div>
          {party !== null && shown?.spinNo === party && shown.hand && (
            <div className="slot-party" onPointerDown={endParty} onClick={endParty} role="presentation" data-testid="slot-party">
              <span className="slot-party-rays" aria-hidden="true" />
              {COINS.map((c, i) => (
                <span key={i} className={`slot-coin slot-coin-${c.c}`} aria-hidden="true"
                  style={{ left: `${c.x}%`, animationDelay: `${c.d}ms` }} />
              ))}
              <div className="slot-party-banner">
                <small>{BIG_WINS[shown.hand]}</small>
                <strong>{handName(shown.hand)}</strong>
                <b>{signed(shown.net)}</b>
                <button type="button" className="slot-party-close" onClick={endParty} autoFocus>Seguir</button>
              </div>
            </div>
          )}
          {fab}
          {acting ? (
            <div className="slot-deck">
              <button type="button" className="slot-side" onClick={() => { void runAuto(free ? s.freeLeft : AUTO); }} disabled={spinning && auto === 0}
                aria-pressed={auto > 0} data-testid="slot-auto">
                {auto > 0 ? <>Parar<br /><small>{auto}</small></> : free ? <>Girar<br />los {s.freeLeft}</> : <>Auto<br />×{AUTO}</>}
              </button>
              <div className={`slot-chips${free ? ' slot-chips-off' : ''}`} role="group" aria-label={free ? 'Apuesta fija en los giros gratis' : 'Apuesta'}>
                <button type="button" className="slot-step" aria-label="Bajar la apuesta" disabled={locked || level <= 0}
                  onClick={() => setBet(options[level - 1])} data-testid="slot-bet-down">−</button>
                <span className="slot-bet" style={{ background: CHIP_COLORS[Math.max(0, level) % CHIP_COLORS.length] }}
                  aria-live="polite" data-testid="slot-bet">{formatMoney(free ? (s.freeBet ?? bet) : bet)}</span>
                <button type="button" className="slot-step" aria-label="Subir la apuesta" disabled={locked || level >= options.length - 1}
                  onClick={() => setBet(options[level + 1])} data-testid="slot-bet-up">+</button>
              </div>
              <button type="button" className={`slot-spin${free ? ' slot-spin-free' : ''}`} onClick={() => { void spin(); }} disabled={spinning || auto > 0} data-testid="slot-spin">
                {free ? <>GIRO<br />GRATIS</> : 'GIRAR'}
              </button>
            </div>
          ) : (
            <p className="slot-pill slot-pill-dim">Sentate en la mesa para girar.</p>
          )}
        </div>
        {error && <p className="notice notice-error small" role="alert">{error}</p>}
      </div>

      <aside id="slot-aside" className={`slot-aside${paysOpen ? ' slot-aside-open' : ''}`}>
        <button type="button" className="slot-aside-close" aria-label="Cerrar el menú" onClick={() => setPaysOpen(false)}>×</button>
        {/* Cerrar o salir de la partida abre una confirmación: el menú se cierra para que quede solo esa ventana. */}
        <div className="slot-aside-extra" onClick={e => { if ((e.target as HTMLElement).closest('button')) setPaysOpen(false); }}>{extra}</div>
        <details className="slot-card slot-acc" name="slot-info">
          <summary className="slot-card-title">Pagos</summary>
          <ul className="slot-paytable">
            {SLOT_HAND_ORDER.map(h => (
              <li key={h} className={showResult && shown?.hand === h ? 'slot-paid' : undefined}>
                <span>{handName(h)}{h === 'five' ? ' (con Joker)' : ''}</span>
                <span className="num">{SLOT_PAYS[h]} a 1{h === 'royal' ? ' + pozo' : ''}</span>
              </li>
            ))}
          </ul>
          <p className="xs slot-note">
            El Joker reemplaza a cualquier carta. Paga la línea del medio. 3 fichas PC arriba o abajo dan 5 giros gratis.
            El pozo crece con cada giro y se lo lleva la escalera real sin Joker. Lo que ganás lo ponen los demás del grupo, y lo que perdés se lo llevan ellos.
          </p>
        </details>
        <details className="slot-card slot-acc" name="slot-info" open>
          <summary className="slot-card-title">En la mesa</summary>
          {feed.length === 0 ? <p className="small muted">Todavía nadie giró.</p> : (
            <>
              <ul className="slot-feed" data-testid="slot-feed">
                {feed.slice(0, feedAll ? undefined : FEED_SHOWN).map(f => (
                  <li key={f.spinNo}>
                    <span className="slot-ini" aria-hidden="true">{name(f.playerId)[0]}</span>
                    <span className="slot-feed-text">{name(f.playerId)} · {f.free ? 'giro gratis · ' : ''}{f.hand ? handName(f.hand) : 'nada'}{f.potWon > 0 ? ' + pozo' : ''}{f.freeWon > 0 ? ` · ${f.freeWon} giros gratis` : ''}</span>
                    <b className={f.net > 0 ? 'pos' : f.net < 0 ? 'neg' : undefined}>{signed(f.net)}</b>
                  </li>
                ))}
              </ul>
              {feed.length > FEED_SHOWN && (
                <button type="button" className="slot-more" aria-expanded={feedAll} onClick={() => setFeedAll(v => !v)} data-testid="slot-more">
                  {feedAll ? 'Ver menos' : 'Ver más'}
                </button>
              )}
            </>
          )}
        </details>
      </aside>
    </div>
  );
}

function SpinResult({ spin, who }: { spin: ApiSlotSpin; who: string | null }) {
  const by = who ? `${who}: ` : '';
  if (spin.potWon > 0) {
    return <span className="slot-pill slot-pill-gold"><b>{by}¡{spin.hand ? handName(spin.hand) : ''}!</b> {SLOT_PAYS[spin.hand ?? 'royal']} a 1 + pozo <b>{signed(spin.net)}</b></span>;
  }
  return (
    <span className="slot-result-stack">
      {spin.hand
        ? <span className="slot-pill slot-pill-win"><b>{by}{handName(spin.hand)}</b>{spin.jokerAs ? ' con Joker' : ''} · {SLOT_PAYS[spin.hand]} a 1 <b>{signed(spin.net)}</b></span>
        : <span className="slot-pill slot-pill-dim">{by}{spin.free ? 'Nada en este giro gratis' : `Nada · ${signed(spin.net)}`}</span>}
      {spin.freeWon > 0 && <span className="slot-pill slot-pill-free">¡{spin.freeWon} giros gratis!</span>}
    </span>
  );
}
