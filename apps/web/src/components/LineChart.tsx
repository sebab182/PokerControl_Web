import { formatSigned } from '@pokercontrol/core';
import { ZoomChart } from './ZoomChart';

/** Balance por partida: una línea verde sobre el cero y roja debajo, con todas las partidas al ancho disponible. */
export function LineChart({ data, labels, titles, height = 240, onViewChange }: { data: number[]; labels: string[]; onViewChange?: (view: [number, number] | null) => void; /** Texto completo de cada punto; por defecto, las etiquetas. */ titles?: string[]; height?: number }) {
  if (data.length < 2) return null;
  const summary = `Balance por partida. Último: ${formatSigned(data[data.length - 1])}; máximo ${formatSigned(Math.max(0, ...data))}; mínimo ${formatSigned(Math.min(0, ...data))}.`;
  return (
    <ZoomChart lines={[{ id: 'balance', name: 'Balance', values: data, signed: true }]} labels={labels} titles={titles ?? labels}
      summary={summary} height={height} testId="line-chart" onViewChange={onViewChange} />
  );
}
