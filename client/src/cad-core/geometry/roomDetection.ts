import type { ColumnElement, Point2D, RoomSeparatorElement, WallElement } from '../types';
import { findTouchingColumn } from './wallGeometry';

export interface DetectedRoomResult {
  polygon: Point2D[];
  areaM2: number;
  labelPoint: Point2D;
}

interface RawSegment {
  a: Point2D;
  b: Point2D;
}

const VERTEX_SNAP_TOL = 0.08; // 8cm tolerância para fechar encontros de eixo/face
const DEDUP_TOL = 0.03;

function signedPolygonArea(poly: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    area += poly[i].x * poly[j].y - poly[j].x * poly[i].y;
  }
  return area / 2;
}

export function isPointInPolygon(p: Point2D, poly: Point2D[]): boolean {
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

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Calcula um ponto garantidamente interno ao polígono para posicionar a etiqueta do ambiente,
 * mesmo em cômodos côncavos em L ou em U (evita o texto cair fora do cômodo).
 */
export function computeInteriorLabelPoint(poly: Point2D[]): Point2D {
  if (poly.length === 0) return { x: 0, y: 0 };
  if (poly.length < 3) return poly[0];

  // 1. Tenta o centroide por área (fórmula de centroide real de polígono)
  let cx = 0;
  let cy = 0;
  let a2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    const cross = poly[i].x * poly[j].y - poly[j].x * poly[i].y;
    a2 += cross;
    cx += (poly[i].x + poly[j].x) * cross;
    cy += (poly[i].y + poly[j].y) * cross;
  }
  if (Math.abs(a2) > 1e-5) {
    const centroid = { x: cx / (3 * a2), y: cy / (3 * a2) };
    if (isPointInPolygon(centroid, poly)) {
      return centroid;
    }
  }

  // 2. Polígono côncavo (ex: L ou U) cujo centroide caiu fora: busca em grade pelo ponto mais profundo
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const steps = 16;
  let bestPt = poly[0];
  let bestDist = -1;

  for (let gx = 1; gx < steps; gx++) {
    for (let gy = 1; gy < steps; gy++) {
      const candidate = {
        x: minX + ((maxX - minX) * gx) / steps,
        y: minY + ((maxY - minY) * gy) / steps,
      };
      if (!isPointInPolygon(candidate, poly)) continue;
      let minEdgeDist = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const d = pointToSegmentDist(candidate, poly[i], poly[(i + 1) % poly.length]);
        if (d < minEdgeDist) minEdgeDist = d;
      }
      if (minEdgeDist > bestDist) {
        bestDist = minEdgeDist;
        bestPt = candidate;
      }
    }
  }

  return bestPt;
}

/**
 * Retorna a posição mundial efetiva da etiqueta do ambiente (ponto interno + labelOffset manual).
 */
export function getRoomLabelWorldPos(room: { polygon: Point2D[]; labelOffset?: Point2D }): Point2D {
  const base = computeInteriorLabelPoint(room.polygon);
  return {
    x: base.x + (room.labelOffset?.x ?? 0),
    y: base.y + (room.labelOffset?.y ?? 0),
  };
}

/**
 * Interseção de segmentos (com pequena extensão tolerante nas pontas para fechar encontros T/L).
 */
function intersectSegmentsParam(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
): { t: number; u: number } | null {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-8) return null;

  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;

  const len1 = Math.hypot(rX, rY) || 1;
  const len2 = Math.hypot(sX, sY) || 1;
  const eps1 = VERTEX_SNAP_TOL / len1;
  const eps2 = VERTEX_SNAP_TOL / len2;

  if (t >= -eps1 && t <= 1 + eps1 && u >= -eps2 && u <= 1 + eps2) {
    return {
      t: Math.max(0, Math.min(1, t)),
      u: Math.max(0, Math.min(1, u)),
    };
  }
  return null;
}

/**
 * Detecta o menor contorno fechado (polígono real, inclusive em L, U, T ou chanfrado)
 * ao redor de `clickPoint` usando grafo planar de paredes + separadores de ambiente.
 */
export function detectClosedRoomPlanar(
  clickPoint: Point2D,
  walls: WallElement[],
  separators: RoomSeparatorElement[] = [],
  columns: ColumnElement[] = []
): DetectedRoomResult | null {
  const segments: RawSegment[] = [];
  for (const w of walls) {
    if (Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) > 0.05) {
      segments.push({ a: { ...w.start }, b: { ...w.end } });
      // Se uma extremidade da parede encosta em um pilar (ex: face de pilar de canto),
      // prolonga um trecho virtual até o centro do pilar para fechar o contorno do ambiente!
      if (columns.length > 0) {
        const startCol = findTouchingColumn(w.start, columns, 0.06);
        if (startCol && Math.hypot(w.start.x - startCol.position.x, w.start.y - startCol.position.y) > 0.01) {
          segments.push({ a: { ...w.start }, b: { ...startCol.position } });
        }
        const endCol = findTouchingColumn(w.end, columns, 0.06);
        if (endCol && Math.hypot(w.end.x - endCol.position.x, w.end.y - endCol.position.y) > 0.01) {
          segments.push({ a: { ...w.end }, b: { ...endCol.position } });
        }
      }
    }
  }
  for (const sep of separators) {
    if (Math.hypot(sep.end.x - sep.start.x, sep.end.y - sep.start.y) > 0.05) {
      segments.push({ a: { ...sep.start }, b: { ...sep.end } });
    }
  }

  if (segments.length < 3) return null;

  // 1. Coleta todos os parâmetros de divisão (0, 1 e interseções T / cruzamentos)
  const splitParams: number[][] = segments.map(() => [0, 1]);

  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const hit = intersectSegmentsParam(segments[i].a, segments[i].b, segments[j].a, segments[j].b);
      if (hit) {
        splitParams[i].push(hit.t);
        splitParams[j].push(hit.u);
      } else {
        // Também trata segmentos colineares sobrepostos: projeta extremidades próximas
        const checkProj = (pt: Point2D, segIdx: number) => {
          const s = segments[segIdx];
          const dx = s.b.x - s.a.x;
          const dy = s.b.y - s.a.y;
          const l2 = dx * dx + dy * dy;
          if (l2 < 1e-6) return;
          const t = ((pt.x - s.a.x) * dx + (pt.y - s.a.y) * dy) / l2;
          if (t > 0.01 && t < 0.99) {
            const px = s.a.x + t * dx;
            const py = s.a.y + t * dy;
            if (Math.hypot(pt.x - px, pt.y - py) <= VERTEX_SNAP_TOL) {
              splitParams[segIdx].push(t);
            }
          }
        };
        checkProj(segments[i].a, j);
        checkProj(segments[i].b, j);
        checkProj(segments[j].a, i);
        checkProj(segments[j].b, i);
      }
    }
  }

  // 2. Constrói vértices unificados por proximidade e arestas elementares não-sobrepostas
  const vertices: Point2D[] = [];
  const getVertexId = (p: Point2D): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (Math.hypot(vertices[i].x - p.x, vertices[i].y - p.y) <= DEDUP_TOL) {
        return i;
      }
    }
    vertices.push({ x: p.x, y: p.y });
    return vertices.length - 1;
  };

  const edgeSet = new Set<string>();
  const adj = new Map<number, Set<number>>();

  const addUndirectedEdge = (u: number, v: number) => {
    if (u === v) return;
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    if (!adj.has(u)) adj.set(u, new Set());
    if (!adj.has(v)) adj.set(v, new Set());
    adj.get(u)!.add(v);
    adj.get(v)!.add(u);
  };

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const params = splitParams[i].sort((a, b) => a - b);
    const deduped: number[] = [params[0]];
    for (let k = 1; k < params.length; k++) {
      if (params[k] - deduped[deduped.length - 1] > 1e-4) {
        deduped.push(params[k]);
      }
    }

    for (let k = 0; k < deduped.length - 1; k++) {
      const t0 = deduped[k];
      const t1 = deduped[k + 1];
      const p0 = { x: s.a.x + (s.b.x - s.a.x) * t0, y: s.a.y + (s.b.y - s.a.y) * t0 };
      const p1 = { x: s.a.x + (s.b.x - s.a.x) * t1, y: s.a.y + (s.b.y - s.a.y) * t1 };
      if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 0.02) continue;
      addUndirectedEdge(getVertexId(p0), getVertexId(p1));
    }
  }

  // 3. Remove ramos abertos (grau < 2) iterativamente
  let changed = true;
  while (changed) {
    changed = false;
    for (const [v, nbrs] of adj.entries()) {
      if (nbrs.size < 2) {
        for (const nb of nbrs) {
          adj.get(nb)?.delete(v);
        }
        adj.delete(v);
        changed = true;
      }
    }
  }

  if (adj.size < 3) return null;

  // 4. Ordena vizinhos de saída em sentido anti-horário por ângulo
  const sortedNeighbors = new Map<number, number[]>();
  for (const [v, nbrs] of adj.entries()) {
    const vp = vertices[v];
    const list = Array.from(nbrs).sort((a, b) => {
      const angA = Math.atan2(vertices[a].y - vp.y, vertices[a].x - vp.x);
      const angB = Math.atan2(vertices[b].y - vp.y, vertices[b].x - vp.x);
      return angA - angB;
    });
    sortedNeighbors.set(v, list);
  }

  // 5. Percorre todas as faces elementares via half-edges (curva máxima à esquerda -> faces internas CCW)
  const visitedHalfEdges = new Set<string>();
  let bestPoly: Point2D[] | null = null;
  let bestArea = Infinity;

  for (const [u, nbrs] of sortedNeighbors.entries()) {
    for (const v of nbrs) {
      const startKey = `${u}->${v}`;
      if (visitedHalfEdges.has(startKey)) continue;

      const cycleVertices: number[] = [];
      let currU = u;
      let currV = v;
      let guard = 0;
      let closed = false;

      while (guard < 300) {
        guard++;
        const heKey = `${currU}->${currV}`;
        if (visitedHalfEdges.has(heKey)) {
          if (heKey === startKey) closed = true;
          break;
        }
        visitedHalfEdges.add(heKey);
        cycleVertices.push(currU);

        const outList = sortedNeighbors.get(currV);
        if (!outList || outList.length < 2) break;

        // Encontra a aresta reversa (currV -> currU) e pega a anterior na ordem CCW (= curva mais fechada à esquerda)
        const backIdx = outList.indexOf(currU);
        if (backIdx === -1) break;
        const nextIdx = (backIdx - 1 + outList.length) % outList.length;
        const nextW = outList[nextIdx];

        currU = currV;
        currV = nextW;
      }

      if (!closed || cycleVertices.length < 3) continue;

      const poly = cycleVertices.map((idx) => vertices[idx]);
      const area = signedPolygonArea(poly);

      // Face interna fechada possui área positiva (a fronteira externa infinita tem área negativa)
      if (area > 0.12 && area < bestArea && isPointInPolygon(clickPoint, poly)) {
        bestArea = area;
        bestPoly = poly;
      }
    }
  }

  if (!bestPoly) return null;

  // Simplifica vértices colineares redundantes (gerados por divisões de separadores ou paredes contínuas)
  const simplified: Point2D[] = [];
  const n = bestPoly.length;
  for (let i = 0; i < n; i++) {
    const prev = bestPoly[(i - 1 + n) % n];
    const curr = bestPoly[i];
    const next = bestPoly[(i + 1) % n];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1e-4 || len2 < 1e-4) continue;
    const cross = Math.abs((dx1 * dy2 - dy1 * dx2) / (len1 * len2));
    if (cross > 0.015) {
      simplified.push(curr);
    }
  }

  const finalPoly = simplified.length >= 3 ? simplified : bestPoly;
  const finalArea = Math.abs(signedPolygonArea(finalPoly));
  return {
    polygon: finalPoly,
    areaM2: Number(finalArea.toFixed(2)),
    labelPoint: computeInteriorLabelPoint(finalPoly),
  };
}
