import React, { useRef, useEffect, useState } from 'react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import { computeSnap, distance } from '../../cad-core/snaps/snapEngine';
import type {
  Point2D,
  SnapResult,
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
  RoomSeparatorElement,
  DimensionElement,
  DimensionReference,
  SpotElevationElement,
  TextNoteElement,
  DetailLineElement,
  FilledRegionElement,
  NorthArrowElement,
  SiteBoundaryElement,
  SectionElement,
  CropBox2D,
} from '../../cad-core/types';
import { computePolygonAreaM2 } from '../../cad-core/geometry/urbanMetrics';
import {
  findNearestHostWall,
  findWallEndpointJunction,
  resolveApertureSlideTarget,
} from '../../cad-core/geometry/wallGeometry';
import { computeRoofOverlay2D } from '../../cad-core/geometry/roofGeometry';
import { computeStairGeometry } from '../../cad-core/geometry/stairGeometry';
import {
  detectClosedRoomPlanar,
  computeInteriorLabelPoint,
  getRoomLabelWorldPos,
} from '../../cad-core/geometry/roomDetection';
import { drawBlock2D, getBlockCatalogItem } from '../../cad-core/geometry/blockLibrary';
import {
  drawHatchPolygon2D,
  drawSpotElevation2D,
  drawNorthArrow2D,
  drawOpeningTag2D,
  formatOpeningDimensionTag,
  formatOpeningFractionTag,
  computeDoorTagWorldPos,
  computeWindowTagWorldPos,
  computeRoofSlopeSymbolPaper,
  isBlockVisibleInFloorPlan,
  getLowerLevelRoofsVisibleInPlan,
  SITE_ONLY_BLOCK_TYPES,
  resolveSectionSheetReference,
} from '../../cad-core/geometry/annotations2D';
import { drawRevitDimension } from '../../cad-core/geometry/revitDimension';
import {
  collectPlanHitCandidates,
  cycleHitCandidateIndex,
  type HitCandidate,
} from '../../cad-core/geometry/selectionHitTest';
import {
  resolveViewSettings,
  getAnnotationScaleFactor,
  PAPER_MM_SPEC,
  paperMmToPx,
  getViewVisibilityKey,
  isElementHiddenInView,
  isElementForceShownInView,
  isCategoryVisibleInView,
  getAnnotationCropBox,
  normalizeCropBox,
} from '../../cad-core/geometry/viewDisplay';
import {
  computeElementsCentroid,
  rotatePoint,
  mirrorPoint,
} from '../../cad-core/geometry/modifyTransforms';
import {
  trimExtendSegments,
  computeOffsetSegment,
  computeOffsetPolygon,
  computeLinearArrayDeltas,
  projectPointOnLine,
  dragPolygonEdge,
  insertPolygonVertex,
  removePolygonVertex,
} from '../../cad-core/geometry/modifyGeometry';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import {
  calculateStretchedWall,
  getConnectedWallAdjustments,
  snapMovementVector,
} from '../../cad-core/geometry/wallConnections';
import {
  computeCursorProximityDimensions,
  computeDrawingWallParallelDimensions,
  computeSelectedWallTempDimensions,
  computeApertureTempDimensions,
  cycleWitnessFace,
  cycleApertureFace,
  witnessFaceLabel,
  type TemporaryDimensionItem,
  type WitnessFaceOverride,
} from '../../cad-core/geometry/temporaryDimensions';
import {
  captureDimensionReference,
  resolveDimensionPoints,
  computeDrivingDimensionEdit,
} from '../../cad-core/geometry/associativeDimensions';

interface TempDimHitBox {
  dim?: TemporaryDimensionItem;
  drivingDim?: {
    dim: DimensionElement;
    selectedWallId: string;
    currentLen: number;
  };
  controlKey: string;
  type: 'value' | 'permanent' | 'ref_grip' | 'target_grip' | 'permanent_drive' | 'flip_side';
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  tooltip?: string;
}

function isPointInsidePolygon(p: Point2D, poly: Point2D[]): boolean {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// Funções de Teste de Caixa de Seleção (Marquee - Revit Window vs Crossing)
function isPointInBox(p: Point2D, minX: number, maxX: number, minY: number, maxY: number): boolean {
  return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
}

function lineIntersectsLine(p1: Point2D, p2: Point2D, p3: Point2D, p4: Point2D): boolean {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
  if (Math.abs(d) < 1e-9) return false;
  const u = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
  const v = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1;
}

function lineSegmentIntersectsBox(p1: Point2D, p2: Point2D, minX: number, maxX: number, minY: number, maxY: number): boolean {
  if (isPointInBox(p1, minX, maxX, minY, maxY) || isPointInBox(p2, minX, maxX, minY, maxY)) return true;
  const c1 = { x: minX, y: minY }, c2 = { x: maxX, y: minY };
  const c3 = { x: maxX, y: maxY }, c4 = { x: minX, y: maxY };
  return (
    lineIntersectsLine(p1, p2, c1, c2) ||
    lineIntersectsLine(p1, p2, c2, c3) ||
    lineIntersectsLine(p1, p2, c3, c4) ||
    lineIntersectsLine(p1, p2, c4, c1)
  );
}

function polygonIntersectsBox(poly: Point2D[], minX: number, maxX: number, minY: number, maxY: number): boolean {
  if (!poly || poly.length < 3) return false;
  if (poly.some((p) => isPointInBox(p, minX, maxX, minY, maxY))) return true;
  for (let i = 0; i < poly.length; i++) {
    const next = poly[(i + 1) % poly.length];
    if (lineSegmentIntersectsBox(poly[i], next, minX, maxX, minY, maxY)) return true;
  }
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  return isPointInsidePolygon(center, poly);
}

interface CanvasOverlayProps {
  panRef: React.MutableRefObject<Point2D>;
  zoomRef: React.MutableRefObject<number>;
  triggerRender: () => void;
  clampPan?: () => void;
  onZoomToFit?: () => void;
  screenToWorld: (x: number, y: number) => Point2D;
  worldToScreen: (x: number, y: number) => Point2D;
  onCursorMove?: (worldPos: Point2D) => void;
}

export const CanvasOverlay: React.FC<CanvasOverlayProps> = ({
  panRef,
  zoomRef,
  triggerRender,
  clampPan,
  onZoomToFit,
  screenToWorld,
  worldToScreen,
  onCursorMove,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const state = useBIM();
  const {
    activeTool,
    drawMode,
    activeLevelId,
    levels,
    elements,
    snapConfig,
    defaults,
    selectedElementIds,
    showOpeningTags,
    viewSettings,
    viewVisibility,
    revealHiddenMode,
    sketchEdit,
    modifyOptions,
  } = state;

  // Escala da Vista (1:25, 1:50, 1:100, 1:200) e Estilo Visual (Revit) da Planta Ativa
  const planViewCfg = resolveViewSettings(viewSettings, 'plan', activeLevelId);
  const annotScale = getAnnotationScaleFactor(planViewCfg.scale);
  const isMonoPlan = planViewCfg.visualStyle === 'hiddenLine';
  const isWirePlan = planViewCfg.visualStyle === 'wireframe';

  // Sobreposições de Visibilidade por Vista (Ocultar nesta Vista / Mostrar em Outra Vista / Lâmpada Revelar Ocultos)
  const planVisKey = getViewVisibilityKey('plan', activeLevelId);
  const keepInPlanView = (id: string, defaultVisible: boolean): boolean => {
    if (isElementHiddenInView(id, planVisKey, viewVisibility)) return revealHiddenMode;
    if (isElementForceShownInView(id, planVisKey, viewVisibility)) return true;
    return defaultVisible;
  };

  // Isolamento estrito por pavimento na Planta 2D (Cortes são planos globais visíveis em todos os níveis)
  const showSiteOnlyBlocks =
    activeTool === 'block' && Boolean(defaults.block?.blockType && SITE_ONLY_BLOCK_TYPES.has(defaults.block.blockType));
  const showRoofsInPlan = activeTool === 'roof';

  const showCatBlocks = isCategoryVisibleInView(planViewCfg, 'blocks');
  const showCatDims = isCategoryVisibleInView(planViewCfg, 'dimensions');
  const showCatOpeningTags = showOpeningTags && isCategoryVisibleInView(planViewCfg, 'openingTags');
  const showCatSpots = isCategoryVisibleInView(planViewCfg, 'spotElevations');
  const showCatRooms = isCategoryVisibleInView(planViewCfg, 'rooms');
  const showCatHatches = isCategoryVisibleInView(planViewCfg, 'hatches');
  const showCatSections = isCategoryVisibleInView(planViewCfg, 'sections');
  const showCatLowerRoofs = isCategoryVisibleInView(planViewCfg, 'lowerRoofs');
  const showCatTextNotes = isCategoryVisibleInView(planViewCfg, 'textNotes');

  const levelWalls = elements.walls.filter((w) => keepInPlanView(w.id, w.levelId === activeLevelId));
  const levelDoors = elements.doors.filter((d) => keepInPlanView(d.id, d.levelId === activeLevelId));
  const levelWindows = elements.windows.filter((w) => keepInPlanView(w.id, w.levelId === activeLevelId));
  const levelFloors = elements.floors.filter((f) => keepInPlanView(f.id, f.levelId === activeLevelId));
  const levelRoofs = elements.roofs.filter((r) =>
    keepInPlanView(r.id, r.levelId === activeLevelId && (showRoofsInPlan || selectedElementIds.includes(r.id)))
  );
  // Telhados de pavimentos inferiores vistos de cima (ex.: cobertura das varandas do 1º piso vista no 2º piso)
  const lowerLevelRoofs = showCatLowerRoofs
    ? getLowerLevelRoofsVisibleInPlan(elements.roofs, levels, activeLevelId).filter(
        (rf) => !isElementHiddenInView(rf.id, planVisKey, viewVisibility) || revealHiddenMode
      )
    : [];
  const levelColumns = elements.columns.filter((c) => keepInPlanView(c.id, c.levelId === activeLevelId));
  const levelBlocks = showCatBlocks
    ? elements.blocks.filter((b) =>
        keepInPlanView(
          b.id,
          b.levelId === activeLevelId &&
            (showSiteOnlyBlocks || isBlockVisibleInFloorPlan(b) || selectedElementIds.includes(b.id))
        )
      )
    : [];
  // Escadas aparecem no pavimento de saída (SOBE) e também no pavimento de chegada (DESCE)
  const levelStairs = elements.stairs.filter((s) =>
    keepInPlanView(s.id, s.levelId === activeLevelId || s.topLevelId === activeLevelId)
  );
  const levelRailings = elements.railings.filter((r) => keepInPlanView(r.id, r.levelId === activeLevelId));
  const levelRooms = showCatRooms
    ? elements.rooms.filter((rm) => keepInPlanView(rm.id, rm.levelId === activeLevelId))
    : [];
  const levelSeparators = elements.roomSeparators.filter((s) => keepInPlanView(s.id, s.levelId === activeLevelId));
  const levelDimensions = showCatDims
    ? elements.dimensions.filter((d) =>
        keepInPlanView(d.id, (!d.view || d.view === 'plan') && d.levelId === activeLevelId)
      )
    : [];
  const levelSpotElevations = showCatSpots
    ? elements.spotElevations.filter((sp) =>
        keepInPlanView(sp.id, (!sp.view || sp.view === 'plan') && sp.levelId === activeLevelId)
      )
    : [];
  const levelTextNotes = showCatTextNotes
    ? elements.textNotes.filter((tn) =>
        keepInPlanView(tn.id, (!tn.view || tn.view === 'plan') && tn.levelId === activeLevelId)
      )
    : [];
  const levelDetailLines = elements.detailLines.filter((dl) => keepInPlanView(dl.id, dl.levelId === activeLevelId));
  const levelFilledRegions = showCatHatches
    ? elements.filledRegions.filter((fr) => keepInPlanView(fr.id, fr.levelId === activeLevelId))
    : [];
  const visibleSections = showCatSections ? elements.sections : [];
  // Rosa dos Ventos e Terreno/Rua são exclusivos da Planta de Situação (exceto edição ou "Mostrar nesta Vista")
  const levelNorthArrows = elements.northArrows.filter((na) =>
    keepInPlanView(na.id, na.levelId === activeLevelId && (activeTool === 'northArrow' || selectedElementIds.includes(na.id)))
  );
  const allSiteBoundaries = (elements.siteBoundaries || []).filter((sb) =>
    keepInPlanView(sb.id, activeTool === 'siteBoundary' || selectedElementIds.includes(sb.id))
  );

  // Estados da Fase 9A/9B (Menu de Contexto + Transformar MV/CO/RO/MM/AR + Geometria TR/SL/OF/AL + Croqui)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const rightClickStartRef = useRef<{ x: number; y: number } | null>(null);
  const [transformBasePt, setTransformBasePt] = useState<Point2D | null>(null);
  const [rotatePivot, setRotatePivot] = useState<Point2D | null>(null);
  const [mirrorKeepOriginal, setMirrorKeepOriginal] = useState<boolean>(true);
  const copyMultiple = modifyOptions.copyMultiple;
  const setCopyMultiple = (val: boolean) => bimStore.setModifyOptions({ copyMultiple: val });
  const [transformNumeric, setTransformNumeric] = useState<string>('');
  const [trimFirst, setTrimFirst] = useState<{
    id: string;
    pick: Point2D;
    start: Point2D;
    end: Point2D;
  } | null>(null);
  const [alignRefLine, setAlignRefLine] = useState<{
    id: string;
    start: Point2D;
    end: Point2D;
  } | null>(null);
  const sketchDragRef = useRef<{
    mode: 'vertex' | 'edge';
    index: number;
    startWorld: Point2D;
    origPoints: Point2D[];
  } | null>(null);
  const sketchHoverRef = useRef<{
    kind: 'vertex' | 'midpoint' | 'edge';
    index: number;
  } | null>(null);
  const [sketchHoverCursor, setSketchHoverCursor] = useState<'none' | 'vertex' | 'midpoint' | 'edge'>('none');

  // Reinicia estados parciais ao trocar de ferramenta ativa
  useEffect(() => {
    setTransformBasePt(null);
    setTransformNumeric('');
    setTrimFirst(null);
    setAlignRefLine(null);
    if (activeTool === 'rotate' && selectedElementIds.length > 0) {
      setRotatePivot(computeElementsCentroid(selectedElementIds, elements));
    } else {
      setRotatePivot(null);
    }
  }, [activeTool, activeLevelId]);

  // Helpers para Geometria 9B (TR / SL / OF / AL) e Modo Croqui
  const findNearestLinearSegment = (
    worldPt: Point2D
  ): { id: string; kind: 'wall' | 'detailLine' | 'roomSeparator'; start: Point2D; end: Point2D } | null => {
    const tol = Math.max(0.28, 16 / zoomRef.current);
    let best: { id: string; kind: 'wall' | 'detailLine' | 'roomSeparator'; start: Point2D; end: Point2D; dist: number } | null = null;
    const testSeg = (id: string, kind: 'wall' | 'detailLine' | 'roomSeparator', start: Point2D, end: Point2D, extraHalf = 0) => {
      const proj = projectPointOnLine(worldPt, start, end);
      if (proj.t < -0.05 || proj.t > 1.05) return;
      const d = Math.max(0, proj.dist - extraHalf);
      if (d <= tol && (!best || d < best.dist)) {
        best = { id, kind, start, end, dist: d };
      }
    };
    levelWalls.forEach((w) => testSeg(w.id, 'wall', w.start, w.end, w.thickness / 2));
    levelDetailLines.forEach((dl) => testSeg(dl.id, 'detailLine', dl.start, dl.end, 0));
    levelSeparators.forEach((sep) => testSeg(sep.id, 'roomSeparator', sep.start, sep.end, 0));
    return best;
  };

  const hitTestSketchControl = (
    screenPt: { x: number; y: number },
    sk: NonNullable<typeof sketchEdit>
  ): { kind: 'vertex' | 'midpoint' | 'edge'; index: number } | null => {
    const pts = sk.points;
    if (pts.length === 0) return null;
    const screenPts = pts.map((p) => worldToScreen(p.x, p.y));

    // 1. Vértices (prioridade máxima)
    for (let i = 0; i < screenPts.length; i++) {
      if (Math.hypot(screenPt.x - screenPts[i].x, screenPt.y - screenPts[i].y) <= 10) {
        return { kind: 'vertex', index: i };
      }
    }

    const edgeCount = sk.closed ? pts.length : Math.max(0, pts.length - 1);
    // 2. Botões (+) nos pontos médios das arestas
    for (let i = 0; i < edgeCount; i++) {
      const a = screenPts[i];
      const b = screenPts[(i + 1) % pts.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 28) continue;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      if (Math.hypot(screenPt.x - mx, screenPt.y - my) <= 9) {
        return { kind: 'midpoint', index: i };
      }
    }

    // 3. Arestas (arraste paralelo da face inteira)
    for (let i = 0; i < edgeCount; i++) {
      const a = screenPts[i];
      const b = screenPts[(i + 1) % pts.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      if (l2 < 1) continue;
      const t = Math.max(0, Math.min(1, ((screenPt.x - a.x) * dx + (screenPt.y - a.y) * dy) / l2));
      const px = a.x + t * dx;
      const py = a.y + t * dy;
      if (Math.hypot(screenPt.x - px, screenPt.y - py) <= 8) {
        return { kind: 'edge', index: i };
      }
    }
    return null;
  };

  // Estados de desenho interativo
  const [drawingStart, setDrawingStart] = useState<Point2D | null>(null);
  const [polygonPoints, setPolygonPoints] = useState<Point2D[]>([]);
  const [railingPoints, setRailingPoints] = useState<Point2D[]>([]);
  const [columnRotation, setColumnRotation] = useState<number>(0);
  const [northRotation, setNorthRotation] = useState<number>(0);
  const [currentSnapped, setCurrentSnapped] = useState<SnapResult | null>(null);
  const [numericInput, setNumericInput] = useState<string>('');
  const [doorFlipFacing, setDoorFlipFacing] = useState<boolean>(false);
  const [doorFlipHand, setDoorFlipHand] = useState<boolean>(false);
  const [dimChain, setDimChain] = useState<{ point: Point2D; ref?: DimensionReference }[]>([]);
  const [secP1, setSecP1] = useState<Point2D | null>(null);
  const [secP2, setSecP2] = useState<Point2D | null>(null);

  // Estados para Seleção por Caixa (Marquee Revit) e Arrasto/Modificação (Move / Stretch)
  const [marqueeBox, setMarqueeBox] = useState<{ start: Point2D; current: Point2D } | null>(null);
  const [dragAction, setDragAction] = useState<{
    mode: 'move' | 'stretch_wall_grip' | 'slide_aperture' | 'drag_opening_tag' | 'drag_room_label';
    startWorld: Point2D;
    currentWorld: Point2D;
    wallId?: string;
    gripPoint?: 'start' | 'end';
    targetId?: string;
    apertureType?: 'door' | 'window';
    initialTagOffset?: Point2D;
    disjoin?: boolean;
    guideAxis?: {
      start: Point2D;
      end: Point2D;
      label: string;
    };
  } | null>(null);
  const marqueeBoxRef = useRef<{ start: Point2D; current: Point2D } | null>(null);
  const dragActionRef = useRef<{
    mode: 'move' | 'stretch_wall_grip' | 'slide_aperture' | 'drag_opening_tag' | 'drag_room_label';
    startWorld: Point2D;
    currentWorld: Point2D;
    wallId?: string;
    gripPoint?: 'start' | 'end';
    targetId?: string;
    apertureType?: 'door' | 'window';
    initialTagOffset?: Point2D;
    disjoin?: boolean;
    guideAxis?: {
      start: Point2D;
      end: Point2D;
      label: string;
    };
  } | null>(null);

  const mousePosScreenRef = useRef<{ x: number; y: number }>({ x: -100, y: -100 });
  const rawWorldMouseRef = useRef<Point2D>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const isPanningRef = useRef<boolean>(false);
  const startPanMouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isSpacePressedRef = useRef<boolean>(false);
  const isAltPressedRef = useRef<boolean>(false);
  const lastMiddleClickTimeRef = useRef<number>(0);

  // Estados e Refs das Cotas Temporárias Interativas (estilo Autodesk Revit)
  const [witnessOverrides, setWitnessOverrides] = useState<Record<string, WitnessFaceOverride>>({});
  const witnessOverridesRef = useRef<Record<string, WitnessFaceOverride>>({});
  const [apertureSideOverrides, setApertureSideOverrides] = useState<Record<string, 1 | -1>>({});
  const apertureSideOverridesRef = useRef<Record<string, 1 | -1>>({});
  const [editingTempDim, setEditingTempDim] = useState<{
    dim?: TemporaryDimensionItem;
    drivingDim?: {
      dim: DimensionElement;
      selectedWallId: string;
      currentLen: number;
    };
    screenPos: Point2D;
    value: string;
  } | null>(null);
  const tempDimHitBoxesRef = useRef<TempDimHitBox[]>([]);
  const hoveredTempControlRef = useRef<TempDimHitBox | null>(null);
  const [isHoveringTempControl, setIsHoveringTempControl] = useState<boolean>(false);
  // Pré-destaque Hover + Ciclagem Tab estilo Autodesk Revit
  const hoveredCandidatesRef = useRef<HitCandidate[]>([]);
  const hoveredTabIndexRef = useRef<number>(0);
  const [hoveredCursorKind, setHoveredCursorKind] = useState<'none' | 'element' | 'tag'>('none');

  // Arraste das 4 alças azuis da Região de Recorte (Crop Region)
  const cropDragRef = useRef<{
    edge: 'left' | 'right' | 'top' | 'bottom';
    currentBox: CropBox2D;
  } | null>(null);
  const [hoveredCropEdge, setHoveredCropEdge] = useState<'left' | 'right' | 'top' | 'bottom' | null>(null);

  const getPlanCropHandlesScreen = (box: CropBox2D) => {
    const midX = (box.minX + box.maxX) / 2;
    const midY = (box.minY + box.maxY) / 2;
    return [
      { edge: 'left' as const, pt: worldToScreen(box.minX, midY) },
      { edge: 'right' as const, pt: worldToScreen(box.maxX, midY) },
      { edge: 'top' as const, pt: worldToScreen(midX, box.maxY) },
      { edge: 'bottom' as const, pt: worldToScreen(midX, box.minY) },
    ];
  };

  const buildPlanHitContext = () => ({
    levelWalls,
    levelDoors,
    levelWindows,
    levelColumns,
    levelBlocks,
    levelSpotElevations,
    levelTextNotes,
    levelNorthArrows,
    levelDetailLines,
    levelRailings,
    levelSeparators,
    levelStairs,
    levelDimensions,
    sections: visibleSections,
    levelRooms,
    levelFilledRegions,
    levelFloors,
    levelRoofs,
    allSiteBoundaries,
    levels,
    showOpeningTags: showCatOpeningTags,
    zoom: zoomRef.current,
    pxPerMm: paperMmToPx(1, planViewCfg.scale, zoomRef.current),
    worldToScreen,
  });

  const applyTempDimensionEdit = (dim: TemporaryDimensionItem, rawText: string) => {
    const parsed = parseFloat(rawText.replace(',', '.').trim());
    if (isNaN(parsed) || parsed < 0) return;

    const deltaVal = parsed - dim.value;
    if (Math.abs(deltaVal) < 0.0005) return;

    if (
      (dim.kind === 'wall_parallel' || dim.kind === 'wall_end_gap') &&
      dim.targetElementId &&
      dim.moveUnitDir
    ) {
      bimStore.moveElements(
        [dim.targetElementId],
        {
          x: dim.moveUnitDir.x * deltaVal,
          y: dim.moveUnitDir.y * deltaVal,
        },
        false
      );
    } else if (dim.kind === 'wall_length' && dim.targetElementId) {
      const targetLen = Math.max(0.2, parsed);
      const wall = elements.walls.find((w) => w.id === dim.targetElementId);
      if (!wall) return;
      const dx = wall.end.x - wall.start.x;
      const dy = wall.end.y - wall.start.y;
      const curLen = Math.hypot(dx, dy);
      if (curLen < 0.01) return;
      const delta = targetLen - dim.value;
      const ux = dx / curLen;
      const uy = dy / curLen;
      if (dim.wallEndpoint === 'start') {
        const newStart: Point2D = {
          x: wall.start.x - ux * delta,
          y: wall.start.y - uy * delta,
        };
        bimStore.updateWallEndpoint(wall.id, 'start', newStart);
      } else {
        const newEnd: Point2D = {
          x: wall.end.x + ux * delta,
          y: wall.end.y + uy * delta,
        };
        bimStore.updateWallEndpoint(wall.id, 'end', newEnd);
      }
    } else if (
      dim.kind === 'aperture_offset' &&
      dim.targetElementId &&
      (dim.targetElementType === 'door' || dim.targetElementType === 'window') &&
      dim.moveUnitDir
    ) {
      const aperture =
        dim.targetElementType === 'door'
          ? elements.doors.find((d) => d.id === dim.targetElementId)
          : elements.windows.find((w) => w.id === dim.targetElementId);
      if (!aperture) return;
      const host = elements.walls.find((w) => w.id === aperture.wallId);
      if (!host) return;

      const curCenterX = host.start.x + (host.end.x - host.start.x) * aperture.offsetRatio;
      const curCenterY = host.start.y + (host.end.y - host.start.y) * aperture.offsetRatio;
      const targetCenter: Point2D = {
        x: curCenterX + dim.moveUnitDir.x * deltaVal,
        y: curCenterY + dim.moveUnitDir.y * deltaVal,
      };
      bimStore.slideDoorOrWindow(dim.targetElementId, dim.targetElementType, targetCenter);
    }
  };

  const makeTempDimensionPermanent = (dim: TemporaryDimensionItem) => {
    const p1 = dim.permanentStart || dim.refOrigin;
    const p2 = dim.permanentEnd || dim.targetOrigin;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.02) return;

    const nx = -dy / len;
    const ny = dx / len;
    const projOffset = (dim.dimP1.x - p1.x) * nx + (dim.dimP1.y - p1.y) * ny;

    const newDim: DimensionElement = {
      id: `dim-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      type: 'dimension',
      start: { ...p1 },
      end: { ...p2 },
      offset: Math.abs(projOffset) < 0.005 ? 0 : projOffset,
      levelId: activeLevelId,
      view: 'plan',
      startRef: dim.permanentStartRef,
      endRef: dim.permanentEndRef,
    };
    bimStore.addDimension(newDim);
  };

  const applyDrivingDimensionEdit = (
    driving: { dim: DimensionElement; selectedWallId: string; currentLen: number },
    rawText: string
  ) => {
    const parsed = parseFloat(rawText.replace(',', '.').trim());
    if (isNaN(parsed) || parsed < 0.05) return;

    const action = computeDrivingDimensionEdit(
      driving.dim,
      driving.selectedWallId,
      parsed,
      elements.walls
    );
    if (!action) return;

    if (action.action === 'move') {
      bimStore.moveElements([action.wallId], action.delta, false);
    } else if (action.action === 'stretch') {
      bimStore.updateWallEndpoint(action.wallId, 'end', action.newEnd);
    }
  };

  // Finaliza e posiciona uma cadeia contínua de cotas (DI) alinhadas na posição `placePoint`
  const commitDimChain = (
    chain: { point: Point2D; ref?: DimensionReference }[],
    placePoint: Point2D
  ) => {
    if (chain.length < 2) return;
    const baseP0 = chain[0].point;
    const baseP1 = chain[1].point;
    const axisDx = baseP1.x - baseP0.x;
    const axisDy = baseP1.y - baseP0.y;
    const axisLen = Math.hypot(axisDx, axisDy);
    if (axisLen < 0.05) return;

    const ux = axisDx / axisLen;
    const uy = axisDy / axisLen;
    const nx = -uy;
    const ny = ux;

    // Ordena os pontos da cadeia ao longo do eixo principal para nunca sobrepor segmentos
    const sorted = [...chain].sort((a, b) => {
      const sa = (a.point.x - baseP0.x) * ux + (a.point.y - baseP0.y) * uy;
      const sb = (b.point.x - baseP0.x) * ux + (b.point.y - baseP0.y) * uy;
      return sa - sb;
    });

    const lineNormalCoord = (placePoint.x - baseP0.x) * nx + (placePoint.y - baseP0.y) * ny;
    const finalOffsetLine =
      Math.abs(lineNormalCoord) < 0.08
        ? lineNormalCoord >= 0
          ? 0.35
          : -0.35
        : lineNormalCoord;

    const dimsToAdd: DimensionElement[] = [];
    const ts = Date.now();

    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const segDx = b.point.x - a.point.x;
      const segDy = b.point.y - a.point.y;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen < 0.03) continue;

      const sNx = -segDy / segLen;
      const sNy = segDx / segLen;
      // Calcula offset relativo a `a.point` para que a linha de dimensão fique exatamente na mesma reta da cadeia
      const targetLinePt = {
        x: baseP0.x + nx * finalOffsetLine,
        y: baseP0.y + ny * finalOffsetLine,
      };
      const segOffset = (targetLinePt.x - a.point.x) * sNx + (targetLinePt.y - a.point.y) * sNy;

      dimsToAdd.push({
        id: `dim-${ts}-${i}-${Math.random().toString(36).substr(2, 4)}`,
        type: 'dimension',
        start: { ...a.point },
        end: { ...b.point },
        offset: segOffset,
        levelId: activeLevelId,
        view: 'plan',
        startRef: a.ref,
        endRef: b.ref,
      });
    }

    if (dimsToAdd.length > 0) {
      bimStore.addDimensions(dimsToAdd);
    }
    setDimChain([]);
  };

  // 1. Manter dimensões do Canvas sincronizadas com o container
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !canvas.parentElement) return;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          canvas.width = width;
          canvas.height = height;
        }
      }
    });

    resizeObserver.observe(canvas.parentElement);
    return () => resizeObserver.disconnect();
  }, []);

  // 2. Renderização Técnica 2D no Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const mouse = mousePosScreenRef.current;
      const snapped = currentSnapped?.point;
      const zoom = zoomRef.current;
      const rawWorld = rawWorldMouseRef.current;
      // Escala real de papel (padrão Revit): 1 mm no papel = paperMmToPx(1, escala, zoom) pixels na tela
      const pxPerMm = paperMmToPx(1, planViewCfg.scale, zoom);

      // ==========================================
      // I. ELEMENTOS BIM EXISTENTES (2D NBR) — com Região de Recorte (Modelo vs Anotação)
      // ==========================================
      const activeCropBox = planViewCfg.cropBox;
      const isCropActive = Boolean(planViewCfg.cropEnabled && activeCropBox);
      const activeAnnotCropBox =
        activeCropBox
          ? getAnnotationCropBox(
              activeCropBox,
              planViewCfg.scale,
              planViewCfg.annotationCrop,
              planViewCfg.annotationCropOffsetM
            )
          : null;

      const applyWorldBoxClip = (box: CropBox2D) => {
        const tl = worldToScreen(box.minX, box.maxY);
        const br = worldToScreen(box.maxX, box.minY);
        ctx.beginPath();
        ctx.rect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        ctx.clip();
      };

      if (isCropActive && activeCropBox) {
        ctx.save();
        applyWorldBoxClip(activeCropBox);
      }

      // A. Pisos Existentes (Hachura 45°/90°/Grama opcional + Preenchimento Sutil - Filtrado por Nível)
      levelFloors.forEach((fl) => {
        if (fl.polygon.length < 3) return;
        if (!isWirePlan && showCatHatches && fl.hatchPattern && fl.hatchPattern !== 'none') {
          drawHatchPolygon2D(
            ctx,
            fl.polygon,
            fl.hatchPattern,
            fl.hatchSpacing || 0.45,
            isMonoPlan ? '#94a3b8' : fl.hatchPattern === 'grass' ? '#22c55e' : '#38bdf8',
            isMonoPlan ? 0.28 : 0.38,
            worldToScreen,
            zoom
          );
        }
        ctx.beginPath();
        const start = worldToScreen(fl.polygon[0].x, fl.polygon[0].y);
        ctx.moveTo(start.x, start.y);
        for (let i = 1; i < fl.polygon.length; i++) {
          const pt = worldToScreen(fl.polygon[i].x, fl.polygon[i].y);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        if (!isWirePlan && !isMonoPlan) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.04)';
          ctx.fill();
        }
        ctx.strokeStyle = isMonoPlan
          ? 'rgba(148, 163, 184, 0.45)'
          : isWirePlan
            ? 'rgba(148, 163, 184, 0.55)'
            : 'rgba(56, 189, 248, 0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
      });

      // A0. Terreno / Divisa do Lote (SiteBoundary — linha traço-ponto normativa com medidas das divisas e área)
      allSiteBoundaries.forEach((sb) => {
        if (sb.polygon.length < 3) return;
        const isSel = selectedElementIds.includes(sb.id);
        ctx.save();
        ctx.beginPath();
        const s0 = worldToScreen(sb.polygon[0].x, sb.polygon[0].y);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 1; i < sb.polygon.length; i++) {
          const si = worldToScreen(sb.polygon[i].x, sb.polygon[i].y);
          ctx.lineTo(si.x, si.y);
        }
        ctx.closePath();
        if (!isWirePlan) {
          ctx.fillStyle = isSel
            ? 'rgba(2, 132, 199, 0.08)'
            : isMonoPlan
              ? 'rgba(15, 23, 42, 0.015)'
              : 'rgba(16, 185, 129, 0.03)';
          ctx.fill();
        }
        ctx.setLineDash([12, 5, 2, 5]);
        ctx.strokeStyle = isSel ? (isMonoPlan ? '#0284c7' : '#38bdf8') : isMonoPlan ? '#0f172a' : '#10b981';
        ctx.lineWidth = isSel ? 2.6 : 1.8;
        ctx.stroke();
        ctx.setLineDash([]);

        // Cotas das divisas do terreno em cada aresta (escala real de papel, texto limpo sem caixinha)
        const edgeFs = PAPER_MM_SPEC.siteEdgeFont * pxPerMm;
        if (edgeFs >= 2.2) {
          ctx.font = `700 ${edgeFs}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isSel ? (isMonoPlan ? '#0284c7' : '#38bdf8') : isMonoPlan ? '#0f172a' : '#34d399';
          for (let i = 0; i < sb.polygon.length; i++) {
            const pA = sb.polygon[i];
            const pB = sb.polygon[(i + 1) % sb.polygon.length];
            const lenM = Math.hypot(pB.x - pA.x, pB.y - pA.y);
            if (lenM < 0.2) continue;
            const midS = worldToScreen((pA.x + pB.x) / 2, (pA.y + pB.y) / 2);
            ctx.fillText(`${lenM.toFixed(2)}m`, midS.x, midS.y - edgeFs * 0.7);
          }
        }

        // Rótulo do terreno (Rua + Área total — escala real de papel, limpo sem barra gigante)
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        sb.polygon.forEach((p) => {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        });
        const badgeFs = PAPER_MM_SPEC.siteStreetFont * pxPerMm;
        if (badgeFs >= 2.2) {
          const areaM2 = computePolygonAreaM2(sb.polygon);
          const topMid = worldToScreen((minX + maxX) / 2, maxY);
          const badge = `${sb.streetName ? `${sb.streetName} • ` : ''}TERRENO ${areaM2.toFixed(2)} m²`;
          ctx.font = `700 ${badgeFs}px "Inter", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          if (isSel) {
            const bw = ctx.measureText(badge).width;
            ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(topMid.x - bw / 2 - 4, topMid.y - badgeFs * 2.1, bw + 8, badgeFs * 1.45, 3);
            ctx.fill();
            ctx.stroke();
          }
          ctx.fillStyle = isSel ? (isMonoPlan ? '#0284c7' : '#38bdf8') : isMonoPlan ? '#0f172a' : '#6ee7b7';
          ctx.fillText(badge, topMid.x, topMid.y - badgeFs * 0.8);
        }
        ctx.restore();
      });

      // A1B. Telhados de pavimentos inferiores vistos de cima (ex.: cobertura da varanda do 1º piso no 2º piso)
      lowerLevelRoofs.forEach((rf) => {
        const overlay = computeRoofOverlay2D(rf);
        const eaves = overlay.eavesPolygon;
        if (eaves.length < 3) return;

        ctx.save();
        ctx.beginPath();
        const s0 = worldToScreen(eaves[0].x, eaves[0].y);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 1; i < eaves.length; i++) {
          const pt = worldToScreen(eaves[i].x, eaves[i].y);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        if (!isWirePlan) {
          ctx.fillStyle = isMonoPlan ? 'rgba(241, 245, 249, 0.55)' : 'rgba(148, 163, 184, 0.08)';
          ctx.fill();
        }
        ctx.strokeStyle = isMonoPlan ? 'rgba(51, 65, 85, 0.72)' : 'rgba(148, 163, 184, 0.72)';
        ctx.lineWidth = 1.05;
        ctx.stroke();

        // Cumeeiras e espigões vistos de cima (linha contínua fina)
        ctx.strokeStyle = isMonoPlan ? 'rgba(71, 85, 105, 0.65)' : 'rgba(148, 163, 184, 0.62)';
        ctx.lineWidth = 0.9;
        [...overlay.ridgeLines, ...overlay.hipLines].forEach((ln) => {
          const ls = worldToScreen(ln.start.x, ln.start.y);
          const le = worldToScreen(ln.end.x, ln.end.y);
          ctx.beginPath();
          ctx.moveTo(ls.x, ls.y);
          ctx.lineTo(le.x, le.y);
          ctx.stroke();
        });

        // Simbologia discreta de inclinação (triângulo sólido + percentual orientado)
        overlay.slopeArrows.forEach((arrow) => {
          const as = worldToScreen(arrow.start.x, arrow.start.y);
          const ae = worldToScreen(arrow.end.x, arrow.end.y);
          const sym = computeRoofSlopeSymbolPaper(as.x, as.y, ae.x, ae.y, arrow.label, pxPerMm * 0.85);
          if (!sym) return;
          const [tip, b1, b2] = sym.triangle;
          ctx.fillStyle = isMonoPlan ? '#334155' : 'rgba(148, 163, 184, 0.85)';
          ctx.beginPath();
          ctx.moveTo(tip.x, tip.y);
          ctx.lineTo(b1.x, b1.y);
          ctx.lineTo(b2.x, b2.y);
          ctx.closePath();
          ctx.fill();

          if (sym.fontSizeMm >= 2.0) {
            ctx.save();
            ctx.translate(sym.textPos.x, sym.textPos.y);
            ctx.rotate((sym.svgRotateDeg * Math.PI) / 180);
            ctx.font = `600 ${sym.fontSizeMm}px "JetBrains Mono", monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = isMonoPlan ? '#334155' : 'rgba(203, 213, 225, 0.88)';
            ctx.fillText(sym.label, 0, 0);
            ctx.restore();
          }
        });
        ctx.restore();
      });

      // A2. Regiões Preenchidas / Hachuras 2D (Cerâmica 45°, Grama, Concreto, Sólido)
      levelFilledRegions.forEach((fr) => {
        if (fr.polygon.length < 3) return;
        if (!isWirePlan) {
          drawHatchPolygon2D(
            ctx,
            fr.polygon,
            fr.pattern,
            fr.spacing || 0.45,
            isMonoPlan ? '#64748b' : fr.color || '#38bdf8',
            isMonoPlan ? Math.min(0.28, fr.opacity ?? 0.28) : fr.opacity ?? 0.45,
            worldToScreen,
            zoom
          );
        }
        ctx.save();
        ctx.beginPath();
        const f0 = worldToScreen(fr.polygon[0].x, fr.polygon[0].y);
        ctx.moveTo(f0.x, f0.y);
        for (let i = 1; i < fr.polygon.length; i++) {
          const fi = worldToScreen(fr.polygon[i].x, fr.polygon[i].y);
          ctx.lineTo(fi.x, fi.y);
        }
        ctx.closePath();
        ctx.strokeStyle = isMonoPlan ? '#94a3b8' : fr.color || 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      });

      // A3. Linhas de Detalhe 2D (Contínua, Tracejada, Traço-Ponto)
      levelDetailLines.forEach((dl) => {
        const s = worldToScreen(dl.start.x, dl.start.y);
        const e = worldToScreen(dl.end.x, dl.end.y);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.strokeStyle = isMonoPlan ? '#0f172a' : dl.color || '#94a3b8';
        ctx.lineWidth = dl.lineWidth || 1.5;
        if (dl.lineStyle === 'dashed') ctx.setLineDash([7, 4]);
        else if (dl.lineStyle === 'dashdot') ctx.setLineDash([9, 4, 2, 4]);
        ctx.stroke();
        ctx.restore();
      });

      // B. Telhados Existentes (Beiral tracejado, Cumeeira, Espigões e Setas de Caimento %)
      levelRoofs.forEach((rf) => {
        if (rf.polygon.length < 3) return;
        const overlay = computeRoofOverlay2D(rf);
        const eaves = overlay.eavesPolygon;
        if (eaves.length < 3) return;

        ctx.save();
        // Contorno de beiral (projeção tracejada)
        ctx.beginPath();
        const start = worldToScreen(eaves[0].x, eaves[0].y);
        ctx.moveTo(start.x, start.y);
        for (let i = 1; i < eaves.length; i++) {
          const pt = worldToScreen(eaves[i].x, eaves[i].y);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        if (!isWirePlan) {
          ctx.fillStyle = isMonoPlan ? 'rgba(241, 245, 249, 0.45)' : 'rgba(249, 115, 22, 0.05)';
          ctx.fill();
        }
        ctx.strokeStyle = isMonoPlan ? '#334155' : 'rgba(249, 115, 22, 0.72)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([7, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        // Cumeeiras (traço contínuo forte)
        ctx.strokeStyle = isMonoPlan ? '#0f172a' : '#f97316';
        ctx.lineWidth = 2;
        overlay.ridgeLines.forEach((ln) => {
          const s = worldToScreen(ln.start.x, ln.start.y);
          const e = worldToScreen(ln.end.x, ln.end.y);
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
        });

        // Espigões (4 águas)
        ctx.strokeStyle = isMonoPlan ? '#334155' : 'rgba(249, 115, 22, 0.78)';
        ctx.lineWidth = 1.3;
        overlay.hipLines.forEach((ln) => {
          const s = worldToScreen(ln.start.x, ln.start.y);
          const e = worldToScreen(ln.end.x, ln.end.y);
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
        });

        // Simbologia de caimento (triângulo sólido + percentual orientado atrás da base)
        overlay.slopeArrows.forEach((arrow) => {
          const s = worldToScreen(arrow.start.x, arrow.start.y);
          const e = worldToScreen(arrow.end.x, arrow.end.y);
          const sym = computeRoofSlopeSymbolPaper(s.x, s.y, e.x, e.y, arrow.label, pxPerMm);
          if (!sym) return;
          const [tip, b1, b2] = sym.triangle;

          ctx.fillStyle = isMonoPlan ? '#0f172a' : '#fb923c';
          ctx.beginPath();
          ctx.moveTo(tip.x, tip.y);
          ctx.lineTo(b1.x, b1.y);
          ctx.lineTo(b2.x, b2.y);
          ctx.closePath();
          ctx.fill();

          if (sym.fontSizeMm >= 2.0) {
            ctx.save();
            ctx.translate(sym.textPos.x, sym.textPos.y);
            ctx.rotate((sym.svgRotateDeg * Math.PI) / 180);
            ctx.font = `700 ${sym.fontSizeMm}px "JetBrains Mono", monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = isMonoPlan ? '#0f172a' : '#fdba74';
            ctx.fillText(sym.label, 0, 0);
            ctx.restore();
          }
        });
        ctx.restore();
      });

      // B2. Pilares 2D Existentes (Seção estrutural preenchida com X técnico NBR)
      levelColumns.forEach((col) => {
        const sc = worldToScreen(col.position.x, col.position.y);
        ctx.save();
        ctx.translate(sc.x, sc.y);
        const colFill = isWirePlan
          ? 'transparent'
          : isMonoPlan
            ? 'rgba(226, 232, 240, 0.72)'
            : 'rgba(148, 163, 184, 0.48)';
        const colStroke = '#0f172a';
        const colDiag = isMonoPlan ? '#475569' : '#0369a1';
        if (col.shape === 'circular') {
          const rPx = Math.max(4, (col.width / 2) * zoom);
          ctx.beginPath();
          ctx.arc(0, 0, rPx, 0, Math.PI * 2);
          if (!isWirePlan) {
            ctx.fillStyle = colFill;
            ctx.fill();
          }
          ctx.strokeStyle = colStroke;
          ctx.lineWidth = 1.8;
          ctx.stroke();
          // Cruz interna
          ctx.beginPath();
          ctx.moveTo(-rPx * 0.6, 0);
          ctx.lineTo(rPx * 0.6, 0);
          ctx.moveTo(0, -rPx * 0.6);
          ctx.lineTo(0, rPx * 0.6);
          ctx.lineWidth = 1;
          ctx.strokeStyle = colDiag;
          ctx.stroke();
        } else {
          ctx.rotate(-((col.rotation || 0) * Math.PI) / 180);
          const wPx = Math.max(6, col.width * zoom);
          const dPx = Math.max(6, col.depth * zoom);
          if (!isWirePlan) {
            ctx.fillStyle = colFill;
            ctx.fillRect(-wPx / 2, -dPx / 2, wPx, dPx);
          }
          ctx.strokeStyle = colStroke;
          ctx.lineWidth = 1.8;
          ctx.strokeRect(-wPx / 2, -dPx / 2, wPx, dPx);
          // Diagonal estrutural X
          ctx.beginPath();
          ctx.moveTo(-wPx / 2, -dPx / 2);
          ctx.lineTo(wPx / 2, dPx / 2);
          ctx.moveTo(wPx / 2, -dPx / 2);
          ctx.lineTo(-wPx / 2, dPx / 2);
          ctx.strokeStyle = colDiag;
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
        ctx.restore();
      });

      // B3. Guarda-Corpos e Muretas 2D Existentes
      levelRailings.forEach((rl) => {
        if (rl.points.length < 2) return;
        ctx.save();
        const isGlass = rl.style === 'glass';
        const isParapet = rl.style === 'parapet';
        ctx.strokeStyle = isMonoPlan
          ? '#334155'
          : isGlass
            ? '#0284c7'
            : isParapet
              ? '#475569'
              : '#334155';
        ctx.lineWidth = isParapet ? Math.max(3, (rl.thickness || 0.12) * zoom) : 2.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        const first = worldToScreen(rl.points[0].x, rl.points[0].y);
        ctx.moveTo(first.x, first.y);
        for (let i = 1; i < rl.points.length; i++) {
          const pt = worldToScreen(rl.points[i].x, rl.points[i].y);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();

        // Montantes (dots) em guarda-corpo metálico ou vidro
        if (!isParapet) {
          ctx.fillStyle = '#0f172a';
          rl.points.forEach((p) => {
            const sp = worldToScreen(p.x, p.y);
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 3, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        ctx.restore();
      });

      // B4. Blocos / Famílias 2D (Louças, Mobiliário, Caixa d'Água, Fossa/Filtro/Sumidouro)
      levelBlocks.forEach((blk) => {
        drawBlock2D(
          ctx,
          blk,
          worldToScreen,
          zoom,
          isWirePlan
            ? { stroke: '#334155', fill: 'transparent' }
            : isMonoPlan
              ? { stroke: '#334155', fill: 'rgba(241, 245, 249, 0.5)' }
              : { stroke: '#1e293b', fill: 'rgba(226, 232, 240, 0.55)' }
        );
      });

      // C. Separadores de Ambiente (Linha Traço-Ponto Magenta - Filtrado por Nível)
      levelSeparators.forEach((sep) => {
        const s = worldToScreen(sep.start.x, sep.start.y);
        const e = worldToScreen(sep.end.x, sep.end.y);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.strokeStyle = '#ec4899'; // Magenta arquitetônico
        ctx.lineWidth = 1.5;
        ctx.setLineDash([8, 4, 2, 4]); // Traço-ponto
        ctx.stroke();
        ctx.restore();
      });

      // D. Portas 2D Existentes (Giro, Dupla/Portão, Correr, Pivotante, Vão Livre + Tags L/H)
      levelDoors.forEach((door) => {
        const host = levelWalls.find((w) => w.id === door.wallId);
        if (!host) return;

        const dx = host.end.x - host.start.x;
        const dy = host.end.y - host.start.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len < 0.1) return;

        const ux = dx / len;
        const uy = dy / len;
        const perpX = -uy;
        const perpY = ux;

        const doorCx = host.start.x + ux * (door.offsetRatio * len);
        const doorCy = host.start.y + uy * (door.offsetRatio * len);
        const halfW = door.width / 2;
        const facingSign = door.flipFacing ? -1 : 1;
        const doorCat = door.category || 'Giro';
        const baseAngle = Math.atan2(uy, ux);

        if (doorCat === 'VaoLivre') {
          // Vão Livre / Passagem aberta: 2 linhas tracejadas finas de projeção de verga
          const pA1 = worldToScreen(doorCx - ux * halfW + perpX * (host.thickness / 2), doorCy - uy * halfW + perpY * (host.thickness / 2));
          const pB1 = worldToScreen(doorCx + ux * halfW + perpX * (host.thickness / 2), doorCy + uy * halfW + perpY * (host.thickness / 2));
          const pA2 = worldToScreen(doorCx - ux * halfW - perpX * (host.thickness / 2), doorCy - uy * halfW - perpY * (host.thickness / 2));
          const pB2 = worldToScreen(doorCx + ux * halfW - perpX * (host.thickness / 2), doorCy + uy * halfW - perpY * (host.thickness / 2));
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = isMonoPlan ? '#475569' : 'rgba(148, 163, 184, 0.85)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(pA1.x, pA1.y);
          ctx.lineTo(pB1.x, pB1.y);
          ctx.moveTo(pA2.x, pA2.y);
          ctx.lineTo(pB2.x, pB2.y);
          ctx.stroke();
          ctx.restore();
        } else if (doorCat === 'Correr') {
          // Porta de Correr 2 folhas sobrepostas paralelas
          const off = host.thickness * 0.22;
          const l1s = worldToScreen(doorCx - ux * halfW + perpX * off, doorCy - uy * halfW + perpY * off);
          const l1e = worldToScreen(doorCx + ux * (halfW * 0.15) + perpX * off, doorCy + uy * (halfW * 0.15) + perpY * off);
          const l2s = worldToScreen(doorCx - ux * (halfW * 0.15) - perpX * off, doorCy - uy * (halfW * 0.15) - perpY * off);
          const l2e = worldToScreen(doorCx + ux * halfW - perpX * off, doorCy + uy * halfW - perpY * off);
          ctx.save();
          ctx.strokeStyle = isMonoPlan ? '#0f172a' : '#0284c7';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(l1s.x, l1s.y);
          ctx.lineTo(l1e.x, l1e.y);
          ctx.moveTo(l2s.x, l2s.y);
          ctx.lineTo(l2e.x, l2e.y);
          ctx.stroke();
          ctx.restore();
        } else if (doorCat === 'Dupla') {
          // Porta / Portão Folha Dupla (2 folhas + 2 arcos de 90° opostos)
          const leafW = door.width / 2;
          const hLeft = { x: doorCx - ux * halfW, y: doorCy - uy * halfW };
          const hRight = { x: doorCx + ux * halfW, y: doorCy + uy * halfW };
          const hLScr = worldToScreen(hLeft.x, hLeft.y);
          const hRScr = worldToScreen(hRight.x, hRight.y);
          const tipLScr = worldToScreen(hLeft.x + perpX * (leafW * facingSign), hLeft.y + perpY * (leafW * facingSign));
          const tipRScr = worldToScreen(hRight.x + perpX * (leafW * facingSign), hRight.y + perpY * (leafW * facingSign));

          ctx.strokeStyle = isMonoPlan ? '#0f172a' : '#b45309';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(hLScr.x, hLScr.y);
          ctx.lineTo(tipLScr.x, tipLScr.y);
          ctx.moveTo(hRScr.x, hRScr.y);
          ctx.lineTo(tipRScr.x, tipRScr.y);
          ctx.stroke();

          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = isMonoPlan ? 'rgba(51, 65, 85, 0.72)' : 'rgba(180, 83, 9, 0.72)';
          ctx.lineWidth = 1.2;
          const endAngle = baseAngle + (Math.PI / 2) * facingSign;
          ctx.beginPath();
          ctx.arc(hLScr.x, hLScr.y, leafW * zoom, -baseAngle, -endAngle, facingSign > 0);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(hRScr.x, hRScr.y, leafW * zoom, -(baseAngle + Math.PI), -endAngle, facingSign < 0);
          ctx.stroke();
          ctx.restore();
        } else {
          // Porta de Giro / Pivotante (1 folha + arco 90°)
          const isLeftHinge = !door.flipHand;
          const hingeX = isLeftHinge ? doorCx - ux * halfW : doorCx + ux * halfW;
          const hingeY = isLeftHinge ? doorCy - uy * halfW : doorCy + uy * halfW;
          const hingeScreen = worldToScreen(hingeX, hingeY);

          const leafEndX = hingeX + perpX * (door.width * facingSign);
          const leafEndY = hingeY + perpY * (door.width * facingSign);
          const leafScreen = worldToScreen(leafEndX, leafEndY);

          ctx.beginPath();
          ctx.moveTo(hingeScreen.x, hingeScreen.y);
          ctx.lineTo(leafScreen.x, leafScreen.y);
          ctx.strokeStyle = isMonoPlan ? '#0f172a' : '#b45309';
          ctx.lineWidth = 2;
          ctx.stroke();

          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = isMonoPlan ? 'rgba(51, 65, 85, 0.72)' : 'rgba(180, 83, 9, 0.72)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          const startAngle = isLeftHinge ? baseAngle : baseAngle + Math.PI;
          const endAngle = baseAngle + (Math.PI / 2) * facingSign;
          const anticlockwise = isLeftHinge ? facingSign > 0 : facingSign < 0;
          ctx.arc(
            hingeScreen.x,
            hingeScreen.y,
            door.width * zoom,
            -startAngle,
            -endAngle,
            anticlockwise
          );
          ctx.stroke();
          ctx.restore();
        }

        // Tag automática NBR em fração vertical (ex: 90 / 2.10) — dentro do arco da porta, sem P1/P2 e arrastável
        if (showCatOpeningTags && door.showTag !== false) {
          const baseTagWorld = computeDoorTagWorldPos(door, host);
          if (baseTagWorld) {
            const isDraggingThisTag =
              dragActionRef.current?.mode === 'drag_opening_tag' &&
              dragActionRef.current.apertureType === 'door' &&
              dragActionRef.current.targetId === door.id;
            const tagWorld = isDraggingThisTag && dragActionRef.current
              ? {
                  x: baseTagWorld.x + (dragActionRef.current.currentWorld.x - dragActionRef.current.startWorld.x),
                  y: baseTagWorld.y + (dragActionRef.current.currentWorld.y - dragActionRef.current.startWorld.y),
                }
              : baseTagWorld;
            const tagScr = worldToScreen(tagWorld.x, tagWorld.y);
            if (isDraggingThisTag) {
              const anchorScr = worldToScreen(doorCx, doorCy);
              ctx.save();
              ctx.setLineDash([3, 3]);
              ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(anchorScr.x, anchorScr.y);
              ctx.lineTo(tagScr.x, tagScr.y);
              ctx.stroke();
              ctx.restore();
            }
            const tag = formatOpeningDimensionTag(door.width, door.height, undefined, undefined);
            const frac = formatOpeningFractionTag(door.width, door.height, undefined, undefined);
            drawOpeningTag2D(
              ctx,
              tagScr,
              tag.main,
              undefined,
              isMonoPlan ? '#334155' : '#92400e',
              annotScale,
              frac,
              pxPerMm,
              true
            );
          }
        }
      });

      // E. Janelas 2D Existentes (Correr, Basculante, Fixo + Tags L/H + Peitoril)
      levelWindows.forEach((win) => {
        const host = levelWalls.find((w) => w.id === win.wallId);
        if (!host) return;

        const dx = host.end.x - host.start.x;
        const dy = host.end.y - host.start.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len < 0.1) return;

        const ux = dx / len;
        const uy = dy / len;
        const perpX = -uy;
        const perpY = ux;
        const winCx = host.start.x + ux * (win.offsetRatio * len);
        const winCy = host.start.y + uy * (win.offsetRatio * len);
        const halfW = win.width / 2;

        const p1 = worldToScreen(winCx - ux * halfW, winCy - uy * halfW);
        const p2 = worldToScreen(winCx + ux * halfW, winCy + uy * halfW);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.strokeStyle = isMonoPlan ? '#0f172a' : '#0284c7';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Indicação de projeção tracejada para Janela Basculante / Maxim-ar
        if (win.category === 'Basculante') {
          const proj = host.thickness * 0.85;
          const bp1 = worldToScreen(winCx - ux * halfW + perpX * proj, winCy - uy * halfW + perpY * proj);
          const bp2 = worldToScreen(winCx + ux * halfW + perpX * proj, winCy + uy * halfW + perpY * proj);
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = isMonoPlan ? 'rgba(51, 65, 85, 0.72)' : 'rgba(2, 132, 199, 0.72)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(bp1.x, bp1.y);
          ctx.lineTo(bp2.x, bp2.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }
        ctx.restore();

        // Tag automática NBR em fração vertical + Peitoril ao lado — sem J1/J2 e arrastável
        if (showCatOpeningTags && win.showTag !== false) {
          const baseTagWorld = computeWindowTagWorldPos(win, host);
          if (baseTagWorld) {
            const isDraggingThisTag =
              dragActionRef.current?.mode === 'drag_opening_tag' &&
              dragActionRef.current.apertureType === 'window' &&
              dragActionRef.current.targetId === win.id;
            const tagWorld = isDraggingThisTag && dragActionRef.current
              ? {
                  x: baseTagWorld.x + (dragActionRef.current.currentWorld.x - dragActionRef.current.startWorld.x),
                  y: baseTagWorld.y + (dragActionRef.current.currentWorld.y - dragActionRef.current.startWorld.y),
                }
              : baseTagWorld;
            const tagScr = worldToScreen(tagWorld.x, tagWorld.y);
            if (isDraggingThisTag) {
              const anchorScr = worldToScreen(winCx, winCy);
              ctx.save();
              ctx.setLineDash([3, 3]);
              ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(anchorScr.x, anchorScr.y);
              ctx.lineTo(tagScr.x, tagScr.y);
              ctx.stroke();
              ctx.restore();
            }
            const sillForTag = win.showSillInTag ? win.sillHeight : undefined;
            const tag = formatOpeningDimensionTag(win.width, win.height, sillForTag, undefined);
            const frac = formatOpeningFractionTag(win.width, win.height, sillForTag, undefined);
            drawOpeningTag2D(
              ctx,
              tagScr,
              tag.main,
              tag.sub,
              isMonoPlan ? '#334155' : '#0369a1',
              annotScale,
              frac,
              pxPerMm,
              true
            );
          }
        }
      });

      // F. Escadas 2D Existentes (Reta, em L ou em U com patamar + Linha de Subida + SOBE)
      levelStairs.forEach((st) => {
        const computed = computeStairGeometry(st, levels);
        if (computed.blocks.length === 0) return;

        ctx.save();
        // Contorno de cada degrau e patamar
        computed.blocks.forEach((b) => {
          ctx.beginPath();
          const c0 = worldToScreen(b.corners[0].x, b.corners[0].y);
          ctx.moveTo(c0.x, c0.y);
          for (let i = 1; i < b.corners.length; i++) {
            const ci = worldToScreen(b.corners[i].x, b.corners[i].y);
            ctx.lineTo(ci.x, ci.y);
          }
          ctx.closePath();
          ctx.fillStyle = isWirePlan
            ? 'transparent'
            : isMonoPlan
              ? b.isLanding
                ? 'rgba(241, 245, 249, 0.6)'
                : 'rgba(248, 250, 252, 0.45)'
              : b.isLanding
                ? 'rgba(226, 232, 240, 0.7)'
                : 'rgba(241, 245, 249, 0.55)';
          if (!isWirePlan) ctx.fill();
          ctx.strokeStyle = b.isLanding ? '#0f172a' : '#334155';
          ctx.lineWidth = b.isLanding ? 1.5 : 1.1;
          ctx.stroke();
        });

        // Linha de subida/descida (walkline) com círculo inicial e seta final (SOBE na saída, DESCE na chegada)
        const isArrivalLevel = st.levelId !== activeLevelId && st.topLevelId === activeLevelId;
        const walkPts = isArrivalLevel ? [...computed.walkLine].reverse() : computed.walkLine;
        if (walkPts.length >= 2) {
          const wStart = worldToScreen(walkPts[0].x, walkPts[0].y);
          const wLast = worldToScreen(walkPts[walkPts.length - 1].x, walkPts[walkPts.length - 1].y);
          const wPrev = worldToScreen(walkPts[walkPts.length - 2].x, walkPts[walkPts.length - 2].y);

          ctx.strokeStyle = isMonoPlan ? '#0f172a' : '#0284c7';
          ctx.fillStyle = isMonoPlan ? '#0f172a' : '#0284c7';
          ctx.lineWidth = 1.7;
          ctx.beginPath();
          ctx.arc(wStart.x, wStart.y, 4, 0, Math.PI * 2);
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(wStart.x, wStart.y);
          for (let i = 1; i < walkPts.length; i++) {
            const wp = worldToScreen(walkPts[i].x, walkPts[i].y);
            ctx.lineTo(wp.x, wp.y);
          }
          ctx.stroke();

          // Ponta da seta
          const ang = Math.atan2(wLast.y - wPrev.y, wLast.x - wPrev.x);
          const head = 7;
          ctx.beginPath();
          ctx.moveTo(wLast.x, wLast.y);
          ctx.lineTo(wLast.x - head * Math.cos(ang - 0.45), wLast.y - head * Math.sin(ang - 0.45));
          ctx.lineTo(wLast.x - head * Math.cos(ang + 0.45), wLast.y - head * Math.sin(ang + 0.45));
          ctx.closePath();
          ctx.fill();

          const midPt = walkPts[Math.floor(walkPts.length / 2)];
          const midScreen = worldToScreen(midPt.x, midPt.y);
          const stairFs = PAPER_MM_SPEC.stairLabelFont * pxPerMm;
          if (stairFs >= 2.0) {
            ctx.font = `700 ${stairFs}px "JetBrains Mono", monospace`;
            ctx.textAlign = 'center';
            const dirLabel = isArrivalLevel ? 'DESCE' : 'SOBE';
            ctx.fillText(`${dirLabel} (${computed.stepsCount}d)`, midScreen.x, midScreen.y - stairFs * 0.75);
          }
        }
        ctx.restore();
      });

      // Encerra o recorte rígido de Modelo e inicia o recorte de Anotação (que pode ter margem extra p/ cotas!)
      if (isCropActive && activeCropBox) {
        ctx.restore();
      }
      if (isCropActive && activeAnnotCropBox) {
        ctx.save();
        applyWorldBoxClip(activeAnnotCropBox);
      }

      // G. Ambientes 2D Existentes (Tags com Nome e m² em ponto garantidamente interno - suporta L/U!)
      levelRooms.forEach((room) => {
        if (room.polygon.length < 3) return;

        // Fundo do Ambiente (oculto em Estrutura de Arame e Linha Oculta P&B)
        if (!isWirePlan && !isMonoPlan) {
          ctx.beginPath();
          const start = worldToScreen(room.polygon[0].x, room.polygon[0].y);
          ctx.moveTo(start.x, start.y);
          for (let i = 1; i < room.polygon.length; i++) {
            const pt = worldToScreen(room.polygon[i].x, room.polygon[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(34, 197, 94, 0.05)';
          ctx.fill();
        }

        const baseLabelPt = getRoomLabelWorldPos(room);
        const isDraggingThisRoomLabel =
          dragActionRef.current?.mode === 'drag_room_label' && dragActionRef.current.targetId === room.id;
        const labelPt =
          isDraggingThisRoomLabel && dragActionRef.current
            ? {
                x: baseLabelPt.x + (dragActionRef.current.currentWorld.x - dragActionRef.current.startWorld.x),
                y: baseLabelPt.y + (dragActionRef.current.currentWorld.y - dragActionRef.current.startWorld.y),
              }
            : baseLabelPt;
        const tagScreen = worldToScreen(labelPt.x, labelPt.y);

        // Tag Revit / NBR do Ambiente (escala real de papel, texto limpo sem caixinha — destaque apenas ao selecionar)
        const titleFs = PAPER_MM_SPEC.roomTitleFont * pxPerMm;
        const areaFs = PAPER_MM_SPEC.roomAreaFont * pxPerMm;
        if (titleFs >= 1.8) {
          const title = room.name.toUpperCase();
          const areaStr = `${room.areaM2.toFixed(2)} m²`;
          const lineGap = PAPER_MM_SPEC.roomLineGap * pxPerMm;
          const isSelRoom = selectedElementIds.includes(room.id);

          ctx.save();
          if (isSelRoom) {
            ctx.font = `700 ${titleFs}px "Inter", sans-serif`;
            const titleW = ctx.measureText(title).width;
            ctx.font = `700 ${areaFs}px "JetBrains Mono", monospace`;
            const areaW = ctx.measureText(areaStr).width;
            const bw = Math.max(titleW, areaW) + titleFs * 1.1;
            const bh = titleFs + areaFs + lineGap * 0.8;
            ctx.fillStyle = 'rgba(37, 99, 235, 0.2)';
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(tagScreen.x - bw / 2, tagScreen.y - bh / 2, bw, bh, 3);
            ctx.fill();
            ctx.stroke();
          }

          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isSelRoom ? '#0284c7' : '#0f172a';
          ctx.font = `700 ${titleFs}px "Inter", sans-serif`;
          ctx.fillText(title, tagScreen.x, tagScreen.y - lineGap * 0.45);

          ctx.fillStyle = isSelRoom ? '#0284c7' : isMonoPlan ? '#475569' : '#15803d';
          ctx.font = `700 ${areaFs}px "JetBrains Mono", monospace`;
          ctx.fillText(areaStr, tagScreen.x, tagScreen.y + lineGap * 0.5);
          ctx.restore();
        }
      });

      // G2. Cotas de Nível 2D (Spot Elevations NBR 6492 — escala real de papel)
      levelSpotElevations.forEach((sp) => {
        drawSpotElevation2D(ctx, sp.position, sp.elevation, worldToScreen, {
          selected: selectedElementIds.includes(sp.id),
          label: sp.label,
          pxPerMm,
          paperMode: true,
        });
      });

      // G3. Textos / Notas Livres 2D (escala real de papel)
      levelTextNotes.forEach((tn) => {
        const fSize = PAPER_MM_SPEC.textNoteBaseFont * ((tn.fontSize || 12) / 12) * pxPerMm;
        if (fSize < 1.8) return;
        const sc = worldToScreen(tn.position.x, tn.position.y);
        const isSel = selectedElementIds.includes(tn.id);
        ctx.save();
        ctx.translate(sc.x, sc.y);
        if (tn.rotation) ctx.rotate(-(tn.rotation * Math.PI) / 180);
        ctx.font = `700 ${fSize}px "Inter", sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const lines = (tn.text || 'TEXTO').split('\n');
        const maxW = Math.max(...lines.map((l) => ctx.measureText(l).width));
        const lineStep = fSize * 1.25;
        const totalH = lines.length * lineStep;
        if (isSel) {
          ctx.fillStyle = 'rgba(37, 99, 235, 0.22)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.roundRect(-4, -totalH / 2 - 3, maxW + 8, totalH + 6, 3);
          ctx.fill();
          ctx.stroke();
        }
        const rawTnColor = (tn.color || '').toLowerCase();
        const isLightText =
          !rawTnColor || rawTnColor === '#f8fafc' || rawTnColor === '#ffffff' || rawTnColor === '#e2e8f0';
        ctx.fillStyle = isSel ? '#0284c7' : isMonoPlan || isLightText ? '#0f172a' : tn.color!;
        lines.forEach((line, idx) => {
          const yOff = (idx - (lines.length - 1) / 2) * lineStep;
          ctx.fillText(line, 0, yOff);
        });
        ctx.restore();
      });

      // G4. Setas de Norte 2D (Compass / North Arrows — escala real de papel)
      levelNorthArrows.forEach((na) => {
        drawNorthArrow2D(ctx, na.position, na.rotation, na.scale || 1, worldToScreen, {
          selected: selectedElementIds.includes(na.id),
          pxPerMm,
          paperMode: true,
        });
      });

      // Acumulador de áreas clicáveis (Driving Dimensions permanentes + Cotas Temporárias)
      const nextTempHitBoxes: TempDimHitBox[] = [];
      const hoveredCtrlGlobal = hoveredTempControlRef.current;

      // H. Cotas 2D Existentes no Padrão Revit / NBR (Associativas + Driving Dimensions - Filtrado por Nível)
      const singleSelWallId =
        activeTool === 'select' &&
        selectedElementIds.length === 1 &&
        !dragActionRef.current &&
        !marqueeBoxRef.current &&
        levelWalls.some((w) => w.id === selectedElementIds[0])
          ? selectedElementIds[0]
          : null;

      levelDimensions
        .filter((dim) => !dim.view || dim.view === 'plan')
        .forEach((dim, dimIdx) => {
          const resolved = resolveDimensionPoints(dim, levelWalls);
          if (!resolved.valid) return;

          const startPt = resolved.start;
          const endPt = resolved.end;
          const dx = endPt.x - startPt.x;
          const dy = endPt.y - startPt.y;
          const len = Math.sqrt(dx * dx + dy * dy);
          if (len < 0.05) return;

          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;

          const offset = dim.offset ?? 0.4;

          // Ponto deslocado da cota
          const c1World = { x: startPt.x + nx * offset, y: startPt.y + ny * offset };
          const c2World = { x: endPt.x + nx * offset, y: endPt.y + ny * offset };

          const s1 = worldToScreen(startPt.x, startPt.y);
          const s2 = worldToScreen(endPt.x, endPt.y);
          const sc1 = worldToScreen(c1World.x, c1World.y);
          const sc2 = worldToScreen(c2World.x, c2World.y);

          const isDrivingForSelectedWall =
            Boolean(singleSelWallId) &&
            (dim.startRef?.wallId === singleSelWallId || dim.endRef?.wallId === singleSelWallId);

          drawRevitDimension(ctx, s1, s2, sc1, sc2, len, {
            color: isDrivingForSelectedWall ? '#0284c7' : isMonoPlan ? '#0f172a' : '#0369a1',
            textColor: isDrivingForSelectedWall ? '#0284c7' : '#0f172a',
            pxPerMm,
            staggerIndex: dimIdx,
          });

          // Driving Dimension (Revit): quando uma parede vinculada está selecionada, o valor da cota permanente fica clicável/editável!
          if (isDrivingForSelectedWall && singleSelWallId) {
            const ctrlKey = `drive-${dim.id}`;
            const isHovered = hoveredCtrlGlobal?.controlKey === ctrlKey;
            const midX = (sc1.x + sc2.x) / 2;
            const midY = (sc1.y + sc2.y) / 2;

            const extDx = sc1.x - s1.x;
            const extDy = sc1.y - s1.y;
            const extLen = Math.hypot(extDx, extDy);
            const dimDx = sc2.x - sc1.x;
            const dimDy = sc2.y - sc1.y;
            const dimLenPx = Math.hypot(dimDx, dimDy) || 1;
            const extUx = extLen > 0.5 ? extDx / extLen : -dimDy / dimLenPx;
            const extUy = extLen > 0.5 ? extDy / extLen : dimDx / dimLenPx;

            const textX = midX + extUx * 10;
            const textY = midY + extUy * 10;
            const label = `${len.toFixed(2)} m`;

            ctx.save();
            ctx.font = '700 11px "JetBrains Mono", monospace';
            const lw = ctx.measureText(label).width;
            const bw = lw + 12;
            const bh = 20;
            const bx = textX - bw / 2;
            const by = textY - bh / 2;

            ctx.fillStyle = isHovered ? 'rgba(30, 58, 138, 0.98)' : 'rgba(15, 23, 42, 0.95)';
            ctx.strokeStyle = isHovered ? '#ffffff' : '#60a5fa';
            ctx.lineWidth = isHovered ? 1.6 : 1.2;
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, 4);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isHovered ? '#ffffff' : '#93c5fd';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, textX, textY);
            ctx.restore();

            nextTempHitBoxes.push({
              drivingDim: { dim, selectedWallId: singleSelWallId, currentLen: len },
              controlKey: ctrlKey,
              type: 'permanent_drive',
              x: bx - 2,
              y: by - 2,
              w: bw + 4,
              h: bh + 4,
              cx: textX,
              cy: textY,
              tooltip: 'Cota Permanente • Clique para editar e mover parede',
            });
          }
        });

      // I. Linhas de Corte Existentes (Sections NBR)
      visibleSections.forEach((sec) => {
        const dx = sec.end.x - sec.start.x;
        const dy = sec.end.y - sec.start.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len < 0.1) return;

        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy;
        const ny = ux;

        const s1 = worldToScreen(sec.start.x, sec.start.y);
        const s2 = worldToScreen(sec.end.x, sec.end.y);

        ctx.save();

        // 1. Linha de Corte Traço-Ponto
        const secAccent = isMonoPlan ? '#0f172a' : '#ec4899';
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.strokeStyle = secAccent;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([14, 4, 3, 4]); // Traço-ponto NBR
        ctx.stroke();
        ctx.setLineDash([]);

        // 2. Caixa de Profundidade do Corte (Far Clip Depth) — exibida APENAS quando o corte está selecionado (padrão Revit)
        const dir = sec.direction ?? 1;
        const lookNx = nx * dir;
        const lookNy = ny * dir;
        const farDepth = sec.farClipDepth || 2.0;

        if (selectedElementIds.includes(sec.id)) {
          const f1 = worldToScreen(sec.start.x + lookNx * farDepth, sec.start.y + lookNy * farDepth);
          const f2 = worldToScreen(sec.end.x + lookNx * farDepth, sec.end.y + lookNy * farDepth);
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(f1.x, f1.y);
          ctx.lineTo(f2.x, f2.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.strokeStyle = isMonoPlan ? 'rgba(2, 132, 199, 0.55)' : 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // 3. Símbolos de Ponta Normatizados NBR / Revit em escala real de papel (4 / A101 + Seta de Visão)
        const secRef = resolveSectionSheetReference(sec, state.sheets);
        const radius = PAPER_MM_SPEC.sectionMarkerRadius * pxPerMm;
        const arrowTipOffset = 2.2 * pxPerMm;
        const arrowHalfBase = 1.65 * pxPerMm;
        const topFs = PAPER_MM_SPEC.sectionTopFont * pxPerMm;
        const botFs = PAPER_MM_SPEC.sectionBottomFont * pxPerMm;
        const secStrokeW = Math.max(0.7, Math.min(2.0, 0.28 * pxPerMm));

        // Sentido da seta na tela (Y da tela é invertido em relação a mundo)
        const arrowDirX = lookNx;
        const arrowDirY = -lookNy;
        const perpX = -arrowDirY;
        const perpY = arrowDirX;

        if (radius >= 2.0) {
          [s1, s2].forEach((pt) => {
            // Seta de Sentido de Visão
            const tipX = pt.x + arrowDirX * (radius + arrowTipOffset);
            const tipY = pt.y + arrowDirY * (radius + arrowTipOffset);
            const baseLeftX = pt.x + arrowDirX * (radius * 0.82) - perpX * arrowHalfBase;
            const baseLeftY = pt.y + arrowDirY * (radius * 0.82) - perpY * arrowHalfBase;
            const baseRightX = pt.x + arrowDirX * (radius * 0.82) + perpX * arrowHalfBase;
            const baseRightY = pt.y + arrowDirY * (radius * 0.82) + perpY * arrowHalfBase;

            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(baseLeftX, baseLeftY);
            ctx.lineTo(baseRightX, baseRightY);
            ctx.closePath();
            ctx.fillStyle = secAccent;
            ctx.fill();

            // Círculo normativo dividido horizontalmente (Revit Callout)
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.strokeStyle = secAccent;
            ctx.lineWidth = secStrokeW;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(pt.x - radius + secStrokeW, pt.y);
            ctx.lineTo(pt.x + radius - secStrokeW, pt.y);
            ctx.strokeStyle = secAccent;
            ctx.lineWidth = Math.max(0.55, secStrokeW * 0.65);
            ctx.stroke();

            if (topFs >= 2.0) {
              ctx.fillStyle = '#0f172a';
              ctx.font = `700 ${topFs}px "Inter", sans-serif`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(secRef.top, pt.x, pt.y - radius * 0.44);

              ctx.fillStyle = '#334155';
              ctx.font = `700 ${botFs}px "JetBrains Mono", monospace`;
              ctx.fillText(secRef.bottom, pt.x, pt.y + radius * 0.44);
            }
          });
        }

        ctx.restore();
      });

      // Encerra o recorte de Anotação para desenhar moldura de recorte, seleções e UI de controle sem cortes
      if (isCropActive && activeAnnotCropBox) {
        ctx.restore();
      }

      // Moldura da Região de Recorte (Crop Region Visible) + 4 alças azuis arrastáveis (Topo/Base/Esq/Dir)
      if (planViewCfg.cropVisible && activeCropBox) {
        const tl = worldToScreen(activeCropBox.minX, activeCropBox.maxY);
        const br = worldToScreen(activeCropBox.maxX, activeCropBox.minY);
        ctx.save();
        // Borda tracejada externa do Recorte de Anotação (estilo Autodesk Revit)
        if (planViewCfg.annotationCrop && activeAnnotCropBox) {
          const atl = worldToScreen(activeAnnotCropBox.minX, activeAnnotCropBox.maxY);
          const abr = worldToScreen(activeAnnotCropBox.maxX, activeAnnotCropBox.minY);
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = 'rgba(71, 85, 105, 0.55)';
          ctx.lineWidth = 1.1;
          ctx.strokeRect(atl.x, atl.y, abr.x - atl.x, abr.y - atl.y);
          ctx.setLineDash([]);
        }

        // Borda principal da Região de Recorte
        const isInteractingCrop = Boolean(cropDragRef.current || hoveredCropEdge);
        ctx.strokeStyle = isInteractingCrop ? '#0284c7' : '#0f172a';
        ctx.lineWidth = isInteractingCrop ? 2.0 : 1.4;
        ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

        // 4 Alças azuis arrastáveis no centro de cada aresta (Esq / Dir / Topo / Base)
        const handles = getPlanCropHandlesScreen(activeCropBox);
        handles.forEach((h) => {
          const isHot = hoveredCropEdge === h.edge || cropDragRef.current?.edge === h.edge;
          ctx.fillStyle = isHot ? '#38bdf8' : '#2563eb';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(h.pt.x, h.pt.y, isHot ? 6.2 : 4.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        });
        ctx.restore();
      }

      // ==========================================
      // I.B DESTAQUE REAL DE SELEÇÃO + PRÉ-SELEÇÃO HOVER/TAB (ESTILO AUTODESK REVIT)
      // ==========================================
      const drawElementShapeHighlight = (targetId: string, mode: 'selected' | 'hover') => {
        const isSel = mode === 'selected';
        const accent = isSel ? '#0284c7' : 'rgba(2, 132, 199, 0.78)';
        const tint = isSel ? 'rgba(2, 132, 199, 0.16)' : 'rgba(2, 132, 199, 0.08)';
        const strokeW = isSel ? 2.6 : 2.0;

        // 1. Parede — retângulo exato recortado na face interna em encontros T/L (sem invadir a outra parede)
        const wall = levelWalls.find((w) => w.id === targetId);
        if (wall) {
          const dx = wall.end.x - wall.start.x;
          const dy = wall.end.y - wall.start.y;
          const len = Math.hypot(dx, dy);
          if (len > 0.01) {
            const startJunc = findWallEndpointJunction('start', wall, levelWalls);
            const endJunc = findWallEndpointJunction('end', wall, levelWalls);
            let visStart = startJunc ? startJunc.innerFacePt : wall.start;
            let visEnd = endJunc ? endJunc.innerFacePt : wall.end;
            if (distance(visStart, visEnd) < 0.05) {
              visStart = wall.start;
              visEnd = wall.end;
            }
            const nx = (-dy / len) * (wall.thickness / 2);
            const ny = (dx / len) * (wall.thickness / 2);
            const c1 = worldToScreen(visStart.x + nx, visStart.y + ny);
            const c2 = worldToScreen(visEnd.x + nx, visEnd.y + ny);
            const c3 = worldToScreen(visEnd.x - nx, visEnd.y - ny);
            const c4 = worldToScreen(visStart.x - nx, visStart.y - ny);
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(c1.x, c1.y);
            ctx.lineTo(c2.x, c2.y);
            ctx.lineTo(c3.x, c3.y);
            ctx.lineTo(c4.x, c4.y);
            ctx.closePath();
            ctx.fillStyle = tint;
            ctx.fill();
            ctx.strokeStyle = accent;
            ctx.lineWidth = strokeW;
            ctx.stroke();

            if (isSel) {
              const s = worldToScreen(visStart.x, visStart.y);
              const e = worldToScreen(visEnd.x, visEnd.y);
              [s, e].forEach((pt) => {
                ctx.fillStyle = '#2563eb';
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 4.8, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
              });
            }
            ctx.restore();
          }
          return;
        }

        // 2. Janela — contorno REAL do vão e esquadria alinhado à parede (sem quadrado gigante!)
        const win = levelWindows.find((w) => w.id === targetId);
        if (win) {
          const host = levelWalls.find((w) => w.id === win.wallId);
          if (host) {
            const dx = host.end.x - host.start.x;
            const dy = host.end.y - host.start.y;
            const len = Math.hypot(dx, dy);
            if (len > 0.05) {
              const ux = dx / len;
              const uy = dy / len;
              const perpX = -uy;
              const perpY = ux;
              const cx = host.start.x + ux * (win.offsetRatio * len);
              const cy = host.start.y + uy * (win.offsetRatio * len);
              const halfW = win.width / 2;
              const halfT = host.thickness / 2;

              const corners = [
                worldToScreen(cx - ux * halfW + perpX * halfT, cy - uy * halfW + perpY * halfT),
                worldToScreen(cx + ux * halfW + perpX * halfT, cy + uy * halfW + perpY * halfT),
                worldToScreen(cx + ux * halfW - perpX * halfT, cy + uy * halfW - perpY * halfT),
                worldToScreen(cx - ux * halfW - perpX * halfT, cy - uy * halfW - perpY * halfT),
              ];
              const g1 = worldToScreen(cx - ux * halfW, cy - uy * halfW);
              const g2 = worldToScreen(cx + ux * halfW, cy + uy * halfW);

              ctx.save();
              ctx.beginPath();
              ctx.moveTo(corners[0].x, corners[0].y);
              ctx.lineTo(corners[1].x, corners[1].y);
              ctx.lineTo(corners[2].x, corners[2].y);
              ctx.lineTo(corners[3].x, corners[3].y);
              ctx.closePath();
              ctx.fillStyle = tint;
              ctx.fill();
              ctx.strokeStyle = accent;
              ctx.lineWidth = isSel ? 2.2 : 1.7;
              ctx.stroke();

              // Linha central da folha/vidro em destaque
              ctx.beginPath();
              ctx.moveTo(g1.x, g1.y);
              ctx.lineTo(g2.x, g2.y);
              ctx.strokeStyle = accent;
              ctx.lineWidth = isSel ? 3.5 : 2.8;
              ctx.stroke();

              if (win.category === 'Basculante') {
                const proj = host.thickness * 0.85;
                const bp1 = worldToScreen(cx - ux * halfW + perpX * proj, cy - uy * halfW + perpY * proj);
                const bp2 = worldToScreen(cx + ux * halfW + perpX * proj, cy + uy * halfW + perpY * proj);
                ctx.setLineDash([3, 3]);
                ctx.lineWidth = 1.6;
                ctx.beginPath();
                ctx.moveTo(g1.x, g1.y);
                ctx.lineTo(bp1.x, bp1.y);
                ctx.lineTo(bp2.x, bp2.y);
                ctx.lineTo(g2.x, g2.y);
                ctx.stroke();
              }
              ctx.restore();
            }
          }
          return;
        }

        // 3. Porta — contorno REAL da(s) folha(s), vão e arco(s) de abertura (sem quadrado gigante!)
        const door = levelDoors.find((d) => d.id === targetId);
        if (door) {
          const host = levelWalls.find((w) => w.id === door.wallId);
          if (host) {
            const dx = host.end.x - host.start.x;
            const dy = host.end.y - host.start.y;
            const len = Math.hypot(dx, dy);
            if (len > 0.05) {
              const ux = dx / len;
              const uy = dy / len;
              const perpX = -uy;
              const perpY = ux;
              const doorCx = host.start.x + ux * (door.offsetRatio * len);
              const doorCy = host.start.y + uy * (door.offsetRatio * len);
              const halfW = door.width / 2;
              const halfT = host.thickness / 2;
              const facingSign = door.flipFacing ? -1 : 1;
              const doorCat = door.category || 'Giro';
              const baseAngle = Math.atan2(uy, ux);

              ctx.save();
              // Destaque sutil no vão da parede
              const vCorners = [
                worldToScreen(doorCx - ux * halfW + perpX * halfT, doorCy - uy * halfW + perpY * halfT),
                worldToScreen(doorCx + ux * halfW + perpX * halfT, doorCy + uy * halfW + perpY * halfT),
                worldToScreen(doorCx + ux * halfW - perpX * halfT, doorCy + uy * halfW - perpY * halfT),
                worldToScreen(doorCx - ux * halfW - perpX * halfT, doorCy - uy * halfW - perpY * halfT),
              ];
              ctx.beginPath();
              ctx.moveTo(vCorners[0].x, vCorners[0].y);
              ctx.lineTo(vCorners[1].x, vCorners[1].y);
              ctx.lineTo(vCorners[2].x, vCorners[2].y);
              ctx.lineTo(vCorners[3].x, vCorners[3].y);
              ctx.closePath();
              ctx.fillStyle = tint;
              ctx.fill();

              if (doorCat === 'VaoLivre') {
                ctx.setLineDash([4, 3]);
                ctx.strokeStyle = accent;
                ctx.lineWidth = isSel ? 2.4 : 1.9;
                ctx.beginPath();
                ctx.moveTo(vCorners[0].x, vCorners[0].y);
                ctx.lineTo(vCorners[1].x, vCorners[1].y);
                ctx.moveTo(vCorners[3].x, vCorners[3].y);
                ctx.lineTo(vCorners[2].x, vCorners[2].y);
                ctx.stroke();
              } else if (doorCat === 'Correr') {
                const off = host.thickness * 0.22;
                const l1s = worldToScreen(doorCx - ux * halfW + perpX * off, doorCy - uy * halfW + perpY * off);
                const l1e = worldToScreen(doorCx + ux * (halfW * 0.15) + perpX * off, doorCy + uy * (halfW * 0.15) + perpY * off);
                const l2s = worldToScreen(doorCx - ux * (halfW * 0.15) - perpX * off, doorCy - uy * (halfW * 0.15) - perpY * off);
                const l2e = worldToScreen(doorCx + ux * halfW - perpX * off, doorCy + uy * halfW - perpY * off);
                ctx.strokeStyle = accent;
                ctx.lineWidth = isSel ? 3.4 : 2.6;
                ctx.beginPath();
                ctx.moveTo(l1s.x, l1s.y);
                ctx.lineTo(l1e.x, l1e.y);
                ctx.moveTo(l2s.x, l2s.y);
                ctx.lineTo(l2e.x, l2e.y);
                ctx.stroke();
              } else if (doorCat === 'Dupla') {
                const leafW = door.width / 2;
                const hLeft = { x: doorCx - ux * halfW, y: doorCy - uy * halfW };
                const hRight = { x: doorCx + ux * halfW, y: doorCy + uy * halfW };
                const hLScr = worldToScreen(hLeft.x, hLeft.y);
                const hRScr = worldToScreen(hRight.x, hRight.y);
                const tipLScr = worldToScreen(hLeft.x + perpX * (leafW * facingSign), hLeft.y + perpY * (leafW * facingSign));
                const tipRScr = worldToScreen(hRight.x + perpX * (leafW * facingSign), hRight.y + perpY * (leafW * facingSign));

                ctx.strokeStyle = accent;
                ctx.lineWidth = isSel ? 3.4 : 2.6;
                ctx.beginPath();
                ctx.moveTo(hLScr.x, hLScr.y);
                ctx.lineTo(tipLScr.x, tipLScr.y);
                ctx.moveTo(hRScr.x, hRScr.y);
                ctx.lineTo(tipRScr.x, tipRScr.y);
                ctx.stroke();

                ctx.setLineDash([4, 3]);
                ctx.lineWidth = isSel ? 2.0 : 1.6;
                const endAngle = baseAngle + (Math.PI / 2) * facingSign;
                ctx.beginPath();
                ctx.arc(hLScr.x, hLScr.y, leafW * zoom, -baseAngle, -endAngle, facingSign > 0);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(hRScr.x, hRScr.y, leafW * zoom, -(baseAngle + Math.PI), -endAngle, facingSign < 0);
                ctx.stroke();
              } else {
                const isLeftHinge = !door.flipHand;
                const hingeX = isLeftHinge ? doorCx - ux * halfW : doorCx + ux * halfW;
                const hingeY = isLeftHinge ? doorCy - uy * halfW : doorCy + uy * halfW;
                const hingeScreen = worldToScreen(hingeX, hingeY);
                const leafScreen = worldToScreen(
                  hingeX + perpX * (door.width * facingSign),
                  hingeY + perpY * (door.width * facingSign)
                );

                ctx.strokeStyle = accent;
                ctx.lineWidth = isSel ? 3.4 : 2.6;
                ctx.beginPath();
                ctx.moveTo(hingeScreen.x, hingeScreen.y);
                ctx.lineTo(leafScreen.x, leafScreen.y);
                ctx.stroke();

                ctx.setLineDash([4, 3]);
                ctx.lineWidth = isSel ? 2.0 : 1.6;
                const startAngle = isLeftHinge ? baseAngle : baseAngle + Math.PI;
                const endAngle = baseAngle + (Math.PI / 2) * facingSign;
                const anticlockwise = isLeftHinge ? facingSign > 0 : facingSign < 0;
                ctx.beginPath();
                ctx.arc(hingeScreen.x, hingeScreen.y, door.width * zoom, -startAngle, -endAngle, anticlockwise);
                ctx.stroke();
              }
              ctx.restore();
            }
          }
          return;
        }

        // 4. Bloco / Mobiliário — redesenha o contorno REAL do móvel/louça em azul Revit (sem caixa tracejada!)
        const blk = levelBlocks.find((b) => b.id === targetId);
        if (blk) {
          drawBlock2D(ctx, blk, worldToScreen, zoom, {
            stroke: accent,
            fill: tint,
          });
          return;
        }

        // 5. Pilar — círculo ou retângulo exato
        const col = levelColumns.find((c) => c.id === targetId);
        if (col) {
          const sc = worldToScreen(col.position.x, col.position.y);
          ctx.save();
          ctx.translate(sc.x, sc.y);
          ctx.strokeStyle = accent;
          ctx.fillStyle = tint;
          ctx.lineWidth = strokeW;
          if (col.shape === 'circular') {
            const r = Math.max(5, (col.width / 2) * zoom);
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          } else {
            ctx.rotate(-((col.rotation || 0) * Math.PI) / 180);
            const w = Math.max(6, col.width * zoom);
            const d = Math.max(6, col.depth * zoom);
            ctx.fillRect(-w / 2, -d / 2, w, d);
            ctx.strokeRect(-w / 2, -d / 2, w, d);
          }
          ctx.restore();
          return;
        }

        // 6. Cota — destaca a linha REAL deslocada (sc1..sc2), extensões e ticks (não a base invisível!)
        const dim = levelDimensions.find((d) => d.id === targetId);
        if (dim) {
          const resolved = resolveDimensionPoints(dim, levelWalls);
          if (resolved.valid) {
            const dx = resolved.end.x - resolved.start.x;
            const dy = resolved.end.y - resolved.start.y;
            const len = Math.hypot(dx, dy);
            if (len >= 0.05) {
              const nx = -dy / len;
              const ny = dx / len;
              const off = dim.offset ?? 0.4;
              const s1 = worldToScreen(resolved.start.x, resolved.start.y);
              const s2 = worldToScreen(resolved.end.x, resolved.end.y);
              const sc1 = worldToScreen(resolved.start.x + nx * off, resolved.start.y + ny * off);
              const sc2 = worldToScreen(resolved.end.x + nx * off, resolved.end.y + ny * off);
              drawRevitDimension(ctx, s1, s2, sc1, sc2, len, {
                color: accent,
                textColor: accent,
                lineWidth: isSel ? 2.2 : 1.8,
                pxPerMm,
              });
              if (isSel) {
                [sc1, sc2].forEach((pt) => {
                  ctx.save();
                  ctx.fillStyle = '#2563eb';
                  ctx.strokeStyle = '#ffffff';
                  ctx.lineWidth = 1.5;
                  ctx.beginPath();
                  ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.stroke();
                  ctx.restore();
                });
              }
            }
          }
          return;
        }

        // 7. Escada — contornos reais de degraus e patamar
        const st = levelStairs.find((s) => s.id === targetId);
        if (st) {
          const computed = computeStairGeometry(st, levels);
          ctx.save();
          ctx.strokeStyle = accent;
          ctx.fillStyle = tint;
          ctx.lineWidth = strokeW;
          computed.blocks.forEach((b) => {
            ctx.beginPath();
            const c0 = worldToScreen(b.corners[0].x, b.corners[0].y);
            ctx.moveTo(c0.x, c0.y);
            for (let i = 1; i < b.corners.length; i++) {
              const ci = worldToScreen(b.corners[i].x, b.corners[i].y);
              ctx.lineTo(ci.x, ci.y);
            }
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          });
          ctx.restore();
          return;
        }

        // 8. Separador de Ambiente
        const sep = levelSeparators.find((s) => s.id === targetId);
        if (sep) {
          const s = worldToScreen(sep.start.x, sep.start.y);
          const e = worldToScreen(sep.end.x, sep.end.y);
          ctx.save();
          ctx.strokeStyle = accent;
          ctx.lineWidth = isSel ? 3.5 : 2.6;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
          ctx.restore();
          return;
        }

        // 9. Guarda-Corpo / Mureta
        const rl = levelRailings.find((r) => r.id === targetId);
        if (rl && rl.points.length >= 2) {
          ctx.save();
          ctx.beginPath();
          const p0 = worldToScreen(rl.points[0].x, rl.points[0].y);
          ctx.moveTo(p0.x, p0.y);
          for (let i = 1; i < rl.points.length; i++) {
            const pi = worldToScreen(rl.points[i].x, rl.points[i].y);
            ctx.lineTo(pi.x, pi.y);
          }
          ctx.strokeStyle = accent;
          ctx.lineWidth = isSel ? 4.5 : 3.2;
          ctx.stroke();
          ctx.restore();
          return;
        }

        // 10. Linha de Detalhe
        const dl = levelDetailLines.find((d) => d.id === targetId);
        if (dl) {
          const s = worldToScreen(dl.start.x, dl.start.y);
          const e = worldToScreen(dl.end.x, dl.end.y);
          ctx.save();
          ctx.strokeStyle = accent;
          ctx.lineWidth = isSel ? 3.6 : 2.8;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
          ctx.restore();
          return;
        }

        // 11. Linha de Corte
        const sec = elements.sections.find((s) => s.id === targetId);
        if (sec) {
          const s = worldToScreen(sec.start.x, sec.start.y);
          const e = worldToScreen(sec.end.x, sec.end.y);
          ctx.save();
          ctx.strokeStyle = accent;
          ctx.lineWidth = isSel ? 3.2 : 2.4;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
          if (isSel) {
            [s, e].forEach((pt) => {
              ctx.fillStyle = '#2563eb';
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            });
          }
          ctx.restore();
          return;
        }

        // 12. Cota de Nível (Spot Elevation)
        const sp = levelSpotElevations.find((item) => item.id === targetId);
        if (sp) {
          drawSpotElevation2D(ctx, sp.position, sp.elevation, worldToScreen, {
            selected: true,
            label: sp.label,
            pxPerMm,
            paperMode: true,
            alpha: isSel ? 1 : 0.85,
          });
          return;
        }

        // 13. Rosa dos Ventos (North Arrow)
        const na = levelNorthArrows.find((item) => item.id === targetId);
        if (na) {
          drawNorthArrow2D(ctx, na.position, na.rotation, na.scale || 1, worldToScreen, {
            selected: true,
            pxPerMm,
            paperMode: true,
            alpha: isSel ? 1 : 0.85,
          });
          return;
        }

        // 14. Texto Livre (hover outline; selecionado já tem caixa na etapa G3)
        const tn = levelTextNotes.find((item) => item.id === targetId);
        if (tn && !isSel) {
          const fSize = PAPER_MM_SPEC.textNoteBaseFont * ((tn.fontSize || 12) / 12) * pxPerMm;
          if (fSize >= 1.8) {
            const sc = worldToScreen(tn.position.x, tn.position.y);
            ctx.save();
            ctx.translate(sc.x, sc.y);
            if (tn.rotation) ctx.rotate(-(tn.rotation * Math.PI) / 180);
            ctx.font = `700 ${fSize}px "Inter", sans-serif`;
            const lines = (tn.text || 'TEXTO').split('\n');
            const maxW = Math.max(...lines.map((l) => ctx.measureText(l).width));
            const totalH = lines.length * fSize * 1.25;
            ctx.fillStyle = tint;
            ctx.strokeStyle = accent;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.roundRect(-4, -totalH / 2 - 3, maxW + 8, totalH + 6, 3);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }
          return;
        }

        // 15. Polígonos: Piso, Ambiente, Telhado, Hachura, Terreno
        const drawPolyHighlight = (poly: Point2D[], customStroke?: string, customFill?: string) => {
          if (poly.length < 3) return;
          ctx.save();
          ctx.beginPath();
          const first = worldToScreen(poly[0].x, poly[0].y);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < poly.length; i++) {
            const pt = worldToScreen(poly[i].x, poly[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.fillStyle = customFill ?? tint;
          ctx.fill();
          ctx.strokeStyle = customStroke ?? accent;
          ctx.lineWidth = strokeW;
          ctx.stroke();
          ctx.restore();
        };

        const fl = levelFloors.find((f) => f.id === targetId);
        if (fl) {
          drawPolyHighlight(fl.polygon, accent, isSel ? tint : 'rgba(2, 132, 199, 0.05)');
          return;
        }
        const rm = levelRooms.find((r) => r.id === targetId);
        if (rm) {
          drawPolyHighlight(rm.polygon, accent, isSel ? tint : 'rgba(2, 132, 199, 0.06)');
          return;
        }
        const rf = levelRoofs.find((r) => r.id === targetId);
        if (rf) {
          const ov = computeRoofOverlay2D(rf);
          const poly = ov.eavesPolygon.length >= 3 ? ov.eavesPolygon : rf.polygon;
          drawPolyHighlight(poly);
          return;
        }
        const fr = levelFilledRegions.find((f) => f.id === targetId);
        if (fr) {
          drawPolyHighlight(fr.polygon);
          return;
        }
        const sb = allSiteBoundaries.find((s) => s.id === targetId);
        if (sb) {
          drawPolyHighlight(sb.polygon);
        }
      };

      // 1) Elementos selecionados
      if (selectedElementIds && selectedElementIds.length > 0) {
        selectedElementIds.forEach((id) => drawElementShapeHighlight(id, 'selected'));
      }

      // 2) Pré-destaque Hover + Tab (antes do clique, estilo Autodesk Revit)
      const hoverList = hoveredCandidatesRef.current;
      const hoverIdx = hoverList.length > 0 ? Math.min(hoveredTabIndexRef.current, hoverList.length - 1) : -1;
      const activeHover = hoverIdx >= 0 ? hoverList[hoverIdx] : null;
      if (
        activeHover &&
        !isPanningRef.current &&
        !dragActionRef.current &&
        !marqueeBoxRef.current &&
        !hoveredTempControlRef.current
      ) {
        if ((activeHover.kind === 'door_tag' || activeHover.kind === 'window_tag') && activeHover.tagBox) {
          const tb = activeHover.tagBox;
          ctx.save();
          ctx.fillStyle = isMonoPlan ? 'rgba(2, 132, 199, 0.14)' : 'rgba(56, 189, 248, 0.22)';
          ctx.strokeStyle = isMonoPlan ? '#0284c7' : '#38bdf8';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.roundRect(tb.x, tb.y, tb.w, tb.h, 4);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        } else if (activeHover.kind === 'element' && !selectedElementIds.includes(activeHover.id)) {
          drawElementShapeHighlight(activeHover.id, 'hover');
        }

        // Etiqueta discreta estilo Revit próxima ao cursor (mostra Tab 1/N quando há itens sobrepostos)
        if (mouse.x > 0 && mouse.y > 0) {
          const hintText =
            hoverList.length > 1
              ? `${activeHover.label}  •  Tab (${hoverIdx + 1}/${hoverList.length})`
              : activeHover.label;
          ctx.save();
          ctx.font = '600 10.5px "Inter", sans-serif';
          const tw = ctx.measureText(hintText).width;
          const bw = tw + 14;
          const bh = 20;
          const bx = Math.min(canvas.width - bw - 8, mouse.x + 14);
          const by = Math.min(canvas.height - bh - 8, mouse.y + 18);
          ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
          ctx.strokeStyle = hoverList.length > 1 ? '#38bdf8' : 'rgba(148, 163, 184, 0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(hintText, bx + 7, by + bh / 2);
          ctx.restore();
        }
      }

      // ==========================================
      // II. FEEDBACK INTERATIVO DA FERRAMENTA ATIVA
      // ==========================================

      // A. Ferramenta PAREDE (Linha Elástica ou Retângulo e Cotas Dinâmicas)
      if (drawingStart && activeTool === 'wall' && snapped) {
        if (drawMode === 'rectangle') {
          // Preview Retangular de Parede (4 Paredes)
          const p1 = worldToScreen(drawingStart.x, drawingStart.y);
          const p2 = worldToScreen(snapped.x, drawingStart.y);
          const p3 = worldToScreen(snapped.x, snapped.y);
          const p4 = worldToScreen(drawingStart.x, snapped.y);

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.lineTo(p4.x, p4.y);
          ctx.closePath();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = Math.max(3, defaults.wall.thickness * zoom);
          ctx.stroke();

          // Medidas do retângulo
          const dxM = Math.abs(snapped.x - drawingStart.x);
          const dyM = Math.abs(snapped.y - drawingStart.y);
          const midRx = (p1.x + p3.x) / 2;
          const midRy = (p1.y + p3.y) / 2;
          const rLabel = `${dxM.toFixed(2)} m x ${dyM.toFixed(2)} m (Caixa de Paredes)`;
          ctx.font = '700 12px "JetBrains Mono", monospace';
          const rLw = ctx.measureText(rLabel).width;
          ctx.fillStyle = 'rgba(12, 16, 23, 0.95)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(midRx - rLw / 2 - 8, midRy - 12, rLw + 16, 24, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(rLabel, midRx, midRy);
          ctx.restore();
        } else {
          // Preview de Linha de Parede Contínua
          const screenStart = worldToScreen(drawingStart.x, drawingStart.y);
          const screenSnap = worldToScreen(snapped.x, snapped.y);

          ctx.beginPath();
          ctx.moveTo(screenStart.x, screenStart.y);
          ctx.lineTo(screenSnap.x, screenSnap.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = Math.max(3, defaults.wall.thickness * zoom);
          ctx.lineCap = 'round';
          ctx.stroke();

          const distMeters = distance(drawingStart, snapped);
          const midX = (screenStart.x + screenSnap.x) / 2;
          const midY = (screenStart.y + screenSnap.y) / 2;

          const hasPolarAngle = currentSnapped?.polarAngle !== undefined;
          const label = hasPolarAngle
            ? `${distMeters.toFixed(2)} m  ∠ ${currentSnapped.polarAngle}°`
            : `${distMeters.toFixed(2)} m`;

          ctx.fillStyle = 'rgba(12, 16, 23, 0.95)';
          ctx.strokeStyle = hasPolarAngle ? '#10b981' : '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.font = '700 13px "JetBrains Mono", monospace';
          const textWidth = ctx.measureText(label).width;

          ctx.beginPath();
          ctx.roundRect(midX - textWidth / 2 - 10, midY - 26, textWidth + 20, 24, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = hasPolarAngle ? '#10b981' : '#38bdf8';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, midX, midY - 14);
        }
      }

      // B. Ferramenta PORTA (Ghost Preview na Parede mais próxima do nível ativo — formato fiel por categoria)
      if (activeTool === 'door') {
        const host = findNearestHostWall(rawWorld, levelWalls, 1.2);
        if (host) {
          const dx = host.wall.end.x - host.wall.start.x;
          const dy = host.wall.end.y - host.wall.start.y;
          const len = Math.sqrt(dx * dx + dy * dy);
          const ux = dx / len;
          const uy = dy / len;
          const perpX = -uy;
          const perpY = ux;

          const cx = host.projectedPoint.x;
          const cy = host.projectedPoint.y;
          const halfW = defaults.door.width / 2;
          const facingSign = doorFlipFacing ? -1 : 1;
          const doorCat = defaults.door.category || 'Giro';
          const baseAngle = Math.atan2(uy, ux);
          const centerScreen = worldToScreen(cx, cy);

          // Destaque sutil do vão sobre a parede durante o posicionamento
          const pOpenStart = worldToScreen(cx - ux * halfW, cy - uy * halfW);
          const pOpenEnd = worldToScreen(cx + ux * halfW, cy + uy * halfW);
          ctx.save();
          ctx.strokeStyle = 'rgba(11, 17, 32, 0.88)';
          ctx.lineWidth = Math.max(4, host.wall.thickness * zoom + 1);
          ctx.beginPath();
          ctx.moveTo(pOpenStart.x, pOpenStart.y);
          ctx.lineTo(pOpenEnd.x, pOpenEnd.y);
          ctx.stroke();
          ctx.restore();

          let tipColor = '#f59e0b';
          let tipText = 'Clique para fixar porta • [Espaço] 4 opções (lado / abertura)';

          if (doorCat === 'VaoLivre') {
            // Vão Livre / Passagem aberta: 2 linhas tracejadas de projeção de verga
            const pA1 = worldToScreen(cx - ux * halfW + perpX * (host.wall.thickness / 2), cy - uy * halfW + perpY * (host.wall.thickness / 2));
            const pB1 = worldToScreen(cx + ux * halfW + perpX * (host.wall.thickness / 2), cy + uy * halfW + perpY * (host.wall.thickness / 2));
            const pA2 = worldToScreen(cx - ux * halfW - perpX * (host.wall.thickness / 2), cy - uy * halfW - perpY * (host.wall.thickness / 2));
            const pB2 = worldToScreen(cx + ux * halfW - perpX * (host.wall.thickness / 2), cy + uy * halfW - perpY * (host.wall.thickness / 2));
            ctx.save();
            ctx.setLineDash([4, 3]);
            ctx.strokeStyle = '#cbd5e1';
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.moveTo(pA1.x, pA1.y);
            ctx.lineTo(pB1.x, pB1.y);
            ctx.moveTo(pA2.x, pA2.y);
            ctx.lineTo(pB2.x, pB2.y);
            ctx.stroke();
            ctx.restore();
            tipColor = '#cbd5e1';
            tipText = `Vão Livre ${defaults.door.width.toFixed(2)}m • Clique para inserir`;
          } else if (doorCat === 'Correr') {
            // Porta de Correr: 2 folhas paralelas sobrepostas
            const off = host.wall.thickness * 0.22;
            const l1s = worldToScreen(cx - ux * halfW + perpX * off, cy - uy * halfW + perpY * off);
            const l1e = worldToScreen(cx + ux * (halfW * 0.15) + perpX * off, cy + uy * (halfW * 0.15) + perpY * off);
            const l2s = worldToScreen(cx - ux * (halfW * 0.15) - perpX * off, cy - uy * (halfW * 0.15) - perpY * off);
            const l2e = worldToScreen(cx + ux * halfW - perpX * off, cy + uy * halfW - perpY * off);
            ctx.save();
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2.6;
            ctx.beginPath();
            ctx.moveTo(l1s.x, l1s.y);
            ctx.lineTo(l1e.x, l1e.y);
            ctx.moveTo(l2s.x, l2s.y);
            ctx.lineTo(l2e.x, l2e.y);
            ctx.stroke();
            ctx.restore();
            tipColor = '#38bdf8';
            tipText = `Porta de Correr ${defaults.door.width.toFixed(2)}m • Clique para inserir`;
          } else if (doorCat === 'Dupla') {
            // Porta / Portão Folha Dupla: 2 folhas de meia largura + 2 arcos de 90° opostos
            const leafW = defaults.door.width / 2;
            const hLeft = { x: cx - ux * halfW, y: cy - uy * halfW };
            const hRight = { x: cx + ux * halfW, y: cy + uy * halfW };
            const hLScr = worldToScreen(hLeft.x, hLeft.y);
            const hRScr = worldToScreen(hRight.x, hRight.y);
            const tipLScr = worldToScreen(hLeft.x + perpX * (leafW * facingSign), hLeft.y + perpY * (leafW * facingSign));
            const tipRScr = worldToScreen(hRight.x + perpX * (leafW * facingSign), hRight.y + perpY * (leafW * facingSign));

            ctx.save();
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 2.6;
            ctx.beginPath();
            ctx.moveTo(hLScr.x, hLScr.y);
            ctx.lineTo(tipLScr.x, tipLScr.y);
            ctx.moveTo(hRScr.x, hRScr.y);
            ctx.lineTo(tipRScr.x, tipRScr.y);
            ctx.stroke();

            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 1.6;
            const endAngle = baseAngle + (Math.PI / 2) * facingSign;
            ctx.beginPath();
            ctx.arc(hLScr.x, hLScr.y, leafW * zoom, -baseAngle, -endAngle, facingSign > 0);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(hRScr.x, hRScr.y, leafW * zoom, -(baseAngle + Math.PI), -endAngle, facingSign < 0);
            ctx.stroke();
            ctx.restore();
            tipText = 'Porta Dupla • Clique para fixar • [Espaço] inverter abertura';
          } else {
            // Porta de Giro / Pivotante (1 folha + arco 90°)
            const isLeftHinge = !doorFlipHand;
            const hingeX = isLeftHinge ? cx - ux * halfW : cx + ux * halfW;
            const hingeY = isLeftHinge ? cy - uy * halfW : cy + uy * halfW;
            const hingeScreen = worldToScreen(hingeX, hingeY);

            const leafEndX = hingeX + perpX * (defaults.door.width * facingSign);
            const leafEndY = hingeY + perpY * (defaults.door.width * facingSign);
            const leafScreen = worldToScreen(leafEndX, leafEndY);

            // Folha da Porta Preview
            ctx.beginPath();
            ctx.moveTo(hingeScreen.x, hingeScreen.y);
            ctx.lineTo(leafScreen.x, leafScreen.y);
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 3;
            ctx.stroke();

            // Arco de Giro Preview
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 2;
            ctx.beginPath();
            const startAngle = isLeftHinge ? baseAngle : baseAngle + Math.PI;
            const endAngle = baseAngle + (Math.PI / 2) * facingSign;
            const anticlockwise = isLeftHinge ? facingSign > 0 : facingSign < 0;
            ctx.arc(
              hingeScreen.x,
              hingeScreen.y,
              defaults.door.width * zoom,
              -startAngle,
              -endAngle,
              anticlockwise
            );
            ctx.stroke();
            ctx.restore();
          }

          // Cotas Temporárias do Revit: distâncias laterais até paredes em T, pilares, aberturas vizinhas ou quinas
          const doorHoverTempDims = computeApertureTempDimensions(
            {
              id: '__hover_door__',
              type: 'door',
              wallId: host.wall.id,
              offsetRatio: host.ratio,
              width: defaults.door.width,
            },
            levelWalls,
            {},
            false,
            zoom,
            {
              columns: levelColumns,
              otherApertures: [...levelDoors, ...levelWindows],
            }
          );
          for (const td of doorHoverTempDims) {
            const s1 = worldToScreen(td.refOrigin.x, td.refOrigin.y);
            const s2 = worldToScreen(td.targetOrigin.x, td.targetOrigin.y);
            const sc1 = worldToScreen(td.dimP1.x, td.dimP1.y);
            const sc2 = worldToScreen(td.dimP2.x, td.dimP2.y);
            drawRevitDimension(ctx, s1, s2, sc1, sc2, td.value, {
              color: '#38bdf8',
              textColor: '#38bdf8',
            });
          }

          // Dica Flutuante centralizada no vão
          ctx.save();
          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.strokeStyle = tipColor;
          ctx.lineWidth = 1;
          ctx.font = '600 11px "Inter", sans-serif';
          const tipW = ctx.measureText(tipText).width;
          ctx.beginPath();
          ctx.roundRect(centerScreen.x - tipW / 2 - 8, centerScreen.y - 36, tipW + 16, 22, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = tipColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(tipText, centerScreen.x, centerScreen.y - 25);
          ctx.restore();
        }
      }

      // C. Ferramenta JANELA (Ghost Preview na Parede do nível ativo — formato fiel por categoria)
      if (activeTool === 'window') {
        const host = findNearestHostWall(rawWorld, levelWalls, 1.2);
        if (host) {
          const dx = host.wall.end.x - host.wall.start.x;
          const dy = host.wall.end.y - host.wall.start.y;
          const len = Math.sqrt(dx * dx + dy * dy);
          const ux = dx / len;
          const uy = dy / len;
          const perpX = -uy;
          const perpY = ux;

          const cx = host.projectedPoint.x;
          const cy = host.projectedPoint.y;
          const halfW = defaults.window.width / 2;
          const winCat = defaults.window.category || 'Correr';

          const p1 = worldToScreen(cx - ux * halfW, cy - uy * halfW);
          const p2 = worldToScreen(cx + ux * halfW, cy + uy * halfW);

          ctx.save();
          // Recorte do vão na parede
          ctx.strokeStyle = 'rgba(11, 17, 32, 0.88)';
          ctx.lineWidth = Math.max(4, host.wall.thickness * zoom + 1);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();

          // Linha principal de esquadria/vidro
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 3;
          ctx.stroke();

          // Projeção tracejada para Janela Basculante / Maxim-ar
          if (winCat === 'Basculante') {
            const proj = host.wall.thickness * 0.85;
            const bp1 = worldToScreen(cx - ux * halfW + perpX * proj, cy - uy * halfW + perpY * proj);
            const bp2 = worldToScreen(cx + ux * halfW + perpX * proj, cy + uy * halfW + perpY * proj);
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(bp1.x, bp1.y);
            ctx.lineTo(bp2.x, bp2.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
          }
          ctx.restore();

          // Cotas Temporárias do Revit para Janela (com paredes em T, pilares e aberturas vizinhas)
          const winHoverTempDims = computeApertureTempDimensions(
            {
              id: '__hover_window__',
              type: 'window',
              wallId: host.wall.id,
              offsetRatio: host.ratio,
              width: defaults.window.width,
            },
            levelWalls,
            {},
            false,
            zoom,
            {
              columns: levelColumns,
              otherApertures: [...levelDoors, ...levelWindows],
            }
          );
          for (const td of winHoverTempDims) {
            const s1 = worldToScreen(td.refOrigin.x, td.refOrigin.y);
            const s2 = worldToScreen(td.targetOrigin.x, td.targetOrigin.y);
            const sc1 = worldToScreen(td.dimP1.x, td.dimP1.y);
            const sc2 = worldToScreen(td.dimP2.x, td.dimP2.y);
            drawRevitDimension(ctx, s1, s2, sc1, sc2, td.value, {
              color: '#38bdf8',
              textColor: '#38bdf8',
            });
          }

          ctx.save();
          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1;
          ctx.font = '600 11px "Inter", sans-serif';
          const catLabel = winCat === 'Basculante' ? 'Basculante' : winCat === 'Fixo' ? 'Fixa' : 'de Correr';
          const tipText = `Janela ${catLabel} ${defaults.window.width.toFixed(2)}m • Clique na parede para inserir`;
          const tipW = ctx.measureText(tipText).width;
          ctx.beginPath();
          ctx.roundRect((p1.x + p2.x) / 2 - tipW / 2 - 8, (p1.y + p2.y) / 2 - 34, tipW + 16, 22, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(tipText, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2 - 23);
          ctx.restore();
        }
      }

      // D. Ferramenta PISO / TELHADO / HACHURA / TERRENO (Polígono ou Retângulo em Construção)
      if (
        (activeTool === 'floor' ||
          activeTool === 'roof' ||
          activeTool === 'filledRegion' ||
          activeTool === 'siteBoundary') &&
        snapped
      ) {
        const previewColor =
          activeTool === 'floor'
            ? '#38bdf8'
            : activeTool === 'roof'
              ? '#ef4444'
              : activeTool === 'siteBoundary'
                ? '#10b981'
                : '#22c55e';
        const previewFill =
          activeTool === 'floor'
            ? 'rgba(56, 189, 248, 0.15)'
            : activeTool === 'roof'
              ? 'rgba(239, 68, 68, 0.15)'
              : activeTool === 'siteBoundary'
                ? 'rgba(16, 185, 129, 0.12)'
                : 'rgba(34, 197, 94, 0.16)';
        const previewName =
          activeTool === 'floor'
            ? 'Piso'
            : activeTool === 'roof'
              ? 'Telhado'
              : activeTool === 'siteBoundary'
                ? 'Terreno / Lote'
                : 'Hachura';

        if (drawMode === 'rectangle' && drawingStart) {
          const p1 = worldToScreen(drawingStart.x, drawingStart.y);
          const p2 = worldToScreen(snapped.x, drawingStart.y);
          const p3 = worldToScreen(snapped.x, snapped.y);
          const p4 = worldToScreen(drawingStart.x, snapped.y);

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.lineTo(p4.x, p4.y);
          ctx.closePath();

          ctx.fillStyle = previewFill;
          ctx.fill();
          ctx.strokeStyle = previewColor;
          ctx.lineWidth = 2;
          ctx.stroke();

          const area = Math.abs(snapped.x - drawingStart.x) * Math.abs(snapped.y - drawingStart.y);
          const midX = (p1.x + p3.x) / 2;
          const midY = (p1.y + p3.y) / 2;
          const label = `${previewName} Retangular • ${area.toFixed(2)} m²`;

          ctx.font = '700 12px "JetBrains Mono", monospace';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(12, 16, 23, 0.95)';
          ctx.strokeStyle = previewColor;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(midX - lw / 2 - 8, midY - 12, lw + 16, 24, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = previewColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, midX, midY);
          ctx.restore();
        } else if (polygonPoints.length > 0) {
          ctx.save();
          ctx.beginPath();
          const first = worldToScreen(polygonPoints[0].x, polygonPoints[0].y);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < polygonPoints.length; i++) {
            const pt = worldToScreen(polygonPoints[i].x, polygonPoints[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          const snapScreen = worldToScreen(snapped.x, snapped.y);
          ctx.lineTo(snapScreen.x, snapScreen.y);

          ctx.fillStyle = previewFill;
          ctx.fill();
          ctx.strokeStyle = previewColor;
          ctx.lineWidth = 2;
          ctx.stroke();

          // Marcador no primeiro ponto para fechar o polígono
          ctx.fillStyle = '#10b981';
          ctx.beginPath();
          ctx.arc(first.x, first.y, 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      // D5. Ferramenta BLOCO / FAMÍLIA (Preview sob cursor + rotação no Espaço)
      if (activeTool === 'block' && snapped) {
        const cat = getBlockCatalogItem(defaults.block.blockType);
        drawBlock2D(
          ctx,
          {
            blockType: cat.kind,
            position: snapped,
            rotation: defaults.block.rotation,
            width: cat.width,
            depth: cat.depth,
            label: cat.shortTag,
          },
          worldToScreen,
          zoom,
          { stroke: '#38bdf8', fill: 'rgba(56, 189, 248, 0.2)', alpha: 0.9 }
        );
        const sc = worldToScreen(snapped.x, snapped.y);
        const tip = `${cat.name} (${defaults.block.rotation}°) • [Espaço] girar`;
        ctx.save();
        ctx.font = '600 11px "Inter", sans-serif';
        const tw = ctx.measureText(tip).width;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(sc.x - tw / 2 - 8, sc.y - 38, tw + 16, 22, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tip, sc.x, sc.y - 27);
        ctx.restore();
      }

      // D6. Ferramenta COTA DE NÍVEL (Spot Elevation NBR — calcula cota real do piso/nível sob o cursor)
      if (activeTool === 'spotElevation' && snapped) {
        const curLvl = levels.find((l) => l.id === activeLevelId);
        const baseE = curLvl?.elevation ?? 0;
        const underFloor = levelFloors.find((fl) => isPointInsidePolygon(snapped, fl.polygon));
        const liveElev = baseE + (underFloor?.elevationOffset || 0);
        drawSpotElevation2D(ctx, snapped, liveElev, worldToScreen, { selected: true, alpha: 0.9 });
      }

      // D7. Ferramenta TEXTO / NOTA 2D (Preview)
      if (activeTool === 'textNote' && snapped) {
        const sc = worldToScreen(snapped.x, snapped.y);
        ctx.save();
        ctx.font = `700 ${defaults.textNote.fontSize || 12}px "Inter", sans-serif`;
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(defaults.textNote.text || 'NOTA TÉCNICA', sc.x, sc.y);
        ctx.restore();
      }

      // D8. Ferramenta LINHA DE DETALHE 2D (Preview)
      if (activeTool === 'detailLine' && drawingStart && snapped) {
        const s = worldToScreen(drawingStart.x, drawingStart.y);
        const e = worldToScreen(snapped.x, snapped.y);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.strokeStyle = defaults.detailLine.color || '#38bdf8';
        ctx.lineWidth = defaults.detailLine.lineWidth || 1.5;
        if (defaults.detailLine.lineStyle === 'dashed') ctx.setLineDash([7, 4]);
        else if (defaults.detailLine.lineStyle === 'dashdot') ctx.setLineDash([9, 4, 2, 4]);
        ctx.stroke();
        ctx.restore();
      }

      // D9. Ferramenta SETA DE NORTE (Preview + rotação no Espaço)
      if (activeTool === 'northArrow' && snapped) {
        drawNorthArrow2D(ctx, snapped, northRotation, 1, worldToScreen, { selected: true, alpha: 0.9 });
      }

      // D2. Ferramenta SEPARADOR DE AMBIENTE (Linha ou Retângulo)
      if (activeTool === 'roomSeparator' && drawingStart && snapped) {
        ctx.save();
        if (drawMode === 'rectangle') {
          const p1 = worldToScreen(drawingStart.x, drawingStart.y);
          const p2 = worldToScreen(snapped.x, drawingStart.y);
          const p3 = worldToScreen(snapped.x, snapped.y);
          const p4 = worldToScreen(drawingStart.x, snapped.y);

          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.lineTo(p4.x, p4.y);
          ctx.closePath();
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 2;
          ctx.setLineDash([8, 4, 2, 4]);
          ctx.stroke();

          const area = Math.abs(snapped.x - drawingStart.x) * Math.abs(snapped.y - drawingStart.y);
          const midX = (p1.x + p3.x) / 2;
          const midY = (p1.y + p3.y) / 2;
          const label = `Separador Retangular • ${area.toFixed(2)} m² (4 Divisões)`;

          ctx.font = '700 11px "JetBrains Mono", monospace';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(12, 16, 23, 0.95)';
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(midX - lw / 2 - 8, midY - 12, lw + 16, 24, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#ec4899';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, midX, midY);
        } else {
          const s = worldToScreen(drawingStart.x, drawingStart.y);
          const e = worldToScreen(snapped.x, snapped.y);

          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 2;
          ctx.setLineDash([8, 4, 2, 4]);
          ctx.stroke();

          const dist = distance(drawingStart, snapped);
          const midX = (s.x + e.x) / 2;
          const midY = (s.y + e.y) / 2;
          const label = `Separador de Ambiente • ${dist.toFixed(2)} m`;

          ctx.font = '700 11px "JetBrains Mono", monospace';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(12, 16, 23, 0.95)';
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(midX - lw / 2 - 8, midY - 12, lw + 16, 24, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#ec4899';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, midX, midY);
        }
        ctx.restore();
      }

      // D3. Ferramenta PILAR (Preview ao vivo sob o cursor com rotação no Espaço)
      if (activeTool === 'column' && snapped) {
        const sc = worldToScreen(snapped.x, snapped.y);
        const colDef = defaults.column;
        ctx.save();
        ctx.translate(sc.x, sc.y);
        if (colDef.shape === 'circular') {
          const rPx = Math.max(5, (colDef.width / 2) * zoom);
          ctx.beginPath();
          ctx.arc(0, 0, rPx, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
          ctx.fill();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.stroke();
        } else {
          ctx.rotate(-(columnRotation * Math.PI) / 180);
          const wPx = Math.max(8, colDef.width * zoom);
          const dPx = Math.max(8, colDef.depth * zoom);
          ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
          ctx.fillRect(-wPx / 2, -dPx / 2, wPx, dPx);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.strokeRect(-wPx / 2, -dPx / 2, wPx, dPx);
        }
        ctx.restore();

        const tip =
          colDef.shape === 'circular'
            ? `Pilar Ø${Math.round(colDef.width * 100)}cm • Clique para posicionar`
            : `Pilar ${Math.round(colDef.width * 100)}×${Math.round(colDef.depth * 100)}cm (${columnRotation}°) • [Espaço] girar`;
        ctx.save();
        ctx.font = '600 11px "JetBrains Mono", monospace';
        const tw = ctx.measureText(tip).width;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(sc.x - tw / 2 - 8, sc.y - 34, tw + 16, 22, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tip, sc.x, sc.y - 23);
        ctx.restore();
      }

      // D4. Ferramenta GUARDA-CORPO / MURETA (Polilinha em construção)
      if (activeTool === 'railing' && snapped && railingPoints.length > 0) {
        ctx.save();
        ctx.beginPath();
        const first = worldToScreen(railingPoints[0].x, railingPoints[0].y);
        ctx.moveTo(first.x, first.y);
        for (let i = 1; i < railingPoints.length; i++) {
          const pt = worldToScreen(railingPoints[i].x, railingPoints[i].y);
          ctx.lineTo(pt.x, pt.y);
        }
        const snapScreen = worldToScreen(snapped.x, snapped.y);
        ctx.lineTo(snapScreen.x, snapScreen.y);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 3;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        const lastPt = railingPoints[railingPoints.length - 1];
        const segLen = distance(lastPt, snapped);
        const midX = (worldToScreen(lastPt.x, lastPt.y).x + snapScreen.x) / 2;
        const midY = (worldToScreen(lastPt.x, lastPt.y).y + snapScreen.y) / 2;
        const tip = `Guarda-corpo • ${segLen.toFixed(2)}m • [Enter] concluir`;
        ctx.font = '600 11px "JetBrains Mono", monospace';
        const tw = ctx.measureText(tip).width;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(midX - tw / 2 - 8, midY - 26, tw + 16, 20, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tip, midX, midY - 16);
        ctx.restore();
      }

      // E. Ferramenta ESCADA (Preview completo: Reta, em L ou em U + Desnível real + Blondel)
      if (activeTool === 'stair' && drawingStart && snapped) {
        const previewStair: StairElement = {
          id: '__preview_stair__',
          type: 'stair',
          start: drawingStart,
          end: snapped,
          width: defaults.stair.width,
          riserHeight: defaults.stair.riserHeight,
          treadDepth: defaults.stair.treadDepth,
          stepsCount: 16,
          layout: defaults.stair.layout,
          turnDirection: defaults.stair.turnDirection,
          totalRise: defaults.stair.totalRise,
          hasRailing: defaults.stair.hasRailing,
          levelId: activeLevelId,
        };
        const previewGeom = computeStairGeometry(previewStair, levels);
        const s = worldToScreen(drawingStart.x, drawingStart.y);
        const e = worldToScreen(snapped.x, snapped.y);
        const blondel = 2 * previewGeom.actualRiser + previewGeom.treadDepth;

        ctx.save();
        previewGeom.blocks.forEach((b) => {
          ctx.beginPath();
          const c0 = worldToScreen(b.corners[0].x, b.corners[0].y);
          ctx.moveTo(c0.x, c0.y);
          for (let i = 1; i < b.corners.length; i++) {
            const ci = worldToScreen(b.corners[i].x, b.corners[i].y);
            ctx.lineTo(ci.x, ci.y);
          }
          ctx.closePath();
          ctx.fillStyle = b.isLanding ? 'rgba(56, 189, 248, 0.22)' : 'rgba(56, 189, 248, 0.1)';
          ctx.fill();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.3;
          ctx.stroke();
        });

        const layoutLbl =
          defaults.stair.layout === 'l-shaped'
            ? `Em L (${defaults.stair.turnDirection === 'left' ? 'Esq' : 'Dir'})`
            : defaults.stair.layout === 'u-shaped'
              ? `Em U (${defaults.stair.turnDirection === 'left' ? 'Esq' : 'Dir'})`
              : 'Reta';
        const badge = `${layoutLbl} • H=${previewGeom.totalRise.toFixed(2)}m • ${previewGeom.stepsCount}d (Esp ${(previewGeom.actualRiser * 100).toFixed(1)}cm • Blondel ${(blondel * 100).toFixed(0)}cm)`;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.font = '600 11px "JetBrains Mono", monospace';
        const bw = ctx.measureText(badge).width;
        ctx.beginPath();
        ctx.roundRect((s.x + e.x) / 2 - bw / 2 - 8, (s.y + e.y) / 2 - 30, bw + 16, 22, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badge, (s.x + e.x) / 2, (s.y + e.y) / 2 - 19);
        ctx.restore();
      }

      // F. Ferramenta AMBIENTE (Detecção Planar Real: Retângulos, L, U, Separadores e Pilares de Canto)
      if (activeTool === 'room') {
        const detected = detectClosedRoomPlanar(rawWorld, levelWalls, levelSeparators, levelColumns);
        if (detected && detected.polygon.length >= 3) {
          const detectedPoly = detected.polygon;
          ctx.beginPath();
          const first = worldToScreen(detectedPoly[0].x, detectedPoly[0].y);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < detectedPoly.length; i++) {
            const pt = worldToScreen(detectedPoly[i].x, detectedPoly[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(34, 197, 94, 0.16)';
          ctx.fill();
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 2;
          ctx.stroke();

          const mouseScreen = worldToScreen(rawWorld.x, rawWorld.y);
          const label = `Clique para criar Ambiente • ${detected.areaM2.toFixed(2)} m²`;

          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 1;
          ctx.font = '700 11px "Inter", sans-serif';
          const lw = ctx.measureText(label).width;
          ctx.beginPath();
          ctx.roundRect(mouseScreen.x - lw / 2, mouseScreen.y - 30, lw + 16, 22, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#22c55e';
          ctx.textAlign = 'center';
          ctx.fillText(label, mouseScreen.x + 8, mouseScreen.y - 16);
        }
      }

      // G1. Feedback da Ferramenta COTA ALINHADA (Dimension com Cadeia Contínua estilo Revit)
      if (activeTool === 'dimension' && snapped) {
        if (dimChain.length === 1) {
          const p1 = dimChain[0].point;
          const s1 = worldToScreen(p1.x, p1.y);
          const s2 = worldToScreen(snapped.x, snapped.y);
          const dist = distance(p1, snapped);

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 4]);
          ctx.stroke();

          const label = `${dist.toFixed(2)} m • Clique na 2ª parede/ponto`;
          ctx.font = '600 11px "JetBrains Mono", monospace';
          const lw = ctx.measureText(label).width;
          const mx = (s1.x + s2.x) / 2;
          const my = (s1.y + s2.y) / 2;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.beginPath();
          ctx.roundRect(mx - lw / 2 - 6, my - 22, lw + 12, 20, 4);
          ctx.fill();
          ctx.fillStyle = '#38bdf8';
          ctx.textAlign = 'center';
          ctx.fillText(label, mx, my - 8);
          ctx.restore();
        } else if (dimChain.length >= 2) {
          const p0 = dimChain[0].point;
          const p1 = dimChain[1].point;
          const axisDx = p1.x - p0.x;
          const axisDy = p1.y - p0.y;
          const axisLen = Math.hypot(axisDx, axisDy);
          if (axisLen > 0.01) {
            const ux = axisDx / axisLen;
            const uy = axisDy / axisLen;
            const nx = -uy;
            const ny = ux;
            const lineOffset = (snapped.x - p0.x) * nx + (snapped.y - p0.y) * ny;

            const sorted = [...dimChain].sort((a, b) => {
              const sa = (a.point.x - p0.x) * ux + (a.point.y - p0.y) * uy;
              const sb = (b.point.x - p0.x) * ux + (b.point.y - p0.y) * uy;
              return sa - sb;
            });

            for (let i = 0; i < sorted.length - 1; i++) {
              const aPt = sorted[i].point;
              const bPt = sorted[i + 1].point;
              const segLen = distance(aPt, bPt);
              if (segLen < 0.02) continue;

              const projA = (aPt.x - p0.x) * ux + (aPt.y - p0.y) * uy;
              const projB = (bPt.x - p0.x) * ux + (bPt.y - p0.y) * uy;
              const c1 = {
                x: p0.x + ux * projA + nx * lineOffset,
                y: p0.y + uy * projA + ny * lineOffset,
              };
              const c2 = {
                x: p0.x + ux * projB + nx * lineOffset,
                y: p0.y + uy * projB + ny * lineOffset,
              };

              const s1 = worldToScreen(aPt.x, aPt.y);
              const s2 = worldToScreen(bPt.x, bPt.y);
              const sc1 = worldToScreen(c1.x, c1.y);
              const sc2 = worldToScreen(c2.x, c2.y);

              drawRevitDimension(ctx, s1, s2, sc1, sc2, segLen, {
                extraNote:
                  i === sorted.length - 2
                    ? 'Clique em outra parede p/ encadear • ou no vazio p/ fixar'
                    : undefined,
              });
            }
          }
        }
      }

      // G2. Feedback da Ferramenta CORTE (Section em 3 Cliques: P1 -> P2 -> Sentido/Profundidade)
      if (activeTool === 'section' && snapped) {
        if (secP1 && !secP2) {
          // Fase 1: Desenhando o traço de corte
          const s1 = worldToScreen(secP1.x, secP1.y);
          const s2 = worldToScreen(snapped.x, snapped.y);
          const dist = distance(secP1, snapped);

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 2;
          ctx.setLineDash([14, 4, 3, 4]);
          ctx.stroke();
          ctx.setLineDash([]);

          const letter = String.fromCharCode(65 + elements.sections.length);
          const label = `Corte ${letter}-${letter} (${dist.toFixed(2)} m) • 2º Clique: Final da linha de corte`;
          const mx = (s1.x + s2.x) / 2;
          const my = (s1.y + s2.y) / 2;

          ctx.font = '600 11px "Inter", sans-serif';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.beginPath();
          ctx.roundRect(mx - lw / 2 - 6, my - 22, lw + 12, 20, 4);
          ctx.fill();
          ctx.fillStyle = '#ec4899';
          ctx.textAlign = 'center';
          ctx.fillText(label, mx, my - 8);
          ctx.restore();
        } else if (secP1 && secP2) {
          // Fase 2: Definindo direção de visão (para cima/baixo/esq/dir) e profundidade
          const s1 = worldToScreen(secP1.x, secP1.y);
          const s2 = worldToScreen(secP2.x, secP2.y);

          const sDx = secP2.x - secP1.x;
          const sDy = secP2.y - secP1.y;
          const sLen = Math.sqrt(sDx * sDx + sDy * sDy) || 1;
          const nx = -sDy / sLen;
          const ny = sDx / sLen;

          // Vetor secP1 -> cursor snapped
          const vx = snapped.x - secP1.x;
          const vy = snapped.y - secP1.y;
          const side = vx * nx + vy * ny;
          const dir = side >= 0 ? 1 : -1;
          const farDepth = Math.max(0.6, Math.abs(side));

          const lookNx = nx * dir;
          const lookNy = ny * dir;

          ctx.save();

          // 1. Linha do corte
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 2;
          ctx.setLineDash([14, 4, 3, 4]);
          ctx.stroke();
          ctx.setLineDash([]);

          // 2. Caixa de profundidade dinâmica estendida no lado do mouse
          const f1 = worldToScreen(secP1.x + lookNx * farDepth, secP1.y + lookNy * farDepth);
          const f2 = worldToScreen(secP2.x + lookNx * farDepth, secP2.y + lookNy * farDepth);
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(f1.x, f1.y);
          ctx.lineTo(f2.x, f2.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([5, 5]);
          ctx.stroke();
          ctx.setLineDash([]);

          // 3. Setas e Círculos com orientação dinâmica para o lado do mouse
          const letter = String.fromCharCode(65 + elements.sections.length);
          const radius = 13;
          const arrowDirX = lookNx;
          const arrowDirY = -lookNy; // Y de tela é invertido
          const perpX = -arrowDirY;
          const perpY = arrowDirX;

          [s1, s2].forEach((pt) => {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
            ctx.fillStyle = '#0f172a';
            ctx.fill();
            ctx.strokeStyle = '#ec4899';
            ctx.lineWidth = 2;
            ctx.stroke();

            const tipX = pt.x + arrowDirX * (radius + 9);
            const tipY = pt.y + arrowDirY * (radius + 9);
            const baseLeftX = pt.x + arrowDirX * radius - perpX * 6;
            const baseLeftY = pt.y + arrowDirY * radius - perpY * 6;
            const baseRightX = pt.x + arrowDirX * radius + perpX * 6;
            const baseRightY = pt.y + arrowDirY * radius + perpY * 6;

            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(baseLeftX, baseLeftY);
            ctx.lineTo(baseRightX, baseRightY);
            ctx.closePath();
            ctx.fillStyle = '#ec4899';
            ctx.fill();

            ctx.fillStyle = '#ffffff';
            ctx.font = '700 12px "Inter", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(letter, pt.x, pt.y);
          });

          // Rótulo de orientação ao usuário
          const mx = (s1.x + s2.x) / 2;
          const my = (s1.y + s2.y) / 2;
          const dirDesc = dir > 0 ? 'Superior / Esquerda' : 'Inferior / Direita';
          const label = `Corte ${letter}-${letter} (${farDepth.toFixed(2)} m) • 3º Clique: Fixar sentido (${dirDesc})`;

          ctx.font = '600 11px "Inter", sans-serif';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.beginPath();
          ctx.roundRect(mx - lw / 2 - 8, my - 24, lw + 16, 20, 4);
          ctx.fill();
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = '#ec4899';
          ctx.textAlign = 'center';
          ctx.fillText(label, mx, my - 10);

          ctx.restore();
        }
      }

      // G. Guias Polares (Raios pontilhados estendidos nos ângulos de 45°)
      if (currentSnapped?.guideLines) {
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 1.8;

        for (const guide of currentSnapped.guideLines) {
          const s = worldToScreen(guide.start.x, guide.start.y);
          const e = worldToScreen(guide.end.x, guide.end.y);
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // ==========================================
      // G.2 COTAS TEMPORÁRIAS ESTILO AUTODESK REVIT
      // (Cursor antes do 1º clique, desenho de parede e elemento selecionado)
      // ==========================================
      let activeTempDims: TemporaryDimensionItem[] = [];

      if (
        activeTool === 'wall' &&
        !drawingStart &&
        currentSnapped &&
        mouse.x > 0 &&
        mouse.y > 0 &&
        !isPanningRef.current
      ) {
        activeTempDims = computeCursorProximityDimensions(
          currentSnapped.point,
          levelWalls,
          activeLevelId
        );
      } else if (
        activeTool === 'wall' &&
        drawingStart &&
        drawMode === 'line' &&
        snapped &&
        !isPanningRef.current
      ) {
        activeTempDims = computeDrawingWallParallelDimensions(
          drawingStart,
          snapped,
          defaults.wall.thickness,
          levelWalls,
          activeLevelId
        );
      } else if (
        activeTool === 'select' &&
        selectedElementIds.length === 1 &&
        (!dragActionRef.current || dragActionRef.current.mode === 'slide_aperture') &&
        !marqueeBoxRef.current
      ) {
        const selId = selectedElementIds[0];
        const selWall = !dragActionRef.current ? levelWalls.find((w) => w.id === selId) : undefined;
        if (selWall) {
          activeTempDims = computeSelectedWallTempDimensions(
            selWall,
            levelWalls,
            witnessOverridesRef.current,
            zoom
          );
        } else {
          const isSliding = dragActionRef.current?.mode === 'slide_aperture' && dragActionRef.current.targetId === selId;
          const selDoor = levelDoors.find((d) => d.id === selId);
          const allLevelApertures = [...levelDoors, ...levelWindows];
          const chosenSideSign = apertureSideOverridesRef.current[selId] ?? 1;
          if (selDoor) {
            const slideTarget =
              isSliding && dragActionRef.current
                ? resolveApertureSlideTarget(selDoor, dragActionRef.current.currentWorld, levelWalls)
                : null;
            const liveDoor = slideTarget
              ? { ...selDoor, wallId: slideTarget.wall.id, offsetRatio: slideTarget.offsetRatio }
              : selDoor;
            activeTempDims = computeApertureTempDimensions(
              liveDoor,
              levelWalls,
              witnessOverridesRef.current,
              !isSliding,
              zoom,
              {
                columns: levelColumns,
                otherApertures: allLevelApertures,
                sideSign: chosenSideSign,
              }
            );
          } else {
            const selWin = levelWindows.find((w) => w.id === selId);
            if (selWin) {
              const slideTarget =
                isSliding && dragActionRef.current
                  ? resolveApertureSlideTarget(selWin, dragActionRef.current.currentWorld, levelWalls)
                  : null;
              const liveWin = slideTarget
                ? { ...selWin, wallId: slideTarget.wall.id, offsetRatio: slideTarget.offsetRatio }
                : selWin;
              activeTempDims = computeApertureTempDimensions(
                liveWin,
                levelWalls,
                witnessOverridesRef.current,
                !isSliding,
                zoom,
                {
                  columns: levelColumns,
                  otherApertures: allLevelApertures,
                  sideSign: chosenSideSign,
                }
              );
            }
          }
        }
      }

      if (activeTempDims.length > 0) {
        const hoveredCtrl = hoveredTempControlRef.current;

        for (const td of activeTempDims) {
          const sRef = worldToScreen(td.refOrigin.x, td.refOrigin.y);
          const sTarget = worldToScreen(td.targetOrigin.x, td.targetOrigin.y);
          const sc1 = worldToScreen(td.dimP1.x, td.dimP1.y);
          const sc2 = worldToScreen(td.dimP2.x, td.dimP2.y);
          const segPx = Math.hypot(sc2.x - sc1.x, sc2.y - sc1.y);
          if (segPx < 14) continue;

          ctx.save();

          const dxPx = sc2.x - sc1.x;
          const dyPx = sc2.y - sc1.y;
          const uPxX = dxPx / segPx;
          const uPxY = dyPx / segPx;

          // 1. Linhas de chamada (extensão) finas em azul Revit
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
          ctx.lineWidth = 1;
          ctx.setLineDash(td.kind === 'cursor_ray' ? [3, 3] : []);

          const extLen1 = Math.hypot(sc1.x - sRef.x, sc1.y - sRef.y);
          const extLen2 = Math.hypot(sc2.x - sTarget.x, sc2.y - sTarget.y);

          ctx.beginPath();
          if (extLen1 > 1) {
            const ex1 = (sc1.x - sRef.x) / extLen1;
            const ey1 = (sc1.y - sRef.y) / extLen1;
            ctx.moveTo(sRef.x, sRef.y);
            ctx.lineTo(sc1.x + ex1 * 6, sc1.y + ey1 * 6);
          } else {
            // Pequena linha de testemunho perpendicular na parede atingida
            ctx.moveTo(sc1.x - (-uPxY) * 8, sc1.y - uPxX * 8);
            ctx.lineTo(sc1.x + (-uPxY) * 8, sc1.y + uPxX * 8);
          }
          if (extLen2 > 1) {
            const ex2 = (sc2.x - sTarget.x) / extLen2;
            const ey2 = (sc2.y - sTarget.y) / extLen2;
            ctx.moveTo(sTarget.x, sTarget.y);
            ctx.lineTo(sc2.x + ex2 * 6, sc2.y + ey2 * 6);
          } else if (td.kind !== 'cursor_ray') {
            ctx.moveTo(sc2.x - (-uPxY) * 8, sc2.y - uPxX * 8);
            ctx.lineTo(sc2.x + (-uPxY) * 8, sc2.y + uPxX * 8);
          }
          ctx.stroke();

          // 2. Linha principal da cota temporária + ticks a 45°
          ctx.setLineDash(td.kind === 'cursor_ray' ? [4, 3] : []);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(sc1.x - uPxX * 5, sc1.y - uPxY * 5);
          ctx.lineTo(sc2.x + uPxX * 5, sc2.y + uPxY * 5);
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.lineWidth = 1.8;
          const tk = 4.5;
          ctx.beginPath();
          ctx.moveTo(sc1.x - tk, sc1.y + tk);
          ctx.lineTo(sc1.x + tk, sc1.y - tk);
          ctx.moveTo(sc2.x - tk, sc2.y + tk);
          ctx.lineTo(sc2.x + tk, sc2.y - tk);
          ctx.stroke();

          // 3. Valor numérico (clicável quando editável)
          const midX = (sc1.x + sc2.x) / 2;
          const midY = (sc1.y + sc2.y) / 2;
          const valText = `${td.value.toFixed(2)} m`;

          ctx.font = td.editable
            ? '700 11px "JetBrains Mono", monospace'
            : '600 10.5px "JetBrains Mono", monospace';
          const textW = ctx.measureText(valText).width;
          const boxW = textW + 12;
          const boxH = 19;
          const boxX = midX - boxW / 2;
          const boxY = midY - boxH / 2;

          const valCtrlKey = `val-${td.id}`;
          const isValueHovered = hoveredCtrl?.controlKey === valCtrlKey;

          ctx.fillStyle = isValueHovered
            ? 'rgba(30, 58, 138, 0.96)'
            : td.editable
            ? 'rgba(15, 23, 42, 0.94)'
            : 'rgba(11, 15, 25, 0.85)';
          ctx.strokeStyle = isValueHovered
            ? '#ffffff'
            : td.editable
            ? '#38bdf8'
            : 'rgba(56, 189, 248, 0.45)';
          ctx.lineWidth = isValueHovered ? 1.5 : 1;
          ctx.beginPath();
          ctx.roundRect(boxX, boxY, boxW, boxH, 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = isValueHovered ? '#ffffff' : '#7dd3fc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(valText, midX, midY);

          if (td.editable) {
            nextTempHitBoxes.push({
              dim: td,
              controlKey: valCtrlKey,
              type: 'value',
              x: boxX - 2,
              y: boxY - 2,
              w: boxW + 4,
              h: boxH + 4,
              cx: midX,
              cy: midY,
              tooltip: 'Clique para editar a distância',
            });
          }

          // 4. Botão mini "Tornar Permanente" (Make Permanent — estilo Revit)
          if (td.canMakePermanent) {
            const permW = 18;
            const permH = 14;
            const permCx = midX;
            const permCy = midY + boxH / 2 + 10;
            const permX = permCx - permW / 2;
            const permY = permCy - permH / 2;

            const permCtrlKey = `perm-${td.id}`;
            const isPermHovered = hoveredCtrl?.controlKey === permCtrlKey;

            ctx.fillStyle = isPermHovered ? '#2563eb' : 'rgba(15, 23, 42, 0.92)';
            ctx.strokeStyle = isPermHovered ? '#ffffff' : 'rgba(56, 189, 248, 0.8)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(permX, permY, permW, permH, 3);
            ctx.fill();
            ctx.stroke();

            // Símbolo de cota arquitetônica |---|
            ctx.strokeStyle = isPermHovered ? '#ffffff' : '#7dd3fc';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(permX + 3.5, permY + 3);
            ctx.lineTo(permX + 3.5, permY + permH - 3);
            ctx.moveTo(permX + permW - 3.5, permY + 3);
            ctx.lineTo(permX + permW - 3.5, permY + permH - 3);
            ctx.moveTo(permX + 3.5, permCy);
            ctx.lineTo(permX + permW - 3.5, permCy);
            ctx.stroke();

            nextTempHitBoxes.push({
              dim: td,
              controlKey: permCtrlKey,
              type: 'permanent',
              x: permX - 2,
              y: permY - 2,
              w: permW + 4,
              h: permH + 4,
              cx: permCx,
              cy: permCy,
              tooltip: 'Tornar cota permanente',
            });
          }

          // 5. Bolinhas azuis da linha de chamada (Witness Line Grips) para alternar Face Interna / Eixo / Face Externa
          if (td.refGripWorld) {
            const gs = worldToScreen(td.refGripWorld.x, td.refGripWorld.y);
            const refCtrlKey = `ref-${td.id}`;
            const isRefHovered = hoveredCtrl?.controlKey === refCtrlKey;

            ctx.fillStyle = isRefHovered ? '#60a5fa' : '#2563eb';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(gs.x, gs.y, isRefHovered ? 5.5 : 4.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            nextTempHitBoxes.push({
              dim: td,
              controlKey: refCtrlKey,
              type: 'ref_grip',
              x: gs.x - 8,
              y: gs.y - 8,
              w: 16,
              h: 16,
              cx: gs.x,
              cy: gs.y,
              tooltip: `${witnessFaceLabel(td.refWitnessFace || 'inner')} • Clique p/ alternar`,
            });
          }

          if (td.targetGripWorld) {
            const gs = worldToScreen(td.targetGripWorld.x, td.targetGripWorld.y);
            const targetCtrlKey = `target-${td.id}`;
            const isTargetHovered = hoveredCtrl?.controlKey === targetCtrlKey;

            ctx.fillStyle = isTargetHovered ? '#60a5fa' : '#2563eb';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(gs.x, gs.y, isTargetHovered ? 5.5 : 4.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            const targetFaceText =
              td.kind === 'aperture_offset'
                ? td.targetWitnessFace === 'center'
                  ? 'Eixo da Esquadria'
                  : 'Borda / Vão'
                : witnessFaceLabel(td.targetWitnessFace || 'inner');

            nextTempHitBoxes.push({
              dim: td,
              controlKey: targetCtrlKey,
              type: 'target_grip',
              x: gs.x - 8,
              y: gs.y - 8,
              w: 16,
              h: 16,
              cx: gs.x,
              cy: gs.y,
              tooltip: `${targetFaceText} • Clique p/ alternar`,
            });
          }

          // 5. Botão discreto "⇄" para alternar o lado da cota temporária (esquerda/direita ou interno/externo)
          if (td.flipSideButtonWorld && td.targetElementId) {
            const fs = worldToScreen(td.flipSideButtonWorld.x, td.flipSideButtonWorld.y);
            const flipCtrlKey = `flip-side-${td.targetElementId}`;
            const isFlipHovered = hoveredCtrl?.controlKey === flipCtrlKey;
            const fw = 22;
            const fh = 18;
            const fx = fs.x - fw / 2;
            const fy = fs.y - fh / 2;

            ctx.fillStyle = isFlipHovered ? '#0284c7' : 'rgba(15, 23, 42, 0.92)';
            ctx.strokeStyle = isFlipHovered ? '#ffffff' : 'rgba(56, 189, 248, 0.85)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.roundRect(fx, fy, fw, fh, 5);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isFlipHovered ? '#ffffff' : '#7dd3fc';
            ctx.font = '700 12px "Inter", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('⇄', fs.x, fs.y + 0.5);

            nextTempHitBoxes.push({
              dim: td,
              controlKey: flipCtrlKey,
              type: 'flip_side',
              x: fx - 2,
              y: fy - 2,
              w: fw + 4,
              h: fh + 4,
              cx: fs.x,
              cy: fs.y,
              tooltip: 'Alternar lado da cota (Esq/Dir) • Clique ou Shift+Espaço',
            });
          }

          ctx.restore();
        }
      }

      // Tooltip flutuante sobre qualquer controle de cota em hover (Temporária ou Driving Dimension Permanente)
      if (hoveredCtrlGlobal?.tooltip && nextTempHitBoxes.some((hb) => hb.controlKey === hoveredCtrlGlobal.controlKey)) {
        ctx.save();
        ctx.font = '600 10px "Inter", sans-serif';
        const tw = ctx.measureText(hoveredCtrlGlobal.tooltip).width;
        const tx = hoveredCtrlGlobal.cx + 12;
        const ty = hoveredCtrlGlobal.cy - 24;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.96)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(tx, ty, tw + 12, 18, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(hoveredCtrlGlobal.tooltip, tx + 6, ty + 9);
        ctx.restore();
      }

      tempDimHitBoxesRef.current = nextTempHitBoxes;

      // H. Marcadores de Snap Magnético e Identificação de Faces/Extremidades
      // (Oculto no modo Selecionar ocioso para manter a tela limpa como no Revit)
      if (
        currentSnapped &&
        (activeTool !== 'select' || dragActionRef.current?.mode === 'stretch_wall_grip')
      ) {
        const screenSnap = worldToScreen(currentSnapped.point.x, currentSnapped.point.y);

        if (currentSnapped.type === 'wall_ext') {
          // Face ou Extremidade Externa: Losango / Indicador Ciano
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(screenSnap.x, screenSnap.y - 7);
          ctx.lineTo(screenSnap.x + 7, screenSnap.y);
          ctx.lineTo(screenSnap.x, screenSnap.y + 7);
          ctx.lineTo(screenSnap.x - 7, screenSnap.y);
          ctx.closePath();
          ctx.stroke();
        } else if (currentSnapped.type === 'wall_int') {
          // Face ou Extremidade Interna: Losango / Indicador Esmeralda
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(screenSnap.x, screenSnap.y - 7);
          ctx.lineTo(screenSnap.x + 7, screenSnap.y);
          ctx.lineTo(screenSnap.x, screenSnap.y + 7);
          ctx.lineTo(screenSnap.x - 7, screenSnap.y);
          ctx.closePath();
          ctx.stroke();
        } else if (currentSnapped.type === 'wall_center') {
          // Eixo Central: Círculo com Mira Central Roxa/Azul
          ctx.strokeStyle = '#a855f7';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(screenSnap.x, screenSnap.y, 6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(screenSnap.x - 9, screenSnap.y);
          ctx.lineTo(screenSnap.x + 9, screenSnap.y);
          ctx.moveTo(screenSnap.x, screenSnap.y - 9);
          ctx.lineTo(screenSnap.x, screenSnap.y + 9);
          ctx.stroke();
        } else if (currentSnapped.type === 'endpoint') {
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 2.5;
          ctx.strokeRect(screenSnap.x - 7, screenSnap.y - 7, 14, 14);
        } else if (currentSnapped.type === 'midpoint') {
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(screenSnap.x, screenSnap.y - 8);
          ctx.lineTo(screenSnap.x + 8, screenSnap.y + 7);
          ctx.lineTo(screenSnap.x - 8, screenSnap.y + 7);
          ctx.closePath();
          ctx.stroke();
        }

        // Etiqueta Tooltip Normativa do Snap (ex: "Face Externa", "Extremidade Interna", "Eixo Central")
        if (currentSnapped.label) {
          ctx.save();
          ctx.font = '600 10px "JetBrains Mono", monospace';
          const labelText = currentSnapped.label;
          const textWidth = ctx.measureText(labelText).width;
          const badgeX = screenSnap.x + 12;
          const badgeY = screenSnap.y - 20;

          ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
          ctx.strokeStyle =
            currentSnapped.type === 'wall_ext'
              ? '#38bdf8'
              : currentSnapped.type === 'wall_int'
              ? '#34d399'
              : '#a855f7';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(badgeX, badgeY, textWidth + 12, 18, 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = ctx.strokeStyle;
          ctx.textAlign = 'left';
          ctx.fillText(labelText, badgeX + 6, badgeY + 12);
          ctx.restore();
        }
      }

      // ==========================================
      // I.C CAIXA DE SELEÇÃO MARQUEE (Window / Crossing)
      // ==========================================
      const currentMarquee = marqueeBoxRef.current || marqueeBox;
      if (currentMarquee && activeTool === 'select') {
        const sStart = worldToScreen(currentMarquee.start.x, currentMarquee.start.y);
        const sCurr = worldToScreen(currentMarquee.current.x, currentMarquee.current.y);
        const mLeft = Math.min(sStart.x, sCurr.x);
        const mTop = Math.min(sStart.y, sCurr.y);
        const mWidth = Math.abs(sCurr.x - sStart.x);
        const mHeight = Math.abs(sCurr.y - sStart.y);

        ctx.save();
        const isCrossing = sCurr.x < sStart.x;
        if (isCrossing) {
          // Cruzamento (Direita -> Esquerda): Verde translúcido com borda tracejada
          ctx.fillStyle = 'rgba(34, 197, 94, 0.15)';
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
        } else {
          // Janela (Esquerda -> Direita): Azul translúcido com borda contínua
          ctx.fillStyle = 'rgba(37, 99, 235, 0.18)';
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([]);
        }
        ctx.fillRect(mLeft, mTop, mWidth, mHeight);
        ctx.strokeRect(mLeft, mTop, mWidth, mHeight);
        ctx.restore();
      }

      // ==========================================
      // I.D PREVIEW DE ARRASTO / MODIFICAÇÃO (Drag / Move / Stretch)
      // ==========================================
      const currentDrag = dragActionRef.current || dragAction;
      if (currentDrag && activeTool === 'select') {
        ctx.save();
        const dStart = currentDrag.startWorld;
        const dCurr = currentDrag.currentWorld;
        const dDx = dCurr.x - dStart.x;
        const dDy = dCurr.y - dStart.y;
        const moveDist = Math.hypot(dDx, dDy);

        if (currentDrag.mode === 'move' && moveDist > 0.02) {
          // Vetor de deslocamento
          const s1 = worldToScreen(dStart.x, dStart.y);
          const s2 = worldToScreen(dCurr.x, dCurr.y);
          ctx.beginPath();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
          ctx.lineWidth = 1.5;
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.stroke();

          // Cota de distância do movimento
          const midX = (s1.x + s2.x) / 2;
          const midY = (s1.y + s2.y) / 2;
          const distLabel = `${moveDist.toFixed(2)} m`;
          ctx.font = '700 11px "JetBrains Mono", monospace';
          const tW = ctx.measureText(distLabel).width;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.roundRect(midX - tW / 2 - 6, midY - 10, tW + 12, 20, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(distLabel, midX, midY);

          // Linha de auxílio / guia infinita para manter retas (Perpendicular / Ortogonal)
          if (currentDrag.guideAxis) {
            const ga = currentDrag.guideAxis;
            const gs1 = worldToScreen(ga.start.x, ga.start.y);
            const gs2 = worldToScreen(ga.end.x, ga.end.y);

            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(gs1.x, gs1.y);
            ctx.lineTo(gs2.x, gs2.y);
            ctx.stroke();

            // Etiqueta de alinhamento ao lado da linha guia
            const gText = ga.label;
            ctx.font = '600 10px "JetBrains Mono", monospace';
            const gW = ctx.measureText(gText).width;
            const badgeGx = s2.x + 16;
            const badgeGy = s2.y - 22;

            ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.roundRect(badgeGx, badgeGy, gW + 12, 18, 4);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = '#38bdf8';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(gText, badgeGx + 6, badgeGy + 9);
            ctx.restore();
          }

          // Fantasma translúcido dos itens sendo movidos
          ctx.setLineDash([5, 5]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
          ctx.lineWidth = 2.5;

          const selSet = new Set(selectedElementIds);
          levelWalls.forEach((w) => {
            if (selSet.has(w.id)) {
              const sp1 = worldToScreen(w.start.x + dDx, w.start.y + dDy);
              const sp2 = worldToScreen(w.end.x + dDx, w.end.y + dDy);
              ctx.beginPath();
              ctx.moveTo(sp1.x, sp1.y);
              ctx.lineTo(sp2.x, sp2.y);
              ctx.stroke();
            }
          });

          // Preview em tempo real das paredes conectadas se esticando (Parede ↔ Parede e Pilar ↔ Parede)
          const isDisjoin = isAltPressedRef.current || currentDrag.disjoin;
          if (!isDisjoin) {
            const conn = getConnectedWallAdjustments(
              levelWalls,
              selectedElementIds,
              { x: dDx, y: dDy },
              false,
              [],
              [],
              levelColumns
            );
            for (const [wId, adj] of conn.adjustedWalls.entries()) {
              const origW = levelWalls.find((w) => w.id === wId);
              if (!origW) continue;
              const pStart = adj.start || origW.start;
              const pEnd = adj.end || origW.end;
              const sp1 = worldToScreen(pStart.x, pStart.y);
              const sp2 = worldToScreen(pEnd.x, pEnd.y);

              // Linha fantasma tracejada da parede conectada
              ctx.save();
              ctx.setLineDash([5, 5]);
              ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
              ctx.lineWidth = Math.max(2, (origW.thickness || 0.15) * zoom);
              ctx.beginPath();
              ctx.moveTo(sp1.x, sp1.y);
              ctx.lineTo(sp2.x, sp2.y);
              ctx.stroke();

              // Medida em tempo real da parede conectada (como no Revit)
              const connLen = distance(pStart, pEnd);
              const cMidX = (sp1.x + sp2.x) / 2;
              const cMidY = (sp1.y + sp2.y) / 2;
              const connText = `${connLen.toFixed(2)} m`;

              const cDx = sp2.x - sp1.x;
              const cDy = sp2.y - sp1.y;
              const cDist = Math.hypot(cDx, cDy) || 1;
              const cNx = -cDy / cDist;
              const cNy = cDx / cDist;
              const offsetPx = 22;
              const badgeX = cMidX + cNx * offsetPx;
              const badgeY = cMidY + cNy * offsetPx;

              ctx.font = '700 11px "JetBrains Mono", monospace';
              const cW = ctx.measureText(connText).width;
              ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
              ctx.strokeStyle = '#38bdf8';
              ctx.lineWidth = 1.2;
              ctx.setLineDash([]);
              ctx.beginPath();
              ctx.roundRect(badgeX - cW / 2 - 6, badgeY - 10, cW + 12, 20, 4);
              ctx.fill();
              ctx.stroke();

              ctx.fillStyle = '#38bdf8';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(connText, badgeX, badgeY);
              ctx.restore();
            }
          }

          levelSeparators.forEach((sep) => {
            if (selSet.has(sep.id)) {
              const sp1 = worldToScreen(sep.start.x + dDx, sep.start.y + dDy);
              const sp2 = worldToScreen(sep.end.x + dDx, sep.end.y + dDy);
              ctx.beginPath();
              ctx.moveTo(sp1.x, sp1.y);
              ctx.lineTo(sp2.x, sp2.y);
              ctx.stroke();
            }
          });
          levelFloors.forEach((fl) => {
            if (selSet.has(fl.id) && fl.polygon.length >= 3) {
              ctx.beginPath();
              const f0 = worldToScreen(fl.polygon[0].x + dDx, fl.polygon[0].y + dDy);
              ctx.moveTo(f0.x, f0.y);
              for (let i = 1; i < fl.polygon.length; i++) {
                const pt = worldToScreen(fl.polygon[i].x + dDx, fl.polygon[i].y + dDy);
                ctx.lineTo(pt.x, pt.y);
              }
              ctx.closePath();
              ctx.stroke();
            }
          });
          levelRoofs.forEach((rf) => {
            if (selSet.has(rf.id) && rf.polygon.length >= 3) {
              ctx.beginPath();
              const f0 = worldToScreen(rf.polygon[0].x + dDx, rf.polygon[0].y + dDy);
              ctx.moveTo(f0.x, f0.y);
              for (let i = 1; i < rf.polygon.length; i++) {
                const pt = worldToScreen(rf.polygon[i].x + dDx, rf.polygon[i].y + dDy);
                ctx.lineTo(pt.x, pt.y);
              }
              ctx.closePath();
              ctx.stroke();
            }
          });
          levelColumns.forEach((col) => {
            if (selSet.has(col.id)) {
              const sc = worldToScreen(col.position.x + dDx, col.position.y + dDy);
              const r = Math.max(6, (Math.max(col.width, col.depth) / 2) * zoom);
              ctx.strokeRect(sc.x - r, sc.y - r, r * 2, r * 2);
            }
          });
          levelRailings.forEach((rl) => {
            if (selSet.has(rl.id) && rl.points.length >= 2) {
              ctx.beginPath();
              const p0 = worldToScreen(rl.points[0].x + dDx, rl.points[0].y + dDy);
              ctx.moveTo(p0.x, p0.y);
              for (let i = 1; i < rl.points.length; i++) {
                const pi = worldToScreen(rl.points[i].x + dDx, rl.points[i].y + dDy);
                ctx.lineTo(pi.x, pi.y);
              }
              ctx.stroke();
            }
          });
          levelBlocks.forEach((blk) => {
            if (selSet.has(blk.id)) {
              drawBlock2D(
                ctx,
                { ...blk, position: { x: blk.position.x + dDx, y: blk.position.y + dDy } },
                worldToScreen,
                zoom,
                { stroke: '#38bdf8', alpha: 0.7 }
              );
            }
          });
          levelSpotElevations.forEach((sp) => {
            if (selSet.has(sp.id)) {
              drawSpotElevation2D(
                ctx,
                { x: sp.position.x + dDx, y: sp.position.y + dDy },
                sp.elevation,
                worldToScreen,
                { selected: true, alpha: 0.75 }
              );
            }
          });
          levelNorthArrows.forEach((na) => {
            if (selSet.has(na.id)) {
              drawNorthArrow2D(
                ctx,
                { x: na.position.x + dDx, y: na.position.y + dDy },
                na.rotation,
                na.scale || 1,
                worldToScreen,
                { selected: true, alpha: 0.75 }
              );
            }
          });
          levelDetailLines.forEach((dl) => {
            if (selSet.has(dl.id)) {
              const sp1 = worldToScreen(dl.start.x + dDx, dl.start.y + dDy);
              const sp2 = worldToScreen(dl.end.x + dDx, dl.end.y + dDy);
              ctx.beginPath();
              ctx.moveTo(sp1.x, sp1.y);
              ctx.lineTo(sp2.x, sp2.y);
              ctx.stroke();
            }
          });
          levelFilledRegions.forEach((fr) => {
            if (selSet.has(fr.id) && fr.polygon.length >= 3) {
              ctx.beginPath();
              const f0 = worldToScreen(fr.polygon[0].x + dDx, fr.polygon[0].y + dDy);
              ctx.moveTo(f0.x, f0.y);
              for (let i = 1; i < fr.polygon.length; i++) {
                const pt = worldToScreen(fr.polygon[i].x + dDx, fr.polygon[i].y + dDy);
                ctx.lineTo(pt.x, pt.y);
              }
              ctx.closePath();
              ctx.stroke();
            }
          });
          allSiteBoundaries.forEach((sb) => {
            if (selSet.has(sb.id) && sb.polygon.length >= 3) {
              ctx.beginPath();
              const s0 = worldToScreen(sb.polygon[0].x + dDx, sb.polygon[0].y + dDy);
              ctx.moveTo(s0.x, s0.y);
              for (let i = 1; i < sb.polygon.length; i++) {
                const pt = worldToScreen(sb.polygon[i].x + dDx, sb.polygon[i].y + dDy);
                ctx.lineTo(pt.x, pt.y);
              }
              ctx.closePath();
              ctx.stroke();
            }
          });
          levelRooms.forEach((rm) => {
            if (selSet.has(rm.id) && rm.polygon.length >= 3) {
              ctx.beginPath();
              const f0 = worldToScreen(rm.polygon[0].x + dDx, rm.polygon[0].y + dDy);
              ctx.moveTo(f0.x, f0.y);
              for (let i = 1; i < rm.polygon.length; i++) {
                const pt = worldToScreen(rm.polygon[i].x + dDx, rm.polygon[i].y + dDy);
                ctx.lineTo(pt.x, pt.y);
              }
              ctx.closePath();
              ctx.stroke();
            }
          });
        } else if (currentDrag.mode === 'stretch_wall_grip' && currentDrag.wallId) {
          const wall = levelWalls.find((w) => w.id === currentDrag.wallId);
          if (wall) {
            // Calcula estiramento com bloqueio ao atingir portas/janelas existentes
            const { newWall } = calculateStretchedWall(
              wall,
              currentDrag.gripPoint || 'end',
              dCurr,
              elements.doors,
              elements.windows
            );

            const sFixed = worldToScreen(newWall.start.x, newWall.start.y);
            const sStretch = worldToScreen(newWall.end.x, newWall.end.y);

            ctx.beginPath();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = Math.max(3, wall.thickness * zoom);
            ctx.moveTo(sFixed.x, sFixed.y);
            ctx.lineTo(sStretch.x, sStretch.y);
            ctx.stroke();

            const newLen = distance(newWall.start, newWall.end);
            const midSx = (sFixed.x + sStretch.x) / 2;
            const midSy = (sFixed.y + sStretch.y) / 2;
            const lenLabel = `${newLen.toFixed(2)} m`;
            ctx.font = '700 11px "JetBrains Mono", monospace';
            const tW = ctx.measureText(lenLabel).width;
            ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.roundRect(midSx - tW / 2 - 6, midSy - 10, tW + 12, 20, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#38bdf8';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(lenLabel, midSx, midSy);
          }
        } else if (currentDrag.mode === 'slide_aperture' && currentDrag.targetId && currentDrag.apertureType) {
          const isDoorDrag = currentDrag.apertureType === 'door';
          const door = isDoorDrag ? levelDoors.find((d) => d.id === currentDrag.targetId) : undefined;
          const win = !isDoorDrag ? levelWindows.find((w) => w.id === currentDrag.targetId) : undefined;
          const aperture = door || win;
          if (aperture) {
            const target = resolveApertureSlideTarget(aperture, dCurr, levelWalls);
            if (target) {
              const host = target.wall;
              const dx = host.end.x - host.start.x;
              const dy = host.end.y - host.start.y;
              const wLen = Math.hypot(dx, dy);
              if (wLen > 0.05) {
                const ux = dx / wLen;
                const uy = dy / wLen;
                const nx = -uy;
                const ny = ux;
                const cx = target.centerPoint.x;
                const cy = target.centerPoint.y;
                const halfW = aperture.width / 2;
                const halfT = host.thickness / 2;

                const c1 = worldToScreen(cx - ux * halfW + nx * halfT, cy - uy * halfW + ny * halfT);
                const c2 = worldToScreen(cx + ux * halfW + nx * halfT, cy + uy * halfW + ny * halfT);
                const c3 = worldToScreen(cx + ux * halfW - nx * halfT, cy + uy * halfW - ny * halfT);
                const c4 = worldToScreen(cx - ux * halfW - nx * halfT, cy - uy * halfW - ny * halfT);

                ctx.save();
                // Fundo branco/translúcido simulando recorte da nova posição na parede
                ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
                ctx.beginPath();
                ctx.moveTo(c1.x, c1.y);
                ctx.lineTo(c2.x, c2.y);
                ctx.lineTo(c3.x, c3.y);
                ctx.lineTo(c4.x, c4.y);
                ctx.closePath();
                ctx.fill();

                ctx.strokeStyle = target.rehosted ? '#10b981' : '#0284c7';
                ctx.fillStyle = target.rehosted ? 'rgba(16, 185, 129, 0.14)' : 'rgba(2, 132, 199, 0.14)';
                ctx.lineWidth = 2;
                ctx.fill();
                ctx.stroke();

                const sLeft = worldToScreen(cx - ux * halfW, cy - uy * halfW);
                const sRight = worldToScreen(cx + ux * halfW, cy + uy * halfW);

                if (door) {
                  const cat = door.category || 'Giro';
                  const facing = door.flipFacing ? -1 : 1;
                  const accentColor = target.rehosted ? '#059669' : '#0284c7';
                  ctx.strokeStyle = accentColor;

                  if (cat === 'VaoLivre') {
                    ctx.setLineDash([4, 3]);
                    ctx.lineWidth = 1.6;
                    ctx.beginPath();
                    ctx.moveTo(sLeft.x, sLeft.y);
                    ctx.lineTo(sRight.x, sRight.y);
                    ctx.stroke();
                  } else if (cat === 'Correr') {
                    ctx.lineWidth = 2.4;
                    const pA1 = worldToScreen(cx - ux * halfW + nx * 0.025, cy - uy * halfW + ny * 0.025);
                    const pA2 = worldToScreen(cx + ux * (halfW * 0.12) + nx * 0.025, cy + uy * (halfW * 0.12) + ny * 0.025);
                    const pB1 = worldToScreen(cx - ux * (halfW * 0.12) - nx * 0.025, cy - uy * (halfW * 0.12) - ny * 0.025);
                    const pB2 = worldToScreen(cx + ux * halfW - nx * 0.025, cy + uy * halfW - ny * 0.025);
                    ctx.beginPath();
                    ctx.moveTo(pA1.x, pA1.y);
                    ctx.lineTo(pA2.x, pA2.y);
                    ctx.moveTo(pB1.x, pB1.y);
                    ctx.lineTo(pB2.x, pB2.y);
                    ctx.stroke();
                  } else if (cat === 'Dupla') {
                    const leafW = door.width / 2;
                    const sMid = worldToScreen(cx, cy);
                    const lTip = worldToScreen(cx - ux * halfW + nx * (leafW * facing), cy - uy * halfW + ny * (leafW * facing));
                    const rTip = worldToScreen(cx + ux * halfW + nx * (leafW * facing), cy + uy * halfW + ny * (leafW * facing));
                    ctx.lineWidth = 2.4;
                    ctx.beginPath();
                    ctx.moveTo(sLeft.x, sLeft.y);
                    ctx.lineTo(lTip.x, lTip.y);
                    ctx.moveTo(sRight.x, sRight.y);
                    ctx.lineTo(rTip.x, rTip.y);
                    ctx.stroke();
                    ctx.setLineDash([4, 3]);
                    ctx.lineWidth = 1.4;
                    const aL1 = Math.atan2(lTip.y - sLeft.y, lTip.x - sLeft.x);
                    const aL2 = Math.atan2(sMid.y - sLeft.y, sMid.x - sLeft.x);
                    const aR1 = Math.atan2(rTip.y - sRight.y, rTip.x - sRight.x);
                    const aR2 = Math.atan2(sMid.y - sRight.y, sMid.x - sRight.x);
                    const rPx = leafW * zoom;
                    const ccwL = ((aL2 - aL1 + Math.PI * 3) % (Math.PI * 2)) - Math.PI < 0;
                    const ccwR = ((aR2 - aR1 + Math.PI * 3) % (Math.PI * 2)) - Math.PI < 0;
                    ctx.beginPath();
                    ctx.arc(sLeft.x, sLeft.y, rPx, aL1, aL2, ccwL);
                    ctx.stroke();
                    ctx.beginPath();
                    ctx.arc(sRight.x, sRight.y, rPx, aR1, aR2, ccwR);
                    ctx.stroke();
                  } else {
                    // Giro ou Pivotante
                    const isLeft = !door.flipHand;
                    const hW = isLeft
                      ? { x: cx - ux * halfW, y: cy - uy * halfW }
                      : { x: cx + ux * halfW, y: cy + uy * halfW };
                    const cW = isLeft
                      ? { x: cx + ux * halfW, y: cy + uy * halfW }
                      : { x: cx - ux * halfW, y: cy - uy * halfW };
                    const tipW = { x: hW.x + nx * (door.width * facing), y: hW.y + ny * (door.width * facing) };
                    const hS = worldToScreen(hW.x, hW.y);
                    const cS = worldToScreen(cW.x, cW.y);
                    const tS = worldToScreen(tipW.x, tipW.y);

                    ctx.lineWidth = 2.6;
                    ctx.beginPath();
                    ctx.moveTo(hS.x, hS.y);
                    ctx.lineTo(tS.x, tS.y);
                    ctx.stroke();

                    ctx.setLineDash([4, 3]);
                    ctx.lineWidth = 1.4;
                    const angOpen = Math.atan2(tS.y - hS.y, tS.x - hS.x);
                    const angClosed = Math.atan2(cS.y - hS.y, cS.x - hS.x);
                    const ccw = ((angClosed - angOpen + Math.PI * 3) % (Math.PI * 2)) - Math.PI < 0;
                    ctx.beginPath();
                    ctx.arc(hS.x, hS.y, door.width * zoom, angOpen, angClosed, ccw);
                    ctx.stroke();
                  }
                } else if (win) {
                  // Prévia da Janela: linha dupla de vidro + ombreiras
                  ctx.strokeStyle = target.rehosted ? '#059669' : '#0284c7';
                  ctx.lineWidth = 2.4;
                  ctx.beginPath();
                  ctx.moveTo(sLeft.x, sLeft.y);
                  ctx.lineTo(sRight.x, sRight.y);
                  ctx.stroke();
                  ctx.lineWidth = 1.1;
                  const gA1 = worldToScreen(cx - ux * halfW + nx * 0.02, cy - uy * halfW + ny * 0.02);
                  const gA2 = worldToScreen(cx + ux * halfW + nx * 0.02, cy + uy * halfW + ny * 0.02);
                  const gB1 = worldToScreen(cx - ux * halfW - nx * 0.02, cy - uy * halfW - ny * 0.02);
                  const gB2 = worldToScreen(cx + ux * halfW - nx * 0.02, cy + uy * halfW - ny * 0.02);
                  ctx.beginPath();
                  ctx.moveTo(gA1.x, gA1.y);
                  ctx.lineTo(gA2.x, gA2.y);
                  ctx.moveTo(gB1.x, gB1.y);
                  ctx.lineTo(gB2.x, gB2.y);
                  ctx.stroke();
                }

                // Badge discreto se estiver re-hospedando em outra parede
                if (target.rehosted) {
                  const sCen = worldToScreen(cx, cy);
                  const msg = 'Mover p/ esta parede';
                  ctx.setLineDash([]);
                  ctx.font = '700 10px "Inter", sans-serif';
                  const tw = ctx.measureText(msg).width;
                  ctx.fillStyle = 'rgba(6, 78, 59, 0.94)';
                  ctx.strokeStyle = '#10b981';
                  ctx.lineWidth = 1.2;
                  ctx.beginPath();
                  ctx.roundRect(sCen.x - tw / 2 - 6, sCen.y - 26, tw + 12, 18, 4);
                  ctx.fill();
                  ctx.stroke();
                  ctx.fillStyle = '#a7f3d0';
                  ctx.textAlign = 'center';
                  ctx.textBaseline = 'middle';
                  ctx.fillText(msg, sCen.x, sCen.y - 17);
                }
                ctx.restore();
              }
            }
          }
        }
        ctx.restore();
      }

      // H2. Destaques da Fase 9A: Elementos Ocultos em Magenta (Modo Lâmpada), Alfinete de Pin e Preview de Transformações (MV/CO/RO/MM)
      if (revealHiddenMode) {
        const hiddenIds = new Set(viewVisibility?.[planVisKey]?.hiddenIds || []);
        if (hiddenIds.size > 0) {
          ctx.save();
          ctx.strokeStyle = '#ec4899';
          ctx.fillStyle = 'rgba(236, 72, 153, 0.22)';
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 3]);
          levelWalls.forEach((w) => {
            if (!hiddenIds.has(w.id)) return;
            const s1 = worldToScreen(w.start.x, w.start.y);
            const s2 = worldToScreen(w.end.x, w.end.y);
            ctx.beginPath();
            ctx.moveTo(s1.x, s1.y);
            ctx.lineTo(s2.x, s2.y);
            ctx.stroke();
          });
          levelBlocks.forEach((b) => {
            if (!hiddenIds.has(b.id)) return;
            const c = worldToScreen(b.position.x, b.position.y);
            ctx.beginPath();
            ctx.arc(c.x, c.y, Math.max(8, (Math.max(b.width, b.depth) / 2) * zoom), 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
          levelColumns.forEach((col) => {
            if (!hiddenIds.has(col.id)) return;
            const c = worldToScreen(col.position.x, col.position.y);
            ctx.beginPath();
            ctx.arc(c.x, c.y, Math.max(7, (Math.max(col.width, col.depth) / 2) * zoom), 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
          levelRoofs.forEach((rf) => {
            if (!hiddenIds.has(rf.id) || rf.polygon.length < 3) return;
            ctx.beginPath();
            const p0 = worldToScreen(rf.polygon[0].x, rf.polygon[0].y);
            ctx.moveTo(p0.x, p0.y);
            for (let i = 1; i < rf.polygon.length; i++) {
              const pi = worldToScreen(rf.polygon[i].x, rf.polygon[i].y);
              ctx.lineTo(pi.x, pi.y);
            }
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          });
          levelDimensions.forEach((d) => {
            if (!hiddenIds.has(d.id)) return;
            const s1 = worldToScreen(d.start.x, d.start.y);
            const s2 = worldToScreen(d.end.x, d.end.y);
            ctx.beginPath();
            ctx.moveTo(s1.x, s1.y);
            ctx.lineTo(s2.x, s2.y);
            ctx.stroke();
          });
          ctx.restore();
        }
      }

      // Indicador visual de elemento Fixado (Pinned) na seleção ativa
      if (selectedElementIds.length > 0) {
        const pinnedSelectedIds = selectedElementIds.filter((id) => {
          const found = Object.values(elements).flat().find((it: any) => it.id === id) as any;
          return Boolean(found?.pinned);
        });
        if (pinnedSelectedIds.length > 0) {
          const pinCenter = computeElementsCentroid(pinnedSelectedIds, elements);
          if (pinCenter) {
            const ps = worldToScreen(pinCenter.x, pinCenter.y);
            ctx.save();
            ctx.fillStyle = 'rgba(245, 158, 11, 0.95)';
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(ps.x - 16, ps.y - 24, 32, 16, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#0f172a';
            ctx.font = '800 9px "Inter", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('PIN', ps.x, ps.y - 16);
            ctx.restore();
          }
        }
      }

      // Preview interativo ao vivo das ferramentas MV / CO / RO / MM / AR
      if (
        (activeTool === 'move' ||
          activeTool === 'copy' ||
          activeTool === 'rotate' ||
          activeTool === 'mirror' ||
          activeTool === 'array') &&
        selectedElementIds.length > 0
      ) {
        const selSet = new Set(selectedElementIds);
        const curPt = currentSnapped?.point || rawWorldMouseRef.current;

        const drawGhostGeometry = (mapPt: (p: Point2D) => Point2D) => {
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([5, 3]);
          levelWalls.forEach((w) => {
            if (!selSet.has(w.id)) return;
            const s1 = worldToScreen(mapPt(w.start).x, mapPt(w.start).y);
            const s2 = worldToScreen(mapPt(w.end).x, mapPt(w.end).y);
            ctx.beginPath();
            ctx.moveTo(s1.x, s1.y);
            ctx.lineTo(s2.x, s2.y);
            ctx.stroke();
          });
          levelBlocks.forEach((b) => {
            if (!selSet.has(b.id)) return;
            const np = mapPt(b.position);
            const c = worldToScreen(np.x, np.y);
            const r = Math.max(6, (Math.max(b.width, b.depth) / 2) * zoom);
            ctx.beginPath();
            ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
          levelColumns.forEach((col) => {
            if (!selSet.has(col.id)) return;
            const np = mapPt(col.position);
            const c = worldToScreen(np.x, np.y);
            const rw = Math.max(5, col.width * zoom);
            const rd = Math.max(5, col.depth * zoom);
            ctx.fillRect(c.x - rw / 2, c.y - rd / 2, rw, rd);
            ctx.strokeRect(c.x - rw / 2, c.y - rd / 2, rw, rd);
          });
          [...levelFloors, ...levelRoofs, ...levelFilledRegions].forEach((polyEl) => {
            if (!selSet.has(polyEl.id) || polyEl.polygon.length < 3) return;
            ctx.beginPath();
            const p0 = mapPt(polyEl.polygon[0]);
            const s0 = worldToScreen(p0.x, p0.y);
            ctx.moveTo(s0.x, s0.y);
            for (let i = 1; i < polyEl.polygon.length; i++) {
              const pi = mapPt(polyEl.polygon[i]);
              const si = worldToScreen(pi.x, pi.y);
              ctx.lineTo(si.x, si.y);
            }
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          });
          ctx.restore();
        };

        if ((activeTool === 'move' || activeTool === 'copy') && transformBasePt && curPt) {
          const dx = curPt.x - transformBasePt.x;
          const dy = curPt.y - transformBasePt.y;
          const dist = Math.hypot(dx, dy);
          drawGhostGeometry((p) => ({ x: p.x + dx, y: p.y + dy }));

          const sb = worldToScreen(transformBasePt.x, transformBasePt.y);
          const sc = worldToScreen(curPt.x, curPt.y);
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(sb.x, sb.y);
          ctx.lineTo(sc.x, sc.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#38bdf8';
          ctx.beginPath();
          ctx.arc(sb.x, sb.y, 4, 0, Math.PI * 2);
          ctx.fill();
          const label = transformNumeric ? `${transformNumeric} m` : `${dist.toFixed(2)} m`;
          ctx.font = '700 11px "JetBrains Mono", monospace';
          const tw = ctx.measureText(label).width;
          const mx = (sb.x + sc.x) / 2;
          const my = (sb.y + sc.y) / 2;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
          ctx.strokeStyle = '#38bdf8';
          ctx.beginPath();
          ctx.roundRect(mx - tw / 2 - 6, my - 10, tw + 12, 20, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#7dd3fc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, mx, my);
          ctx.restore();
        } else if (activeTool === 'rotate') {
          const piv = rotatePivot || computeElementsCentroid(selectedElementIds, elements);
          if (piv) {
            const sp = worldToScreen(piv.x, piv.y);
            ctx.save();
            ctx.strokeStyle = '#f59e0b';
            ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();

            if (transformBasePt && curPt) {
              const a1 = Math.atan2(transformBasePt.y - piv.y, transformBasePt.x - piv.x);
              const a2 = Math.atan2(curPt.y - piv.y, curPt.x - piv.x);
              const deltaRad = a2 - a1;
              const deltaDeg = ((deltaRad * 180) / Math.PI);
              drawGhostGeometry((p) => rotatePoint(p, piv, deltaRad));

              const sRef = worldToScreen(transformBasePt.x, transformBasePt.y);
              const sCur = worldToScreen(curPt.x, curPt.y);
              ctx.save();
              ctx.strokeStyle = '#f59e0b';
              ctx.setLineDash([4, 3]);
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(sp.x, sp.y);
              ctx.lineTo(sRef.x, sRef.y);
              ctx.moveTo(sp.x, sp.y);
              ctx.lineTo(sCur.x, sCur.y);
              ctx.stroke();
              ctx.setLineDash([]);
              const label = transformNumeric ? `${transformNumeric}°` : `${deltaDeg.toFixed(1)}°`;
              ctx.font = '700 11px "JetBrains Mono", monospace';
              const tw = ctx.measureText(label).width;
              ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
              ctx.strokeStyle = '#f59e0b';
              ctx.beginPath();
              ctx.roundRect(sCur.x - tw / 2 - 6, sCur.y - 26, tw + 12, 20, 4);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = '#fbbf24';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(label, sCur.x, sCur.y - 16);
              ctx.restore();
            }
          }
        } else if (activeTool === 'mirror' && transformBasePt && curPt) {
          if (Math.hypot(curPt.x - transformBasePt.x, curPt.y - transformBasePt.y) > 0.05) {
            drawGhostGeometry((p) => mirrorPoint(p, transformBasePt, curPt));
          }
          const s1 = worldToScreen(transformBasePt.x, transformBasePt.y);
          const s2 = worldToScreen(curPt.x, curPt.y);
          ctx.save();
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([7, 4]);
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.stroke();
          ctx.restore();
        } else if (activeTool === 'array' && transformBasePt && curPt) {
          const deltas = computeLinearArrayDeltas(
            transformBasePt,
            curPt,
            modifyOptions.arrayCount,
            modifyOptions.arrayMode
          );
          deltas.forEach((d) => {
            drawGhostGeometry((p) => ({ x: p.x + d.x, y: p.y + d.y }));
          });
          const sb = worldToScreen(transformBasePt.x, transformBasePt.y);
          const sc = worldToScreen(curPt.x, curPt.y);
          const dist = Math.hypot(curPt.x - transformBasePt.x, curPt.y - transformBasePt.y);
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(sb.x, sb.y);
          ctx.lineTo(sc.x, sc.y);
          ctx.stroke();
          ctx.setLineDash([]);
          const label = transformNumeric
            ? `${transformNumeric} m • ×${modifyOptions.arrayCount}`
            : `${dist.toFixed(2)} m • ×${modifyOptions.arrayCount} (${modifyOptions.arrayMode === 'second' ? '2º' : 'Último'})`;
          ctx.font = '700 11px "JetBrains Mono", monospace';
          const tw = ctx.measureText(label).width;
          const mx = (sb.x + sc.x) / 2;
          const my = (sb.y + sc.y) / 2 - 14;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
          ctx.strokeStyle = '#38bdf8';
          ctx.beginPath();
          ctx.roundRect(mx - tw / 2 - 7, my - 10, tw + 14, 20, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#7dd3fc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, mx, my);
          ctx.restore();
        }
      }

      // Previews interativos das ferramentas Geometria 9B (TR / SL / OF / AL) e Igualar (MA)
      if (
        !sketchEdit &&
        (activeTool === 'trimExtend' ||
          activeTool === 'split' ||
          activeTool === 'offset' ||
          activeTool === 'align' ||
          activeTool === 'matchProperties')
      ) {
        const rawCur = rawWorldMouseRef.current;

        if (activeTool === 'trimExtend') {
          const hoveredSeg = findNearestLinearSegment(rawCur);
          ctx.save();
          if (trimFirst) {
            const s1 = worldToScreen(trimFirst.start.x, trimFirst.start.y);
            const s2 = worldToScreen(trimFirst.end.x, trimFirst.end.y);
            ctx.strokeStyle = '#0ea5e9';
            ctx.lineWidth = 3.5;
            ctx.beginPath();
            ctx.moveTo(s1.x, s1.y);
            ctx.lineTo(s2.x, s2.y);
            ctx.stroke();

            if (hoveredSeg && hoveredSeg.id !== trimFirst.id) {
              const preview = trimExtendSegments(
                { start: trimFirst.start, end: trimFirst.end },
                trimFirst.pick,
                { start: hoveredSeg.start, end: hoveredSeg.end },
                rawCur
              );
              if (preview) {
                ctx.strokeStyle = '#10b981';
                ctx.lineWidth = 3;
                ctx.setLineDash([6, 4]);
                const p1a = worldToScreen(preview.seg1.start.x, preview.seg1.start.y);
                const p1b = worldToScreen(preview.seg1.end.x, preview.seg1.end.y);
                const p2a = worldToScreen(preview.seg2.start.x, preview.seg2.start.y);
                const p2b = worldToScreen(preview.seg2.end.x, preview.seg2.end.y);
                ctx.beginPath();
                ctx.moveTo(p1a.x, p1a.y);
                ctx.lineTo(p1b.x, p1b.y);
                ctx.moveTo(p2a.x, p2a.y);
                ctx.lineTo(p2b.x, p2b.y);
                ctx.stroke();
                ctx.setLineDash([]);
                const sc = worldToScreen(preview.corner.x, preview.corner.y);
                ctx.fillStyle = '#10b981';
                ctx.beginPath();
                ctx.arc(sc.x, sc.y, 5.5, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          } else if (hoveredSeg) {
            const s1 = worldToScreen(hoveredSeg.start.x, hoveredSeg.start.y);
            const s2 = worldToScreen(hoveredSeg.end.x, hoveredSeg.end.y);
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(s1.x, s1.y);
            ctx.lineTo(s2.x, s2.y);
            ctx.stroke();
          }
          ctx.restore();
        } else if (activeTool === 'split') {
          const hoveredSeg = findNearestLinearSegment(rawCur);
          if (hoveredSeg) {
            const proj = projectPointOnLine(rawCur, hoveredSeg.start, hoveredSeg.end);
            if (proj.t > 0.04 && proj.t < 0.96) {
              const dx = hoveredSeg.end.x - hoveredSeg.start.x;
              const dy = hoveredSeg.end.y - hoveredSeg.start.y;
              const len = Math.hypot(dx, dy) || 1;
              const nx = -dy / len;
              const ny = dx / len;
              const sp = worldToScreen(proj.point.x, proj.point.y);
              const cutHalfPx = Math.max(12, 0.25 * zoom);
              ctx.save();
              ctx.strokeStyle = '#f97316';
              ctx.lineWidth = 2.4;
              ctx.beginPath();
              ctx.moveTo(sp.x - nx * cutHalfPx, sp.y + ny * cutHalfPx);
              ctx.lineTo(sp.x + nx * cutHalfPx, sp.y - ny * cutHalfPx);
              ctx.stroke();
              ctx.fillStyle = '#f97316';
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, 4, 0, Math.PI * 2);
              ctx.fill();
              const lenA = len * proj.t;
              const lenB = len * (1 - proj.t);
              const badge = `${lenA.toFixed(2)}m | ${lenB.toFixed(2)}m`;
              ctx.font = '700 10.5px "JetBrains Mono", monospace';
              const tw = ctx.measureText(badge).width;
              ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
              ctx.strokeStyle = '#f97316';
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.roundRect(sp.x - tw / 2 - 6, sp.y - 28, tw + 12, 18, 4);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = '#fdba74';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(badge, sp.x, sp.y - 19);
              ctx.restore();
            }
          }
        } else if (activeTool === 'offset') {
          const hoveredSeg = findNearestLinearSegment(rawCur);
          ctx.save();
          if (hoveredSeg) {
            const offSeg = computeOffsetSegment(
              hoveredSeg.start,
              hoveredSeg.end,
              modifyOptions.offsetDistance,
              rawCur
            );
            if (offSeg) {
              const s1 = worldToScreen(offSeg.start.x, offSeg.start.y);
              const s2 = worldToScreen(offSeg.end.x, offSeg.end.y);
              ctx.strokeStyle = '#38bdf8';
              ctx.lineWidth = 2.4;
              ctx.setLineDash([6, 4]);
              ctx.beginPath();
              ctx.moveTo(s1.x, s1.y);
              ctx.lineTo(s2.x, s2.y);
              ctx.stroke();
              ctx.setLineDash([]);
              const mx = (s1.x + s2.x) / 2;
              const my = (s1.y + s2.y) / 2;
              const badge = `${modifyOptions.offsetCopy ? '+' : '→'} ${modifyOptions.offsetDistance.toFixed(2)}m`;
              ctx.font = '700 10.5px "JetBrains Mono", monospace';
              const tw = ctx.measureText(badge).width;
              ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
              ctx.strokeStyle = '#38bdf8';
              ctx.beginPath();
              ctx.roundRect(mx - tw / 2 - 6, my - 10, tw + 12, 18, 4);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = '#7dd3fc';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(badge, mx, my - 1);
            }
          } else {
            const polyHit = [...levelFloors, ...levelRoofs].find((p) => isPointInsidePolygon(rawCur, p.polygon));
            if (polyHit) {
              const c = computeInteriorLabelPoint(polyHit.polygon);
              const avgR =
                polyHit.polygon.reduce((acc, p) => acc + Math.hypot(p.x - c.x, p.y - c.y), 0) /
                Math.max(1, polyHit.polygon.length);
              const outward = Math.hypot(rawCur.x - c.x, rawCur.y - c.y) >= avgR * 0.75;
              const nextPoly = computeOffsetPolygon(polyHit.polygon, modifyOptions.offsetDistance, outward);
              if (nextPoly && nextPoly.length >= 3) {
                ctx.strokeStyle = '#38bdf8';
                ctx.lineWidth = 2.2;
                ctx.setLineDash([6, 4]);
                ctx.beginPath();
                const p0 = worldToScreen(nextPoly[0].x, nextPoly[0].y);
                ctx.moveTo(p0.x, p0.y);
                for (let i = 1; i < nextPoly.length; i++) {
                  const pi = worldToScreen(nextPoly[i].x, nextPoly[i].y);
                  ctx.lineTo(pi.x, pi.y);
                }
                ctx.closePath();
                ctx.stroke();
                ctx.setLineDash([]);
              }
            }
          }
          ctx.restore();
        } else if (activeTool === 'align') {
          ctx.save();
          if (alignRefLine) {
            const dx = alignRefLine.end.x - alignRefLine.start.x;
            const dy = alignRefLine.end.y - alignRefLine.start.y;
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len;
            const uy = dy / len;
            const pA = worldToScreen(alignRefLine.start.x - ux * 200, alignRefLine.start.y - uy * 200);
            const pB = worldToScreen(alignRefLine.end.x + ux * 200, alignRefLine.end.y + uy * 200);
            ctx.strokeStyle = '#10b981';
            ctx.lineWidth = 1.8;
            ctx.setLineDash([8, 4]);
            ctx.beginPath();
            ctx.moveTo(pA.x, pA.y);
            ctx.lineTo(pB.x, pB.y);
            ctx.stroke();
            ctx.setLineDash([]);
          } else {
            const hoveredSeg = findNearestLinearSegment(rawCur);
            if (hoveredSeg) {
              const s1 = worldToScreen(hoveredSeg.start.x, hoveredSeg.start.y);
              const s2 = worldToScreen(hoveredSeg.end.x, hoveredSeg.end.y);
              ctx.strokeStyle = '#10b981';
              ctx.lineWidth = 3;
              ctx.beginPath();
              ctx.moveTo(s1.x, s1.y);
              ctx.lineTo(s2.x, s2.y);
              ctx.stroke();
            }
          }
          ctx.restore();
        } else if (activeTool === 'matchProperties' && modifyOptions.matchSourceId) {
          const srcCentroid = computeElementsCentroid([modifyOptions.matchSourceId], elements);
          if (srcCentroid) {
            const ps = worldToScreen(srcCentroid.x, srcCentroid.y);
            ctx.save();
            ctx.fillStyle = 'rgba(245, 158, 11, 0.94)';
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.roundRect(ps.x - 36, ps.y - 24, 72, 18, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#0f172a';
            ctx.font = '800 9.5px "Inter", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('ORIGEM (MA)', ps.x, ps.y - 15);
            ctx.restore();
          }
        }
      }

      // MODO CROQUI (EDITAR PERÍMETRO / CAMINHO — LINHAS MAGENTA ESTILO AUTODESK REVIT)
      if (sketchEdit) {
        const pts = sketchEdit.points;
        const screenPts = pts.map((p) => worldToScreen(p.x, p.y));
        const hover = sketchHoverRef.current;

        ctx.save();
        // Película suave de meio-tom no restante do desenho (foco visual total no contorno magenta)
        ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Preenchimento suave do polígono em edição
        if (sketchEdit.closed && screenPts.length >= 3) {
          ctx.fillStyle = 'rgba(217, 70, 239, 0.12)';
          ctx.beginPath();
          ctx.moveTo(screenPts[0].x, screenPts[0].y);
          for (let i = 1; i < screenPts.length; i++) {
            ctx.lineTo(screenPts[i].x, screenPts[i].y);
          }
          ctx.closePath();
          ctx.fill();
        }

        // Arestas magenta + medidas ao vivo em metros
        const edgeCount = sketchEdit.closed
          ? sketchEdit.redrawMode
            ? Math.max(0, pts.length - 1)
            : pts.length
          : Math.max(0, pts.length - 1);

        for (let i = 0; i < edgeCount; i++) {
          const j = (i + 1) % pts.length;
          const a = screenPts[i];
          const b = screenPts[j];
          const isEdgeHovered = !sketchEdit.redrawMode && hover?.kind === 'edge' && hover.index === i;

          ctx.strokeStyle = isEdgeHovered ? '#f0abfc' : '#d946ef';
          ctx.lineWidth = isEdgeHovered ? 4 : 2.6;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();

          // Medida da aresta em metros
          const edgeLen = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
          const screenLen = Math.hypot(b.x - a.x, b.y - a.y);
          if (screenLen > 42) {
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const nx = -(b.y - a.y) / screenLen;
            const ny = (b.x - a.x) / screenLen;
            const lx = mx + nx * 16;
            const ly = my + ny * 16;
            const txt = `${edgeLen.toFixed(2)}m`;
            ctx.font = '700 10px "JetBrains Mono", monospace';
            const tw = ctx.measureText(txt).width;
            ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
            ctx.strokeStyle = 'rgba(217, 70, 239, 0.65)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(lx - tw / 2 - 4, ly - 8, tw + 8, 16, 3);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#f5d0fe';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(txt, lx, ly);
          }
        }

        // Prévia de borracha ao redesenhar contorno do zero
        if (sketchEdit.redrawMode && pts.length > 0) {
          const lastS = screenPts[screenPts.length - 1];
          const curW = currentSnapped?.point || rawWorldMouseRef.current;
          const curS = worldToScreen(curW.x, curW.y);
          ctx.strokeStyle = '#f0abfc';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(lastS.x, lastS.y);
          ctx.lineTo(curS.x, curS.y);
          ctx.stroke();
          ctx.setLineDash([]);

          if (sketchEdit.closed && pts.length >= 3) {
            ctx.strokeStyle = '#10b981';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(screenPts[0].x, screenPts[0].y, 9, 0, Math.PI * 2);
            ctx.stroke();
          }
        }

        // Botões (+) no ponto médio das arestas para inserir novos vértices
        if (!sketchEdit.redrawMode) {
          for (let i = 0; i < edgeCount; i++) {
            const a = screenPts[i];
            const b = screenPts[(i + 1) % pts.length];
            if (Math.hypot(b.x - a.x, b.y - a.y) < 28) continue;
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const isMidHover = hover?.kind === 'midpoint' && hover.index === i;
            const r = isMidHover ? 8.5 : 6.5;
            ctx.fillStyle = isMidHover ? '#d946ef' : '#ffffff';
            ctx.strokeStyle = '#d946ef';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(mx, my, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.strokeStyle = isMidHover ? '#ffffff' : '#a21caf';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(mx - 3.2, my);
            ctx.lineTo(mx + 3.2, my);
            ctx.moveTo(mx, my - 3.2);
            ctx.lineTo(mx, my + 3.2);
            ctx.stroke();
          }
        }

        // Alças quadradas nos vértices
        for (let i = 0; i < screenPts.length; i++) {
          const sp = screenPts[i];
          const isSel = sketchEdit.selectedVertexIndex === i;
          const isVHov = hover?.kind === 'vertex' && hover.index === i;
          const sz = isSel || isVHov ? 11 : 9;
          ctx.fillStyle = isSel ? '#f59e0b' : isVHov ? '#d946ef' : '#ffffff';
          ctx.strokeStyle = isSel ? '#0f172a' : '#a21caf';
          ctx.lineWidth = 2;
          ctx.fillRect(sp.x - sz / 2, sp.y - sz / 2, sz, sz);
          ctx.strokeRect(sp.x - sz / 2, sp.y - sz / 2, sz, sz);
        }

        // Badge de área ao vivo no centro do polígono
        if (sketchEdit.closed && pts.length >= 3) {
          const areaM2 = computePolygonAreaM2(pts);
          const ctr = computeInteriorLabelPoint(pts);
          const sc = worldToScreen(ctr.x, ctr.y);
          const badge = `${sketchEdit.elementLabel} • ${areaM2.toFixed(2)} m²`;
          ctx.font = '700 11px "Inter", sans-serif';
          const tw = ctx.measureText(badge).width;
          ctx.fillStyle = 'rgba(74, 4, 78, 0.92)';
          ctx.strokeStyle = '#d946ef';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.roundRect(sc.x - tw / 2 - 8, sc.y - 11, tw + 16, 22, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#fae8ff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badge, sc.x, sc.y);
        }
        ctx.restore();
      }

      // I. Mira Técnica CAD (Crosshair) - apenas ao desenhar (não na ferramenta Selecionar)
      if (mouse.x > 0 && mouse.y > 0 && !isPanningRef.current && activeTool !== 'select') {
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
        ctx.lineWidth = 1;

        ctx.beginPath();
        ctx.moveTo(mouse.x - 16, mouse.y);
        ctx.lineTo(mouse.x + 16, mouse.y);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(mouse.x, mouse.y - 16);
        ctx.lineTo(mouse.x, mouse.y + 16);
        ctx.stroke();
      }

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [
    drawingStart,
    polygonPoints,
    currentSnapped,
    doorFlipFacing,
    doorFlipHand,
    activeTool,
    defaults,
    elements,
    worldToScreen,
    zoomRef,
    selectedElementIds,
    marqueeBox,
    dragAction,
    activeLevelId,
    levels,
    drawMode,
    witnessOverrides,
    apertureSideOverrides,
    dimChain,
    railingPoints,
    columnRotation,
    northRotation,
    showOpeningTags,
    planViewCfg.scale,
    planViewCfg.visualStyle,
    planViewCfg.cropEnabled,
    planViewCfg.cropVisible,
    planViewCfg.cropBox,
    planViewCfg.annotationCrop,
    planViewCfg.annotationCropOffsetM,
    planViewCfg.categoryVisibility,
    hoveredCropEdge,
    state.sheets,
    viewVisibility,
    revealHiddenMode,
    transformBasePt,
    rotatePivot,
    transformNumeric,
    sketchEdit,
    modifyOptions,
    trimFirst,
    alignRefLine,
  ]);

  const shortcutBufferRef = useRef<string>('');
  const shortcutTimerRef = useRef<any>(null);

  // 3. Captura Global de Teclado (Atalhos Revit de 2 letras, Escape, F8, Espaço, Entrada Numérica direta)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt' || e.key === 'Shift') {
        if (e.key === 'Alt') isAltPressedRef.current = true;
        triggerRender();
      }

      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }

      // Tecla Tab / Shift+Tab: cicla entre elementos sobrepostos/próximos sob o cursor (padrão Autodesk Revit)
      if (
        e.key === 'Tab' &&
        (activeTool === 'select' ||
          ((activeTool === 'move' || activeTool === 'copy' || activeTool === 'rotate' || activeTool === 'mirror') &&
            state.selectedElementIds.length === 0))
      ) {
        const list = hoveredCandidatesRef.current;
        if (list.length > 0) {
          e.preventDefault();
          if (list.length > 1) {
            const nextIdx = cycleHitCandidateIndex(hoveredTabIndexRef.current, list.length, e.shiftKey);
            hoveredTabIndexRef.current = nextIdx;
            const active = list[nextIdx];
            setHoveredCursorKind(active.kind === 'element' ? 'element' : 'tag');
            triggerRender();
          }
          return;
        }
      }

      // Teclas especiais do Modo Croqui (Enter conclui, Escape cancela, Delete/Backspace remove vértice selecionado)
      if (state.sketchEdit) {
        if (e.key === 'Escape') {
          e.preventDefault();
          bimStore.cancelSketchEdit();
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          bimStore.commitSketchEdit();
          return;
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && state.sketchEdit.selectedVertexIndex !== null) {
          e.preventDefault();
          const nextPts = removePolygonVertex(
            state.sketchEdit.points,
            state.sketchEdit.selectedVertexIndex,
            state.sketchEdit.closed
          );
          if (nextPts) {
            bimStore.updateSketchPoints(nextPts, null);
          }
          return;
        }
        return;
      }

      // Tecla Escape: cancela qualquer operação ativa e VAI DIRETO para Modificar / Selecionar (select)
      if (e.key === 'Escape') {
        e.preventDefault();
        setDrawingStart(null);
        setPolygonPoints([]);
        setRailingPoints([]);
        setNumericInput('');
        setDimChain([]);
        setSecP1(null);
        setSecP2(null);
        setTrimFirst(null);
        setAlignRefLine(null);
        setEditingTempDim(null);
        bimStore.clearSelection();
        bimStore.setActiveTool('select');
        return;
      }

      // Tecla Enter durante Cadeia de Cotas (DI): fixa a cadeia na posição atual do cursor
      if (e.key === 'Enter' && activeTool === 'dimension' && dimChain.length >= 2 && currentSnapped) {
        e.preventDefault();
        commitDimChain(dimChain, currentSnapped.point);
        return;
      }

      // Tecla Enter durante Guarda-Corpo (RG): conclui a polilinha de guarda-corpo
      if (e.key === 'Enter' && activeTool === 'railing' && railingPoints.length >= 2) {
        e.preventDefault();
        const rlDef = defaults.railing;
        const newRailing: RailingElement = {
          id: `railing-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          type: 'railing',
          points: [...railingPoints],
          height: rlDef.height,
          style: rlDef.style,
          postSpacing: rlDef.postSpacing,
          thickness: rlDef.thickness,
          baseOffset: rlDef.baseOffset || 0,
          levelId: activeLevelId,
        };
        bimStore.addRailing(newRailing);
        setRailingPoints([]);
        return;
      }

      // Tecla Delete / Backspace: Exclui elementos selecionados em lote (atômico no Ctrl+Z)
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedElementIds.length > 0) {
          const activeEl = document.activeElement;
          const isInput = activeEl && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName);
          if (!isInput) {
            e.preventDefault();
            bimStore.removeElements(state.selectedElementIds);
            bimStore.clearSelection();
            return;
          }
        }
      }

      // Desfazer: Ctrl+Z
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        setDrawingStart(null);
        setPolygonPoints([]);
        setRailingPoints([]);
        setNumericInput('');
        setDimChain([]);
      }

      // Atalhos de Teclado de 2 letras no estilo Revit (WA, DR, WN, FL, RO, CL, ST, RG, RM, RS, DI, SC)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && /[a-zA-Z]/.test(e.key)) {
        // Se estiver no meio de entrada numérica para parede, letras não entram no numericInput
        shortcutBufferRef.current += e.key.toLowerCase();
        if (shortcutTimerRef.current) clearTimeout(shortcutTimerRef.current);
        shortcutTimerRef.current = setTimeout(() => {
          shortcutBufferRef.current = '';
        }, 900);

        const buf = shortcutBufferRef.current;
        const toolMap: Record<string, any> = {
          wa: 'wall',
          dr: 'door',
          wn: 'window',
          fl: 'floor',
          ro: 'roof',
          cl: 'column',
          cm: 'block',
          st: 'stair',
          rg: 'railing',
          rm: 'room',
          rs: 'roomSeparator',
          di: 'dimension',
          el: 'spotElevation',
          tx: 'textNote',
          dl: 'detailLine',
          hr: 'filledRegion',
          nt: 'northArrow',
          lt: 'siteBoundary',
          sc: 'section',
        };

        if (buf === 'tg') {
          bimStore.toggleOpeningTags();
          shortcutBufferRef.current = '';
          return;
        }
        if (
          buf === 'mv' ||
          buf === 'co' ||
          buf === 'mm' ||
          buf === 'ar' ||
          buf === 'tr' ||
          buf === 'sl' ||
          buf === 'of' ||
          buf === 'al' ||
          buf === 'ma' ||
          (buf === 'ro' && state.selectedElementIds.length > 0)
        ) {
          const mapMod: Record<string, any> = {
            mv: 'move',
            co: 'copy',
            mm: 'mirror',
            ro: 'rotate',
            ar: 'array',
            tr: 'trimExtend',
            sl: 'split',
            of: 'offset',
            al: 'align',
            ma: 'matchProperties',
          };
          bimStore.setActiveTool(mapMod[buf]);
          shortcutBufferRef.current = '';
          return;
        }

        if (toolMap[buf]) {
          bimStore.setActiveTool(toolMap[buf]);
          setDrawingStart(null);
          setPolygonPoints([]);
          setRailingPoints([]);
          setNumericInput('');
          setDimChain([]);
          setSecP1(null);
          setSecP2(null);
          shortcutBufferRef.current = '';
          return;
        }

        if (shortcutBufferRef.current.length >= 2) {
          shortcutBufferRef.current = e.key.toLowerCase();
        }
      }

      if (e.code === 'Space') {
        // Shift + Espaço com porta ou janela selecionada: alterna lado das cotas temporárias (Esq/Dir)
        if (e.shiftKey && activeTool === 'select' && state.selectedElementIds.length === 1) {
          const selId = state.selectedElementIds[0];
          const isAperture =
            elements.doors.some((d) => d.id === selId) || elements.windows.some((w) => w.id === selId);
          if (isAperture) {
            e.preventDefault();
            const cur = apertureSideOverridesRef.current[selId] ?? 1;
            const nextSign: 1 | -1 = cur === 1 ? -1 : 1;
            const updated: Record<string, 1 | -1> = {
              ...apertureSideOverridesRef.current,
              [selId]: nextSign,
            };
            apertureSideOverridesRef.current = updated;
            setApertureSideOverrides(updated);
            triggerRender();
            return;
          }
        }
        if (activeTool === 'door') {
          e.preventDefault();
          if (defaults.door.category === 'Dupla') {
            // Porta Dupla é simétrica: alterna apenas lado interno/externo
            setDoorFlipFacing((prev) => !prev);
          } else {
            // Ciclo de 4 opções: (false, false) -> (false, true) -> (true, false) -> (true, true) -> (false, false)
            if (!doorFlipFacing && !doorFlipHand) {
              setDoorFlipHand(true);
            } else if (!doorFlipFacing && doorFlipHand) {
              setDoorFlipFacing(true);
              setDoorFlipHand(false);
            } else if (doorFlipFacing && !doorFlipHand) {
              setDoorFlipHand(true);
            } else {
              setDoorFlipFacing(false);
              setDoorFlipHand(false);
            }
          }
        } else if (activeTool === 'column') {
          e.preventDefault();
          setColumnRotation((prev) => (prev + 90) % 360);
        } else if (activeTool === 'block') {
          e.preventDefault();
          bimStore.setBlockDefaults({ rotation: (defaults.block.rotation + 90) % 360 });
        } else if (activeTool === 'northArrow') {
          e.preventDefault();
          setNorthRotation((prev) => (prev + 45) % 360);
        } else if (activeTool === 'stair') {
          e.preventDefault();
          bimStore.setStairDefaults({
            turnDirection: defaults.stair.turnDirection === 'right' ? 'left' : 'right',
          });
        } else if (activeTool === 'roof') {
          e.preventDefault();
          const nextDeg = ((defaults.roof.slopeDirectionDeg ?? 0) + 90) % 360;
          bimStore.setRoofDefaults(defaults.roof.pitch, defaults.roof.overhang, undefined, {
            slopeDirectionDeg: nextDeg,
          });
        } else if (activeTool === 'select' && state.selectedElementIds.length > 0) {
          const selDoor = levelDoors.find((d) => state.selectedElementIds.includes(d.id));
          const selRoof = levelRoofs.find((r) => state.selectedElementIds.includes(r.id));
          if (selDoor) {
            e.preventDefault();
            bimStore.flipDoor(selDoor.id);
          } else if (selRoof) {
            e.preventDefault();
            const nextDeg = ((selRoof.slopeDirectionDeg ?? 0) + 90) % 360;
            bimStore.updateElements([selRoof.id], 'roof', { slopeDirectionDeg: nextDeg });
          } else {
            isSpacePressedRef.current = true;
          }
        } else {
          isSpacePressedRef.current = true;
        }
      }

      if (e.key === 'F8') {
        e.preventDefault();
        bimStore.toggleOrtho();
        return;
      }

      // Entrada numérica direta nas ferramentas Transformar (MV/CO/AR distância em m; RO ângulo em graus)
      if (
        (activeTool === 'move' || activeTool === 'copy' || activeTool === 'rotate' || activeTool === 'array') &&
        state.selectedElementIds.length > 0
      ) {
        if ((e.key >= '0' && e.key <= '9') || e.key === '.' || e.key === ',' || e.key === '-') {
          const ch = e.key === ',' ? '.' : e.key;
          setTransformNumeric((prev) => prev + ch);
          return;
        }
        if (e.key === 'Backspace' && transformNumeric.length > 0) {
          setTransformNumeric((prev) => prev.slice(0, -1));
          return;
        }
        if (e.key === 'Enter' && transformNumeric.length > 0) {
          const val = parseFloat(transformNumeric);
          if (!isNaN(val)) {
            if (activeTool === 'rotate') {
              const piv = rotatePivot || computeElementsCentroid(state.selectedElementIds, elements);
              if (piv) {
                bimStore.rotateElements(state.selectedElementIds, piv, (val * Math.PI) / 180);
                setTransformBasePt(null);
                setTransformNumeric('');
                bimStore.setActiveTool('select');
              }
            } else if ((activeTool === 'move' || activeTool === 'copy' || activeTool === 'array') && transformBasePt) {
              const cur = currentSnapped?.point || rawWorldMouseRef.current;
              const dx = cur.x - transformBasePt.x;
              const dy = cur.y - transformBasePt.y;
              const len = Math.hypot(dx, dy);
              const ux = len > 1e-4 ? dx / len : 1;
              const uy = len > 1e-4 ? dy / len : 0;
              const delta = { x: ux * val, y: uy * val };
              if (activeTool === 'move') {
                bimStore.moveElements(state.selectedElementIds, delta, e.altKey);
                setTransformBasePt(null);
                bimStore.setActiveTool('select');
              } else if (activeTool === 'array') {
                bimStore.arrayElements(
                  state.selectedElementIds,
                  transformBasePt,
                  { x: transformBasePt.x + delta.x, y: transformBasePt.y + delta.y },
                  state.modifyOptions.arrayCount,
                  state.modifyOptions.arrayMode
                );
                setTransformBasePt(null);
                bimStore.setActiveTool('select');
              } else {
                bimStore.copyElements(state.selectedElementIds, delta);
                if (!copyMultiple) {
                  setTransformBasePt(null);
                  bimStore.setActiveTool('select');
                }
              }
              setTransformNumeric('');
            }
          }
          return;
        }
      }

      // Entrada numérica direta ao desenhar paredes
      if (drawingStart && activeTool === 'wall' && drawMode === 'line') {
        if ((e.key >= '0' && e.key <= '9') || e.key === '.' || e.key === ',') {
          const char = e.key === ',' ? '.' : e.key;
          setNumericInput((prev) => prev + char);
        } else if (e.key === 'Backspace') {
          setNumericInput((prev) => prev.slice(0, -1));
        } else if (e.key === 'Enter') {
          const targetLength = parseFloat(numericInput);
          if (!isNaN(targetLength) && targetLength > 0.05 && currentSnapped) {
            const dx = currentSnapped.point.x - drawingStart.x;
            const dy = currentSnapped.point.y - drawingStart.y;
            const currentLen = Math.sqrt(dx * dx + dy * dy);

            let finalPoint: Point2D;
            if (currentLen > 0.001) {
              finalPoint = {
                x: drawingStart.x + (dx / currentLen) * targetLength,
                y: drawingStart.y + (dy / currentLen) * targetLength,
              };
            } else {
              finalPoint = { x: drawingStart.x + targetLength, y: drawingStart.y };
            }

            const newWall: WallElement = {
              id: `wall-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'wall',
              start: { ...drawingStart },
              end: finalPoint,
              thickness: defaults.wall.thickness,
              height: defaults.wall.height,
              baseOffset: defaults.wall.baseOffset || 0,
              topLevelId: defaults.wall.topLevelId ?? null,
              topOffset: defaults.wall.topOffset || 0,
              levelId: activeLevelId,
            };
            bimStore.addWall(newWall);

            setDrawingStart(finalPoint);
            setNumericInput('');
          }
        }
      }
    };

    const handleGlobalKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        isSpacePressedRef.current = false;
      }
      if (e.key === 'Alt') {
        isAltPressedRef.current = false;
        triggerRender();
      }
      if (e.key === 'Shift') {
        triggerRender();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    window.addEventListener('keyup', handleGlobalKeyUp);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
      window.removeEventListener('keyup', handleGlobalKeyUp);
    };
  }, [
    drawingStart,
    currentSnapped,
    numericInput,
    activeTool,
    drawMode,
    defaults,
    activeLevelId,
    doorFlipFacing,
    doorFlipHand,
    state.selectedElementIds,
    elements.doors,
    railingPoints,
    transformBasePt,
    rotatePivot,
    transformNumeric,
    copyMultiple,
    state.sketchEdit,
    state.modifyOptions,
  ]);

  // Hit-test geométrico real reutilizável (Menu de Contexto, Ferramentas de Modificar)
  const hitTestElementAtPoint = (p: Point2D, screenPt?: Point2D): string | null => {
    const sc = screenPt || worldToScreen(p.x, p.y);
    const candidates = collectPlanHitCandidates(p, sc, buildPlanHitContext());
    if (candidates.length === 0) return null;
    // Se o usuário já ciclou com Tab nesse mesmo ponto, respeita o candidato ativo
    const hoverList = hoveredCandidatesRef.current;
    if (
      hoverList.length === candidates.length &&
      hoverList.every((c, idx) => c.key === candidates[idx].key)
    ) {
      const chosen = candidates[Math.min(hoveredTabIndexRef.current, candidates.length - 1)];
      return chosen?.id ?? null;
    }
    const firstEl = candidates.find((c) => c.kind === 'element') || candidates[0];
    return firstEl?.id ?? null;
  };

  // Manipulação de Ponteiro com setPointerCapture para Pan Confiável com Scroll e Botão Direito
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Duplo clique no botão do meio (scroll): Enquadrar Projeto (Zoom Extents - padrão Revit/AutoCAD)
    if (e.button === 1 && onZoomToFit) {
      const now = Date.now();
      if (now - lastMiddleClickTimeRef.current < 350) {
        lastMiddleClickTimeRef.current = 0;
        e.preventDefault();
        onZoomToFit();
        return;
      }
      lastMiddleClickTimeRef.current = now;
    }

    // Botão do meio (1), botão direito (2) ou Tecla Espaço para Pan
    // (Clique curto com botão direito < 5px abre o Menu de Contexto estilo Revit no pointerUp!)
    if (e.button === 1 || e.button === 2 || isSpacePressedRef.current) {
      e.preventDefault();
      if (e.button === 2) {
        rightClickStartRef.current = { x: e.clientX, y: e.clientY };
      } else {
        rightClickStartRef.current = null;
      }
      setContextMenu(null);
      isPanningRef.current = true;
      setIsPanning(true);
      startPanMouseRef.current = { x: e.clientX, y: e.clientY };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    // Clique Esquerdo (0) para Ações das Ferramentas BIM
    if (e.button === 0) {
      if (contextMenu) setContextMenu(null);
      if (editingTempDim) {
        setEditingTempDim(null);
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const screenClick = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const rawWorld = screenToWorld(e.clientX, e.clientY);
      rawWorldMouseRef.current = rawWorld;

      // 00A. MODO CROQUI (EDITAR PERÍMETRO / CAMINHO — REVIT SKETCH MODE)
      if (sketchEdit) {
        const pt = currentSnapped?.point || rawWorld;
        if (sketchEdit.redrawMode) {
          // Clique próximo ao 1º vértice fecha o novo contorno
          if (sketchEdit.closed && sketchEdit.points.length >= 3) {
            const s0 = worldToScreen(sketchEdit.points[0].x, sketchEdit.points[0].y);
            if (Math.hypot(screenClick.x - s0.x, screenClick.y - s0.y) <= 13) {
              bimStore.setSketchRedrawMode(false);
              return;
            }
          }
          bimStore.updateSketchPoints([...sketchEdit.points, { ...pt }], sketchEdit.points.length);
          return;
        }

        const skHit = hitTestSketchControl(screenClick, sketchEdit);
        if (skHit) {
          e.preventDefault();
          if (skHit.kind === 'vertex') {
            bimStore.setSketchSelectedVertex(skHit.index);
            sketchDragRef.current = {
              mode: 'vertex',
              index: skHit.index,
              startWorld: pt,
              origPoints: sketchEdit.points.map((p) => ({ ...p })),
            };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
            return;
          }
          if (skHit.kind === 'midpoint') {
            const a = sketchEdit.points[skHit.index];
            const b = sketchEdit.points[(skHit.index + 1) % sketchEdit.points.length];
            const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            const inserted = insertPolygonVertex(sketchEdit.points, skHit.index, mid);
            const newIdx = skHit.index + 1;
            bimStore.updateSketchPoints(inserted, newIdx);
            sketchDragRef.current = {
              mode: 'vertex',
              index: newIdx,
              startWorld: mid,
              origPoints: inserted.map((p) => ({ ...p })),
            };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
            return;
          }
          if (skHit.kind === 'edge') {
            bimStore.setSketchSelectedVertex(null);
            sketchDragRef.current = {
              mode: 'edge',
              index: skHit.index,
              startWorld: rawWorld,
              origPoints: sketchEdit.points.map((p) => ({ ...p })),
            };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
            return;
          }
        }
        bimStore.setSketchSelectedVertex(null);
        return;
      }

      // 00. Arraste das 4 alças azuis da Região de Recorte (Crop Region — estilo Revit)
      if (planViewCfg.cropVisible && planViewCfg.cropBox) {
        const handles = getPlanCropHandlesScreen(planViewCfg.cropBox);
        for (const h of handles) {
          if (Math.hypot(screenClick.x - h.pt.x, screenClick.y - h.pt.y) <= 11) {
            e.preventDefault();
            cropDragRef.current = {
              edge: h.edge,
              currentBox: { ...planViewCfg.cropBox },
            };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
            return;
          }
        }
      }

      // 0A. FERRAMENTAS DE TRANSFORMAÇÃO E GEOMETRIA 9B DA ABA MODIFICAR (MV / CO / RO / MM / AR / TR / SL / OF / AL / MA)
      if (activeTool === 'trimExtend') {
        const hit = findNearestLinearSegment(rawWorld);
        if (!hit) return;
        if (!trimFirst) {
          setTrimFirst({ id: hit.id, pick: rawWorld, start: hit.start, end: hit.end });
        } else if (hit.id !== trimFirst.id) {
          bimStore.trimExtendElements(trimFirst.id, trimFirst.pick, hit.id, rawWorld);
          setTrimFirst(null);
        }
        return;
      }

      if (activeTool === 'split') {
        const hit = findNearestLinearSegment(rawWorld);
        if (hit) {
          const snapPt = currentSnapped?.point || rawWorld;
          const proj = projectPointOnLine(snapPt, hit.start, hit.end);
          bimStore.splitElementAtPoint(hit.id, proj.point);
        }
        return;
      }

      if (activeTool === 'offset') {
        const hit = findNearestLinearSegment(rawWorld);
        if (hit) {
          bimStore.offsetElement(hit.id, modifyOptions.offsetDistance, rawWorld, modifyOptions.offsetCopy);
          return;
        }
        const polyHit = [...levelFloors, ...levelRoofs].find((p) => isPointInsidePolygon(rawWorld, p.polygon));
        if (polyHit) {
          bimStore.offsetElement(polyHit.id, modifyOptions.offsetDistance, rawWorld, modifyOptions.offsetCopy);
        }
        return;
      }

      if (activeTool === 'align') {
        if (!alignRefLine) {
          const hit = findNearestLinearSegment(rawWorld);
          if (hit) {
            setAlignRefLine({ id: hit.id, start: hit.start, end: hit.end });
          }
        } else {
          const targetId = hitTestElementAtPoint(rawWorld, screenClick);
          if (targetId && targetId !== alignRefLine.id) {
            bimStore.alignElementToLine(targetId, alignRefLine.start, alignRefLine.end, rawWorld);
            setAlignRefLine(null);
          }
        }
        return;
      }

      if (activeTool === 'matchProperties') {
        const hitId = hitTestElementAtPoint(rawWorld, screenClick);
        if (!hitId) {
          bimStore.setModifyOptions({ matchSourceId: null });
          return;
        }
        if (!modifyOptions.matchSourceId) {
          bimStore.setModifyOptions({ matchSourceId: hitId });
        } else if (hitId !== modifyOptions.matchSourceId) {
          bimStore.matchElementProperties(modifyOptions.matchSourceId, hitId);
        }
        return;
      }

      if (
        activeTool === 'move' ||
        activeTool === 'copy' ||
        activeTool === 'rotate' ||
        activeTool === 'mirror' ||
        activeTool === 'array'
      ) {
        const pt = currentSnapped?.point || rawWorld;
        if (state.selectedElementIds.length === 0) {
          const hit = hitTestElementAtPoint(rawWorld);
          if (hit) {
            bimStore.setSelectedElementIds([hit]);
            if (activeTool === 'rotate') {
              setRotatePivot(computeElementsCentroid([hit], elements));
            }
          }
          return;
        }

        if (activeTool === 'array') {
          if (!transformBasePt) {
            setTransformBasePt(pt);
          } else if (Math.hypot(pt.x - transformBasePt.x, pt.y - transformBasePt.y) > 0.01) {
            bimStore.arrayElements(
              state.selectedElementIds,
              transformBasePt,
              pt,
              modifyOptions.arrayCount,
              modifyOptions.arrayMode
            );
            setTransformBasePt(null);
            setTransformNumeric('');
            bimStore.setActiveTool('select');
          }
          return;
        }

        if (activeTool === 'move' || activeTool === 'copy') {
          if (!transformBasePt) {
            setTransformBasePt(pt);
          } else {
            const delta = { x: pt.x - transformBasePt.x, y: pt.y - transformBasePt.y };
            if (Math.hypot(delta.x, delta.y) > 0.005) {
              if (activeTool === 'move') {
                bimStore.moveElements(state.selectedElementIds, delta, e.altKey);
                setTransformBasePt(null);
                setTransformNumeric('');
                bimStore.setActiveTool('select');
              } else {
                bimStore.copyElements(state.selectedElementIds, delta);
                setTransformNumeric('');
                if (!copyMultiple) {
                  setTransformBasePt(null);
                  bimStore.setActiveTool('select');
                }
              }
            }
          }
          return;
        }

        if (activeTool === 'rotate') {
          const piv = rotatePivot || computeElementsCentroid(state.selectedElementIds, elements);
          if (e.altKey || !piv) {
            setRotatePivot(pt);
            setTransformBasePt(null);
            return;
          }
          if (!transformBasePt) {
            setTransformBasePt(pt);
          } else {
            const a1 = Math.atan2(transformBasePt.y - piv.y, transformBasePt.x - piv.x);
            const a2 = Math.atan2(pt.y - piv.y, pt.x - piv.x);
            bimStore.rotateElements(state.selectedElementIds, piv, a2 - a1);
            setTransformBasePt(null);
            setTransformNumeric('');
            bimStore.setActiveTool('select');
          }
          return;
        }

        if (activeTool === 'mirror') {
          if (!transformBasePt) {
            setTransformBasePt(pt);
          } else {
            if (Math.hypot(pt.x - transformBasePt.x, pt.y - transformBasePt.y) > 0.05) {
              bimStore.mirrorElements(state.selectedElementIds, transformBasePt, pt, mirrorKeepOriginal);
              setTransformBasePt(null);
              bimStore.setActiveTool('select');
            }
          }
          return;
        }
      }

      // 0. SELEÇÃO / INSPEÇÃO / MODIFICAÇÃO (Select / Revit Marquee / Move / Grip Stretch / Cotas Temporárias)
      if (activeTool === 'select') {
        // 0.1. Primeiro checa clique nos controles interativos das Cotas Temporárias (estilo Revit)
        const hitBoxes = tempDimHitBoxesRef.current;
        for (const hb of hitBoxes) {
          if (
            screenClick.x >= hb.x &&
            screenClick.x <= hb.x + hb.w &&
            screenClick.y >= hb.y &&
            screenClick.y <= hb.y + hb.h
          ) {
            e.preventDefault();
            if (hb.type === 'ref_grip' && hb.dim) {
              const prevOv = witnessOverridesRef.current[hb.dim.id] || {};
              const nextFace = cycleWitnessFace(prevOv.refFace || hb.dim.refWitnessFace || 'inner');
              const updated = {
                ...witnessOverridesRef.current,
                [hb.dim.id]: { ...prevOv, refFace: nextFace },
              };
              witnessOverridesRef.current = updated;
              setWitnessOverrides(updated);
              triggerRender();
              return;
            }
            if (hb.type === 'target_grip' && hb.dim) {
              const prevOv = witnessOverridesRef.current[hb.dim.id] || {};
              const curFace = prevOv.targetFace || hb.dim.targetWitnessFace || 'inner';
              const nextFace =
                hb.dim.kind === 'aperture_offset'
                  ? cycleApertureFace(curFace)
                  : cycleWitnessFace(curFace);
              const updated = {
                ...witnessOverridesRef.current,
                [hb.dim.id]: { ...prevOv, targetFace: nextFace },
              };
              witnessOverridesRef.current = updated;
              setWitnessOverrides(updated);
              triggerRender();
              return;
            }
            if (hb.type === 'flip_side' && hb.dim?.targetElementId) {
              const tid = hb.dim.targetElementId;
              const cur = apertureSideOverridesRef.current[tid] ?? 1;
              const nextSign: 1 | -1 = cur === 1 ? -1 : 1;
              const updated: Record<string, 1 | -1> = {
                ...apertureSideOverridesRef.current,
                [tid]: nextSign,
              };
              apertureSideOverridesRef.current = updated;
              setApertureSideOverrides(updated);
              triggerRender();
              return;
            }
            if (hb.type === 'permanent' && hb.dim) {
              makeTempDimensionPermanent(hb.dim);
              return;
            }
            if (hb.type === 'value' && hb.dim) {
              setEditingTempDim({
                dim: hb.dim,
                screenPos: { x: hb.cx, y: hb.cy },
                value: hb.dim.value.toFixed(2),
              });
              return;
            }
            if (hb.type === 'permanent_drive' && hb.drivingDim) {
              setEditingTempDim({
                drivingDim: hb.drivingDim,
                screenPos: { x: hb.cx, y: hb.cy },
                value: hb.drivingDim.currentLen.toFixed(2),
              });
              return;
            }
          }
        }

        const p = rawWorld;

        // A. Checa clique em alças (grips) de parede já selecionada para esticar (Stretch)
        if (state.selectedElementIds.length > 0) {
          const gripDist = 14 / zoomRef.current;
          for (const wall of levelWalls) {
            if (!state.selectedElementIds.includes(wall.id)) continue;
            const sJunc = findWallEndpointJunction('start', wall, levelWalls);
            const eJunc = findWallEndpointJunction('end', wall, levelWalls);
            const visStart = sJunc ? sJunc.innerFacePt : wall.start;
            const visEnd = eJunc ? eJunc.innerFacePt : wall.end;
            if (distance(p, wall.start) <= gripDist || distance(p, visStart) <= gripDist) {
              setDragAction({
                mode: 'stretch_wall_grip',
                startWorld: wall.start,
                currentWorld: wall.start,
                wallId: wall.id,
                gripPoint: 'start',
              });
              dragActionRef.current = {
                mode: 'stretch_wall_grip',
                startWorld: wall.start,
                currentWorld: wall.start,
                wallId: wall.id,
                gripPoint: 'start',
              };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {}
              return;
            }
            if (distance(p, wall.end) <= gripDist || distance(p, visEnd) <= gripDist) {
              setDragAction({
                mode: 'stretch_wall_grip',
                startWorld: wall.end,
                currentWorld: wall.end,
                wallId: wall.id,
                gripPoint: 'end',
              });
              dragActionRef.current = {
                mode: 'stretch_wall_grip',
                startWorld: wall.end,
                currentWorld: wall.end,
                wallId: wall.id,
                gripPoint: 'end',
              };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {}
              return;
            }
          }
        }

        // A2..K: Hit-test geométrico real + respeito à ciclagem Tab (Revit)
        const hitCandidates = collectPlanHitCandidates(p, screenClick, buildPlanHitContext());
        let chosenCandidate: HitCandidate | null = null;
        if (hitCandidates.length > 0) {
          const prevList = hoveredCandidatesRef.current;
          const sameStack =
            prevList.length === hitCandidates.length &&
            prevList.every((c, idx) => c.key === hitCandidates[idx].key);
          const idx = sameStack ? Math.min(hoveredTabIndexRef.current, hitCandidates.length - 1) : 0;
          chosenCandidate = hitCandidates[idx];
        }

        // Arraste direto de Tag de Porta ou Janela (sem conflito com seleção da esquadria!)
        if (
          chosenCandidate &&
          (chosenCandidate.kind === 'door_tag' || chosenCandidate.kind === 'window_tag') &&
          !e.ctrlKey &&
          !e.shiftKey
        ) {
          const isDoorTag = chosenCandidate.kind === 'door_tag';
          const aperture = isDoorTag
            ? levelDoors.find((d) => d.id === chosenCandidate.id)
            : levelWindows.find((w) => w.id === chosenCandidate.id);
          if (aperture) {
            bimStore.setSelectedElementIds([aperture.id]);
            const act = {
              mode: 'drag_opening_tag' as const,
              startWorld: rawWorld,
              currentWorld: rawWorld,
              targetId: aperture.id,
              apertureType: isDoorTag ? ('door' as const) : ('window' as const),
              initialTagOffset: aperture.tagOffset ? { ...aperture.tagOffset } : { x: 0, y: 0 },
            };
            setDragAction(act);
            dragActionRef.current = act;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
            return;
          }
        }

        const foundId: string | null = chosenCandidate ? chosenCandidate.id : null;

        // Modificadores de Seleção (Padrão Revit: Ctrl adiciona, Shift remove)
        if (foundId) {
          if (e.shiftKey) {
            bimStore.setSelectedElementIds(state.selectedElementIds.filter((id) => id !== foundId));
            return;
          }

          if (e.ctrlKey) {
            const next = state.selectedElementIds.includes(foundId)
              ? state.selectedElementIds
              : [...state.selectedElementIds, foundId];
            bimStore.setSelectedElementIds(next);
            setDragAction({
              mode: 'move',
              startWorld: rawWorld,
              currentWorld: rawWorld,
              disjoin: e.altKey || isAltPressedRef.current,
            });
            dragActionRef.current = {
              mode: 'move',
              startWorld: rawWorld,
              currentWorld: rawWorld,
              disjoin: e.altKey || isAltPressedRef.current,
            };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
            return;
          }

          // Sem tecla modificadora: se elemento não estava selecionado, seleciona só ele
          if (!state.selectedElementIds.includes(foundId)) {
            bimStore.setSelectedElementIds([foundId]);
          }

          // Inicia Drag (Mover em lote, deslizar esquadria, ou arrastar APENAS o texto do Ambiente)
          const isDoor = elements.doors.some((d) => d.id === foundId);
          const isWin = elements.windows.some((w) => w.id === foundId);
          const matchedRoom = elements.rooms.find((r) => r.id === foundId);
          const effectiveSelCount = state.selectedElementIds.includes(foundId) ? state.selectedElementIds.length : 1;
          if ((isDoor || isWin) && effectiveSelCount <= 1) {
            setDragAction({
              mode: 'slide_aperture',
              startWorld: rawWorld,
              currentWorld: rawWorld,
              targetId: foundId,
              apertureType: isDoor ? 'door' : 'window',
            });
            dragActionRef.current = {
              mode: 'slide_aperture',
              startWorld: rawWorld,
              currentWorld: rawWorld,
              targetId: foundId,
              apertureType: isDoor ? 'door' : 'window',
            };
          } else if (matchedRoom && effectiveSelCount <= 1) {
            const roomDrag = {
              mode: 'drag_room_label' as const,
              startWorld: rawWorld,
              currentWorld: rawWorld,
              targetId: matchedRoom.id,
              initialTagOffset: matchedRoom.labelOffset ? { ...matchedRoom.labelOffset } : { x: 0, y: 0 },
            };
            setDragAction(roomDrag);
            dragActionRef.current = roomDrag;
          } else {
            setDragAction({
              mode: 'move',
              startWorld: rawWorld,
              currentWorld: rawWorld,
              disjoin: e.altKey || isAltPressedRef.current,
            });
            dragActionRef.current = {
              mode: 'move',
              startWorld: rawWorld,
              currentWorld: rawWorld,
              disjoin: e.altKey || isAltPressedRef.current,
            };
          }

          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {}
          return;
        } else {
          // Clique em espaço vazio: limpa seleção (se sem Ctrl/Shift) e inicia Marquee Box
          if (!e.ctrlKey && !e.shiftKey) {
            bimStore.clearSelection();
          }
          setMarqueeBox({ start: rawWorld, current: rawWorld });
          marqueeBoxRef.current = { start: rawWorld, current: rawWorld };
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {}
          return;
        }
      }

      if (!currentSnapped) return;
      const clickPoint = currentSnapped.point;

      // 1. PAREDE (Wall)
      if (activeTool === 'wall') {
        if (!drawingStart) {
          setDrawingStart(clickPoint);
          setNumericInput('');
        } else {
          if (drawMode === 'rectangle') {
            const x1 = drawingStart.x;
            const y1 = drawingStart.y;
            const x2 = clickPoint.x;
            const y2 = clickPoint.y;
            if (Math.abs(x2 - x1) > 0.1 && Math.abs(y2 - y1) > 0.1) {
              const th = defaults.wall.thickness;
              const h = defaults.wall.height;
              const baseOff = defaults.wall.baseOffset || 0;
              const topLvl = defaults.wall.topLevelId ?? null;
              const topOff = defaults.wall.topOffset || 0;
              const lvl = activeLevelId;
              const w1: WallElement = { id: `wall-${Date.now()}-1`, type: 'wall', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, thickness: th, height: h, baseOffset: baseOff, topLevelId: topLvl, topOffset: topOff, levelId: lvl };
              const w2: WallElement = { id: `wall-${Date.now()}-2`, type: 'wall', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, thickness: th, height: h, baseOffset: baseOff, topLevelId: topLvl, topOffset: topOff, levelId: lvl };
              const w3: WallElement = { id: `wall-${Date.now()}-3`, type: 'wall', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, thickness: th, height: h, baseOffset: baseOff, topLevelId: topLvl, topOffset: topOff, levelId: lvl };
              const w4: WallElement = { id: `wall-${Date.now()}-4`, type: 'wall', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, thickness: th, height: h, baseOffset: baseOff, topLevelId: topLvl, topOffset: topOff, levelId: lvl };
              bimStore.addWall(w1);
              bimStore.addWall(w2);
              bimStore.addWall(w3);
              bimStore.addWall(w4);
            }
            setDrawingStart(null);
          } else {
            const length = distance(drawingStart, clickPoint);
            if (length > 0.05) {
              const newWall: WallElement = {
                id: `wall-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
                type: 'wall',
                start: { ...drawingStart },
                end: { ...clickPoint },
                thickness: defaults.wall.thickness,
                height: defaults.wall.height,
                baseOffset: defaults.wall.baseOffset || 0,
                topLevelId: defaults.wall.topLevelId ?? null,
                topOffset: defaults.wall.topOffset || 0,
                levelId: activeLevelId,
              };
              bimStore.addWall(newWall);
            }
            setDrawingStart(clickPoint);
          }
          setNumericInput('');
        }
        return;
      }

      // 2. PORTA (Door — hospeda apenas em paredes do nível ativo)
      if (activeTool === 'door') {
        const host = findNearestHostWall(rawWorld, levelWalls, 1.2);
        if (host) {
          const newDoor: DoorElement = {
            id: `door-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'door',
            wallId: host.wall.id,
            offsetRatio: host.ratio,
            width: defaults.door.width,
            height: defaults.door.height,
            category: defaults.door.category || 'Giro',
            flipFacing: doorFlipFacing,
            flipHand: doorFlipHand,
            showTag: true,
            levelId: activeLevelId,
          };
          bimStore.addDoor(newDoor);
        }
        return;
      }

      // 3. JANELA (Window — hospeda apenas em paredes do nível ativo)
      if (activeTool === 'window') {
        const host = findNearestHostWall(rawWorld, levelWalls, 1.2);
        if (host) {
          const newWin: WindowElement = {
            id: `win-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'window',
            wallId: host.wall.id,
            offsetRatio: host.ratio,
            width: defaults.window.width,
            height: defaults.window.height,
            sillHeight: defaults.window.sillHeight,
            category: defaults.window.category || 'Correr',
            showTag: true,
            levelId: activeLevelId,
          };
          bimStore.addWindow(newWin);
        }
        return;
      }

      // 4. PISO / LAJE (Floor)
      if (activeTool === 'floor') {
        if (drawMode === 'rectangle') {
          if (!drawingStart) {
            setDrawingStart(clickPoint);
          } else {
            const x1 = drawingStart.x;
            const y1 = drawingStart.y;
            const x2 = clickPoint.x;
            const y2 = clickPoint.y;
            if (Math.abs(x2 - x1) > 0.1 && Math.abs(y2 - y1) > 0.1) {
              const newFloor: FloorElement = {
                id: `floor-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
                type: 'floor',
                polygon: [
                  { x: x1, y: y1 },
                  { x: x2, y: y1 },
                  { x: x2, y: y2 },
                  { x: x1, y: y2 },
                ],
                thickness: defaults.floor?.thickness || 0.15,
                elevationOffset: 0.0,
                hatchPattern: defaults.floor?.hatchPattern || 'none',
                hatchSpacing: defaults.floor?.hatchSpacing || 0.45,
                levelId: activeLevelId,
              };
              bimStore.addFloor(newFloor);
            }
            setDrawingStart(null);
          }
        } else {
          // Modo Polígono Linha
          if (polygonPoints.length >= 2 && distance(clickPoint, polygonPoints[0]) < 0.3) {
            const newFloor: FloorElement = {
              id: `floor-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'floor',
              polygon: [...polygonPoints],
              thickness: defaults.floor?.thickness || 0.15,
              elevationOffset: 0.0,
              hatchPattern: defaults.floor?.hatchPattern || 'none',
              hatchSpacing: defaults.floor?.hatchSpacing || 0.45,
              levelId: activeLevelId,
            };
            bimStore.addFloor(newFloor);
            setPolygonPoints([]);
          } else {
            setPolygonPoints((prev) => [...prev, clickPoint]);
          }
        }
        return;
      }

      // 5. TELHADO INCLINADO REAL (Roof — 1, 2, 4 águas e plano com beiral)
      if (activeTool === 'roof') {
        const roofType = state.roofTypes.find((rt) => rt.id === defaults.roof?.typeId);
        if (drawMode === 'rectangle') {
          if (!drawingStart) {
            setDrawingStart(clickPoint);
          } else {
            const x1 = drawingStart.x;
            const y1 = drawingStart.y;
            const x2 = clickPoint.x;
            const y2 = clickPoint.y;
            if (Math.abs(x2 - x1) > 0.1 && Math.abs(y2 - y1) > 0.1) {
              const newRoof: RoofElement = {
                id: `roof-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
                type: 'roof',
                polygon: [
                  { x: x1, y: y1 },
                  { x: x2, y: y1 },
                  { x: x2, y: y2 },
                  { x: x1, y: y2 },
                ],
                pitch: defaults.roof?.pitch ?? 30,
                overhang: defaults.roof?.overhang ?? 0.6,
                roofStyle: defaults.roof?.roofStyle ?? roofType?.roofStyle ?? 'hip',
                slopeDirectionDeg: defaults.roof?.slopeDirectionDeg ?? 0,
                baseOffset: defaults.roof?.baseOffset,
                typeName: roofType?.name,
                material: roofType?.material,
                levelId: activeLevelId,
              };
              bimStore.addRoof(newRoof);
            }
            setDrawingStart(null);
          }
        } else {
          if (polygonPoints.length >= 2 && distance(clickPoint, polygonPoints[0]) < 0.3) {
            const newRoof: RoofElement = {
              id: `roof-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'roof',
              polygon: [...polygonPoints],
              pitch: defaults.roof?.pitch ?? 30,
              overhang: defaults.roof?.overhang ?? 0.6,
              roofStyle: defaults.roof?.roofStyle ?? roofType?.roofStyle ?? 'hip',
              slopeDirectionDeg: defaults.roof?.slopeDirectionDeg ?? 0,
              baseOffset: defaults.roof?.baseOffset,
              typeName: roofType?.name,
              material: roofType?.material,
              levelId: activeLevelId,
            };
            bimStore.addRoof(newRoof);
            setPolygonPoints([]);
          } else {
            setPolygonPoints((prev) => [...prev, clickPoint]);
          }
        }
        return;
      }

      // 5B. PILAR (Column — 1 clique com rotação no Espaço)
      if (activeTool === 'column') {
        const colDef = defaults.column;
        const colType = state.columnTypes.find((c) => c.id === colDef.typeId);
        const newCol: ColumnElement = {
          id: `col-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          type: 'column',
          position: { ...clickPoint },
          shape: colDef.shape,
          width: colDef.width,
          depth: colDef.depth,
          rotation: columnRotation,
          height: colDef.height,
          baseOffset: colDef.baseOffset || 0,
          topLevelId: colDef.topLevelId ?? null,
          topOffset: colDef.topOffset || 0,
          typeName: colType?.name,
          material: colType?.material,
          levelId: activeLevelId,
        };
        bimStore.addColumn(newCol);
        return;
      }

      // 5C. GUARDA-CORPO / MURETA (Railing — polilinha multi-trecho)
      if (activeTool === 'railing') {
        setRailingPoints((prev) => [...prev, { ...clickPoint }]);
        return;
      }

      // 5D. BLOCO / FAMÍLIA 2D/3D (Block — 1 clique com rotação no Espaço)
      if (activeTool === 'block') {
        const cat = getBlockCatalogItem(defaults.block.blockType);
        const newBlk: BlockElement = {
          id: `blk-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          type: 'block',
          blockType: cat.kind,
          position: { ...clickPoint },
          rotation: defaults.block.rotation,
          width: cat.width,
          depth: cat.depth,
          height: cat.height,
          elevationOffset: cat.defaultElevationOffset ?? 0,
          label: cat.shortTag,
          levelId: activeLevelId,
        };
        bimStore.addBlock(newBlk);
        return;
      }

      // 5E. COTA DE NÍVEL (Spot Elevation NBR — lê automaticamente a cota do piso ou nível)
      if (activeTool === 'spotElevation') {
        const curLvl = levels.find((l) => l.id === activeLevelId);
        const baseE = curLvl?.elevation ?? 0;
        const underFloor = levelFloors.find((fl) => isPointInsidePolygon(clickPoint, fl.polygon));
        const elev = Number((baseE + (underFloor?.elevationOffset || 0)).toFixed(2));
        const newSpot: SpotElevationElement = {
          id: `spot-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          type: 'spotElevation',
          position: { ...clickPoint },
          elevation: elev,
          autoCompute: true,
          levelId: activeLevelId,
        };
        bimStore.addSpotElevation(newSpot);
        return;
      }

      // 5F. TEXTO / NOTA LIVRE (Text Note — 1 clique)
      if (activeTool === 'textNote') {
        const newText: TextNoteElement = {
          id: `txt-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          type: 'textNote',
          position: { ...clickPoint },
          text: defaults.textNote.text || 'NOTA TÉCNICA',
          fontSize: defaults.textNote.fontSize || 12,
          color: defaults.textNote.color || '#f8fafc',
          levelId: activeLevelId,
        };
        bimStore.addTextNote(newText);
        bimStore.setSelectedElementIds([newText.id]);
        return;
      }

      // 5G. LINHA DE DETALHE 2D (Detail Line — 2 cliques)
      if (activeTool === 'detailLine') {
        if (!drawingStart) {
          setDrawingStart(clickPoint);
        } else {
          if (distance(drawingStart, clickPoint) > 0.05) {
            const newLine: DetailLineElement = {
              id: `dl-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'detailLine',
              start: { ...drawingStart },
              end: { ...clickPoint },
              lineStyle: defaults.detailLine.lineStyle,
              color: defaults.detailLine.color,
              lineWidth: defaults.detailLine.lineWidth,
              levelId: activeLevelId,
            };
            bimStore.addDetailLine(newLine);
          }
          setDrawingStart(null);
        }
        return;
      }

      // 5H. REGIÃO PREENCHIDA / HACHURA 2D (Filled Region — retângulo ou polígono)
      if (activeTool === 'filledRegion') {
        if (drawMode === 'rectangle') {
          if (!drawingStart) {
            setDrawingStart(clickPoint);
          } else {
            const x1 = drawingStart.x;
            const y1 = drawingStart.y;
            const x2 = clickPoint.x;
            const y2 = clickPoint.y;
            if (Math.abs(x2 - x1) > 0.1 && Math.abs(y2 - y1) > 0.1) {
              const newFr: FilledRegionElement = {
                id: `fr-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
                type: 'filledRegion',
                polygon: [
                  { x: x1, y: y1 },
                  { x: x2, y: y1 },
                  { x: x2, y: y2 },
                  { x: x1, y: y2 },
                ],
                pattern: defaults.filledRegion.pattern,
                spacing: defaults.filledRegion.spacing,
                color: defaults.filledRegion.color,
                opacity: 0.48,
                levelId: activeLevelId,
              };
              bimStore.addFilledRegion(newFr);
            }
            setDrawingStart(null);
          }
        } else {
          if (polygonPoints.length >= 2 && distance(clickPoint, polygonPoints[0]) < 0.3) {
            const newFr: FilledRegionElement = {
              id: `fr-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'filledRegion',
              polygon: [...polygonPoints],
              pattern: defaults.filledRegion.pattern,
              spacing: defaults.filledRegion.spacing,
              color: defaults.filledRegion.color,
              opacity: 0.48,
              levelId: activeLevelId,
            };
            bimStore.addFilledRegion(newFr);
            setPolygonPoints([]);
          } else {
            setPolygonPoints((prev) => [...prev, clickPoint]);
          }
        }
        return;
      }

      // 5J. TERRENO / LOTE (SiteBoundary — retângulo ou polígono)
      if (activeTool === 'siteBoundary') {
        if (drawMode === 'rectangle') {
          if (!drawingStart) {
            setDrawingStart(clickPoint);
          } else {
            const x1 = drawingStart.x;
            const y1 = drawingStart.y;
            const x2 = clickPoint.x;
            const y2 = clickPoint.y;
            if (Math.abs(x2 - x1) > 0.5 && Math.abs(y2 - y1) > 0.5) {
              const newSb: SiteBoundaryElement = {
                id: `site-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
                type: 'siteBoundary',
                polygon: [
                  { x: Math.min(x1, x2), y: Math.min(y1, y2) },
                  { x: Math.max(x1, x2), y: Math.min(y1, y2) },
                  { x: Math.max(x1, x2), y: Math.max(y1, y2) },
                  { x: Math.min(x1, x2), y: Math.max(y1, y2) },
                ],
                streetName: defaults.siteBoundary.streetName,
                streetSide: defaults.siteBoundary.streetSide,
                leftNeighbor: defaults.siteBoundary.leftNeighbor,
                rightNeighbor: defaults.siteBoundary.rightNeighbor,
                levelId: activeLevelId,
              };
              bimStore.addSiteBoundary(newSb);
            }
            setDrawingStart(null);
          }
        } else {
          if (polygonPoints.length >= 2 && distance(clickPoint, polygonPoints[0]) < 0.35) {
            const newSb: SiteBoundaryElement = {
              id: `site-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'siteBoundary',
              polygon: [...polygonPoints],
              streetName: defaults.siteBoundary.streetName,
              streetSide: defaults.siteBoundary.streetSide,
              leftNeighbor: defaults.siteBoundary.leftNeighbor,
              rightNeighbor: defaults.siteBoundary.rightNeighbor,
              levelId: activeLevelId,
            };
            bimStore.addSiteBoundary(newSb);
            setPolygonPoints([]);
          } else {
            setPolygonPoints((prev) => [...prev, clickPoint]);
          }
        }
        return;
      }

      // 5I. SETA DE NORTE (North Arrow — 1 clique com rotação no Espaço)
      if (activeTool === 'northArrow') {
        const newNa: NorthArrowElement = {
          id: `north-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          type: 'northArrow',
          position: { ...clickPoint },
          rotation: northRotation,
          scale: 1,
          levelId: activeLevelId,
        };
        bimStore.addNorthArrow(newNa);
        return;
      }

      // 6. ESCADA PARAMÉTRICA REAL (Stair — Reta, L ou U com altura real do pavimento)
      if (activeTool === 'stair') {
        if (!drawingStart) {
          setDrawingStart(clickPoint);
        } else {
          if (distance(drawingStart, clickPoint) > 0.25) {
            const stDef = defaults.stair;
            const draft: StairElement = {
              id: `stair-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'stair',
              start: { ...drawingStart },
              end: { ...clickPoint },
              width: stDef.width,
              riserHeight: stDef.riserHeight,
              treadDepth: stDef.treadDepth,
              stepsCount: 16,
              layout: stDef.layout,
              turnDirection: stDef.turnDirection,
              totalRise: stDef.totalRise,
              hasRailing: stDef.hasRailing,
              levelId: activeLevelId,
            };
            const computed = computeStairGeometry(draft, levels);
            draft.stepsCount = computed.stepsCount;
            draft.riserHeight = computed.actualRiser;
            bimStore.addStair(draft);
          }
          setDrawingStart(null);
        }
        return;
      }

      // 7. AMBIENTE (Room — Detecção Planar Real para Retângulos, L, U, Separadores e Pilares no Nível Ativo)
      if (activeTool === 'room') {
        const detected = detectClosedRoomPlanar(rawWorld, levelWalls, levelSeparators, levelColumns);
        if (detected && detected.polygon.length >= 3) {
          const defaultNames = ['Sala de Estar', 'Cozinha', 'Quarto 01', 'Quarto 02', 'Banheiro', 'Varanda'];
          const chosenName = defaultNames[levelRooms.length % defaultNames.length];
          const newRoom: RoomElement = {
            id: `room-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'room',
            name: chosenName,
            polygon: detected.polygon,
            areaM2: detected.areaM2,
            levelId: activeLevelId,
          };
          bimStore.addRoom(newRoom);
        }
        return;
      }

      // 8. SEPARADOR DE AMBIENTE (Room Separator)
      if (activeTool === 'roomSeparator') {
        if (drawMode === 'rectangle') {
          if (!drawingStart) {
            setDrawingStart(clickPoint);
          } else {
            const x1 = drawingStart.x;
            const y1 = drawingStart.y;
            const x2 = clickPoint.x;
            const y2 = clickPoint.y;
            if (Math.abs(x2 - x1) > 0.1 && Math.abs(y2 - y1) > 0.1) {
              const lvl = activeLevelId;
              const sep1: RoomSeparatorElement = { id: `sep-${Date.now()}-1`, type: 'roomSeparator', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, levelId: lvl };
              const sep2: RoomSeparatorElement = { id: `sep-${Date.now()}-2`, type: 'roomSeparator', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, levelId: lvl };
              const sep3: RoomSeparatorElement = { id: `sep-${Date.now()}-3`, type: 'roomSeparator', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, levelId: lvl };
              const sep4: RoomSeparatorElement = { id: `sep-${Date.now()}-4`, type: 'roomSeparator', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, levelId: lvl };
              bimStore.addRoomSeparator(sep1);
              bimStore.addRoomSeparator(sep2);
              bimStore.addRoomSeparator(sep3);
              bimStore.addRoomSeparator(sep4);
            }
            setDrawingStart(null);
          }
        } else {
          // Linha individual
          if (!drawingStart) {
            setDrawingStart(clickPoint);
          } else {
            const newSep: RoomSeparatorElement = {
              id: `sep-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
              type: 'roomSeparator',
              start: { ...drawingStart },
              end: { ...clickPoint },
              levelId: activeLevelId,
            };
            bimStore.addRoomSeparator(newSep);
            setDrawingStart(null);
          }
        }
        return;
      }

      // 9. COTA ALINHADA ASSOCIATIVA + CADEIA CONTÍNUA (Dimension - Atalho DI estilo Revit)
      if (activeTool === 'dimension') {
        const clickedRef = captureDimensionReference(clickPoint, currentSnapped, levelWalls);
        const isWallSnap = currentSnapped.type !== 'grid' && Boolean(clickedRef);

        if (dimChain.length === 0) {
          setDimChain([{ point: { ...clickPoint }, ref: clickedRef }]);
        } else if (dimChain.length === 1) {
          if (distance(dimChain[0].point, clickPoint) > 0.05) {
            // Se ambas as referências são em paredes paralelas diferentes, alinha p2 perpendicularmente a p1
            let p2Aligned = { ...clickPoint };
            const r0 = dimChain[0].ref;
            if (r0 && clickedRef && r0.wallId !== clickedRef.wallId) {
              const w0 = levelWalls.find((w) => w.id === r0.wallId);
              const w1 = levelWalls.find((w) => w.id === clickedRef.wallId);
              if (w0 && w1) {
                const l0 = Math.hypot(w0.end.x - w0.start.x, w0.end.y - w0.start.y) || 1;
                const l1 = Math.hypot(w1.end.x - w1.start.x, w1.end.y - w1.start.y) || 1;
                const u0x = (w0.end.x - w0.start.x) / l0;
                const u0y = (w0.end.y - w0.start.y) / l0;
                const u1x = (w1.end.x - w1.start.x) / l1;
                const u1y = (w1.end.y - w1.start.y) / l1;
                if (Math.abs(u0x * u1x + u0y * u1y) >= 0.985) {
                  const n0x = -u0y;
                  const n0y = u0x;
                  const perp =
                    (clickPoint.x - dimChain[0].point.x) * n0x +
                    (clickPoint.y - dimChain[0].point.y) * n0y;
                  if (Math.abs(perp) > 0.05) {
                    p2Aligned = {
                      x: dimChain[0].point.x + n0x * perp,
                      y: dimChain[0].point.y + n0y * perp,
                    };
                  }
                }
              }
            }
            setDimChain((prev) => [...prev, { point: p2Aligned, ref: clickedRef }]);
          }
        } else {
          // Já temos 2+ pontos na cadeia: verifica se clicou em uma nova parede ao longo do eixo para encadear
          const p0 = dimChain[0].point;
          const p1 = dimChain[1].point;
          const axisDx = p1.x - p0.x;
          const axisDy = p1.y - p0.y;
          const axisLen = Math.hypot(axisDx, axisDy) || 1;
          const ux = axisDx / axisLen;
          const uy = axisDy / axisLen;

          const clickProj = (clickPoint.x - p0.x) * ux + (clickPoint.y - p0.y) * uy;
          const alreadyHasCoord = dimChain.some((item) => {
            const itemProj = (item.point.x - p0.x) * ux + (item.point.y - p0.y) * uy;
            return Math.abs(itemProj - clickProj) <= 0.08;
          });

          if (isWallSnap && !alreadyHasCoord) {
            const alignedPt: Point2D = {
              x: p0.x + ux * clickProj,
              y: p0.y + uy * clickProj,
            };
            setDimChain((prev) => [...prev, { point: alignedPt, ref: clickedRef }]);
          } else {
            // Clicou no vazio (ou na mesma linha para confirmar): fixa toda a cadeia alinhada!
            commitDimChain(dimChain, clickPoint);
          }
        }
        return;
      }

      // 10. LINHA DE CORTE (Section em 3 Cliques: P1 -> P2 -> Sentido/Profundidade)
      if (activeTool === 'section') {
        if (!secP1) {
          // 1º Clique: Ponto inicial
          setSecP1(clickPoint);
        } else if (!secP2) {
          // 2º Clique: Ponto final da linha de corte
          const len = distance(secP1, clickPoint);
          if (len > 0.25) {
            setSecP2(clickPoint);
          }
        } else {
          // 3º Clique: Direção de visão e profundidade conforme posição do cursor
          const sDx = secP2.x - secP1.x;
          const sDy = secP2.y - secP1.y;
          const sLen = Math.sqrt(sDx * sDx + sDy * sDy) || 1;
          const nx = -sDy / sLen;
          const ny = sDx / sLen;

          const vx = clickPoint.x - secP1.x;
          const vy = clickPoint.y - secP1.y;
          const side = vx * nx + vy * ny;
          const direction: 1 | -1 = side >= 0 ? 1 : -1;
          const farDepth = Math.max(0.6, Math.abs(side));

          const letter = String.fromCharCode(65 + elements.sections.length);
          const newSec: SectionElement = {
            id: `sec-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'section',
            start: { ...secP1 },
            end: { ...secP2 },
            name: `Corte ${letter}-${letter}`,
            farClipDepth: farDepth,
            direction,
            levelId: activeLevelId,
          };

          bimStore.addSection(newSec);
          setSecP1(null);
          setSecP2(null);
          bimStore.setActiveSectionId(newSec.id);
          bimStore.setActiveView('section');
        }
        return;
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const screenPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    mousePosScreenRef.current = screenPos;

    // Pan ativo (travado estritamente dentro dos limites do grid 300m x 300m)
    if (isPanningRef.current) {
      const dx = (e.clientX - startPanMouseRef.current.x) / zoomRef.current;
      const dy = (e.clientY - startPanMouseRef.current.y) / zoomRef.current;

      panRef.current.x -= dx;
      panRef.current.y += dy;
      startPanMouseRef.current = { x: e.clientX, y: e.clientY };

      if (clampPan) clampPan();
      triggerRender();
      return;
    }

    const rawWorld = screenToWorld(e.clientX, e.clientY);
    rawWorldMouseRef.current = rawWorld;

    // Arraste interativo de vértice ou aresta no Modo Croqui (Editar Limite / Caminho)
    if (sketchDragRef.current && sketchEdit) {
      const sd = sketchDragRef.current;
      if (sd.mode === 'vertex') {
        const snap = computeSnap(rawWorld, null, levelWalls, snapConfig, zoomRef.current, levelColumns, levelDoors, levelWindows);
        const target = snap?.point || rawWorld;
        const nextPts = sd.origPoints.map((p, idx) => (idx === sd.index ? { ...target } : { ...p }));
        bimStore.updateSketchPoints(nextPts, sd.index);
        if (snap) setCurrentSnapped(snap);
      } else {
        const snap = computeSnap(rawWorld, null, levelWalls, snapConfig, zoomRef.current, levelColumns, levelDoors, levelWindows);
        const cur = snap?.point || rawWorld;
        const delta = { x: cur.x - sd.startWorld.x, y: cur.y - sd.startWorld.y };
        const nextPts = dragPolygonEdge(sd.origPoints, sd.index, delta, sketchEdit.closed);
        bimStore.updateSketchPoints(nextPts);
      }
      triggerRender();
      return;
    }

    // Hover sobre alças/arestas do Modo Croqui
    if (sketchEdit && !sketchEdit.redrawMode) {
      const skHit = hitTestSketchControl(screenPos, sketchEdit);
      const prevSk = sketchHoverRef.current;
      sketchHoverRef.current = skHit;
      const nextCursor = skHit ? skHit.kind : 'none';
      if (nextCursor !== sketchHoverCursor) setSketchHoverCursor(nextCursor);
      if (skHit?.kind !== prevSk?.kind || skHit?.index !== prevSk?.index) {
        triggerRender();
      }
    } else if (sketchHoverRef.current) {
      sketchHoverRef.current = null;
      if (sketchHoverCursor !== 'none') setSketchHoverCursor('none');
    }

    // Previews ao vivo das ferramentas Geometria 9B (TR / SL / OF / AL) precisam redesenhar no movimento do mouse
    if (
      activeTool === 'trimExtend' ||
      activeTool === 'split' ||
      activeTool === 'offset' ||
      activeTool === 'align' ||
      activeTool === 'array'
    ) {
      triggerRender();
    }

    // Atualização de Marquee Box Selection
    if (marqueeBoxRef.current) {
      marqueeBoxRef.current = { start: marqueeBoxRef.current.start, current: rawWorld };
      setMarqueeBox({ ...marqueeBoxRef.current });
      triggerRender();
      return;
    }

    // Atualização de Ação de Arrasto (Move / Stretch / Slide)
    if (cropDragRef.current) {
      const cd = cropDragRef.current;
      const minSpan = 1.0;
      const nextBox: CropBox2D = { ...cd.currentBox };
      if (cd.edge === 'left') nextBox.minX = Math.min(nextBox.maxX - minSpan, rawWorld.x);
      else if (cd.edge === 'right') nextBox.maxX = Math.max(nextBox.minX + minSpan, rawWorld.x);
      else if (cd.edge === 'top') nextBox.maxY = Math.max(nextBox.minY + minSpan, rawWorld.y);
      else if (cd.edge === 'bottom') nextBox.minY = Math.min(nextBox.maxY - minSpan, rawWorld.y);
      const norm = normalizeCropBox(nextBox, minSpan);
      cropDragRef.current = { edge: cd.edge, currentBox: norm };
      bimStore.updateViewSettings('plan', activeLevelId, { cropBox: norm }, false);
      triggerRender();
      return;
    }

    if (dragActionRef.current) {
      let targetWorld = rawWorld;
      let guideAxis: { start: Point2D; end: Point2D; label: string } | undefined;

      if (dragActionRef.current.mode === 'move') {
        const rawDelta = {
          x: rawWorld.x - dragActionRef.current.startWorld.x,
          y: rawWorld.y - dragActionRef.current.startWorld.y,
        };
        const snapRes = snapMovementVector(
          rawDelta,
          dragActionRef.current.startWorld,
          state.selectedElementIds,
          levelWalls,
          zoomRef.current,
          e.shiftKey,
          snapConfig.orthoMode
        );
        targetWorld = {
          x: dragActionRef.current.startWorld.x + snapRes.delta.x,
          y: dragActionRef.current.startWorld.y + snapRes.delta.y,
        };
        guideAxis = snapRes.guideAxis;
      } else if (dragActionRef.current.mode === 'stretch_wall_grip') {
        const snap = computeSnap(rawWorld, null, levelWalls, snapConfig, zoomRef.current, levelColumns, levelDoors, levelWindows);
        if (snap) targetWorld = snap.point;
      }

      dragActionRef.current = {
        ...dragActionRef.current,
        currentWorld: targetWorld,
        disjoin: e.altKey || isAltPressedRef.current,
        guideAxis,
      };
      setDragAction({ ...dragActionRef.current });
      triggerRender();
      return;
    }

    // Hover sobre as 4 alças azuis da Região de Recorte (Crop Region)
    if (planViewCfg.cropVisible && planViewCfg.cropBox) {
      const handles = getPlanCropHandlesScreen(planViewCfg.cropBox);
      let foundEdge: 'left' | 'right' | 'top' | 'bottom' | null = null;
      for (const h of handles) {
        if (Math.hypot(screenPos.x - h.pt.x, screenPos.y - h.pt.y) <= 11) {
          foundEdge = h.edge;
          break;
        }
      }
      if (foundEdge !== hoveredCropEdge) {
        setHoveredCropEdge(foundEdge);
        triggerRender();
      }
    } else if (hoveredCropEdge !== null) {
      setHoveredCropEdge(null);
    }

    // Hover sobre controles interativos de Cotas Temporárias no modo Selecionar
    if (activeTool === 'select') {
      let foundHover: TempDimHitBox | null = null;
      for (const hb of tempDimHitBoxesRef.current) {
        if (
          screenPos.x >= hb.x &&
          screenPos.x <= hb.x + hb.w &&
          screenPos.y >= hb.y &&
          screenPos.y <= hb.y + hb.h
        ) {
          foundHover = hb;
          break;
        }
      }
      const prevHover = hoveredTempControlRef.current;
      hoveredTempControlRef.current = foundHover;
      if (
        Boolean(foundHover) !== Boolean(prevHover) ||
        foundHover?.controlKey !== prevHover?.controlKey
      ) {
        setIsHoveringTempControl(Boolean(foundHover));
        triggerRender();
      }
    } else if (hoveredTempControlRef.current) {
      hoveredTempControlRef.current = null;
      setIsHoveringTempControl(false);
    }

    // Pré-destaque Hover + fila de candidatos Tab (estilo Autodesk Revit)
    const canHoverInspect =
      !sketchEdit &&
      (activeTool === 'select' ||
        activeTool === 'matchProperties' ||
        activeTool === 'align' ||
        ((activeTool === 'move' ||
          activeTool === 'copy' ||
          activeTool === 'rotate' ||
          activeTool === 'mirror' ||
          activeTool === 'array') &&
          state.selectedElementIds.length === 0));
    if (canHoverInspect && !hoveredTempControlRef.current) {
      const nextCandidates = collectPlanHitCandidates(rawWorld, screenPos, buildPlanHitContext());
      const prevCandidates = hoveredCandidatesRef.current;
      const sameStack =
        prevCandidates.length === nextCandidates.length &&
        prevCandidates.every((c, idx) => c.key === nextCandidates[idx].key);
      hoveredCandidatesRef.current = nextCandidates;
      if (!sameStack) {
        hoveredTabIndexRef.current = 0;
        const first = nextCandidates[0];
        const nextKind: 'none' | 'element' | 'tag' = !first
          ? 'none'
          : first.kind === 'element'
            ? 'element'
            : 'tag';
        if (nextKind !== hoveredCursorKind) {
          setHoveredCursorKind(nextKind);
        }
        triggerRender();
      }
    } else if (hoveredCandidatesRef.current.length > 0) {
      hoveredCandidatesRef.current = [];
      hoveredTabIndexRef.current = 0;
      if (hoveredCursorKind !== 'none') setHoveredCursorKind('none');
      triggerRender();
    }

    const snap = computeSnap(rawWorld, drawingStart, levelWalls, snapConfig, zoomRef.current, levelColumns, levelDoors, levelWindows);
    setCurrentSnapped(snap);

    if (onCursorMove) {
      onCursorMove(snap.point);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (sketchDragRef.current) {
      sketchDragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      triggerRender();
      return;
    }

    if (cropDragRef.current) {
      const finalBox = cropDragRef.current.currentBox;
      cropDragRef.current = null;
      bimStore.updateViewSettings('plan', activeLevelId, { cropBox: finalBox }, true);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      triggerRender();
      return;
    }

    if (isPanningRef.current) {
      isPanningRef.current = false;
      setIsPanning(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}

      // Clique curto com botão direito (< 5px): abre Menu de Contexto estilo Revit!
      if (e.button === 2 && rightClickStartRef.current) {
        const movePx = Math.hypot(
          e.clientX - rightClickStartRef.current.x,
          e.clientY - rightClickStartRef.current.y
        );
        rightClickStartRef.current = null;
        if (movePx < 5) {
          // No Modo Croqui, clique direito sobre um vértice remove esse vértice imediatamente
          if (sketchEdit && !sketchEdit.redrawMode) {
            const rect = e.currentTarget.getBoundingClientRect();
            const sc = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            const skHit = hitTestSketchControl(sc, sketchEdit);
            if (skHit?.kind === 'vertex') {
              const nextPts = removePolygonVertex(sketchEdit.points, skHit.index, sketchEdit.closed);
              if (nextPts) {
                bimStore.updateSketchPoints(nextPts, null);
              }
            }
            return;
          }

          const wPos = screenToWorld(e.clientX, e.clientY);
          const hitId = hitTestElementAtPoint(wPos);
          let menuTargets: string[] = [];
          if (hitId) {
            if (state.selectedElementIds.includes(hitId)) {
              menuTargets = [...state.selectedElementIds];
            } else {
              bimStore.setSelectedElementIds([hitId]);
              menuTargets = [hitId];
            }
          } else if (state.selectedElementIds.length > 0) {
            menuTargets = [...state.selectedElementIds];
          }
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            worldPos: wPos,
            targetIds: menuTargets,
          });
          return;
        }
      }
      rightClickStartRef.current = null;
    }

    // Finalização de Caixa de Seleção Marquee (Revit Window / Crossing)
    if (marqueeBoxRef.current) {
      const box = marqueeBoxRef.current;
      const minX = Math.min(box.start.x, box.current.x);
      const maxX = Math.max(box.start.x, box.current.x);
      const minY = Math.min(box.start.y, box.current.y);
      const maxY = Math.max(box.start.y, box.current.y);

      if (maxX - minX > 0.05 || maxY - minY > 0.05) {
        const isCrossing = box.current.x < box.start.x;
        const hitIds: string[] = [];

        // 1. Paredes (nível ativo)
        levelWalls.forEach((wall) => {
          if (isCrossing) {
            if (
              lineSegmentIntersectsBox(wall.start, wall.end, minX, maxX, minY, maxY) ||
              (isPointInBox(wall.start, minX, maxX, minY, maxY) && isPointInBox(wall.end, minX, maxX, minY, maxY))
            ) {
              hitIds.push(wall.id);
            }
          } else {
            if (isPointInBox(wall.start, minX, maxX, minY, maxY) && isPointInBox(wall.end, minX, maxX, minY, maxY)) {
              hitIds.push(wall.id);
            }
          }
        });

        // 2. Portas (nível ativo)
        levelDoors.forEach((door) => {
          const host = levelWalls.find((w) => w.id === door.wallId);
          if (!host) return;
          const cx = host.start.x + (host.end.x - host.start.x) * door.offsetRatio;
          const cy = host.start.y + (host.end.y - host.start.y) * door.offsetRatio;
          if (isPointInBox({ x: cx, y: cy }, minX, maxX, minY, maxY)) {
            hitIds.push(door.id);
          }
        });

        // 3. Janelas (nível ativo)
        levelWindows.forEach((win) => {
          const host = levelWalls.find((w) => w.id === win.wallId);
          if (!host) return;
          const cx = host.start.x + (host.end.x - host.start.x) * win.offsetRatio;
          const cy = host.start.y + (host.end.y - host.start.y) * win.offsetRatio;
          if (isPointInBox({ x: cx, y: cy }, minX, maxX, minY, maxY)) {
            hitIds.push(win.id);
          }
        });

        // 3B. Pilares, Blocos, Cotas de Nível, Textos, Norte, Linhas Detalhe e Hachuras (nível ativo)
        levelColumns.forEach((col) => {
          if (isPointInBox(col.position, minX, maxX, minY, maxY)) hitIds.push(col.id);
        });
        levelBlocks.forEach((blk) => {
          if (isPointInBox(blk.position, minX, maxX, minY, maxY)) hitIds.push(blk.id);
        });
        levelSpotElevations.forEach((sp) => {
          if (isPointInBox(sp.position, minX, maxX, minY, maxY)) hitIds.push(sp.id);
        });
        levelTextNotes.forEach((tn) => {
          if (isPointInBox(tn.position, minX, maxX, minY, maxY)) hitIds.push(tn.id);
        });
        levelNorthArrows.forEach((na) => {
          if (isPointInBox(na.position, minX, maxX, minY, maxY)) hitIds.push(na.id);
        });
        levelDetailLines.forEach((dl) => {
          if (isCrossing) {
            if (lineSegmentIntersectsBox(dl.start, dl.end, minX, maxX, minY, maxY)) hitIds.push(dl.id);
          } else if (isPointInBox(dl.start, minX, maxX, minY, maxY) && isPointInBox(dl.end, minX, maxX, minY, maxY)) {
            hitIds.push(dl.id);
          }
        });
        levelFilledRegions.forEach((fr) => {
          if (isCrossing) {
            if (polygonIntersectsBox(fr.polygon, minX, maxX, minY, maxY)) hitIds.push(fr.id);
          } else if (fr.polygon.every((pt) => isPointInBox(pt, minX, maxX, minY, maxY))) {
            hitIds.push(fr.id);
          }
        });
        allSiteBoundaries.forEach((sb) => {
          if (isCrossing) {
            if (polygonIntersectsBox(sb.polygon, minX, maxX, minY, maxY)) hitIds.push(sb.id);
          } else if (sb.polygon.every((pt) => isPointInBox(pt, minX, maxX, minY, maxY))) {
            hitIds.push(sb.id);
          }
        });

        // 3C. Guarda-corpos (nível ativo)
        levelRailings.forEach((rl) => {
          if (rl.points.length < 2) return;
          if (isCrossing) {
            let hit = false;
            for (let i = 0; i < rl.points.length - 1; i++) {
              if (lineSegmentIntersectsBox(rl.points[i], rl.points[i + 1], minX, maxX, minY, maxY)) {
                hit = true;
                break;
              }
            }
            if (hit) hitIds.push(rl.id);
          } else if (rl.points.every((pt) => isPointInBox(pt, minX, maxX, minY, maxY))) {
            hitIds.push(rl.id);
          }
        });

        // 4. Separadores de Ambiente (nível ativo)
        levelSeparators.forEach((sep) => {
          if (isCrossing) {
            if (
              lineSegmentIntersectsBox(sep.start, sep.end, minX, maxX, minY, maxY) ||
              (isPointInBox(sep.start, minX, maxX, minY, maxY) && isPointInBox(sep.end, minX, maxX, minY, maxY))
            ) {
              hitIds.push(sep.id);
            }
          } else {
            if (isPointInBox(sep.start, minX, maxX, minY, maxY) && isPointInBox(sep.end, minX, maxX, minY, maxY)) {
              hitIds.push(sep.id);
            }
          }
        });

        // 5. Pisos (nível ativo)
        levelFloors.forEach((fl) => {
          if (isCrossing) {
            if (polygonIntersectsBox(fl.polygon, minX, maxX, minY, maxY)) {
              hitIds.push(fl.id);
            }
          } else {
            if (fl.polygon.every((p) => isPointInBox(p, minX, maxX, minY, maxY))) {
              hitIds.push(fl.id);
            }
          }
        });

        // 6. Telhados (nível ativo)
        levelRoofs.forEach((rf) => {
          if (isCrossing) {
            if (polygonIntersectsBox(rf.polygon, minX, maxX, minY, maxY)) {
              hitIds.push(rf.id);
            }
          } else {
            if (rf.polygon.every((p) => isPointInBox(p, minX, maxX, minY, maxY))) {
              hitIds.push(rf.id);
            }
          }
        });

        // 7. Ambientes (nível ativo)
        levelRooms.forEach((rm) => {
          if (isCrossing) {
            if (polygonIntersectsBox(rm.polygon, minX, maxX, minY, maxY)) {
              hitIds.push(rm.id);
            }
          } else {
            if (rm.polygon.every((p) => isPointInBox(p, minX, maxX, minY, maxY))) {
              hitIds.push(rm.id);
            }
          }
        });

        // 8. Escadas (nível ativo)
        levelStairs.forEach((st) => {
          const geom = computeStairGeometry(st, levels);
          const poly = geom.boundingPolygon;
          if (poly.length >= 3) {
            if (isCrossing) {
              if (polygonIntersectsBox(poly, minX, maxX, minY, maxY)) hitIds.push(st.id);
            } else if (poly.every((pt) => isPointInBox(pt, minX, maxX, minY, maxY))) {
              hitIds.push(st.id);
            }
          }
        });

        // 9. Cotas (nível ativo)
        levelDimensions.forEach((dim) => {
          if (isCrossing) {
            if (
              lineSegmentIntersectsBox(dim.start, dim.end, minX, maxX, minY, maxY) ||
              (isPointInBox(dim.start, minX, maxX, minY, maxY) && isPointInBox(dim.end, minX, maxX, minY, maxY))
            ) {
              hitIds.push(dim.id);
            }
          } else {
            if (isPointInBox(dim.start, minX, maxX, minY, maxY) && isPointInBox(dim.end, minX, maxX, minY, maxY)) {
              hitIds.push(dim.id);
            }
          }
        });

        // 10. Cortes
        elements.sections.forEach((sec) => {
          if (isCrossing) {
            if (
              lineSegmentIntersectsBox(sec.start, sec.end, minX, maxX, minY, maxY) ||
              (isPointInBox(sec.start, minX, maxX, minY, maxY) && isPointInBox(sec.end, minX, maxX, minY, maxY))
            ) {
              hitIds.push(sec.id);
            }
          } else {
            if (isPointInBox(sec.start, minX, maxX, minY, maxY) && isPointInBox(sec.end, minX, maxX, minY, maxY)) {
              hitIds.push(sec.id);
            }
          }
        });

        if (e.shiftKey) {
          const hitSet = new Set(hitIds);
          bimStore.setSelectedElementIds(state.selectedElementIds.filter((id) => !hitSet.has(id)));
        } else if (e.ctrlKey) {
          const combined = Array.from(new Set([...state.selectedElementIds, ...hitIds]));
          bimStore.setSelectedElementIds(combined);
        } else {
          bimStore.setSelectedElementIds(hitIds);
        }
      }

      marqueeBoxRef.current = null;
      setMarqueeBox(null);
      triggerRender();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      return;
    }

    // Finalização de Ação de Arrasto (Move / Stretch / Slide)
    if (dragActionRef.current) {
      const action = dragActionRef.current;
      const dx = action.currentWorld.x - action.startWorld.x;
      const dy = action.currentWorld.y - action.startWorld.y;
      const moveDist = Math.hypot(dx, dy);

      if (action.mode === 'drag_opening_tag' && action.targetId && action.apertureType) {
        if (moveDist > 0.01) {
          const base = action.initialTagOffset ?? { x: 0, y: 0 };
          bimStore.updateElements([action.targetId], action.apertureType, {
            tagOffset: {
              x: Number((base.x + dx).toFixed(4)),
              y: Number((base.y + dy).toFixed(4)),
            },
          });
        }
      } else if (action.mode === 'drag_room_label' && action.targetId) {
        if (moveDist > 0.01) {
          const base = action.initialTagOffset ?? { x: 0, y: 0 };
          bimStore.updateElements([action.targetId], 'room', {
            labelOffset: {
              x: Number((base.x + dx).toFixed(4)),
              y: Number((base.y + dy).toFixed(4)),
            },
          });
        }
      } else if (moveDist > 0.04) {
        if (action.mode === 'move') {
          bimStore.moveElements(
            state.selectedElementIds,
            { x: dx, y: dy },
            e.altKey || isAltPressedRef.current || action.disjoin
          );
        } else if (action.mode === 'stretch_wall_grip' && action.wallId && action.gripPoint) {
          bimStore.updateWallEndpoint(action.wallId, action.gripPoint, action.currentWorld);
        } else if (action.mode === 'slide_aperture' && action.targetId && action.apertureType) {
          bimStore.slideDoorOrWindow(action.targetId, action.apertureType, action.currentWorld);
        }
      }

      dragActionRef.current = null;
      setDragAction(null);
      triggerRender();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      return;
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (sketchEdit || activeTool !== 'select') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sc = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const wPos = screenToWorld(e.clientX, e.clientY);
    const hitId = hitTestElementAtPoint(wPos, sc);
    if (hitId) {
      bimStore.startSketchEdit(hitId);
    }
  };

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'auto' }}>
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          cursor: isPanning
            ? 'grabbing'
            : sketchDragRef.current
            ? 'grabbing'
            : sketchEdit
            ? sketchEdit.redrawMode
              ? 'crosshair'
              : sketchHoverCursor === 'vertex'
              ? 'move'
              : sketchHoverCursor === 'midpoint'
              ? 'copy'
              : sketchHoverCursor === 'edge'
              ? 'grab'
              : 'default'
            : cropDragRef.current
            ? cropDragRef.current.edge === 'left' || cropDragRef.current.edge === 'right'
              ? 'ew-resize'
              : 'ns-resize'
            : hoveredCropEdge === 'left' || hoveredCropEdge === 'right'
            ? 'ew-resize'
            : hoveredCropEdge === 'top' || hoveredCropEdge === 'bottom'
            ? 'ns-resize'
            : dragAction
            ? 'grabbing'
            : isHoveringTempControl
            ? 'pointer'
            : hoveredCursorKind === 'tag'
            ? 'grab'
            : hoveredCursorKind === 'element'
            ? 'pointer'
            : activeTool === 'select'
            ? 'default'
            : 'crosshair',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onPointerLeave={() => {
          if (hoveredCandidatesRef.current.length > 0) {
            hoveredCandidatesRef.current = [];
            hoveredTabIndexRef.current = 0;
            setHoveredCursorKind('none');
            triggerRender();
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
        onAuxClick={(e) => e.preventDefault()}
      />

      {/* Input Inline Flutuante de Edição Direta de Cota Temporária (Estilo Revit) */}
      {editingTempDim && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: editingTempDim.screenPos.x,
            top: editingTempDim.screenPos.y,
            transform: 'translate(-50%, -50%)',
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            background: 'rgba(15, 23, 42, 0.98)',
            border: '1.5px solid #38bdf8',
            borderRadius: 6,
            padding: '2px 6px',
            boxShadow: '0 4px 16px rgba(0, 0, 0, 0.55)',
          }}
        >
          <input
            type="text"
            autoFocus
            value={editingTempDim.value}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) =>
              setEditingTempDim((prev) => (prev ? { ...prev, value: e.target.value } : null))
            }
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                if (editingTempDim.drivingDim) {
                  applyDrivingDimensionEdit(editingTempDim.drivingDim, editingTempDim.value);
                } else if (editingTempDim.dim) {
                  applyTempDimensionEdit(editingTempDim.dim, editingTempDim.value);
                }
                setEditingTempDim(null);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditingTempDim(null);
              }
            }}
            onBlur={() => setEditingTempDim(null)}
            style={{
              width: 64,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: '#f8fafc',
              fontFamily: '"JetBrains Mono", monospace',
              fontSize: 12,
              fontWeight: 700,
              textAlign: 'center',
            }}
          />
          <span style={{ fontSize: 11, color: '#94a3b8', fontFamily: '"JetBrains Mono", monospace' }}>
            m
          </span>
        </div>
      )}

      {/* Caixa de Entrada Numérica Dinâmica Flutuante para Parede */}
      {drawingStart && activeTool === 'wall' && (
        <div
          style={{
            position: 'absolute',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(20, 27, 38, 0.95)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-md)',
            padding: '8px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            boxShadow: 'var(--shadow-lg)',
            backdropFilter: 'blur(8px)',
          }}
        >
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Digite a distância (m):</span>
          <div
            style={{
              minWidth: 70,
              padding: '4px 10px',
              background: 'var(--bg-main)',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--cad-blue)',
              fontFamily: 'var(--font-mono)',
              fontSize: '13px',
              fontWeight: 700,
              color: 'var(--cad-cyan)',
              textAlign: 'center',
            }}
          >
            {numericInput || '0.00'}
          </div>
          <span style={{ fontSize: '11px', color: 'var(--text-dim)' }}>Pressione [Enter] para confirmar</span>
        </div>
      )}

      {/* Barra de Ajuda / Conclusão para Polígonos de Piso, Telhado, Hachura ou Terreno */}
      {(activeTool === 'floor' ||
        activeTool === 'roof' ||
        activeTool === 'filledRegion' ||
        activeTool === 'siteBoundary') &&
        polygonPoints.length > 0 && (
        <div
          style={{
            position: 'absolute',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(20, 27, 38, 0.95)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-md)',
            padding: '8px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            boxShadow: 'var(--shadow-lg)',
          }}
        >
          <span style={{ fontSize: '12px', color: 'var(--text-main)' }}>
            Vértices: {polygonPoints.length} • Clique no 1º ponto para fechar
          </span>
          {polygonPoints.length >= 3 && (
            <button
              className="btn-primary"
              onClick={() => {
                if (activeTool === 'floor') {
                  bimStore.addFloor({
                    id: `floor-${Date.now()}`,
                    type: 'floor',
                    polygon: [...polygonPoints],
                    thickness: defaults.floor?.thickness || 0.15,
                    elevationOffset: 0.0,
                    hatchPattern: defaults.floor?.hatchPattern || 'none',
                    hatchSpacing: defaults.floor?.hatchSpacing || 0.45,
                    surfaceKind: defaults.floor?.surfaceKind || 'indoor',
                    levelId: activeLevelId,
                  });
                } else if (activeTool === 'filledRegion') {
                  bimStore.addFilledRegion({
                    id: `fr-${Date.now()}`,
                    type: 'filledRegion',
                    polygon: [...polygonPoints],
                    pattern: defaults.filledRegion.pattern,
                    spacing: defaults.filledRegion.spacing,
                    color: defaults.filledRegion.color,
                    opacity: 0.48,
                    surfaceKind: defaults.filledRegion.surfaceKind,
                    levelId: activeLevelId,
                  });
                } else if (activeTool === 'siteBoundary') {
                  bimStore.addSiteBoundary({
                    id: `site-${Date.now()}`,
                    type: 'siteBoundary',
                    polygon: [...polygonPoints],
                    streetName: defaults.siteBoundary.streetName,
                    streetSide: defaults.siteBoundary.streetSide,
                    leftNeighbor: defaults.siteBoundary.leftNeighbor,
                    rightNeighbor: defaults.siteBoundary.rightNeighbor,
                    levelId: activeLevelId,
                  });
                } else {
                  const roofType = state.roofTypes.find((rt) => rt.id === defaults.roof?.typeId);
                  bimStore.addRoof({
                    id: `roof-${Date.now()}`,
                    type: 'roof',
                    polygon: [...polygonPoints],
                    pitch: defaults.roof?.pitch ?? 30,
                    overhang: defaults.roof?.overhang ?? 0.6,
                    roofStyle: defaults.roof?.roofStyle ?? roofType?.roofStyle ?? 'hip',
                    slopeDirectionDeg: defaults.roof?.slopeDirectionDeg ?? 0,
                    baseOffset: defaults.roof?.baseOffset,
                    typeName: roofType?.name,
                    material: roofType?.material,
                    levelId: activeLevelId,
                  });
                }
                setPolygonPoints([]);
              }}
              style={{ padding: '4px 10px', fontSize: '12px' }}
            >
              Concluir Contorno
            </button>
          )}
        </div>
      )}

      {/* Barra de Ajuda / Conclusão para Polilinha de Guarda-Corpo / Mureta */}
      {activeTool === 'railing' && railingPoints.length > 0 && (
        <div
          style={{
            position: 'absolute',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(20, 27, 38, 0.95)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-md)',
            padding: '8px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            boxShadow: 'var(--shadow-lg)',
          }}
        >
          <span style={{ fontSize: '12px', color: 'var(--text-main)' }}>
            Guarda-corpo • {railingPoints.length} {railingPoints.length === 1 ? 'ponto' : 'pontos'} • [Enter] para concluir
          </span>
          {railingPoints.length >= 2 && (
            <button
              className="btn-primary"
              onClick={() => {
                const rlDef = defaults.railing;
                bimStore.addRailing({
                  id: `railing-${Date.now()}`,
                  type: 'railing',
                  points: [...railingPoints],
                  height: rlDef.height,
                  style: rlDef.style,
                  postSpacing: rlDef.postSpacing,
                  thickness: rlDef.thickness,
                  baseOffset: rlDef.baseOffset || 0,
                  levelId: activeLevelId,
                });
                setRailingPoints([]);
              }}
              style={{ padding: '4px 10px', fontSize: '12px' }}
            >
              Concluir Guarda-Corpo
            </button>
          )}
        </div>
      )}

      {/* Barra Flutuante Interativa das Ferramentas Transformar (MV / CO / RO / MM) */}
      {(activeTool === 'move' || activeTool === 'copy' || activeTool === 'rotate' || activeTool === 'mirror') && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 55,
            background: 'rgba(15, 23, 42, 0.96)',
            border: '1px solid rgba(56, 189, 248, 0.55)',
            borderRadius: 8,
            padding: '7px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 12,
            color: '#e2e8f0',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
          }}
        >
          <strong style={{ color: '#38bdf8' }}>
            {activeTool === 'move'
              ? 'MOVER (MV)'
              : activeTool === 'copy'
                ? 'COPIAR (CO)'
                : activeTool === 'rotate'
                  ? 'ROTACIONAR (RO)'
                  : 'ESPELHAR (MM)'}
          </strong>
          <span style={{ color: '#cbd5e1', fontSize: 11.5 }}>
            {selectedElementIds.length === 0
              ? 'Clique em um elemento para selecionar'
              : activeTool === 'move' || activeTool === 'copy'
                ? !transformBasePt
                  ? 'Clique no ponto base'
                  : 'Clique no destino (ou digite a distância em m + Enter)'
                : activeTool === 'rotate'
                  ? !transformBasePt
                    ? 'Clique no raio inicial (Alt+Clique move o pivô • ou digite graus + Enter)'
                    : 'Clique no ângulo final (ou digite graus + Enter)'
                  : !transformBasePt
                    ? 'Clique no 1º ponto do eixo de espelhamento'
                    : 'Clique no 2º ponto do eixo'}
          </span>

          {activeTool === 'copy' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, cursor: 'pointer', color: '#7dd3fc' }}>
              <input type="checkbox" checked={copyMultiple} onChange={(e) => setCopyMultiple(e.target.checked)} />
              Múltiplo
            </label>
          )}

          {activeTool === 'mirror' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, cursor: 'pointer', color: '#34d399' }}>
              <input
                type="checkbox"
                checked={mirrorKeepOriginal}
                onChange={(e) => setMirrorKeepOriginal(e.target.checked)}
              />
              Copiar original
            </label>
          )}

          {activeTool === 'rotate' && selectedElementIds.length > 0 && (
            <div style={{ display: 'flex', gap: 4 }}>
              {[90, -90, 180].map((deg) => (
                <button
                  key={deg}
                  type="button"
                  onClick={() => {
                    const piv = rotatePivot || computeElementsCentroid(selectedElementIds, elements);
                    if (piv) {
                      bimStore.rotateElements(selectedElementIds, piv, (deg * Math.PI) / 180);
                      setTransformBasePt(null);
                      bimStore.setActiveTool('select');
                    }
                  }}
                  style={{
                    background: 'rgba(245, 158, 11, 0.18)',
                    border: '1px solid rgba(245, 158, 11, 0.5)',
                    color: '#fbbf24',
                    borderRadius: 4,
                    padding: '2px 7px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {deg > 0 ? `+${deg}°` : `${deg}°`}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setTransformBasePt(null);
              setTransformNumeric('');
              bimStore.setActiveTool('select');
            }}
            style={{
              background: 'rgba(255,255,255,0.08)',
              border: '1px solid var(--border-color)',
              color: '#cbd5e1',
              borderRadius: 4,
              padding: '2px 7px',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            Esc
          </button>
        </div>
      )}

      {/* Menu de Contexto Flutuante (Clique Direito estilo Autodesk Revit) */}
      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          viewKey={planVisKey}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};
