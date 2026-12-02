import type {
  Point2D,
  WallElement,
  DimensionReference,
} from '../types';
import { distance } from '../snaps/snapEngine';
import { captureDimensionReference } from './associativeDimensions';

export type WitnessFace = 'inner' | 'center' | 'outer';

export interface WitnessFaceOverride {
  refFace?: WitnessFace;
  targetFace?: WitnessFace;
}

export interface TemporaryDimensionItem {
  id: string;
  kind:
    | 'cursor_ray'
    | 'drawing_parallel'
    | 'wall_parallel'
    | 'wall_end_gap'
    | 'wall_length'
    | 'aperture_offset';
  refOrigin: Point2D;
  targetOrigin: Point2D;
  dimP1: Point2D;
  dimP2: Point2D;
  value: number;
  editable: boolean;
  canMakePermanent: boolean;
  refWitnessFace?: WitnessFace;
  targetWitnessFace?: WitnessFace;
  refGripWorld?: Point2D;
  targetGripWorld?: Point2D;
  /** Direção unitária de deslocamento do elemento selecionado quando o valor da cota aumenta */
  moveUnitDir?: Point2D;
  targetElementId?: string;
  targetElementType?: 'wall' | 'door' | 'window';
  wallEndpoint?: 'start' | 'end';
  apertureSide?: 'start' | 'end';
  permanentStart?: Point2D;
  permanentEnd?: Point2D;
  permanentOffset?: number;
  permanentStartRef?: DimensionReference;
  permanentEndRef?: DimensionReference;
}

export function cycleWitnessFace(face: WitnessFace = 'inner'): WitnessFace {
  if (face === 'inner') return 'center';
  if (face === 'center') return 'outer';
  return 'inner';
}

export function cycleApertureFace(face: WitnessFace = 'inner'): WitnessFace {
  return face === 'inner' ? 'center' : 'inner';
}

export function witnessFaceLabel(face: WitnessFace): string {
  if (face === 'inner') return 'Face Interna';
  if (face === 'center') return 'Eixo Central';
  return 'Face Externa';
}

interface RayHit {
  wall: WallElement;
  t: number; // distância ao longo do raio até o eixo da parede
  hitPoint: Point2D;
  halfThickAlongRay: number;
}

/**
 * Dispara um raio `origin + t * dir` (t > minT) contra uma lista de paredes e retorna o impacto mais próximo.
 */
function castRayToWalls(
  origin: Point2D,
  dir: Point2D,
  walls: WallElement[],
  excludeWallIds: Set<string>,
  minT: number = 0.06,
  maxT: number = 30
): RayHit | null {
  let bestHit: RayHit | null = null;

  for (const wall of walls) {
    if (excludeWallIds.has(wall.id)) continue;

    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.05) continue;

    // Resolve: origin + t * dir = wall.start + u * (wall.end - wall.start)
    const det = -dir.x * dy + dir.y * dx;
    if (Math.abs(det) < 1e-5) continue;

    const rx = wall.start.x - origin.x;
    const ry = wall.start.y - origin.y;

    const t = (-rx * dy + ry * dx) / det;
    const u = (dir.x * ry - dir.y * rx) / det;

    if (t >= minT && t <= maxT && u >= -0.005 && u <= 1.005) {
      if (!bestHit || t < bestHit.t) {
        const nx = -dy / len;
        const ny = dx / len;
        const cosTheta = Math.abs(nx * dir.x + ny * dir.y);
        const halfThick = (wall.thickness || 0.15) / 2;
        const halfThickAlongRay = cosTheta > 0.2 ? Math.min(halfThick / cosTheta, wall.thickness || 0.15) : halfThick;

        bestHit = {
          wall,
          t,
          hitPoint: {
            x: origin.x + dir.x * t,
            y: origin.y + dir.y * t,
          },
          halfThickAlongRay,
        };
      }
    }
  }

  return bestHit;
}

/**
 * 1. Cotas Temporárias no Cursor (antes do 1º clique da ferramenta Parede):
 * Dispara 4 raios ortogonais (Esq, Dir, Cima, Baixo) encontrando a face interna da parede mais próxima em cada direção.
 */
export function computeCursorProximityDimensions(
  cursorWorld: Point2D,
  walls: WallElement[],
  activeLevelId: string
): TemporaryDimensionItem[] {
  const levelWalls = walls.filter((w) => w.levelId === activeLevelId);
  if (levelWalls.length === 0) return [];

  const dirs: { id: string; vec: Point2D }[] = [
    { id: 'left', vec: { x: -1, y: 0 } },
    { id: 'right', vec: { x: 1, y: 0 } },
    { id: 'up', vec: { x: 0, y: 1 } },
    { id: 'down', vec: { x: 0, y: -1 } },
  ];

  const results: TemporaryDimensionItem[] = [];
  const emptySet = new Set<string>();

  for (const d of dirs) {
    const hit = castRayToWalls(cursorWorld, d.vec, levelWalls, emptySet, 0.08, 25);
    if (!hit) continue;

    const faceDist = hit.t - hit.halfThickAlongRay;
    if (faceDist < 0.05) continue;

    const facePt: Point2D = {
      x: cursorWorld.x + d.vec.x * faceDist,
      y: cursorWorld.y + d.vec.y * faceDist,
    };

    results.push({
      id: `cursor-ray-${d.id}`,
      kind: 'cursor_ray',
      refOrigin: facePt,
      targetOrigin: cursorWorld,
      dimP1: facePt,
      dimP2: cursorWorld,
      value: faceDist,
      editable: false,
      canMakePermanent: false,
    });
  }

  return results;
}

/**
 * 2. Cotas Temporárias durante o desenho de uma parede (após o 1º clique):
 * Mostra a distância livre perpendicular da parede sendo traçada até as paredes paralelas vizinhas.
 */
export function computeDrawingWallParallelDimensions(
  start: Point2D,
  end: Point2D,
  thickness: number,
  walls: WallElement[],
  activeLevelId: string
): TemporaryDimensionItem[] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.15) return [];

  const tempWall: WallElement = {
    id: '__drawing_wall__',
    type: 'wall',
    start,
    end,
    thickness,
    height: 2.8,
    levelId: activeLevelId,
  };

  const levelWalls = walls.filter((w) => w.levelId === activeLevelId);
  const items = findParallelWallDimensions(tempWall, levelWalls, {}, false);
  return items.map((item) => ({
    ...item,
    kind: 'drawing_parallel',
    editable: false,
    canMakePermanent: false,
    refGripWorld: undefined,
    targetGripWorld: undefined,
  }));
}

/**
 * Função auxiliar: encontra a parede paralela mais próxima em cada lado (+n e -n) de uma parede.
 */
function findParallelWallDimensions(
  wall: WallElement,
  levelWalls: WallElement[],
  overrides: Record<string, WitnessFaceOverride>,
  interactive: boolean
): TemporaryDimensionItem[] {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const wallLen = Math.hypot(dx, dy);
  if (wallLen < 0.08) return [];

  const ux = dx / wallLen;
  const uy = dy / wallLen;
  const nx = -uy;
  const ny = ux;

  const results: TemporaryDimensionItem[] = [];

  for (const side of [1, -1] as const) {
    const dirX = nx * side;
    const dirY = ny * side;

    let bestCandidate: {
      other: WallElement;
      centerDist: number;
      lineS: number;
      hasOverlap: boolean;
    } | null = null;

    for (const other of levelWalls) {
      if (other.id === wall.id) continue;

      const odx = other.end.x - other.start.x;
      const ody = other.end.y - other.start.y;
      const olen = Math.hypot(odx, ody);
      if (olen < 0.08) continue;

      const oux = odx / olen;
      const ouy = ody / olen;

      // Verifica se são paralelas (~10° de tolerância)
      const dotParallel = Math.abs(ux * oux + uy * ouy);
      if (dotParallel < 0.985) continue;

      // Projeção longitudinal das pontas de `other` no eixo `u` de `wall`
      const sA = (other.start.x - wall.start.x) * ux + (other.start.y - wall.start.y) * uy;
      const sB = (other.end.x - wall.start.x) * ux + (other.end.y - wall.start.y) * uy;
      const minS = Math.min(sA, sB);
      const maxS = Math.max(sA, sB);

      const overlapStart = Math.max(0, minS);
      const overlapEnd = Math.min(wallLen, maxS);
      const hasOverlap = overlapEnd > overlapStart + 0.02;

      // Se não sobrepõe, ignora se estiver muito longe longitudinalmente (> 1.5m)
      if (!hasOverlap) {
        const longGap = maxS < 0 ? -maxS : minS - wallLen;
        if (longGap > 1.5) continue;
      }

      // Distância perpendicular assinada do centro de `other` na direção `dir`
      const oMidX = (other.start.x + other.end.x) / 2;
      const oMidY = (other.start.y + other.end.y) / 2;
      const signedDist = (oMidX - wall.start.x) * dirX + (oMidY - wall.start.y) * dirY;

      const minGap = ((wall.thickness || 0.15) + (other.thickness || 0.15)) / 2 + 0.02;
      if (signedDist <= minGap || signedDist > 25) continue;

      const lineS = hasOverlap ? (overlapStart + overlapEnd) / 2 : wallLen / 2;

      // Prioriza quem tem sobreposição direta; em empate, a menor distância perpendicular
      if (
        !bestCandidate ||
        (hasOverlap && !bestCandidate.hasOverlap) ||
        (hasOverlap === bestCandidate.hasOverlap && signedDist < bestCandidate.centerDist)
      ) {
        bestCandidate = {
          other,
          centerDist: signedDist,
          lineS,
          hasOverlap,
        };
      }
    }

    if (!bestCandidate) continue;

    const { other, centerDist, lineS } = bestCandidate;
    const dimId = `wall-parallel-${wall.id}-${side > 0 ? 'pos' : 'neg'}`;
    const ov = overrides[dimId] || {};
    const refFace: WitnessFace = ov.refFace || 'inner';
    const targetFace: WitnessFace = ov.targetFace || 'inner';

    const wHalf = (wall.thickness || 0.15) / 2;
    const oHalf = (other.thickness || 0.15) / 2;

    const targetShift = targetFace === 'inner' ? wHalf : targetFace === 'outer' ? -wHalf : 0;
    const refShift = refFace === 'inner' ? oHalf : refFace === 'outer' ? -oHalf : 0;

    const measuredDist = Math.max(0, centerDist - targetShift - refShift);

    const basePtX = wall.start.x + ux * lineS;
    const basePtY = wall.start.y + uy * lineS;

    const targetPt: Point2D = {
      x: basePtX + dirX * targetShift,
      y: basePtY + dirY * targetShift,
    };
    const refPt: Point2D = {
      x: basePtX + dirX * (centerDist - refShift),
      y: basePtY + dirY * (centerDist - refShift),
    };

    // Grip ligeiramente deslocado longitudinalmente sobre a linha de chamada (para fácil clique)
    const gripOffsetLong = Math.min(0.22, wallLen * 0.25);
    const refGripWorld: Point2D | undefined = interactive
      ? { x: refPt.x + ux * gripOffsetLong, y: refPt.y + uy * gripOffsetLong }
      : undefined;
    const targetGripWorld: Point2D | undefined = interactive
      ? { x: targetPt.x + ux * gripOffsetLong, y: targetPt.y + uy * gripOffsetLong }
      : undefined;

    results.push({
      id: dimId,
      kind: 'wall_parallel',
      refOrigin: {
        x: refPt.x + ux * (gripOffsetLong + 0.08),
        y: refPt.y + uy * (gripOffsetLong + 0.08),
      },
      targetOrigin: {
        x: targetPt.x + ux * (gripOffsetLong + 0.08),
        y: targetPt.y + uy * (gripOffsetLong + 0.08),
      },
      dimP1: refPt,
      dimP2: targetPt,
      value: measuredDist,
      editable: interactive,
      canMakePermanent: interactive,
      refWitnessFace: refFace,
      targetWitnessFace: targetFace,
      refGripWorld,
      targetGripWorld,
      // Quando o usuário AUMENTA a distância da parede à referência, a parede deve se afastar da referência (-dir)
      moveUnitDir: { x: -dirX, y: -dirY },
      targetElementId: wall.id,
      targetElementType: 'wall',
      permanentStart: refPt,
      permanentEnd: targetPt,
      permanentOffset: 0.01,
      permanentStartRef: captureDimensionReference(refPt, null, [other]),
      permanentEndRef: captureDimensionReference(targetPt, null, [wall]),
    });
  }

  return results;
}

/**
 * 3. Cotas Temporárias para Parede Selecionada:
 * - Distâncias perpendiculares às paredes paralelas vizinhas (ambos os lados)
 * - Folgas das extremidades (start/end) até paredes perpendiculares próximas
 * - Comprimento total da própria parede selecionada
 */
export function computeSelectedWallTempDimensions(
  wall: WallElement,
  walls: WallElement[],
  overrides: Record<string, WitnessFaceOverride>,
  pixelsPerMeter: number
): TemporaryDimensionItem[] {
  const levelWalls = walls.filter((w) => w.levelId === wall.levelId);
  const results: TemporaryDimensionItem[] = [];

  // A. Paredes paralelas vizinhas
  results.push(...findParallelWallDimensions(wall, levelWalls, overrides, true));

  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const wallLen = Math.hypot(dx, dy);
  if (wallLen < 0.08) return results;

  const ux = dx / wallLen;
  const uy = dy / wallLen;
  const nx = -uy;
  const ny = ux;
  const excludeSet = new Set<string>([wall.id]);

  // Offset visual em metros proporcional ao zoom para manter legibilidade em qualquer zoom
  const visualOffsetM = Math.max(0.28, Math.min(0.85, 28 / Math.max(pixelsPerMeter, 15)));

  // B. Folgas das extremidades (start e end) até paredes próximas à frente
  const endConfigs: { endpoint: 'start' | 'end'; pt: Point2D; rayDir: Point2D }[] = [
    { endpoint: 'start', pt: wall.start, rayDir: { x: -ux, y: -uy } },
    { endpoint: 'end', pt: wall.end, rayDir: { x: ux, y: uy } },
  ];

  for (const cfg of endConfigs) {
    const hit = castRayToWalls(cfg.pt, cfg.rayDir, levelWalls, excludeSet, 0.10, 25);
    if (!hit) continue;

    const dimId = `wall-gap-${wall.id}-${cfg.endpoint}`;
    const ov = overrides[dimId] || {};
    const refFace: WitnessFace = ov.refFace || 'inner';

    const refShift =
      refFace === 'inner'
        ? hit.halfThickAlongRay
        : refFace === 'outer'
        ? -hit.halfThickAlongRay
        : 0;

    const measuredDist = Math.max(0, hit.t - refShift);
    if (measuredDist < 0.05) continue;

    const refPt: Point2D = {
      x: cfg.pt.x + cfg.rayDir.x * measuredDist,
      y: cfg.pt.y + cfg.rayDir.y * measuredDist,
    };

    const dimP1: Point2D = {
      x: refPt.x + nx * visualOffsetM,
      y: refPt.y + ny * visualOffsetM,
    };
    const dimP2: Point2D = {
      x: cfg.pt.x + nx * visualOffsetM,
      y: cfg.pt.y + ny * visualOffsetM,
    };

    const refGripWorld: Point2D = {
      x: refPt.x + nx * (visualOffsetM * 0.55),
      y: refPt.y + ny * (visualOffsetM * 0.55),
    };

    results.push({
      id: dimId,
      kind: 'wall_end_gap',
      refOrigin: refPt,
      targetOrigin: cfg.pt,
      dimP1,
      dimP2,
      value: measuredDist,
      editable: true,
      canMakePermanent: true,
      refWitnessFace: refFace,
      refGripWorld,
      // Aumentar a folga move a parede na direção oposta ao raio (-rayDir)
      moveUnitDir: { x: -cfg.rayDir.x, y: -cfg.rayDir.y },
      targetElementId: wall.id,
      targetElementType: 'wall',
      wallEndpoint: cfg.endpoint,
      permanentStart: refPt,
      permanentEnd: cfg.pt,
      permanentOffset: visualOffsetM,
      permanentStartRef: captureDimensionReference(refPt, null, [hit.wall]),
      permanentEndRef: {
        wallId: wall.id,
        face: 'wall_center',
        anchorKind: cfg.endpoint,
        alongRatio: cfg.endpoint === 'start' ? 0 : 1,
      },
    });
  }

  // C. Comprimento da própria parede selecionada (lado -n para não colidir com folgas)
  const lenOffsetM = Math.max(0.32, Math.min(1.0, 36 / Math.max(pixelsPerMeter, 15)));
  const lenP1: Point2D = {
    x: wall.start.x - nx * lenOffsetM,
    y: wall.start.y - ny * lenOffsetM,
  };
  const lenP2: Point2D = {
    x: wall.end.x - nx * lenOffsetM,
    y: wall.end.y - ny * lenOffsetM,
  };

  results.push({
    id: `wall-length-${wall.id}`,
    kind: 'wall_length',
    refOrigin: wall.start,
    targetOrigin: wall.end,
    dimP1: lenP1,
    dimP2: lenP2,
    value: wallLen,
    editable: true,
    canMakePermanent: true,
    moveUnitDir: { x: ux, y: uy },
    targetElementId: wall.id,
    targetElementType: 'wall',
    wallEndpoint: 'end',
    permanentStart: wall.start,
    permanentEnd: wall.end,
    permanentOffset: -lenOffsetM,
    permanentStartRef: {
      wallId: wall.id,
      face: 'wall_center',
      anchorKind: 'start',
      alongRatio: 0,
    },
    permanentEndRef: {
      wallId: wall.id,
      face: 'wall_center',
      anchorKind: 'end',
      alongRatio: 1,
    },
  });

  return results;
}

/**
 * Encontra a meia espessura de uma parede conectada na extremidade da parede hospedeira (para calcular face interna do vão/boneca).
 */
function findCornerWallHalfThickness(
  cornerPt: Point2D,
  hostWall: WallElement,
  levelWalls: WallElement[]
): number {
  let maxHalf = 0;
  for (const w of levelWalls) {
    if (w.id === hostWall.id) continue;
    const touchesStart = distance(w.start, cornerPt) <= 0.14;
    const touchesEnd = distance(w.end, cornerPt) <= 0.14;
    // Ou T-join onde cornerPt toca o corpo de w
    const dx = w.end.x - w.start.x;
    const dy = w.end.y - w.start.y;
    const lenSq = dx * dx + dy * dy;
    let touchesBody = false;
    if (lenSq > 0.01) {
      const t = Math.max(0, Math.min(1, ((cornerPt.x - w.start.x) * dx + (cornerPt.y - w.start.y) * dy) / lenSq));
      const proj = { x: w.start.x + t * dx, y: w.start.y + t * dy };
      touchesBody = distance(proj, cornerPt) <= (w.thickness || 0.15) / 2 + 0.08;
    }

    if (touchesStart || touchesEnd || touchesBody) {
      maxHalf = Math.max(maxHalf, (w.thickness || 0.15) / 2);
    }
  }
  return maxHalf;
}

/**
 * 4. Cotas Temporárias para Portas e Janelas (tanto em hover ao posicionar quanto quando selecionadas):
 * Mostra as distâncias (bonecas) até as duas extremidades/paredes adjacentes da parede hospedeira.
 */
export function computeApertureTempDimensions(
  aperture: {
    id: string;
    type: 'door' | 'window';
    wallId: string;
    offsetRatio: number;
    width: number;
  },
  walls: WallElement[],
  overrides: Record<string, WitnessFaceOverride>,
  interactive: boolean,
  pixelsPerMeter: number
): TemporaryDimensionItem[] {
  const host = walls.find((w) => w.id === aperture.wallId);
  if (!host) return [];

  const levelWalls = walls.filter((w) => w.levelId === host.levelId);
  const dx = host.end.x - host.start.x;
  const dy = host.end.y - host.start.y;
  const wallLen = Math.hypot(dx, dy);
  if (wallLen < 0.2) return [];

  const ux = dx / wallLen;
  const uy = dy / wallLen;
  const nx = -uy;
  const ny = ux;

  const centerS = aperture.offsetRatio * wallLen;
  const halfW = aperture.width / 2;

  const startCornerHalf = findCornerWallHalfThickness(host.start, host, levelWalls);
  const endCornerHalf = findCornerWallHalfThickness(host.end, host, levelWalls);

  const visualOffsetM = Math.max(
    (host.thickness || 0.15) / 2 + 0.35,
    Math.min(1.1, 42 / Math.max(pixelsPerMeter, 15))
  );

  const results: TemporaryDimensionItem[] = [];

  // Lado Start (esquerda ao longo de u) e Lado End (direita ao longo de u)
  const sides: {
    side: 'start' | 'end';
    cornerS: number;
    cornerHalf: number;
    edgeS: number;
    moveSign: 1 | -1;
  }[] = [
    {
      side: 'start',
      cornerS: 0,
      cornerHalf: startCornerHalf,
      edgeS: Math.max(0, centerS - halfW),
      moveSign: 1, // aumentar distância do start move a porta no sentido +u
    },
    {
      side: 'end',
      cornerS: wallLen,
      cornerHalf: endCornerHalf,
      edgeS: Math.min(wallLen, centerS + halfW),
      moveSign: -1, // aumentar distância do end move a porta no sentido -u
    },
  ];

  for (const sCfg of sides) {
    const dimId = `aperture-${aperture.id}-${sCfg.side}`;
    const ov = overrides[dimId] || {};
    const refFace: WitnessFace = ov.refFace || 'inner';
    const targetFace: WitnessFace = ov.targetFace || 'inner';

    // Posição ao longo de u na referência (quina/parede perpendicular)
    let refS = sCfg.cornerS;
    if (sCfg.cornerHalf > 0.001) {
      if (sCfg.side === 'start') {
        refS = refFace === 'inner' ? sCfg.cornerHalf : refFace === 'outer' ? -sCfg.cornerHalf : 0;
      } else {
        refS =
          refFace === 'inner'
            ? wallLen - sCfg.cornerHalf
            : refFace === 'outer'
            ? wallLen + sCfg.cornerHalf
            : wallLen;
      }
    }

    // Posição ao longo de u na esquadria (borda do vão vs eixo central)
    const targetS = targetFace === 'center' ? centerS : sCfg.edgeS;

    const measuredDist = Math.abs(targetS - refS);
    if (measuredDist < 0.02) continue;

    const refOrigin: Point2D = {
      x: host.start.x + ux * refS,
      y: host.start.y + uy * refS,
    };
    const targetOrigin: Point2D = {
      x: host.start.x + ux * targetS,
      y: host.start.y + uy * targetS,
    };

    const dimP1: Point2D = {
      x: refOrigin.x + nx * visualOffsetM,
      y: refOrigin.y + ny * visualOffsetM,
    };
    const dimP2: Point2D = {
      x: targetOrigin.x + nx * visualOffsetM,
      y: targetOrigin.y + ny * visualOffsetM,
    };

    const refGripWorld: Point2D | undefined =
      interactive && sCfg.cornerHalf > 0.001
        ? {
            x: refOrigin.x + nx * (visualOffsetM * 0.55),
            y: refOrigin.y + ny * (visualOffsetM * 0.55),
          }
        : undefined;

    const targetGripWorld: Point2D | undefined = interactive
      ? {
          x: targetOrigin.x + nx * (visualOffsetM * 0.55),
          y: targetOrigin.y + ny * (visualOffsetM * 0.55),
        }
      : undefined;

    results.push({
      id: dimId,
      kind: 'aperture_offset',
      refOrigin,
      targetOrigin,
      dimP1,
      dimP2,
      value: measuredDist,
      editable: interactive,
      canMakePermanent: interactive,
      refWitnessFace: refFace,
      targetWitnessFace: targetFace,
      refGripWorld,
      targetGripWorld,
      moveUnitDir: { x: ux * sCfg.moveSign, y: uy * sCfg.moveSign },
      targetElementId: aperture.id,
      targetElementType: aperture.type,
      apertureSide: sCfg.side,
      permanentStart: refOrigin,
      permanentEnd: targetOrigin,
      permanentOffset: visualOffsetM,
    });
  }

  return results;
}
