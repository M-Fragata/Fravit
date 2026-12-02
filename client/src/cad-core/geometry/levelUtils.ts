import type { BIMLevel, RoofElement, StairElement } from '../types';

export function getSortedLevels(levels: BIMLevel[]): BIMLevel[] {
  return [...levels].sort((a, b) => a.elevation - b.elevation);
}

export function getLevelById(levels: BIMLevel[], levelId: string): BIMLevel | undefined {
  return levels.find((l) => l.id === levelId);
}

export function getLevelElevation(levels: BIMLevel[], levelId: string): number {
  return getLevelById(levels, levelId)?.elevation ?? 0;
}

export function getLevelAbove(levels: BIMLevel[], levelId: string): BIMLevel | null {
  const sorted = getSortedLevels(levels);
  const idx = sorted.findIndex((l) => l.id === levelId);
  if (idx === -1 || idx >= sorted.length - 1) return null;
  return sorted[idx + 1];
}

export function getLevelBelow(levels: BIMLevel[], levelId: string): BIMLevel | null {
  const sorted = getSortedLevels(levels);
  const idx = sorted.findIndex((l) => l.id === levelId);
  if (idx <= 0) return null;
  return sorted[idx - 1];
}

/**
 * Resolve o ID do nível exibido em Subjacência (Underlay) na Planta 2D.
 * - 'none': desativado
 * - 'auto': mostra automaticamente o pavimento imediatamente abaixo (quando existir)
 * - '<levelId>': mostra o nível específico escolhido (desde que diferente do ativo)
 */
export function resolveUnderlayLevelId(
  underlayMode: string,
  activeLevelId: string,
  levels: BIMLevel[]
): string | null {
  if (!underlayMode || underlayMode === 'none') return null;
  if (underlayMode === 'auto') {
    return getLevelBelow(levels, activeLevelId)?.id ?? null;
  }
  if (underlayMode === activeLevelId) return null;
  return levels.some((l) => l.id === underlayMode) ? underlayMode : null;
}

export interface VerticalBounds {
  baseZ: number;
  topZ: number;
  height: number;
}

/**
 * Calcula cota de base (baseZ), topo (topZ) e altura efetiva de paredes ou pilares,
 * respeitando Base Offset, Top Constraint (topLevelId) e Top Offset no padrão Revit.
 */
export function getVerticalBounds(
  el: {
    levelId: string;
    height: number;
    baseOffset?: number;
    topLevelId?: string | null;
    topOffset?: number;
  },
  levels: BIMLevel[]
): VerticalBounds {
  const baseLvl = getLevelById(levels, el.levelId);
  const baseZ = (baseLvl?.elevation ?? 0) + (el.baseOffset ?? 0);

  if (el.topLevelId) {
    const topLvl = getLevelById(levels, el.topLevelId);
    if (topLvl) {
      const topZ = topLvl.elevation + (el.topOffset ?? 0);
      const height = Math.max(0.15, topZ - baseZ);
      return { baseZ, topZ: baseZ + height, height };
    }
  }

  const fallbackHeight = baseLvl && baseLvl.height > 0.1 ? baseLvl.height : 2.8;
  const height = Math.max(0.15, el.height || fallbackHeight);
  return { baseZ, topZ: baseZ + height, height };
}

/**
 * Calcula o desnível real (totalRise) vencido por uma escada:
 * 1) Se conectada a topLevelId -> diferença real de cotas entre o nível de chegada e a base da escada;
 * 2) Senão se totalRise estiver definido -> usa o valor explícito (ex: 0.75m p/ degraus de jardim);
 * 3) Senão -> diferença até o nível acima ou pé-direito do nível base.
 */
export function getStairTotalRise(stair: StairElement, levels: BIMLevel[]): number {
  const baseLvl = getLevelById(levels, stair.levelId);
  const baseZ = (baseLvl?.elevation ?? 0) + (stair.baseOffset ?? 0);

  if (stair.topLevelId) {
    const topLvl = getLevelById(levels, stair.topLevelId);
    if (topLvl && topLvl.elevation > baseZ + 0.1) {
      return topLvl.elevation - baseZ;
    }
  }

  if (stair.totalRise !== undefined && stair.totalRise > 0.1) {
    return stair.totalRise;
  }

  const above = getLevelAbove(levels, stair.levelId);
  if (above && above.elevation > baseZ + 0.1) {
    return above.elevation - baseZ;
  }

  return baseLvl && baseLvl.height > 0.1 ? baseLvl.height : 2.8;
}

/**
 * Calcula a cota Z da linha de beiral/base do telhado no espaço 3D.
 */
export function getRoofBaseZ(roof: RoofElement, levels: BIMLevel[]): number {
  const baseLvl = getLevelById(levels, roof.levelId);
  const defaultOffset = baseLvl && baseLvl.height > 0.1 ? baseLvl.height : 0;
  const offset = roof.baseOffset !== undefined ? roof.baseOffset : defaultOffset;
  return (baseLvl?.elevation ?? 0) + offset;
}
