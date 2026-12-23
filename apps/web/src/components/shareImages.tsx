import { formatSigned } from '@pokercontrol/core';
import { IMAGE_THEME as T, niceStep, paletteColor } from './chartTheme';
import { RangeSvg, rangeHeight, type RangeRow } from './RangeChart';
import { compactNumber } from './ZoomChart';

const W = 720;
const HEADER = 74;

function Frame({ height, title, subtitle, footer, children }: { height: number; title: string; subtitle: string; footer: string; children: React.ReactNode }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={W} height={height} viewBox={`0 0 ${W} ${height}`} fontFamily={T.font}>
      <rect width={W} height={height} fill={T.bg} />
      <text x={20} y={34} fontSize={22} fontWeight={700} fill={T.text}>{title}</text>
      <text x={20} y={58} fontSize={14} fill={T.muted}>{subtitle}</text>
      <g transform={`translate(0 ${HEADER})`}>{children}</g>
      <text x={W - 20} y={height - 10} textAnchor="end" fontSize={11} fill={T.muted}>{footer}</text>
    </svg>
  );
}

export interface ImageSeries { name: string; colorIndex: number; values: number[] }

const LEFT = 52;
const RIGHT = 20;
const PLOT_H = 280;

/** Líneas de saldo de todo el período, para la imagen. */
export function LinesImage({ title, subtitle, series: all0, labels: labels0, footer, range }: {
  title: string; subtitle: string; series: ImageSeries[]; labels: string[]; footer: string;
  /** Zona acercada en pantalla (índices); sin ella, todo el período. */
  range?: [number, number] | null;
}) {
  const from = range ? Math.max(0, Math.floor(range[0] + 1e-6)) : 0;
  const to = range ? Math.min(labels0.length - 1, Math.ceil(range[1] - 1e-6)) : labels0.length - 1;
  const zoomed = !!range && to - from >= 1 && (from > 0 || to < labels0.length - 1);
  const labels = zoomed ? labels0.slice(from, to + 1) : labels0;
  const series = zoomed ? all0.map(s => ({ ...s, values: s.values.slice(from, to + 1) })) : all0;
  const n = labels.length;
  const all = series.flatMap(s => s.values);
  // Igual que en pantalla: con zoom el eje se ajusta a lo que se ve; el cero solo se fuerza viendo todo.
  const lo = zoomed ? Math.min(...all) : Math.min(0, ...all);
  const hi = zoomed ? Math.max(...all) : Math.max(0, ...all);
  const step = niceStep(hi - lo);
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  const plotW = W - LEFT - RIGHT;
  const x = (i: number) => LEFT + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => 10 + (max === min ? PLOT_H / 2 : ((max - v) / (max - min)) * PLOT_H);
  const every = Math.max(1, Math.ceil(n / Math.floor(plotW / 60)));
  const legendRows = Math.ceil(series.length / 3);
  const height = HEADER + 10 + PLOT_H + 30 + legendRows * 22 + 30;
  return (
    <Frame height={height} title={title} subtitle={zoomed ? `${subtitle} · zona acercada: ${labels[0]} a ${labels[n - 1]}` : subtitle} footer={footer}>
      {ticks.map(t => (
        <g key={t}>
          <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} stroke={t === 0 ? T.muted : T.grid} strokeWidth={1} />
          <text x={LEFT - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill={T.muted}>{compactNumber(t)}</text>
        </g>
      ))}
      {labels.map((l, i) => i % every === 0 && (
        <text key={i} x={x(i)} y={10 + PLOT_H + 18} textAnchor="middle" fontSize={11} fill={T.muted}>{l}</text>
      ))}
      {series.map(s => (
        <g key={s.name}>
          <polyline fill="none" stroke={paletteColor(T, s.colorIndex)} strokeWidth={2.6} strokeLinejoin="round" strokeLinecap="round"
            points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
          <circle cx={x(n - 1)} cy={y(s.values[n - 1])} r={4.5} fill={paletteColor(T, s.colorIndex)} />
        </g>
      ))}
      {series.map((s, i) => {
        const last = s.values[n - 1];
        const lx = 20 + (i % 3) * 230;
        const ly = 10 + PLOT_H + 46 + Math.floor(i / 3) * 22;
        return (
          <g key={s.name}>
            <circle cx={lx + 6} cy={ly - 4} r={5} fill={paletteColor(T, s.colorIndex)} />
            <text x={lx + 18} y={ly} fontSize={13} fill={T.text}>{s.name.length > 12 ? `${s.name.slice(0, 11)}…` : s.name}</text>
            <text x={lx + 18 + 98} y={ly} fontSize={13} fontWeight={700} fill={last >= 0 ? T.green : T.red}>{formatSigned(last)}</text>
          </g>
        );
      })}
    </Frame>
  );
}

/** Rangos, promedio y variación de cada jugador, para la imagen. */
export function RangeImage({ title, subtitle, rows, footer }: { title: string; subtitle: string; rows: RangeRow[]; footer: string }) {
  const chartH = rangeHeight(rows.length);
  const height = HEADER + chartH + 52;
  return (
    <Frame height={height} title={title} subtitle={subtitle} footer={footer}>
      <RangeSvg rows={rows} width={W} theme={T} />
      <text x={20} y={chartH + 22} fontSize={12} fill={T.muted}>Barra clara: de su mínimo a su máximo · barra oscura: promedio ± variación · raya: promedio · punto: saldo hoy</text>
    </Frame>
  );
}

/** SVG → PNG (a doble resolución) para adjuntarlo en un chat. */
export async function renderPng(node: React.ReactElement): Promise<Blob> {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const svg = renderToStaticMarkup(node);
  const m = /<svg[^>]*\swidth="(\d+)"[^>]*\sheight="(\d+)"/.exec(svg);
  const w = m ? Number(m[1]) : W;
  const h = m ? Number(m[2]) : 400;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.scale(2, 2);
  ctx.drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('png'))), 'image/png'));
}
