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
  StairElement,
  RoomElement,
  RoomSeparatorElement,
  DimensionElement,
  DimensionReference,
  SectionElement,
} from '../../cad-core/types';
import {
  findNearestHostWall,
  computePolygonArea,
  detectClosedRoomPolygon,
  computeStairParameters,
} from '../../cad-core/geometry/wallGeometry';
import { drawRevitDimension } from '../../cad-core/geometry/revitDimension';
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
  type: 'value' | 'permanent' | 'ref_grip' | 'target_grip' | 'permanent_drive';
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  tooltip?: string;
}

function distToSegment(p: Point2D, v: Point2D, w: Point2D): number {
  const l2 = (w.x - v.x) ** 2 + (w.y - v.y) ** 2;
  if (l2 === 0) return distance(p, v);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return distance(p, { x: v.x + t * (w.x - v.x), y: v.y + t * (w.y - v.y) });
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
  const { activeTool, drawMode, activeLevelId, elements, snapConfig, defaults, selectedElementIds } = state;

  // Estados de desenho interativo
  const [drawingStart, setDrawingStart] = useState<Point2D | null>(null);
  const [polygonPoints, setPolygonPoints] = useState<Point2D[]>([]);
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
    mode: 'move' | 'stretch_wall_grip' | 'slide_aperture';
    startWorld: Point2D;
    currentWorld: Point2D;
    wallId?: string;
    gripPoint?: 'start' | 'end';
    targetId?: string;
    apertureType?: 'door' | 'window';
    disjoin?: boolean;
    guideAxis?: {
      start: Point2D;
      end: Point2D;
      label: string;
    };
  } | null>(null);
  const marqueeBoxRef = useRef<{ start: Point2D; current: Point2D } | null>(null);
  const dragActionRef = useRef<{
    mode: 'move' | 'stretch_wall_grip' | 'slide_aperture';
    startWorld: Point2D;
    currentWorld: Point2D;
    wallId?: string;
    gripPoint?: 'start' | 'end';
    targetId?: string;
    apertureType?: 'door' | 'window';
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
      const newEnd: Point2D = {
        x: wall.start.x + (dx / curLen) * targetLen,
        y: wall.start.y + (dy / curLen) * targetLen,
      };
      bimStore.updateWallEndpoint(wall.id, 'end', newEnd);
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

      // ==========================================
      // I. ELEMENTOS BIM EXISTENTES (2D NBR)
      // ==========================================

      // A. Pisos Existentes (Hachura / Preenchimento Sutil)
      elements.floors.forEach((fl) => {
        if (fl.polygon.length < 3) return;
        ctx.beginPath();
        const start = worldToScreen(fl.polygon[0].x, fl.polygon[0].y);
        ctx.moveTo(start.x, start.y);
        for (let i = 1; i < fl.polygon.length; i++) {
          const pt = worldToScreen(fl.polygon[i].x, fl.polygon[i].y);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.04)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
      });

      // B. Telhados Existentes (Coberturas)
      elements.roofs.forEach((rf) => {
        if (rf.polygon.length < 3) return;
        ctx.beginPath();
        const start = worldToScreen(rf.polygon[0].x, rf.polygon[0].y);
        ctx.moveTo(start.x, start.y);
        for (let i = 1; i < rf.polygon.length; i++) {
          const pt = worldToScreen(rf.polygon[i].x, rf.polygon[i].y);
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(239, 68, 68, 0.04)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.4)';
        ctx.setLineDash([6, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      // C. Separadores de Ambiente (Linha Traço-Ponto Magenta)
      elements.roomSeparators.forEach((sep) => {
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

      // D. Portas 2D Existentes (Vão, Folha 90° e Arco de Giro NBR)
      elements.doors.forEach((door) => {
        const host = elements.walls.find((w) => w.id === door.wallId);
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

        const isLeftHinge = !door.flipHand;
        const hingeX = isLeftHinge ? doorCx - ux * halfW : doorCx + ux * halfW;
        const hingeY = isLeftHinge ? doorCy - uy * halfW : doorCy + uy * halfW;
        const hingeScreen = worldToScreen(hingeX, hingeY);

        const facingSign = door.flipFacing ? -1 : 1;
        const leafEndX = hingeX + perpX * (door.width * facingSign);
        const leafEndY = hingeY + perpY * (door.width * facingSign);
        const leafScreen = worldToScreen(leafEndX, leafEndY);

        // Folha da Porta
        ctx.beginPath();
        ctx.moveTo(hingeScreen.x, hingeScreen.y);
        ctx.lineTo(leafScreen.x, leafScreen.y);
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Arco de Giro NBR (tracejado fino)
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.7)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        const baseAngle = Math.atan2(uy, ux);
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
      });

      // E. Janelas 2D Existentes (Peitoril e Caixilho Central)
      elements.windows.forEach((win) => {
        const host = elements.walls.find((w) => w.id === win.wallId);
        if (!host) return;

        const dx = host.end.x - host.start.x;
        const dy = host.end.y - host.start.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len < 0.1) return;

        const ux = dx / len;
        const uy = dy / len;
        const winCx = host.start.x + ux * (win.offsetRatio * len);
        const winCy = host.start.y + uy * (win.offsetRatio * len);
        const halfW = win.width / 2;

        const p1 = worldToScreen(winCx - ux * halfW, winCy - uy * halfW);
        const p2 = worldToScreen(winCx + ux * halfW, winCy + uy * halfW);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.restore();
      });

      // F. Escadas 2D Existentes (Degraus + Breakline + Seta SOBE)
      elements.stairs.forEach((st) => {
        const dx = st.end.x - st.start.x;
        const dy = st.end.y - st.start.y;
        const totalLen = Math.sqrt(dx * dx + dy * dy);
        if (totalLen < 0.2) return;

        const ux = dx / totalLen;
        const uy = dy / totalLen;
        const perpX = -uy * ((st.width || 0.9) / 2);
        const perpY = ux * ((st.width || 0.9) / 2);

        const steps = Math.max(2, Math.round(2.8 / (st.riserHeight || 0.175)));
        const stepLen = totalLen / steps;

        // Degraus
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.2;
        for (let s = 0; s <= steps; s++) {
          const stepDist = s * stepLen;
          const cx = st.start.x + ux * stepDist;
          const cy = st.start.y + uy * stepDist;
          const left = worldToScreen(cx + perpX, cy + perpY);
          const right = worldToScreen(cx - perpX, cy - perpY);

          ctx.beginPath();
          ctx.moveTo(left.x, left.y);
          ctx.lineTo(right.x, right.y);
          ctx.stroke();
        }

        // Linha de Subida com Seta
        const startScreen = worldToScreen(st.start.x, st.start.y);
        const endScreen = worldToScreen(st.end.x, st.end.y);

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(startScreen.x, startScreen.y, 4, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(startScreen.x, startScreen.y);
        ctx.lineTo(endScreen.x, endScreen.y);
        ctx.stroke();

        // Texto SOBE
        const midScreen = worldToScreen((st.start.x + st.end.x) / 2, (st.start.y + st.end.y) / 2);
        ctx.fillStyle = '#38bdf8';
        ctx.font = '700 11px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('SOBE', midScreen.x + 16, midScreen.y - 6);
      });

      // G. Ambientes 2D Existentes (Tags com Nome e m²)
      elements.rooms.forEach((room) => {
        if (room.polygon.length < 3) return;

        // Fundo do Ambiente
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

        // Centroide para a Tag
        let avgX = 0;
        let avgY = 0;
        for (const pt of room.polygon) {
          avgX += pt.x;
          avgY += pt.y;
        }
        avgX /= room.polygon.length;
        avgY /= room.polygon.length;

        const tagScreen = worldToScreen(avgX, avgY);

        // Tag Revit / NBR do Ambiente
        const title = room.name.toUpperCase();
        const areaStr = `${room.areaM2.toFixed(2)} m²`;

        ctx.font = '700 12px "Inter", sans-serif';
        const titleW = ctx.measureText(title).width;
        ctx.font = '600 11px "JetBrains Mono", monospace';
        const areaW = ctx.measureText(areaStr).width;
        const boxW = Math.max(titleW, areaW) + 24;
        const boxH = 40;

        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.strokeStyle = '#22c55e'; // Verde de ambiente
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.roundRect(tagScreen.x - boxW / 2, tagScreen.y - boxH / 2, boxW, boxH, 6);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 11px "Inter", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(title, tagScreen.x, tagScreen.y - 4);

        ctx.fillStyle = '#22c55e';
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.fillText(areaStr, tagScreen.x, tagScreen.y + 12);
      });

      // Acumulador de áreas clicáveis (Driving Dimensions permanentes + Cotas Temporárias)
      const nextTempHitBoxes: TempDimHitBox[] = [];
      const hoveredCtrlGlobal = hoveredTempControlRef.current;

      // H. Cotas 2D Existentes no Padrão Revit / NBR (Associativas + Driving Dimensions)
      const singleSelWallId =
        activeTool === 'select' &&
        selectedElementIds.length === 1 &&
        !dragActionRef.current &&
        !marqueeBoxRef.current &&
        elements.walls.some((w) => w.id === selectedElementIds[0])
          ? selectedElementIds[0]
          : null;

      elements.dimensions
        .filter((dim) => !dim.view || dim.view === 'plan')
        .forEach((dim) => {
          const resolved = resolveDimensionPoints(dim, elements.walls);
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
            color: isDrivingForSelectedWall ? '#60a5fa' : '#38bdf8',
            textColor: isDrivingForSelectedWall ? '#93c5fd' : '#f8fafc',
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
      elements.sections.forEach((sec) => {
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
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.strokeStyle = '#ec4899';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([14, 4, 3, 4]); // Traço-ponto NBR
        ctx.stroke();
        ctx.setLineDash([]);

        // 2. Caixa de Profundidade do Corte (Far Clip Depth)
        const dir = sec.direction ?? 1;
        const lookNx = nx * dir;
        const lookNy = ny * dir;
        const farDepth = sec.farClipDepth || 2.0;

        const f1 = worldToScreen(sec.start.x + lookNx * farDepth, sec.start.y + lookNy * farDepth);
        const f2 = worldToScreen(sec.end.x + lookNx * farDepth, sec.end.y + lookNy * farDepth);
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(f1.x, f1.y);
        ctx.lineTo(f2.x, f2.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.strokeStyle = 'rgba(236, 72, 153, 0.25)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        // 3. Símbolos de Ponta Normatizados NBR (Círculo + Letra + Seta de Visão)
        const letterMatch = sec.name.match(/[A-Za-z]/);
        const letter = letterMatch ? letterMatch[0].toUpperCase() : 'A';
        const radius = 13;

        // Sentido da seta na tela (Y da tela é invertido em relação a mundo)
        const arrowDirX = lookNx;
        const arrowDirY = -lookNy;
        const perpX = -arrowDirY;
        const perpY = arrowDirX;

        [s1, s2].forEach((pt) => {
          // Círculo
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = '#0f172a';
          ctx.fill();
          ctx.strokeStyle = '#ec4899';
          ctx.lineWidth = 2;
          ctx.stroke();

          // Seta de Sentido de Visão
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

          // Letra do Corte
          ctx.fillStyle = '#ffffff';
          ctx.font = '700 12px "Inter", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(letter, pt.x, pt.y);
        });

        ctx.restore();
      });

      // ==========================================
      // I.B ELEMENTOS SELECIONADOS (Revit Selection Highlight)
      // ==========================================
      if (selectedElementIds && selectedElementIds.length > 0) {
        ctx.save();
        // 1. Paredes Selecionadas
        elements.walls.forEach((wall) => {
          if (!selectedElementIds.includes(wall.id)) return;
          const s = worldToScreen(wall.start.x, wall.start.y);
          const e = worldToScreen(wall.end.x, wall.end.y);
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
          ctx.lineWidth = Math.max(8, wall.thickness * zoom + 10);
          ctx.lineCap = 'round';
          ctx.stroke();

          // Grips azuis nas extremidades
          [s, e].forEach((pt) => {
            ctx.fillStyle = '#2563eb';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
        });

        // 2. Separadores Selecionados
        elements.roomSeparators.forEach((sep) => {
          if (!selectedElementIds.includes(sep.id)) return;
          const s = worldToScreen(sep.start.x, sep.start.y);
          const e = worldToScreen(sep.end.x, sep.end.y);
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 4;
          ctx.stroke();
        });

        // 3. Pisos Selecionados
        elements.floors.forEach((fl) => {
          if (!selectedElementIds.includes(fl.id) || fl.polygon.length < 3) return;
          ctx.beginPath();
          const first = worldToScreen(fl.polygon[0].x, fl.polygon[0].y);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < fl.polygon.length; i++) {
            const pt = worldToScreen(fl.polygon[i].x, fl.polygon[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(56, 189, 248, 0.15)';
          ctx.fill();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        });

        // 4. Ambientes Selecionados
        elements.rooms.forEach((rm) => {
          if (!selectedElementIds.includes(rm.id) || rm.polygon.length < 3) return;
          ctx.beginPath();
          const first = worldToScreen(rm.polygon[0].x, rm.polygon[0].y);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < rm.polygon.length; i++) {
            const pt = worldToScreen(rm.polygon[i].x, rm.polygon[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(37, 99, 235, 0.2)';
          ctx.fill();
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        });

        // 5. Telhados Selecionados
        elements.roofs.forEach((rf) => {
          if (!selectedElementIds.includes(rf.id) || rf.polygon.length < 3) return;
          ctx.beginPath();
          const first = worldToScreen(rf.polygon[0].x, rf.polygon[0].y);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < rf.polygon.length; i++) {
            const pt = worldToScreen(rf.polygon[i].x, rf.polygon[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(234, 88, 12, 0.15)';
          ctx.fill();
          ctx.strokeStyle = '#f97316';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        });

        // 6. Portas Selecionadas
        elements.doors.forEach((door) => {
          if (!selectedElementIds.includes(door.id)) return;
          const host = elements.walls.find((w) => w.id === door.wallId);
          if (!host) return;
          const dx = host.end.x - host.start.x;
          const dy = host.end.y - host.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.05) return;
          const cx = host.start.x + (dx / len) * (door.offsetRatio * len);
          const cy = host.start.y + (dy / len) * (door.offsetRatio * len);
          const sc = worldToScreen(cx, cy);
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 4]);
          const r = Math.max(14, (door.width / 2) * zoom);
          ctx.strokeRect(sc.x - r, sc.y - r, r * 2, r * 2);
          ctx.restore();
        });

        // 7. Janelas Selecionadas
        elements.windows.forEach((win) => {
          if (!selectedElementIds.includes(win.id)) return;
          const host = elements.walls.find((w) => w.id === win.wallId);
          if (!host) return;
          const dx = host.end.x - host.start.x;
          const dy = host.end.y - host.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.05) return;
          const cx = host.start.x + (dx / len) * (win.offsetRatio * len);
          const cy = host.start.y + (dy / len) * (win.offsetRatio * len);
          const sc = worldToScreen(cx, cy);
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 4]);
          const r = Math.max(14, (win.width / 2) * zoom);
          ctx.strokeRect(sc.x - r, sc.y - r, r * 2, r * 2);
          ctx.restore();
        });

        // 8. Escadas Selecionadas
        elements.stairs.forEach((st) => {
          if (!selectedElementIds.includes(st.id)) return;
          const s = worldToScreen(st.start.x, st.start.y);
          const e = worldToScreen(st.end.x, st.end.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
        });

        // 9. Cotas Selecionadas
        elements.dimensions.forEach((dim) => {
          if (!selectedElementIds.includes(dim.id)) return;
          const s = worldToScreen(dim.start.x, dim.start.y);
          const e = worldToScreen(dim.end.x, dim.end.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
          [s, e].forEach((pt) => {
            ctx.fillStyle = '#2563eb';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
        });

        // 10. Cortes Selecionados
        elements.sections.forEach((sec) => {
          if (!selectedElementIds.includes(sec.id)) return;
          const s = worldToScreen(sec.start.x, sec.start.y);
          const e = worldToScreen(sec.end.x, sec.end.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
          [s, e].forEach((pt) => {
            ctx.fillStyle = '#2563eb';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          });
        });

        ctx.restore();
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

      // B. Ferramenta PORTA (Ghost Preview na Parede mais próxima)
      if (activeTool === 'door') {
        const host = findNearestHostWall(rawWorld, elements.walls, 1.2);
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

          const isLeftHinge = !doorFlipHand;
          const hingeX = isLeftHinge ? cx - ux * halfW : cx + ux * halfW;
          const hingeY = isLeftHinge ? cy - uy * halfW : cy + uy * halfW;
          const hingeScreen = worldToScreen(hingeX, hingeY);

          const facingSign = doorFlipFacing ? -1 : 1;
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
          const baseAngle = Math.atan2(uy, ux);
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

          // Cotas Temporárias do Revit: distâncias laterais até as extremidades/paredes adjacentes (com desconto da face interna)
          const doorHoverTempDims = computeApertureTempDimensions(
            {
              id: '__hover_door__',
              type: 'door',
              wallId: host.wall.id,
              offsetRatio: host.ratio,
              width: defaults.door.width,
            },
            elements.walls,
            {},
            false,
            zoom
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

          // Dica Flutuante
          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 1;
          ctx.font = '600 11px "Inter", sans-serif';
          const tipText = 'Clique para fixar porta • [Espaço] 4 opções (lado / abertura)';
          const tipW = ctx.measureText(tipText).width;
          ctx.beginPath();
          ctx.roundRect(hingeScreen.x - tipW / 2, hingeScreen.y - 36, tipW + 16, 22, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f59e0b';
          ctx.textAlign = 'center';
          ctx.fillText(tipText, hingeScreen.x + 8, hingeScreen.y - 22);
        }
      }

      // C. Ferramenta JANELA (Ghost Preview na Parede)
      if (activeTool === 'window') {
        const host = findNearestHostWall(rawWorld, elements.walls, 1.2);
        if (host) {
          const dx = host.wall.end.x - host.wall.start.x;
          const dy = host.wall.end.y - host.wall.start.y;
          const len = Math.sqrt(dx * dx + dy * dy);
          const ux = dx / len;
          const uy = dy / len;

          const cx = host.projectedPoint.x;
          const cy = host.projectedPoint.y;
          const halfW = defaults.window.width / 2;

          const p1 = worldToScreen(cx - ux * halfW, cy - uy * halfW);
          const p2 = worldToScreen(cx + ux * halfW, cy + uy * halfW);

          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 4;
          ctx.stroke();

          // Cotas Temporárias do Revit para Janela (com desconto de face interna nas quinas)
          const winHoverTempDims = computeApertureTempDimensions(
            {
              id: '__hover_window__',
              type: 'window',
              wallId: host.wall.id,
              offsetRatio: host.ratio,
              width: defaults.window.width,
            },
            elements.walls,
            {},
            false,
            zoom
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

          ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1;
          ctx.font = '600 11px "Inter", sans-serif';
          const tipText = `Janela ${defaults.window.width}m • Clique na parede para inserir`;
          const tipW = ctx.measureText(tipText).width;
          ctx.beginPath();
          ctx.roundRect((p1.x + p2.x) / 2 - tipW / 2, (p1.y + p2.y) / 2 - 32, tipW + 16, 22, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.textAlign = 'center';
          ctx.fillText(tipText, (p1.x + p2.x) / 2 + 8, (p1.y + p2.y) / 2 - 18);
        }
      }

      // D. Ferramenta PISO / TELHADO (Polígono ou Retângulo em Construção)
      if ((activeTool === 'floor' || activeTool === 'roof') && snapped) {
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

          ctx.fillStyle = activeTool === 'floor' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(239, 68, 68, 0.15)';
          ctx.fill();
          ctx.strokeStyle = activeTool === 'floor' ? '#38bdf8' : '#ef4444';
          ctx.lineWidth = 2;
          ctx.stroke();

          const area = Math.abs(snapped.x - drawingStart.x) * Math.abs(snapped.y - drawingStart.y);
          const midX = (p1.x + p3.x) / 2;
          const midY = (p1.y + p3.y) / 2;
          const label = `${activeTool === 'floor' ? 'Piso' : 'Telhado'} Retangular • ${area.toFixed(2)} m²`;

          ctx.font = '700 12px "JetBrains Mono", monospace';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(12, 16, 23, 0.95)';
          ctx.strokeStyle = activeTool === 'floor' ? '#38bdf8' : '#ef4444';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(midX - lw / 2 - 8, midY - 12, lw + 16, 24, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = activeTool === 'floor' ? '#38bdf8' : '#ef4444';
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

          ctx.fillStyle = activeTool === 'floor' ? 'rgba(56, 189, 248, 0.1)' : 'rgba(239, 68, 68, 0.1)';
          ctx.fill();
          ctx.strokeStyle = activeTool === 'floor' ? '#38bdf8' : '#ef4444';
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

      // E. Ferramenta ESCADA (Rubberband com Degraus e Blondel)
      if (activeTool === 'stair' && drawingStart && snapped) {
        const s = worldToScreen(drawingStart.x, drawingStart.y);
        const e = worldToScreen(snapped.x, snapped.y);
        const dist = distance(drawingStart, snapped);
        const stairData = computeStairParameters(2.8, 0.28);

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.stroke();

        const badge = `${dist.toFixed(2)}m • ${stairData.stepsCount} degraus (Espelho ${(stairData.riserHeight * 100).toFixed(1)}cm • Blondel: ${(stairData.blondelValue * 100).toFixed(0)}cm)`;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.font = '600 11px "JetBrains Mono", monospace';
        const bw = ctx.measureText(badge).width;
        ctx.beginPath();
        ctx.roundRect((s.x + e.x) / 2 - bw / 2, (s.y + e.y) / 2 - 28, bw + 16, 22, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.textAlign = 'center';
        ctx.fillText(badge, (s.x + e.x) / 2 + 8, (s.y + e.y) / 2 - 14);
      }

      // F. Ferramenta AMBIENTE (Detecção sob o Cursor)
      if (activeTool === 'room') {
        const detectedPoly = detectClosedRoomPolygon(rawWorld, elements.walls);
        if (detectedPoly && detectedPoly.length >= 3) {
          ctx.beginPath();
          const first = worldToScreen(detectedPoly[0].x, detectedPoly[0].y);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < detectedPoly.length; i++) {
            const pt = worldToScreen(detectedPoly[i].x, detectedPoly[i].y);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(34, 197, 94, 0.15)';
          ctx.fill();
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 2;
          ctx.stroke();

          const area = computePolygonArea(detectedPoly);
          const mouseScreen = worldToScreen(rawWorld.x, rawWorld.y);
          const label = `Clique para criar Ambiente • ${area.toFixed(2)} m²`;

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
          elements.walls,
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
          elements.walls,
          activeLevelId
        );
      } else if (
        activeTool === 'select' &&
        selectedElementIds.length === 1 &&
        !dragActionRef.current &&
        !marqueeBoxRef.current
      ) {
        const selId = selectedElementIds[0];
        const selWall = elements.walls.find((w) => w.id === selId);
        if (selWall) {
          activeTempDims = computeSelectedWallTempDimensions(
            selWall,
            elements.walls,
            witnessOverridesRef.current,
            zoom
          );
        } else {
          const selDoor = elements.doors.find((d) => d.id === selId);
          if (selDoor) {
            activeTempDims = computeApertureTempDimensions(
              selDoor,
              elements.walls,
              witnessOverridesRef.current,
              true,
              zoom
            );
          } else {
            const selWin = elements.windows.find((w) => w.id === selId);
            if (selWin) {
              activeTempDims = computeApertureTempDimensions(
                selWin,
                elements.walls,
                witnessOverridesRef.current,
                true,
                zoom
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
          elements.walls.forEach((w) => {
            if (selSet.has(w.id)) {
              const sp1 = worldToScreen(w.start.x + dDx, w.start.y + dDy);
              const sp2 = worldToScreen(w.end.x + dDx, w.end.y + dDy);
              ctx.beginPath();
              ctx.moveTo(sp1.x, sp1.y);
              ctx.lineTo(sp2.x, sp2.y);
              ctx.stroke();
            }
          });

          // Preview em tempo real das paredes conectadas se esticando e suas medidas dinâmicas
          const isDisjoin = isAltPressedRef.current || currentDrag.disjoin;
          if (!isDisjoin) {
            const conn = getConnectedWallAdjustments(
              elements.walls,
              selectedElementIds,
              { x: dDx, y: dDy },
              false
            );
            for (const [wId, adj] of conn.adjustedWalls.entries()) {
              const origW = elements.walls.find((w) => w.id === wId);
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

          elements.roomSeparators.forEach((sep) => {
            if (selSet.has(sep.id)) {
              const sp1 = worldToScreen(sep.start.x + dDx, sep.start.y + dDy);
              const sp2 = worldToScreen(sep.end.x + dDx, sep.end.y + dDy);
              ctx.beginPath();
              ctx.moveTo(sp1.x, sp1.y);
              ctx.lineTo(sp2.x, sp2.y);
              ctx.stroke();
            }
          });
          elements.floors.forEach((fl) => {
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
          elements.rooms.forEach((rm) => {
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
          const wall = elements.walls.find((w) => w.id === currentDrag.wallId);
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
        }
        ctx.restore();
      }

      // I. Mira Técnica CAD (Crosshair) - apenas ao desenhar (não na ferramenta Selecionar)
      if (mouse.x > 0 && mouse.y > 0 && !isPanningRef.current && activeTool !== 'select') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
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
    drawMode,
    witnessOverrides,
    dimChain,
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
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      // Tecla Escape: cancela qualquer operação ativa e VAI DIRETO para Modificar / Selecionar (select)
      if (e.key === 'Escape') {
        e.preventDefault();
        setDrawingStart(null);
        setPolygonPoints([]);
        setNumericInput('');
        setDimChain([]);
        setSecP1(null);
        setSecP2(null);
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
        setNumericInput('');
        setDimChain([]);
      }

      // Atalhos de Teclado de 2 letras no estilo Revit (WA, DR, WN, FL, RO, ST, RM, RS, DI, SC)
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
          st: 'stair',
          rm: 'room',
          rs: 'roomSeparator',
          di: 'dimension',
          sc: 'section',
        };

        if (toolMap[buf]) {
          bimStore.setActiveTool(toolMap[buf]);
          setDrawingStart(null);
          setPolygonPoints([]);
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
        if (activeTool === 'door') {
          e.preventDefault();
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
        } else if (activeTool === 'select' && state.selectedElementIds.length > 0) {
          const selDoor = elements.doors.find((d) => state.selectedElementIds.includes(d.id));
          if (selDoor) {
            e.preventDefault();
            bimStore.flipDoor(selDoor.id);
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
  ]);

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
    if (e.button === 1 || e.button === 2 || isSpacePressedRef.current) {
      e.preventDefault();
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
      if (editingTempDim) {
        setEditingTempDim(null);
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const screenClick = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const rawWorld = screenToWorld(e.clientX, e.clientY);
      rawWorldMouseRef.current = rawWorld;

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
          for (const wall of elements.walls) {
            if (!state.selectedElementIds.includes(wall.id)) continue;
            if (distance(p, wall.start) <= gripDist) {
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
            if (distance(p, wall.end) <= gripDist) {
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

        let foundId: string | null = null;

        // B. Checa Portas
        for (const door of elements.doors) {
          const host = elements.walls.find((w) => w.id === door.wallId);
          if (!host) continue;
          const dx = host.end.x - host.start.x;
          const dy = host.end.y - host.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.05) continue;
          const cx = host.start.x + (dx / len) * (door.offsetRatio * len);
          const cy = host.start.y + (dy / len) * (door.offsetRatio * len);
          if (distance(p, { x: cx, y: cy }) <= Math.max(0.6, door.width)) {
            foundId = door.id;
            break;
          }
        }

        // C. Checa Janelas
        if (!foundId) {
          for (const win of elements.windows) {
            const host = elements.walls.find((w) => w.id === win.wallId);
            if (!host) continue;
            const dx = host.end.x - host.start.x;
            const dy = host.end.y - host.start.y;
            const len = Math.hypot(dx, dy);
            if (len < 0.05) continue;
            const cx = host.start.x + (dx / len) * (win.offsetRatio * len);
            const cy = host.start.y + (dy / len) * (win.offsetRatio * len);
            if (distance(p, { x: cx, y: cy }) <= Math.max(0.6, win.width)) {
              foundId = win.id;
              break;
            }
          }
        }

        // D. Checa Paredes
        if (!foundId) {
          for (const wall of elements.walls) {
            const d = distToSegment(p, wall.start, wall.end);
            if (d <= wall.thickness / 2 + 0.25) {
              foundId = wall.id;
              break;
            }
          }
        }

        // E. Checa Separadores de Ambiente
        if (!foundId) {
          for (const sep of elements.roomSeparators) {
            const d = distToSegment(p, sep.start, sep.end);
            if (d <= 0.25) {
              foundId = sep.id;
              break;
            }
          }
        }

        // F. Checa Ambientes (Rooms)
        if (!foundId) {
          for (const rm of elements.rooms) {
            if (isPointInsidePolygon(p, rm.polygon)) {
              foundId = rm.id;
              break;
            }
          }
        }

        // G. Checa Pisos
        if (!foundId) {
          for (const fl of elements.floors) {
            if (isPointInsidePolygon(p, fl.polygon)) {
              foundId = fl.id;
              break;
            }
          }
        }

        // H. Checa Telhados
        if (!foundId) {
          for (const rf of elements.roofs) {
            if (isPointInsidePolygon(p, rf.polygon)) {
              foundId = rf.id;
              break;
            }
          }
        }

        // I. Checa Escadas
        if (!foundId) {
          for (const st of elements.stairs) {
            const d = distToSegment(p, st.start, st.end);
            if (d <= st.width / 2 + 0.25) {
              foundId = st.id;
              break;
            }
          }
        }

        // J. Checa Cotas
        if (!foundId) {
          for (const dim of elements.dimensions) {
            const d = distToSegment(p, dim.start, dim.end);
            if (d <= 0.35) {
              foundId = dim.id;
              break;
            }
          }
        }

        // K. Checa Cortes
        if (!foundId) {
          for (const sec of elements.sections) {
            const d = distToSegment(p, sec.start, sec.end);
            if (d <= 0.35) {
              foundId = sec.id;
              break;
            }
          }
        }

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

          // Inicia Drag (Mover em lote ou deslizar esquadria)
          const isDoor = elements.doors.some((d) => d.id === foundId);
          const isWin = elements.windows.some((w) => w.id === foundId);
          if ((isDoor || isWin) && state.selectedElementIds.length <= 1) {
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
              const lvl = activeLevelId;
              const w1: WallElement = { id: `wall-${Date.now()}-1`, type: 'wall', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, thickness: th, height: h, levelId: lvl };
              const w2: WallElement = { id: `wall-${Date.now()}-2`, type: 'wall', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, thickness: th, height: h, levelId: lvl };
              const w3: WallElement = { id: `wall-${Date.now()}-3`, type: 'wall', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, thickness: th, height: h, levelId: lvl };
              const w4: WallElement = { id: `wall-${Date.now()}-4`, type: 'wall', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, thickness: th, height: h, levelId: lvl };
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

      // 2. PORTA (Door)
      if (activeTool === 'door') {
        const host = findNearestHostWall(rawWorld, elements.walls, 1.2);
        if (host) {
          const newDoor: DoorElement = {
            id: `door-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'door',
            wallId: host.wall.id,
            offsetRatio: host.ratio,
            width: defaults.door.width,
            height: defaults.door.height,
            flipFacing: doorFlipFacing,
            flipHand: doorFlipHand,
            levelId: activeLevelId,
          };
          bimStore.addDoor(newDoor);
        }
        return;
      }

      // 3. JANELA (Window)
      if (activeTool === 'window') {
        const host = findNearestHostWall(rawWorld, elements.walls, 1.2);
        if (host) {
          const newWin: WindowElement = {
            id: `win-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'window',
            wallId: host.wall.id,
            offsetRatio: host.ratio,
            width: defaults.window.width,
            height: defaults.window.height,
            sillHeight: defaults.window.sillHeight,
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

      // 5. TELHADO (Roof)
      if (activeTool === 'roof') {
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
                pitch: defaults.roof?.pitch || 10,
                overhang: defaults.roof?.overhang || 0.6,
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
              pitch: defaults.roof?.pitch || 10,
              overhang: defaults.roof?.overhang || 0.6,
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

      // 6. ESCADA (Stair)
      if (activeTool === 'stair') {
        if (!drawingStart) {
          setDrawingStart(clickPoint);
        } else {
          const stairParams = computeStairParameters(2.8, 0.28);
          const newStair: StairElement = {
            id: `stair-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'stair',
            start: { ...drawingStart },
            end: { ...clickPoint },
            width: 0.9,
            riserHeight: stairParams.riserHeight,
            treadDepth: stairParams.treadDepth,
            stepsCount: stairParams.stepsCount,
            levelId: activeLevelId,
          };
          bimStore.addStair(newStair);
          setDrawingStart(null);
        }
        return;
      }

      // 7. AMBIENTE (Room)
      if (activeTool === 'room') {
        const poly = detectClosedRoomPolygon(rawWorld, elements.walls);
        if (poly && poly.length >= 3) {
          const area = computePolygonArea(poly);
          const defaultNames = ['Sala de Estar', 'Cozinha', 'Quarto 01', 'Quarto 02', 'Banheiro', 'Varanda'];
          const chosenName = defaultNames[elements.rooms.length % defaultNames.length];
          const newRoom: RoomElement = {
            id: `room-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'room',
            name: chosenName,
            polygon: poly,
            areaM2: area,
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
        const clickedRef = captureDimensionReference(clickPoint, currentSnapped, elements.walls);
        const isWallSnap = currentSnapped.type !== 'grid' && Boolean(clickedRef);

        if (dimChain.length === 0) {
          setDimChain([{ point: { ...clickPoint }, ref: clickedRef }]);
        } else if (dimChain.length === 1) {
          if (distance(dimChain[0].point, clickPoint) > 0.05) {
            // Se ambas as referências são em paredes paralelas diferentes, alinha p2 perpendicularmente a p1
            let p2Aligned = { ...clickPoint };
            const r0 = dimChain[0].ref;
            if (r0 && clickedRef && r0.wallId !== clickedRef.wallId) {
              const w0 = elements.walls.find((w) => w.id === r0.wallId);
              const w1 = elements.walls.find((w) => w.id === clickedRef.wallId);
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

    // Atualização de Marquee Box Selection
    if (marqueeBoxRef.current) {
      marqueeBoxRef.current = { start: marqueeBoxRef.current.start, current: rawWorld };
      setMarqueeBox({ ...marqueeBoxRef.current });
      triggerRender();
      return;
    }

    // Atualização de Ação de Arrasto (Move / Stretch / Slide)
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
          elements.walls,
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
        const snap = computeSnap(rawWorld, null, elements.walls, snapConfig, zoomRef.current);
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

    const snap = computeSnap(rawWorld, drawingStart, elements.walls, snapConfig, zoomRef.current);
    setCurrentSnapped(snap);

    if (onCursorMove) {
      onCursorMove(snap.point);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isPanningRef.current) {
      isPanningRef.current = false;
      setIsPanning(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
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

        // 1. Paredes
        elements.walls.forEach((wall) => {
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

        // 2. Portas
        elements.doors.forEach((door) => {
          const host = elements.walls.find((w) => w.id === door.wallId);
          if (!host) return;
          const cx = host.start.x + (host.end.x - host.start.x) * door.offsetRatio;
          const cy = host.start.y + (host.end.y - host.start.y) * door.offsetRatio;
          if (isPointInBox({ x: cx, y: cy }, minX, maxX, minY, maxY)) {
            hitIds.push(door.id);
          }
        });

        // 3. Janelas
        elements.windows.forEach((win) => {
          const host = elements.walls.find((w) => w.id === win.wallId);
          if (!host) return;
          const cx = host.start.x + (host.end.x - host.start.x) * win.offsetRatio;
          const cy = host.start.y + (host.end.y - host.start.y) * win.offsetRatio;
          if (isPointInBox({ x: cx, y: cy }, minX, maxX, minY, maxY)) {
            hitIds.push(win.id);
          }
        });

        // 4. Separadores de Ambiente
        elements.roomSeparators.forEach((sep) => {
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

        // 5. Pisos
        elements.floors.forEach((fl) => {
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

        // 6. Telhados
        elements.roofs.forEach((rf) => {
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

        // 7. Ambientes
        elements.rooms.forEach((rm) => {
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

        // 8. Escadas
        elements.stairs.forEach((st) => {
          if (isCrossing) {
            if (
              lineSegmentIntersectsBox(st.start, st.end, minX, maxX, minY, maxY) ||
              (isPointInBox(st.start, minX, maxX, minY, maxY) && isPointInBox(st.end, minX, maxX, minY, maxY))
            ) {
              hitIds.push(st.id);
            }
          } else {
            if (isPointInBox(st.start, minX, maxX, minY, maxY) && isPointInBox(st.end, minX, maxX, minY, maxY)) {
              hitIds.push(st.id);
            }
          }
        });

        // 9. Cotas
        elements.dimensions.forEach((dim) => {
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

      if (moveDist > 0.04) {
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
            : dragAction
            ? 'grabbing'
            : isHoveringTempControl
            ? 'pointer'
            : activeTool === 'select'
            ? 'default'
            : 'crosshair',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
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

      {/* Barra de Ajuda / Conclusão para Polígonos de Piso ou Telhado */}
      {(activeTool === 'floor' || activeTool === 'roof') && polygonPoints.length > 0 && (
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
                    thickness: 0.15,
                    elevationOffset: 0.0,
                    levelId: activeLevelId,
                  });
                } else {
                  bimStore.addRoof({
                    id: `roof-${Date.now()}`,
                    type: 'roof',
                    polygon: [...polygonPoints],
                    pitch: 10,
                    overhang: 0.6,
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
    </div>
  );
};
