import type {
  Point2D,
  SnapResult,
  SnapConfig,
  WallElement,
  ColumnElement,
  DoorElement,
  WindowElement,
  SnapType,
} from '../types';
import { analyzeWallEndpoint, isPointInsideAnyOtherWall } from '../geometry/wallGeometry';

export function distance(p1: Point2D, p2: Point2D): number {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  return Math.sqrt(dx * dx + dy * dy);
}

// Arredondar para o grid mais próximo (em metros)
export function snapToGrid(point: Point2D, gridSize: number): Point2D {
  return {
    x: Math.round(point.x / gridSize) * gridSize,
    y: Math.round(point.y / gridSize) * gridSize,
  };
}

// Travar cursor nos eixos ortogonais (0°, 90°, 180°, 270°)
export function applyOrtho(start: Point2D, current: Point2D): Point2D {
  const dx = Math.abs(current.x - start.x);
  const dy = Math.abs(current.y - start.y);

  if (dx >= dy) {
    return { x: current.x, y: start.y };
  } else {
    return { x: start.x, y: current.y };
  }
}

// Travar cursor com rastreamento polar (ângulos de 45°: 0°, 45°, 90°, 135°, 180°, 225°, 270°, 315°)
export function applyPolar(
  start: Point2D,
  current: Point2D,
  toleranceDeg: number = 6
): { point: Point2D; isPolar: boolean; angleDeg: number; snapRad: number } {
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  const len = Math.sqrt(dx * dx + dy * dy);

  if (len < 0.05) return { point: current, isPolar: false, angleDeg: 0, snapRad: 0 };

  let angleRad = Math.atan2(dy, dx);
  let angleDeg = (angleRad * 180) / Math.PI;
  if (angleDeg < 0) angleDeg += 360;

  // Ângulos polares a cada 45°
  const targets = [0, 45, 90, 135, 180, 225, 270, 315, 360];
  for (const target of targets) {
    if (Math.abs(angleDeg - target) <= toleranceDeg) {
      const snapRad = ((target % 360) * Math.PI) / 180;
      return {
        point: {
          x: start.x + len * Math.cos(snapRad),
          y: start.y + len * Math.sin(snapRad),
        },
        isPolar: true,
        angleDeg: target % 360,
        snapRad,
      };
    }
  }

  return { point: current, isPolar: false, angleDeg, snapRad: angleRad };
}

export interface WallCornerSnapPoint {
  pt: Point2D;
  label: string;
  wallId: string;
}

interface WallGeomMeta {
  wall: WallElement;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  len: number;
  halfW: number;
  extStart: number;
  extEnd: number;
}

function isPointStrictlyInsideWall(pt: Point2D, meta: WallGeomMeta, inset: number = 0.004): boolean {
  const rx = pt.x - meta.wall.start.x;
  const ry = pt.y - meta.wall.start.y;
  const along = rx * meta.ux + ry * meta.uy;
  const perp = Math.abs(rx * meta.nx + ry * meta.ny);
  return along > -meta.extStart + inset && along < meta.len + meta.extEnd - inset && perp < meta.halfW - inset;
}

/**
 * Calcula com precisão matemática exata (0 mm de erro) TODAS as quinas visíveis de paredes:
 * - Quina Externa e Quina Interna em encontros em L (cantos com prolongamento real)
 * - Quinas Internas em encontros em T
 * - 4 Quinas Internas em cruzamentos em X
 * Filtra automaticamente pontos fantasmas que ficam dentro de outra parede ou em faces contínuas.
 */
export function computeWallCornerSnapPoints(walls: WallElement[]): WallCornerSnapPoint[] {
  const metas: WallGeomMeta[] = [];
  for (const wall of walls) {
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.02) continue;
    const ux = dx / len;
    const uy = dy / len;
    const startA = analyzeWallEndpoint(wall.start, wall, walls);
    const endA = analyzeWallEndpoint(wall.end, wall, walls);
    metas.push({
      wall,
      ux,
      uy,
      nx: -uy,
      ny: ux,
      len,
      halfW: (wall.thickness || 0.15) / 2,
      extStart: startA.connected ? startA.extendAmount : 0,
      extEnd: endA.connected ? endA.extendAmount : 0,
    });
  }

  const corners: WallCornerSnapPoint[] = [];
  const stepEps = 0.015;

  for (let i = 0; i < metas.length; i++) {
    const a = metas[i];
    for (let j = i + 1; j < metas.length; j++) {
      const b = metas[j];
      const denom = a.ux * b.uy - a.uy * b.ux;
      if (Math.abs(denom) < 0.08) continue; // ignora paredes paralelas/colineares

      for (const sA of [1, -1] as const) {
        const a0x = a.wall.start.x + a.nx * (a.halfW * sA);
        const a0y = a.wall.start.y + a.ny * (a.halfW * sA);
        for (const sB of [1, -1] as const) {
          const b0x = b.wall.start.x + b.nx * (b.halfW * sB);
          const b0y = b.wall.start.y + b.ny * (b.halfW * sB);

          const rx = b0x - a0x;
          const ry = b0y - a0y;
          const tA = (rx * b.uy - ry * b.ux) / denom;
          const tB = (rx * a.uy - ry * a.ux) / denom;

          // Deve estar contido nas extensões reais das duas paredes
          if (tA < -a.extStart - 0.008 || tA > a.len + a.extEnd + 0.008) continue;
          if (tB < -b.extStart - 0.008 || tB > b.len + b.extEnd + 0.008) continue;

          const pt: Point2D = { x: a0x + a.ux * tA, y: a0y + a.uy * tA };

          // Rejeita se o ponto ficar estritamente dentro de qualquer parede
          if (metas.some((m) => isPointStrictlyInsideWall(pt, m, 0.004))) continue;

          // Teste de raio visível: ambas as faces precisam sair de `pt` em direção livre (não bloqueadas pela outra parede)
          const hasVisibleRay = (m: WallGeomMeta, other: WallGeomMeta, tVal: number): boolean => {
            const dirs: number[] = [];
            if (tVal < m.len + m.extEnd - stepEps) dirs.push(1);
            if (tVal > -m.extStart + stepEps) dirs.push(-1);
            return dirs.some((d) => {
              const probe: Point2D = { x: pt.x + m.ux * (d * stepEps), y: pt.y + m.uy * (d * stepEps) };
              return !isPointStrictlyInsideWall(probe, other, 0.003);
            });
          };

          if (!hasVisibleRay(a, b, tA) || !hasVisibleRay(b, a, tB)) continue;

          // Classifica Quina Externa (nas pontas prolongadas de ambas) vs Quina Interna
          const nearTipA = tA <= 0.005 || tA >= a.len - 0.005;
          const nearTipB = tB <= 0.005 || tB >= b.len - 0.005;
          const label = nearTipA && nearTipB ? 'Quina Externa' : 'Quina Interna';

          if (!corners.some((c) => distance(c.pt, pt) < 0.005)) {
            corners.push({ pt, label, wallId: a.wall.id });
          }
        }
      }
    }
  }

  return corners;
}

// Motor de Snaps Inteligentes (Quinas reais L/T/X, Ombreiras, Pilares, Faces, Polar, Grid)
export function computeSnap(
  rawWorldPoint: Point2D,
  drawingStart: Point2D | null,
  walls: WallElement[],
  config: SnapConfig,
  pixelsPerMeter: number,
  columns: ColumnElement[] = [],
  doors: DoorElement[] = [],
  windows: WindowElement[] = []
): SnapResult {
  let candidatePoint = { ...rawWorldPoint };
  const worldThreshold = config.snapThresholdPx / Math.max(pixelsPerMeter, 1);

  // 1. Ortho Mode tem precedência absoluta se estiver ativo e desenhando
  if (config.orthoMode && drawingStart) {
    candidatePoint = applyOrtho(drawingStart, candidatePoint);
    if (config.gridSnap) {
      candidatePoint = snapToGrid(candidatePoint, config.gridSize);
    }
    return {
      point: candidatePoint,
      type: 'grid',
    };
  }

  // 2. Object Snaps (Quinas Reais, Ombreiras, Extremidades, Pilares e Faces de Paredes)
  if (config.objectSnap) {
    let closestSnap: SnapResult | null = null;
    let minDistance = worldThreshold;

    const considerPoint = (pt: Point2D, type: SnapType, label: string, sourceElementId?: string, bias: number = 0) => {
      const d = distance(rawWorldPoint, pt);
      if (d <= worldThreshold && d + bias < minDistance) {
        minDistance = d + bias;
        closestSnap = {
          point: pt,
          type,
          label,
          sourceElementId,
        };
      }
    };

    // 2.0. Quinas Reais de Encontro de Paredes (Quina Externa & Quina Interna em L, T e X — prioridade máxima!)
    const wallCorners = computeWallCornerSnapPoints(walls);
    for (const corner of wallCorners) {
      considerPoint(corner.pt, 'intersection', corner.label, corner.wallId, -0.001);
    }

    // 2.1. Prioridade A: Vértices discretos de paredes (Eixo no encontro, pontas livres e pontos médios)
    for (const wall of walls) {
      const dx = wall.end.x - wall.start.x;
      const dy = wall.end.y - wall.start.y;
      const wallLen = Math.sqrt(dx * dx + dy * dy);
      if (wallLen < 0.01) continue;

      const halfW = (wall.thickness || 0.15) / 2;
      const normX = -dy / wallLen;
      const normY = dx / wallLen;

      const startConnected = isPointInsideAnyOtherWall(wall.start, wall.id, walls, 0.04);
      const endConnected = isPointInsideAnyOtherWall(wall.end, wall.id, walls, 0.04);

      // Eixo / Centro nas pontas (sempre disponível para desenhar parede eixo-a-eixo)
      considerPoint({ x: wall.start.x, y: wall.start.y }, 'wall_center', 'Eixo / Centro', wall.id);
      considerPoint({ x: wall.end.x, y: wall.end.y }, 'wall_center', 'Eixo / Centro', wall.id);

      // Pontas livres de parede (quando NÃO há outra parede no canto — cantos conectados já têm Quina Externa/Interna exata!)
      if (!startConnected) {
        considerPoint(
          { x: wall.start.x + normX * halfW, y: wall.start.y + normY * halfW },
          'wall_ext',
          'Quina da Parede',
          wall.id
        );
        considerPoint(
          { x: wall.start.x - normX * halfW, y: wall.start.y - normY * halfW },
          'wall_int',
          'Quina da Parede',
          wall.id
        );
      }
      if (!endConnected) {
        considerPoint(
          { x: wall.end.x + normX * halfW, y: wall.end.y + normY * halfW },
          'wall_ext',
          'Quina da Parede',
          wall.id
        );
        considerPoint(
          { x: wall.end.x - normX * halfW, y: wall.end.y - normY * halfW },
          'wall_int',
          'Quina da Parede',
          wall.id
        );
      }

      // Pontos Médios
      considerPoint(
        { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 },
        'midpoint',
        'Ponto Médio (Eixo)',
        wall.id
      );
      considerPoint(
        { x: (wall.start.x + wall.end.x) / 2 + normX * halfW, y: (wall.start.y + wall.end.y) / 2 + normY * halfW },
        'wall_ext',
        'Ponto Médio (Face Ext)',
        wall.id
      );
      considerPoint(
        { x: (wall.start.x + wall.end.x) / 2 - normX * halfW, y: (wall.start.y + wall.end.y) / 2 - normY * halfW },
        'wall_int',
        'Ponto Médio (Face Int)',
        wall.id
      );
    }

    // 2.1A. Ombreiras (Bonecas) de Portas e Janelas — permite cotar e alinhar exatamente nos vãos!
    const addApertureJambSnaps = (list: Array<{ wallId: string; offsetRatio: number; width: number }>, kindLabel: string) => {
      for (const ap of list) {
        const host = walls.find((w) => w.id === ap.wallId);
        if (!host) continue;
        const dx = host.end.x - host.start.x;
        const dy = host.end.y - host.start.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.05) continue;
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy;
        const ny = ux;
        const halfT = (host.thickness || 0.15) / 2;
        const cx = host.start.x + dx * ap.offsetRatio;
        const cy = host.start.y + dy * ap.offsetRatio;
        const halfW = ap.width / 2;
        for (const side of [-1, 1] as const) {
          const jx = cx + ux * (halfW * side);
          const jy = cy + uy * (halfW * side);
          considerPoint({ x: jx + nx * halfT, y: jy + ny * halfT }, 'wall_ext', `Ombreira ${kindLabel}`, host.id);
          considerPoint({ x: jx - nx * halfT, y: jy - ny * halfT }, 'wall_int', `Ombreira ${kindLabel}`, host.id);
          considerPoint({ x: jx, y: jy }, 'endpoint', `Ombreira ${kindLabel}`, host.id);
        }
      }
    };
    addApertureJambSnaps(doors, 'Porta');
    addApertureJambSnaps(windows, 'Janela');

    // 2.1B. Pontos-chave de Pilares (Centro, 4 Faces e 4 Quinas) para conexão exata Pilar ↔ Parede
    for (const col of columns) {
      const cx = col.position.x;
      const cy = col.position.y;
      const hw = (col.width || 0.15) / 2;
      const hd = (col.depth || 0.15) / 2;
      const rad = ((col.rotation || 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const toWorld = (lx: number, ly: number): Point2D => ({
        x: cx + lx * cos - ly * sin,
        y: cy + lx * sin + ly * cos,
      });

      const colKeyPoints: { pt: Point2D; type: SnapType; label: string }[] = [
        { pt: { x: cx, y: cy }, type: 'wall_center', label: 'Centro do Pilar' },
        { pt: toWorld(hw, 0), type: 'midpoint', label: 'Face do Pilar' },
        { pt: toWorld(-hw, 0), type: 'midpoint', label: 'Face do Pilar' },
        { pt: toWorld(0, hd), type: 'midpoint', label: 'Face do Pilar' },
        { pt: toWorld(0, -hd), type: 'midpoint', label: 'Face do Pilar' },
      ];

      if (col.shape !== 'circular') {
        colKeyPoints.push(
          { pt: toWorld(hw, hd), type: 'endpoint', label: 'Quina do Pilar' },
          { pt: toWorld(-hw, hd), type: 'endpoint', label: 'Quina do Pilar' },
          { pt: toWorld(hw, -hd), type: 'endpoint', label: 'Quina do Pilar' },
          { pt: toWorld(-hw, -hd), type: 'endpoint', label: 'Quina do Pilar' }
        );
      }

      for (const kp of colKeyPoints) {
        const d = distance(rawWorldPoint, kp.pt);
        if (d < minDistance) {
          minDistance = d;
          closestSnap = {
            point: kp.pt,
            type: kp.type,
            label: kp.label,
            sourceElementId: col.id,
          };
        }
      }
    }

    if (closestSnap) {
      return closestSnap;
    }

    // 2.2. Prioridade B: Projeção contínua ao longo das faces (Face Externa, Face Interna, Eixo)
    let closestFaceSnap: SnapResult | null = null;
    let minFaceDist = worldThreshold;

    for (const wall of walls) {
      const dx = wall.end.x - wall.start.x;
      const dy = wall.end.y - wall.start.y;
      const wallLen = Math.sqrt(dx * dx + dy * dy);
      if (wallLen < 0.01) continue;

      const halfW = (wall.thickness || 0.15) / 2;
      const ux = dx / wallLen;
      const uy = dy / wallLen;
      const normX = -uy;
      const normY = ux;

      // Projeção paramétrica 't' ao longo da parede (incluindo prolongamento nos cantos em L)
      const startA = analyzeWallEndpoint(wall.start, wall, walls);
      const endA = analyzeWallEndpoint(wall.end, wall, walls);
      const extStart = startA.connected ? startA.extendAmount : 0;
      const extEnd = endA.connected ? endA.extendAmount : 0;

      const vx = rawWorldPoint.x - wall.start.x;
      const vy = rawWorldPoint.y - wall.start.y;
      const t = vx * ux + vy * uy;

      // Somente se o ponto estiver contido na extensão longitudinal real da parede (incluindo quinas)
      if (t >= -extStart && t <= wallLen + extEnd) {
        const centerPt = { x: wall.start.x + ux * t, y: wall.start.y + uy * t };
        const extPt = { x: centerPt.x + normX * halfW, y: centerPt.y + normY * halfW };
        const intPt = { x: centerPt.x - normX * halfW, y: centerPt.y - normY * halfW };

        const dExt = distance(rawWorldPoint, extPt);
        const dInt = distance(rawWorldPoint, intPt);
        const dCenter = distance(rawWorldPoint, centerPt);

        if (dExt < minFaceDist) {
          minFaceDist = dExt;
          closestFaceSnap = {
            point: extPt,
            type: 'wall_ext',
            label: 'Face Externa',
            sourceElementId: wall.id,
          };
        }

        if (dInt < minFaceDist) {
          minFaceDist = dInt;
          closestFaceSnap = {
            point: intPt,
            type: 'wall_int',
            label: 'Face Interna',
            sourceElementId: wall.id,
          };
        }

        if (dCenter < minFaceDist) {
          minFaceDist = dCenter;
          closestFaceSnap = {
            point: centerPt,
            type: 'wall_center',
            label: 'Eixo Central',
            sourceElementId: wall.id,
          };
        }
      }
    }

    if (closestFaceSnap) {
      return closestFaceSnap;
    }
  }

  // 3. Rastreamento Polar e Alinhamento com Outras Paredes (Alignment Tracking)
  if (drawingStart) {
    let guideLines: { start: Point2D; end: Point2D; isPolar?: boolean }[] = [];
    let alignedPoint = { ...candidatePoint };
    let polarAngleResult: number | undefined;

    // A. Polar Tracking
    if (config.polarTracking || config.orthoMode) {
      const polar = config.orthoMode
        ? { isPolar: true, angleDeg: 0, snapRad: 0, point: applyOrtho(drawingStart, candidatePoint) }
        : applyPolar(drawingStart, candidatePoint);

      if (polar.isPolar) {
        const dx = candidatePoint.x - drawingStart.x;
        const dy = candidatePoint.y - drawingStart.y;
        let len = Math.sqrt(dx * dx + dy * dy);

        if (config.gridSnap) {
          len = Math.max(config.gridSize, Math.round(len / config.gridSize) * config.gridSize);
        }

        const snapAngle = config.orthoMode
          ? Math.abs(dx) >= Math.abs(dy)
            ? (dx >= 0 ? 0 : Math.PI)
            : (dy >= 0 ? Math.PI / 2 : (3 * Math.PI) / 2)
          : polar.snapRad;

        alignedPoint = {
          x: drawingStart.x + len * Math.cos(snapAngle),
          y: drawingStart.y + len * Math.sin(snapAngle),
        };
        polarAngleResult = config.orthoMode ? Math.round((snapAngle * 180) / Math.PI) : polar.angleDeg;

        // Raio polar estendido
        const rayEnd: Point2D = {
          x: drawingStart.x + (len + 15) * Math.cos(snapAngle),
          y: drawingStart.y + (len + 15) * Math.sin(snapAngle),
        };
        guideLines.push({ start: drawingStart, end: rayEnd, isPolar: true });
      }
    }

    // B. Extension / Alignment Tracking com Endpoints de outras Paredes (Estilo Revit / AutoCAD)
    // Permite que uma parede inferior encontre o alinhamento exato de uma parede superior
    const alignThreshold = Math.max(0.25, worldThreshold * 1.5);
    const otherPoints: Point2D[] = [];
    walls.forEach((w) => {
      if (distance(w.start, drawingStart) > 0.05) otherPoints.push(w.start);
      if (distance(w.end, drawingStart) > 0.05) otherPoints.push(w.end);
    });
    columns.forEach((col) => {
      if (distance(col.position, drawingStart) > 0.05) otherPoints.push(col.position);
    });

    for (const pt of otherPoints) {
      // Alinhamento Vertical (mesmo X): desenha linha guia vertical do ponto de referência até o cursor
      if (Math.abs(alignedPoint.x - pt.x) <= alignThreshold) {
        alignedPoint.x = pt.x;
        guideLines.push({
          start: { x: pt.x, y: pt.y },
          end: { x: pt.x, y: alignedPoint.y },
          isPolar: false,
        });
        break;
      }

      // Alinhamento Horizontal (mesmo Y): desenha linha guia horizontal do ponto de referência até o cursor
      if (Math.abs(alignedPoint.y - pt.y) <= alignThreshold) {
        alignedPoint.y = pt.y;
        guideLines.push({
          start: { x: pt.x, y: pt.y },
          end: { x: alignedPoint.x, y: pt.y },
          isPolar: false,
        });
        break;
      }
    }

    if (guideLines.length > 0) {
      return {
        point: alignedPoint,
        type: 'grid',
        polarAngle: polarAngleResult,
        guideLines,
      };
    }
  }

  // 4. Grid Snap padrão quando não há snap de objeto nem polar
  if (config.gridSnap) {
    const snapped = snapToGrid(candidatePoint, config.gridSize);
    return {
      point: snapped,
      type: 'grid',
    };
  }

  return {
    point: candidatePoint,
    type: 'grid',
  };
}
