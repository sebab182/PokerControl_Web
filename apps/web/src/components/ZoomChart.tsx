import { formatSigned } from '@pokercontrol/core';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

const LEFT = 46;
const RIGHT = 12;
const TOP = 10;
const BOTTOM = 28;

export interface ZoomLine {
  id: string;
  name: string;
  values: number[];
  /** Color CSS (p. ej. `var(--p1)`). Ignorado con `signed`. */
  color?: string;
  dash?: string;
  /** Una sola línea que se pinta verde si está sobre el cero y roja si está debajo. */
  signed?: boolean;
}

/** Paso "redondo" para los ejes (1, 2, 5 × 10ⁿ). */
function niceStep(range: number): number {
  const raw = range / 4 || 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / pow;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * pow;
}

export const compactNumber = (v: number) =>
  (Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })}k` : v.toLocaleString('es-AR'));

/** Ancho real del contenedor: el gráfico siempre ocupa todo el ancho disponible. */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setW(Math.max(240, Math.round(el.clientWidth)));
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Gráfico de líneas con todos los puntos comprimidos al ancho disponible. Para ver el detalle se acerca: arrastrando
 * sobre la zona que interesa, con pellizco (celular), con Ctrl + rueda, o con los botones; con la barra se recorre lo
 * acercado y «Ver todo» vuelve a la vista completa.
 */
export function ZoomChart({ lines, labels, titles, summary, height = 240, format = formatSigned, formatTick = compactNumber, testId, onViewChange }: {
  lines: ZoomLine[];
  labels: string[];
  /** Texto completo de cada punto (al apuntarlo). */
  titles: string[];
  summary: string;
  height?: number;
  format?: (v: number) => string;
  formatTick?: (v: number) => string;
  testId?: string;
  /** Avisa la zona que se ve (índices fraccionarios) o null si se ve todo. */
  onViewChange?: (view: [number, number] | null) => void;
}) {
  const [ref, W] = useWidth();
  const clipId = useId();
  const n = labels.length;
  const last = n - 1;
  const [view, setView] = useState<[number, number]>([0, Math.max(1, last)]);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pointers = useRef(new Map<number, { x: number }>());
  const gesture = useRef<{ kind: 'select' | 'pinch'; x0: number; moved: boolean; d0?: number; view0?: [number, number]; mid0?: number } | null>(null);

  // Datos nuevos (otro alcance, otro jugador): vuelve a la vista completa.
  const dataKey = `${n}|${lines.map(l => l.id).join(',')}`;
  useEffect(() => { setView([0, Math.max(1, n - 1)]); setHover(null); }, [dataKey]);

  const [a, b] = view;
  const span = b - a;
  const zoomed = n > 2 ? span < last - 1e-6 : false;
  const notify = useRef(onViewChange);
  notify.current = onViewChange;
  useEffect(() => { notify.current?.(zoomed ? [a, b] : null); }, [zoomed, a, b]);
  useEffect(() => () => notify.current?.(null), []);
  const plotW = W - LEFT - RIGHT;
  const plotH = height - TOP - BOTTOM;
  const x = (i: number) => LEFT + ((i - a) / span) * plotW;
  const idxAt = useCallback((px: number) => a + ((px - LEFT) / plotW) * span, [a, plotW, span]);

  const setClamped = useCallback((na: number, nb: number) => {
    const total = Math.max(1, last);
    const s = clamp(nb - na, Math.min(1, total), total);
    const lo = clamp(na, 0, total - s);
    setView([lo, lo + s]);
  }, [last]);

  const zoomAround = useCallback((center: number, factor: number) => {
    const s = clamp((b - a) * factor, 1, Math.max(1, last));
    const t = b - a === 0 ? 0.5 : (center - a) / (b - a);
    setClamped(center - t * s, center + (1 - t) * s);
  }, [a, b, last, setClamped]);

  // Ctrl/⌘ + rueda acerca o aleja sin pisar el desplazamiento normal de la página.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAround(idxAt(e.clientX - rect.left), e.deltaY < 0 ? 0.8 : 1.25);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  if (n < 2 || lines.length === 0) return null;

  // Eje vertical ajustado a lo que se ve: al acercar gana detalle. El cero entra solo en la vista completa.
  const from = Math.max(0, Math.floor(a));
  const to = Math.min(last, Math.ceil(b));
  const vis: number[] = [];
  for (const l of lines) for (let i = from; i <= to; i++) vis.push(l.values[i]);
  const rawMax = zoomed ? Math.max(...vis) : Math.max(0, ...vis);
  const rawMin = zoomed ? Math.min(...vis) : Math.min(0, ...vis);
  const step = niceStep(rawMax - rawMin || Math.abs(rawMax) || 1);
  const max = Math.ceil(rawMax / step) * step;
  const min = Math.floor(rawMin / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  const y = (v: number) => TOP + (max === min ? plotH / 2 : ((max - v) / (max - min)) * plotH);

  const pxPerPoint = plotW / span;
  const labelEvery = Math.max(1, Math.ceil(56 / pxPerPoint));
  const showDots = pxPerPoint >= 14;
  const short = (s: string) => (s.length > 9 ? `${s.slice(0, 8)}…` : s);

  const segmentsOf = (l: ZoomLine) => {
    const out: { x1: number; y1: number; x2: number; y2: number; up: boolean }[] = [];
    for (let i = Math.max(0, from - 1); i < Math.min(last, to + 1); i++) {
      const p = l.values[i];
      const q = l.values[i + 1];
      if ((p > 0 && q < 0) || (p < 0 && q > 0)) {
        const t = p / (p - q);
        const mx = x(i) + (x(i + 1) - x(i)) * t;
        out.push({ x1: x(i), y1: y(p), x2: mx, y2: y(0), up: p > 0 }, { x1: mx, y1: y(0), x2: x(i + 1), y2: y(q), up: q > 0 });
      } else {
        out.push({ x1: x(i), y1: y(p), x2: x(i + 1), y2: y(q), up: p + q >= 0 });
      }
    }
    return out;
  };

  const localX = (e: React.PointerEvent) => e.clientX - (svgRef.current?.getBoundingClientRect().left ?? 0);

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = localX(e);
    pointers.current.set(e.pointerId, { x: px });
    svgRef.current?.setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      const [p1, p2] = [...pointers.current.values()];
      gesture.current = { kind: 'pinch', x0: px, moved: true, d0: Math.max(1, Math.abs(p1.x - p2.x)), view0: [a, b], mid0: idxAt((p1.x + p2.x) / 2) };
      setDrag(null);
    } else if (pointers.current.size === 1) {
      gesture.current = { kind: 'select', x0: clamp(px, LEFT, W - RIGHT), moved: false };
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = localX(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: px });
    const g = gesture.current;
    if (g?.kind === 'pinch' && pointers.current.size >= 2 && g.view0 && g.d0 && g.mid0 !== undefined) {
      const [p1, p2] = [...pointers.current.values()];
      const factor = g.d0 / Math.max(1, Math.abs(p1.x - p2.x));
      const s = clamp((g.view0[1] - g.view0[0]) * factor, 1, Math.max(1, last));
      const t = (g.mid0 - g.view0[0]) / (g.view0[1] - g.view0[0]);
      setClamped(g.mid0 - t * s, g.mid0 + (1 - t) * s);
      return;
    }
    if (g?.kind === 'select' && pointers.current.has(e.pointerId)) {
      if (Math.abs(px - g.x0) > 6) g.moved = true;
      if (g.moved) setDrag({ x0: g.x0, x1: clamp(px, LEFT, W - RIGHT) });
    }
    if (e.pointerType !== 'touch' || g?.kind === 'select') setHover(clamp(Math.round(idxAt(px)), 0, last));
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = localX(e);
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (g?.kind === 'select') {
      if (g.moved && Math.abs(px - g.x0) >= 10) {
        const i0 = idxAt(Math.min(g.x0, clamp(px, LEFT, W - RIGHT)));
        const i1 = idxAt(Math.max(g.x0, clamp(px, LEFT, W - RIGHT)));
        setClamped(i0, Math.max(i1, i0 + 1));
      } else {
        setHover(clamp(Math.round(idxAt(px)), 0, last));
      }
    }
    if (pointers.current.size === 0) gesture.current = null;
    setDrag(null);
  };

  const hoverI = hover !== null && hover >= 0 && hover <= last ? hover : null;
  const zoomIn = () => zoomAround((a + b) / 2, 0.5);
  const zoomOut = () => zoomAround((a + b) / 2, 2);
  const reset = () => setView([0, Math.max(1, last)]);
  const pan = (v: number) => setClamped(v, v + span);
  const readout = hoverI === null ? null : lines.map(l => ({ id: l.id, name: l.name, color: l.signed ? undefined : l.color, v: l.values[hoverI] }));

  return (
    <div className="zoom-chart" ref={ref} data-testid={testId} data-zoomed={zoomed ? 'true' : 'false'}>
      <svg ref={svgRef} width={W} height={height} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={summary} className="zoom-svg"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onPointerLeave={e => { if (e.pointerType !== 'touch') setHover(null); }} onDoubleClick={reset}>
        <defs><clipPath id={clipId}><rect x={LEFT - 7} y={0} width={plotW + 14} height={height - BOTTOM + 2} /></clipPath></defs>
        {ticks.map(t => (
          <g key={t}>
            <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} className={t === 0 ? 'chart-zero' : 'chart-grid'} />
            <text x={LEFT - 6} y={y(t) + 4} textAnchor="end" className="chart-axis">{formatTick(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => {
          const px = x(i);
          if (i % labelEvery !== 0 || px < LEFT - 4 || px > W - RIGHT + 4) return null;
          return <text key={i} x={px} y={height - 8} textAnchor="middle" className="chart-axis">{short(l)}</text>;
        })}
        <g clipPath={`url(#${clipId})`}>
          {lines.map(l => l.signed
            ? (
              <g key={l.id}>
                {segmentsOf(l).map((s, i) => <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} className={s.up ? 'chart-up' : 'chart-down'} />)}
              </g>
            )
            : (
              <polyline key={l.id} fill="none" stroke={l.color} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={l.dash}
                points={l.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />
            ))}
          {lines.map(l => l.values.map((v, i) => {
            const isEnd = i === last;
            if (!showDots && !isEnd) return null;
            if (i < from - 1 || i > to + 1) return null;
            return (
              <circle key={`${l.id}-${i}`} cx={x(i)} cy={y(v)} r={isEnd ? 4.5 : 3}
                className={l.signed ? (v >= 0 ? 'dot-up' : 'dot-down') : undefined} fill={l.signed ? undefined : l.color}>
                <title>{`${l.name} · ${titles[i]}: ${format(v)}`}</title>
              </circle>
            );
          }))}
          {hoverI !== null && (
            <g pointerEvents="none">
              <line x1={x(hoverI)} x2={x(hoverI)} y1={TOP} y2={TOP + plotH} className="chart-cursor" />
              {lines.map(l => (
                <circle key={l.id} cx={x(hoverI)} cy={y(l.values[hoverI])} r={5} fill={l.signed ? (l.values[hoverI] >= 0 ? 'var(--green)' : 'var(--red)') : l.color} stroke="var(--surface)" strokeWidth={2} />
              ))}
            </g>
          )}
          {drag && <rect x={Math.min(drag.x0, drag.x1)} y={TOP} width={Math.abs(drag.x1 - drag.x0)} height={plotH} className="chart-selection" pointerEvents="none" />}
        </g>
      </svg>
      <div className="chart-readout" aria-live="off" data-testid={testId ? `${testId}-readout` : undefined}>
        {readout && hoverI !== null
          ? (
            <>
              <strong>{titles[hoverI]}</strong>
              {readout.map(r => (
                <span key={r.id} className="chart-readout-item">
                  {r.color && <span className="legend-dot" style={{ background: r.color }} aria-hidden="true" />}
                  {lines.length > 1 && `${r.name} `}<b>{format(r.v)}</b>
                </span>
              ))}
            </>
          )
          : <span className="muted">Arrastrá sobre el gráfico para acercar la zona que querés ver en detalle.</span>}
      </div>
      <div className="chart-tools">
        <button type="button" className="chart-btn" onClick={zoomIn} disabled={span <= 1 + 1e-6} aria-label="Acercar">＋</button>
        <button type="button" className="chart-btn" onClick={zoomOut} disabled={!zoomed} aria-label="Alejar">－</button>
        <button type="button" className="chart-btn" onClick={reset} disabled={!zoomed} data-testid={testId ? `${testId}-reset` : undefined}>Ver todo</button>
        {zoomed && (
          <input type="range" className="chart-pan" min={0} max={Math.max(0, last - span)} step={(last - span) / 200 || 1} value={a}
            onChange={e => pan(Number(e.target.value))} aria-label="Desplazar la zona acercada" />
        )}
      </div>
    </div>
  );
}
