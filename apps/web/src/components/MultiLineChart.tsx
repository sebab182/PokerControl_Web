import { formatSigned } from '@pokercontrol/core';
import { ZoomChart } from './ZoomChart';

export interface ChartSeries { id: string; name: string; values: number[]; /** Posición en la paleta (estable aunque se filtren jugadores). */ index: number }

/** Color de la serie i: la paleta del tema y, pasada la octava, la misma con línea punteada. */
export function seriesStyle(i: number): { color: string; dash?: string } {
  return { color: `var(--p${(i % 8) + 1})`, dash: i >= 8 ? '6 4' : undefined };
}

/** Varias series sobre los mismos puntos (una por partida): el saldo acumulado de cada jugador. */
export function MultiLineChart({ series, labels, titles, height = 260, onViewChange }: {
  series: ChartSeries[]; labels: string[]; titles: string[]; height?: number; onViewChange?: (view: [number, number] | null) => void;
}) {
  const n = labels.length;
  if (n < 2 || series.length === 0) return null;
  const summary = `Saldo acumulado de ${series.length} jugadores en ${n} partidas. ${series.map(s => `${s.name}: ${formatSigned(s.values[n - 1])}`).join('; ')}.`;
  return (
    <ZoomChart
      lines={series.map(s => ({ id: s.id, name: s.name, values: s.values, ...seriesStyle(s.index) }))}
      labels={labels} titles={titles} summary={summary} height={height} testId="evolution-chart" onViewChange={onViewChange} />
  );
}
