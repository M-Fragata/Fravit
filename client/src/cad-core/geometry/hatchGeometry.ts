import type { HatchPattern, Point2D } from '../types';

export interface HatchSegment2D {
  a: Point2D;
  b: Point2D;
}

function pointInPolygon(p: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Gera segmentos de linhas paralelas no ângulo `angleDeg` recortados exatamente ao interior
 * de um polígono 2D (funciona com polígonos convexos e côncavos em L/U!).
 */
function clipParallelFamilyToPolygon(
  polygon: Point2D[],
  angleDeg: number,
  spacing: number,
  maxSegments: number,
  out: HatchSegment2D[]
) {
  const rad = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const nx = -uy;
  const ny = ux;

  let nMin = Infinity;
  let nMax = -Infinity;
  for (const p of polygon) {
    const nv = p.x * nx + p.y * ny;
    if (nv < nMin) nMin = nv;
    if (nv > nMax) nMax = nv;
  }
  if (!Number.isFinite(nMin) || !Number.isFinite(nMax)) return;

  const spanN = nMax - nMin;
  // Adapta o espaçamento se o polígono for gigantesco para evitar excesso de segmentos
  const effSpacing = Math.max(spacing, spanN / Math.max(20, Math.floor(maxSegments * 0.6)));
  const startN = Math.floor(nMin / effSpacing) * effSpacing + effSpacing * 0.5;

  for (let n = startN; n < nMax && out.length < maxSegments; n += effSpacing) {
    const uHits: number[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i];
      const b = polygon[(i + 1) % polygon.length];
      const na = a.x * nx + a.y * ny;
      const nb = b.x * nx + b.y * ny;
      if ((na <= n && nb > n) || (nb <= n && na > n)) {
        const t = (n - na) / (nb - na);
        const ix = a.x + (b.x - a.x) * t;
        const iy = a.y + (b.y - a.y) * t;
        uHits.push(ix * ux + iy * uy);
      }
    }
    if (uHits.length < 2) continue;
    uHits.sort((a, b) => a - b);
    for (let k = 0; k + 1 < uHits.length && out.length < maxSegments; k += 2) {
      const u0 = uHits[k];
      const u1 = uHits[k + 1];
      if (u1 - u0 < 0.02) continue;
      out.push({
        a: { x: ux * u0 + nx * n, y: uy * u0 + ny * n },
        b: { x: ux * u1 + nx * n, y: uy * u1 + ny * n },
      });
    }
  }
}

/**
 * Gera segmentos vetoriais reais em coordenadas de mundo (metros) para qualquer padrão de hachura,
 * prontos para renderização 1:1 tanto em SVG (Prancha) quanto em jsPDF (PDF Vetorial).
 */
export function generateClippedHatchSegments(
  polygon: Point2D[],
  pattern: HatchPattern,
  spacingMeters = 0.45,
  maxSegments = 360
): HatchSegment2D[] {
  if (!polygon || polygon.length < 3 || pattern === 'none' || pattern === 'solid') {
    return [];
  }

  const out: HatchSegment2D[] = [];
  const step = Math.max(0.18, spacingMeters || 0.45);

  if (pattern === 'ceramic45') {
    const halfMax = Math.floor(maxSegments / 2);
    clipParallelFamilyToPolygon(polygon, 45, step, halfMax, out);
    clipParallelFamilyToPolygon(polygon, 135, step, maxSegments, out);
    return out;
  }

  if (pattern === 'ceramic90') {
    const halfMax = Math.floor(maxSegments / 2);
    clipParallelFamilyToPolygon(polygon, 0, step, halfMax, out);
    clipParallelFamilyToPolygon(polygon, 90, step, maxSegments, out);
    return out;
  }

  if (pattern === 'diagonal') {
    clipParallelFamilyToPolygon(polygon, 45, step, maxSegments, out);
    return out;
  }

  // Padrões pontuais (Grama e Concreto): gera símbolos vetoriais leves apenas no interior do polígono
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const areaApprox = Math.max(0.5, (maxX - minX) * (maxY - minY));
  const targetSymbols = Math.floor(maxSegments / 3);
  const minCell = Math.sqrt(areaApprox / Math.max(10, targetSymbols));

  if (pattern === 'grass') {
    const gStep = Math.max(0.85, step * 1.6, minCell);
    const tuftH = Math.min(0.22, gStep * 0.22);
    const tuftW = tuftH * 0.85;
    for (let x = Math.floor(minX / gStep) * gStep + gStep * 0.35; x < maxX && out.length + 3 <= maxSegments; x += gStep) {
      for (let y = Math.floor(minY / gStep) * gStep + gStep * 0.35; y < maxY && out.length + 3 <= maxSegments; y += gStep) {
        const jitter = ((Math.abs(Math.round(x * 11 + y * 17)) % 5) - 2) * (gStep * 0.08);
        const cx = x + jitter;
        const cy = y - jitter * 0.6;
        if (!pointInPolygon({ x: cx, y: cy }, polygon)) continue;
        // Tufo arquitetônico de 3 hastes
        out.push(
          { a: { x: cx - tuftW, y: cy }, b: { x: cx - tuftW * 0.45, y: cy + tuftH * 0.85 } },
          { a: { x: cx, y: cy }, b: { x: cx, y: cy + tuftH } },
          { a: { x: cx + tuftW, y: cy }, b: { x: cx + tuftW * 0.45, y: cy + tuftH * 0.85 } }
        );
      }
    }
    return out;
  }

  if (pattern === 'concrete') {
    const cStep = Math.max(0.75, step * 1.4, minCell);
    const sz = Math.min(0.14, cStep * 0.16);
    let idx = 0;
    for (let x = Math.floor(minX / cStep) * cStep + cStep * 0.4; x < maxX && out.length + 3 <= maxSegments; x += cStep) {
      for (let y = Math.floor(minY / cStep) * cStep + cStep * 0.4; y < maxY && out.length + 3 <= maxSegments; y += cStep) {
        idx++;
        const cx = x + ((idx % 3) - 1) * (cStep * 0.1);
        const cy = y + (((idx * 2) % 3) - 1) * (cStep * 0.1);
        if (!pointInPolygon({ x: cx, y: cy }, polygon)) continue;
        if (idx % 2 === 0) {
          // Pequeno agregado triangular de concreto
          const p1 = { x: cx - sz, y: cy - sz * 0.6 };
          const p2 = { x: cx + sz, y: cy - sz * 0.6 };
          const p3 = { x: cx, y: cy + sz };
          out.push({ a: p1, b: p2 }, { a: p2, b: p3 }, { a: p3, b: p1 });
        } else {
          // Pequeno traço de areia/brita
          out.push({ a: { x: cx - sz * 0.5, y: cy }, b: { x: cx + sz * 0.5, y: cy + sz * 0.3 } });
        }
      }
    }
    return out;
  }

  return out;
}
