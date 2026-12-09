import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { Maximize2, ZoomIn, ZoomOut, Map, Ruler, MousePointer2, Type, RotateCcw, Lightbulb } from 'lucide-react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import { computeSitePlanData, type SitePlanAutoDim } from '../../cad-core/geometry/sheetProjection';
import { computeUrbanMetrics, computePolygonAreaM2 } from '../../cad-core/geometry/urbanMetrics';
import { computeInteriorLabelPoint } from '../../cad-core/geometry/roomDetection';
import {
  dragPolygonEdge,
  insertPolygonVertex,
  removePolygonVertex,
} from '../../cad-core/geometry/modifyGeometry';
import { getBlockCatalogItem } from '../../cad-core/geometry/blockLibrary';
import { computeRoofSlopeSymbolPaper } from '../../cad-core/geometry/annotations2D';
import { computeDimensionLabelLayout } from '../../cad-core/geometry/revitDimension';
import {
  PAPER_MM_SPEC,
  getViewVisibilityKey,
  countHiddenInView,
  isElementHiddenInView,
  resolveViewSettings,
  isCategoryVisibleInView,
  getAnnotationCropBox,
  normalizeCropBox,
} from '../../cad-core/geometry/viewDisplay';
import { computeElementsCentroid } from '../../cad-core/geometry/modifyTransforms';
import {
  cycleHitCandidateIndex,
  distToSegment2D,
  isPointInPolygon2D,
} from '../../cad-core/geometry/selectionHitTest';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import type { Point2D, DimensionElement, VisualStyle, CropBox2D } from '../../cad-core/types';

type SiteHoverCandidate =
  | { key: string; kind: 'auto_dim'; lotId: string; dimKey: string; dim: SitePlanAutoDim; label: string }
  | { key: string; kind: 'manual_dim'; id: string; dim: DimensionElement; label: string }
  | { key: string; kind: 'block'; id: string; label: string }
  | { key: string; kind: 'north'; id: string; label: string }
  | { key: string; kind: 'text'; id: string; label: string }
  | { key: string; kind: 'roof'; id: string; label: string }
  | { key: string; kind: 'lot'; id: string; label: string };

type SiteDragState =
  | {
      mode: 'drag_auto_dim';
      lotId: string;
      key: string;
      start: Point2D;
      end: Point2D;
      initialOffset: number;
      currentOffset: number;
    }
  | {
      mode: 'drag_manual_dim';
      dimId: string;
      start: Point2D;
      end: Point2D;
      initialOffset: number;
      currentOffset: number;
    }
  | {
      mode: 'drag_block' | 'drag_north' | 'drag_text';
      elementId: string;
      startWorld: Point2D;
      initialPos: Point2D;
      currentPos: Point2D;
    }
  | {
      mode: 'drag_crop_edge';
      edge: 'left' | 'right' | 'top' | 'bottom';
      currentBox: CropBox2D;
    }
  | {
      mode: 'drag_sketch_vertex';
      index: number;
      origPoints: Point2D[];
    }
  | {
      mode: 'drag_sketch_edge';
      index: number;
      startWorld: Point2D;
      origPoints: Point2D[];
    };

let siteIdCounter = 0;
function nextSiteId(prefix: string): string {
  siteIdCounter += 1;
  return `${prefix}-${Date.now()}-${siteIdCounter}`;
}

function computeSignedPerpOffset(start: Point2D, end: Point2D, pt: Point2D): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return 0;
  const nx = -dy / len;
  const ny = dx / len;
  return (pt.x - start.x) * nx + (pt.y - start.y) * ny;
}

/**
 * Vista interativa e editável de Situação e Cobertura (Planta de Implantação no Lote + Telhados + Cotas + Norte).
 * Suporta cotas automáticas editáveis (arrastar offset / ocultar), cotas manuais com snap,
 * movimentação de Fossa/Filtro/Sumidouro/Caixa d'Água/Norte/Textos e edição via Painel de Propriedades.
 */
export const SitePlanView: React.FC = () => {
  const {
    elements,
    levels,
    projectInfo,
    activeTool,
    selectedElementIds,
    defaults,
    viewSettings,
    viewVisibility,
    revealHiddenMode,
    sketchEdit,
    modifyOptions,
  } = useBIM();
  const containerRef = useRef<HTMLDivElement>(null);
  const siteVisKey = getViewVisibilityKey('sitePlan');
  const hiddenCount = countHiddenInView(siteVisKey, viewVisibility);
  const siteViewCfg = resolveViewSettings(viewSettings, 'sitePlan');
  const isPaper = siteViewCfg.visualStyle === 'hiddenLine';
  const isWire = siteViewCfg.visualStyle === 'wireframe';

  const siteData = useMemo(
    () => computeSitePlanData(elements, levels, viewVisibility, revealHiddenMode),
    [elements, levels, viewVisibility, revealHiddenMode]
  );
  const urban = useMemo(() => computeUrbanMetrics(elements, levels, projectInfo), [elements, levels, projectInfo]);
  const groundLevelId = useMemo(
    () => [...levels].sort((a, b) => a.elevation - b.elevation)[0]?.id || levels[0]?.id || 'lvl-1',
    [levels]
  );

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const rightClickStartRef = useRef<{ x: number; y: number } | null>(null);
  const [transformBasePt, setTransformBasePt] = useState<Point2D | null>(null);

  const [zoom, setZoom] = useState<number>(28); // px por metro
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const zoomRef = useRef(28);
  const panRef = useRef({ x: 0, y: 0 });
  const isPanningRef = useRef(false);
  const dragStartRef = useRef({ mx: 0, my: 0, px: 0, py: 0 });
  const lastMidRef = useRef(0);
  const hasAutoFittedRef = useRef(false);

  // Estados de edição interativa (cotas manuais, seleção de cota automática, drag ao vivo e snap)
  const [dimP1, setDimP1] = useState<Point2D | null>(null);
  const [dimP2, setDimP2] = useState<Point2D | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Point2D | null>(null);
  const [snappedPt, setSnappedPt] = useState<Point2D | null>(null);
  const [selectedAutoDim, setSelectedAutoDim] = useState<{ lotId: string; key: string } | null>(null);
  const [dragState, setDragState] = useState<SiteDragState | null>(null);
  const dragStateRef = useRef<SiteDragState | null>(null);
  const [hoveredCandidates, setHoveredCandidates] = useState<SiteHoverCandidate[]>([]);
  const [hoveredTabIdx, setHoveredTabIdx] = useState<number>(0);
  const [hoverScreenPos, setHoverScreenPos] = useState<{ x: number; y: number } | null>(null);
  const hoveredCandidatesRef = useRef<SiteHoverCandidate[]>([]);

  const activeHover: SiteHoverCandidate | null =
    hoveredCandidates.length > 0
      ? hoveredCandidates[Math.min(hoveredTabIdx, hoveredCandidates.length - 1)]
      : null;

  const collectSiteCandidates = useCallback(
    (w: Point2D): SiteHoverCandidate[] => {
      const list: SiteHoverCandidate[] = [];
      const tolM = Math.max(0.25, 10 / Math.max(zoomRef.current, 5));

      // 1. Cotas manuais
      for (const dim of siteData.manualDimensions) {
        const dx = dim.end.x - dim.start.x;
        const dy = dim.end.y - dim.start.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.05) continue;
        const nx = -dy / len;
        const ny = dx / len;
        const c1 = { x: dim.start.x + nx * dim.offset, y: dim.start.y + ny * dim.offset };
        const c2 = { x: dim.end.x + nx * dim.offset, y: dim.end.y + ny * dim.offset };
        if (distToSegment2D(w, c1, c2) <= tolM) {
          list.push({
            key: `manual_dim:${dim.id}`,
            kind: 'manual_dim',
            id: dim.id,
            dim,
            label: `Cota Manual (${len.toFixed(2)}m)`,
          });
        }
      }

      // 2. Cotas automáticas (divisas + recuos)
      for (const ad of siteData.autoDimensions) {
        const dx = ad.end.x - ad.start.x;
        const dy = ad.end.y - ad.start.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.05) continue;
        const nx = -dy / len;
        const ny = dx / len;
        const c1 = { x: ad.start.x + nx * ad.offset, y: ad.start.y + ny * ad.offset };
        const c2 = { x: ad.end.x + nx * ad.offset, y: ad.end.y + ny * ad.offset };
        if (distToSegment2D(w, c1, c2) <= tolM) {
          list.push({
            key: `auto_dim:${ad.lotId}:${ad.key}`,
            kind: 'auto_dim',
            lotId: ad.lotId,
            dimKey: ad.key,
            dim: ad,
            label: `${ad.kind === 'lotEdge' ? 'Cota Divisa' : 'Recuo'} (${len.toFixed(2)}m)`,
          });
        }
      }

      // 3. Blocos de infraestrutura (Fossa, Filtro, Sumidouro, Caixa d'Água)
      for (const b of siteData.infraBlocks) {
        const r = Math.max(0.55, b.width / 2 + tolM * 0.4);
        if (Math.hypot(w.x - b.position.x, w.y - b.position.y) <= r) {
          const cat = getBlockCatalogItem(b.blockType);
          list.push({
            key: `block:${b.id}`,
            kind: 'block',
            id: b.id,
            label: b.label || cat.name,
          });
        }
      }

      // 4. Rosa dos Ventos
      if (siteData.northArrow.id) {
        if (
          Math.hypot(w.x - siteData.northArrow.position.x, w.y - siteData.northArrow.position.y) <=
          Math.max(0.85, 0.7 * siteData.northArrow.scale + tolM * 0.5)
        ) {
          list.push({
            key: `north:${siteData.northArrow.id}`,
            kind: 'north',
            id: siteData.northArrow.id,
            label: 'Rosa dos Ventos (Norte)',
          });
        }
      }

      // 5. Textos Livres
      for (const tn of siteData.siteTextNotes) {
        if (Math.hypot(w.x - tn.position.x, w.y - tn.position.y) <= Math.max(0.75, tolM * 2)) {
          list.push({
            key: `text:${tn.id}`,
            kind: 'text',
            id: tn.id,
            label: `Texto: "${(tn.text || '').slice(0, 20)}"`,
          });
        }
      }

      // 6. Coberturas / Telhados (de cima para baixo)
      for (let ri = siteData.roofOverlays.length - 1; ri >= 0; ri--) {
        const { id, overlay } = siteData.roofOverlays[ri];
        if (isPointInPolygon2D(w, overlay.eavesPolygon)) {
          const rf = elements.roofs.find((r) => r.id === id);
          list.push({
            key: `roof:${id}`,
            kind: 'roof',
            id,
            label: rf?.typeName || `Telhado (${rf?.pitch ?? 30}%)`,
          });
        }
      }

      // 7. Terreno / Lote
      for (const lot of siteData.lots) {
        if (isPointInPolygon2D(w, lot.polygon)) {
          list.push({
            key: `lot:${lot.id}`,
            kind: 'lot',
            id: lot.id,
            label: lot.streetName ? `Lote (${lot.streetName})` : 'Terreno / Lote',
          });
        }
      }

      return list;
    },
    [siteData, elements.roofs]
  );

  const fitView = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const w = Math.max(300, el.clientWidth - 280);
    const h = Math.max(240, el.clientHeight - 80);
    const fitZ = Math.max(
      6,
      Math.min(80, Math.min(w / (siteData.bounds.widthM + 6), h / (siteData.bounds.heightM + 6)))
    );
    const nextPan = {
      x: (el.clientWidth - 220) / 2 - siteData.bounds.cx * fitZ,
      y: el.clientHeight / 2 + siteData.bounds.cy * fitZ,
    };
    zoomRef.current = fitZ;
    panRef.current = nextPan;
    setZoom(fitZ);
    setPan(nextPan);
  }, [siteData.bounds]);

  useEffect(() => {
    if (hasAutoFittedRef.current) return;
    hasAutoFittedRef.current = true;
    const id = requestAnimationFrame(fitView);
    return () => cancelAnimationFrame(id);
  }, [fitView]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const oldZ = zoomRef.current;
      const oldP = panRef.current;
      const nextZ = Math.max(5, Math.min(140, oldZ * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      const wx = (mx - oldP.x) / oldZ;
      const wy = -(my - oldP.y) / oldZ;
      const nextP = { x: mx - wx * nextZ, y: my + wy * nextZ };
      zoomRef.current = nextZ;
      panRef.current = nextP;
      setZoom(nextZ);
      setPan(nextP);
    };
    const release = () => {
      isPanningRef.current = false;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('pointerup', release);
    window.addEventListener('blur', release);
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('blur', release);
    };
  }, []);

  // Pontos magnéticos de Snap na Planta de Situação (lote, beirais, paredes, blocos)
  const snapCandidates = useMemo<Point2D[]>(() => {
    const pts: Point2D[] = [];
    siteData.lots.forEach((lot) => {
      lot.polygon.forEach((p) => pts.push(p));
      lot.edges.forEach((e) => pts.push(e.mid));
    });
    siteData.roofOverlays.forEach(({ overlay }) => {
      overlay.eavesPolygon.forEach((p) => pts.push(p));
      overlay.ridgeLines.forEach((l) => {
        pts.push(l.start, l.end);
      });
      overlay.hipLines.forEach((l) => {
        pts.push(l.start, l.end);
      });
    });
    siteData.footprintWalls.forEach((w) => {
      pts.push(w.start, w.end, { x: (w.start.x + w.end.x) / 2, y: (w.start.y + w.end.y) / 2 });
    });
    siteData.infraBlocks.forEach((b) => pts.push(b.position));
    return pts;
  }, [siteData]);

  const toScreen = (x: number, y: number) => ({
    sx: pan.x + x * zoom,
    sy: pan.y - y * zoom,
  });

  const screenToWorld = (clientX: number, clientY: number): Point2D => {
    const rect = containerRef.current?.getBoundingClientRect();
    const sx = clientX - (rect?.left ?? 0);
    const sy = clientY - (rect?.top ?? 0);
    return {
      x: (sx - panRef.current.x) / zoomRef.current,
      y: -(sy - panRef.current.y) / zoomRef.current,
    };
  };

  const computeSiteSnap = useCallback(
    (raw: Point2D, anchor?: Point2D | null, ortho?: boolean): { point: Point2D; snapped: boolean } => {
      const snapRadiusM = 12 / zoomRef.current;
      let best: Point2D | null = null;
      let bestDist = snapRadiusM;
      for (const c of snapCandidates) {
        const d = Math.hypot(c.x - raw.x, c.y - raw.y);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      if (best) return { point: best, snapped: true };
      let p = { x: Math.round(raw.x * 20) / 20, y: Math.round(raw.y * 20) / 20 };
      if (ortho && anchor) {
        if (Math.abs(p.x - anchor.x) >= Math.abs(p.y - anchor.y)) p = { x: p.x, y: anchor.y };
        else p = { x: anchor.x, y: p.y };
      }
      return { point: p, snapped: false };
    },
    [snapCandidates]
  );

  // Atualiza override de uma cota automática diretamente no SiteBoundaryElement correspondente
  const updateAutoDimOverride = useCallback(
    (lotId: string, key: string, patch: { offset?: number; hidden?: boolean }) => {
      const lot = elements.siteBoundaries.find((s) => s.id === lotId);
      if (!lot) return;
      const nextOverrides = {
        ...(lot.autoDimOverrides || {}),
        [key]: {
          ...(lot.autoDimOverrides?.[key] || {}),
          ...patch,
        },
      };
      bimStore.updateElements([lotId], 'siteBoundary', { autoDimOverrides: nextOverrides });
    },
    [elements.siteBoundaries]
  );

  const restoreAllAutoDims = useCallback(() => {
    elements.siteBoundaries.forEach((lot) => {
      if (lot.autoDimOverrides && Object.keys(lot.autoDimOverrides).length > 0) {
        bimStore.updateElements([lot.id], 'siteBoundary', { autoDimOverrides: {} });
      }
    });
    setSelectedAutoDim(null);
  }, [elements.siteBoundaries]);

  // Atalhos de teclado (ESC cancela / Delete oculta cota automática ou remove elemento selecionado)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (sketchEdit) {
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
        if ((e.key === 'Delete' || e.key === 'Backspace') && sketchEdit.selectedVertexIndex !== null) {
          e.preventDefault();
          const nextPts = removePolygonVertex(
            sketchEdit.points,
            sketchEdit.selectedVertexIndex,
            sketchEdit.closed
          );
          if (nextPts) {
            bimStore.updateSketchPoints(nextPts, null);
          }
          return;
        }
        return;
      }

      if (e.key === 'Tab' && activeTool === 'select') {
        const list = hoveredCandidatesRef.current;
        if (list.length > 0) {
          e.preventDefault();
          if (list.length > 1) {
            setHoveredTabIdx((prev) => cycleHitCandidateIndex(prev, list.length, e.shiftKey));
          }
          return;
        }
      }

      if (e.key === 'Escape') {
        if (dimP1 || dimP2) {
          setDimP1(null);
          setDimP2(null);
        } else if (activeTool !== 'select') {
          bimStore.setActiveTool('select');
        } else {
          setSelectedAutoDim(null);
          bimStore.clearSelection();
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedAutoDim) {
          e.preventDefault();
          updateAutoDimOverride(selectedAutoDim.lotId, selectedAutoDim.key, { hidden: true });
          setSelectedAutoDim(null);
        } else if (selectedElementIds.length > 0) {
          // Protege contra exclusão acidental de paredes/telhados via Delete rápido; permite excluir cotas, blocos, textos e norte
          const deletableIds = selectedElementIds.filter(
            (id) =>
              elements.dimensions.some((d) => d.id === id && d.view === 'sitePlan') ||
              elements.blocks.some((b) => b.id === id) ||
              elements.textNotes.some((t) => t.id === id && t.view === 'sitePlan') ||
              elements.northArrows.some((n) => n.id === id)
          );
          if (deletableIds.length > 0) {
            e.preventDefault();
            bimStore.removeElements(deletableIds);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    dimP1,
    dimP2,
    activeTool,
    selectedAutoDim,
    selectedElementIds,
    elements.dimensions,
    elements.blocks,
    elements.textNotes,
    elements.northArrows,
    updateAutoDimOverride,
    sketchEdit,
  ]);

  // Helper de renderização de cota técnica completa (Revit / ABNT NBR: linhas de chamada + ticks 45° + texto 2.0mm)
  const renderSiteDimension = (
    keyId: string,
    start: Point2D,
    end: Point2D,
    offset: number,
    pxPerMm: number,
    dIdx: number,
    options: {
      color: string;
      isSelected?: boolean;
      isHovered?: boolean;
      isPreview?: boolean;
      onPointerDown?: (e: React.PointerEvent) => void;
    }
  ) => {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.05) return null;
    const nx = -dy / len;
    const ny = dx / len;

    const s1 = toScreen(start.x, start.y);
    const s2 = toScreen(end.x, end.y);
    const c1 = toScreen(start.x + nx * offset, start.y + ny * offset);
    const c2 = toScreen(end.x + nx * offset, end.y + ny * offset);

    const extDx = c1.sx - s1.sx;
    const extDy = c1.sy - s1.sy;
    const extLen = Math.hypot(extDx, extDy);
    const hasExt = extLen > 1.5;
    const extUx = hasExt ? extDx / extLen : -(c2.sy - c1.sy) / (Math.hypot(c2.sx - c1.sx, c2.sy - c1.sy) || 1);
    const extUy = hasExt ? extDy / extLen : (c2.sx - c1.sx) / (Math.hypot(c2.sx - c1.sx, c2.sy - c1.sy) || 1);

    const strokeColor = options.isSelected
      ? isPaper
        ? '#0284c7'
        : '#38bdf8'
      : options.isHovered
        ? isPaper
          ? '#0284c7'
          : '#7dd3fc'
        : options.color;
    const dimFs = PAPER_MM_SPEC.dimFont * pxPerMm;
    const tickPx = PAPER_MM_SPEC.dimTick * pxPerMm;
    const extOver = PAPER_MM_SPEC.dimExtOvershoot * pxPerMm;
    const lineW = Math.max(0.75, 0.22 * pxPerMm);
    const tickW = Math.max(1.1, 0.36 * pxPerMm);

    const labelStr = len.toFixed(2);
    const layout = computeDimensionLabelLayout(
      { x: c1.sx, y: c1.sy },
      { x: c2.sx, y: c2.sy },
      extUx,
      extUy,
      labelStr.length * (dimFs * 0.62),
      PAPER_MM_SPEC.dimTextOffset * pxPerMm,
      dIdx
    );

    const mainDx = c2.sx - c1.sx;
    const mainDy = c2.sy - c1.sy;
    const mainLen = Math.hypot(mainDx, mainDy) || 1;
    const mainUx = mainDx / mainLen;
    const mainUy = mainDy / mainLen;
    const overPx = PAPER_MM_SPEC.dimOvershoot * pxPerMm;

    return (
      <g
        key={keyId}
        style={{
          cursor: activeTool === 'select' && !options.isPreview ? 'grab' : undefined,
          pointerEvents: options.isPreview ? 'none' : 'auto',
        }}
        onPointerDown={options.onPointerDown}
      >
        {/* Linhas de chamada (extensão) quando há afastamento */}
        {hasExt && (
          <>
            <line
              x1={s1.sx + extUx * (0.4 * pxPerMm)}
              y1={s1.sy + extUy * (0.4 * pxPerMm)}
              x2={c1.sx + extUx * extOver}
              y2={c1.sy + extUy * extOver}
              stroke={strokeColor}
              strokeOpacity={0.75}
              strokeWidth={Math.max(0.6, 0.15 * pxPerMm)}
            />
            <line
              x1={s2.sx + extUx * (0.4 * pxPerMm)}
              y1={s2.sy + extUy * (0.4 * pxPerMm)}
              x2={c2.sx + extUx * extOver}
              y2={c2.sy + extUy * extOver}
              stroke={strokeColor}
              strokeOpacity={0.75}
              strokeWidth={Math.max(0.6, 0.15 * pxPerMm)}
            />
          </>
        )}

        {/* Linha principal da cota com prolongamento técnico */}
        <line
          x1={c1.sx - mainUx * overPx}
          y1={c1.sy - mainUy * overPx}
          x2={c2.sx + mainUx * overPx}
          y2={c2.sy + mainUy * overPx}
          stroke={strokeColor}
          strokeWidth={options.isSelected ? lineW * 1.6 : options.isHovered ? lineW * 1.35 : lineW}
          strokeDasharray={options.isPreview ? '4,3' : undefined}
        />

        {/* Área invisível larga para clique/arraste confortável */}
        {!options.isPreview && (
          <line
            x1={c1.sx}
            y1={c1.sy}
            x2={c2.sx}
            y2={c2.sy}
            stroke="transparent"
            strokeWidth={Math.max(12, 2.8 * pxPerMm)}
          />
        )}

        {/* Ticks arquitetônicos a 45° */}
        <line
          x1={c1.sx - tickPx}
          y1={c1.sy + tickPx}
          x2={c1.sx + tickPx}
          y2={c1.sy - tickPx}
          stroke={strokeColor}
          strokeWidth={tickW}
        />
        <line
          x1={c2.sx - tickPx}
          y1={c2.sy + tickPx}
          x2={c2.sx + tickPx}
          y2={c2.sy - tickPx}
          stroke={strokeColor}
          strokeWidth={tickW}
        />

        {/* Linha líder fina para trechos curtos */}
        {layout.isTight && (
          <line
            x1={layout.leaderStart.x}
            y1={layout.leaderStart.y}
            x2={layout.leaderEnd.x}
            y2={layout.leaderEnd.y}
            stroke={strokeColor}
            strokeOpacity={0.75}
            strokeWidth={Math.max(0.5, 0.14 * pxPerMm)}
          />
        )}

        {/* Texto da medida em escala real de papel (2.0mm) */}
        {dimFs >= 2.2 && (
          <text
            transform={`translate(${layout.textX}, ${layout.textY}) rotate(${(layout.angleRad * 180) / Math.PI})`}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={dimFs}
            fontWeight="700"
            fill={options.isSelected ? (isPaper ? '#0284c7' : '#7dd3fc') : strokeColor}
            fontFamily="JetBrains Mono, monospace"
          >
            {labelStr}
          </text>
        )}
      </g>
    );
  };

  const startDrag = useCallback((nextDrag: SiteDragState) => {
    dragStateRef.current = nextDrag;
    setDragState(nextDrag);
  }, []);

  const openContextMenuFor = useCallback(
    (e: React.PointerEvent, targetId?: string) => {
      const w = screenToWorld(e.clientX, e.clientY);
      let targets: string[] = [];
      if (targetId) {
        if (selectedElementIds.includes(targetId)) {
          targets = [...selectedElementIds];
        } else {
          bimStore.setSelectedElementIds([targetId]);
          targets = [targetId];
        }
      } else if (selectedElementIds.length > 0) {
        targets = [...selectedElementIds];
      }
      setContextMenu({ x: e.clientX, y: e.clientY, worldPos: w, targetIds: targets });
    },
    [selectedElementIds]
  );

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Botão do meio: Pan ou Duplo Clique para enquadrar
    if (e.button === 1) {
      e.preventDefault();
      setContextMenu(null);
      const now = e.timeStamp;
      if (now - lastMidRef.current < 350) {
        lastMidRef.current = 0;
        fitView();
        return;
      }
      lastMidRef.current = now;
      isPanningRef.current = true;
      dragStartRef.current = { mx: e.clientX, my: e.clientY, px: panRef.current.x, py: panRef.current.y };
      return;
    }

    // Botão direito: arrasto mantém Pan; clique curto (< 5px) abre Menu de Contexto no pointerUp!
    if (e.button === 2) {
      e.preventDefault();
      setContextMenu(null);
      if (dimP1 || dimP2 || transformBasePt) {
        setDimP1(null);
        setDimP2(null);
        setTransformBasePt(null);
        rightClickStartRef.current = null;
      } else {
        rightClickStartRef.current = { x: e.clientX, y: e.clientY };
        isPanningRef.current = true;
        dragStartRef.current = { mx: e.clientX, my: e.clientY, px: panRef.current.x, py: panRef.current.y };
      }
      return;
    }

    if (e.button !== 0) return;
    if (contextMenu) setContextMenu(null);

    const raw = screenToWorld(e.clientX, e.clientY);
    const snap = computeSiteSnap(raw, dimP1 || transformBasePt, e.shiftKey);
    const pt = snap.point;

    // 00. Modo Croqui (Editar Limite de Lote ou Telhado na Situação)
    if (sketchEdit) {
      if (sketchEdit.redrawMode) {
        if (sketchEdit.closed && sketchEdit.points.length >= 3) {
          const s0 = toScreen(sketchEdit.points[0].x, sketchEdit.points[0].y);
          const rect = containerRef.current?.getBoundingClientRect();
          if (rect) {
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            if (Math.hypot(sx - s0.sx, sy - s0.sy) <= 13) {
              bimStore.setSketchRedrawMode(false);
              return;
            }
          }
        }
        bimStore.updateSketchPoints([...sketchEdit.points, { ...pt }], sketchEdit.points.length);
      } else {
        bimStore.setSketchSelectedVertex(null);
      }
      return;
    }

    // 0. Ferramentas Transformar (MV / CO / RO / MM / AR) diretamente na Situação
    if (
      (activeTool === 'move' ||
        activeTool === 'copy' ||
        activeTool === 'rotate' ||
        activeTool === 'mirror' ||
        activeTool === 'array') &&
      selectedElementIds.length > 0
    ) {
      if (!transformBasePt) {
        setTransformBasePt(pt);
      } else {
        if (activeTool === 'move') {
          bimStore.moveElements(selectedElementIds, { x: pt.x - transformBasePt.x, y: pt.y - transformBasePt.y }, true);
          setTransformBasePt(null);
          bimStore.setActiveTool('select');
        } else if (activeTool === 'copy') {
          bimStore.copyElements(selectedElementIds, { x: pt.x - transformBasePt.x, y: pt.y - transformBasePt.y });
          if (!modifyOptions.copyMultiple) {
            setTransformBasePt(null);
            bimStore.setActiveTool('select');
          }
        } else if (activeTool === 'array') {
          bimStore.arrayElements(
            selectedElementIds,
            transformBasePt,
            pt,
            modifyOptions.arrayCount,
            modifyOptions.arrayMode
          );
          setTransformBasePt(null);
          bimStore.setActiveTool('select');
        } else if (activeTool === 'rotate') {
          const piv = computeElementsCentroid(selectedElementIds, elements) || transformBasePt;
          const a1 = Math.atan2(transformBasePt.y - piv.y, transformBasePt.x - piv.x);
          const a2 = Math.atan2(pt.y - piv.y, pt.x - piv.x);
          bimStore.rotateElements(selectedElementIds, piv, a2 - a1);
          setTransformBasePt(null);
          bimStore.setActiveTool('select');
        } else if (activeTool === 'mirror') {
          bimStore.mirrorElements(selectedElementIds, transformBasePt, pt, true);
          setTransformBasePt(null);
          bimStore.setActiveTool('select');
        }
      }
      return;
    }

    // 1. Ferramenta Cota Manual (3 cliques: P1 -> P2 -> Afastamento)
    if (activeTool === 'dimension') {
      if (!dimP1) {
        setDimP1(pt);
        setDimP2(null);
      } else if (!dimP2) {
        if (Math.hypot(pt.x - dimP1.x, pt.y - dimP1.y) > 0.05) {
          setDimP2(pt);
        }
      } else {
        const off = computeSignedPerpOffset(dimP1, dimP2, raw);
        const newDim: DimensionElement = {
          id: nextSiteId('dim-site'),
          type: 'dimension',
          start: dimP1,
          end: dimP2,
          offset: Number(off.toFixed(3)),
          levelId: groundLevelId,
          view: 'sitePlan',
        };
        bimStore.addDimension(newDim);
        bimStore.setSelectedElementIds([newDim.id]);
        setDimP1(null);
        setDimP2(null);
      }
      return;
    }

    // 2. Ferramenta Rosa dos Ventos
    if (activeTool === 'northArrow') {
      const existing = elements.northArrows[0];
      if (existing) {
        bimStore.updateElements([existing.id], 'northArrow', { position: pt });
        bimStore.setSelectedElementIds([existing.id]);
      } else {
        const newNa = {
          id: nextSiteId('na'),
          type: 'northArrow' as const,
          position: pt,
          rotation: 0,
          scale: 1,
          levelId: groundLevelId,
        };
        bimStore.addNorthArrow(newNa);
        bimStore.setSelectedElementIds([newNa.id]);
      }
      bimStore.setActiveTool('select');
      return;
    }

    // 3. Ferramenta Bloco (Fossa, Filtro, Sumidouro, Caixa d'Água)
    if (activeTool === 'block') {
      const blockType = defaults.block?.blockType || 'septic_tank';
      const cat = getBlockCatalogItem(blockType);
      const isWaterTank = blockType === 'water_tank';
      const topLvl = [...levels].sort((a, b) => b.elevation - a.elevation)[0] || levels[0];
      const newBlk = {
        id: nextSiteId('blk-site'),
        type: 'block' as const,
        blockType,
        position: pt,
        rotation: 0,
        width: cat.width || 1.2,
        depth: cat.depth || 1.2,
        height: cat.height || 1.0,
        elevationOffset: isWaterTank ? (cat.defaultElevationOffset ?? 2.86) : 0,
        label: cat.shortTag || '',
        levelId: isWaterTank ? topLvl?.id || groundLevelId : groundLevelId,
      };
      bimStore.addBlock(newBlk);
      bimStore.setSelectedElementIds([newBlk.id]);
      return;
    }

    // 4. Ferramenta Texto Livre da Situação
    if (activeTool === 'textNote') {
      const text = window.prompt('Texto da anotação na Planta de Situação:', 'ÁREA PERMEÁVEL');
      if (text && text.trim()) {
        const newTn = {
          id: nextSiteId('txt-site'),
          type: 'textNote' as const,
          position: pt,
          text: text.trim(),
          fontSize: defaults.textNote?.fontSize || 12,
          color: defaults.textNote?.color || '#0f172a',
          levelId: groundLevelId,
          view: 'sitePlan' as const,
        };
        bimStore.addTextNote(newTn);
        bimStore.setSelectedElementIds([newTn.id]);
      }
      bimStore.setActiveTool('select');
      return;
    }

    // 5. Clique em espaço vazio no modo Selecionar: limpa seleção
    if (activeTool === 'select') {
      setSelectedAutoDim(null);
      bimStore.clearSelection();
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isPanningRef.current) {
      if ((e.buttons & 4) === 0 && (e.buttons & 2) === 0) {
        isPanningRef.current = false;
        return;
      }
      const nextP = {
        x: dragStartRef.current.px + (e.clientX - dragStartRef.current.mx),
        y: dragStartRef.current.py + (e.clientY - dragStartRef.current.my),
      };
      panRef.current = nextP;
      setPan(nextP);
      return;
    }

    const raw = screenToWorld(e.clientX, e.clientY);
    setCursorWorld(raw);

    if (dragStateRef.current) {
      const ds = dragStateRef.current;
      if (ds.mode === 'drag_sketch_vertex') {
        if (sketchEdit) {
          const snap = computeSiteSnap(raw, null, e.shiftKey);
          const target = snap.point;
          const nextPts = ds.origPoints.map((p, idx) => (idx === ds.index ? { ...target } : { ...p }));
          bimStore.updateSketchPoints(nextPts, ds.index);
          setSnappedPt(target);
        }
      } else if (ds.mode === 'drag_sketch_edge') {
        if (sketchEdit) {
          const snap = computeSiteSnap(raw, null, e.shiftKey);
          const cur = snap.point;
          const delta = { x: cur.x - ds.startWorld.x, y: cur.y - ds.startWorld.y };
          const nextPts = dragPolygonEdge(ds.origPoints, ds.index, delta, sketchEdit.closed);
          bimStore.updateSketchPoints(nextPts);
        }
      } else if (ds.mode === 'drag_crop_edge') {
        const minSpan = 1.5;
        const nextBox: CropBox2D = { ...ds.currentBox };
        if (ds.edge === 'left') nextBox.minX = Math.min(nextBox.maxX - minSpan, raw.x);
        else if (ds.edge === 'right') nextBox.maxX = Math.max(nextBox.minX + minSpan, raw.x);
        else if (ds.edge === 'top') nextBox.maxY = Math.max(nextBox.minY + minSpan, raw.y);
        else if (ds.edge === 'bottom') nextBox.minY = Math.min(nextBox.maxY - minSpan, raw.y);
        const norm = normalizeCropBox(nextBox, minSpan);
        const updated: SiteDragState = { mode: 'drag_crop_edge', edge: ds.edge, currentBox: norm };
        dragStateRef.current = updated;
        setDragState(updated);
        bimStore.updateViewSettings('sitePlan', undefined, { cropBox: norm }, false);
      } else if (ds.mode === 'drag_auto_dim' || ds.mode === 'drag_manual_dim') {
        const nextOff = Number(computeSignedPerpOffset(ds.start, ds.end, raw).toFixed(3));
        const updated = { ...ds, currentOffset: nextOff };
        dragStateRef.current = updated;
        setDragState(updated);
      } else {
        const dx = raw.x - ds.startWorld.x;
        const dy = raw.y - ds.startWorld.y;
        const nextPos = {
          x: Number((ds.initialPos.x + dx).toFixed(3)),
          y: Number((ds.initialPos.y + dy).toFixed(3)),
        };
        const updated = { ...ds, currentPos: nextPos };
        dragStateRef.current = updated;
        setDragState(updated);
      }
      return;
    }

    if (activeTool === 'dimension' || activeTool === 'block' || activeTool === 'northArrow' || activeTool === 'textNote') {
      const snap = computeSiteSnap(raw, dimP1, e.shiftKey);
      setSnappedPt(snap.point);
      if (hoveredCandidatesRef.current.length > 0) {
        hoveredCandidatesRef.current = [];
        setHoveredCandidates([]);
        setHoveredTabIdx(0);
      }
    } else {
      if (snappedPt) setSnappedPt(null);
      if (activeTool === 'select') {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          setHoverScreenPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        }
        const nextList = collectSiteCandidates(raw);
        const prevList = hoveredCandidatesRef.current;
        const sameStack =
          prevList.length === nextList.length &&
          prevList.every((c, idx) => c.key === nextList[idx].key);
        if (!sameStack) {
          hoveredCandidatesRef.current = nextList;
          setHoveredCandidates(nextList);
          setHoveredTabIdx(0);
        }
      }
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const wasRight = e.button === 2 && rightClickStartRef.current !== null;
    const movePx =
      wasRight && rightClickStartRef.current
        ? Math.hypot(e.clientX - rightClickStartRef.current.x, e.clientY - rightClickStartRef.current.y)
        : 999;
    rightClickStartRef.current = null;
    isPanningRef.current = false;

    if (wasRight && movePx < 5) {
      // Hit-test rápido dos elementos da Situação para clique direito contextual
      const w = screenToWorld(e.clientX, e.clientY);
      let hitId: string | undefined;
      for (const b of siteData.infraBlocks) {
        if (Math.hypot(w.x - b.position.x, w.y - b.position.y) <= Math.max(0.85, b.width / 2 + 0.25)) {
          hitId = b.id;
          break;
        }
      }
      if (!hitId && siteData.northArrow.id) {
        if (Math.hypot(w.x - siteData.northArrow.position.x, w.y - siteData.northArrow.position.y) <= 1.1) {
          hitId = siteData.northArrow.id;
        }
      }
      if (!hitId) {
        for (const tn of siteData.siteTextNotes) {
          if (Math.hypot(w.x - tn.position.x, w.y - tn.position.y) <= 1.0) {
            hitId = tn.id;
            break;
          }
        }
      }
      if (!hitId) {
        for (let ri = siteData.roofOverlays.length - 1; ri >= 0; ri--) {
          const { id, overlay } = siteData.roofOverlays[ri];
          const poly = overlay.eavesPolygon;
          let inside = false;
          for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
            if (yi > w.y !== yj > w.y && w.x < ((xj - xi) * (w.y - yi)) / (yj - yi || 1e-9) + xi) inside = !inside;
          }
          if (inside) {
            hitId = id;
            break;
          }
        }
      }
      if (!hitId && siteData.lots.length > 0) {
        const lot = siteData.lots[0];
        if (w.x >= lot.bbox.minX && w.x <= lot.bbox.maxX && w.y >= lot.bbox.minY && w.y <= lot.bbox.maxY) {
          hitId = lot.id;
        }
      }
      openContextMenuFor(e, hitId);
      return;
    }

    const ds = dragStateRef.current;
    if (!ds) return;

    if (ds.mode === 'drag_sketch_vertex' || ds.mode === 'drag_sketch_edge') {
      // Estado já atualizado ao vivo em sketchEdit; confirmação via Concluir/Enter
    } else if (ds.mode === 'drag_crop_edge') {
      bimStore.updateViewSettings('sitePlan', undefined, { cropBox: ds.currentBox }, true);
    } else if (ds.mode === 'drag_auto_dim') {
      if (Math.abs(ds.currentOffset - ds.initialOffset) > 0.02) {
        updateAutoDimOverride(ds.lotId, ds.key, { offset: ds.currentOffset });
      }
    } else if (ds.mode === 'drag_manual_dim') {
      if (Math.abs(ds.currentOffset - ds.initialOffset) > 0.02) {
        bimStore.updateElements([ds.dimId], 'dimension', { offset: ds.currentOffset });
      }
    } else if (ds.mode === 'drag_block') {
      if (Math.hypot(ds.currentPos.x - ds.initialPos.x, ds.currentPos.y - ds.initialPos.y) > 0.02) {
        bimStore.updateElements([ds.elementId], 'block', { position: ds.currentPos });
      }
    } else if (ds.mode === 'drag_north') {
      if (Math.hypot(ds.currentPos.x - ds.initialPos.x, ds.currentPos.y - ds.initialPos.y) > 0.02) {
        bimStore.updateElements([ds.elementId], 'northArrow', { position: ds.currentPos });
      }
    } else if (ds.mode === 'drag_text') {
      if (Math.hypot(ds.currentPos.x - ds.initialPos.x, ds.currentPos.y - ds.initialPos.y) > 0.02) {
        bimStore.updateElements([ds.elementId], 'textNote', { position: ds.currentPos });
      }
    }

    dragStateRef.current = null;
    setDragState(null);
  };

  const statusHint =
    activeTool === 'dimension'
      ? !dimP1
        ? 'Cota: clique no 1º ponto (com snap em cantos do lote, beirais e blocos)'
        : !dimP2
          ? 'Cota: clique no 2º ponto (segure Shift para ortogonal)'
          : 'Cota: mova o mouse para definir o afastamento e clique para fixar'
      : activeTool === 'northArrow'
        ? 'Norte: clique para posicionar a Rosa dos Ventos'
        : activeTool === 'block'
          ? 'Bloco: clique para inserir Fossa / Filtro / Sumidouro / Caixa d\'Água'
          : activeTool === 'textNote'
            ? 'Texto: clique no local desejado para adicionar legenda na Situação'
            : selectedAutoDim
              ? 'Cota automática selecionada: arraste para ajustar o afastamento ou pressione Delete para ocultar'
              : 'Clique para selecionar ou arrastar cotas, blocos e Norte • Botão do meio: Pan / Duplo clique: Enquadrar';

  return (
    <div
      ref={containerRef}
      onAuxClick={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handleCanvasPointerMove}
      onPointerUp={handleCanvasPointerUp}
      onPointerLeave={() => {
        if (hoveredCandidatesRef.current.length > 0) {
          hoveredCandidatesRef.current = [];
          setHoveredCandidates([]);
          setHoveredTabIdx(0);
        }
        setHoverScreenPos(null);
      }}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        backgroundColor: '#ffffff',
        backgroundImage:
          'linear-gradient(to right, rgba(15, 23, 42, 0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(15, 23, 42, 0.045) 1px, transparent 1px)',
        backgroundSize: `${Math.max(16, zoom)}px ${Math.max(16, zoom)}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        userSelect: 'none',
        cursor: dragState ? 'grabbing' : activeTool === 'select' ? 'default' : 'crosshair',
      }}
    >
      {/* Cabeçalho Flutuante da Vista com Ferramentas Rápidas */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          top: 12,
          left: 14,
          zIndex: 20,
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          padding: '6px 10px',
          borderRadius: 8,
          background: 'rgba(15, 23, 42, 0.94)',
          border: '1px solid var(--border-color)',
          fontSize: 12,
        }}
      >
        <Map size={14} color="var(--cad-cyan)" />
        <strong style={{ color: '#f8fafc' }}>Situação e Cobertura</strong>

        <div style={{ display: 'flex', gap: 4, marginLeft: 4 }}>
          <button
            onClick={() => {
              setDimP1(null);
              setDimP2(null);
              bimStore.setActiveTool('select');
            }}
            title="Selecionar e arrastar elementos / cotas (ESC)"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              background: activeTool === 'select' ? 'rgba(56, 189, 248, 0.22)' : 'transparent',
              color: activeTool === 'select' ? '#7dd3fc' : '#cbd5e1',
              border: `1px solid ${activeTool === 'select' ? 'rgba(56, 189, 248, 0.6)' : 'var(--border-color)'}`,
              borderRadius: 5,
              padding: '3px 7px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <MousePointer2 size={12} /> Selecionar
          </button>
          <button
            onClick={() => {
              setSelectedAutoDim(null);
              setDimP1(null);
              setDimP2(null);
              bimStore.setActiveTool('dimension');
            }}
            title="Inserir cota manual na Planta de Situação (DI)"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              background: activeTool === 'dimension' ? 'rgba(56, 189, 248, 0.22)' : 'transparent',
              color: activeTool === 'dimension' ? '#7dd3fc' : '#cbd5e1',
              border: `1px solid ${activeTool === 'dimension' ? 'rgba(56, 189, 248, 0.6)' : 'var(--border-color)'}`,
              borderRadius: 5,
              padding: '3px 7px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Ruler size={12} /> + Cota
          </button>
          <button
            onClick={() => {
              setSelectedAutoDim(null);
              bimStore.setActiveTool('textNote');
            }}
            title="Adicionar texto / anotação na Planta de Situação"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              background: activeTool === 'textNote' ? 'rgba(56, 189, 248, 0.22)' : 'transparent',
              color: activeTool === 'textNote' ? '#7dd3fc' : '#cbd5e1',
              border: `1px solid ${activeTool === 'textNote' ? 'rgba(56, 189, 248, 0.6)' : 'var(--border-color)'}`,
              borderRadius: 5,
              padding: '3px 7px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Type size={12} /> + Texto
          </button>
          <button
            onClick={() => bimStore.toggleRevealHidden()}
            title={
              revealHiddenMode
                ? 'Fechar modo Revelar Ocultos (RH)'
                : `Revelar Elementos Ocultos na Situação (RH)${hiddenCount > 0 ? ` — ${hiddenCount} oculto(s)` : ''}`
            }
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              background: revealHiddenMode ? 'rgba(236, 72, 153, 0.25)' : 'transparent',
              color: revealHiddenMode ? '#f9a8d4' : hiddenCount > 0 ? '#f472b6' : '#cbd5e1',
              border: `1px solid ${revealHiddenMode ? '#ec4899' : hiddenCount > 0 ? 'rgba(236, 72, 153, 0.5)' : 'var(--border-color)'}`,
              borderRadius: 5,
              padding: '3px 7px',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Lightbulb size={12} /> {hiddenCount > 0 ? hiddenCount : ''}
          </button>
          {siteData.hasAutoDimOverrides && (
            <button
              onClick={restoreAllAutoDims}
              title="Restaurar posição e visibilidade padrão de todas as cotas automáticas"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                background: 'rgba(245, 158, 11, 0.16)',
                color: '#fbbf24',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                borderRadius: 5,
                padding: '3px 7px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={11} /> Restaurar Cotas Auto
            </button>
          )}
        </div>

        <button
          onClick={() => {
            bimStore.openViewTab('plan');
            bimStore.setActiveTool('siteBoundary');
          }}
          style={{
            background: 'rgba(16, 185, 129, 0.16)',
            color: '#34d399',
            border: '1px solid rgba(16, 185, 129, 0.4)',
            borderRadius: 5,
            padding: '3px 8px',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          + Novo Terreno
        </button>

        <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
          <select
            value={siteViewCfg.visualStyle}
            onChange={(e) => bimStore.setViewVisualStyle('sitePlan', undefined, e.target.value as VisualStyle)}
            title="Estilo Visual da Situação e Cobertura (Modo Papel Revit / CAD Escuro)"
            style={{
              background: 'rgba(30, 41, 59, 0.9)',
              border: '1px solid var(--border-color)',
              color: '#e2e8f0',
              fontSize: 11,
              fontWeight: 600,
              padding: '2px 6px',
              borderRadius: 4,
              cursor: 'pointer',
              marginRight: 4,
            }}
          >
            <option value="hiddenLine">Papel (P&amp;B)</option>
            <option value="consistentColors">CAD Escuro</option>
            <option value="wireframe">Arame</option>
          </select>
          <button
            onClick={() => {
              const nz = Math.max(5, zoomRef.current / 1.2);
              zoomRef.current = nz;
              setZoom(nz);
            }}
            style={{ background: 'transparent', border: '1px solid var(--border-color)', color: '#cbd5e1', padding: 3, borderRadius: 4, cursor: 'pointer' }}
          >
            <ZoomOut size={12} />
          </button>
          <button
            onClick={fitView}
            style={{ background: 'transparent', border: '1px solid var(--border-color)', color: '#cbd5e1', padding: '3px 6px', borderRadius: 4, cursor: 'pointer' }}
          >
            <Maximize2 size={12} />
          </button>
          <button
            onClick={() => {
              const nz = Math.min(140, zoomRef.current * 1.2);
              zoomRef.current = nz;
              setZoom(nz);
            }}
            style={{ background: 'transparent', border: '1px solid var(--border-color)', color: '#cbd5e1', padding: 3, borderRadius: 4, cursor: 'pointer' }}
          >
            <ZoomIn size={12} />
          </button>
        </div>
      </div>

      {/* Dica de status na barra inferior */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          bottom: 12,
          left: 14,
          zIndex: 20,
          padding: '5px 10px',
          borderRadius: 6,
          background: 'rgba(15, 23, 42, 0.9)',
          border: '1px solid var(--border-color)',
          fontSize: 11,
          color: '#cbd5e1',
          pointerEvents: 'none',
        }}
      >
        {statusHint}
      </div>

      {/* Painel Resumo de Áreas Urbanísticas ao vivo à direita */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          top: 12,
          right: 14,
          zIndex: 20,
          width: 235,
          background: 'rgba(15, 23, 42, 0.94)',
          border: '1px solid var(--border-color)',
          borderRadius: 8,
          overflow: 'hidden',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        }}
      >
        <div
          style={{
            padding: '7px 10px',
            background: 'rgba(56, 189, 248, 0.12)',
            borderBottom: '1px solid var(--border-color)',
            fontSize: 11,
            fontWeight: 700,
            color: '#38bdf8',
          }}
        >
          QUADRO DE ÁREAS URBANÍSTICAS
        </div>
        <div style={{ padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {urban.rows.map((r) => (
            <div
              key={r.label}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 10.5,
                borderBottom: '1px solid rgba(51, 65, 85, 0.45)',
                paddingBottom: 3,
              }}
            >
              <span style={{ color: '#94a3b8' }}>{r.label}</span>
              <strong style={{ color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>{r.value}</strong>
            </div>
          ))}
        </div>
      </div>

      {/* SVG Vetorial da Planta de Situação e Cobertura (escala real de papel 1:200 — acompanha o zoom!) */}
      {(() => {
        const pxPerMm = zoom / 5; // Escala 1:200: 1m = 5mm de papel
        const streetFs = PAPER_MM_SPEC.siteStreetFont * pxPerMm;
        const neighborFs = PAPER_MM_SPEC.siteNeighborFont * pxPerMm;
        const infraBaseFs = PAPER_MM_SPEC.siteInfraFont * pxPerMm;
        const northFs = PAPER_MM_SPEC.siteNorthFont * pxPerMm;

        // Calcula o maior afastamento das cotas externas das divisas para manter Rua e Lotes Vizinhos sempre por fora
        const maxEdgeOffM = siteData.autoDimensions
          .filter((d) => d.kind === 'lotEdge')
          .reduce((acc, d) => {
            const eff =
              dragState?.mode === 'drag_auto_dim' && dragState.lotId === d.lotId && dragState.key === d.key
                ? dragState.currentOffset
                : d.offset;
            return Math.max(acc, Math.abs(eff));
          }, 1.05);
        const outerLabelOffPx = (maxEdgeOffM + 1.25) * zoom;

        const showSiteBlocks = isCategoryVisibleInView(siteViewCfg, 'blocks');
        const showSiteDims = isCategoryVisibleInView(siteViewCfg, 'dimensions');
        const showSiteTexts = isCategoryVisibleInView(siteViewCfg, 'textNotes');
        const cropBox = siteViewCfg.cropBox;
        const isCropActive = Boolean(siteViewCfg.cropEnabled && cropBox);
        const annotBox = cropBox
          ? getAnnotationCropBox(cropBox, siteViewCfg.scale, siteViewCfg.annotationCrop, siteViewCfg.annotationCropOffsetM)
          : null;
        const cropTL = cropBox ? toScreen(cropBox.minX, cropBox.maxY) : null;
        const cropBR = cropBox ? toScreen(cropBox.maxX, cropBox.minY) : null;
        const annotTL = annotBox ? toScreen(annotBox.minX, annotBox.maxY) : null;
        const annotBR = annotBox ? toScreen(annotBox.maxX, annotBox.minY) : null;

        return (
          <svg
            style={{ width: '100%', height: '100%', display: 'block' }}
            onPointerDownCapture={(e) => {
              // Se o usuário ciclou com Tab para um elemento abaixo, o clique seleciona/arrasta exatamente ele!
              if (e.button !== 0 || activeTool !== 'select' || hoveredTabIdx <= 0 || !activeHover) return;
              e.stopPropagation();
              const w = screenToWorld(e.clientX, e.clientY);
              if (activeHover.kind === 'auto_dim') {
                bimStore.clearSelection();
                setSelectedAutoDim({ lotId: activeHover.lotId, key: activeHover.dimKey });
                startDrag({
                  mode: 'drag_auto_dim',
                  lotId: activeHover.lotId,
                  key: activeHover.dimKey,
                  start: activeHover.dim.start,
                  end: activeHover.dim.end,
                  initialOffset: activeHover.dim.offset,
                  currentOffset: activeHover.dim.offset,
                });
              } else if (activeHover.kind === 'manual_dim') {
                setSelectedAutoDim(null);
                bimStore.setSelectedElementIds([activeHover.id]);
                startDrag({
                  mode: 'drag_manual_dim',
                  dimId: activeHover.id,
                  start: activeHover.dim.start,
                  end: activeHover.dim.end,
                  initialOffset: activeHover.dim.offset,
                  currentOffset: activeHover.dim.offset,
                });
              } else if (activeHover.kind === 'block') {
                const blk = siteData.infraBlocks.find((b) => b.id === activeHover.id);
                setSelectedAutoDim(null);
                bimStore.setSelectedElementIds([activeHover.id]);
                if (blk) {
                  startDrag({
                    mode: 'drag_block',
                    elementId: blk.id,
                    startWorld: w,
                    initialPos: { ...blk.position },
                    currentPos: { ...blk.position },
                  });
                }
              } else if (activeHover.kind === 'north') {
                setSelectedAutoDim(null);
                bimStore.setSelectedElementIds([activeHover.id]);
                startDrag({
                  mode: 'drag_north',
                  elementId: activeHover.id,
                  startWorld: w,
                  initialPos: { ...siteData.northArrow.position },
                  currentPos: { ...siteData.northArrow.position },
                });
              } else if (activeHover.kind === 'text') {
                const tn = siteData.siteTextNotes.find((t) => t.id === activeHover.id);
                setSelectedAutoDim(null);
                bimStore.setSelectedElementIds([activeHover.id]);
                if (tn) {
                  startDrag({
                    mode: 'drag_text',
                    elementId: tn.id,
                    startWorld: w,
                    initialPos: { ...tn.position },
                    currentPos: { ...tn.position },
                  });
                }
              } else {
                setSelectedAutoDim(null);
                bimStore.setSelectedElementIds([activeHover.id]);
              }
            }}
          >
            {/* Terrenos / Divisas (clicável para editar nome da rua e vizinhos no Painel de Propriedades) */}
            {isCropActive && cropTL && cropBR && annotTL && annotBR && (
              <defs>
                <clipPath id="site-model-crop">
                  <rect x={cropTL.sx} y={cropTL.sy} width={Math.max(1, cropBR.sx - cropTL.sx)} height={Math.max(1, cropBR.sy - cropTL.sy)} />
                </clipPath>
                <clipPath id="site-annot-crop">
                  <rect x={annotTL.sx} y={annotTL.sy} width={Math.max(1, annotBR.sx - annotTL.sx)} height={Math.max(1, annotBR.sy - annotTL.sy)} />
                </clipPath>
              </defs>
            )}
            <g clipPath={isCropActive ? 'url(#site-model-crop)' : undefined}>
            {siteData.lots.map((lot) => {
              const isLotSel = selectedElementIds.includes(lot.id);
              const isLotHover = !isLotSel && activeHover?.kind === 'lot' && activeHover.id === lot.id;
              const pts = lot.polygon.map((p) => {
                const s = toScreen(p.x, p.y);
                return `${s.sx},${s.sy}`;
              });
              const lotCx = (lot.bbox.minX + lot.bbox.maxX) / 2;
              const lotCy = (lot.bbox.minY + lot.bbox.maxY) / 2;
              const midTop = toScreen(lotCx, lot.bbox.maxY);
              const midBot = toScreen(lotCx, lot.bbox.minY);
              const midLeft = toScreen(lot.bbox.minX, lotCy);
              const midRight = toScreen(lot.bbox.maxX, lotCy);
              const streetPt =
                lot.streetSide === 'bottom'
                  ? { x: midBot.sx, y: midBot.sy + outerLabelOffPx }
                  : lot.streetSide === 'left'
                    ? { x: midLeft.sx - outerLabelOffPx, y: midLeft.sy }
                    : lot.streetSide === 'right'
                      ? { x: midRight.sx + outerLabelOffPx, y: midRight.sy }
                      : { x: midTop.sx, y: midTop.sy - outerLabelOffPx };

              return (
                <g key={lot.id}>
                  <polygon
                    points={pts.join(' ')}
                    fill={
                      isWire
                        ? 'none'
                        : isLotSel
                          ? 'rgba(2, 132, 199, 0.09)'
                          : isLotHover
                            ? 'rgba(2, 132, 199, 0.04)'
                            : isPaper
                              ? '#ffffff'
                              : '#f0fdf4'
                    }
                    stroke={
                      isLotSel || isLotHover
                        ? '#0284c7'
                        : isPaper
                          ? '#0f172a'
                          : '#15803d'
                    }
                    strokeWidth={Math.max(0.9, (isLotSel ? 0.65 : isLotHover ? 0.56 : 0.45) * pxPerMm)}
                    strokeDasharray={`${3.2 * pxPerMm},${1.4 * pxPerMm},${0.6 * pxPerMm},${1.4 * pxPerMm}`}
                    style={{ cursor: activeTool === 'select' ? 'pointer' : undefined }}
                    onPointerDown={(e) => {
                      if (sketchEdit || e.button !== 0 || activeTool !== 'select') return;
                      e.stopPropagation();
                      setSelectedAutoDim(null);
                      bimStore.setSelectedElementIds([lot.id]);
                    }}
                    onDoubleClick={(e) => {
                      if (sketchEdit || activeTool !== 'select') return;
                      e.stopPropagation();
                      bimStore.startSketchEdit(lot.id);
                    }}
                  />
                  {lot.streetName && streetFs >= 2.2 && (
                    <text
                      x={streetPt.x}
                      y={streetPt.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={streetFs}
                      fontWeight="bold"
                      fill="#0f172a"
                    >
                      {lot.streetName.toUpperCase()}
                    </text>
                  )}
                  {lot.leftNeighbor && neighborFs >= 2.2 && (
                    <text
                      x={midLeft.sx - outerLabelOffPx}
                      y={midLeft.sy}
                      textAnchor="end"
                      dominantBaseline="central"
                      fontSize={neighborFs}
                      fill="#475569"
                      fontWeight="600"
                    >
                      {lot.leftNeighbor}
                    </text>
                  )}
                  {lot.rightNeighbor && neighborFs >= 2.2 && (
                    <text
                      x={midRight.sx + outerLabelOffPx}
                      y={midRight.sy}
                      textAnchor="start"
                      dominantBaseline="central"
                      fontSize={neighborFs}
                      fill="#475569"
                      fontWeight="600"
                    >
                      {lot.rightNeighbor}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Projeção das paredes externas do térreo (tracejado sob a cobertura) */}
            {siteData.footprintWalls.map((w) => {
              const s1 = toScreen(w.start.x, w.start.y);
              const s2 = toScreen(w.end.x, w.end.y);
              return (
                <line
                  key={w.id}
                  x1={s1.sx}
                  y1={s1.sy}
                  x2={s2.sx}
                  y2={s2.sy}
                  stroke="#64748b"
                  strokeWidth={Math.max(0.8, w.thickness * zoom * 0.55)}
                  strokeDasharray={siteData.roofOverlays.length > 0 ? `${1.4 * pxPerMm},${1.0 * pxPerMm}` : undefined}
                />
              );
            })}

            {/* Coberturas / Telhados com cumeeiras, espigões e triângulos % (clicável para editar no Painel de Propriedades) */}
            {siteData.roofOverlays.map(({ id, overlay }) => {
              const isRoofSel = selectedElementIds.includes(id);
              const isRoofHover = !isRoofSel && activeHover?.kind === 'roof' && activeHover.id === id;
              return (
                <g
                  key={id}
                  style={{ cursor: activeTool === 'select' ? 'pointer' : undefined }}
                  onPointerDown={(e) => {
                    if (sketchEdit || e.button !== 0 || activeTool !== 'select') return;
                    e.stopPropagation();
                    setSelectedAutoDim(null);
                    bimStore.setSelectedElementIds([id]);
                  }}
                  onDoubleClick={(e) => {
                    if (sketchEdit || activeTool !== 'select') return;
                    e.stopPropagation();
                    bimStore.startSketchEdit(id);
                  }}
                >
                  <polygon
                    points={overlay.eavesPolygon
                      .map((p) => {
                        const s = toScreen(p.x, p.y);
                        return `${s.sx},${s.sy}`;
                      })
                      .join(' ')}
                    fill={
                      isWire
                        ? 'none'
                        : isRoofSel
                          ? 'rgba(2, 132, 199, 0.16)'
                          : isRoofHover
                            ? 'rgba(2, 132, 199, 0.08)'
                            : isPaper
                              ? '#f8fafc'
                              : '#fed7aa'
                    }
                    stroke={
                      isRoofSel || isRoofHover
                        ? '#0284c7'
                        : '#0f172a'
                    }
                    strokeWidth={Math.max(0.8, (isRoofSel ? 0.6 : isRoofHover ? 0.52 : 0.4) * pxPerMm)}
                  />
                  {[...overlay.ridgeLines, ...overlay.hipLines].map((ln, li) => {
                    const a = toScreen(ln.start.x, ln.start.y);
                    const b = toScreen(ln.end.x, ln.end.y);
                    return (
                      <line
                        key={li}
                        x1={a.sx}
                        y1={a.sy}
                        x2={b.sx}
                        y2={b.sy}
                        stroke={isPaper ? '#0f172a' : '#7c2d12'}
                        strokeWidth={Math.max(0.6, 0.28 * pxPerMm)}
                      />
                    );
                  })}
                  {overlay.slopeArrows.map((arr, ai) => {
                    const a = toScreen(arr.start.x, arr.start.y);
                    const b = toScreen(arr.end.x, arr.end.y);
                    const sym = computeRoofSlopeSymbolPaper(a.sx, a.sy, b.sx, b.sy, arr.label, pxPerMm);
                    if (!sym) return null;
                    const [tip, b1, b2] = sym.triangle;
                    return (
                      <g key={ai}>
                        <polygon
                          points={`${tip.x},${tip.y} ${b1.x},${b1.y} ${b2.x},${b2.y}`}
                          fill={isPaper ? '#0f172a' : '#c2410c'}
                        />
                        {sym.fontSizeMm >= 2.2 && (
                          <text
                            transform={`translate(${sym.textPos.x}, ${sym.textPos.y}) rotate(${sym.svgRotateDeg})`}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={sym.fontSizeMm}
                            fontWeight="700"
                            fill={isPaper ? '#0f172a' : '#9a3412'}
                          >
                            {sym.label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })}

            {/* Blocos externos arrastáveis (Caixa d'Água, Fossa, Filtro, Sumidouro) */}
            {(showSiteBlocks ? siteData.infraBlocks : []).map((b) => {
              const isDragging = dragState?.mode === 'drag_block' && dragState.elementId === b.id;
              const pos = isDragging ? dragState.currentPos : b.position;
              const isSel = selectedElementIds.includes(b.id);
              const isBlkHover = !isSel && activeHover?.kind === 'block' && activeHover.id === b.id;
              const c = toScreen(pos.x, pos.y);
              const r = Math.max(1.4 * pxPerMm, (b.width / 2) * zoom);
              const cat = getBlockCatalogItem(b.blockType);
              const rawTag = b.label || cat.shortTag || 'BL';
              const isTwoLine = rawTag.length > 5 && rawTag.includes('.');
              const parts = isTwoLine
                ? [rawTag.slice(0, rawTag.indexOf('.') + 1), rawTag.slice(rawTag.indexOf('.') + 1)]
                : [rawTag];
              const fs = Math.min(infraBaseFs, r * (isTwoLine ? 0.56 : 0.72));
              return (
                <g
                  key={b.id}
                  transform={`translate(${c.sx}, ${c.sy})`}
                  style={{ cursor: activeTool === 'select' ? 'grab' : undefined }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || activeTool !== 'select') return;
                    e.stopPropagation();
                    setSelectedAutoDim(null);
                    bimStore.setSelectedElementIds([b.id]);
                    const w = screenToWorld(e.clientX, e.clientY);
                    const nextDrag: SiteDragState = {
                      mode: 'drag_block',
                      elementId: b.id,
                      startWorld: w,
                      initialPos: { ...b.position },
                      currentPos: { ...b.position },
                    };
                    startDrag(nextDrag);
                  }}
                >
                  <circle
                    cx={0}
                    cy={0}
                    r={r}
                    fill={
                      isElementHiddenInView(b.id, siteVisKey, viewVisibility)
                        ? 'rgba(236, 72, 153, 0.28)'
                        : isSel
                          ? 'rgba(2, 132, 199, 0.14)'
                          : isBlkHover
                            ? 'rgba(2, 132, 199, 0.08)'
                            : isWire || isPaper
                              ? '#ffffff'
                              : b.blockType === 'water_tank'
                                ? '#e0f2fe'
                                : '#fef3c7'
                    }
                    stroke={
                      isElementHiddenInView(b.id, siteVisKey, viewVisibility)
                        ? '#ec4899'
                        : isSel || isBlkHover
                          ? '#0284c7'
                          : isPaper
                            ? '#0f172a'
                            : b.blockType === 'water_tank'
                              ? '#0284c7'
                              : '#b45309'
                    }
                    strokeWidth={Math.max(0.7, (isSel ? 0.48 : isBlkHover ? 0.42 : 0.3) * pxPerMm)}
                    strokeDasharray={b.blockType === 'water_tank' ? `${1.1 * pxPerMm},${0.7 * pxPerMm}` : undefined}
                  />
                  {fs >= 2.0 &&
                    (isTwoLine ? (
                      <>
                        <text textAnchor="middle" dominantBaseline="central" y={-fs * 0.52} fontSize={fs} fontWeight="bold" fill="#0f172a">
                          {parts[0]}
                        </text>
                        <text textAnchor="middle" dominantBaseline="central" y={fs * 0.55} fontSize={fs} fontWeight="bold" fill="#0f172a">
                          {parts[1]}
                        </text>
                      </>
                    ) : (
                      <text textAnchor="middle" dominantBaseline="central" y={0} fontSize={fs} fontWeight="bold" fill="#0f172a">
                        {rawTag}
                      </text>
                    ))}
                </g>
              );
            })}
            </g>

            {/* Camada de Anotações da Situação (com suporte a Recorte de Anotação + VG) */}
            <g clipPath={isCropActive ? 'url(#site-annot-crop)' : undefined}>
            {/* Cotas Automáticas (Divisas do Lote + Recuos) com visual completo de cota técnica — clicáveis e arrastáveis! */}
            {(showSiteDims ? siteData.autoDimensions : []).map((ad: SitePlanAutoDim, idx: number) => {
              const isDragging =
                dragState?.mode === 'drag_auto_dim' && dragState.lotId === ad.lotId && dragState.key === ad.key;
              const effOffset = isDragging ? dragState.currentOffset : ad.offset;
              const isSel = selectedAutoDim?.lotId === ad.lotId && selectedAutoDim?.key === ad.key;
              const isHover =
                !isSel &&
                activeHover?.kind === 'auto_dim' &&
                activeHover.lotId === ad.lotId &&
                activeHover.dimKey === ad.key;
              return renderSiteDimension(
                `auto-${ad.lotId}-${ad.key}`,
                ad.start,
                ad.end,
                effOffset,
                pxPerMm,
                idx,
                {
                  color: isPaper ? '#0f172a' : ad.kind === 'lotEdge' ? '#15803d' : '#0369a1',
                  isSelected: isSel,
                  isHovered: isHover,
                  onPointerDown: (e) => {
                    if (e.button !== 0 || activeTool !== 'select') return;
                    e.stopPropagation();
                    bimStore.clearSelection();
                    setSelectedAutoDim({ lotId: ad.lotId, key: ad.key });
                    const nextDrag: SiteDragState = {
                      mode: 'drag_auto_dim',
                      lotId: ad.lotId,
                      key: ad.key,
                      start: ad.start,
                      end: ad.end,
                      initialOffset: ad.offset,
                      currentOffset: ad.offset,
                    };
                    startDrag(nextDrag);
                  },
                }
              );
            })}

            {/* Cotas Manuais da Situação (view === 'sitePlan') — clicáveis, arrastáveis e deletáveis */}
            {(showSiteDims ? siteData.manualDimensions : []).map((dim, idx) => {
              const isDragging = dragState?.mode === 'drag_manual_dim' && dragState.dimId === dim.id;
              const effOffset = isDragging ? dragState.currentOffset : dim.offset;
              const isSel = selectedElementIds.includes(dim.id);
              const isHover = !isSel && activeHover?.kind === 'manual_dim' && activeHover.id === dim.id;
              return renderSiteDimension(
                dim.id,
                dim.start,
                dim.end,
                effOffset,
                pxPerMm,
                siteData.autoDimensions.length + idx,
                {
                  color: isPaper ? '#0f172a' : '#0369a1',
                  isSelected: isSel,
                  isHovered: isHover,
                  onPointerDown: (e) => {
                    if (e.button !== 0 || activeTool !== 'select') return;
                    e.stopPropagation();
                    setSelectedAutoDim(null);
                    bimStore.setSelectedElementIds([dim.id]);
                    const nextDrag: SiteDragState = {
                      mode: 'drag_manual_dim',
                      dimId: dim.id,
                      start: dim.start,
                      end: dim.end,
                      initialOffset: dim.offset,
                      currentOffset: dim.offset,
                    };
                    startDrag(nextDrag);
                  },
                }
              );
            })}

            {/* Preview ao vivo da nova cota manual */}
            {activeTool === 'dimension' && dimP1 && !dimP2 && (snappedPt || cursorWorld) && (() => {
              const p1s = toScreen(dimP1.x, dimP1.y);
              const p2w = snappedPt || cursorWorld!;
              const p2s = toScreen(p2w.x, p2w.y);
              return (
                <line
                  x1={p1s.sx}
                  y1={p1s.sy}
                  x2={p2s.sx}
                  y2={p2s.sy}
                  stroke="#38bdf8"
                  strokeWidth={1.5}
                  strokeDasharray="4,3"
                  style={{ pointerEvents: 'none' }}
                />
              );
            })()}
            {activeTool === 'dimension' && dimP1 && dimP2 && cursorWorld &&
              renderSiteDimension(
                'preview-site-dim',
                dimP1,
                dimP2,
                computeSignedPerpOffset(dimP1, dimP2, cursorWorld),
                pxPerMm,
                0,
                { color: '#38bdf8', isPreview: true }
              )}

            {/* Textos Livres da Situação (view === 'sitePlan') — arrastáveis */}
            {(showSiteTexts ? siteData.siteTextNotes : []).map((tn) => {
              const isDragging = dragState?.mode === 'drag_text' && dragState.elementId === tn.id;
              const pos = isDragging ? dragState.currentPos : tn.position;
              const isSel = selectedElementIds.includes(tn.id);
              const isTnHover = !isSel && activeHover?.kind === 'text' && activeHover.id === tn.id;
              const sc = toScreen(pos.x, pos.y);
              const fs = PAPER_MM_SPEC.textNoteBaseFont * ((tn.fontSize || 12) / 12) * pxPerMm;
              if (fs < 2.0) return null;
              return (
                <text
                  key={tn.id}
                  x={sc.sx}
                  y={sc.sy}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={fs}
                  fontWeight="700"
                  fill={isSel || isTnHover ? '#0284c7' : '#0f172a'}
                  style={{ cursor: activeTool === 'select' ? 'grab' : undefined }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || activeTool !== 'select') return;
                    e.stopPropagation();
                    setSelectedAutoDim(null);
                    bimStore.setSelectedElementIds([tn.id]);
                    const w = screenToWorld(e.clientX, e.clientY);
                    const nextDrag: SiteDragState = {
                      mode: 'drag_text',
                      elementId: tn.id,
                      startWorld: w,
                      initialPos: { ...tn.position },
                      currentPos: { ...tn.position },
                    };
                    startDrag(nextDrag);
                  }}
                >
                  {tn.text}
                </text>
              );
            })}

            {/* Seta de Norte (arrastável e selecionável para rotacionar/escalar no Painel de Propriedades) */}
            {(() => {
              const na = siteData.northArrow;
              const isDragging = Boolean(na.id && dragState?.mode === 'drag_north' && dragState.elementId === na.id);
              const pos = isDragging && dragState?.mode === 'drag_north' ? dragState.currentPos : na.position;
              const isSel = Boolean(na.id && selectedElementIds.includes(na.id));
              const isNaHover = Boolean(na.id && !isSel && activeHover?.kind === 'north' && activeHover.id === na.id);
              const sc = toScreen(pos.x, pos.y);
              const r = PAPER_MM_SPEC.siteNorthRadius * na.scale * pxPerMm;
              return (
                <g
                  transform={`translate(${sc.sx}, ${sc.sy}) rotate(${-na.rotation})`}
                  style={{ cursor: activeTool === 'select' && na.id ? 'grab' : undefined }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || activeTool !== 'select' || !na.id) return;
                    e.stopPropagation();
                    setSelectedAutoDim(null);
                    bimStore.setSelectedElementIds([na.id]);
                    const w = screenToWorld(e.clientX, e.clientY);
                    const nextDrag: SiteDragState = {
                      mode: 'drag_north',
                      elementId: na.id,
                      startWorld: w,
                      initialPos: { ...na.position },
                      currentPos: { ...na.position },
                    };
                    startDrag(nextDrag);
                  }}
                >
                  <circle
                    cx={0}
                    cy={0}
                    r={r}
                    fill={isSel || isNaHover ? 'rgba(2, 132, 199, 0.14)' : '#ffffff'}
                    stroke={isSel || isNaHover ? '#0284c7' : '#0f172a'}
                    strokeWidth={Math.max(0.6, (isSel ? 0.45 : isNaHover ? 0.38 : 0.28) * pxPerMm)}
                  />
                  <polygon points={`0,${-r} ${r * 0.45},${r * 0.35} 0,0`} fill={isPaper ? '#0f172a' : '#0284c7'} />
                  <polygon
                    points={`0,${-r} ${-r * 0.45},${r * 0.35} 0,0`}
                    fill="none"
                    stroke="#0f172a"
                    strokeWidth={Math.max(0.5, 0.24 * pxPerMm)}
                  />
                  {northFs >= 2.2 && (
                    <text x={0} y={-r - 1.1 * pxPerMm} textAnchor="middle" fontSize={northFs} fontWeight="bold" fill="#0f172a">
                      N
                    </text>
                  )}
                </g>
              );
            })()}
            </g>

            {/* Moldura da Região de Recorte + 4 Alças Azuis Arrastáveis (Topo/Base/Esq/Dir) */}
            {siteViewCfg.cropVisible && cropBox && cropTL && cropBR && (
              <g>
                {siteViewCfg.annotationCrop && annotTL && annotBR && (
                  <rect
                    x={annotTL.sx}
                    y={annotTL.sy}
                    width={Math.max(1, annotBR.sx - annotTL.sx)}
                    height={Math.max(1, annotBR.sy - annotTL.sy)}
                    fill="none"
                    stroke="rgba(71, 85, 105, 0.55)"
                    strokeWidth={1.1}
                    strokeDasharray="6,4"
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                <rect
                  x={cropTL.sx}
                  y={cropTL.sy}
                  width={Math.max(1, cropBR.sx - cropTL.sx)}
                  height={Math.max(1, cropBR.sy - cropTL.sy)}
                  fill="none"
                  stroke={dragState?.mode === 'drag_crop_edge' ? '#0284c7' : '#0f172a'}
                  strokeWidth={dragState?.mode === 'drag_crop_edge' ? 2.0 : 1.4}
                  style={{ pointerEvents: 'none' }}
                />
                {([
                  { edge: 'left' as const, cx: cropTL.sx, cy: (cropTL.sy + cropBR.sy) / 2, cursor: 'ew-resize' },
                  { edge: 'right' as const, cx: cropBR.sx, cy: (cropTL.sy + cropBR.sy) / 2, cursor: 'ew-resize' },
                  { edge: 'top' as const, cx: (cropTL.sx + cropBR.sx) / 2, cy: cropTL.sy, cursor: 'ns-resize' },
                  { edge: 'bottom' as const, cx: (cropTL.sx + cropBR.sx) / 2, cy: cropBR.sy, cursor: 'ns-resize' },
                ]).map((h) => (
                  <circle
                    key={h.edge}
                    cx={h.cx}
                    cy={h.cy}
                    r={dragState?.mode === 'drag_crop_edge' && dragState.edge === h.edge ? 6.5 : 5.2}
                    fill="#2563eb"
                    stroke="#ffffff"
                    strokeWidth={1.6}
                    style={{ cursor: h.cursor }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      startDrag({
                        mode: 'drag_crop_edge',
                        edge: h.edge,
                        currentBox: { ...cropBox },
                      });
                    }}
                  />
                ))}
              </g>
            )}

            {/* Modo Croqui (Editar Limite de Terreno/Lote ou Telhado — estilo Revit) */}
            {sketchEdit && (() => {
              const pts = sketchEdit.points;
              const sPts = pts.map((p) => toScreen(p.x, p.y));
              const edgeCount = sketchEdit.closed
                ? sketchEdit.redrawMode
                  ? Math.max(0, pts.length - 1)
                  : pts.length
                : Math.max(0, pts.length - 1);
              const areaM2 = sketchEdit.closed && pts.length >= 3 ? computePolygonAreaM2(pts) : 0;
              const ctr = sketchEdit.closed && pts.length >= 3 ? toScreen(computeInteriorLabelPoint(pts).x, computeInteriorLabelPoint(pts).y) : null;

              return (
                <g>
                  <rect
                    x={0}
                    y={0}
                    width="100%"
                    height="100%"
                    fill="rgba(255,255,255,0.42)"
                    style={{ pointerEvents: 'none' }}
                  />
                  {sketchEdit.closed && sPts.length >= 3 && (
                    <polygon
                      points={sPts.map((s) => `${s.sx},${s.sy}`).join(' ')}
                      fill="rgba(217, 70, 239, 0.12)"
                      stroke="none"
                      style={{ pointerEvents: 'none' }}
                    />
                  )}
                  {Array.from({ length: edgeCount }).map((_, i) => {
                    const j = (i + 1) % pts.length;
                    const a = sPts[i];
                    const b = sPts[j];
                    const edgeLen = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
                    const mx = (a.sx + b.sx) / 2;
                    const my = (a.sy + b.sy) / 2;
                    const scrLen = Math.hypot(b.sx - a.sx, b.sy - a.sy);
                    return (
                      <g key={`sk-edge-${i}`}>
                        <line
                          x1={a.sx}
                          y1={a.sy}
                          x2={b.sx}
                          y2={b.sy}
                          stroke="transparent"
                          strokeWidth={12}
                          style={{ cursor: sketchEdit.redrawMode ? 'crosshair' : 'grab' }}
                          onPointerDown={(e) => {
                            if (sketchEdit.redrawMode || e.button !== 0) return;
                            e.stopPropagation();
                            const w = screenToWorld(e.clientX, e.clientY);
                            startDrag({
                              mode: 'drag_sketch_edge',
                              index: i,
                              startWorld: w,
                              origPoints: pts.map((p) => ({ ...p })),
                            });
                          }}
                        />
                        <line
                          x1={a.sx}
                          y1={a.sy}
                          x2={b.sx}
                          y2={b.sy}
                          stroke="#d946ef"
                          strokeWidth={2.6}
                          style={{ pointerEvents: 'none' }}
                        />
                        {scrLen > 40 && (
                          <g style={{ pointerEvents: 'none' }}>
                            <rect x={mx - 22} y={my - 20} width={44} height={16} rx={3} fill="rgba(15,23,42,0.92)" stroke="#d946ef" strokeWidth={1} />
                            <text x={mx} y={my - 9} textAnchor="middle" fontSize={10} fontWeight={700} fill="#f5d0fe" fontFamily="JetBrains Mono, monospace">
                              {edgeLen.toFixed(2)}m
                            </text>
                          </g>
                        )}
                        {!sketchEdit.redrawMode && scrLen >= 28 && (
                          <g
                            style={{ cursor: 'copy' }}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return;
                              e.stopPropagation();
                              const midW = { x: (pts[i].x + pts[j].x) / 2, y: (pts[i].y + pts[j].y) / 2 };
                              const inserted = insertPolygonVertex(pts, i, midW);
                              const newIdx = i + 1;
                              bimStore.updateSketchPoints(inserted, newIdx);
                              startDrag({
                                mode: 'drag_sketch_vertex',
                                index: newIdx,
                                origPoints: inserted.map((p) => ({ ...p })),
                              });
                            }}
                          >
                            <circle cx={mx} cy={my} r={7} fill="#ffffff" stroke="#d946ef" strokeWidth={1.6} />
                            <line x1={mx - 3.2} y1={my} x2={mx + 3.2} y2={my} stroke="#a21caf" strokeWidth={1.6} />
                            <line x1={mx} y1={my - 3.2} x2={mx} y2={my + 3.2} stroke="#a21caf" strokeWidth={1.6} />
                          </g>
                        )}
                      </g>
                    );
                  })}

                  {sketchEdit.redrawMode && sPts.length > 0 && cursorWorld && (() => {
                    const lastS = sPts[sPts.length - 1];
                    const curS = toScreen((snappedPt || cursorWorld).x, (snappedPt || cursorWorld).y);
                    return (
                      <g style={{ pointerEvents: 'none' }}>
                        <line x1={lastS.sx} y1={lastS.sy} x2={curS.sx} y2={curS.sy} stroke="#f0abfc" strokeWidth={2} strokeDasharray="6,4" />
                        {sketchEdit.closed && sPts.length >= 3 && (
                          <circle cx={sPts[0].sx} cy={sPts[0].sy} r={9} fill="none" stroke="#10b981" strokeWidth={2} />
                        )}
                      </g>
                    );
                  })()}

                  {sPts.map((sp, i) => {
                    const isSel = sketchEdit.selectedVertexIndex === i;
                    const sz = isSel ? 11 : 9;
                    return (
                      <rect
                        key={`sk-v-${i}`}
                        x={sp.sx - sz / 2}
                        y={sp.sy - sz / 2}
                        width={sz}
                        height={sz}
                        fill={isSel ? '#f59e0b' : '#ffffff'}
                        stroke={isSel ? '#0f172a' : '#a21caf'}
                        strokeWidth={2}
                        style={{ cursor: sketchEdit.redrawMode ? 'crosshair' : 'move' }}
                        onPointerDown={(e) => {
                          if (sketchEdit.redrawMode) return;
                          if (e.button === 2) {
                            e.preventDefault();
                            e.stopPropagation();
                            const nextPts = removePolygonVertex(pts, i, sketchEdit.closed);
                            if (nextPts) bimStore.updateSketchPoints(nextPts, null);
                            return;
                          }
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          bimStore.setSketchSelectedVertex(i);
                          startDrag({
                            mode: 'drag_sketch_vertex',
                            index: i,
                            origPoints: pts.map((p) => ({ ...p })),
                          });
                        }}
                      />
                    );
                  })}

                  {ctr && (
                    <g style={{ pointerEvents: 'none' }}>
                      <rect x={ctr.sx - 92} y={ctr.sy - 11} width={184} height={22} rx={5} fill="rgba(74,4,78,0.92)" stroke="#d946ef" strokeWidth={1.4} />
                      <text x={ctr.sx} y={ctr.sy + 3.5} textAnchor="middle" fontSize={11} fontWeight={700} fill="#fae8ff" fontFamily="Inter, sans-serif">
                        {sketchEdit.elementLabel} • {areaM2.toFixed(2)} m²
                      </text>
                    </g>
                  )}
                </g>
              );
            })()}

            {/* Indicador visual de Snap ao criar cota / bloco / norte */}
            {snappedPt && (activeTool === 'dimension' || activeTool === 'block' || activeTool === 'northArrow') && (() => {
              const sp = toScreen(snappedPt.x, snappedPt.y);
              return (
                <rect
                  x={sp.sx - 4}
                  y={sp.sy - 4}
                  width={8}
                  height={8}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth={1.6}
                  style={{ pointerEvents: 'none' }}
                />
              );
            })()}
          </svg>
        );
      })()}

      {/* Etiqueta discreta Hover + Tab estilo Revit */}
      {activeHover && hoverScreenPos && !dragState && activeTool === 'select' && (
        <div
          style={{
            position: 'absolute',
            left: Math.min((containerRef.current?.clientWidth || 800) - 240, hoverScreenPos.x + 14),
            top: Math.min((containerRef.current?.clientHeight || 600) - 34, hoverScreenPos.y + 18),
            zIndex: 35,
            pointerEvents: 'none',
            padding: '3px 8px',
            borderRadius: 5,
            background: 'rgba(15, 23, 42, 0.92)',
            border: `1px solid ${hoveredCandidates.length > 1 ? '#38bdf8' : 'rgba(148, 163, 184, 0.55)'}`,
            color: '#f8fafc',
            fontSize: 10.5,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            boxShadow: '0 4px 12px rgba(0,0,0,0.35)',
          }}
        >
          {hoveredCandidates.length > 1
            ? `${activeHover.label}  •  Tab (${Math.min(hoveredTabIdx, hoveredCandidates.length - 1) + 1}/${hoveredCandidates.length})`
            : activeHover.label}
        </div>
      )}

      {/* Borda Magenta quando o modo Lâmpada (Revelar Ocultos) está ativo na Situação */}
      {revealHiddenMode && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            border: '3px solid #ec4899',
            boxShadow: 'inset 0 0 18px rgba(236, 72, 153, 0.25)',
            zIndex: 45,
          }}
        />
      )}

      {/* Menu de Contexto Flutuante (Botão Direito estilo Revit) */}
      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          viewKey={siteVisKey}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
};
