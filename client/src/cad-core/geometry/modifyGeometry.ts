import type { DoorElement, Point2D, WallElement, WindowElement } from '../types';

export interface Segment2D {
  start: Point2D;
  end: Point2D;
}

const EPS = 1e-6;

export function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Interseção entre duas retas infinitas definidas por (a1->a2) e (b1->b2).
 * Retorna null se forem paralelas / colineares.
 */
export function intersectInfiniteLines(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D
): { point: Point2D; t: number; u: number } | null {
  const dax = a2.x - a1.x;
  const day = a2.y - a1.y;
  const dbx = b2.x - b1.x;
  const dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-7) return null;

  const qpx = b1.x - a1.x;
  const qpy = b1.y - a1.y;
  const t = (qpx * dby - qpy * dbx) / denom;
  const u = (qpx * day - qpy * dax) / denom;
  return {
    point: { x: a1.x + t * dax, y: a1.y + t * day },
    t,
    u,
  };
}

/**
 * Projeta um ponto P sobre o eixo infinito da reta (a->b), retornando o parâmetro t (0 em a, 1 em b)
 * e o ponto projetado.
 */
export function projectPointOnLine(
  p: Point2D,
  a: Point2D,
  b: Point2D
): { t: number; point: Point2D; dist: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-10) {
    return { t: 0, point: { ...a }, dist: dist2D(p, a) };
  }
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  const point = { x: a.x + t * dx, y: a.y + t * dy };
  return { t, point, dist: dist2D(p, point) };
}

/**
 * Aparar / Estender Canto (Revit Trim/Extend to Corner - TR):
 * Recebe dois segmentos e os pontos clicados pelo usuário (indicando o lado que deseja MANTER).
 * Calcula a interseção das duas retas e ajusta start ou end de cada segmento para encontrar exatamente no canto.
 */
export function trimExtendSegments(
  seg1: Segment2D,
  pick1: Point2D,
  seg2: Segment2D,
  pick2: Point2D
): { seg1: Segment2D; seg2: Segment2D; corner: Point2D } | null {
  const inter = intersectInfiniteLines(seg1.start, seg1.end, seg2.start, seg2.end);
  if (!inter) return null;

  const adjustOne = (seg: Segment2D, pick: Point2D, tInter: number): Segment2D | null => {
    const projPick = projectPointOnLine(pick, seg.start, seg.end);
    const tPick = projPick.t;

    // Caso 1: interseção está além da ponta end (tInter >= 1) -> estender end até o canto
    if (tInter >= 1 - 1e-4) {
      return { start: { ...seg.start }, end: { ...inter.point } };
    }
    // Caso 2: interseção está antes da ponta start (tInter <= 0) -> estender start até o canto
    if (tInter <= 1e-4) {
      return { start: { ...inter.point }, end: { ...seg.end } };
    }
    // Caso 3: interseção corta no meio do segmento (0 < tInter < 1) -> mantém o lado do clique (tPick)
    if (tPick >= tInter) {
      // Manter trecho [inter -> end]
      if (dist2D(inter.point, seg.end) < 0.05) return null;
      return { start: { ...inter.point }, end: { ...seg.end } };
    } else {
      // Manter trecho [start -> inter]
      if (dist2D(seg.start, inter.point) < 0.05) return null;
      return { start: { ...seg.start }, end: { ...inter.point } };
    }
  };

  const next1 = adjustOne(seg1, pick1, inter.t);
  const next2 = adjustOne(seg2, pick2, inter.u);
  if (!next1 || !next2) return null;
  return { seg1: next1, seg2: next2, corner: inter.point };
}

/**
 * Dividir Parede (Revit Split Element - SL):
 * Divide uma parede no ponto projetado sobre seu eixo, preservando 100% das portas e janelas hospedadas
 * com recálculo exato de wallId e offsetRatio em cada segmento resultante.
 */
export function splitWallAtPoint(
  wall: WallElement,
  splitPoint: Point2D,
  doors: DoorElement[],
  windows: WindowElement[],
  newWallIdB: string
): {
  wallA: WallElement;
  wallB: WallElement;
  splitPoint: Point2D;
  ratio: number;
  updatedDoors: DoorElement[];
  updatedWindows: WindowElement[];
} | null {
  const len = dist2D(wall.start, wall.end);
  if (len < 0.3) return null;

  const proj = projectPointOnLine(splitPoint, wall.start, wall.end);
  const minMargin = Math.min(0.15 / len, 0.2);
  if (proj.t <= minMargin || proj.t >= 1 - minMargin) return null;

  const t = proj.t;
  const pt = proj.point;

  const wallA: WallElement = {
    ...wall,
    end: { ...pt },
  };
  const wallB: WallElement = {
    ...wall,
    id: newWallIdB,
    start: { ...pt },
    end: { ...wall.end },
  };

  const remapRatio = (ratio: number): { wallId: string; offsetRatio: number } => {
    if (ratio <= t) {
      const rA = Math.max(0.02, Math.min(0.98, ratio / t));
      return { wallId: wallA.id, offsetRatio: rA };
    }
    const rB = Math.max(0.02, Math.min(0.98, (ratio - t) / (1 - t)));
    return { wallId: wallB.id, offsetRatio: rB };
  };

  const updatedDoors = doors.map((d) => {
    if (d.wallId !== wall.id) return d;
    const mapped = remapRatio(d.offsetRatio);
    return { ...d, wallId: mapped.wallId, offsetRatio: mapped.offsetRatio };
  });

  const updatedWindows = windows.map((w) => {
    if (w.wallId !== wall.id) return w;
    const mapped = remapRatio(w.offsetRatio);
    return { ...w, wallId: mapped.wallId, offsetRatio: mapped.offsetRatio };
  });

  return { wallA, wallB, splitPoint: pt, ratio: t, updatedDoors, updatedWindows };
}

/**
 * Deslocar segmento paralelamente (Revit Offset - OF) à distância exata para o lado de sidePoint.
 */
export function computeOffsetSegment(
  start: Point2D,
  end: Point2D,
  distance: number,
  sidePoint: Point2D
): Segment2D | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < EPS || Math.abs(distance) < EPS) return null;

  const nx = -dy / len;
  const ny = dx / len;
  const cross = (sidePoint.x - start.x) * nx + (sidePoint.y - start.y) * ny;
  const sign = cross >= 0 ? 1 : -1;
  const ox = nx * distance * sign;
  const oy = ny * distance * sign;

  return {
    start: { x: start.x + ox, y: start.y + oy },
    end: { x: end.x + ox, y: end.y + oy },
  };
}

/**
 * Deslocar polígono fechado para fora (+distance) ou para dentro (-distance)
 * usando interseção das arestas deslocadas (Offset exato de polígono).
 */
export function computeOffsetPolygon(
  polygon: Point2D[],
  distance: number,
  outward: boolean
): Point2D[] | null {
  const n = polygon.length;
  if (n < 3 || Math.abs(distance) < EPS) return null;

  // Área assinada para descobrir orientação (CCW > 0, CW < 0)
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    area2 += a.x * b.y - b.x * a.y;
  }
  const ccwSign = area2 >= 0 ? 1 : -1;
  // Para polígono CCW, normal à direita (dy, -dx) aponta para FORA
  const dirSign = (outward ? 1 : -1) * ccwSign;

  const shiftedEdges: Segment2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < EPS) return null;
    const nx = (dy / len) * dirSign;
    const ny = (-dx / len) * dirSign;
    shiftedEdges.push({
      start: { x: a.x + nx * distance, y: a.y + ny * distance },
      end: { x: b.x + nx * distance, y: b.y + ny * distance },
    });
  }

  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const prev = shiftedEdges[(i - 1 + n) % n];
    const curr = shiftedEdges[i];
    const inter = intersectInfiniteLines(prev.start, prev.end, curr.start, curr.end);
    if (inter) {
      out.push(inter.point);
    } else {
      out.push({ ...curr.start });
    }
  }
  return out;
}

/**
 * Calcula vetor perpendicular (dx, dy) que alinha `targetPoint` até a reta infinita (refStart -> refEnd).
 * Usado pela ferramenta Alinhar (AL).
 */
export function computeAlignDelta(
  refStart: Point2D,
  refEnd: Point2D,
  targetPoint: Point2D
): Point2D {
  const proj = projectPointOnLine(targetPoint, refStart, refEnd);
  return {
    x: proj.point.x - targetPoint.x,
    y: proj.point.y - targetPoint.y,
  };
}

/**
 * Calcula os (count - 1) vetores de deslocamento de uma Matriz Linear (Revit Array - AR).
 * - mode === 'second': targetPt é a posição do 2º elemento (passos = 1*v, 2*v, ..., (count-1)*v)
 * - mode === 'last': targetPt é a posição do ÚLTIMO elemento (passos = (k/(count-1))*v)
 */
export function computeLinearArrayDeltas(
  basePt: Point2D,
  targetPt: Point2D,
  count: number,
  mode: 'second' | 'last'
): Point2D[] {
  const safeCount = Math.max(2, Math.min(50, Math.round(count)));
  const dx = targetPt.x - basePt.x;
  const dy = targetPt.y - basePt.y;
  const stepX = mode === 'last' ? dx / (safeCount - 1) : dx;
  const stepY = mode === 'last' ? dy / (safeCount - 1) : dy;

  const deltas: Point2D[] = [];
  for (let i = 1; i < safeCount; i++) {
    deltas.push({ x: stepX * i, y: stepY * i });
  }
  return deltas;
}

/**
 * Arrasta uma aresta inteira de um polígono/caminho paralelamente à sua normal.
 * Preserva perpendicularidade das arestas vizinhas quando o arraste é feito pelo meio da aresta.
 */
export function dragPolygonEdge(
  originalPoints: Point2D[],
  edgeIndex: number,
  rawDelta: Point2D,
  closed: boolean
): Point2D[] {
  const n = originalPoints.length;
  if (n < 2) return originalPoints.map((p) => ({ ...p }));
  const iA = edgeIndex;
  const iB = closed ? (edgeIndex + 1) % n : edgeIndex + 1;
  if (iA < 0 || iA >= n || iB < 0 || iB >= n) return originalPoints.map((p) => ({ ...p }));

  const a = originalPoints[iA];
  const b = originalPoints[iB];
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const len = Math.hypot(ex, ey);
  if (len < EPS) return originalPoints.map((p) => ({ ...p }));

  // Normal da aresta — projeta rawDelta na normal para deslizar a aresta paralelamente
  const nx = -ey / len;
  const ny = ex / len;
  const signedDist = rawDelta.x * nx + rawDelta.y * ny;
  const ox = nx * signedDist;
  const oy = ny * signedDist;

  return originalPoints.map((p, idx) =>
    idx === iA || idx === iB ? { x: p.x + ox, y: p.y + oy } : { ...p }
  );
}

/**
 * Insere um novo vértice logo após `edgeIndex` (entre edgeIndex e edgeIndex+1).
 */
export function insertPolygonVertex(
  points: Point2D[],
  edgeIndex: number,
  point: Point2D
): Point2D[] {
  const next = points.map((p) => ({ ...p }));
  const insertAt = Math.max(0, Math.min(next.length, edgeIndex + 1));
  next.splice(insertAt, 0, { ...point });
  return next;
}

/**
 * Remove um vértice respeitando o mínimo geométrico (3 para polígono fechado, 2 para caminho aberto).
 */
export function removePolygonVertex(
  points: Point2D[],
  vertexIndex: number,
  closed: boolean
): Point2D[] | null {
  const minPts = closed ? 3 : 2;
  if (points.length <= minPts) return null;
  if (vertexIndex < 0 || vertexIndex >= points.length) return null;
  return points.filter((_, idx) => idx !== vertexIndex).map((p) => ({ ...p }));
}
