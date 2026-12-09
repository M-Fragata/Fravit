import type {
  BIMLevel,
  BlockElement,
  ColumnElement,
  DetailLineElement,
  DimensionElement,
  DoorElement,
  FilledRegionElement,
  FloorElement,
  NorthArrowElement,
  Point2D,
  RailingElement,
  RoofElement,
  RoomElement,
  RoomSeparatorElement,
  SectionElement,
  SiteBoundaryElement,
  SpotElevationElement,
  StairElement,
  TextNoteElement,
  WallElement,
  WindowElement,
} from '../types';
import {
  computeDoorTagWorldPos,
  computeWindowTagWorldPos,
  formatOpeningFractionTag,
} from './annotations2D';
import { getBlockCatalogItem } from './blockLibrary';
import { resolveDimensionPoints } from './associativeDimensions';
import { computeRoofOverlay2D } from './roofGeometry';
import { getRoomLabelWorldPos } from './roomDetection';
import { computeStairGeometry } from './stairGeometry';
import { PAPER_MM_SPEC } from './viewDisplay';

export type HitCandidateKind = 'element' | 'door_tag' | 'window_tag';

export type PlanElementCategory =
  | 'wall'
  | 'door'
  | 'window'
  | 'column'
  | 'block'
  | 'spotElevation'
  | 'textNote'
  | 'northArrow'
  | 'detailLine'
  | 'railing'
  | 'roomSeparator'
  | 'stair'
  | 'dimension'
  | 'section'
  | 'room'
  | 'filledRegion'
  | 'floor'
  | 'roof'
  | 'siteBoundary';

export interface HitCandidate {
  key: string;
  id: string;
  kind: HitCandidateKind;
  elementType: PlanElementCategory;
  label: string;
  apertureType?: 'door' | 'window';
  tagBox?: { x: number; y: number; w: number; h: number };
}

export interface PlanHitContext {
  levelWalls: WallElement[];
  levelDoors: DoorElement[];
  levelWindows: WindowElement[];
  levelColumns: ColumnElement[];
  levelBlocks: BlockElement[];
  levelSpotElevations: SpotElevationElement[];
  levelTextNotes: TextNoteElement[];
  levelNorthArrows: NorthArrowElement[];
  levelDetailLines: DetailLineElement[];
  levelRailings: RailingElement[];
  levelSeparators: RoomSeparatorElement[];
  levelStairs: StairElement[];
  levelDimensions: DimensionElement[];
  sections: SectionElement[];
  levelRooms: RoomElement[];
  levelFilledRegions: FilledRegionElement[];
  levelFloors: FloorElement[];
  levelRoofs: RoofElement[];
  allSiteBoundaries: SiteBoundaryElement[];
  levels: BIMLevel[];
  showOpeningTags: boolean;
  zoom: number;
  pxPerMm: number;
  worldToScreen: (x: number, y: number) => Point2D;
}

export function distToSegment2D(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function isPointInPolygon2D(pt: Point2D, poly: Point2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Calcula a caixa exata (em pixels de tela) da tag de fração de uma porta ou janela,
 * acompanhando a escala real de papel (pxPerMm) para clique e hover precisos em qualquer zoom.
 */
export function computeOpeningTagHitBoxPx(
  centerScreen: Point2D,
  widthM: number,
  heightM: number,
  sillHeightM: number | undefined,
  pxPerMm: number
): { x: number; y: number; w: number; h: number } {
  const frac = formatOpeningFractionTag(widthM, heightM, sillHeightM, undefined);
  const numFont = Math.max(6, PAPER_MM_SPEC.openingFont * pxPerMm);
  const sillFont = Math.max(5.5, PAPER_MM_SPEC.openingSillFont * pxPerMm);
  const maxChars = Math.max(frac.widthText.length, frac.heightText.length);
  const fracW = maxChars * numFont * 0.64 + numFont * 0.45;
  const sillW = frac.sillText ? frac.sillText.length * sillFont * 0.64 + numFont * 0.4 : 0;
  const totalW = Math.max(24, fracW + sillW + 10);
  const totalH = Math.max(22, numFont * 2.45 + 8);
  return {
    x: centerScreen.x - totalW / 2,
    y: centerScreen.y - totalH / 2,
    w: totalW,
    h: totalH,
  };
}

/**
 * Hit-test geométrico real de Janela 2D: testa o retângulo orientado alinhado à parede
 * (largura da janela × espessura da parede + margem fina) e a projeção basculante, se houver.
 */
export function hitTestWindow2D(
  p: Point2D,
  win: WindowElement,
  host: WallElement,
  tolM: number
): boolean {
  const dx = host.end.x - host.start.x;
  const dy = host.end.y - host.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.05) return false;
  const ux = dx / len;
  const uy = dy / len;
  const perpX = -uy;
  const perpY = ux;
  const cx = host.start.x + ux * (win.offsetRatio * len);
  const cy = host.start.y + uy * (win.offsetRatio * len);

  const relX = p.x - cx;
  const relY = p.y - cy;
  const along = relX * ux + relY * uy;
  const perp = relX * perpX + relY * perpY;

  const halfW = win.width / 2;
  const halfT = host.thickness / 2;

  if (Math.abs(along) <= halfW + tolM && Math.abs(perp) <= halfT + tolM) {
    return true;
  }

  if (win.category === 'Basculante') {
    const proj = host.thickness * 0.85;
    if (Math.abs(along) <= halfW + tolM && perp >= -tolM && perp <= proj + tolM) {
      return true;
    }
  }

  return false;
}

/**
 * Hit-test geométrico real de Porta 2D: testa o vão na parede + folha(s) + arco(s) de giro
 * (Giro, Pivotante, Dupla, Correr, Vão Livre), sem usar círculo gigante.
 */
export function hitTestDoor2D(
  p: Point2D,
  door: DoorElement,
  host: WallElement,
  tolM: number
): boolean {
  const dx = host.end.x - host.start.x;
  const dy = host.end.y - host.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.05) return false;
  const ux = dx / len;
  const uy = dy / len;
  const perpX = -uy;
  const perpY = ux;
  const cx = host.start.x + ux * (door.offsetRatio * len);
  const cy = host.start.y + uy * (door.offsetRatio * len);

  const relX = p.x - cx;
  const relY = p.y - cy;
  const along = relX * ux + relY * uy;
  const perp = relX * perpX + relY * perpY;

  const halfW = door.width / 2;
  const halfT = host.thickness / 2;

  // 1. Vão / batente sobre a parede
  if (Math.abs(along) <= halfW + tolM && Math.abs(perp) <= halfT + tolM) {
    return true;
  }

  const cat = door.category || 'Giro';
  if (cat === 'Correr' || cat === 'VaoLivre') {
    return false;
  }

  const facingSign = door.flipFacing ? -1 : 1;

  if (cat === 'Dupla') {
    const leafW = door.width / 2;
    const hLeft = { x: cx - ux * halfW, y: cy - uy * halfW };
    const hRight = { x: cx + ux * halfW, y: cy + uy * halfW };
    const tipL = { x: hLeft.x + perpX * leafW * facingSign, y: hLeft.y + perpY * leafW * facingSign };
    const tipR = { x: hRight.x + perpX * leafW * facingSign, y: hRight.y + perpY * leafW * facingSign };
    if (distToSegment2D(p, hLeft, tipL) <= tolM || distToSegment2D(p, hRight, tipR) <= tolM) {
      return true;
    }
    // Arcos de 90° das 2 folhas
    const dL = Math.hypot(p.x - hLeft.x, p.y - hLeft.y);
    if (Math.abs(dL - leafW) <= tolM && perp * facingSign >= -tolM && along >= -halfW - tolM && along <= tolM) {
      return true;
    }
    const dR = Math.hypot(p.x - hRight.x, p.y - hRight.y);
    if (Math.abs(dR - leafW) <= tolM && perp * facingSign >= -tolM && along <= halfW + tolM && along >= -tolM) {
      return true;
    }
    return false;
  }

  // Porta de Giro / Pivotante: folha + arco de 90°
  const isLeftHinge = !door.flipHand;
  const hinge = isLeftHinge
    ? { x: cx - ux * halfW, y: cy - uy * halfW }
    : { x: cx + ux * halfW, y: cy + uy * halfW };
  const leafEnd = {
    x: hinge.x + perpX * door.width * facingSign,
    y: hinge.y + perpY * door.width * facingSign,
  };

  // Folha da porta
  if (distToSegment2D(p, hinge, leafEnd) <= tolM) {
    return true;
  }

  // Arco de abertura (próximo à circunferência de raio door.width no quadrante de giro)
  const hRelX = p.x - hinge.x;
  const hRelY = p.y - hinge.y;
  const hAlong = hRelX * ux + hRelY * uy;
  const hPerp = hRelX * perpX + hRelY * perpY;
  const alongSign = isLeftHinge ? 1 : -1;
  const distFromHinge = Math.hypot(hAlong, hPerp);
  if (
    Math.abs(distFromHinge - door.width) <= tolM * 1.15 &&
    hAlong * alongSign >= -tolM &&
    hPerp * facingSign >= -tolM
  ) {
    return true;
  }

  return false;
}

/**
 * Hit-test geométrico real de Bloco/Mobiliário 2D (retângulo rotacionado exato).
 */
export function hitTestBlock2D(p: Point2D, blk: BlockElement, tolM: number): boolean {
  const rad = ((blk.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - blk.position.x;
  const dy = p.y - blk.position.y;
  // Rotaciona no sentido inverso do bloco para testar no frame local
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  return Math.abs(lx) <= blk.width / 2 + tolM && Math.abs(ly) <= blk.depth / 2 + tolM;
}

/**
 * Hit-test geométrico real de Pilar 2D (círculo exato ou retângulo rotacionado exato).
 */
export function hitTestColumn2D(p: Point2D, col: ColumnElement, tolM: number): boolean {
  if (col.shape === 'circular') {
    return Math.hypot(p.x - col.position.x, p.y - col.position.y) <= col.width / 2 + tolM;
  }
  const rad = ((col.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - col.position.x;
  const dy = p.y - col.position.y;
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  return Math.abs(lx) <= col.width / 2 + tolM && Math.abs(ly) <= col.depth / 2 + tolM;
}

/**
 * Hit-test real de Cota 2D: testa a linha de dimensão deslocada (offset) e as linhas de chamada,
 * não apenas a linha-base invisível entre os pontos de referência na parede.
 */
export function hitTestDimension2D(
  p: Point2D,
  dim: DimensionElement,
  levelWalls: WallElement[],
  tolM: number
): boolean {
  const resolved = resolveDimensionPoints(dim, levelWalls);
  if (!resolved.valid) return false;
  const s = resolved.start;
  const e = resolved.end;
  const dx = e.x - s.x;
  const dy = e.y - s.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.03) return false;
  const nx = -dy / len;
  const ny = dx / len;
  const off = dim.offset ?? 0.4;
  const c1 = { x: s.x + nx * off, y: s.y + ny * off };
  const c2 = { x: e.x + nx * off, y: e.y + ny * off };

  if (distToSegment2D(p, c1, c2) <= tolM * 1.4) return true;
  if (distToSegment2D(p, s, c1) <= tolM * 0.9) return true;
  if (distToSegment2D(p, e, c2) <= tolM * 0.9) return true;
  return false;
}

/**
 * Coleta TODOS os elementos (e tags de abertura) sob o cursor na Planta 2D em ordem de prioridade Revit,
 * permitindo pré-destaque ao passar o mouse e ciclagem instantânea com Tab / Shift+Tab.
 */
export function collectPlanHitCandidates(
  p: Point2D,
  screenPt: Point2D,
  ctx: PlanHitContext
): HitCandidate[] {
  const candidates: HitCandidate[] = [];
  const seen = new Set<string>();
  const push = (c: HitCandidate) => {
    if (seen.has(c.key)) return;
    seen.add(c.key);
    candidates.push(c);
  };

  // Tolerância adaptativa ao zoom (~8px na tela, limitada em metros para nunca invadir vizinhos)
  const tolPxM = Math.max(0.05, Math.min(0.22, 8 / Math.max(ctx.zoom, 10)));

  // 1. Tags de Porta e Janela (caixa exata adaptada à escala) — prioridade máxima para facilitar arraste
  if (ctx.showOpeningTags) {
    for (const door of ctx.levelDoors) {
      if (door.showTag === false) continue;
      const host = ctx.levelWalls.find((w) => w.id === door.wallId);
      if (!host) continue;
      const tagW = computeDoorTagWorldPos(door, host);
      if (!tagW) continue;
      const tagS = ctx.worldToScreen(tagW.x, tagW.y);
      const box = computeOpeningTagHitBoxPx(tagS, door.width, door.height, undefined, ctx.pxPerMm);
      if (
        screenPt.x >= box.x &&
        screenPt.x <= box.x + box.w &&
        screenPt.y >= box.y &&
        screenPt.y <= box.y + box.h
      ) {
        const wStr = door.width < 1 ? `${Math.round(door.width * 100)}` : door.width.toFixed(2);
        push({
          key: `door_tag:${door.id}`,
          id: door.id,
          kind: 'door_tag',
          elementType: 'door',
          apertureType: 'door',
          label: `Tag Porta ${wStr}/${door.height.toFixed(2)}`,
          tagBox: box,
        });
      }
    }

    for (const win of ctx.levelWindows) {
      if (win.showTag === false) continue;
      const host = ctx.levelWalls.find((w) => w.id === win.wallId);
      if (!host) continue;
      const tagW = computeWindowTagWorldPos(win, host);
      if (!tagW) continue;
      const tagS = ctx.worldToScreen(tagW.x, tagW.y);
      const sillForTag = win.showSillInTag ? win.sillHeight : undefined;
      const box = computeOpeningTagHitBoxPx(tagS, win.width, win.height, sillForTag, ctx.pxPerMm);
      if (
        screenPt.x >= box.x &&
        screenPt.x <= box.x + box.w &&
        screenPt.y >= box.y &&
        screenPt.y <= box.y + box.h
      ) {
        const wStr = win.width < 1 ? `${Math.round(win.width * 100)}` : win.width.toFixed(2);
        push({
          key: `window_tag:${win.id}`,
          id: win.id,
          kind: 'window_tag',
          elementType: 'window',
          apertureType: 'window',
          label: `Tag Janela ${wStr}/${win.height.toFixed(2)}`,
          tagBox: box,
        });
      }
    }
  }

  // 2. Portas (geometria real: vão + folha + arco)
  for (const door of ctx.levelDoors) {
    const host = ctx.levelWalls.find((w) => w.id === door.wallId);
    if (!host) continue;
    if (hitTestDoor2D(p, door, host, tolPxM)) {
      push({
        key: `el:${door.id}`,
        id: door.id,
        kind: 'element',
        elementType: 'door',
        apertureType: 'door',
        label: `Porta ${door.category || 'Giro'} (${door.width.toFixed(2)}×${door.height.toFixed(2)}m)`,
      });
    }
  }

  // 3. Janelas (geometria real: retângulo orientado na parede + projeção basculante)
  for (const win of ctx.levelWindows) {
    const host = ctx.levelWalls.find((w) => w.id === win.wallId);
    if (!host) continue;
    if (hitTestWindow2D(p, win, host, tolPxM)) {
      push({
        key: `el:${win.id}`,
        id: win.id,
        kind: 'element',
        elementType: 'window',
        apertureType: 'window',
        label: `Janela ${win.category || 'Correr'} (${win.width.toFixed(2)}×${win.height.toFixed(2)}m)`,
      });
    }
  }

  // 4. Pilares (círculo ou retângulo rotacionado exato)
  for (const col of ctx.levelColumns) {
    if (hitTestColumn2D(p, col, tolPxM)) {
      push({
        key: `el:${col.id}`,
        id: col.id,
        kind: 'element',
        elementType: 'column',
        label: `Pilar (${col.width.toFixed(2)}×${col.depth.toFixed(2)}m)`,
      });
    }
  }

  // 5. Anotações pontuais: Cotas de Nível, Textos, Norte
  for (const sp of ctx.levelSpotElevations) {
    if (Math.hypot(p.x - sp.position.x, p.y - sp.position.y) <= Math.max(0.28, tolPxM * 2.2)) {
      push({
        key: `el:${sp.id}`,
        id: sp.id,
        kind: 'element',
        elementType: 'spotElevation',
        label: `Cota de Nível (${sp.elevation >= 0 ? '+' : ''}${sp.elevation.toFixed(2)}m)`,
      });
    }
  }
  for (const tn of ctx.levelTextNotes) {
    if (Math.hypot(p.x - tn.position.x, p.y - tn.position.y) <= Math.max(0.45, tolPxM * 3)) {
      const preview = (tn.text || 'Texto').split('\n')[0].slice(0, 22);
      push({
        key: `el:${tn.id}`,
        id: tn.id,
        kind: 'element',
        elementType: 'textNote',
        label: `Texto: "${preview}"`,
      });
    }
  }
  for (const na of ctx.levelNorthArrows) {
    if (Math.hypot(p.x - na.position.x, p.y - na.position.y) <= Math.max(0.42, tolPxM * 2.5)) {
      push({
        key: `el:${na.id}`,
        id: na.id,
        kind: 'element',
        elementType: 'northArrow',
        label: 'Rosa dos Ventos (Norte)',
      });
    }
  }

  // 6. Blocos / Mobiliário (retângulo rotacionado exato)
  for (const blk of ctx.levelBlocks) {
    if (hitTestBlock2D(p, blk, tolPxM * 0.7)) {
      const cat = getBlockCatalogItem(blk.blockType);
      push({
        key: `el:${blk.id}`,
        id: blk.id,
        kind: 'element',
        elementType: 'block',
        label: blk.label || cat.name,
      });
    }
  }

  // 7. Linhas de Detalhe, Guarda-Corpos e Separadores
  for (const dl of ctx.levelDetailLines) {
    if (distToSegment2D(p, dl.start, dl.end) <= tolPxM * 1.2) {
      push({
        key: `el:${dl.id}`,
        id: dl.id,
        kind: 'element',
        elementType: 'detailLine',
        label: 'Linha de Detalhe',
      });
    }
  }
  for (const rl of ctx.levelRailings) {
    for (let i = 0; i < rl.points.length - 1; i++) {
      if (distToSegment2D(p, rl.points[i], rl.points[i + 1]) <= tolPxM * 1.2) {
        push({
          key: `el:${rl.id}`,
          id: rl.id,
          kind: 'element',
          elementType: 'railing',
          label: rl.style === 'parapet' ? 'Mureta / Parapeito' : 'Guarda-Corpo',
        });
        break;
      }
    }
  }
  for (const sep of ctx.levelSeparators) {
    if (distToSegment2D(p, sep.start, sep.end) <= tolPxM * 1.2) {
      push({
        key: `el:${sep.id}`,
        id: sep.id,
        kind: 'element',
        elementType: 'roomSeparator',
        label: 'Separador de Ambiente',
      });
    }
  }

  // 8. Cotas (linha deslocada + linhas de extensão) e Linhas de Corte
  for (const dim of ctx.levelDimensions) {
    if (dim.view && dim.view !== 'plan') continue;
    if (hitTestDimension2D(p, dim, ctx.levelWalls, tolPxM)) {
      const res = resolveDimensionPoints(dim, ctx.levelWalls);
      const lenM = Math.hypot(res.end.x - res.start.x, res.end.y - res.start.y);
      push({
        key: `el:${dim.id}`,
        id: dim.id,
        kind: 'element',
        elementType: 'dimension',
        label: `Cota (${lenM.toFixed(2)}m)`,
      });
    }
  }
  for (const sec of ctx.sections) {
    if (distToSegment2D(p, sec.start, sec.end) <= tolPxM * 1.5) {
      push({
        key: `el:${sec.id}`,
        id: sec.id,
        kind: 'element',
        elementType: 'section',
        label: sec.name || 'Linha de Corte',
      });
    }
  }

  // 9. Paredes (espessura real + margem fina)
  for (const wall of ctx.levelWalls) {
    const d = distToSegment2D(p, wall.start, wall.end);
    if (d <= wall.thickness / 2 + tolPxM) {
      const lenM = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
      push({
        key: `el:${wall.id}`,
        id: wall.id,
        kind: 'element',
        elementType: 'wall',
        label: `Parede (${lenM.toFixed(2)}m × ${(wall.thickness * 100).toFixed(0)}cm)`,
      });
    }
  }

  // 10. Escadas (polígonos de degraus e patamar)
  for (const st of ctx.levelStairs) {
    const geom = computeStairGeometry(st, ctx.levels);
    if (geom.blocks.some((b) => isPointInPolygon2D(p, b.corners))) {
      push({
        key: `el:${st.id}`,
        id: st.id,
        kind: 'element',
        elementType: 'stair',
        label: `Escada (${geom.stepsCount} degraus)`,
      });
    }
  }

  // 11. Bordas do Terreno / Lote
  for (const sb of ctx.allSiteBoundaries) {
    if (sb.polygon.length < 3) continue;
    for (let i = 0; i < sb.polygon.length; i++) {
      const a = sb.polygon[i];
      const b = sb.polygon[(i + 1) % sb.polygon.length];
      if (distToSegment2D(p, a, b) <= tolPxM * 1.5) {
        push({
          key: `el:${sb.id}`,
          id: sb.id,
          kind: 'element',
          elementType: 'siteBoundary',
          label: sb.streetName ? `Terreno (${sb.streetName})` : 'Terreno / Divisa',
        });
        break;
      }
    }
  }

  // 12. Regiões Preenchidas (Hachuras) e Telhados
  for (const fr of ctx.levelFilledRegions) {
    if (isPointInPolygon2D(p, fr.polygon)) {
      push({
        key: `el:${fr.id}`,
        id: fr.id,
        kind: 'element',
        elementType: 'filledRegion',
        label: `Hachura (${fr.pattern})`,
      });
    }
  }
  for (const rf of ctx.levelRoofs) {
    const ov = computeRoofOverlay2D(rf);
    const poly = ov.eavesPolygon.length >= 3 ? ov.eavesPolygon : rf.polygon;
    if (isPointInPolygon2D(p, poly)) {
      push({
        key: `el:${rf.id}`,
        id: rf.id,
        kind: 'element',
        elementType: 'roof',
        label: rf.typeName || `Telhado (${rf.pitch}%)`,
      });
    }
  }

  // 13. Ambientes (Rooms) — reconhece tanto clique direto na etiqueta (mesmo fora do polígono) quanto no polígono
  for (const rm of ctx.levelRooms) {
    const lblWorld = getRoomLabelWorldPos(rm);
    const lblScreen = ctx.worldToScreen(lblWorld.x, lblWorld.y);
    const titleFs = Math.max(8, 2.4 * ctx.pxPerMm);
    const halfW = Math.max(24, (rm.name.length * titleFs * 0.34) + 10);
    const halfH = Math.max(14, titleFs * 1.35);
    const hitLabel =
      Math.abs(screenPt.x - lblScreen.x) <= halfW && Math.abs(screenPt.y - lblScreen.y) <= halfH;
    if (hitLabel || isPointInPolygon2D(p, rm.polygon)) {
      push({
        key: `el:${rm.id}`,
        id: rm.id,
        kind: 'element',
        elementType: 'room',
        label: `Ambiente: ${rm.name} (${rm.areaM2.toFixed(1)}m²)`,
      });
    }
  }

  // 14. Pisos / Lajes (Floors) — menor prioridade pois cobrem grandes áreas
  for (const fl of ctx.levelFloors) {
    if (isPointInPolygon2D(p, fl.polygon)) {
      push({
        key: `el:${fl.id}`,
        id: fl.id,
        kind: 'element',
        elementType: 'floor',
        label: fl.typeName || `Piso (${fl.elevationOffset >= 0 ? '+' : ''}${(fl.elevationOffset || 0).toFixed(2)}m)`,
      });
    }
  }

  return candidates;
}

/**
 * Avança ou retrocede o índice de ciclagem Tab na lista de candidatos sob o cursor.
 */
export function cycleHitCandidateIndex(currentIndex: number, count: number, reverse = false): number {
  if (count <= 0) return 0;
  const delta = reverse ? -1 : 1;
  return (((currentIndex + delta) % count) + count) % count;
}
