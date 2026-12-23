import { useEffect, useRef, useState } from 'react';
import { CSS_THEME, niceStep, paletteColor, type ChartTheme } from './chartTheme';
import { compactNumber } from './ZoomChart';

export interface RangeRow {
  id: string; name: string; colorIndex: number;
  min: number; max: number; avg: number; variation: number; last: number;
}

const LABEL_W = 82;
const RIGHT = 14;
const TOP = 8;
const ROW_H = 36;
const AXIS_H = 26;

export function rangeHeight(rows: number) { return TOP + rows * ROW_H + AXIS_H; }

/** Dibujo del gráfico de rangos a un ancho dado (también se usa, con tema fijo, para la imagen que se comparte). */
export function RangeSvg({ rows, width, theme = CSS_THEME, format = compactNumber, summary }: {
  rows: RangeRow[]; width: number; theme?: ChartTheme; format?: (v: number) => string; summary?: string;
}) {
  const height = rangeHeight(rows.length);
  const lo = Math.min(0, ...rows.map(r => r.min));
  const hi = Math.max(0, ...rows.map(r => r.max));
  const step = niceStep(hi - lo);
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  const plotW = width - LABEL_W - RIGHT;
  const x = (v: number) => LABEL_W + (max === min ? plotW / 2 : ((v - min) / (max - min)) * plotW);
  const short = (s: string) => (s.length > 11 ? `${s.slice(0, 10)}…` : s);

  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={summary}
      fontFamily={theme.font} data-testid="range-chart">
      {ticks.map(t => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={TOP} y2={TOP + rows.length * ROW_H} stroke={t === 0 ? theme.muted : theme.grid} strokeWidth={1} />
          <text x={x(t)} y={height - 8} textAnchor="middle" fontSize={11} fill={theme.muted}>{format(t)}</text>
        </g>
      ))}
      {rows.map((r, i) => {
        const cy = TOP + i * ROW_H + ROW_H / 2;
        const color = paletteColor(theme, r.colorIndex);
        const bandLo = Math.max(r.min, r.avg - r.variation);
        const bandHi = Math.min(r.max, r.avg + r.variation);
        return (
          <g key={r.id}>
            <text x={LABEL_W - 8} y={cy + 4} textAnchor="end" fontSize={13} fill={theme.text}>{short(r.name)}</text>
            <rect x={x(r.min)} y={cy - 4} width={Math.max(2, x(r.max) - x(r.min))} height={8} rx={4} fill={color} opacity={0.28} />
            <rect x={x(bandLo)} y={cy - 7} width={Math.max(2, x(bandHi) - x(bandLo))} height={14} rx={4} fill={color} opacity={0.6} />
            <line x1={x(r.avg)} x2={x(r.avg)} y1={cy - 11} y2={cy + 11} stroke={theme.text} strokeWidth={2} />
            <circle cx={x(r.last)} cy={cy} r={5.5} fill={r.last >= 0 ? theme.green : theme.red} stroke={theme.bg} strokeWidth={2} />
            <title>{`${r.name}: saldo ${r.last}, promedio ${r.avg}, variación ±${r.variation}, entre ${r.min} y ${r.max}`}</title>
          </g>
        );
      })}
    </svg>
  );
}

/** Rangos por jugador: de qué a qué se movió su saldo, su promedio, la variación y dónde está hoy. */
export function RangeChart({ rows, summary }: { rows: RangeRow[]; summary: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setW(Math.max(260, Math.round(el.clientWidth)));
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (rows.length === 0) return null;
  return (
    <div ref={ref} className="range-chart">
      <RangeSvg rows={rows} width={w} summary={summary} />
      <p className="xs muted range-legend">
        <span className="range-key range-key-wide" aria-hidden="true" /> de su mínimo a su máximo ·
        <span className="range-key range-key-band" aria-hidden="true" /> promedio ± variación ·
        <span className="range-key range-key-avg" aria-hidden="true" /> promedio ·
        <span className="range-key range-key-dot" aria-hidden="true" /> saldo hoy
      </p>
    </div>
  );
}
