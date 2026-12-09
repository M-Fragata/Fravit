import type {
  Point2D,
  WallElement,
  DimensionElement,
  DimensionReference,
  SnapResult,
} from '../types';
import { distance } from '../snaps/snapEngine';

/**
 * Captura uma referência paramétrica (associativa) de uma parede a partir de um ponto/snap clicado.
 */
export function captureDimensionReference(
  point: Point2D,
  snap: SnapResult | null,
  walls: WallElement[]
): DimensionReference | undefined {
  let wall: WallElement | undefined;

  if (snap?.sourceElementId) {
    wall = walls.find((w) => w.id === snap.sourceElementId);
  }

  // Fallback geométrico caso não tenha sourceElementId
  if (!wall) {
    let bestDist = Infinity;
    for (const w of walls) {
      const dx = w.end.x - w.start.x;
      const dy = w.end.y - w.start.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-5) continue;
      const t = Math.max(
        0,
        Math.min(1, ((point.x - w.start.x) * dx + (point.y - w.start.y) * dy) / lenSq)
      );
      const proj = { x: w.start.x + t * dx, y: w.start.y + t * dy };
      const d = distance(point, proj);
      const tol = (w.thickness || 0.15) / 2 + 0.08;
      if (d <= tol && d < bestDist) {
        bestDist = d;
        wall = w;
      }
    }
  }

  if (!wall) return undefined;

  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const wallLen = Math.hypot(dx, dy);
  if (wallLen < 0.02) return undefined;

  const ux = dx / wallLen;
  const uy = dy / wallLen;
  const nx = -uy;
  const ny = ux;
  const halfW = (wall.thickness || 0.15) / 2;

  // Determina a face (ext, int ou center)
  let face: 'wall_ext' | 'wall_int' | 'wall_center';
  if (snap?.type === 'wall_ext') {
    face = 'wall_ext';
  } else if (snap?.type === 'wall_int') {
    face = 'wall_int';
  } else if (
    snap?.type === 'wall_center' ||
    snap?.type === 'midpoint' ||
    snap?.type === 'endpoint'
  ) {
    face = 'wall_center';
  } else {
    // Determina pela projeção perpendicular na parede
    const perp = (point.x - wall.start.x) * nx + (point.y - wall.start.y) * ny;
    const dExt = Math.abs(perp - halfW);
    const dInt = Math.abs(perp + halfW);
    const dCenter = Math.abs(perp);
    if (dExt <= dInt && dExt <= dCenter) face = 'wall_ext';
    else if (dInt <= dExt && dInt <= dCenter) face = 'wall_int';
    else face = 'wall_center';
  }

  // Projeção longitudinal (preserva deslocamento exato de quina externa além de start/end!)
  const rawT = (point.x - wall.start.x) * ux + (point.y - wall.start.y) * uy;
  const ratio = Math.max(0, Math.min(1, rawT / wallLen));

  let anchorKind: 'start' | 'end' | 'face' = 'face';
  let alongOffsetM: number | undefined;
  if (rawT <= 0.04) {
    anchorKind = 'start';
    if (Math.abs(rawT) > 0.004) alongOffsetM = rawT;
  } else if (rawT >= wallLen - 0.04) {
    anchorKind = 'end';
    const over = rawT - wallLen;
    if (Math.abs(over) > 0.004) alongOffsetM = over;
  }

  return {
    wallId: wall.id,
    face,
    anchorKind,
    alongRatio: anchorKind === 'start' ? 0 : anchorKind === 'end' ? 1 : ratio,
    ...(alongOffsetM !== undefined ? { alongOffsetM } : {}),
  };
}

/**
 * Calcula o ponto 2D atual no mundo para uma DimensionReference sobre uma parede.
 */
export function getPointOnWallRef(ref: DimensionReference, wall: WallElement): Point2D {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const wallLen = Math.hypot(dx, dy) || 1;
  const ux = dx / wallLen;
  const uy = dy / wallLen;
  const nx = -uy;
  const ny = ux;
  const halfW = (wall.thickness || 0.15) / 2;

  const faceShift = ref.face === 'wall_ext' ? halfW : ref.face === 'wall_int' ? -halfW : 0;
  const longOff = ref.alongOffsetM ?? 0;

  let baseX: number;
  let baseY: number;
  if (ref.anchorKind === 'start') {
    baseX = wall.start.x + ux * longOff;
    baseY = wall.start.y + uy * longOff;
  } else if (ref.anchorKind === 'end') {
    baseX = wall.end.x + ux * longOff;
    baseY = wall.end.y + uy * longOff;
  } else {
    baseX = wall.start.x + dx * ref.alongRatio;
    baseY = wall.start.y + dy * ref.alongRatio;
  }

  return {
    x: baseX + nx * faceShift,
    y: baseY + ny * faceShift,
  };
}

/**
 * Resolve as coordenadas `start` e `end` atuais de uma cota associativa com base nas paredes vigentes.
 */
export function resolveDimensionPoints(
  dim: DimensionElement,
  walls: WallElement[]
): { start: Point2D; end: Point2D; valid: boolean } {
  if (!dim.startRef && !dim.endRef) {
    return { start: dim.start, end: dim.end, valid: true };
  }

  const wStart = dim.startRef ? walls.find((w) => w.id === dim.startRef!.wallId) : undefined;
  const wEnd = dim.endRef ? walls.find((w) => w.id === dim.endRef!.wallId) : undefined;

  // Se uma referência existia mas a parede foi removida, invalida a cota
  if ((dim.startRef && !wStart) || (dim.endRef && !wEnd)) {
    return { start: dim.start, end: dim.end, valid: false };
  }

  // Caso especial: medição entre duas paredes paralelas diferentes (ex: largura de cômodo / retângulo)
  if (wStart && wEnd && dim.startRef && dim.endRef && wStart.id !== wEnd.id) {
    const dx1 = wStart.end.x - wStart.start.x;
    const dy1 = wStart.end.y - wStart.start.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = wEnd.end.x - wEnd.start.x;
    const dy2 = wEnd.end.y - wEnd.start.y;
    const len2 = Math.hypot(dx2, dy2);

    if (len1 > 0.02 && len2 > 0.02) {
      const u1x = dx1 / len1;
      const u1y = dy1 / len1;
      const u2x = dx2 / len2;
      const u2y = dy2 / len2;
      const isParallel = Math.abs(u1x * u2x + u1y * u2y) >= 0.985;

      if (isParallel) {
        const p1 = getPointOnWallRef(dim.startRef, wStart);
        const p2Raw = getPointOnWallRef(dim.endRef, wEnd);

        const n1x = -u1y;
        const n1y = u1x;
        // Distância perpendicular exata da linha da face 1 até a linha da face 2
        const perpDist = (p2Raw.x - p1.x) * n1x + (p2Raw.y - p1.y) * n1y;

        if (Math.abs(perpDist) > 0.01) {
          const p2: Point2D = {
            x: p1.x + n1x * perpDist,
            y: p1.y + n1y * perpDist,
          };
          return { start: p1, end: p2, valid: true };
        }
      }
    }
  }

  const start = wStart && dim.startRef ? getPointOnWallRef(dim.startRef, wStart) : dim.start;
  const end = wEnd && dim.endRef ? getPointOnWallRef(dim.endRef, wEnd) : dim.end;

  return { start, end, valid: true };
}

/**
 * Sincroniza todas as cotas do projeto com o conjunto atual de paredes:
 * - Recalcula `start` e `end` de todas as cotas associativas
 * - Exclui automaticamente cotas cuja parede de referência foi removida (comportamento Revit)
 */
export function syncDimensionsWithWalls(
  dimensions: DimensionElement[],
  walls: WallElement[]
): DimensionElement[] {
  const synced: DimensionElement[] = [];

  for (const dim of dimensions) {
    if (dim.view === 'section' || (!dim.startRef && !dim.endRef)) {
      synced.push(dim);
      continue;
    }

    const res = resolveDimensionPoints(dim, walls);
    if (!res.valid) {
      // Parede de referência foi excluída -> remove a cota automaticamente
      continue;
    }

    synced.push({
      ...dim,
      start: res.start,
      end: res.end,
    });
  }

  return synced;
}

export type DrivingDimensionAction =
  | { action: 'move'; wallId: string; delta: Point2D }
  | { action: 'stretch'; wallId: string; newEnd: Point2D };

/**
 * Calcula a ação geométrica (mover ou esticar parede) quando o usuário edita diretamente
 * uma cota permanente vinculada à parede atualmente selecionada (Driving Dimension do Revit).
 */
export function computeDrivingDimensionEdit(
  dim: DimensionElement,
  selectedWallId: string,
  newValue: number,
  walls: WallElement[]
): DrivingDimensionAction | null {
  if (newValue < 0.01) return null;

  const res = resolveDimensionPoints(dim, walls);
  if (!res.valid) return null;

  const dx = res.end.x - res.start.x;
  const dy = res.end.y - res.start.y;
  const curLen = Math.hypot(dx, dy);
  if (curLen < 0.01) return null;

  const deltaVal = newValue - curLen;
  if (Math.abs(deltaVal) < 0.0005) return null;

  const isStartSel = dim.startRef?.wallId === selectedWallId;
  const isEndSel = dim.endRef?.wallId === selectedWallId;

  if (!isStartSel && !isEndSel) return null;

  // Caso 1: Cota mede o comprimento da própria parede selecionada -> estica ponta `end`
  if (isStartSel && isEndSel) {
    const wall = walls.find((w) => w.id === selectedWallId);
    if (!wall) return null;
    const wDx = wall.end.x - wall.start.x;
    const wDy = wall.end.y - wall.start.y;
    const wLen = Math.hypot(wDx, wDy);
    if (wLen < 0.01) return null;
    const targetLen = Math.max(0.2, newValue);
    return {
      action: 'stretch',
      wallId: selectedWallId,
      newEnd: {
        x: wall.start.x + (wDx / wLen) * targetLen,
        y: wall.start.y + (wDy / wLen) * targetLen,
      },
    };
  }

  // Caso 2: Apenas startRef está na parede selecionada -> move a parede na direção (start - end)
  const ux = dx / curLen;
  const uy = dy / curLen;

  if (isStartSel) {
    return {
      action: 'move',
      wallId: selectedWallId,
      delta: {
        x: -ux * deltaVal,
        y: -uy * deltaVal,
      },
    };
  }

  // Caso 3: Apenas endRef está na parede selecionada -> move a parede na direção (end - start)
  return {
    action: 'move',
    wallId: selectedWallId,
    delta: {
      x: ux * deltaVal,
      y: uy * deltaVal,
    },
  };
}
