import type {
  BIMLevel,
  WallElement,
  DoorElement,
  WindowElement,
  FloorElement,
  RoofElement,
  ColumnElement,
  BlockElement,
  StairElement,
  RailingElement,
  RoomElement,
  DimensionElement,
  SectionElement,
  SpotElevationElement,
  TextNoteElement,
  DetailLineElement,
  FilledRegionElement,
  NorthArrowElement,
  SiteBoundaryElement,
  ElevationDirection,
  ViewportScale,
  ViewVisibilityOverride,
  Point2D,
} from '../types';
import { getVerticalBounds, getRoofBaseZ } from './levelUtils';
import { computeStairGeometry } from './stairGeometry';
import { getWallOpenings } from './wallGeometry';
import {
  formatElevationNBR,
  isBlockVisibleInFloorPlan,
  getLowerLevelRoofsVisibleInPlan,
} from './annotations2D';
import {
  getViewVisibilityKey,
  isElementHiddenInView,
  isElementForceShownInView,
} from './viewDisplay';
import {
  computeRoofOverlay2D,
  computeRoofFaces3D,
  expandPolygonOutward,
  type RoofOverlay2D,
} from './roofGeometry';

export interface PlanBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
  widthM: number;
  heightM: number;
  hasContent: boolean;
}

export interface OrthoPolygon2D {
  points: { u: number; z: number }[];
  fill: string;
  stroke: string;
  strokeWidth: number;
  depth: number; // distância ao observador (painter's algorithm: maior desenha primeiro)
  isCut?: boolean;
  dashed?: boolean;
}

export interface OrthoLine2D {
  u1: number;
  z1: number;
  u2: number;
  z2: number;
  stroke: string;
  strokeWidth: number;
  dashed?: boolean;
  depth: number;
}

export interface OrthoLevelLine2D {
  z: number;
  label: string;
  elevText: string;
}

export interface OrthoRoomTag2D {
  id: string;
  name: string;
  areaM2: number;
  u: number;
  z: number;
}

export interface OrthoSpotElevation2D {
  id: string;
  u: number;
  z: number;
  elevation: number;
  label?: string;
  fromSection?: boolean;
}

export interface OrthoProjectionResult {
  polygons: OrthoPolygon2D[];
  lines: OrthoLine2D[];
  levelLines: OrthoLevelLine2D[];
  roomTags: OrthoRoomTag2D[];
  spotElevations: OrthoSpotElevation2D[];
  dimensions: DimensionElement[];
  bounds: {
    minU: number;
    maxU: number;
    minZ: number;
    maxZ: number;
    cu: number;
    cz: number;
    widthM: number;
    heightM: number;
    hasContent: boolean;
  };
}

export interface ProjectElementsSnapshot {
  walls: WallElement[];
  doors: DoorElement[];
  windows: WindowElement[];
  floors?: FloorElement[];
  roofs?: RoofElement[];
  columns?: ColumnElement[];
  blocks?: BlockElement[];
  stairs?: StairElement[];
  railings?: RailingElement[];
  rooms: RoomElement[];
  dimensions: DimensionElement[];
  sections?: SectionElement[];
  spotElevations?: SpotElevationElement[];
  textNotes?: TextNoteElement[];
  detailLines?: DetailLineElement[];
  filledRegions?: FilledRegionElement[];
  northArrows?: NorthArrowElement[];
  siteBoundaries?: SiteBoundaryElement[];
}

export const VIEWPORT_SCALE_MM_PER_M: Record<ViewportScale, number> = {
  '1:25': 40,
  '1:50': 20,
  '1:100': 10,
  '1:200': 5,
};

/**
 * Calcula o tamanho ideal em milímetros de uma viewport para caber o desenho na escala real
 * com margem técnica de respiro ao redor (estilo Revit).
 */
export function computeViewportSizeMm(
  widthM: number,
  heightM: number,
  scale: ViewportScale,
  marginMm = 18
): { width: number; height: number } {
  const mmPerM = VIEWPORT_SCALE_MM_PER_M[scale] || 10;
  const rawW = Math.round(widthM * mmPerM + marginMm * 2);
  const rawH = Math.round(heightM * mmPerM + marginMm * 2);
  return {
    width: Math.max(70, Math.min(720, rawW)),
    height: Math.max(55, Math.min(520, rawH)),
  };
}

/**
 * Calcula o bounding box real em metros da Planta Baixa de um nível específico.
 * Permite auto-centralizar qualquer projeto dentro da viewport, mesmo fora da origem (0,0).
 */
export function computePlanBounds(
  elements: ProjectElementsSnapshot,
  levelId?: string,
  levels?: BIMLevel[]
): PlanBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number, pad = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - pad < minX) minX = x - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y - pad < minY) minY = y - pad;
    if (y + pad > maxY) maxY = y + pad;
  };

  const matchLvl = (lvl?: string) => !levelId || !lvl || lvl === levelId;

  elements.walls.filter((w) => matchLvl(w.levelId)).forEach((w) => {
    const pad = (w.thickness || 0.15) / 2 + 0.35;
    include(w.start.x, w.start.y, pad);
    include(w.end.x, w.end.y, pad);
  });

  (elements.floors || []).filter((f) => matchLvl(f.levelId)).forEach((f) => {
    f.polygon.forEach((p) => include(p.x, p.y, 0.2));
  });

  // Inclui telhados de pavimentos inferiores vistos de cima para evitar recorte nas bordas da viewport
  if (levels && levelId) {
    getLowerLevelRoofsVisibleInPlan(elements.roofs || [], levels, levelId).forEach((rf) => {
      const ov = computeRoofOverlay2D(rf);
      ov.eavesPolygon.forEach((p) => include(p.x, p.y, 0.2));
    });
  }

  (elements.columns || []).filter((c) => matchLvl(c.levelId)).forEach((c) => {
    include(c.position.x, c.position.y, Math.max(c.width, c.depth) / 2 + 0.2);
  });

  (elements.stairs || []).filter((s) => matchLvl(s.levelId)).forEach((s) => {
    include(s.start.x, s.start.y, s.width || 1);
    include(s.end.x, s.end.y, s.width || 1);
  });

  (elements.railings || []).filter((r) => matchLvl(r.levelId)).forEach((r) => {
    r.points.forEach((p) => include(p.x, p.y, 0.2));
  });

  (elements.blocks || [])
    .filter((b) => matchLvl(b.levelId) && isBlockVisibleInFloorPlan(b))
    .forEach((b) => {
      include(b.position.x, b.position.y, Math.max(b.width, b.depth) / 2 + 0.2);
    });

  (elements.detailLines || []).filter((d) => matchLvl(d.levelId)).forEach((d) => {
    include(d.start.x, d.start.y, 0.15);
    include(d.end.x, d.end.y, 0.15);
  });

  (elements.filledRegions || []).filter((fr) => matchLvl(fr.levelId)).forEach((fr) => {
    fr.polygon.forEach((p) => include(p.x, p.y, 0.1));
  });

  elements.dimensions
    .filter((d) => (!d.view || d.view === 'plan') && matchLvl(d.levelId))
    .forEach((d) => {
      const pad = Math.abs(d.offset || 0.4) + 0.4;
      include(d.start.x, d.start.y, pad);
      include(d.end.x, d.end.y, pad);
    });

  (elements.spotElevations || []).filter((s) => matchLvl(s.levelId)).forEach((s) => {
    include(s.position.x, s.position.y, 0.5);
  });

  (elements.textNotes || []).filter((t) => matchLvl(t.levelId)).forEach((t) => {
    include(t.position.x, t.position.y, 0.6);
  });

  if (!Number.isFinite(minX)) {
    return {
      minX: -5,
      maxX: 5,
      minY: -4,
      maxY: 4,
      cx: 0,
      cy: 0,
      widthM: 10,
      heightM: 8,
      hasContent: false,
    };
  }

  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    widthM: Math.max(2, maxX - minX),
    heightM: Math.max(2, maxY - minY),
    hasContent: true,
  };
}

/**
 * Gera projeção vetorial ortográfica 2D técnica (u, z) para Vistas de Corte e Fachada,
 * usada tanto na Prancha interativa (SVG) quanto na Exportação PDF 1:1.
 */
export function computeOrthoViewProjection(
  viewType: 'section' | 'elevation',
  targetId: string | undefined,
  elements: ProjectElementsSnapshot,
  levels: BIMLevel[]
): OrthoProjectionResult {
  const polygons: OrthoPolygon2D[] = [];
  const lines: OrthoLine2D[] = [];

  // Definir base ortonormal da câmera: u (horizontal direita), look (profundidade para frente), z (vertical)
  let uX = 1;
  let uY = 0;
  let lookX = 0;
  let lookY = 1;
  let originX = 0;
  let originY = 0;
  let isSection = false;
  let farClip = Infinity;
  let activeSection: SectionElement | undefined;

  if (viewType === 'section') {
    const secs = elements.sections || [];
    activeSection = secs.find((s) => s.id === targetId) || secs[0];
    if (activeSection) {
      const dx = activeSection.end.x - activeSection.start.x;
      const dy = activeSection.end.y - activeSection.start.y;
      const len = Math.hypot(dx, dy) || 1;
      const dir = activeSection.direction ?? 1;
      // Alinhado com a câmera de Corte do CADViewport:
      // look = (-dy/len * dir, dx/len * dir); direita na tela = look × +Z = (lookY, -lookX)
      lookX = (-dy / len) * dir;
      lookY = (dx / len) * dir;
      uX = lookY;
      uY = -lookX;
      originX = (activeSection.start.x + activeSection.end.x) / 2;
      originY = (activeSection.start.y + activeSection.end.y) / 2;
      farClip = activeSection.farClipDepth > 0 ? activeSection.farClipDepth : 40;
      isSection = true;
    }
  } else {
    const dir = (targetId as ElevationDirection) || 'south';
    if (dir === 'south') {
      lookX = 0; lookY = 1; uX = 1; uY = 0;
    } else if (dir === 'north') {
      lookX = 0; lookY = -1; uX = -1; uY = 0;
    } else if (dir === 'east') {
      lookX = -1; lookY = 0; uX = 0; uY = 1;
    } else {
      lookX = 1; lookY = 0; uX = 0; uY = -1;
    }
  }

  const projectU = (x: number, y: number) => (x - originX) * uX + (y - originY) * uY;
  const projectD = (x: number, y: number) => (x - originX) * lookX + (y - originY) * lookY;

  const getLvlElev = (lvlId?: string) => {
    const found = levels.find((l) => l.id === lvlId);
    return found ? found.elevation : 0;
  };

  let minU = Infinity;
  let maxU = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const trackUZ = (u: number, z: number) => {
    if (!Number.isFinite(u) || !Number.isFinite(z)) return;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  const pushRect = (
    uA: number,
    uB: number,
    zBot: number,
    zTop: number,
    depth: number,
    fill: string,
    stroke: string,
    strokeWidth: number,
    isCut = false,
    dashed = false
  ) => {
    const u0 = Math.min(uA, uB);
    const u1 = Math.max(uA, uB);
    if (u1 - u0 < 0.015 || zTop - zBot < 0.015) return;
    trackUZ(u0, zBot);
    trackUZ(u1, zTop);
    polygons.push({
      points: [
        { u: u0, z: zBot },
        { u: u1, z: zBot },
        { u: u1, z: zTop },
        { u: u0, z: zTop },
      ],
      fill,
      stroke,
      strokeWidth,
      depth,
      isCut,
      dashed,
    });
  };

  // 1. Pisos / Lajes
  (elements.floors || []).forEach((fl) => {
    if (fl.polygon.length < 3) return;
    const baseElev = getLvlElev(fl.levelId) + (fl.elevationOffset || 0);
    const thick = fl.thickness || 0.15;
    let fMinU = Infinity;
    let fMaxU = -Infinity;
    let fMinD = Infinity;
    let fMaxD = -Infinity;
    fl.polygon.forEach((p) => {
      const u = projectU(p.x, p.y);
      const d = projectD(p.x, p.y);
      if (u < fMinU) fMinU = u;
      if (u > fMaxU) fMaxU = u;
      if (d < fMinD) fMinD = d;
      if (d > fMaxD) fMaxD = d;
    });
    if (isSection && (fMaxD < -0.02 || fMinD > farClip)) return;
    const isCut = isSection && fMinD <= 0.02 && fMaxD >= -0.02;
    pushRect(
      fMinU,
      fMaxU,
      baseElev - thick,
      baseElev,
      isCut ? -0.5 : (fMinD + fMaxD) / 2,
      isCut ? '#1e293b' : '#e2e8f0',
      '#0f172a',
      isCut ? 0.5 : 0.25,
      isCut
    );
  });

  // 2. Paredes + Portas + Janelas (com abertura real de vãos quando cortadas pela linha de corte!)
  elements.walls.forEach((wall) => {
    const d1 = projectD(wall.start.x, wall.start.y);
    const d2 = projectD(wall.end.x, wall.end.y);
    if (isSection && d1 < -0.02 && d2 < -0.02) return;
    if (isSection && d1 > farClip && d2 > farClip) return;

    const vBounds = getVerticalBounds(wall, levels);
    const zBot = vBounds.baseZ;
    const zTop = zBot + vBounds.height;
    const t = wall.thickness || 0.15;
    const openings = getWallOpenings(wall, elements.doors, elements.windows);
    const levelBase = Math.max(zBot, getLvlElev(wall.levelId));

    // Verificar se a parede cruza o plano de corte (seção cortada em alvenaria cheia com rasgo real de portas/janelas!)
    const crossesCut = isSection && ((d1 <= 0 && d2 >= 0) || (d2 <= 0 && d1 >= 0));
    if (crossesCut && Math.abs(d2 - d1) > 0.02) {
      const tHit = (0 - d1) / (d2 - d1);
      const hitX = wall.start.x + (wall.end.x - wall.start.x) * tHit;
      const hitY = wall.start.y + (wall.end.y - wall.start.y) * tHit;
      const hitU = projectU(hitX, hitY);

      const hitOpening = openings.find(
        (op) => tHit >= op.startRatio - 0.004 && tHit <= op.endRatio + 0.004
      );

      if (hitOpening && hitOpening.type === 'window') {
        const win = hitOpening.element as WindowElement;
        const wBot = Math.max(zBot, levelBase + (win.sillHeight ?? 1.1));
        const wTop = Math.min(zTop, wBot + (win.height ?? 1.0));
        // Peitoril (alvenaria cortada abaixo da janela)
        if (wBot - zBot > 0.02) {
          pushRect(hitU - t / 2, hitU + t / 2, zBot, wBot, -1.0, '#1e293b', '#0f172a', 0.65, true);
        }
        // Verga (alvenaria cortada acima da janela)
        if (zTop - wTop > 0.02) {
          pushRect(hitU - t / 2, hitU + t / 2, wTop, zTop, -1.0, '#1e293b', '#0f172a', 0.65, true);
        }
        // Caixilho + folha de vidro cortada no vão da janela
        pushRect(hitU - t * 0.3, hitU + t * 0.3, wBot, wTop, -0.98, '#e0f2fe', '#0284c7', 0.32, false);
        lines.push({
          u1: hitU,
          z1: wBot,
          u2: hitU,
          z2: wTop,
          stroke: '#0369a1',
          strokeWidth: 0.25,
          depth: -1.02,
        });
      } else if (hitOpening && hitOpening.type === 'door') {
        const door = hitOpening.element as DoorElement;
        const dBot = Math.max(zBot, levelBase);
        const dTop = Math.min(zTop, dBot + (door.height ?? 2.1));
        const cat = door.category || 'Giro';
        if (dBot - zBot > 0.02) {
          pushRect(hitU - t / 2, hitU + t / 2, zBot, dBot, -1.0, '#1e293b', '#0f172a', 0.65, true);
        }
        // Verga (alvenaria cortada acima da porta)
        if (zTop - dTop > 0.02) {
          pushRect(hitU - t / 2, hitU + t / 2, dTop, zTop, -1.0, '#1e293b', '#0f172a', 0.65, true);
        }
        // Perfil fino da folha/batente cortado (exceto Vão Livre)
        if (cat !== 'VaoLivre') {
          pushRect(hitU - t * 0.16, hitU + t * 0.16, dBot, dTop, -0.98, '#fef3c7', '#92400e', 0.28, false);
        }
      } else {
        pushRect(hitU - t / 2, hitU + t / 2, zBot, zTop, -1.0, '#1e293b', '#0f172a', 0.65, true);
      }
    }

    // Parte visível da parede (recortada para d >= 0 no corte)
    let p1 = { ...wall.start };
    let p2 = { ...wall.end };
    if (isSection && (d1 < 0 || d2 < 0) && Math.abs(d2 - d1) > 1e-4) {
      const tHit = (0 - d1) / (d2 - d1);
      const hitPt = {
        x: wall.start.x + (wall.end.x - wall.start.x) * tHit,
        y: wall.start.y + (wall.end.y - wall.start.y) * tHit,
      };
      if (d1 < 0) p1 = hitPt;
      else p2 = hitPt;
    }

    const u1 = projectU(p1.x, p1.y);
    const u2 = projectU(p2.x, p2.y);
    const avgD = (projectD(p1.x, p1.y) + projectD(p2.x, p2.y)) / 2;

    if (Math.abs(u2 - u1) > 0.03) {
      pushRect(u1, u2, zBot, zTop, avgD + 0.05, '#ffffff', '#1e293b', 0.35, false);
    }

    // Aberturas hospedadas nesta parede (Portas e Janelas em vista)
    const wDx = wall.end.x - wall.start.x;
    const wDy = wall.end.y - wall.start.y;
    const wLen = Math.hypot(wDx, wDy) || 1;
    const wUx = wDx / wLen;
    const wUy = wDy / wLen;

    openings.forEach((op) => {
      const cx = wall.start.x + wUx * (op.centerRatio * wLen);
      const cy = wall.start.y + wUy * (op.centerRatio * wLen);
      const opD = projectD(cx, cy);
      if (isSection && (opD < -0.02 || opD > farClip)) return;

      const opU1 = projectU(cx - wUx * (op.width / 2), cy - wUy * (op.width / 2));
      const opU2 = projectU(cx + wUx * (op.width / 2), cy + wUy * (op.width / 2));
      if (Math.abs(opU2 - opU1) < 0.04) return;

      if (op.type === 'window') {
        const win = op.element as WindowElement;
        const wBot = levelBase + (win.sillHeight || 1.1);
        const wTop = wBot + (win.height || 1.0);
        pushRect(opU1, opU2, wBot, wTop, opD - 0.02, '#e0f2fe', '#0284c7', 0.35, false);
        // Divisão central de folhas
        const midU = (opU1 + opU2) / 2;
        lines.push({
          u1: midU,
          z1: wBot,
          u2: midU,
          z2: wTop,
          stroke: '#0369a1',
          strokeWidth: 0.22,
          depth: opD - 0.03,
        });
      } else {
        const door = op.element as DoorElement;
        const dBot = levelBase;
        const dTop = dBot + (door.height || 2.1);
        const cat = door.category || 'Giro';
        pushRect(
          opU1,
          opU2,
          dBot,
          dTop,
          opD - 0.02,
          cat === 'VaoLivre' ? '#f8fafc' : cat === 'Correr' ? '#e0f2fe' : '#fef3c7',
          cat === 'VaoLivre' ? '#64748b' : '#92400e',
          0.35,
          false,
          cat === 'VaoLivre'
        );
        if (cat === 'Dupla' || cat === 'Correr') {
          const midU = (opU1 + opU2) / 2;
          lines.push({
            u1: midU,
            z1: dBot,
            u2: midU,
            z2: dTop,
            stroke: cat === 'Correr' ? '#0284c7' : '#92400e',
            strokeWidth: 0.22,
            depth: opD - 0.03,
          });
        }
      }
    });
  });

  // 3. Pilares
  (elements.columns || []).forEach((col) => {
    const d = projectD(col.position.x, col.position.y);
    if (isSection && (d < -col.depth || d > farClip)) return;
    const { baseZ, height } = getVerticalBounds(col, levels);
    const u = projectU(col.position.x, col.position.y);
    const halfSpan = Math.max(col.width, col.depth) / 2;
    const isCut = isSection && Math.abs(d) <= halfSpan + 0.02;
    pushRect(
      u - halfSpan,
      u + halfSpan,
      baseZ,
      baseZ + height,
      isCut ? -0.9 : d,
      isCut ? '#0f172a' : '#cbd5e1',
      '#0f172a',
      isCut ? 0.55 : 0.3,
      isCut
    );
  });

  // 4. Telhados Inclinados 3D reais (respeitando slopeDirectionDeg, 1/2/4 águas, corte OCO mostrando sótão/caixas d'água e telhas na Fachada!)
  const clipFaceToPositiveD = (pts: { u: number; d: number; z: number }[]) => {
    const out: { u: number; d: number; z: number }[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const inA = a.d >= -1e-4;
      const inB = b.d >= -1e-4;
      if (inA && inB) {
        out.push(b);
      } else if (inA && !inB) {
        const t = (0 - a.d) / (b.d - a.d || 1e-9);
        out.push({ u: a.u + (b.u - a.u) * t, d: 0, z: a.z + (b.z - a.z) * t });
      } else if (!inA && inB) {
        const t = (0 - a.d) / (b.d - a.d || 1e-9);
        out.push({ u: a.u + (b.u - a.u) * t, d: 0, z: a.z + (b.z - a.z) * t });
        out.push(b);
      }
    }
    return out;
  };

  const intersectFaceWithD0 = (pts: { u: number; d: number; z: number }[]) => {
    const hits: { u: number; z: number }[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (Math.abs(a.d) <= 1e-4) {
        hits.push({ u: a.u, z: a.z });
      } else if ((a.d < 0 && b.d > 0) || (a.d > 0 && b.d < 0)) {
        const t = -a.d / (b.d - a.d);
        hits.push({ u: a.u + (b.u - a.u) * t, z: a.z + (b.z - a.z) * t });
      }
    }
    // Deduplica e ordena por u
    const uniq: { u: number; z: number }[] = [];
    for (const h of hits) {
      if (!uniq.some((q) => Math.hypot(q.u - h.u, q.z - h.z) < 0.015)) {
        uniq.push(h);
      }
    }
    uniq.sort((a, b) => a.u - b.u);
    return uniq;
  };

  (elements.roofs || []).forEach((rf) => {
    if (rf.polygon.length < 3) return;
    const eavesPoly = expandPolygonOutward(rf.polygon, rf.overhang || 0);
    if (eavesPoly.length < 3) return;

    let rMinD = Infinity;
    let rMaxD = -Infinity;
    eavesPoly.forEach((p) => {
      const d = projectD(p.x, p.y);
      if (d < rMinD) rMinD = d;
      if (d > rMaxD) rMaxD = d;
    });
    if (isSection && (rMaxD < -0.05 || rMinD > farClip)) return;

    const baseZ = getRoofBaseZ(rf, levels);
    const thickness = rf.thickness || 0.14;
    const faces = computeRoofFaces3D(rf, baseZ);
    const roofCutBySection = isSection && rMinD <= 0.02 && rMaxD >= -0.02;

    faces.forEach((face) => {
      const camPts = face.points.map((p) => ({
        u: projectU(p.x, p.y),
        d: projectD(p.x, p.y),
        z: p.z,
      }));

      // 4A. Se o Corte atravessa esta água, desenha a casca inclinada cortada (espessura real) deixando o sótão OCO!
      if (roofCutBySection) {
        const hits = intersectFaceWithD0(camPts);
        if (hits.length >= 2) {
          const pA = hits[0];
          const pB = hits[hits.length - 1];
          if (Math.hypot(pB.u - pA.u, pB.z - pA.z) > 0.03) {
            const cutSlab = [
              { u: pA.u, z: pA.z },
              { u: pB.u, z: pB.z },
              { u: pB.u, z: pB.z + thickness },
              { u: pA.u, z: pA.z + thickness },
            ];
            cutSlab.forEach((pt) => trackUZ(pt.u, pt.z));
            polygons.push({
              points: cutSlab,
              fill: '#334155',
              stroke: '#0f172a',
              strokeWidth: 0.55,
              depth: -0.95,
              isCut: true,
            });
          }
        }
        // Também desenha a projeção de fundo (atrás de qualquer caixa d'água no sótão) caso haja profundidade atrás do corte
        const clippedBack = clipFaceToPositiveD(camPts);
        if (clippedBack.length >= 3) {
          const zMinF = Math.min(...clippedBack.map((c) => c.z));
          const zMaxF = Math.max(...clippedBack.map((c) => c.z));
          const uMinF = Math.min(...clippedBack.map((c) => c.u));
          const uMaxF = Math.max(...clippedBack.map((c) => c.u));
          // Só desenha se tiver área projetada visível (não degenerada de perfil)
          if (zMaxF - zMinF > 0.05 && uMaxF - uMinF > 0.05) {
            const backDepth = Math.max(...clippedBack.map((c) => c.d)) + 0.5;
            const projPts = clippedBack.map((c) => ({ u: c.u, z: c.z + thickness }));
            projPts.forEach((pt) => trackUZ(pt.u, pt.z));
            polygons.push({
              points: projPts,
              fill: '#f8fafc',
              stroke: '#64748b',
              strokeWidth: 0.25,
              depth: backDepth,
            });
          }
        }
        return;
      }

      // 4B. Telhado visto por inteiro (Fachada ou telhado ao fundo do corte)
      const visPts = isSection ? clipFaceToPositiveD(camPts) : camPts;
      if (visPts.length < 3) return;
      const projPts = visPts.map((c) => ({ u: c.u, z: c.z + thickness }));
      const uMinF = Math.min(...projPts.map((p) => p.u));
      const uMaxF = Math.max(...projPts.map((p) => p.u));
      const zMinF = Math.min(...projPts.map((p) => p.z));
      const zMaxF = Math.max(...projPts.map((p) => p.z));
      if (uMaxF - uMinF < 0.04) return;

      const avgD = visPts.reduce((acc, c) => acc + c.d, 0) / visPts.length;
      const facingCam = face.fallDir.x * lookX + face.fallDir.y * lookY < 0.15;

      // Se a face estiver quase de perfil (ex: empena plana de 1 água ou lateral), desenha a faixa de espessura
      if (zMaxF - zMinF < 0.05) {
        pushRect(uMinF, uMaxF, zMinF - thickness, zMinF, avgD - 0.1, '#e2e8f0', '#0f172a', 0.4);
        return;
      }

      projPts.forEach((pt) => trackUZ(pt.u, pt.z));
      polygons.push({
        points: projPts,
        fill: facingCam ? '#fde8e0' : '#f1f5f9',
        stroke: '#0f172a',
        strokeWidth: 0.45,
        depth: avgD - 0.08,
      });

      // Na Fachada, desenha linhas horizontais sutis de fiadas de telha nas faces inclinadas voltadas para a câmera
      if (!isSection && facingCam && zMaxF - zMinF > 0.3) {
        const tileStep = 0.28;
        for (let zLine = zMinF + tileStep; zLine < zMaxF - 0.08; zLine += tileStep) {
          const uCross: number[] = [];
          for (let i = 0; i < projPts.length; i++) {
            const a = projPts[i];
            const b = projPts[(i + 1) % projPts.length];
            if ((a.z <= zLine && b.z >= zLine) || (b.z <= zLine && a.z >= zLine)) {
              if (Math.abs(b.z - a.z) > 1e-5) {
                const t = (zLine - a.z) / (b.z - a.z);
                uCross.push(a.u + (b.u - a.u) * t);
              }
            }
          }
          uCross.sort((a, b) => a - b);
          for (let k = 0; k + 1 < uCross.length; k += 2) {
            if (uCross[k + 1] - uCross[k] > 0.12) {
              lines.push({
                u1: uCross[k],
                z1: zLine,
                u2: uCross[k + 1],
                z2: zLine,
                stroke: '#94a3b8',
                strokeWidth: 0.16,
                depth: avgD - 0.12,
              });
            }
          }
        }
      }
    });
  });

  // 5. Escadas (degraus em perfil)
  (elements.stairs || []).forEach((st) => {
    const comp = computeStairGeometry(st, levels);
    const baseElev = getLvlElev(st.levelId) + (st.baseOffset || 0);
    comp.blocks.forEach((b) => {
      const d = projectD(b.cx, b.cy);
      if (isSection && (d < -0.5 || d > farClip)) return;
      let bMinU = Infinity;
      let bMaxU = -Infinity;
      b.corners.forEach((c) => {
        const u = projectU(c.x, c.y);
        if (u < bMinU) bMinU = u;
        if (u > bMaxU) bMaxU = u;
      });
      pushRect(bMinU, bMaxU, baseElev + b.bottomZ, baseElev + b.topZ, d, '#e2e8f0', '#334155', 0.28);
    });
  });

  // 6. Guarda-corpos / Muretas
  (elements.railings || []).forEach((rl) => {
    const baseElev = getLvlElev(rl.levelId) + (rl.baseOffset || 0);
    const h = rl.height || 1.05;
    for (let i = 0; i < rl.points.length - 1; i++) {
      const p0 = rl.points[i];
      const p1 = rl.points[i + 1];
      const avgD = (projectD(p0.x, p0.y) + projectD(p1.x, p1.y)) / 2;
      if (isSection && (avgD < -0.05 || avgD > farClip)) continue;
      pushRect(
        projectU(p0.x, p0.y),
        projectU(p1.x, p1.y),
        baseElev,
        baseElev + h,
        avgD - 0.04,
        rl.style === 'parapet' ? '#f8fafc' : 'rgba(224,242,254,0.35)',
        '#475569',
        0.28
      );
    }
  });

  // 7. Blocos 3D visíveis (Caixa d'Água trapezoidal realista sob o telhado, mobiliário, fossa/filtro/sumidouro)
  (elements.blocks || []).forEach((blk) => {
    const d = projectD(blk.position.x, blk.position.y);
    if (isSection && (d < -0.6 || d > farClip)) return;
    const u = projectU(blk.position.x, blk.position.y);
    const halfW = Math.max(blk.width, blk.depth) / 2;
    const zBot = getLvlElev(blk.levelId) + (blk.elevationOffset || 0);
    const zTop = zBot + (blk.height || 0.8);

    if (blk.blockType === 'water_tank') {
      // Silhueta arquitetônica trapezoidal fiel de caixa d'água com tampa (padrão Corte B)
      const h = zTop - zBot;
      const lidH = Math.min(0.14, h * 0.18);
      const bodyTopZ = zTop - lidH;
      const botHalf = halfW * 0.78;
      const bodyPts = [
        { u: u - botHalf, z: zBot },
        { u: u + botHalf, z: zBot },
        { u: u + halfW, z: bodyTopZ },
        { u: u - halfW, z: bodyTopZ },
      ];
      bodyPts.forEach((p) => trackUZ(p.u, p.z));
      polygons.push({
        points: bodyPts,
        fill: '#e0f2fe',
        stroke: '#0f172a',
        strokeWidth: 0.35,
        depth: d - 0.05,
      });
      // Tampa superior levemente mais larga
      pushRect(u - halfW * 1.05, u + halfW * 1.05, bodyTopZ, zTop, d - 0.06, '#bae6fd', '#0f172a', 0.35);
      // Friso central característico
      lines.push({
        u1: u - halfW * 0.9,
        z1: zBot + h * 0.52,
        u2: u + halfW * 0.9,
        z2: zBot + h * 0.52,
        stroke: '#64748b',
        strokeWidth: 0.2,
        depth: d - 0.07,
      });
    } else {
      pushRect(u - halfW, u + halfW, zBot, zTop, d, '#f8fafc', '#64748b', 0.25);
    }
  });

  // Ordenação Painter's Algorithm (mais distante desenha primeiro; elementos cortados na frente!)
  polygons.sort((a, b) => b.depth - a.depth);
  lines.sort((a, b) => b.depth - a.depth);

  // 8. Tags de Ambientes cortados pela linha de corte (ex: QUARTO 2 12 m², Terraço Coberto 59 m²)
  const roomTags: OrthoRoomTag2D[] = [];
  if (isSection) {
    (elements.rooms || []).forEach((rm) => {
      if (!rm.polygon || rm.polygon.length < 3) return;
      const uHits: number[] = [];
      for (let i = 0; i < rm.polygon.length; i++) {
        const a = rm.polygon[i];
        const b = rm.polygon[(i + 1) % rm.polygon.length];
        const da = projectD(a.x, a.y);
        const db = projectD(b.x, b.y);
        if ((da <= 0 && db >= 0) || (db <= 0 && da >= 0)) {
          if (Math.abs(db - da) > 1e-5) {
            const t = -da / (db - da);
            const ix = a.x + (b.x - a.x) * t;
            const iy = a.y + (b.y - a.y) * t;
            uHits.push(projectU(ix, iy));
          }
        }
      }
      uHits.sort((a, b) => a - b);
      if (uHits.length >= 2) {
        // Escolhe o maior segmento interno interceptado pelo plano de corte
        let bestSpan = 0;
        let bestCenter = 0;
        for (let k = 0; k + 1 < uHits.length; k += 2) {
          const span = uHits[k + 1] - uHits[k];
          if (span > bestSpan) {
            bestSpan = span;
            bestCenter = (uHits[k] + uHits[k + 1]) / 2;
          }
        }
        if (bestSpan >= 0.45) {
          const lvl = levels.find((l) => l.id === rm.levelId);
          const lvlElev = lvl ? lvl.elevation : 0;
          const lvlH = lvl ? lvl.height : 2.8;
          const zTag = lvlElev + Math.min(1.45, lvlH * 0.5);
          roomTags.push({
            id: rm.id,
            name: rm.name,
            areaM2: rm.areaM2,
            u: bestCenter,
            z: zTag,
          });
          trackUZ(bestCenter, zTag);
        }
      }
    });
  }

  // 9. Cotas de Nível no Corte (colocadas diretamente no corte + cotas da planta próximas à linha de corte)
  const spotElevations: OrthoSpotElevation2D[] = [];
  if (isSection && activeSection) {
    (elements.spotElevations || []).forEach((sp) => {
      if (sp.view === 'section' && (!sp.sectionId || sp.sectionId === activeSection!.id)) {
        spotElevations.push({
          id: sp.id,
          u: sp.position.x,
          z: sp.position.y,
          elevation: sp.elevation,
          label: sp.label,
          fromSection: true,
        });
        trackUZ(sp.position.x, sp.position.y);
      }
    });

    (elements.spotElevations || []).forEach((sp) => {
      if (sp.view === 'section') return;
      const d = projectD(sp.position.x, sp.position.y);
      if (d < -0.35 || d > Math.min(farClip, 2.2)) return;
      const u = projectU(sp.position.x, sp.position.y);
      const z = sp.elevation;
      if (spotElevations.some((ex) => Math.hypot(ex.u - u, ex.z - z) < 0.45)) return;
      spotElevations.push({
        id: sp.id,
        u,
        z,
        elevation: sp.elevation,
        label: sp.label,
        fromSection: false,
      });
      trackUZ(u, z);
    });
  }

  // Cotas de corte associadas (suportando cotas verticais, horizontais e inclinadas!)
  const secDimensions =
    viewType === 'section' && activeSection
      ? elements.dimensions.filter(
          (d) => d.view === 'section' && (!d.sectionId || d.sectionId === activeSection!.id)
        )
      : [];

  secDimensions.forEach((d) => {
    const du = d.end.x - d.start.x;
    const dz = d.end.y - d.start.y;
    const dLen = Math.hypot(du, dz) || 1;
    const nu = -dz / dLen;
    const nz = du / dLen;
    const off = d.offset ?? 0.4;
    trackUZ(d.start.x, d.start.y);
    trackUZ(d.end.x, d.end.y);
    trackUZ(d.start.x + nu * off, d.start.y + nz * off);
    trackUZ(d.end.x + nu * off, d.end.y + nz * off);
  });

  // Linhas de Nível NBR
  const levelLines: OrthoLevelLine2D[] = levels.map((lvl) => ({
    z: lvl.elevation,
    label: lvl.name,
    elevText: `${formatElevationNBR(lvl.elevation)}m`,
  }));

  if (!Number.isFinite(minU)) {
    return {
      polygons,
      lines,
      levelLines,
      roomTags,
      spotElevations,
      dimensions: secDimensions,
      bounds: {
        minU: -5,
        maxU: 5,
        minZ: 0,
        maxZ: 4,
        cu: 0,
        cz: 2,
        widthM: 10,
        heightM: 4,
        hasContent: false,
      },
    };
  }

  // Margem suave para linhas de nível e solo
  minZ = Math.min(minZ, 0) - 0.35;
  maxZ += 0.45;
  minU -= 0.6;
  maxU += 0.6;

  return {
    polygons,
    lines,
    levelLines,
    roomTags,
    spotElevations,
    dimensions: secDimensions,
    bounds: {
      minU,
      maxU,
      minZ,
      maxZ,
      cu: (minU + maxU) / 2,
      cz: (minZ + maxZ) / 2,
      widthM: Math.max(3, maxU - minU),
      heightM: Math.max(2.5, maxZ - minZ),
      hasContent: true,
    },
  };
}

export interface SitePlanLotRender {
  id: string;
  polygon: Point2D[];
  edges: { start: Point2D; end: Point2D; mid: Point2D; lengthM: number }[];
  streetName?: string;
  streetSide: 'top' | 'bottom' | 'left' | 'right';
  leftNeighbor?: string;
  rightNeighbor?: string;
  backNeighbor?: string;
  bbox: { minX: number; maxX: number; minY: number; maxY: number };
}

export interface SitePlanAutoDim {
  key: string;
  lotId: string;
  kind: 'lotEdge' | 'setback';
  start: Point2D;
  end: Point2D;
  offset: number;
  label: string;
}

export interface SitePlanData {
  lots: SitePlanLotRender[];
  roofOverlays: { id: string; overlay: RoofOverlay2D }[];
  footprintWalls: WallElement[];
  infraBlocks: BlockElement[];
  northArrow: { id?: string; position: Point2D; rotation: number; scale: number };
  setbacks: { p1: Point2D; p2: Point2D; label: string }[];
  autoDimensions: SitePlanAutoDim[];
  manualDimensions: DimensionElement[];
  siteTextNotes: TextNoteElement[];
  hasAutoDimOverrides: boolean;
  bounds: PlanBounds;
}

/**
 * Gera todos os dados vetoriais 2D para a Vista de Situação e Cobertura:
 * divisas do lote com medidas, nome da rua, lotes vizinhos, projeção dos telhados com setas %,
 * caixa d'água / fossa / filtro / sumidouro, recuos e Seta de Norte.
 */
export function computeSitePlanData(
  elements: ProjectElementsSnapshot,
  levels: BIMLevel[],
  viewVisibility?: Record<string, ViewVisibilityOverride>,
  revealHidden: boolean = false
): SitePlanData {
  const siteVisKey = getViewVisibilityKey('sitePlan');
  const keepInSite = (id: string, defaultVisible: boolean): boolean => {
    if (isElementHiddenInView(id, siteVisKey, viewVisibility)) return revealHidden;
    if (isElementForceShownInView(id, siteVisKey, viewVisibility)) return true;
    return defaultVisible;
  };

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const include = (x: number, y: number, pad = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - pad < minX) minX = x - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y - pad < minY) minY = y - pad;
    if (y + pad > maxY) maxY = y + pad;
  };

  const rawLots = (elements.siteBoundaries || []).filter(
    (s) => s.polygon.length >= 3 && keepInSite(s.id, true)
  );
  const lots: SitePlanLotRender[] = rawLots.map((s) => {
      let lMinX = Infinity, lMaxX = -Infinity, lMinY = Infinity, lMaxY = -Infinity;
      s.polygon.forEach((p) => {
        include(p.x, p.y, 2.2);
        if (p.x < lMinX) lMinX = p.x;
        if (p.x > lMaxX) lMaxX = p.x;
        if (p.y < lMinY) lMinY = p.y;
        if (p.y > lMaxY) lMaxY = p.y;
      });
      const edges = s.polygon.map((p, i) => {
        const next = s.polygon[(i + 1) % s.polygon.length];
        return {
          start: p,
          end: next,
          mid: { x: (p.x + next.x) / 2, y: (p.y + next.y) / 2 },
          lengthM: Math.hypot(next.x - p.x, next.y - p.y),
        };
      });
      return {
        id: s.id,
        polygon: s.polygon,
        edges,
        streetName: s.streetName,
        streetSide: s.streetSide || 'top',
        leftNeighbor: s.leftNeighbor,
        rightNeighbor: s.rightNeighbor,
        backNeighbor: s.backNeighbor,
        bbox: { minX: lMinX, maxX: lMaxX, minY: lMinY, maxY: lMaxY },
      };
    });

  const getLevelElev = (lvlId?: string) => levels.find((l) => l.id === lvlId)?.elevation ?? 0;
  const roofOverlays = [...(elements.roofs || [])]
    .filter((rf) => rf.polygon.length >= 3 && keepInSite(rf.id, true))
    .sort((a, b) => getLevelElev(a.levelId) + (a.baseOffset || 0) - (getLevelElev(b.levelId) + (b.baseOffset || 0)))
    .map((rf) => {
      const overlay = computeRoofOverlay2D(rf);
      overlay.eavesPolygon.forEach((p) => include(p.x, p.y, 1.0));
      return { id: rf.id, overlay };
    });

  const groundLevelId = [...levels].sort((a, b) => a.elevation - b.elevation)[0]?.id;
  const groundWalls = elements.walls.filter((w) => !groundLevelId || w.levelId === groundLevelId);
  const groundRooms = (elements.rooms || []).filter(
    (rm) => (!groundLevelId || rm.levelId === groundLevelId) && rm.polygon.length >= 3
  );
  const groundIndoorFloors = (elements.floors || []).filter(
    (fl) =>
      (!groundLevelId || fl.levelId === groundLevelId) &&
      fl.polygon.length >= 3 &&
      fl.surfaceKind !== 'permeable' &&
      fl.surfaceKind !== 'paved'
  );
  const interiorPolys: Point2D[][] = [
    ...groundRooms.map((rm) => rm.polygon),
    ...groundIndoorFloors.map((fl) => fl.polygon),
  ];

  const isPtInPoly = (p: Point2D, poly: Point2D[]) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi || 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  };

  // Na Planta de Situação e Cobertura (NBR 6492), exibe apenas o perímetro externo da edificação
  // (oculta divisórias internas que têm ambientes/laje coberta nos dois lados da parede).
  const isExteriorWall = (w: WallElement): boolean => {
    if (interiorPolys.length === 0) return true;
    const dx = w.end.x - w.start.x;
    const dy = w.end.y - w.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.05) return false;
    const nx = -dy / len;
    const ny = dx / len;
    const probe = Math.max(0.28, (w.thickness || 0.15) * 1.6);
    const samples = [0.25, 0.5, 0.75];
    let interiorSamples = 0;
    for (const t of samples) {
      const mx = w.start.x + dx * t;
      const my = w.start.y + dy * t;
      const pPlus = { x: mx + nx * probe, y: my + ny * probe };
      const pMinus = { x: mx - nx * probe, y: my - ny * probe };
      const inPlus = interiorPolys.some((poly) => isPtInPoly(pPlus, poly));
      const inMinus = interiorPolys.some((poly) => isPtInPoly(pMinus, poly));
      if (inPlus && inMinus) interiorSamples++;
    }
    // Se a parede divide área interna/coberta em ambos os lados em quase toda sua extensão, é divisória interna
    return interiorSamples < 2;
  };

  const footprintWalls = groundWalls.filter(isExteriorWall);

  // Para cálculo de recuos, ignora muros soltos na divisa do lote (sem ambiente/piso interno encostado)
  const isBuildingPerimeterWall = (w: WallElement): boolean => {
    if (interiorPolys.length === 0) return true;
    const dx = w.end.x - w.start.x;
    const dy = w.end.y - w.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.05) return false;
    const nx = -dy / len;
    const ny = dx / len;
    const probe = Math.max(0.28, (w.thickness || 0.15) * 1.6);
    const mx = (w.start.x + w.end.x) / 2;
    const my = (w.start.y + w.end.y) / 2;
    const inPlus = interiorPolys.some((poly) => isPtInPoly({ x: mx + nx * probe, y: my + ny * probe }, poly));
    const inMinus = interiorPolys.some((poly) => isPtInPoly({ x: mx - nx * probe, y: my - ny * probe }, poly));
    return inPlus || inMinus;
  };

  let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity;
  footprintWalls.forEach((w) => {
    include(w.start.x, w.start.y, 0.8);
    include(w.end.x, w.end.y, 0.8);
    if (isBuildingPerimeterWall(w)) {
      bMinX = Math.min(bMinX, w.start.x, w.end.x);
      bMaxX = Math.max(bMaxX, w.start.x, w.end.x);
      bMinY = Math.min(bMinY, w.start.y, w.end.y);
      bMaxY = Math.max(bMaxY, w.start.y, w.end.y);
    }
  });

  const infraTypes = new Set(['water_tank', 'septic_tank', 'anaerobic_filter', 'soakaway']);
  const infraBlocks = (elements.blocks || []).filter((b) => keepInSite(b.id, infraTypes.has(b.blockType)));
  infraBlocks.forEach((b) => include(b.position.x, b.position.y, Math.max(b.width, b.depth) / 2 + 0.5));

  // Recuos automáticos da edificação em relação ao primeiro lote (se ambos existirem)
  const setbacks: { p1: Point2D; p2: Point2D; label: string }[] = [];
  const autoDimensions: SitePlanAutoDim[] = [];
  let hasAutoDimOverrides = false;

  // Cotas automáticas externas das 4 divisas de cada lote (editáveis: offset / hidden em lot.autoDimOverrides)
  lots.forEach((lot, lotIdx) => {
    const rawLot = rawLots[lotIdx];
    const overrides = rawLot?.autoDimOverrides || {};
    if (Object.keys(overrides).length > 0) hasAutoDimOverrides = true;
    const lotCx = (lot.bbox.minX + lot.bbox.maxX) / 2;
    const lotCy = (lot.bbox.minY + lot.bbox.maxY) / 2;

    lot.edges.forEach((edge, ei) => {
      if (edge.lengthM < 0.1) return;
      const key = `edge-${ei}`;
      const ov = overrides[key];
      if (ov?.hidden) return;
      const dx = edge.end.x - edge.start.x;
      const dy = edge.end.y - edge.start.y;
      const nx = -dy / edge.lengthM;
      const ny = dx / edge.lengthM;
      const outDot = nx * (edge.mid.x - lotCx) + ny * (edge.mid.y - lotCy);
      const defaultOffset = outDot >= 0 ? 1.05 : -1.05;
      const offset = ov?.offset ?? defaultOffset;
      autoDimensions.push({
        key,
        lotId: lot.id,
        kind: 'lotEdge',
        start: edge.start,
        end: edge.end,
        offset,
        label: edge.lengthM.toFixed(2),
      });
      const pad = Math.abs(offset) + 0.9;
      include(edge.start.x + nx * offset, edge.start.y + ny * offset, pad * 0.45);
      include(edge.end.x + nx * offset, edge.end.y + ny * offset, pad * 0.45);
    });
  });

  if (lots.length > 0 && Number.isFinite(bMinX)) {
    const lb = lots[0].bbox;
    const firstLotId = lots[0].id;
    const overrides = rawLots[0]?.autoDimOverrides || {};
    const bMidX = (bMinX + bMaxX) / 2;
    const bMidY = (bMinY + bMaxY) / 2;
    const rawSetbacks: { key: string; p1: Point2D; p2: Point2D; label: string }[] = [];
    if (bMinX > lb.minX + 0.25) {
      rawSetbacks.push({ key: 'setback-left', p1: { x: lb.minX, y: bMidY }, p2: { x: bMinX, y: bMidY }, label: (bMinX - lb.minX).toFixed(2) });
    }
    if (lb.maxX > bMaxX + 0.25) {
      rawSetbacks.push({ key: 'setback-right', p1: { x: bMaxX, y: bMidY }, p2: { x: lb.maxX, y: bMidY }, label: (lb.maxX - bMaxX).toFixed(2) });
    }
    if (lb.maxY > bMaxY + 0.25) {
      rawSetbacks.push({ key: 'setback-front', p1: { x: bMidX, y: bMaxY }, p2: { x: bMidX, y: lb.maxY }, label: (lb.maxY - bMaxY).toFixed(2) });
    }
    if (bMinY > lb.minY + 0.25) {
      rawSetbacks.push({ key: 'setback-back', p1: { x: bMidX, y: lb.minY }, p2: { x: bMidX, y: bMinY }, label: (bMinY - lb.minY).toFixed(2) });
    }
    rawSetbacks.forEach((sb) => {
      const ov = overrides[sb.key];
      if (ov?.hidden) return;
      setbacks.push({ p1: sb.p1, p2: sb.p2, label: sb.label });
      autoDimensions.push({
        key: sb.key,
        lotId: firstLotId,
        kind: 'setback',
        start: sb.p1,
        end: sb.p2,
        offset: ov?.offset ?? 0,
        label: sb.label,
      });
    });
  }

  // Cotas manuais e textos criados diretamente na Planta de Situação e Cobertura (respeitam Ocultar/Mostrar na Vista)
  const manualDimensions = (elements.dimensions || []).filter((d) => keepInSite(d.id, d.view === 'sitePlan'));
  manualDimensions.forEach((d) => {
    const pad = Math.abs(d.offset || 0.4) + 0.6;
    include(d.start.x, d.start.y, pad);
    include(d.end.x, d.end.y, pad);
  });

  const siteTextNotes = (elements.textNotes || []).filter((tn) => keepInSite(tn.id, tn.view === 'sitePlan'));
  siteTextNotes.forEach((tn) => include(tn.position.x, tn.position.y, 0.8));

  const existingNorth = (elements.northArrows || [])[0];
  if (!Number.isFinite(minX)) {
    minX = -6;
    maxX = 6;
    minY = -8;
    maxY = 8;
  }

  const northArrow = existingNorth
    ? {
        id: existingNorth.id,
        position: existingNorth.position,
        rotation: existingNorth.rotation || 0,
        scale: existingNorth.scale || 1,
      }
    : {
        position: { x: maxX - 0.8, y: maxY - 0.8 },
        rotation: 0,
        scale: 1,
      };

  return {
    lots,
    roofOverlays,
    footprintWalls,
    infraBlocks,
    northArrow,
    setbacks,
    autoDimensions,
    manualDimensions,
    siteTextNotes,
    hasAutoDimOverrides,
    bounds: {
      minX,
      maxX,
      minY,
      maxY,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      widthM: Math.max(6, maxX - minX),
      heightM: Math.max(6, maxY - minY),
      hasContent: lots.length > 0 || roofOverlays.length > 0 || footprintWalls.length > 0,
    },
  };
}
