import { describe, expect, it } from 'vitest';
import { CHIP, FREE_SPINS, JOKER, SLOT_PAYS, chipsOf, drawSpin, evaluateLine, settleSpin, splitAmongOthers } from './slots';

const reelsOf = (line: string[], top: string[] = ['2c', '3c', '4c', '5c', '6c'], bottom: string[] = ['7d', '8d', '9d', 'Td', 'Jd']) =>
  line.map((c, i) => [top[i], c, bottom[i]]);

describe('tragamonedas: la línea', () => {
  it('reconoce las jugadas sin Joker', () => {
    expect(evaluateLine(['As', 'Ks', 'Qs', 'Js', 'Ts'])).toEqual({ hand: 'royal', natural: true, jokerAs: null });
    expect(evaluateLine(['9h', 'Kh', 'Qh', 'Jh', 'Th']).hand).toBe('straightFlush');
    expect(evaluateLine(['Ah', '2d', '3c', '4s', '5h']).hand).toBe('straight');
    expect(evaluateLine(['Kh', 'Kd', 'Kc', 'Ks', '5h']).hand).toBe('four');
    expect(evaluateLine(['Kh', 'Kd', 'Kc', '5s', '5h']).hand).toBe('full');
    expect(evaluateLine(['2h', '9h', 'Kh', '5h', '7h']).hand).toBe('flush');
    expect(evaluateLine(['Kh', 'Kd', 'Kc', '5s', '6h']).hand).toBe('three');
    expect(evaluateLine(['Kh', 'Kd', '5c', '5s', '6h']).hand).toBe('twoPair');
    expect(evaluateLine(['Jh', 'Jd', '5c', '4s', '6h']).hand).toBe('jacks');
    expect(evaluateLine(['Th', 'Td', '5c', '4s', '6h']).hand).toBeNull();
    expect(evaluateLine(['Ah', '9d', '5c', '4s', '2h']).hand).toBeNull();
  });

  it('el Joker hace de la carta que más conviene', () => {
    expect(evaluateLine(['Ks', 'Kh', JOKER, 'Kd', '7c'])).toEqual({ hand: 'four', natural: false, jokerAs: 'Kc' });
    expect(evaluateLine(['Ks', 'Kh', JOKER, 'Kd', 'Kc'])).toMatchObject({ hand: 'five', natural: false });
    // Escalera real con Joker: paga como escalera real pero no es natural (no se lleva el pozo).
    expect(evaluateLine(['As', 'Ks', JOKER, 'Js', 'Ts'])).toEqual({ hand: 'royal', natural: false, jokerAs: 'Qs' });
    expect(evaluateLine(['Th', 'Td', JOKER, '4s', '6h']).hand).toBe('three');
    expect(evaluateLine(['2h', '9d', JOKER, '4s', 'Kc']).hand).toBe('jacks');
  });

  it('rechaza líneas inválidas', () => {
    expect(() => evaluateLine(['As', 'Ks'])).toThrow();
    expect(() => evaluateLine([JOKER, JOKER, 'As', 'Ks', 'Qs'])).toThrow();
  });
});

describe('tragamonedas: el sorteo', () => {
  it('la línea sale sin repetir del mazo con Joker; arriba y abajo, cartas o fichas', () => {
    let seed = 7;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let k = 0; k < 200; k++) {
      const reels = drawSpin(rand);
      expect(reels).toHaveLength(5);
      const line = reels.map(r => r[1]);
      expect(new Set(line).size).toBe(5);
      expect(line).not.toContain(CHIP);
      for (const r of reels) expect(r).toHaveLength(3);
    }
  });
});

describe('tragamonedas: la liquidación', () => {
  const members = ['a', 'b', 'c', 'd', 'e'];

  it('pierde la apuesta si no hay jugada y se reparte entre los demás; los saldos suman 0', () => {
    const r = settleSpin({ playerId: 'a', bet: 10, free: false, reels: reelsOf(['Ah', '9d', '5c', '4s', '2h']), potMilli: 0, members, spinNo: 1 });
    expect(r.net).toBe(-10);
    expect(r.deltas.a).toBe(-10);
    expect(Object.values(r.deltas).reduce((x, y) => x + y, 0)).toBe(0);
    expect(r.potMilli).toBe(100);
  });

  it('un póker con Joker paga 30 a 1 y lo ponen los demás', () => {
    const r = settleSpin({ playerId: 'a', bet: 10, free: false, reels: reelsOf(['Ks', 'Kh', JOKER, 'Kd', '7c']), potMilli: 0, members, spinNo: 1 });
    expect(r.net).toBe(SLOT_PAYS.four * 10);
    expect(r.deltas).toEqual({ a: 300, b: -75, c: -75, d: -75, e: -75 });
  });

  it('la escalera real natural se lleva el pozo; con Joker, no', () => {
    const nat = settleSpin({ playerId: 'a', bet: 10, free: false, reels: reelsOf(['Ah', 'Kh', 'Qh', 'Jh', 'Th']), potMilli: 1_240_000, members, spinNo: 2 });
    expect(nat.potWon).toBe(1240);
    expect(nat.net).toBe(4000 + 1240);
    expect(nat.potMilli).toBe(100);
    const wild = settleSpin({ playerId: 'a', bet: 10, free: false, reels: reelsOf(['Ah', 'Kh', JOKER, 'Jh', 'Th']), potMilli: 1_240_000, members, spinNo: 2 });
    expect(wild.potWon).toBe(0);
    expect(wild.net).toBe(4000);
  });

  it('3 fichas PC dan giros gratis; en un giro gratis no se paga la apuesta ni se ganan más giros', () => {
    const top = [CHIP, '3c', CHIP, '5c', '6c'];
    const bottom = ['7d', '8d', '9d', 'Td', CHIP];
    const reels = reelsOf(['Ah', '9d', '5c', '4s', '2h'], top, bottom);
    expect(chipsOf(reels)).toBe(3);
    const paid = settleSpin({ playerId: 'a', bet: 10, free: false, reels, potMilli: 0, members, spinNo: 3 });
    expect(paid.freeSpins).toBe(FREE_SPINS);
    const free = settleSpin({ playerId: 'a', bet: 10, free: true, reels, potMilli: 0, members, spinNo: 4 });
    expect(free).toMatchObject({ freeSpins: 0, net: 0, potMilli: 0 });
  });

  it('el resto del reparto rota', () => {
    const one = splitAmongOthers('a', -10, ['a', 'b', 'c'], 0);
    const two = splitAmongOthers('a', -10, ['a', 'b', 'c'], 1);
    expect(one).toEqual({ a: -10, b: 5, c: 5 });
    expect(splitAmongOthers('a', -11, ['a', 'b', 'c'], 0)).toEqual({ a: -11, b: 6, c: 5 });
    expect(splitAmongOthers('a', -11, ['a', 'b', 'c'], 1)).toEqual({ a: -11, b: 5, c: 6 });
    expect(two).toEqual(one);
    expect(splitAmongOthers('a', 50, ['a'], 0)).toEqual({ a: 0 });
  });
});
