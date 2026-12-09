import type { Point2D, WallElement, DoorElement, WindowElement, ColumnElement } from '../types';
import { distance } from '../snaps/snapEngine';

export interface WallSubSegment {
  start: Point2D;
  end: Point2D;
  length: number;
}

export interface WallOpening {
  id: string;
  type: 'door' | 'window';
  centerRatio: number; // 0.0 a 1.0 ao longo do comprimento da parede
  width: number;
  height: number;
  sillHeight: number;
  startRatio: number;
  endRatio: number;
  element: DoorElement | WindowElement;
}

// 1. Calcular Vãos de Portas e Janelas ao longo de uma Parede
export function getWallOpenings(
  wall: WallElement,
  doors: DoorElement[],
  windows: WindowElement[]
): WallOpening[] {
  const wallLen = distance(wall.start, wall.end);
  if (wallLen < 0.1) return [];

  const openings: WallOpening[] = [];

  // Portas hospedadas nesta parede
  doors
    .filter((d) => d.wallId === wall.id)
    .forEach((door) => {
      const halfWidthRatio = (door.width / 2) / wallLen;
      const startRatio = Math.max(0, door.offsetRatio - halfWidthRatio);
      const endRatio = Math.min(1, door.offsetRatio + halfWidthRatio);

      openings.push({
        id: door.id,
        type: 'door',
        centerRatio: door.offsetRatio,
        width: door.width,
        height: door.height,
        sillHeight: 0,
        startRatio,
        endRatio,
        element: door,
      });
    });

  // Janelas hospedadas nesta parede
  windows
    .filter((w) => w.wallId === wall.id)
    .forEach((win) => {
      const halfWidthRatio = (win.width / 2) / wallLen;
      const startRatio = Math.max(0, win.offsetRatio - halfWidthRatio);
      const endRatio = Math.min(1, win.offsetRatio + halfWidthRatio);

      openings.push({
        id: win.id,
        type: 'window',
        centerRatio: win.offsetRatio,
        width: win.width,
        height: win.height,
        sillHeight: win.sillHeight,
        startRatio,
        endRatio,
        element: win,
      });
    });

  // Ordenar vãos pelo início ao longo da parede
  openings.sort((a, b) => a.startRatio - b.startRatio);
  return openings;
}

// 2. Fatiar a Parede em Sub-segmentos Sólidos (deixando os vãos abertos)
export function getSolidWallSegments(wall: WallElement, openings: WallOpening[]): WallSubSegment[] {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const wallLen = Math.sqrt(dx * dx + dy * dy);

  if (openings.length === 0) {
    return [{ start: wall.start, end: wall.end, length: wallLen }];
  }

  const segments: WallSubSegment[] = [];
  let currentRatio = 0.0;

  for (const op of openings) {
    if (op.startRatio > currentRatio) {
      const segStart: Point2D = {
        x: wall.start.x + dx * currentRatio,
        y: wall.start.y + dy * currentRatio,
      };
      const segEnd: Point2D = {
        x: wall.start.x + dx * op.startRatio,
        y: wall.start.y + dy * op.startRatio,
      };
      const segLen = distance(segStart, segEnd);
      if (segLen > 0.02) {
        segments.push({ start: segStart, end: segEnd, length: segLen });
      }
    }
    currentRatio = Math.max(currentRatio, op.endRatio);
  }

  // Segmento final após o último vão
  if (currentRatio < 1.0) {
    const segStart: Point2D = {
      x: wall.start.x + dx * currentRatio,
      y: wall.start.y + dy * currentRatio,
    };
    const segEnd: Point2D = {
      x: wall.start.x + dx * 1.0,
      y: wall.start.y + dy * 1.0,
    };
    const segLen = distance(segStart, segEnd);
    if (segLen > 0.02) {
      segments.push({ start: segStart, end: segEnd, length: segLen });
    }
  }

  return segments;
}

// 3. Projeção de Ponto na Parede (para posicionar portas e janelas com o mouse)
export function projectPointOntoWall(
  point: Point2D,
  wall: WallElement
): { projectedPoint: Point2D; ratio: number; distToWall: number } {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const lenSq = dx * dx + dy * dy;

  if (lenSq < 0.0001) {
    return { projectedPoint: wall.start, ratio: 0.5, distToWall: distance(point, wall.start) };
  }

  let t = ((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / lenSq;
  t = Math.max(0.05, Math.min(0.95, t)); // Mantém margem mínima das pontas da parede

  const projectedPoint: Point2D = {
    x: wall.start.x + t * dx,
    y: wall.start.y + t * dy,
  };

  const distToWall = distance(point, projectedPoint);
  return { projectedPoint, ratio: t, distToWall };
}

// 4. Encontrar Parede Hospedeira mais próxima do cursor
export function findNearestHostWall(
  point: Point2D,
  walls: WallElement[],
  thresholdMeters: number = 0.5
): { wall: WallElement; ratio: number; projectedPoint: Point2D } | null {
  let closestWall: WallElement | null = null;
  let minDistance = thresholdMeters;
  let bestRatio = 0.5;
  let bestPoint: Point2D = { x: 0, y: 0 };

  for (const wall of walls) {
    const proj = projectPointOntoWall(point, wall);
    if (proj.distToWall < minDistance) {
      minDistance = proj.distToWall;
      closestWall = wall;
      bestRatio = proj.ratio;
      bestPoint = proj.projectedPoint;
    }
  }

  if (closestWall) {
    return { wall: closestWall, ratio: bestRatio, projectedPoint: bestPoint };
  }
  return null;
}

/**
 * Resolve a parede hospedeira e o `offsetRatio` ao deslizar uma porta ou janela.
 * - Mantém na parede atual enquanto o mouse estiver próximo a ela (<= 0.45m).
 * - Se o usuário arrastar diretamente sobre outra parede do mesmo nível que comporte o vão, re-hospeda nela!
 */
export function resolveApertureSlideTarget(
  aperture: { wallId: string; width: number; levelId: string },
  targetPoint: Point2D,
  walls: WallElement[]
): { wall: WallElement; offsetRatio: number; centerPoint: Point2D; rehosted: boolean } | null {
  const sameLevelWalls = walls.filter((w) => w.levelId === aperture.levelId);
  const currentHost = sameLevelWalls.find((w) => w.id === aperture.wallId) || walls.find((w) => w.id === aperture.wallId);

  const projectClamped = (wall: WallElement) => {
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const len = Math.hypot(dx, dy);
    if (len < Math.max(0.2, aperture.width + 0.04)) return null;
    const rawT = ((targetPoint.x - wall.start.x) * dx + (targetPoint.y - wall.start.y) * dy) / (len * len);
    const halfW = aperture.width / 2 / len;
    const clampedRatio = Math.max(halfW, Math.min(1 - halfW, rawT));
    const clampedPt = { x: wall.start.x + dx * clampedRatio, y: wall.start.y + dy * clampedRatio };
    const distToSeg = distance(targetPoint, clampedPt);
    return { wall, offsetRatio: clampedRatio, centerPoint: clampedPt, dist: distToSeg, rawT };
  };

  const curProj = currentHost ? projectClamped(currentHost) : null;
  // Se ainda estiver perto da parede hospedeira atual, desliza suavemente nela sem pular por acidente
  if (curProj && curProj.dist <= 0.45) {
    return {
      wall: curProj.wall,
      offsetRatio: curProj.offsetRatio,
      centerPoint: curProj.centerPoint,
      rehosted: false,
    };
  }

  // Caso contrário, procura outra parede do mesmo nível sob o cursor para re-hospedar
  let bestOther: ReturnType<typeof projectClamped> = null;
  for (const w of sameLevelWalls) {
    if (currentHost && w.id === currentHost.id) continue;
    const cand = projectClamped(w);
    if (!cand) continue;
    if (cand.dist <= 0.35 && (!bestOther || cand.dist < bestOther.dist)) {
      bestOther = cand;
    }
  }

  if (bestOther) {
    return {
      wall: bestOther.wall,
      offsetRatio: bestOther.offsetRatio,
      centerPoint: bestOther.centerPoint,
      rehosted: true,
    };
  }

  if (curProj) {
    return {
      wall: curProj.wall,
      offsetRatio: curProj.offsetRatio,
      centerPoint: curProj.centerPoint,
      rehosted: false,
    };
  }

  return null;
}

// 5. Cálculo de Área em m² de Polígonos (Shoelace Formula / Fórmula de Gauss)
export function computePolygonArea(vertices: Point2D[]): number {
  if (vertices.length < 3) return 0;

  let area = 0;
  for (let i = 0; i < vertices.length; i++) {
    const j = (i + 1) % vertices.length;
    area += vertices[i].x * vertices[j].y;
    area -= vertices[j].x * vertices[i].y;
  }
  return Math.abs(area) / 2;
}

// 6. Cálculo de Escada pela Fórmula de Blondel (2E + P = 63 a 64 cm)
export function computeStairParameters(totalRise: number = 2.80, desiredTreadDepth: number = 0.28) {
  // Altura ideal do espelho em torno de 17.5 cm (0.175m)
  const stepsCount = Math.max(1, Math.round(totalRise / 0.175));
  const riserHeight = totalRise / stepsCount;
  const treadDepth = desiredTreadDepth;
  const blondelValue = 2 * riserHeight + treadDepth;

  return {
    stepsCount,
    riserHeight,
    treadDepth,
    blondelValue,
    isComfortable: blondelValue >= 0.62 && blondelValue <= 0.65,
  };
}

// 7. Detecção de Junções de Paredes para Conexão Miter Perfeita
export interface WallJoint {
  point: Point2D;
  wallIds: string[];
  thickness: number;
}

export interface LineSegment2D {
  start: Point2D;
  end: Point2D;
}

// Checa se um ponto está dentro ou encostado em qualquer pilar (para conexão limpa Parede ↔ Pilar)
export function findTouchingColumn(
  point: Point2D,
  columns: ColumnElement[],
  margin: number = 0.04
): ColumnElement | null {
  for (const col of columns) {
    const dx = point.x - col.position.x;
    const dy = point.y - col.position.y;
    if (col.shape === 'circular') {
      const r = (col.width || 0.2) / 2 + margin;
      if (Math.hypot(dx, dy) <= r) return col;
    } else {
      const rad = -(((col.rotation || 0) * Math.PI) / 180);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      const hw = (col.width || 0.15) / 2 + margin;
      const hd = (col.depth || 0.15) / 2 + margin;
      if (Math.abs(lx) <= hw && Math.abs(ly) <= hd) return col;
    }
  }
  return null;
}

export function isPointInsideOrTouchingColumn(
  point: Point2D,
  columns: ColumnElement[],
  margin: number = 0.04
): boolean {
  return findTouchingColumn(point, columns, margin) !== null;
}

// Recorta um segmento de linha [p0, p1], removendo qualquer trecho que passe por dentro do corpo de pilares
export function clipSegmentByColumns(
  p0: Point2D,
  p1: Point2D,
  columns: ColumnElement[]
): LineSegment2D[] {
  const lineDx = p1.x - p0.x;
  const lineDy = p1.y - p0.y;
  const lineLen = Math.hypot(lineDx, lineDy);
  if (lineLen < 0.01) return [];
  if (columns.length === 0) return [{ start: p0, end: p1 }];

  let visibleIntervals: { s0: number; s1: number }[] = [{ s0: 0, s1: 1 }];

  for (const col of columns) {
    const rad = ((col.rotation || 0) * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const nx = -uy;
    const ny = ux;

    const halfW = (col.width || 0.15) / 2 - 0.002;
    const halfD = (col.shape === 'circular' ? col.width || 0.2 : col.depth || 0.15) / 2 - 0.002;
    if (halfW <= 0 || halfD <= 0) continue;

    const r0x = p0.x - col.position.x;
    const r0y = p0.y - col.position.y;

    const A_u = r0x * ux + r0y * uy;
    const B_u = lineDx * ux + lineDy * uy;
    const A_v = r0x * nx + r0y * ny;
    const B_v = lineDx * nx + lineDy * ny;

    let sMinU = -Infinity;
    let sMaxU = Infinity;
    if (Math.abs(B_u) < 1e-6) {
      if (Math.abs(A_u) > halfW) continue;
    } else if (B_u > 0) {
      sMinU = (-halfW - A_u) / B_u;
      sMaxU = (halfW - A_u) / B_u;
    } else {
      sMinU = (halfW - A_u) / B_u;
      sMaxU = (-halfW - A_u) / B_u;
    }

    let sMinV = -Infinity;
    let sMaxV = Infinity;
    if (Math.abs(B_v) < 1e-6) {
      if (Math.abs(A_v) > halfD) continue;
    } else if (B_v > 0) {
      sMinV = (-halfD - A_v) / B_v;
      sMaxV = (halfD - A_v) / B_v;
    } else {
      sMinV = (halfD - A_v) / B_v;
      sMaxV = (-halfD - A_v) / B_v;
    }

    const sEnter = Math.max(0, sMinU, sMinV);
    const sExit = Math.min(1, sMaxU, sMaxV);
    if (sEnter < sExit - 1e-4) {
      const nextIntervals: { s0: number; s1: number }[] = [];
      for (const iv of visibleIntervals) {
        if (sExit <= iv.s0 || sEnter >= iv.s1) {
          nextIntervals.push(iv);
        } else {
          if (sEnter > iv.s0 + 1e-4) nextIntervals.push({ s0: iv.s0, s1: sEnter });
          if (sExit < iv.s1 - 1e-4) nextIntervals.push({ s0: sExit, s1: iv.s1 });
        }
      }
      visibleIntervals = nextIntervals;
      if (visibleIntervals.length === 0) break;
    }
  }

  return visibleIntervals.map((iv) => ({
    start: { x: p0.x + lineDx * iv.s0, y: p0.y + lineDy * iv.s0 },
    end: { x: p0.x + lineDx * iv.s1, y: p0.y + lineDy * iv.s1 },
  }));
}

// Checa se um ponto está dentro ou encostado na espessura de qualquer outra parede
export function isPointInsideAnyOtherWall(
  point: Point2D,
  currentWallId: string,
  walls: WallElement[],
  margin: number = 0.03
): boolean {
  for (const wall of walls) {
    if (wall.id === currentWallId) continue;
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.01) continue;

    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;

    const midX = (wall.start.x + wall.end.x) / 2;
    const midY = (wall.start.y + wall.end.y) / 2;

    const rx = point.x - midX;
    const ry = point.y - midY;

    const distLong = Math.abs(rx * ux + ry * uy);
    const distTrans = Math.abs(rx * nx + ry * ny);

    if (distLong <= len / 2 + 0.05 && distTrans <= wall.thickness / 2 + margin) {
      return true;
    }
  }
  return false;
}

// Recorta um segmento de linha [p0, p1], removendo qualquer parte que passe por dentro de outras paredes
export function clipSegmentByWalls(
  p0: Point2D,
  p1: Point2D,
  currentWallId: string,
  walls: WallElement[]
): LineSegment2D[] {
  const lineDx = p1.x - p0.x;
  const lineDy = p1.y - p0.y;
  const lineLen = Math.sqrt(lineDx * lineDx + lineDy * lineDy);
  if (lineLen < 0.01) return [];

  // Intervalos visíveis parametrizados em s in [0, 1]
  let visibleIntervals: { s0: number; s1: number }[] = [{ s0: 0, s1: 1 }];

  for (const other of walls) {
    if (other.id === currentWallId) continue;

    const oDx = other.end.x - other.start.x;
    const oDy = other.end.y - other.start.y;
    const oLen = Math.sqrt(oDx * oDx + oDy * oDy);
    if (oLen < 0.01) continue;

    const ux = oDx / oLen;
    const uy = oDy / oLen;
    const nx = -uy;
    const ny = ux;

    const midX = (other.start.x + other.end.x) / 2;
    const midY = (other.start.y + other.end.y) / 2;

    // Meia espessura da outra parede (subtrai 2mm para que linhas coincidentes nas faces externas não sejam clipadas)
    const halfL = oLen / 2 + 0.01;
    const halfW = other.thickness / 2 - 0.002;
    if (halfW <= 0) continue;

    const r0x = p0.x - midX;
    const r0y = p0.y - midY;

    const A_long = r0x * ux + r0y * uy;
    const B_long = lineDx * ux + lineDy * uy;

    const A_trans = r0x * nx + r0y * ny;
    const B_trans = lineDx * nx + lineDy * ny;

    let sMinLong = 0;
    let sMaxLong = 1;
    if (Math.abs(B_long) < 1e-6) {
      if (Math.abs(A_long) > halfL) continue;
      sMinLong = -Infinity;
      sMaxLong = Infinity;
    } else if (B_long > 0) {
      sMinLong = (-halfL - A_long) / B_long;
      sMaxLong = (halfL - A_long) / B_long;
    } else {
      sMinLong = (halfL - A_long) / B_long;
      sMaxLong = (-halfL - A_long) / B_long;
    }

    let sMinTrans = 0;
    let sMaxTrans = 1;
    if (Math.abs(B_trans) < 1e-6) {
      if (Math.abs(A_trans) >= halfW) continue;
      sMinTrans = -Infinity;
      sMaxTrans = Infinity;
    } else if (B_trans > 0) {
      sMinTrans = (-halfW - A_trans) / B_trans;
      sMaxTrans = (halfW - A_trans) / B_trans;
    } else {
      sMinTrans = (halfW - A_trans) / B_trans;
      sMaxTrans = (-halfW - A_trans) / B_trans;
    }

    const enterS = Math.max(sMinLong, sMinTrans, 0);
    const exitS = Math.min(sMaxLong, sMaxTrans, 1);

    if (exitS - enterS > 0.005) {
      const nextIntervals: { s0: number; s1: number }[] = [];
      for (const inv of visibleIntervals) {
        if (exitS <= inv.s0 || enterS >= inv.s1) {
          nextIntervals.push(inv);
        } else {
          if (inv.s0 < enterS - 0.001) {
            nextIntervals.push({ s0: inv.s0, s1: enterS });
          }
          if (exitS + 0.001 < inv.s1) {
            nextIntervals.push({ s0: exitS, s1: inv.s1 });
          }
        }
      }
      visibleIntervals = nextIntervals;
    }
  }

  const result: LineSegment2D[] = [];
  for (const inv of visibleIntervals) {
    const segLen = (inv.s1 - inv.s0) * lineLen;
    if (segLen > 0.015) {
      result.push({
        start: {
          x: p0.x + inv.s0 * lineDx,
          y: p0.y + inv.s0 * lineDy,
        },
        end: {
          x: p0.x + inv.s1 * lineDx,
          y: p0.y + inv.s1 * lineDy,
        },
      });
    }
  }

  return result;
}

// Checa se uma extremidade de parede está conectada a outra parede
export interface WallEndpointJunction {
  otherWall: WallElement;
  kind: 'T' | 'L';
  halfThickAlongWall: number;
  centerPt: Point2D;
  innerFacePt: Point2D;
  outerFacePt: Point2D;
}

/**
 * Detecta se a extremidade (`start` ou `end`) de `wall` forma um encontro em T ou L com outra parede
 * e calcula os pontos exatos do eixo (`centerPt`), face interna livre (`innerFacePt`) e face externa (`outerFacePt`)
 * projetados ao longo do eixo de `wall`.
 */
export function findWallEndpointJunction(
  endpoint: 'start' | 'end',
  wall: WallElement,
  walls: WallElement[],
  tolerance: number = 0.06
): WallEndpointJunction | null {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const wallLen = Math.hypot(dx, dy);
  if (wallLen < 0.05) return null;

  const ux = dx / wallLen;
  const uy = dy / wallLen;
  // Vetor unitário apontando PARA DENTRO do corpo de `wall` a partir da extremidade analisada
  const inX = endpoint === 'start' ? ux : -ux;
  const inY = endpoint === 'start' ? uy : -uy;
  const pt = endpoint === 'start' ? wall.start : wall.end;

  let best: (WallEndpointJunction & { distToCenter: number }) | null = null;

  for (const other of walls) {
    if (other.id === wall.id) continue;
    const odx = other.end.x - other.start.x;
    const ody = other.end.y - other.start.y;
    const olen = Math.hypot(odx, ody);
    if (olen < 0.05) continue;

    const oux = odx / olen;
    const ouy = ody / olen;
    const onx = -ouy;
    const ony = oux;

    // Ignora paredes colineares (encontro em linha reta não recua face)
    const sinAngle = Math.abs(ux * ouy - uy * oux);
    if (sinAngle < 0.25) continue;

    const rx = pt.x - other.start.x;
    const ry = pt.y - other.start.y;
    const alongOther = rx * oux + ry * ouy;
    const perpOther = rx * onx + ry * ony;
    const oHalfT = (other.thickness || 0.15) / 2;

    if (
      alongOther >= -oHalfT - tolerance &&
      alongOther <= olen + oHalfT + tolerance &&
      Math.abs(perpOther) <= oHalfT + tolerance
    ) {
      const denom = inX * onx + inY * ony;
      if (Math.abs(denom) < 0.2) continue;

      const tCenter = -perpOther / denom;
      const halfThickAlongWall = oHalfT / sinAngle;
      // Garante que o recuo nunca engula mais que metade da parede
      if (tCenter + halfThickAlongWall > wallLen * 0.65) continue;

      const centerPt: Point2D = {
        x: pt.x + inX * tCenter,
        y: pt.y + inY * tCenter,
      };
      const innerFacePt: Point2D = {
        x: centerPt.x + inX * halfThickAlongWall,
        y: centerPt.y + inY * halfThickAlongWall,
      };
      const outerFacePt: Point2D = {
        x: centerPt.x - inX * halfThickAlongWall,
        y: centerPt.y - inY * halfThickAlongWall,
      };

      const isCorner =
        distance(pt, other.start) <= oHalfT + 0.08 || distance(pt, other.end) <= oHalfT + 0.08;
      const cand = {
        otherWall: other,
        kind: (isCorner ? 'L' : 'T') as 'T' | 'L',
        halfThickAlongWall,
        centerPt,
        innerFacePt,
        outerFacePt,
        distToCenter: Math.abs(perpOther),
      };
      if (!best || cand.distToCenter < best.distToCenter) {
        best = cand;
      }
    }
  }

  if (!best) return null;
  const { distToCenter: _ignore, ...junction } = best;
  return junction;
}

export function isWallEndpointConnected(
  point: Point2D,
  currentWallId: string,
  walls: WallElement[],
  threshold: number = 0.12
): boolean {
  for (const wall of walls) {
    if (wall.id === currentWallId) continue;
    if (distance(point, wall.start) <= threshold || distance(point, wall.end) <= threshold) {
      return true;
    }
  }
  return false;
}

export interface WallEndpointAnalysis {
  connected: boolean;
  otherWall?: WallElement;
  isDominant: boolean; // se for dominante (ex: horizontal), estende para fora e desenha tampa de quina
  drawCap: boolean;    // true se deve desenhar tampa na ponta
  extendAmount: number; // positivo estende para fora, negativo recua para dentro
  connectedSide: 1 | -1 | 0; // lado local da parede (+halfW ou -halfW) virado para a outra parede
}

export function analyzeWallEndpoint(
  point: Point2D,
  currentWall: WallElement,
  walls: WallElement[],
  threshold: number = 0.15
): WallEndpointAnalysis {
  for (const other of walls) {
    if (other.id === currentWall.id) continue;
    const dStart = distance(point, other.start);
    const dEnd = distance(point, other.end);
    if (dStart <= threshold || dEnd <= threshold) {
      const curDx = currentWall.end.x - currentWall.start.x;
      const curDy = currentWall.end.y - currentWall.start.y;
      const curLen = Math.sqrt(curDx * curDx + curDy * curDy) || 1;

      const otherDx = other.end.x - other.start.x;
      const otherDy = other.end.y - other.start.y;
      const otherLen = Math.sqrt(otherDx * otherDx + otherDy * otherDy) || 1;

      // Direção para o corpo da outra parede a partir da quina
      const otherConnectedAtStart = dStart <= threshold;
      const vOtherX = otherConnectedAtStart ? otherDx / otherLen : -otherDx / otherLen;
      const vOtherY = otherConnectedAtStart ? otherDy / otherLen : -otherDy / otherLen;

      // Checa colinearidade (paredes contínuas retas)
      const dot = Math.abs((curDx * otherDx + curDy * otherDy) / (curLen * otherLen));
      if (dot > 0.95) {
        return {
          connected: true,
          otherWall: other,
          isDominant: false,
          drawCap: false,
          extendAmount: 0,
          connectedSide: 0,
        };
      }

      // Lado local no Three.js BoxGeometry (+halfW ou -halfW)
      // O normal da parede é (-curDy / curLen, curDx / curLen)
      const normalX = -curDy / curLen;
      const normalY = curDx / curLen;
      const sideDot = vOtherX * normalX + vOtherY * normalY;
      const connectedSide: 1 | -1 | 0 = sideDot > 0.05 ? 1 : sideDot < -0.05 ? -1 : 0;

      // Em quinas (canto entre 2 paredes), AMBAS as paredes se estendem por +other.thickness / 2
      // para preencher 100% do volume do canto até a quina externa, enquanto clipSegmentByWalls
      // garante que as linhas internas fiquem abertas e as externas se encontrem perfeitamente em 90°.
      return {
        connected: true,
        otherWall: other,
        isDominant: true,
        drawCap: false,
        extendAmount: other.thickness / 2,
        connectedSide,
      };
    }
  }

  return {
    connected: false,
    isDominant: false,
    drawCap: true,
    extendAmount: 0,
    connectedSide: 0,
  };
}

export function findWallJoints(walls: WallElement[]): WallJoint[] {
  const joints: WallJoint[] = [];
  const threshold = 0.08; // 8cm para tolerância de junção

  const endpoints: { point: Point2D; wallId: string; thickness: number }[] = [];
  for (const wall of walls) {
    endpoints.push({ point: wall.start, wallId: wall.id, thickness: wall.thickness });
    endpoints.push({ point: wall.end, wallId: wall.id, thickness: wall.thickness });
  }

  const processed = new Set<number>();

  for (let i = 0; i < endpoints.length; i++) {
    if (processed.has(i)) continue;
    const group = [endpoints[i]];
    processed.add(i);

    for (let j = i + 1; j < endpoints.length; j++) {
      if (processed.has(j)) continue;
      if (distance(endpoints[i].point, endpoints[j].point) <= threshold) {
        group.push(endpoints[j]);
        processed.add(j);
      }
    }

    if (group.length >= 2) {
      // Ponto médio da junção
      const avgX = group.reduce((sum, g) => sum + g.point.x, 0) / group.length;
      const avgY = group.reduce((sum, g) => sum + g.point.y, 0) / group.length;
      const maxThick = Math.max(...group.map((g) => g.thickness));

      joints.push({
        point: { x: avgX, y: avgY },
        wallIds: group.map((g) => g.wallId),
        thickness: maxThick,
      });
    }
  }

  return joints;
}

// 8. Tentar encontrar contorno fechado ao redor de um ponto de clique (Detecção de Ambiente)
export function detectClosedRoomPolygon(
  clickPoint: Point2D,
  walls: WallElement[]
): Point2D[] | null {
  if (walls.length < 3) return null;

  // Raio de busca de paredes nas 4 direções principais (+X, -X, +Y, -Y)
  // Cria um polígono retangular aproximado se as paredes formam um cômodo ortogonal
  let minX = -Infinity;
  let maxX = Infinity;
  let minY = -Infinity;
  let maxY = Infinity;

  for (const wall of walls) {
    const isHorizontal = Math.abs(wall.start.y - wall.end.y) < 0.1;
    const isVertical = Math.abs(wall.start.x - wall.end.x) < 0.1;

    const wMinX = Math.min(wall.start.x, wall.end.x);
    const wMaxX = Math.max(wall.start.x, wall.end.x);
    const wMinY = Math.min(wall.start.y, wall.end.y);
    const wMaxY = Math.max(wall.start.y, wall.end.y);

    if (isHorizontal) {
      const y = (wall.start.y + wall.end.y) / 2;
      if (clickPoint.x >= wMinX - 0.2 && clickPoint.x <= wMaxX + 0.2) {
        if (y < clickPoint.y && y > minY) minY = y;
        if (y > clickPoint.y && y < maxY) maxY = y;
      }
    } else if (isVertical) {
      const x = (wall.start.x + wall.end.x) / 2;
      if (clickPoint.y >= wMinY - 0.2 && clickPoint.y <= wMaxY + 0.2) {
        if (x < clickPoint.x && x > minX) minX = x;
        if (x > clickPoint.x && x < maxX) maxX = x;
      }
    }
  }

  if (isFinite(minX) && isFinite(maxX) && isFinite(minY) && isFinite(maxY)) {
    return [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ];
  }

  // Se não for um retângulo perfeito, cria um polígono de 4x4m centrado para o usuário ajustar
  return [
    { x: clickPoint.x - 2, y: clickPoint.y - 2 },
    { x: clickPoint.x + 2, y: clickPoint.y - 2 },
    { x: clickPoint.x + 2, y: clickPoint.y + 2 },
    { x: clickPoint.x - 2, y: clickPoint.y + 2 },
  ];
}
