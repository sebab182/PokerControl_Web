import { formatSigned } from '@pokercontrol/core';
import { useEffect, useRef } from 'react';

const POINT_W = 56;
const LEFT = 44;
const TOP = 12;
const BOTTOM = 30;
const RIGHT = 16;

export interface ChartSeries { id: string; name: string; values: number[] }

/** Color de la serie i: la paleta del tema y, pasada la octava, la misma con línea punteada. */
export function seriesStyle(i: number): { color: string; dash?: string } {
  return { color: `var(--p${(i % 8) + 1})`, dash: i >= 8 ? '6 4' : undefined };
}

function niceStep(range: number): number {
  const raw = range / 4 || 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / pow;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * pow;
}

/** Varias series sobre los mismos puntos (una por partida): el saldo acumulado de cada jugador. */
export function MultiLineChart({ series, labels, titles, height = 260 }: {
  series: ChartSeries[]; labels: string[]; titles: string[]; height?: number;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth;
  }, [series, labels.length]);
  const n = labels.length;
  if (n < 2 || series.length === 0) return null;

  const all = series.flatMap(s => s.values);
  const rawMax = Math.max(0, ...all);
  const rawMin = Math.min(0, ...all);
  const step = niceStep(rawMax - rawMin);
  const max = Math.ceil(rawMax / step) * step;
  const min = Math.floor(rawMin / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(v);

  const plotH = height - TOP - BOTTOM;
  const width = LEFT + RIGHT + POINT_W * (n - 1) + POINT_W / 2;
  const x = (i: number) => LEFT + POINT_W / 4 + i * POINT_W;
  const y = (v: number) => TOP + (max === min ? plotH / 2 : ((max - v) / (max - min)) * plotH);

  const summary = `Saldo acumulado de ${series.length} jugadores en ${n} partidas. ${series.map(s => `${s.name}: ${formatSigned(s.values[n - 1])}`).join('; ')}.`;

  return (
    <div className="chart-scroll" ref={scroller} tabIndex={0} role="group" aria-label="Gráfico con desplazamiento horizontal">
      <svg width={Math.max(width, 280)} height={height} role="img" aria-label={summary} data-testid="evolution-chart">
        {ticks.map(t => (
          <g key={t}>
            <line x1={LEFT} x2={width - RIGHT / 2} y1={y(t)} y2={y(t)} className={t === 0 ? 'chart-zero' : 'chart-grid'} />
            <text x={LEFT - 6} y={y(t) + 4} textAnchor="end" className="chart-axis">{(t / 1000).toLocaleString('es-AR')}</text>
          </g>
        ))}
        {labels.map((l, i) => (
          <text key={i} x={x(i)} y={height - BOTTOM + 16} textAnchor="middle" className="chart-axis">{l}</text>
        ))}
        {series.map((s, si) => {
          const { color, dash } = seriesStyle(si);
          return (
            <g key={s.id} data-series={s.name}>
              <polyline fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={dash}
                points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
              {s.values.map((v, i) => (
                <circle key={i} cx={x(i)} cy={y(v)} r={i === n - 1 ? 5 : 3} fill={color}>
                  <title>{`${s.name} · ${titles[i]}: ${formatSigned(v)}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
