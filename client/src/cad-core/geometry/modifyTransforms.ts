import type { BIMElement, Point2D, WallElement } from '../types';

export interface BIMElementsCollection {
  walls: any[];
  doors: any[];
  windows: any[];
  floors: any[];
  roofs: any[];
  columns: any[];
  blocks: any[];
  stairs: any[];
  railings: any[];
  rooms: any[];
  roomSeparators: any[];
  dimensions: any[];
  spotElevations: any[];
  textNotes: any[];
  detailLines: any[];
  filledRegions: any[];
  northArrows: any[];
  siteBoundaries: any[];
  sections: any[];
}

export function rotatePoint(p: Point2D, pivot: Point2D, angleRad: number): Point2D {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const dx = p.x - pivot.x;
  const dy = p.y - pivot.y;
  return {
    x: Number((pivot.x + dx * cos - dy * sin).toFixed(5)),
    y: Number((pivot.y + dx * sin + dy * cos).toFixed(5)),
  };
}

export function mirrorPoint(p: Point2D, axisP1: Point2D, axisP2: Point2D): Point2D {
  const dx = axisP2.x - axisP1.x;
  const dy = axisP2.y - axisP1.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return { ...p };
  const t = ((p.x - axisP1.x) * dx + (p.y - axisP1.y) * dy) / lenSq;
  const projX = axisP1.x + t * dx;
  const projY = axisP1.y + t * dy;
  return {
    x: Number((2 * projX - p.x).toFixed(5)),
    y: Number((2 * projY - p.y).toFixed(5)),
  };
}

function normalizeDeg(deg: number): number {
  const n = deg % 360;
  return n < 0 ? n + 360 : n;
}

/**
 * Desloca um elemento BIM por (dx, dy) sem alterar seu ID.
 */
export function translateElement<T extends BIMElement>(el: T, dx: number, dy: number): T {
  const shift = (p: Point2D): Point2D => ({
    x: Number((p.x + dx).toFixed(5)),
    y: Number((p.y + dy).toFixed(5)),
  });

  switch (el.type) {
    case 'wall':
    case 'stair':
    case 'roomSeparator':
    case 'detailLine':
    case 'section':
      return { ...el, start: shift(el.start), end: shift(el.end) };
    case 'dimension':
      return {
        ...el,
        start: shift(el.start),
        end: shift(el.end),
        startRef: undefined,
        endRef: undefined,
      };
    case 'floor':
    case 'roof':
    case 'room':
    case 'filledRegion':
    case 'siteBoundary':
      return { ...el, polygon: el.polygon.map(shift) };
    case 'railing':
      return { ...el, points: el.points.map(shift) };
    case 'column':
    case 'block':
    case 'spotElevation':
    case 'textNote':
    case 'northArrow':
      return { ...el, position: shift(el.position) };
    case 'door':
    case 'window':
      // Portas e janelas acompanham a parede hospedeira via wallId + offsetRatio
      return { ...el };
    default:
      return { ...el };
  }
}

/**
 * Rotaciona um elemento BIM em torno de `pivot` por `angleRad` (anti-horário em coordenadas mundo Y-up).
 */
export function rotateElement<T extends BIMElement>(el: T, pivot: Point2D, angleRad: number): T {
  const angleDeg = (angleRad * 180) / Math.PI;
  const rot = (p: Point2D) => rotatePoint(p, pivot, angleRad);

  switch (el.type) {
    case 'wall':
    case 'stair':
    case 'roomSeparator':
    case 'detailLine':
    case 'section':
      return { ...el, start: rot(el.start), end: rot(el.end) };
    case 'dimension':
      return {
        ...el,
        start: rot(el.start),
        end: rot(el.end),
        startRef: undefined,
        endRef: undefined,
      };
    case 'floor':
    case 'room':
    case 'filledRegion':
    case 'siteBoundary':
      return { ...el, polygon: el.polygon.map(rot) };
    case 'roof':
      return {
        ...el,
        polygon: el.polygon.map(rot),
        slopeDirectionDeg: normalizeDeg((el.slopeDirectionDeg ?? 0) + angleDeg),
      };
    case 'railing':
      return { ...el, points: el.points.map(rot) };
    case 'column':
      return {
        ...el,
        position: rot(el.position),
        rotation: normalizeDeg((el.rotation ?? 0) + angleDeg),
      };
    case 'block':
      return {
        ...el,
        position: rot(el.position),
        rotation: normalizeDeg((el.rotation ?? 0) + angleDeg),
      };
    case 'northArrow':
      return {
        ...el,
        position: rot(el.position),
        rotation: normalizeDeg((el.rotation ?? 0) + angleDeg),
      };
    case 'textNote':
      return {
        ...el,
        position: rot(el.position),
        rotation: normalizeDeg((el.rotation ?? 0) + angleDeg),
      };
    case 'spotElevation':
      return { ...el, position: rot(el.position) };
    case 'door':
    case 'window':
      return { ...el };
    default:
      return { ...el };
  }
}

/**
 * Espelha um elemento BIM pelo eixo definido por `axisP1 -> axisP2`.
 * Para portas, inverte `flipFacing` para refletir o lado real de abertura em relação à parede espelhada;
 * para escadas em L/U, inverte `turnDirection`.
 */
export function mirrorElement<T extends BIMElement>(el: T, axisP1: Point2D, axisP2: Point2D): T {
  const mir = (p: Point2D) => mirrorPoint(p, axisP1, axisP2);
  const axisAngleDeg = (Math.atan2(axisP2.y - axisP1.y, axisP2.x - axisP1.x) * 180) / Math.PI;
  const mirrorAngleDeg = (deg: number) => normalizeDeg(2 * axisAngleDeg - deg);

  switch (el.type) {
    case 'wall':
    case 'roomSeparator':
    case 'detailLine':
      return { ...el, start: mir(el.start), end: mir(el.end) };
    case 'section':
      return {
        ...el,
        start: mir(el.start),
        end: mir(el.end),
        direction: el.direction === -1 ? 1 : -1,
      };
    case 'dimension':
      return {
        ...el,
        start: mir(el.start),
        end: mir(el.end),
        offset: -el.offset,
        startRef: undefined,
        endRef: undefined,
      };
    case 'stair':
      return {
        ...el,
        start: mir(el.start),
        end: mir(el.end),
        turnDirection: el.turnDirection === 'left' ? 'right' : 'left',
      };
    case 'floor':
    case 'room':
    case 'filledRegion':
    case 'siteBoundary':
      return { ...el, polygon: [...el.polygon.map(mir)].reverse() };
    case 'roof':
      return {
        ...el,
        polygon: [...el.polygon.map(mir)].reverse(),
        slopeDirectionDeg: mirrorAngleDeg(el.slopeDirectionDeg ?? 0),
      };
    case 'railing':
      return { ...el, points: el.points.map(mir) };
    case 'column':
      return {
        ...el,
        position: mir(el.position),
        rotation: mirrorAngleDeg(el.rotation ?? 0),
      };
    case 'block':
      return {
        ...el,
        position: mir(el.position),
        rotation: mirrorAngleDeg(el.rotation ?? 0),
      };
    case 'northArrow':
      return {
        ...el,
        position: mir(el.position),
        rotation: mirrorAngleDeg(el.rotation ?? 0),
      };
    case 'textNote':
      return {
        ...el,
        position: mir(el.position),
      };
    case 'spotElevation':
      return { ...el, position: mir(el.position) };
    case 'door':
      return {
        ...el,
        flipFacing: !el.flipFacing,
      };
    case 'window':
      return { ...el };
    default:
      return { ...el };
  }
}

/**
 * Clona um elemento com novo ID, atualizando `wallId` (se a parede hospedeira foi clonada junto)
 * e opcionalmente `levelId` (para "Colar Alinhado a Outro Pavimento").
 */
export function cloneElementWithNewId<T extends BIMElement>(
  el: T,
  newId: string,
  wallIdMap: Map<string, string>,
  targetLevelId?: string
): T {
  const cloned = JSON.parse(JSON.stringify(el)) as T;
  (cloned as any).id = newId;
  (cloned as any).pinned = false;
  if (targetLevelId && 'levelId' in cloned) {
    (cloned as any).levelId = targetLevelId;
  }
  if ((cloned.type === 'door' || cloned.type === 'window') && wallIdMap.has(cloned.wallId)) {
    (cloned as any).wallId = wallIdMap.get(cloned.wallId)!;
  }
  if (cloned.type === 'dimension') {
    (cloned as any).startRef = undefined;
    (cloned as any).endRef = undefined;
  }
  return cloned;
}

/**
 * Calcula o centro geométrico (bounding box center) de um conjunto de elementos selecionados.
 */
export function computeElementsCentroid(
  ids: string[],
  elements: BIMElementsCollection
): Point2D | null {
  const idSet = new Set(ids);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const addPt = (p: Point2D) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  };

  const scan = (list: any[]) => {
    for (const el of list) {
      if (!idSet.has(el.id)) continue;
      if (el.start && el.end) {
        addPt(el.start);
        addPt(el.end);
      } else if (el.position) {
        addPt(el.position);
      } else if (Array.isArray(el.polygon)) {
        el.polygon.forEach(addPt);
      } else if (Array.isArray(el.points)) {
        el.points.forEach(addPt);
      } else if (el.wallId) {
        const host: WallElement | undefined = elements.walls.find((w: WallElement) => w.id === el.wallId);
        if (host) {
          addPt({
            x: host.start.x + (host.end.x - host.start.x) * (el.offsetRatio ?? 0.5),
            y: host.start.y + (host.end.y - host.start.y) * (el.offsetRatio ?? 0.5),
          });
        }
      }
    }
  };

  scan(elements.walls);
  scan(elements.doors);
  scan(elements.windows);
  scan(elements.floors);
  scan(elements.roofs);
  scan(elements.columns);
  scan(elements.blocks);
  scan(elements.stairs);
  scan(elements.railings);
  scan(elements.rooms);
  scan(elements.roomSeparators);
  scan(elements.dimensions);
  scan(elements.spotElevations);
  scan(elements.textNotes);
  scan(elements.detailLines);
  scan(elements.filledRegions);
  scan(elements.northArrows);
  scan(elements.siteBoundaries);
  scan(elements.sections);

  if (!Number.isFinite(minX)) return null;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}
