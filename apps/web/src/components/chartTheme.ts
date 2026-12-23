/** Colores de los gráficos: en pantalla salen de las variables del tema; en la imagen para compartir son fijos (fondo claro). */
export interface ChartTheme {
  bg: string; text: string; muted: string; grid: string; green: string; red: string; palette: string[]; font: string;
}

export const CSS_THEME: ChartTheme = {
  bg: 'var(--surface)', text: 'var(--text)', muted: 'var(--text-muted)', grid: 'var(--border)', green: 'var(--green)', red: 'var(--red)',
  palette: [1, 2, 3, 4, 5, 6, 7, 8].map(i => `var(--p${i})`), font: 'inherit',
};

export const IMAGE_THEME: ChartTheme = {
  bg: '#FFFFFF', text: '#1A1D21', muted: '#5B6472', grid: '#E3E6EA', green: '#15803D', red: '#B91C1C',
  palette: ['#2563EB', '#DC2626', '#15803D', '#B45309', '#7C3AED', '#0E7490', '#DB2777', '#4D7C0F'],
  font: 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
};

export const paletteColor = (t: ChartTheme, i: number) => t.palette[i % t.palette.length];

/** Paso "redondo" para los ejes (1, 2, 5 × 10ⁿ). */
export function niceStep(range: number): number {
  const raw = range / 4 || 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / pow;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * pow;
}
