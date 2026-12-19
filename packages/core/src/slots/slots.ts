/**
 * Tragamonedas de póker «contra todos»: 5 rodillos de 3 filas. La fila del medio es la línea de pago: sus 5 cartas salen
 * de un mazo de 52 más un Joker (comodín) y forman una mano de póker que paga según la tabla. En las filas de arriba y de
 * abajo pueden salir fichas PC: 3 o más dan giros gratis. Lo que gana o pierde quien gira lo ponen o se lo llevan los
 * demás del grupo en partes iguales (como en la ruleta). Con cada giro pago crece el pozo del grupo, que se lleva la
 * escalera real sin Joker. Puro: sin base de datos ni reloj; el servidor sortea y guarda los giros.
 */

import { RANKS, SUITS } from '../holdem/cards';

export const JOKER = 'JK';
export const CHIP = 'PC';

export type SlotHand =
  | 'five' | 'royal' | 'straightFlush' | 'four' | 'full' | 'flush' | 'straight' | 'three' | 'twoPair' | 'jacks';

/** Lo que gana cada jugada por cada peso apostado (además de recuperar la apuesta), de la mejor a la peor. */
export const SLOT_PAYS: Readonly<Record<SlotHand, number>> = {
  five: 800, royal: 400, straightFlush: 120, four: 30, full: 12, flush: 8, straight: 6, three: 3, twoPair: 2, jacks: 1,
};

export const SLOT_HAND_ORDER: readonly SlotHand[] = ['five', 'royal', 'straightFlush', 'four', 'full', 'flush', 'straight', 'three', 'twoPair', 'jacks'];

export const SLOT_HAND_NAMES: Readonly<Record<SlotHand, string>> = {
  five: 'Repóker', royal: 'Escalera real', straightFlush: 'Escalera de color', four: 'Póker', full: 'Full', flush: 'Color',
  straight: 'Escalera', three: 'Trío', twoPair: 'Doble par', jacks: 'Par de J o más',
};

/** Giros gratis que dan 3 o más fichas PC, con la misma apuesta. Durante los giros gratis las fichas no dan más giros. */
export const FREE_SPINS = 5;
export const FREE_SPIN_CHIPS = 3;
/** Probabilidad (en milésimas) de que salga una ficha PC en cada lugar de las filas de arriba y de abajo. */
export const CHIP_PER_MILLE = 35;
/** Parte de cada apuesta (en milésimas) que suma al pozo: 1 %. */
export const POT_PER_MILLE = 10;

export class SlotsError extends Error {
  constructor(message: string) { super(message); this.name = 'SlotsError'; }
}

const rankValue = (card: string): number => RANKS.indexOf(card[0]) + 2;

/** Valor de la escalera (la carta más alta; 5 para A-2-3-4-5) o 0 si no es escalera. */
function straightHigh(values: number[]): number {
  const s = [...new Set(values)].sort((a, b) => a - b);
  if (s.length !== 5) return 0;
  if (s[4] - s[0] === 4) return s[4];
  if (s.join() === '2,3,4,5,14') return 5;
  return 0;
}

/** Jugada de 5 cartas sin Joker, o null si no paga. */
function rankFive(cards: string[]): SlotHand | null {
  const values = cards.map(rankValue);
  const flush = new Set(cards.map(c => c[1])).size === 1;
  const high = straightHigh(values);
  const counts = [...values.reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map<number, number>()).entries()];
  const shape = counts.map(([, n]) => n).sort((a, b) => b - a).join('');
  if (flush && high) return high === 14 ? 'royal' : 'straightFlush';
  if (shape === '41') return 'four';
  if (shape === '32') return 'full';
  if (flush) return 'flush';
  if (high) return 'straight';
  if (shape === '311') return 'three';
  if (shape === '221') return 'twoPair';
  if (shape === '2111') return counts.some(([v, n]) => n === 2 && v >= 11) ? 'jacks' : null;
  return null;
}

const better = (a: SlotHand | null, b: SlotHand | null): boolean =>
  a !== null && (b === null || SLOT_HAND_ORDER.indexOf(a) < SLOT_HAND_ORDER.indexOf(b));

export interface SlotHandResult {
  hand: SlotHand | null;
  /** Escalera real sin Joker: la única que se lleva el pozo. */
  natural: boolean;
  /** La carta que hizo el Joker, si lo hay y sirvió. */
  jokerAs: string | null;
}

/** Evalúa la línea de pago: 5 cartas distintas, con a lo sumo un Joker, que hace de la carta que más convenga. */
export function evaluateLine(line: string[]): SlotHandResult {
  if (line.length !== 5) throw new SlotsError('La línea tiene 5 cartas.');
  const jokers = line.filter(c => c === JOKER).length;
  if (jokers === 0) {
    const hand = rankFive(line);
    return { hand, natural: hand === 'royal', jokerAs: null };
  }
  if (jokers > 1) throw new SlotsError('Hay un solo Joker.');
  const rest = line.filter(c => c !== JOKER);
  // Cuatro del mismo valor más el Joker: repóker.
  if (new Set(rest.map(c => c[0])).size === 1) {
    const suit = SUITS.find(s => !rest.includes(rest[0][0] + s)) ?? 's';
    return { hand: 'five', natural: false, jokerAs: rest[0][0] + suit };
  }
  let best: SlotHand | null = null;
  let as: string | null = null;
  for (const r of RANKS) {
    for (const s of SUITS) {
      const card = r + s;
      if (rest.includes(card)) continue;
      const hand = rankFive([...rest, card]);
      if (better(hand, best)) { best = hand; as = card; }
    }
  }
  return { hand: best, natural: false, jokerAs: best ? as : null };
}

/** Mazo de la línea: las 52 cartas más el Joker. */
export const slotDeck = (): string[] => {
  const deck: string[] = [];
  for (const r of RANKS) for (const s of SUITS) deck.push(r + s);
  deck.push(JOKER);
  return deck;
};

/**
 * Sortea un giro: `rand(n)` devuelve un entero de 0 a n−1 (el servidor usa uno criptográfico). Devuelve los 5 rodillos,
 * cada uno con 3 lugares de arriba a abajo; la fila del medio sale del mazo sin repetir. Arriba y abajo: fichas PC o
 * cartas de adorno.
 */
export function drawSpin(rand: (n: number) => number): string[][] {
  const deck = slotDeck();
  const line: string[] = [];
  for (let i = 0; i < 5; i++) line.push(deck.splice(rand(deck.length), 1)[0]);
  const all = slotDeck();
  const filler = (): string => (rand(1000) < CHIP_PER_MILLE ? CHIP : all[rand(all.length)]);
  return line.map(mid => [filler(), mid, filler()]);
}

export const lineOf = (reels: string[][]): string[] => reels.map(r => r[1]);
export const chipsOf = (reels: string[][]): number => reels.reduce((n, r) => n + (r[0] === CHIP ? 1 : 0) + (r[2] === CHIP ? 1 : 0), 0);

export interface SpinInput {
  playerId: string;
  bet: number;
  /** Giro gratis: no se paga la apuesta y no suma al pozo. */
  free: boolean;
  reels: string[][];
  /** Pozo del grupo antes del giro, en milésimas de peso. */
  potMilli: number;
  /** Todos los del grupo (la banca), estén o no conectados. */
  members: string[];
  /** Número de giro de la partida: rota el resto de los repartos. */
  spinNo: number;
}

export interface SpinResult extends SlotHandResult {
  /** Ganancia (o pérdida) de quien giró antes del reparto: la jugada por la apuesta, más el pozo, menos la apuesta si pagó. */
  net: number;
  /** Lo que se llevó del pozo (en pesos). */
  potWon: number;
  /** Pozo después del giro, en milésimas. */
  potMilli: number;
  /** Giros gratis que ganó con este giro. */
  freeSpins: number;
  /** Cambio de saldo de cada miembro del grupo. Suma 0. */
  deltas: Record<string, number>;
}

/** Reparte entre los demás lo opuesto a `net`; el resto (enteros) va de a uno en un orden fijo que rota con `turn`. */
export function splitAmongOthers(bettor: string, net: number, members: string[], turn: number): Record<string, number> {
  const all = [...new Set([...members, bettor])].sort();
  const deltas: Record<string, number> = Object.fromEntries(all.map(id => [id, 0]));
  const others = all.filter(id => id !== bettor);
  const m = others.length;
  if (m === 0) return deltas;
  deltas[bettor] = net;
  const owed = 0 - net;
  const base = Math.floor(owed / m);
  const rest = owed - base * m;
  const start = ((turn % m) + m) % m;
  others.forEach((id, i) => { deltas[id] = base + ((i - start + m) % m < rest ? 1 : 0); });
  return deltas;
}

/** Liquida un giro. */
export function settleSpin(input: SpinInput): SpinResult {
  const { bet, free, reels, playerId } = input;
  if (!Number.isInteger(bet) || bet < 1) throw new SlotsError('Apuesta inválida.');
  const evaluated = evaluateLine(lineOf(reels));
  let potMilli = input.potMilli + (free ? 0 : bet * POT_PER_MILLE);
  let potWon = 0;
  if (evaluated.natural) {
    potWon = Math.floor(potMilli / 1000);
    potMilli -= potWon * 1000;
  }
  const win = evaluated.hand ? SLOT_PAYS[evaluated.hand] * bet : free ? 0 : -bet;
  const net = win + potWon;
  const freeSpins = !free && chipsOf(reels) >= FREE_SPIN_CHIPS ? FREE_SPINS : 0;
  return { ...evaluated, net, potWon, potMilli, freeSpins, deltas: splitAmongOthers(playerId, net, input.members, input.spinNo) };
}
