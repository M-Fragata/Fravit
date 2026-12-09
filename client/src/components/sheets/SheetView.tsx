import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import {
  Download,
  Plus,
  Trash2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Table,
  Move,
  Layers,
  ChevronDown,
} from 'lucide-react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type {
  Sheet,
  SheetViewport,
  SheetSize,
  SheetOrientation,
  ViewportScale,
} from '../../cad-core/types';
import {
  pdfExportService,
  SHEET_DIMENSIONS,
  SCALE_RATIOS,
  computeStampLayout,
} from '../../services/pdfExportService';
import { getRoomLabelWorldPos } from '../../cad-core/geometry/roomDetection';
import { computeStairGeometry } from '../../cad-core/geometry/stairGeometry';
import { computeRoofOverlay2D } from '../../cad-core/geometry/roofGeometry';
import {
  formatElevationNBR,
  formatOpeningFractionTag,
  computeDoorTagWorldPos,
  computeWindowTagWorldPos,
  computeRoofSlopeSymbolPaper,
  isBlockVisibleInFloorPlan,
  getLowerLevelRoofsVisibleInPlan,
  resolveSectionSheetReference,
} from '../../cad-core/geometry/annotations2D';
import { computeDimensionLabelLayout } from '../../cad-core/geometry/revitDimension';
import { generateClippedHatchSegments } from '../../cad-core/geometry/hatchGeometry';
import { getBlockCatalogItem } from '../../cad-core/geometry/blockLibrary';
import {
  computePlanBounds,
  computeOrthoViewProjection,
  computeSitePlanData,
  computeViewportSizeMm,
} from '../../cad-core/geometry/sheetProjection';
import { computeUrbanMetrics, buildSanitationRows } from '../../cad-core/geometry/urbanMetrics';
import { resolveDimensionPoints } from '../../cad-core/geometry/associativeDimensions';
import {
  resolveViewSettings,
  VISUAL_STYLE_OPTIONS,
  PAPER_MM_SPEC,
  getViewVisibilityKey,
  resolveElementViewVisibility,
  isElementForceShownInView,
  isCategoryVisibleInView,
  getAnnotationCropBox,
  resolveCroppedBounds,
} from '../../cad-core/geometry/viewDisplay';
import type { VisualStyle } from '../../cad-core/types';

const DOOR_CAT_LABELS: Record<string, string> = {
  Giro: 'Porta Abrir',
  Dupla: 'Porta Dupla',
  Correr: 'Porta Correr',
  Pivotante: 'Pivotante',
  VaoLivre: 'Vão Livre',
};

const WIN_CAT_LABELS: Record<string, string> = {
  Correr: 'Jan. Correr',
  Basculante: 'Basculante',
  Fixo: 'Vidro Fixo',
};

const DEFAULT_SHEET_STAMP: Sheet['stamp'] = {
  municipalityHeader: 'PREFEITURA',
  projectTitle: 'PROJETO ARQUITETÔNICO',
  clientName: 'NOME DO PROPRIETÁRIO',
  clientCpf: '',
  authorName: 'NOME DO RESPONSÁVEL TÉCNICO',
  authorTitle: 'ENGENHEIRO CIVIL / ARQUITETO',
  authorRegistry: '',
  address: '',
  legalDeclaration:
    'Declaro sob as penas da lei que este projeto será fielmente executado conforme normas técnicas vigentes, sem prejuízo das demais cominações legais cíveis, administrativas e criminais quanto à regularidade das declarações prestadas.',
  sheetNumber: 'ÚNICA',
  sheetTitle: 'Planta Baixa, Cortes, Fachada, Cobertura e Situação',
  date: '',
  scale: 'INDICADA',
};

// Escala interna canônica (2px por milímetro real) escalada via CSS transform — elimina 100% de sobreposição/clipping em qualquer zoom
const PX_PER_MM = 2;

interface SheetViewProps {
  onOpenProjectInfo?: (tab?: 'info' | 'areas' | 'sanitation') => void;
}

export const SheetView: React.FC<SheetViewProps> = ({ onOpenProjectInfo }) => {
  const state = useBIM();
  const { sheets, activeSheetId, elements, levels, projectInfo, viewSettings, viewVisibility } = state;

  const currentSheet: Sheet | undefined =
    sheets.find((s) => s.id === activeSheetId) || sheets[0];

  const stamp = currentSheet?.stamp || DEFAULT_SHEET_STAMP;
  const sheetViewports = Array.isArray(currentSheet?.viewports) ? currentSheet.viewports : [];

  const urbanMetrics = useMemo(
    () => computeUrbanMetrics(elements, levels, projectInfo),
    [elements, levels, projectInfo]
  );
  const sanitationRows = useMemo(
    () => buildSanitationRows(projectInfo, elements.blocks),
    [projectInfo, elements.blocks]
  );

  const workspaceRef = useRef<HTMLDivElement>(null);

  // Fator de zoom (pixels por mm: 0.25 a 4.0) e Pan livre da folha no estilo Revit
  const [zoomMm, setZoomMm] = useState<number>(0.85);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 32, y: 24 });
  const zoomRef = useRef<number>(0.85);
  const panOffsetRef = useRef<{ x: number; y: number }>({ x: 32, y: 24 });
  const [isPanningSheet, setIsPanningSheet] = useState<boolean>(false);
  const isPanningSheetRef = useRef<boolean>(false);
  const panDragStartRef = useRef<{ mouseX: number; mouseY: number; panX: number; panY: number }>({
    mouseX: 0,
    mouseY: 0,
    panX: 0,
    panY: 0,
  });
  const lastMiddleClickRef = useRef<number>(0);

  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [showAddViewMenu, setShowAddViewMenu] = useState<boolean>(false);
  const [selectedVpId, setSelectedVpId] = useState<string | null>(null);
  const [isDragOverSheet, setIsDragOverSheet] = useState<boolean>(false);
  const [snapGuides, setSnapGuides] = useState<{ xMm?: number; yMm?: number }>({});

  // Arraste e Recorte (Crop) de Viewports na prancha
  const [draggingVpId, setDraggingVpId] = useState<string | null>(null);
  const dragStartPosRef = useRef<{ mouseX: number; mouseY: number; vpX: number; vpY: number; vpW: number; vpH: number }>({
    mouseX: 0,
    mouseY: 0,
    vpX: 0,
    vpY: 0,
    vpW: 0,
    vpH: 0,
  });
  const resizeActionRef = useRef<{
    vpId: string;
    corner: 'nw' | 'ne' | 'sw' | 'se';
    mouseX: number;
    mouseY: number;
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    zoomRef.current = zoomMm;
  }, [zoomMm]);

  useEffect(() => {
    panOffsetRef.current = panOffset;
  }, [panOffset]);

  // Dimensões nominais em mm da folha atual
  const dim = SHEET_DIMENSIONS[currentSheet?.size || 'A1'];
  const isLandscape = currentSheet?.orientation === 'landscape';
  const sheetWidthMm = isLandscape ? Math.max(dim.width, dim.height) : Math.min(dim.width, dim.height);
  const sheetHeightMm = isLandscape ? Math.min(dim.width, dim.height) : Math.max(dim.width, dim.height);

  const leftMarginMm = dim.leftMargin;
  const otherMarginMm = dim.otherMargin;
  const printableWidthMm = sheetWidthMm - leftMarginMm - otherMarginMm;
  const printableHeightMm = sheetHeightMm - otherMarginMm * 2;

  // Carimbo Padrão Prefeitura / ABNT NBR 13142 (faixa vertical de 185 × 287 mm no canto inferior direito)
  const stampLayout = computeStampLayout(sheetWidthMm, sheetHeightMm, leftMarginMm, otherMarginMm);
  const stampWidthMm = stampLayout.widthMm;
  const stampHeightMm = stampLayout.heightMm;
  const stampXMm = stampLayout.xMm;
  const stampYMm = stampLayout.yMm;
  const { hHeader, hMeta, hDesc, hTech, hDecl, hAuthorSign, hOwnerSign } = stampLayout.rows;
  const stampFontScale = Math.max(0.72, stampLayout.scaleH);

  // Auto-enquadramento centralizado da folha inteira na área útil
  const fitSheetToScreen = useCallback(() => {
    const ws = workspaceRef.current;
    if (!ws) return;
    const availW = Math.max(200, ws.clientWidth - 48);
    const availH = Math.max(200, ws.clientHeight - 48);
    const fit = Math.max(0.25, Math.min(2.0, Math.min(availW / sheetWidthMm, availH / sheetHeightMm)));
    const nextZoom = Math.round(fit * 100) / 100;
    const nextPan = {
      x: Math.round((ws.clientWidth - sheetWidthMm * nextZoom) / 2),
      y: Math.round((ws.clientHeight - sheetHeightMm * nextZoom) / 2),
    };
    zoomRef.current = nextZoom;
    panOffsetRef.current = nextPan;
    setZoomMm(nextZoom);
    setPanOffset(nextPan);
  }, [sheetWidthMm, sheetHeightMm]);

  useEffect(() => {
    const rafId = requestAnimationFrame(() => fitSheetToScreen());
    return () => cancelAnimationFrame(rafId);
  }, [fitSheetToScreen]);

  // Zoom suave centrado no cursor via Scroll (25% a 400%)
  useEffect(() => {
    const ws = workspaceRef.current;
    if (!ws) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = ws.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const oldZoom = zoomRef.current;
      const oldPan = panOffsetRef.current;
      const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
      const nextZoom = Math.max(0.25, Math.min(4.0, oldZoom * factor));
      const sheetX = (mx - oldPan.x) / oldZoom;
      const sheetY = (my - oldPan.y) / oldZoom;
      const nextPan = {
        x: mx - sheetX * nextZoom,
        y: my - sheetY * nextZoom,
      };
      zoomRef.current = nextZoom;
      panOffsetRef.current = nextPan;
      setZoomMm(nextZoom);
      setPanOffset(nextPan);
    };
    ws.addEventListener('wheel', onWheel, { passive: false });
    return () => ws.removeEventListener('wheel', onWheel);
  }, []);

  // Proteção anti-travamento de Pan/Drag + tecla Delete para remover viewport selecionada
  const stopSheetPan = useCallback(() => {
    if (isPanningSheetRef.current) {
      isPanningSheetRef.current = false;
      setIsPanningSheet(false);
    }
    if (resizeActionRef.current) {
      resizeActionRef.current = null;
    }
    setSnapGuides({});
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedVpId && currentSheet) {
        e.preventDefault();
        bimStore.removeViewport(currentSheet.id, selectedVpId);
        setSelectedVpId(null);
      } else if (e.key === 'Escape') {
        setSelectedVpId(null);
      }
    };
    window.addEventListener('pointerup', stopSheetPan);
    window.addEventListener('blur', stopSheetPan);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerup', stopSheetPan);
      window.removeEventListener('blur', stopSheetPan);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [stopSheetPan, selectedVpId, currentSheet]);

  const zoomAtCenter = (factor: number) => {
    const ws = workspaceRef.current;
    const oldZoom = zoomRef.current;
    const nextZoom = Math.max(0.25, Math.min(4.0, oldZoom * factor));
    if (!ws) {
      setZoomMm(nextZoom);
      return;
    }
    const cx = ws.clientWidth / 2;
    const cy = ws.clientHeight / 2;
    const oldPan = panOffsetRef.current;
    const sheetX = (cx - oldPan.x) / oldZoom;
    const sheetY = (cy - oldPan.y) / oldZoom;
    const nextPan = { x: cx - sheetX * nextZoom, y: cy - sheetY * nextZoom };
    zoomRef.current = nextZoom;
    panOffsetRef.current = nextPan;
    setZoomMm(nextZoom);
    setPanOffset(nextPan);
  };

  // Pan da folha com Botão do Meio (Scroll) + Duplo Clique para Enquadrar
  const handleWorkspacePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 1) {
      e.preventDefault();
      const now = Date.now();
      if (now - lastMiddleClickRef.current < 350) {
        lastMiddleClickRef.current = 0;
        fitSheetToScreen();
        return;
      }
      lastMiddleClickRef.current = now;
      isPanningSheetRef.current = true;
      setIsPanningSheet(true);
      panDragStartRef.current = {
        mouseX: e.clientX,
        mouseY: e.clientY,
        panX: panOffsetRef.current.x,
        panY: panOffsetRef.current.y,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }
    if (e.button === 0) {
      setSelectedVpId(null);
    }
  };

  const handleWorkspacePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isPanningSheetRef.current) {
      if ((e.buttons & 4) === 0) {
        stopSheetPan();
        return;
      }
      const nextPan = {
        x: panDragStartRef.current.panX + (e.clientX - panDragStartRef.current.mouseX),
        y: panDragStartRef.current.panY + (e.clientY - panDragStartRef.current.mouseY),
      };
      panOffsetRef.current = nextPan;
      setPanOffset(nextPan);
      return;
    }

    // Recorte / Redimensionamento de Viewport pelas alças dos cantos
    const rAct = resizeActionRef.current;
    if (rAct && currentSheet) {
      if ((e.buttons & 1) === 0) {
        resizeActionRef.current = null;
        return;
      }
      const dxMm = (e.clientX - rAct.mouseX) / zoomRef.current;
      const dyMm = (e.clientY - rAct.mouseY) / zoomRef.current;
      const minW = 45;
      const minH = 35;

      let nextX = rAct.x;
      let nextY = rAct.y;
      let nextW = rAct.width;
      let nextH = rAct.height;

      if (rAct.corner === 'se' || rAct.corner === 'ne') {
        nextW = Math.max(minW, Math.round(rAct.width + dxMm));
      } else {
        const clampedDx = Math.min(dxMm, rAct.width - minW);
        nextX = Math.max(2, Math.round(rAct.x + clampedDx));
        nextW = Math.max(minW, Math.round(rAct.width - (nextX - rAct.x)));
      }

      if (rAct.corner === 'se' || rAct.corner === 'sw') {
        nextH = Math.max(minH, Math.round(rAct.height + dyMm));
      } else {
        const clampedDy = Math.min(dyMm, rAct.height - minH);
        nextY = Math.max(2, Math.round(rAct.y + clampedDy));
        nextH = Math.max(minH, Math.round(rAct.height - (nextY - rAct.y)));
      }

      bimStore.updateViewport(currentSheet.id, rAct.vpId, {
        x: nextX,
        y: nextY,
        width: nextW,
        height: nextH,
      });
    }
  };

  const handleWorkspacePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    stopSheetPan();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const updateStampField = (patch: Partial<Sheet['stamp']>) => {
    if (!currentSheet) return;
    bimStore.updateSheet(currentSheet.id, {
      stamp: { ...stamp, ...patch },
    });
  };

  // Calcula dimensões reais em metros de qualquer vista para auto-dimensionar a viewport pela escala
  const getViewModelDimensionsM = useCallback(
    (type: SheetViewport['type'], targetId?: string): { widthM: number; heightM: number } => {
      const normalizedTarget = type === 'plan' ? targetId || levels[0]?.id : targetId;
      const cfg = resolveViewSettings(viewSettings, type, normalizedTarget);
      if (type === 'plan') {
        const b = resolveCroppedBounds(computePlanBounds(elements, normalizedTarget, levels), cfg);
        return { widthM: b.widthM, heightM: b.heightM };
      }
      if (type === 'section' || type === 'elevation') {
        const proj = computeOrthoViewProjection(type, targetId, elements, levels);
        const nat = {
          minX: proj.bounds.minU,
          maxX: proj.bounds.maxU,
          minY: proj.bounds.minZ,
          maxY: proj.bounds.maxZ,
          widthM: proj.bounds.widthM,
          heightM: proj.bounds.heightM,
          cx: proj.bounds.cu,
          cy: proj.bounds.cz,
        };
        const b = resolveCroppedBounds(nat, cfg);
        return { widthM: b.widthM, heightM: b.heightM };
      }
      if (type === 'sitePlan') {
        const sp = computeSitePlanData(elements, levels, viewVisibility);
        const b = resolveCroppedBounds(sp.bounds, cfg);
        return { widthM: b.widthM, heightM: b.heightM };
      }
      return { widthM: 12, heightM: 8 };
    },
    [elements, levels, viewSettings, viewVisibility]
  );

  // Inserir Viewport (via Drag & Drop ou botão "Inserir Vista") herdando a Escala configurada na Vista de origem
  const createAndInsertViewport = useCallback(
    (
      type: SheetViewport['type'],
      targetId?: string,
      name?: string,
      dropCenterMm?: { x: number; y: number }
    ) => {
      if (!currentSheet) return;
      const normalizedTarget = type === 'plan' ? targetId || levels[0]?.id : targetId;
      const { widthM, heightM } = getViewModelDimensionsM(type, normalizedTarget);
      const viewCfg = resolveViewSettings(viewSettings, type, normalizedTarget);
      const defaultScale: ViewportScale = viewCfg.scale;
      const { width, height } = computeViewportSizeMm(widthM, heightM, defaultScale, viewCfg.cropEnabled ? 4 : 16);

      const defaultX = 16 + (sheetViewports.length % 3) * 24;
      const defaultY = 16 + (sheetViewports.length % 3) * 24;
      const rawX = dropCenterMm ? Math.round(dropCenterMm.x - width / 2) : defaultX;
      const rawY = dropCenterMm ? Math.round(dropCenterMm.y - height / 2) : defaultY;
      const clampedX = Math.max(4, Math.min(Math.max(4, printableWidthMm - width - 4), rawX));
      const clampedY = Math.max(4, Math.min(Math.max(4, printableHeightMm - height - 18), rawY));

      const newVp: SheetViewport = {
        id: `vp-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        type,
        targetId: normalizedTarget,
        name:
          name ||
          (type === 'plan'
            ? 'Planta Baixa'
            : type === 'section'
              ? 'Corte'
              : type === 'elevation'
                ? 'Fachada'
                : type === 'sitePlan'
                  ? 'Situação e Cobertura'
                  : 'Vista 3D'),
        scale: defaultScale,
        x: clampedX,
        y: clampedY,
        width,
        height,
      };
      bimStore.addViewportToSheet(currentSheet.id, newVp);
      setSelectedVpId(newVp.id);
      setShowAddViewMenu(false);
    },
    [currentSheet, getViewModelDimensionsM, levels, viewSettings, printableWidthMm, printableHeightMm, sheetViewports.length]
  );

  // Drag & Drop vindo do Navegador de Projeto direto para a folha
  const handleWorkspaceDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (
      e.dataTransfer.types.includes('application/x-fravit-view') ||
      e.dataTransfer.types.includes('text/plain')
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!isDragOverSheet) setIsDragOverSheet(true);
    }
  };

  const handleWorkspaceDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target) {
      setIsDragOverSheet(false);
    }
  };

  const handleWorkspaceDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOverSheet(false);
    const raw =
      e.dataTransfer.getData('application/x-fravit-view') || e.dataTransfer.getData('text/plain');
    if (!raw || !workspaceRef.current) return;

    try {
      const payload = JSON.parse(raw) as {
        type: SheetViewport['type'];
        targetId?: string;
        name?: string;
      };
      if (!payload || !payload.type) return;

      const rect = workspaceRef.current.getBoundingClientRect();
      const dropSheetXMm = (e.clientX - rect.left - panOffsetRef.current.x) / zoomRef.current;
      const dropSheetYMm = (e.clientY - rect.top - panOffsetRef.current.y) / zoomRef.current;
      const printableDropX = dropSheetXMm - leftMarginMm;
      const printableDropY = dropSheetYMm - otherMarginMm;

      createAndInsertViewport(payload.type, payload.targetId, payload.name, {
        x: printableDropX,
        y: printableDropY,
      });
    } catch {
      // Ignora drops que não sejam vistas do Fravit
    }
  };

  // Agrupamento de quantitativos para a tabela de esquadrias
  const doorSchedule = useMemo(() => {
    const map = new Map<string, { code: string; label: string; width: number; height: number; count: number }>();
    let pIdx = 1;
    elements.doors.forEach((d) => {
      const cat = d.category || 'Giro';
      const key = `${cat}-${Math.round(d.width * 100)}x${Math.round(d.height * 100)}`;
      if (!map.has(key)) {
        map.set(key, {
          code: d.tagCode || `P${pIdx++}`,
          label: DOOR_CAT_LABELS[cat] || 'Porta',
          width: d.width,
          height: d.height,
          count: 0,
        });
      }
      map.get(key)!.count += 1;
    });
    return Array.from(map.values());
  }, [elements.doors]);

  const windowSchedule = useMemo(() => {
    const map = new Map<string, { code: string; label: string; width: number; height: number; sill: number; count: number }>();
    let jIdx = 1;
    elements.windows.forEach((w) => {
      const cat = w.category || 'Correr';
      const key = `${cat}-${Math.round(w.width * 100)}x${Math.round(w.height * 100)}x${Math.round(w.sillHeight * 100)}`;
      if (!map.has(key)) {
        map.set(key, {
          code: w.tagCode || `J${jIdx++}`,
          label: WIN_CAT_LABELS[cat] || 'Janela',
          width: w.width,
          height: w.height,
          sill: w.sillHeight,
          count: 0,
        });
      }
      map.get(key)!.count += 1;
    });
    return Array.from(map.values());
  }, [elements.windows]);

  // Manipulação de Arraste da Viewport com Guias Magnéticas de Alinhamento (estilo Revit)
  const handlePointerDownVp = (e: React.PointerEvent, vp: SheetViewport) => {
    if (e.button === 1) return; // deixa o botão do meio fazer Pan na folha!
    e.stopPropagation();
    setSelectedVpId(vp.id);
    if (e.button !== 0) return;
    setDraggingVpId(vp.id);
    dragStartPosRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      vpX: vp.x,
      vpY: vp.y,
      vpW: vp.width,
      vpH: vp.height,
    };
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMoveVp = (e: React.PointerEvent) => {
    if (!draggingVpId || !currentSheet) return;
    if ((e.buttons & 1) === 0) {
      setDraggingVpId(null);
      setSnapGuides({});
      return;
    }
    const dxMm = (e.clientX - dragStartPosRef.current.mouseX) / zoomRef.current;
    const dyMm = (e.clientY - dragStartPosRef.current.mouseY) / zoomRef.current;

    let newX = Math.round(dragStartPosRef.current.vpX + dxMm);
    let newY = Math.round(dragStartPosRef.current.vpY + dyMm);
    const vpW = dragStartPosRef.current.vpW;
    const vpH = dragStartPosRef.current.vpH;

    // Guias magnéticas contra outras viewports e contra a borda esquerda do carimbo
    const snapTol = 5;
    let guideX: number | undefined;
    let guideY: number | undefined;

    const xTargets: number[] = [stampXMm - leftMarginMm - 8];
    const yTargets: number[] = [];
    sheetViewports.forEach((other) => {
      if (other.id === draggingVpId) return;
      xTargets.push(other.x, other.x + other.width / 2, other.x + other.width);
      yTargets.push(other.y, other.y + other.height / 2, other.y + other.height);
    });

    const myXEdges = [
      { val: newX, offset: 0 },
      { val: newX + vpW / 2, offset: -vpW / 2 },
      { val: newX + vpW, offset: -vpW },
    ];
    for (const edge of myXEdges) {
      for (const tgt of xTargets) {
        if (Math.abs(edge.val - tgt) <= snapTol) {
          newX = Math.round(tgt + edge.offset);
          guideX = tgt;
          break;
        }
      }
      if (guideX !== undefined) break;
    }

    const myYEdges = [
      { val: newY, offset: 0 },
      { val: newY + vpH / 2, offset: -vpH / 2 },
      { val: newY + vpH, offset: -vpH },
    ];
    for (const edge of myYEdges) {
      for (const tgt of yTargets) {
        if (Math.abs(edge.val - tgt) <= snapTol) {
          newY = Math.round(tgt + edge.offset);
          guideY = tgt;
          break;
        }
      }
      if (guideY !== undefined) break;
    }

    setSnapGuides({ xMm: guideX, yMm: guideY });
    bimStore.updateViewport(currentSheet.id, draggingVpId, {
      x: Math.max(2, Math.min(Math.max(2, printableWidthMm - 30), newX)),
      y: Math.max(2, Math.min(Math.max(2, printableHeightMm - 30), newY)),
    });
  };

  const handlePointerUpVp = (e: React.PointerEvent) => {
    if (draggingVpId) {
      setDraggingVpId(null);
      setSnapGuides({});
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
    }
  };

  const handleStartResizeVp = (
    e: React.PointerEvent,
    vp: SheetViewport,
    corner: 'nw' | 'ne' | 'sw' | 'se'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedVpId(vp.id);
    resizeActionRef.current = {
      vpId: vp.id,
      corner,
      mouseX: e.clientX,
      mouseY: e.clientY,
      x: vp.x,
      y: vp.y,
      width: vp.width,
      height: vp.height,
    };
  };

  // Trocar escala da Viewport com sincronização bidirecional (atualiza a Vista de origem + todas as viewports vinculadas)
  const handleChangeViewportScale = (vp: SheetViewport, nextScale: ViewportScale) => {
    if (!currentSheet) return;
    const normalizedTarget = vp.type === 'plan' ? vp.targetId || levels[0]?.id : vp.targetId;
    bimStore.setViewScale(vp.type, normalizedTarget, nextScale);
  };

  // Trocar Estilo Visual da Viewport com sincronização bidirecional (Vista <-> Prancha <-> PDF)
  const handleChangeViewportVisualStyle = (vp: SheetViewport, nextStyle: VisualStyle) => {
    const normalizedTarget = vp.type === 'plan' ? vp.targetId || levels[0]?.id : vp.targetId;
    bimStore.setViewVisualStyle(vp.type, normalizedTarget, nextStyle);
  };

  // Exportação em PDF Real
  const handleExportPDF = () => {
    if (!currentSheet) return;
    setIsExporting(true);
    try {
      pdfExportService.exportSheetToPDF(
        { ...currentSheet, stamp, viewports: sheetViewports },
        elements,
        state.showOpeningTags,
        levels,
        projectInfo,
        viewSettings,
        sheets,
        viewVisibility
      );
    } catch (err) {
      console.error('Erro ao exportar PDF:', err);
    } finally {
      setTimeout(() => setIsExporting(false), 600);
    }
  };

  // Adicionar Viewport pelo botão de atalho na barra superior
  const handleAddViewport = (type: SheetViewport['type'], targetId?: string, name?: string) => {
    createAndInsertViewport(type, targetId, name);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: '#090d16' }}>
      {/* 1. Barra Superior de Controle da Prancha */}
      <div
        style={{
          height: '46px',
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-color)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 16px',
          gap: 12,
          zIndex: 20,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {/* Seletor de Prancha */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Layers size={15} color="var(--cad-cyan)" />
            <span style={{ fontSize: '12px', fontWeight: 700, color: '#f8fafc' }}>
              {currentSheet?.name || 'Prancha A101'}
            </span>
          </div>

          <div style={{ width: '1px', height: '18px', background: 'var(--border-color)' }} />

          {/* Formato da Folha (A1, A2, A3, A4) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '11px' }}>
            <span style={{ color: 'var(--text-muted)' }}>Tamanho:</span>
            <select
              value={currentSheet?.size || 'A1'}
              onChange={(e) =>
                currentSheet && bimStore.updateSheet(currentSheet.id, { size: e.target.value as SheetSize })
              }
              style={{
                background: 'var(--bg-card)',
                color: 'var(--text-main)',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-sm)',
                padding: '3px 8px',
                fontSize: '11px',
                fontWeight: 600,
                outline: 'none',
              }}
            >
              <option value="A1">A1 (841 x 594 mm)</option>
              <option value="A2">A2 (594 x 420 mm)</option>
              <option value="A3">A3 (420 x 297 mm)</option>
              <option value="A4">A4 (210 x 297 mm)</option>
            </select>
          </div>

          {/* Orientação */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '11px' }}>
            <span style={{ color: 'var(--text-muted)' }}>Orientação:</span>
            <select
              value={currentSheet?.orientation || 'landscape'}
              onChange={(e) =>
                currentSheet &&
                bimStore.updateSheet(currentSheet.id, { orientation: e.target.value as SheetOrientation })
              }
              style={{
                background: 'var(--bg-card)',
                color: 'var(--text-main)',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-sm)',
                padding: '3px 8px',
                fontSize: '11px',
                fontWeight: 600,
                outline: 'none',
              }}
            >
              <option value="landscape">Paisagem</option>
              <option value="portrait">Retrato</option>
            </select>
          </div>

          <div style={{ width: '1px', height: '18px', background: 'var(--border-color)' }} />

          {/* Inserir Vista (Dropdown) */}
          <div style={{ position: 'relative' }}>
            <button
              onClick={() => setShowAddViewMenu((prev) => !prev)}
              style={{
                background: 'rgba(56, 189, 248, 0.12)',
                color: 'var(--cad-cyan)',
                border: '1px solid rgba(56, 189, 248, 0.3)',
                padding: '4px 10px',
                borderRadius: 'var(--radius-sm)',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <Plus size={13} />
              <span>Inserir Vista</span>
              <ChevronDown size={11} />
            </button>

            {showAddViewMenu && (
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  marginTop: 4,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-color)',
                  borderRadius: 'var(--radius-md)',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
                  minWidth: '200px',
                  zIndex: 100,
                  padding: '6px',
                }}
              >
                <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', padding: '4px 8px' }}>
                  PLANTAS BAIXAS
                </div>
                {levels.map((lvl) => (
                  <button
                    key={lvl.id}
                    onClick={() => handleAddViewport('plan', lvl.id, `PLANTA BAIXA - ${lvl.name.toUpperCase()}`)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 8px',
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text-main)',
                      fontSize: '11px',
                      borderRadius: 'var(--radius-sm)',
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    {lvl.name} (Cota {lvl.elevation.toFixed(2)}m)
                  </button>
                ))}

                {elements.sections.length > 0 && (
                  <>
                    <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', padding: '6px 8px 4px' }}>
                      CORTES PARAMÉTRICOS
                    </div>
                    {elements.sections.map((sec) => (
                      <button
                        key={sec.id}
                        onClick={() => handleAddViewport('section', sec.id, `CORTE ${sec.name || 'A-A'}`)}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '6px 8px',
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--text-main)',
                          fontSize: '11px',
                          borderRadius: 'var(--radius-sm)',
                          cursor: 'pointer',
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                      >
                        Corte {sec.name || 'A-A'}
                      </button>
                    ))}
                  </>
                )}

                <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', padding: '6px 8px 4px' }}>
                  FACHADAS (ELEVAÇÕES)
                </div>
                {(
                  [
                    { dir: 'south', label: 'Fachada Frontal (Sul)' },
                    { dir: 'north', label: 'Fachada Posterior (Norte)' },
                    { dir: 'east', label: 'Fachada Lateral Dir. (Leste)' },
                    { dir: 'west', label: 'Fachada Lateral Esq. (Oeste)' },
                  ] as const
                ).map((el) => (
                  <button
                    key={el.dir}
                    onClick={() => handleAddViewport('elevation', el.dir, el.label)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 8px',
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text-main)',
                      fontSize: '11px',
                      borderRadius: 'var(--radius-sm)',
                      cursor: 'pointer',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    {el.label}
                  </button>
                ))}
                <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', padding: '6px 8px 4px' }}>
                  SITUAÇÃO E COBERTURA
                </div>
                <button
                  onClick={() => handleAddViewport('sitePlan', 'sitePlan', 'Situação e Cobertura')}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 8px',
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-main)',
                    fontSize: '11px',
                    borderRadius: 'var(--radius-sm)',
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  Situação e Cobertura (1:200)
                </button>
              </div>
            )}
          </div>

          {/* Toggles dos Quadros Normativos na Prancha (Áreas, Fossa/Sumidouro, Esquadrias) */}
          <button
            onClick={() =>
              currentSheet &&
              bimStore.updateSheet(currentSheet.id, { showAreaSchedule: !currentSheet.showAreaSchedule })
            }
            title="Exibir Quadro de Áreas Urbanísticas (TO, TP, Permeabilidade) acima do carimbo"
            style={{
              background: currentSheet?.showAreaSchedule ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
              color: currentSheet?.showAreaSchedule ? '#38bdf8' : 'var(--text-muted)',
              border: `1px solid ${currentSheet?.showAreaSchedule ? '#38bdf8' : 'var(--border-color)'}`,
              padding: '4px 8px',
              borderRadius: 'var(--radius-sm)',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Table size={12} />
            <span>Quadro Áreas</span>
          </button>

          <button
            onClick={() =>
              currentSheet &&
              bimStore.updateSheet(currentSheet.id, {
                showSanitationSchedule: !currentSheet.showSanitationSchedule,
              })
            }
            title="Exibir Tabela Fossa, Filtro e Sumidouro acima do carimbo"
            style={{
              background: currentSheet?.showSanitationSchedule ? 'rgba(245, 158, 11, 0.16)' : 'transparent',
              color: currentSheet?.showSanitationSchedule ? '#fbbf24' : 'var(--text-muted)',
              border: `1px solid ${currentSheet?.showSanitationSchedule ? '#f59e0b' : 'var(--border-color)'}`,
              padding: '4px 8px',
              borderRadius: 'var(--radius-sm)',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <span>Fossa/Sum.</span>
          </button>

          <button
            onClick={() =>
              currentSheet &&
              bimStore.updateSheet(currentSheet.id, { showSchedules: !currentSheet.showSchedules })
            }
            title="Exibir Quadro de Esquadrias"
            style={{
              background: currentSheet?.showSchedules ? 'rgba(34, 197, 94, 0.15)' : 'transparent',
              color: currentSheet?.showSchedules ? '#4ade80' : 'var(--text-muted)',
              border: `1px solid ${currentSheet?.showSchedules ? '#22c55e' : 'var(--border-color)'}`,
              padding: '4px 8px',
              borderRadius: 'var(--radius-sm)',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <span>Esquadrias</span>
          </button>

          {onOpenProjectInfo && (
            <button
              onClick={() => onOpenProjectInfo('info')}
              title="Editar Informações do Projeto, Quadro de Áreas e Fossa/Sumidouro"
              style={{
                background: 'rgba(148, 163, 184, 0.1)',
                color: '#e2e8f0',
                border: '1px solid var(--border-color)',
                padding: '4px 8px',
                borderRadius: 'var(--radius-sm)',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Info. Projeto
            </button>
          )}
        </div>

        {/* Controles de Zoom e Exportar PDF */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button
              onClick={() => zoomAtCenter(1 / 1.2)}
              title="Diminuir Zoom (Scroll)"
              style={{
                background: 'transparent',
                border: '1px solid var(--border-color)',
                color: 'var(--text-main)',
                padding: '4px',
                borderRadius: '3px',
                cursor: 'pointer',
                display: 'flex',
              }}
            >
              <ZoomOut size={13} />
            </button>
            <button
              onClick={fitSheetToScreen}
              title="Ajustar folha à tela (Duplo clique no scroll)"
              style={{
                background: 'transparent',
                border: '1px solid var(--border-color)',
                color: 'var(--text-main)',
                padding: '4px 8px',
                borderRadius: '3px',
                fontSize: '10px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Maximize2 size={11} />
              <span>{Math.round(zoomMm * 100)}%</span>
            </button>
            <button
              onClick={() => zoomAtCenter(1.2)}
              title="Aumentar Zoom até 400% (Scroll)"
              style={{
                background: 'transparent',
                border: '1px solid var(--border-color)',
                color: 'var(--text-main)',
                padding: '4px',
                borderRadius: '3px',
                cursor: 'pointer',
                display: 'flex',
              }}
            >
              <ZoomIn size={13} />
            </button>
          </div>

          <button
            onClick={handleExportPDF}
            disabled={isExporting}
            style={{
              background: '#2563eb',
              color: '#ffffff',
              border: 'none',
              padding: '5px 14px',
              borderRadius: 'var(--radius-sm)',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              boxShadow: '0 2px 8px rgba(37, 99, 235, 0.4)',
            }}
          >
            <Download size={14} />
            <span>{isExporting ? 'Gerando PDF...' : 'Exportar PDF 1:1'}</span>
          </button>
        </div>
      </div>

      {/* 2. Área de Trabalho Interativa da Folha (Zoom no Cursor 25%–400% + Pan no Scroll + Drag & Drop do Navegador) */}
      <div
        ref={workspaceRef}
        onPointerDown={handleWorkspacePointerDown}
        onPointerMove={handleWorkspacePointerMove}
        onPointerUp={handleWorkspacePointerUp}
        onPointerCancel={handleWorkspacePointerUp}
        onLostPointerCapture={handleWorkspacePointerUp}
        onAuxClick={(e) => e.preventDefault()}
        onDragOver={handleWorkspaceDragOver}
        onDragLeave={handleWorkspaceDragLeave}
        onDrop={handleWorkspaceDrop}
        style={{
          flex: 1,
          overflow: 'hidden',
          position: 'relative',
          background: '#0b1120',
          cursor: isPanningSheet ? 'grabbing' : 'default',
          userSelect: 'none',
        }}
      >
        {/* Pílula discreta de dica de navegação no canto inferior esquerdo */}
        <div
          style={{
            position: 'absolute',
            bottom: 12,
            left: 14,
            zIndex: 40,
            pointerEvents: 'none',
            background: 'rgba(15, 23, 42, 0.85)',
            border: '1px solid rgba(51, 65, 85, 0.7)',
            borderRadius: 6,
            padding: '4px 10px',
            fontSize: 10.5,
            color: '#94a3b8',
          }}
        >
          Scroll: Zoom ({Math.round(zoomMm * 100)}%) • Botão do Meio: Pan • Duplo clique no scroll: Ajustar • Arraste vistas do Navegador
        </div>

        {/* Folha de Papel posicionada via Pan + Zoom em coordenadas canônicas (PX_PER_MM = 2px/mm) */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: `${sheetWidthMm * PX_PER_MM}px`,
            height: `${sheetHeightMm * PX_PER_MM}px`,
            transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomMm / PX_PER_MM})`,
            transformOrigin: 'top left',
            background: '#ffffff',
            boxShadow: isDragOverSheet
              ? '0 0 0 4px #38bdf8, 0 12px 44px rgba(0,0,0,0.65)'
              : '0 10px 40px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.06)',
            boxSizing: 'border-box',
          }}
        >
          {/* Margem Interna NBR (Margem esquerda 25mm para fixação, demais normatizadas) */}
          <div
            style={{
              position: 'absolute',
              left: `${leftMarginMm * PX_PER_MM}px`,
              top: `${otherMarginMm * PX_PER_MM}px`,
              right: `${otherMarginMm * PX_PER_MM}px`,
              bottom: `${otherMarginMm * PX_PER_MM}px`,
              border: '1.5px solid #0f172a',
              boxSizing: 'border-box',
              pointerEvents: 'none',
            }}
          />

          {/* Feedback Visual de Drop do Navegador de Projeto */}
          {isDragOverSheet && (
            <div
              style={{
                position: 'absolute',
                left: `${leftMarginMm * PX_PER_MM}px`,
                top: `${otherMarginMm * PX_PER_MM}px`,
                right: `${otherMarginMm * PX_PER_MM}px`,
                bottom: `${otherMarginMm * PX_PER_MM}px`,
                background: 'rgba(56, 189, 248, 0.08)',
                border: '3px dashed #0284c7',
                pointerEvents: 'none',
                zIndex: 50,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <div
                style={{
                  background: '#0f172a',
                  color: '#38bdf8',
                  padding: '10px 20px',
                  borderRadius: 8,
                  fontSize: 18,
                  fontWeight: 700,
                  boxShadow: '0 6px 24px rgba(0,0,0,0.35)',
                }}
              >
                Solte aqui para inserir a vista na escala real
              </div>
            </div>
          )}

          {/* Guias Magnéticas de Alinhamento entre Viewports (estilo Revit) */}
          {snapGuides.xMm !== undefined && (
            <div
              style={{
                position: 'absolute',
                left: `${(leftMarginMm + snapGuides.xMm) * PX_PER_MM}px`,
                top: `${otherMarginMm * PX_PER_MM}px`,
                bottom: `${otherMarginMm * PX_PER_MM}px`,
                width: 0,
                borderLeft: '2px dashed #0284c7',
                pointerEvents: 'none',
                zIndex: 45,
              }}
            />
          )}
          {snapGuides.yMm !== undefined && (
            <div
              style={{
                position: 'absolute',
                top: `${(otherMarginMm + snapGuides.yMm) * PX_PER_MM}px`,
                left: `${leftMarginMm * PX_PER_MM}px`,
                right: `${otherMarginMm * PX_PER_MM}px`,
                height: 0,
                borderTop: '2px dashed #0284c7',
                pointerEvents: 'none',
                zIndex: 45,
              }}
            />
          )}

          {/* 3. Viewports Inseridas na Prancha */}
          {sheetViewports.map((vp, index) => {
            const vpXMm = leftMarginMm + vp.x;
            const vpYMm = otherMarginMm + vp.y;
            const vpWMm = vp.width;
            const vpHMm = vp.height;
            const isSelected = selectedVpId === vp.id;
            const mmPerMeter = SCALE_RATIOS[vp.scale] || 20;
            const normalizedVpTarget = vp.type === 'plan' ? vp.targetId || levels[0]?.id : vp.targetId;
            const vpViewCfg = resolveViewSettings(viewSettings, vp.type, normalizedVpTarget);
            const vpStyle = vpViewCfg.visualStyle;
            const isWire = vpStyle === 'wireframe';
            const isHidden = vpStyle === 'hiddenLine';
            const isColored = !isWire && !isHidden;

            return (
              <div
                key={vp.id}
                onPointerDown={(e) => handlePointerDownVp(e, vp)}
                onPointerMove={handlePointerMoveVp}
                onPointerUp={handlePointerUpVp}
                style={{
                  position: 'absolute',
                  left: `${vpXMm * PX_PER_MM}px`,
                  top: `${vpYMm * PX_PER_MM}px`,
                  width: `${vpWMm * PX_PER_MM}px`,
                  height: `${vpHMm * PX_PER_MM}px`,
                  border: isSelected
                    ? '2px dashed #0284c7'
                    : vpViewCfg.cropVisible && !vpViewCfg.cropBox
                      ? '1px solid #334155'
                      : 'none',
                  background: 'transparent',
                  cursor: draggingVpId === vp.id ? 'grabbing' : 'grab',
                  boxShadow: isSelected ? '0 0 0 4px rgba(2, 132, 199, 0.14)' : 'none',
                }}
              >
                {/* Alças de Recorte / Redimensionamento (Crop Handles) nos 4 cantos quando selecionada */}
                {isSelected &&
                  (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                    <div
                      key={corner}
                      onPointerDown={(e) => handleStartResizeVp(e, vp, corner)}
                      title="Arraste para recortar / redimensionar a vista"
                      style={{
                        position: 'absolute',
                        width: 12,
                        height: 12,
                        background: '#ffffff',
                        border: '2px solid #0284c7',
                        borderRadius: 2,
                        zIndex: 35,
                        cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
                        left: corner === 'nw' || corner === 'sw' ? -6 : undefined,
                        right: corner === 'ne' || corner === 'se' ? -6 : undefined,
                        top: corner === 'nw' || corner === 'ne' ? -6 : undefined,
                        bottom: corner === 'sw' || corner === 'se' ? -6 : undefined,
                      }}
                    />
                  ))}

                {/* Cabeçalho Flutuante de Configuração da Viewport */}
                <div
                  style={{
                    position: 'absolute',
                    top: '-38px',
                    left: '0',
                    background: '#0f172a',
                    color: '#f8fafc',
                    padding: '4px 10px',
                    borderRadius: '5px',
                    fontSize: '13px',
                    fontWeight: 600,
                    display: isSelected ? 'flex' : 'none',
                    alignItems: 'center',
                    gap: 10,
                    zIndex: 35,
                    boxShadow: '0 4px 12px rgba(0,0,0,0.35)',
                    whiteSpace: 'nowrap',
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <Move size={13} color="#38bdf8" />
                  <input
                    value={vp.name}
                    onChange={(e) =>
                      currentSheet &&
                      bimStore.updateViewport(currentSheet.id, vp.id, { name: e.target.value })
                    }
                    style={{
                      background: 'transparent',
                      border: 'none',
                      borderBottom: '1px solid rgba(148, 163, 184, 0.35)',
                      color: '#f8fafc',
                      fontSize: '12px',
                      fontWeight: 600,
                      width: 165,
                      outline: 'none',
                    }}
                  />
                  <select
                    value={vp.scale}
                    onChange={(e) => handleChangeViewportScale(vp, e.target.value as ViewportScale)}
                    title="Escala da Vista (sincronizada com a Planta/Corte)"
                    style={{
                      background: '#1e293b',
                      color: '#38bdf8',
                      border: '1px solid #334155',
                      borderRadius: '3px',
                      fontSize: '12px',
                      padding: '2px 6px',
                    }}
                  >
                    <option value="1:25">1:25</option>
                    <option value="1:50">1:50</option>
                    <option value="1:100">1:100</option>
                    <option value="1:200">1:200</option>
                  </select>
                  <select
                    value={vpStyle}
                    onChange={(e) => handleChangeViewportVisualStyle(vp, e.target.value as VisualStyle)}
                    title="Estilo Visual (Revit — sincronizado com a Vista e PDF 1:1)"
                    style={{
                      background: '#1e293b',
                      color: '#e2e8f0',
                      border: '1px solid #334155',
                      borderRadius: '3px',
                      fontSize: '12px',
                      padding: '2px 6px',
                    }}
                  >
                    {VISUAL_STYLE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => {
                      if (!currentSheet) return;
                      bimStore.removeViewport(currentSheet.id, vp.id);
                      setSelectedVpId(null);
                    }}
                    title="Excluir Viewport (Delete)"
                    style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', display: 'flex' }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>

                {/* Conteúdo Gráfico Técnico 2D em Escala Vetorial (Planta Baixa, Corte, Fachada ou Situação/Cobertura) */}
                {(() => {
                  const vpCropBox = vpViewCfg.cropBox;
                  const vpCropActive = Boolean(vpViewCfg.cropEnabled && vpCropBox);
                  const vpAnnotCropBox = vpCropBox
                    ? getAnnotationCropBox(
                        vpCropBox,
                        vpViewCfg.scale,
                        vpViewCfg.annotationCrop,
                        vpViewCfg.annotationCropOffsetM
                      )
                    : null;
                  const modelClipId = `vp-crop-model-${vp.id}`;
                  const annotClipId = `vp-crop-annot-${vp.id}`;

                  if (vp.type === 'sitePlan') {
                    const siteData = computeSitePlanData(elements, levels, viewVisibility);
                    const effSiteBounds = resolveCroppedBounds(siteData.bounds, vpViewCfg);
                    const spTx = vpWMm / 2 - effSiteBounds.cx * mmPerMeter;
                    const spTy = vpHMm / 2 + effSiteBounds.cy * mmPerMeter;
                    const showSpBlocks = isCategoryVisibleInView(vpViewCfg, 'blocks');
                    const showSpDims = isCategoryVisibleInView(vpViewCfg, 'dimensions');
                    const showSpTexts = isCategoryVisibleInView(vpViewCfg, 'textNotes');

                    return (
                      <svg
                        style={{ width: '100%', height: '100%', overflow: 'hidden', display: 'block' }}
                        viewBox={`0 0 ${vpWMm} ${vpHMm}`}
                      >
                        <g transform={`translate(${spTx}, ${spTy})`}>
                          {vpCropActive && vpCropBox && vpAnnotCropBox && (
                            <defs>
                              <clipPath id={modelClipId}>
                                <rect
                                  x={vpCropBox.minX * mmPerMeter}
                                  y={-vpCropBox.maxY * mmPerMeter}
                                  width={Math.max(1, (vpCropBox.maxX - vpCropBox.minX) * mmPerMeter)}
                                  height={Math.max(1, (vpCropBox.maxY - vpCropBox.minY) * mmPerMeter)}
                                />
                              </clipPath>
                              <clipPath id={annotClipId}>
                                <rect
                                  x={vpAnnotCropBox.minX * mmPerMeter}
                                  y={-vpAnnotCropBox.maxY * mmPerMeter}
                                  width={Math.max(1, (vpAnnotCropBox.maxX - vpAnnotCropBox.minX) * mmPerMeter)}
                                  height={Math.max(1, (vpAnnotCropBox.maxY - vpAnnotCropBox.minY) * mmPerMeter)}
                                />
                              </clipPath>
                            </defs>
                          )}
                          <g clipPath={vpCropActive ? `url(#${modelClipId})` : undefined}>
                          {/* Lotes / Divisas (Rua e Vizinhos posicionados por fora das cotas externas das divisas) */}
                          {(() => {
                            const maxEdgeOffM = siteData.autoDimensions
                              .filter((d) => d.kind === 'lotEdge')
                              .reduce((acc, d) => Math.max(acc, Math.abs(d.offset)), 1.05);
                            const outerLabelOffMm = (maxEdgeOffM + 1.25) * mmPerMeter;
                            return siteData.lots.map((lot) => {
                              const midTop = { x: ((lot.bbox.minX + lot.bbox.maxX) / 2) * mmPerMeter, y: -lot.bbox.maxY * mmPerMeter };
                              const midBot = { x: ((lot.bbox.minX + lot.bbox.maxX) / 2) * mmPerMeter, y: -lot.bbox.minY * mmPerMeter };
                              const midLeft = { x: lot.bbox.minX * mmPerMeter, y: -((lot.bbox.minY + lot.bbox.maxY) / 2) * mmPerMeter };
                              const midRight = { x: lot.bbox.maxX * mmPerMeter, y: -((lot.bbox.minY + lot.bbox.maxY) / 2) * mmPerMeter };
                              const stPt =
                                lot.streetSide === 'bottom'
                                  ? { x: midBot.x, y: midBot.y + outerLabelOffMm }
                                  : lot.streetSide === 'left'
                                    ? { x: midLeft.x - outerLabelOffMm, y: midLeft.y }
                                    : lot.streetSide === 'right'
                                      ? { x: midRight.x + outerLabelOffMm, y: midRight.y }
                                      : { x: midTop.x, y: midTop.y - outerLabelOffMm };

                              return (
                                <g key={lot.id}>
                                  <polygon
                                    points={lot.polygon.map((p) => `${p.x * mmPerMeter},${-p.y * mmPerMeter}`).join(' ')}
                                    fill={isWire ? 'none' : isColored ? '#f0fdf4' : '#ffffff'}
                                    stroke="#0f172a"
                                    strokeWidth={0.55}
                                    strokeDasharray="3.5,1.4,0.6,1.4"
                                  />
                                  {lot.streetName && (
                                    <text
                                      x={stPt.x}
                                      y={stPt.y}
                                      textAnchor="middle"
                                      dominantBaseline="central"
                                      fontSize={PAPER_MM_SPEC.siteStreetFont}
                                      fontWeight="bold"
                                      fill="#0f172a"
                                      fontFamily="Inter, sans-serif"
                                    >
                                      {lot.streetName.toUpperCase()}
                                    </text>
                                  )}
                                  {lot.leftNeighbor && (
                                    <text
                                      x={midLeft.x - outerLabelOffMm}
                                      y={midLeft.y}
                                      textAnchor="end"
                                      dominantBaseline="central"
                                      fontSize={PAPER_MM_SPEC.siteNeighborFont}
                                      fill="#334155"
                                      fontFamily="Inter, sans-serif"
                                    >
                                      {lot.leftNeighbor}
                                    </text>
                                  )}
                                  {lot.rightNeighbor && (
                                    <text
                                      x={midRight.x + outerLabelOffMm}
                                      y={midRight.y}
                                      textAnchor="start"
                                      dominantBaseline="central"
                                      fontSize={PAPER_MM_SPEC.siteNeighborFont}
                                      fill="#334155"
                                      fontFamily="Inter, sans-serif"
                                    >
                                      {lot.rightNeighbor}
                                    </text>
                                  )}
                                </g>
                              );
                            });
                          })()}

                          {/* Projeção tracejada das paredes do térreo */}
                          {siteData.footprintWalls.map((w) => (
                            <line
                              key={w.id}
                              x1={w.start.x * mmPerMeter}
                              y1={-w.start.y * mmPerMeter}
                              x2={w.end.x * mmPerMeter}
                              y2={-w.end.y * mmPerMeter}
                              stroke="#475569"
                              strokeWidth={Math.max(0.35, w.thickness * mmPerMeter * 0.5)}
                              strokeDasharray={siteData.roofOverlays.length > 0 ? '1.8,1.2' : undefined}
                            />
                          ))}

                          {/* Coberturas / Telhados com cumeeiras, espigões e setas % */}
                          {siteData.roofOverlays.map(({ id, overlay }) => (
                            <g key={id}>
                              <polygon
                                points={overlay.eavesPolygon.map((p) => `${p.x * mmPerMeter},${-p.y * mmPerMeter}`).join(' ')}
                                fill={isWire ? 'none' : isColored ? '#fed7aa' : '#f8fafc'}
                                fillOpacity={isWire ? 0 : isColored ? 0.65 : 0.85}
                                stroke="#0f172a"
                                strokeWidth={0.65}
                              />
                              {[...overlay.ridgeLines, ...overlay.hipLines].map((ln, li) => (
                                <line
                                  key={li}
                                  x1={ln.start.x * mmPerMeter}
                                  y1={-ln.start.y * mmPerMeter}
                                  x2={ln.end.x * mmPerMeter}
                                  y2={-ln.end.y * mmPerMeter}
                                  stroke="#1e293b"
                                  strokeWidth={0.45}
                                />
                              ))}
                              {overlay.slopeArrows.map((arr, ai) => {
                                const sym = computeRoofSlopeSymbolPaper(
                                  arr.start.x * mmPerMeter,
                                  -arr.start.y * mmPerMeter,
                                  arr.end.x * mmPerMeter,
                                  -arr.end.y * mmPerMeter,
                                  arr.label
                                );
                                if (!sym) return null;
                                const [tip, b1, b2] = sym.triangle;
                                return (
                                  <g key={ai}>
                                    <polygon
                                      points={`${tip.x},${tip.y} ${b1.x},${b1.y} ${b2.x},${b2.y}`}
                                      fill="#0f172a"
                                    />
                                    <text
                                      transform={`translate(${sym.textPos.x}, ${sym.textPos.y}) rotate(${sym.svgRotateDeg})`}
                                      textAnchor="middle"
                                      dominantBaseline="central"
                                      fontSize={sym.fontSizeMm}
                                      fontWeight="600"
                                      fill="#0f172a"
                                      fontFamily="Inter, sans-serif"
                                    >
                                      {sym.label}
                                    </text>
                                  </g>
                                );
                              })}
                            </g>
                          ))}

                          {/* Infraestrutura externa (F.S, F.A, SUM., CX.1000L) */}
                          {(showSpBlocks ? siteData.infraBlocks : []).map((b) => {
                            const cat = getBlockCatalogItem(b.blockType);
                            const r = Math.max(1.6, (b.width / 2) * mmPerMeter);
                            const rawTag = b.label || cat.shortTag || '';
                            const isTwoLine = rawTag.length > 5 && rawTag.includes('.');
                            const parts = isTwoLine
                              ? [rawTag.slice(0, rawTag.indexOf('.') + 1), rawTag.slice(rawTag.indexOf('.') + 1)]
                              : [rawTag];
                            const fs = Math.min(PAPER_MM_SPEC.siteInfraFont, r * (isTwoLine ? 0.52 : 0.7));
                            return (
                              <g key={b.id} transform={`translate(${b.position.x * mmPerMeter}, ${-b.position.y * mmPerMeter})`}>
                                <circle
                                  cx={0}
                                  cy={0}
                                  r={r}
                                  fill="#ffffff"
                                  stroke="#0f172a"
                                  strokeWidth={0.35}
                                  strokeDasharray={b.blockType === 'water_tank' ? '1.3,0.9' : undefined}
                                />
                                {isTwoLine ? (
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
                                )}
                              </g>
                            );
                          })}
                          </g>

                          <g clipPath={vpCropActive ? `url(#${annotClipId})` : undefined}>
                          {/* Cotas técnicas completas da Situação (Automáticas de Divisas/Recuos + Manuais) */}
                          {(showSpDims
                            ? [
                                ...siteData.autoDimensions.map((ad) => ({
                                  id: `auto-${ad.lotId}-${ad.key}`,
                                  start: ad.start,
                                  end: ad.end,
                                  offset: ad.offset,
                                  color: isColored ? (ad.kind === 'lotEdge' ? '#0f172a' : '#0369a1') : '#0f172a',
                                })),
                                ...siteData.manualDimensions.map((md) => ({
                                  id: md.id,
                                  start: md.start,
                                  end: md.end,
                                  offset: md.offset,
                                  color: isColored ? '#0369a1' : '#0f172a',
                                })),
                              ]
                            : []
                          ).map((d, dIdx) => {
                            const dx = d.end.x - d.start.x;
                            const dy = d.end.y - d.start.y;
                            const len = Math.hypot(dx, dy);
                            if (len < 0.05) return null;
                            const nx = -dy / len;
                            const ny = dx / len;
                            const s1X = d.start.x * mmPerMeter;
                            const s1Y = -d.start.y * mmPerMeter;
                            const s2X = d.end.x * mmPerMeter;
                            const s2Y = -d.end.y * mmPerMeter;
                            const c1X = (d.start.x + nx * d.offset) * mmPerMeter;
                            const c1Y = -(d.start.y + ny * d.offset) * mmPerMeter;
                            const c2X = (d.end.x + nx * d.offset) * mmPerMeter;
                            const c2Y = -(d.end.y + ny * d.offset) * mmPerMeter;
                            const extDx = c1X - s1X;
                            const extDy = c1Y - s1Y;
                            const extLen = Math.hypot(extDx, extDy);
                            const hasExt = extLen > 0.6;
                            const mainDx = c2X - c1X;
                            const mainDy = c2Y - c1Y;
                            const mainLen = Math.hypot(mainDx, mainDy) || 1;
                            const mainUx = mainDx / mainLen;
                            const mainUy = mainDy / mainLen;
                            const extUx = hasExt ? extDx / extLen : -mainUy;
                            const extUy = hasExt ? extDy / extLen : mainUx;
                            const tk = PAPER_MM_SPEC.dimTick;
                            const over = PAPER_MM_SPEC.dimOvershoot;
                            const extOver = PAPER_MM_SPEC.dimExtOvershoot;
                            const labelStr = len.toFixed(2);
                            const layout = computeDimensionLabelLayout(
                              { x: c1X, y: c1Y },
                              { x: c2X, y: c2Y },
                              extUx,
                              extUy,
                              labelStr.length * (PAPER_MM_SPEC.dimFont * 0.62),
                              PAPER_MM_SPEC.dimTextOffset,
                              dIdx
                            );
                            return (
                              <g key={d.id}>
                                {hasExt && (
                                  <>
                                    <line
                                      x1={s1X + extUx * 0.4}
                                      y1={s1Y + extUy * 0.4}
                                      x2={c1X + extUx * extOver}
                                      y2={c1Y + extUy * extOver}
                                      stroke={d.color}
                                      strokeWidth={0.18}
                                      strokeOpacity={0.75}
                                    />
                                    <line
                                      x1={s2X + extUx * 0.4}
                                      y1={s2Y + extUy * 0.4}
                                      x2={c2X + extUx * extOver}
                                      y2={c2Y + extUy * extOver}
                                      stroke={d.color}
                                      strokeWidth={0.18}
                                      strokeOpacity={0.75}
                                    />
                                  </>
                                )}
                                <line
                                  x1={c1X - mainUx * over}
                                  y1={c1Y - mainUy * over}
                                  x2={c2X + mainUx * over}
                                  y2={c2Y + mainUy * over}
                                  stroke={d.color}
                                  strokeWidth={0.22}
                                />
                                <line x1={c1X - tk} y1={c1Y + tk} x2={c1X + tk} y2={c1Y - tk} stroke={d.color} strokeWidth={0.36} />
                                <line x1={c2X - tk} y1={c2Y + tk} x2={c2X + tk} y2={c2Y - tk} stroke={d.color} strokeWidth={0.36} />
                                {layout.isTight && (
                                  <line
                                    x1={layout.leaderStart.x}
                                    y1={layout.leaderStart.y}
                                    x2={layout.leaderEnd.x}
                                    y2={layout.leaderEnd.y}
                                    stroke={d.color}
                                    strokeWidth={0.15}
                                  />
                                )}
                                <text
                                  transform={`translate(${layout.textX}, ${layout.textY}) rotate(${(layout.angleRad * 180) / Math.PI})`}
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fontSize={PAPER_MM_SPEC.dimFont}
                                  fontWeight="600"
                                  fill={d.color}
                                  fontFamily="Inter, sans-serif"
                                >
                                  {labelStr}
                                </text>
                              </g>
                            );
                          })}

                          {/* Textos livres da Situação (view === 'sitePlan') */}
                          {(showSpTexts ? siteData.siteTextNotes : []).map((tn) => (
                            <text
                              key={tn.id}
                              x={tn.position.x * mmPerMeter}
                              y={-tn.position.y * mmPerMeter}
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize={PAPER_MM_SPEC.textNoteBaseFont * ((tn.fontSize || 12) / 12)}
                              fontWeight="bold"
                              fill="#0f172a"
                              fontFamily="Inter, sans-serif"
                            >
                              {tn.text}
                            </text>
                          ))}

                          {/* Seta de Norte */}
                          {(() => {
                            const na = siteData.northArrow;
                            const r = PAPER_MM_SPEC.siteNorthRadius * na.scale;
                            return (
                              <g transform={`translate(${na.position.x * mmPerMeter}, ${-na.position.y * mmPerMeter}) rotate(${-na.rotation})`}>
                                <circle cx={0} cy={0} r={r} fill="#ffffff" stroke="#0f172a" strokeWidth={0.35} />
                                <polygon points={`0,${-r} ${r * 0.45},${r * 0.35} 0,0`} fill="#0f172a" />
                                <polygon points={`0,${-r} ${-r * 0.45},${r * 0.35} 0,0`} fill="none" stroke="#0f172a" strokeWidth={0.32} />
                                <text x={0} y={-r - 1.0} textAnchor="middle" fontSize={PAPER_MM_SPEC.siteNorthFont} fontWeight="bold" fill="#0f172a">
                                  N
                                </text>
                              </g>
                            );
                          })()}
                          </g>
                          {vpViewCfg.cropVisible && vpCropBox && (
                            <rect
                              x={vpCropBox.minX * mmPerMeter}
                              y={-vpCropBox.maxY * mmPerMeter}
                              width={Math.max(1, (vpCropBox.maxX - vpCropBox.minX) * mmPerMeter)}
                              height={Math.max(1, (vpCropBox.maxY - vpCropBox.minY) * mmPerMeter)}
                              fill="none"
                              stroke="#334155"
                              strokeWidth={0.28}
                            />
                          )}
                        </g>
                      </svg>
                    );
                  }

                  if (vp.type === 'section' || vp.type === 'elevation') {
                    const proj = computeOrthoViewProjection(vp.type, vp.targetId, elements, levels);
                    const natSecBounds = {
                      minX: proj.bounds.minU,
                      maxX: proj.bounds.maxU,
                      minY: proj.bounds.minZ,
                      maxY: proj.bounds.maxZ,
                      widthM: proj.bounds.widthM,
                      heightM: proj.bounds.heightM,
                      cx: proj.bounds.cu,
                      cy: proj.bounds.cz,
                    };
                    const effSecBounds = resolveCroppedBounds(natSecBounds, vpViewCfg);
                    const minU = effSecBounds.minX;
                    const maxU = effSecBounds.maxX;
                    const tx = vpWMm / 2 - effSecBounds.cx * mmPerMeter;
                    const ty = vpHMm / 2 + effSecBounds.cy * mmPerMeter;
                    const showSecRooms = isCategoryVisibleInView(vpViewCfg, 'rooms');
                    const showSecSpots = isCategoryVisibleInView(vpViewCfg, 'spotElevations');
                    const showSecDims = isCategoryVisibleInView(vpViewCfg, 'dimensions');

                    return (
                      <svg
                        style={{ width: '100%', height: '100%', overflow: 'hidden', display: 'block' }}
                        viewBox={`0 0 ${vpWMm} ${vpHMm}`}
                      >
                        <g transform={`translate(${tx}, ${ty})`}>
                          {vpCropActive && vpCropBox && vpAnnotCropBox && (
                            <defs>
                              <clipPath id={modelClipId}>
                                <rect
                                  x={vpCropBox.minX * mmPerMeter}
                                  y={-vpCropBox.maxY * mmPerMeter}
                                  width={Math.max(1, (vpCropBox.maxX - vpCropBox.minX) * mmPerMeter)}
                                  height={Math.max(1, (vpCropBox.maxY - vpCropBox.minY) * mmPerMeter)}
                                />
                              </clipPath>
                              <clipPath id={annotClipId}>
                                <rect
                                  x={vpAnnotCropBox.minX * mmPerMeter}
                                  y={-vpAnnotCropBox.maxY * mmPerMeter}
                                  width={Math.max(1, (vpAnnotCropBox.maxX - vpAnnotCropBox.minX) * mmPerMeter)}
                                  height={Math.max(1, (vpAnnotCropBox.maxY - vpAnnotCropBox.minY) * mmPerMeter)}
                                />
                              </clipPath>
                            </defs>
                          )}
                          <g clipPath={vpCropActive ? `url(#${annotClipId})` : undefined}>
                          {/* Linhas de Nível NBR 6492 */}
                          {proj.levelLines.map((lvl, li) => {
                            const y = -lvl.z * mmPerMeter;
                            const xL = (minU - 0.5) * mmPerMeter;
                            const xR = (maxU + 0.5) * mmPerMeter;
                            return (
                              <g key={li}>
                                <line
                                  x1={xL}
                                  y1={y}
                                  x2={xR}
                                  y2={y}
                                  stroke="#94a3b8"
                                  strokeWidth={0.25}
                                  strokeDasharray="3,1.5,0.6,1.5"
                                />
                                <text
                                  x={xR + 1.5}
                                  y={y + 1.2}
                                  fontSize={3.6}
                                  fontWeight="600"
                                  fill="#334155"
                                  fontFamily="Inter, sans-serif"
                                >
                                  {lvl.elevText}
                                </text>
                              </g>
                            );
                          })}
                          </g>

                          <g clipPath={vpCropActive ? `url(#${modelClipId})` : undefined}>
                          {/* Polígonos projetados (aplicando Estilo Visual Revit da vista) */}
                          {proj.polygons.map((poly, pi) => {
                            const polyFill = isWire
                              ? 'none'
                              : isHidden
                                ? poly.isCut
                                  ? '#1e293b'
                                  : '#ffffff'
                                : poly.fill;
                            const polyStroke = isWire || isHidden ? '#0f172a' : poly.stroke;
                            return (
                              <polygon
                                key={pi}
                                points={poly.points
                                  .map((pt) => `${pt.u * mmPerMeter},${-pt.z * mmPerMeter}`)
                                  .join(' ')}
                                fill={polyFill}
                                stroke={polyStroke}
                                strokeWidth={poly.strokeWidth}
                                strokeDasharray={poly.dashed ? '1.8,1.2' : undefined}
                              />
                            );
                          })}

                          {/* Linhas internas de esquadrias */}
                          {proj.lines.map((ln, li) => (
                            <line
                              key={li}
                              x1={ln.u1 * mmPerMeter}
                              y1={-ln.z1 * mmPerMeter}
                              x2={ln.u2 * mmPerMeter}
                              y2={-ln.z2 * mmPerMeter}
                              stroke={isWire || isHidden ? '#0f172a' : ln.stroke}
                              strokeWidth={ln.strokeWidth}
                              strokeDasharray={ln.dashed ? '1.8,1.2' : undefined}
                            />
                          ))}
                          </g>

                          <g clipPath={vpCropActive ? `url(#${annotClipId})` : undefined}>
                          {/* Tags de Ambientes cortados pela Linha de Corte (calibração única ABNT NBR) */}
                          {(showSecRooms ? proj.roomTags : []).map((rt) => (
                            <g key={rt.id} transform={`translate(${rt.u * mmPerMeter}, ${-rt.z * mmPerMeter})`}>
                              <text
                                textAnchor="middle"
                                y={-0.7}
                                fontSize={PAPER_MM_SPEC.sectionRoomTitleFont}
                                fontWeight="700"
                                fill="#0f172a"
                                fontFamily="Inter, sans-serif"
                              >
                                {rt.name.toUpperCase()}
                              </text>
                              <text
                                textAnchor="middle"
                                y={PAPER_MM_SPEC.sectionRoomLineGap - 0.5}
                                fontSize={PAPER_MM_SPEC.sectionRoomAreaFont}
                                fontWeight="600"
                                fill={isColored ? '#16a34a' : '#334155'}
                                fontFamily="Inter, sans-serif"
                              >
                                {rt.areaM2.toFixed(0)} m²
                              </text>
                            </g>
                          ))}

                          {/* Cotas de Nível no Corte (Spot Elevations NBR 6492) */}
                          {(showSecSpots ? proj.spotElevations : []).map((sp) => {
                            const sx = sp.u * mmPerMeter;
                            const sy = -sp.z * mmPerMeter;
                            const r = PAPER_MM_SPEC.spotRadius;
                            return (
                              <g key={sp.id} transform={`translate(${sx}, ${sy})`}>
                                <circle cx={0} cy={0} r={r} fill="#ffffff" stroke="#0f172a" strokeWidth={0.28} />
                                <path d={`M 0 0 L ${r} 0 A ${r} ${r} 0 0 1 0 ${r} Z`} fill="#0f172a" />
                                <path d={`M 0 0 L ${-r} 0 A ${r} ${r} 0 0 1 0 ${-r} Z`} fill="#0f172a" />
                                <line x1={-r - 0.6} y1={0} x2={r + 6.5} y2={0} stroke="#0f172a" strokeWidth={0.22} />
                                <text
                                  x={r + 0.9}
                                  y={-0.5}
                                  fontSize={PAPER_MM_SPEC.spotFont}
                                  fontWeight="700"
                                  fill="#0f172a"
                                  fontFamily="Inter, sans-serif"
                                >
                                  {formatElevationNBR(sp.elevation)}
                                </text>
                              </g>
                            );
                          })}

                          {/* Cotas técnicas do Corte (verticais, horizontais e inclinadas + anti-sobreposição em trechos curtos) */}
                          {(showSecDims ? proj.dimensions : []).map((dim, dIdx) => {
                            const du = dim.end.x - dim.start.x;
                            const dz = dim.end.y - dim.start.y;
                            const len = Math.hypot(du, dz);
                            if (len < 0.05) return null;

                            const nu = -dz / len;
                            const nz = du / len;
                            const off = dim.offset ?? 0.4;

                            const s1x = dim.start.x * mmPerMeter;
                            const s1y = -dim.start.y * mmPerMeter;
                            const s2x = dim.end.x * mmPerMeter;
                            const s2y = -dim.end.y * mmPerMeter;
                            const c1x = (dim.start.x + nu * off) * mmPerMeter;
                            const c1y = -(dim.start.y + nz * off) * mmPerMeter;
                            const c2x = (dim.end.x + nu * off) * mmPerMeter;
                            const c2y = -(dim.end.y + nz * off) * mmPerMeter;

                            const extDx = c1x - s1x;
                            const extDy = c1y - s1y;
                            const extLen = Math.hypot(extDx, extDy) || 1;
                            const extUx = extDx / extLen;
                            const extUy = extDy / extLen;
                            const dimDx = c2x - c1x;
                            const dimDy = c2y - c1y;
                            const dimLen = Math.hypot(dimDx, dimDy) || 1;
                            const dimUx = dimDx / dimLen;
                            const dimUy = dimDy / dimLen;

                            const tickR = PAPER_MM_SPEC.dimTick;
                            const tAngle = Math.atan2(dimUy, dimUx) - Math.PI / 4;
                            const tdx = Math.cos(tAngle) * tickR;
                            const tdy = Math.sin(tAngle) * tickR;
                            const dimStroke = isColored ? '#0369a1' : '#0f172a';

                            const labelStr = len.toFixed(2);
                            const approxLabelW = labelStr.length * (PAPER_MM_SPEC.dimFont * 0.62);
                            const lblLayout = computeDimensionLabelLayout(
                              { x: c1x, y: c1y },
                              { x: c2x, y: c2y },
                              extUx,
                              extUy,
                              approxLabelW,
                              PAPER_MM_SPEC.dimTextOffset,
                              dIdx
                            );
                            const textAngleDeg = (lblLayout.angleRad * 180) / Math.PI;

                            return (
                              <g key={dim.id}>
                                <line x1={s1x + extUx * 0.5} y1={s1y + extUy * 0.5} x2={c1x + extUx * PAPER_MM_SPEC.dimExtOvershoot} y2={c1y + extUy * PAPER_MM_SPEC.dimExtOvershoot} stroke={dimStroke} strokeWidth={0.18} strokeOpacity={0.7} />
                                <line x1={s2x + extUx * 0.5} y1={s2y + extUy * 0.5} x2={c2x + extUx * PAPER_MM_SPEC.dimExtOvershoot} y2={c2y + extUy * PAPER_MM_SPEC.dimExtOvershoot} stroke={dimStroke} strokeWidth={0.18} strokeOpacity={0.7} />
                                <line x1={c1x - dimUx * PAPER_MM_SPEC.dimOvershoot} y1={c1y - dimUy * PAPER_MM_SPEC.dimOvershoot} x2={c2x + dimUx * PAPER_MM_SPEC.dimOvershoot} y2={c2y + dimUy * PAPER_MM_SPEC.dimOvershoot} stroke={dimStroke} strokeWidth={0.24} />
                                <line x1={c1x - tdx} y1={c1y - tdy} x2={c1x + tdx} y2={c1y + tdy} stroke={dimStroke} strokeWidth={0.4} />
                                <line x1={c2x - tdx} y1={c2y - tdy} x2={c2x + tdx} y2={c2y + tdy} stroke={dimStroke} strokeWidth={0.4} />
                                {lblLayout.isTight && (
                                  <line
                                    x1={lblLayout.leaderStart.x}
                                    y1={lblLayout.leaderStart.y}
                                    x2={lblLayout.leaderEnd.x}
                                    y2={lblLayout.leaderEnd.y}
                                    stroke={dimStroke}
                                    strokeWidth={0.16}
                                    strokeOpacity={0.75}
                                  />
                                )}
                                <text
                                  x={lblLayout.textX}
                                  y={lblLayout.textY}
                                  transform={`rotate(${textAngleDeg}, ${lblLayout.textX}, ${lblLayout.textY})`}
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fontSize={PAPER_MM_SPEC.dimFont}
                                  fontWeight="700"
                                  fill={dimStroke}
                                  fontFamily="Inter, sans-serif"
                                >
                                  {labelStr}
                                </text>
                              </g>
                            );
                          })}
                          </g>
                          {vpViewCfg.cropVisible && vpCropBox && (
                            <rect
                              x={vpCropBox.minX * mmPerMeter}
                              y={-vpCropBox.maxY * mmPerMeter}
                              width={Math.max(1, (vpCropBox.maxX - vpCropBox.minX) * mmPerMeter)}
                              height={Math.max(1, (vpCropBox.maxY - vpCropBox.minY) * mmPerMeter)}
                              fill="none"
                              stroke="#334155"
                              strokeWidth={0.28}
                            />
                          )}
                        </g>
                      </svg>
                    );
                  }

                  const vpLevelId = vp.targetId || levels[0]?.id;
                  const planBounds = resolveCroppedBounds(
                    computePlanBounds(elements, vpLevelId, levels),
                    vpViewCfg
                  );
                  const planVisKey = getViewVisibilityKey('plan', vpLevelId);
                  const keepInVp = (id: string, defVis: boolean) =>
                    resolveElementViewVisibility(id, planVisKey, viewVisibility, defVis);
                  const matchLvl = (lvlId?: string) => !vpLevelId || !lvlId || lvlId === vpLevelId;
                  const showVpBlocks = isCategoryVisibleInView(vpViewCfg, 'blocks');
                  const showVpDims = isCategoryVisibleInView(vpViewCfg, 'dimensions');
                  const showVpOpeningTags = state.showOpeningTags && isCategoryVisibleInView(vpViewCfg, 'openingTags');
                  const showVpSpots = isCategoryVisibleInView(vpViewCfg, 'spotElevations');
                  const showVpRooms = isCategoryVisibleInView(vpViewCfg, 'rooms');
                  const showVpHatches = isCategoryVisibleInView(vpViewCfg, 'hatches');
                  const showVpSections = isCategoryVisibleInView(vpViewCfg, 'sections');
                  const showVpLowerRoofs = isCategoryVisibleInView(vpViewCfg, 'lowerRoofs');
                  const showVpTextNotes = isCategoryVisibleInView(vpViewCfg, 'textNotes');

                  const vpWalls = elements.walls.filter((w) => keepInVp(w.id, matchLvl(w.levelId)));
                  const vpWindows = elements.windows.filter((w) => keepInVp(w.id, matchLvl(w.levelId)));
                  const vpDoors = elements.doors.filter((d) => keepInVp(d.id, matchLvl(d.levelId)));
                  const vpFloors = (elements.floors || []).filter((f) => keepInVp(f.id, matchLvl(f.levelId)));
                  const vpColumns = elements.columns.filter((c) => keepInVp(c.id, matchLvl(c.levelId)));
                  const vpRailings = elements.railings.filter((r) => keepInVp(r.id, matchLvl(r.levelId)));
                  const vpStairs = elements.stairs.filter((s) =>
                    keepInVp(s.id, matchLvl(s.levelId) || (Boolean(vpLevelId) && s.topLevelId === vpLevelId))
                  );
                  const vpRooms = showVpRooms
                    ? elements.rooms.filter((rm) => keepInVp(rm.id, matchLvl(rm.levelId)))
                    : [];
                  const vpBlocks = showVpBlocks
                    ? (elements.blocks || []).filter((b) =>
                        keepInVp(b.id, matchLvl(b.levelId) && isBlockVisibleInFloorPlan(b))
                      )
                    : [];
                  const vpFilledRegions = showVpHatches
                    ? (elements.filledRegions || []).filter((fr) => keepInVp(fr.id, matchLvl(fr.levelId)))
                    : [];
                  const vpDetailLines = (elements.detailLines || []).filter((dl) =>
                    keepInVp(dl.id, matchLvl(dl.levelId))
                  );
                  const vpSpotElevations = showVpSpots
                    ? (elements.spotElevations || []).filter((sp) =>
                        keepInVp(sp.id, (!sp.view || sp.view === 'plan') && matchLvl(sp.levelId))
                      )
                    : [];
                  const vpTextNotes = showVpTextNotes
                    ? (elements.textNotes || []).filter((tn) =>
                        keepInVp(tn.id, (!tn.view || tn.view === 'plan') && matchLvl(tn.levelId))
                      )
                    : [];
                  const defaultLowerRoofIds = new Set(
                    getLowerLevelRoofsVisibleInPlan(elements.roofs || [], levels, vpLevelId).map((r) => r.id)
                  );
                  const vpLowerRoofs = showVpLowerRoofs
                    ? (elements.roofs || []).filter((rf) => keepInVp(rf.id, defaultLowerRoofIds.has(rf.id)))
                    : [];
                  const vpForcedNorthArrows = (elements.northArrows || []).filter((na) =>
                    isElementForceShownInView(na.id, planVisKey, viewVisibility)
                  );
                  const vpDims = showVpDims
                    ? (elements.dimensions || []).filter((d) =>
                        keepInVp(d.id, (!d.view || d.view === 'plan') && matchLvl(d.levelId))
                      )
                    : [];
                  const planTx = vpWMm / 2 - planBounds.cx * mmPerMeter;
                  const planTy = vpHMm / 2 + planBounds.cy * mmPerMeter;
                  const winStrokeColor = isColored ? '#0284c7' : '#0f172a';
                  const winTagColor = isColored ? '#0369a1' : '#0f172a';
                  const doorStrokeColor = isColored ? '#b45309' : '#0f172a';
                  const doorTagColor = isColored ? '#92400e' : '#0f172a';
                  const roomAreaColor = isColored ? '#16a34a' : '#334155';
                  const dimColor = isColored ? '#0369a1' : '#0f172a';

                  return (
                <svg
                  style={{ width: '100%', height: '100%', overflow: 'hidden', display: 'block' }}
                  viewBox={`0 0 ${vpWMm} ${vpHMm}`}
                >
                  <g transform={`translate(${planTx}, ${planTy})`}>
                    {vpCropActive && vpCropBox && vpAnnotCropBox && (
                      <defs>
                        <clipPath id={modelClipId}>
                          <rect
                            x={vpCropBox.minX * mmPerMeter}
                            y={-vpCropBox.maxY * mmPerMeter}
                            width={Math.max(1, (vpCropBox.maxX - vpCropBox.minX) * mmPerMeter)}
                            height={Math.max(1, (vpCropBox.maxY - vpCropBox.minY) * mmPerMeter)}
                          />
                        </clipPath>
                        <clipPath id={annotClipId}>
                          <rect
                            x={vpAnnotCropBox.minX * mmPerMeter}
                            y={-vpAnnotCropBox.maxY * mmPerMeter}
                            width={Math.max(1, (vpAnnotCropBox.maxX - vpAnnotCropBox.minX) * mmPerMeter)}
                            height={Math.max(1, (vpAnnotCropBox.maxY - vpAnnotCropBox.minY) * mmPerMeter)}
                          />
                        </clipPath>
                      </defs>
                    )}
                    <g clipPath={vpCropActive ? `url(#${modelClipId})` : undefined}>
                    {/* Telhados de pavimentos inferiores vistos de cima (ex.: cobertura das varandas do 1º piso no 2º piso) */}
                    {vpLowerRoofs.map((rf) => {
                      const ov = computeRoofOverlay2D(rf);
                      if (ov.eavesPolygon.length < 3) return null;
                      return (
                        <g key={`lower-rf-${rf.id}`}>
                          <polygon
                            points={ov.eavesPolygon.map((p) => `${p.x * mmPerMeter},${-p.y * mmPerMeter}`).join(' ')}
                            fill={isWire ? 'none' : isColored ? '#f1f5f9' : '#f8fafc'}
                            stroke="#64748b"
                            strokeWidth={0.32}
                          />
                          {[...ov.ridgeLines, ...ov.hipLines].map((ln, li) => (
                            <line
                              key={li}
                              x1={ln.start.x * mmPerMeter}
                              y1={-ln.start.y * mmPerMeter}
                              x2={ln.end.x * mmPerMeter}
                              y2={-ln.end.y * mmPerMeter}
                              stroke="#64748b"
                              strokeWidth={0.28}
                            />
                          ))}
                          {ov.slopeArrows.map((arr, ai) => {
                            const sym = computeRoofSlopeSymbolPaper(
                              arr.start.x * mmPerMeter,
                              -arr.start.y * mmPerMeter,
                              arr.end.x * mmPerMeter,
                              -arr.end.y * mmPerMeter,
                              arr.label,
                              0.82
                            );
                            if (!sym) return null;
                            const [tip, b1, b2] = sym.triangle;
                            return (
                              <g key={ai}>
                                <polygon points={`${tip.x},${tip.y} ${b1.x},${b1.y} ${b2.x},${b2.y}`} fill="#475569" />
                                <text
                                  transform={`translate(${sym.textPos.x}, ${sym.textPos.y}) rotate(${sym.svgRotateDeg})`}
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fontSize={sym.fontSizeMm}
                                  fontWeight="600"
                                  fill="#475569"
                                  fontFamily="Inter, sans-serif"
                                >
                                  {sym.label}
                                </text>
                              </g>
                            );
                          })}
                        </g>
                      );
                    })}

                    {/* Hachuras Vetoriais de Pisos (Cerâmica 45°/90°, Grama, Concreto — recortadas ao polígono) */}
                    {!isWire &&
                      vpFloors.map((fl) => {
                        if (!showVpHatches || fl.polygon.length < 3 || !fl.hatchPattern || fl.hatchPattern === 'none') return null;
                        const segs = generateClippedHatchSegments(fl.polygon, fl.hatchPattern, fl.hatchSpacing || 0.45, 280);
                        const hStroke = isHidden
                          ? '#94a3b8'
                          : fl.hatchPattern === 'grass'
                            ? '#16a34a'
                            : '#64748b';
                        return (
                          <g key={`fl-hatch-${fl.id}`}>
                            {segs.map((sg, si) => (
                              <line
                                key={si}
                                x1={sg.a.x * mmPerMeter}
                                y1={-sg.a.y * mmPerMeter}
                                x2={sg.b.x * mmPerMeter}
                                y2={-sg.b.y * mmPerMeter}
                                stroke={hStroke}
                                strokeWidth={0.18}
                                strokeOpacity={0.65}
                              />
                            ))}
                          </g>
                        );
                      })}

                    {/* Regiões Preenchidas / Hachuras Vetoriais (ocultas em Estrutura de Arame; P&B em Linha Oculta) */}
                    {!isWire &&
                      vpFilledRegions.map((fr) => {
                        if (fr.polygon.length < 3) return null;
                        const segs = generateClippedHatchSegments(fr.polygon, fr.pattern, fr.spacing || 0.45, 300);
                        const strokeCol = isHidden ? '#475569' : fr.color || '#64748b';
                        return (
                          <g key={fr.id}>
                            <polygon
                              points={fr.polygon.map((pt) => `${pt.x * mmPerMeter},${-pt.y * mmPerMeter}`).join(' ')}
                              fill={isHidden ? '#cbd5e1' : fr.color || '#94a3b8'}
                              fillOpacity={
                                fr.pattern === 'solid'
                                  ? isHidden
                                    ? 0.25
                                    : Math.min(0.35, fr.opacity ?? 0.35)
                                  : isHidden
                                    ? 0.08
                                    : 0.1
                              }
                              stroke={strokeCol}
                              strokeWidth={0.3}
                              strokeDasharray={fr.pattern === 'grass' ? '2,1.5' : undefined}
                            />
                            {segs.map((sg, si) => (
                              <line
                                key={si}
                                x1={sg.a.x * mmPerMeter}
                                y1={-sg.a.y * mmPerMeter}
                                x2={sg.b.x * mmPerMeter}
                                y2={-sg.b.y * mmPerMeter}
                                stroke={strokeCol}
                                strokeWidth={0.18}
                                strokeOpacity={0.72}
                              />
                            ))}
                          </g>
                        );
                      })}

                    {/* Linhas de Detalhe 2D (Projeções / Divisas / Eixos) */}
                    {vpDetailLines.map((dl) => (
                      <line
                        key={dl.id}
                        x1={dl.start.x * mmPerMeter}
                        y1={-dl.start.y * mmPerMeter}
                        x2={dl.end.x * mmPerMeter}
                        y2={-dl.end.y * mmPerMeter}
                        stroke={isColored ? dl.color || '#475569' : '#0f172a'}
                        strokeWidth={Math.max(0.25, (dl.lineWidth || 1) * 0.35)}
                        strokeDasharray={
                          dl.lineStyle === 'dashed'
                            ? '2.5,1.5'
                            : dl.lineStyle === 'dashdot'
                              ? '4,1.5,0.8,1.5'
                              : undefined
                        }
                      />
                    ))}

                    {/* Blocos 2D (Louças, Mobiliário, Fossa/Sumidouro/Caixa d'Água) */}
                    {vpBlocks.map((b) => {
                      const cx = b.position.x * mmPerMeter;
                      const cy = -b.position.y * mmPerMeter;
                      const w = b.width * mmPerMeter;
                      const d = b.depth * mmPerMeter;
                      const cat = getBlockCatalogItem(b.blockType);
                      const isRound =
                        b.blockType === 'water_tank' ||
                        b.blockType === 'septic_tank' ||
                        b.blockType === 'anaerobic_filter' ||
                        b.blockType === 'soakaway';
                      const tag = b.label || cat.shortTag;

                      if (isRound) {
                        const r = Math.min(w, d) / 2;
                        return (
                          <g key={b.id} transform={`translate(${cx}, ${cy})`}>
                            <circle
                              cx={0}
                              cy={0}
                              r={r}
                              fill={isWire ? 'none' : isHidden ? '#ffffff' : '#f8fafc'}
                              stroke={isColored ? '#334155' : '#0f172a'}
                              strokeWidth={0.45}
                              strokeDasharray={b.blockType === 'water_tank' ? '2,1.2' : undefined}
                            />
                            {tag && (
                              <text
                                textAnchor="middle"
                                y={1.8}
                                fontSize={4.2}
                                fontWeight="bold"
                                fill="#0f172a"
                                fontFamily="Inter, sans-serif"
                              >
                                {tag}
                              </text>
                            )}
                          </g>
                        );
                      }

                      return (
                        <g key={b.id} transform={`translate(${cx}, ${cy}) rotate(${-(b.rotation || 0)})`}>
                          <rect
                            x={-w / 2}
                            y={-d / 2}
                            width={w}
                            height={d}
                            fill={isWire ? 'none' : isHidden ? '#ffffff' : '#f8fafc'}
                            stroke={isColored ? '#475569' : '#0f172a'}
                            strokeWidth={0.4}
                          />
                          {b.blockType === 'shower' && (
                            <>
                              <line x1={-w / 2} y1={-d / 2} x2={w / 2} y2={d / 2} stroke="#94a3b8" strokeWidth={0.25} />
                              <line x1={w / 2} y1={-d / 2} x2={-w / 2} y2={d / 2} stroke="#94a3b8" strokeWidth={0.25} />
                            </>
                          )}
                          {(b.blockType === 'bed_double' || b.blockType === 'bed_single') && (
                            <line
                              x1={-w / 2}
                              y1={-d * 0.22}
                              x2={w / 2}
                              y2={-d * 0.22}
                              stroke="#64748b"
                              strokeWidth={0.3}
                            />
                          )}
                          {(b.blockType === 'sink' || b.blockType === 'kitchen_sink' || b.blockType === 'toilet') && (
                            <circle cx={0} cy={0} r={Math.min(w, d) * 0.28} fill="none" stroke="#64748b" strokeWidth={0.3} />
                          )}
                        </g>
                      );
                    })}

                    {/* Paredes em Planta Baixa (Estrutura de Arame = contorno vazado; Linha Oculta/Cor = preenchimento técnico NBR) */}
                    {vpWalls.map((wall) => {
                      const sx = wall.start.x * mmPerMeter;
                      const sy = -wall.start.y * mmPerMeter;
                      const ex = wall.end.x * mmPerMeter;
                      const ey = -wall.end.y * mmPerMeter;

                      if (isWire) {
                        const dx = ex - sx;
                        const dy = ey - sy;
                        const wLen = Math.hypot(dx, dy);
                        if (wLen < 0.01) return null;
                        const halfT = (wall.thickness * mmPerMeter) / 2;
                        const nx = (-dy / wLen) * halfT;
                        const ny = (dx / wLen) * halfT;
                        const pts = `${sx + nx},${sy + ny} ${ex + nx},${ey + ny} ${ex - nx},${ey - ny} ${sx - nx},${sy - ny}`;
                        return (
                          <polygon
                            key={wall.id}
                            points={pts}
                            fill="none"
                            stroke="#0f172a"
                            strokeWidth={0.38}
                          />
                        );
                      }

                      return (
                        <line
                          key={wall.id}
                          x1={sx}
                          y1={sy}
                          x2={ex}
                          y2={ey}
                          stroke={isColored ? '#1e293b' : '#111827'}
                          strokeWidth={wall.thickness * mmPerMeter}
                          strokeLinecap="square"
                        />
                      );
                    })}

                    {/* Pilares */}
                    {vpColumns.map((col) => {
                      const cx = col.position.x * mmPerMeter;
                      const cy = -col.position.y * mmPerMeter;
                      if (col.shape === 'circular') {
                        return (
                          <circle
                            key={col.id}
                            cx={cx}
                            cy={cy}
                            r={(col.width / 2) * mmPerMeter}
                            fill={isWire ? 'none' : '#0f172a'}
                            stroke="#0f172a"
                            strokeWidth={0.45}
                          />
                        );
                      }
                      const w = col.width * mmPerMeter;
                      const d = col.depth * mmPerMeter;
                      return (
                        <rect
                          key={col.id}
                          x={-w / 2}
                          y={-d / 2}
                          width={w}
                          height={d}
                          transform={`translate(${cx}, ${cy}) rotate(${-(col.rotation || 0)})`}
                          fill={isWire ? 'none' : '#0f172a'}
                          stroke="#0f172a"
                          strokeWidth={0.45}
                        />
                      );
                    })}

                    {/* Guarda-Corpos / Muretas */}
                    {vpRailings.map((rl) =>
                      rl.points.length >= 2 ? (
                        <polyline
                          key={rl.id}
                          points={rl.points.map((pt) => `${pt.x * mmPerMeter},${-pt.y * mmPerMeter}`).join(' ')}
                          fill="none"
                          stroke={isColored ? '#475569' : '#0f172a'}
                          strokeWidth={Math.max(0.8, (rl.thickness || 0.08) * mmPerMeter)}
                        />
                      ) : null
                    )}

                    {/* Escadas (saída com SOBE e pavimento de chegada com DESCE) */}
                    {vpStairs.map((st) => {
                      const geom = computeStairGeometry(st, levels);
                      const isArrival = Boolean(vpLevelId) && st.levelId !== vpLevelId && st.topLevelId === vpLevelId;
                      const walk = isArrival ? [...geom.walkLine].reverse() : geom.walkLine;
                      const wStart = walk.length >= 2 ? walk[0] : null;
                      const wLast = walk.length >= 2 ? walk[walk.length - 1] : null;
                      const wPrev = walk.length >= 2 ? walk[walk.length - 2] : null;
                      const wMid = walk.length >= 2 ? walk[Math.floor(walk.length / 2)] : null;
                      let arrowPts = '';
                      if (wLast && wPrev) {
                        const ax = (wLast.x - wPrev.x) * mmPerMeter;
                        const ay = -(wLast.y - wPrev.y) * mmPerMeter;
                        const ang = Math.atan2(ay, ax);
                        const hl = 1.6;
                        const lx = wLast.x * mmPerMeter;
                        const ly = -wLast.y * mmPerMeter;
                        arrowPts = `${lx},${ly} ${lx - hl * Math.cos(ang - 0.5)},${ly - hl * Math.sin(ang - 0.5)} ${lx - hl * Math.cos(ang + 0.5)},${ly - hl * Math.sin(ang + 0.5)}`;
                      }
                      return (
                        <g key={st.id}>
                          {geom.blocks.map((b, bi) => (
                            <polygon
                              key={bi}
                              points={b.corners.map((c) => `${c.x * mmPerMeter},${-c.y * mmPerMeter}`).join(' ')}
                              fill={isWire ? 'none' : isHidden ? '#ffffff' : '#f1f5f9'}
                              stroke={isColored ? '#475569' : '#0f172a'}
                              strokeWidth={0.35}
                            />
                          ))}
                          {walk.length >= 2 && wStart && wMid && (
                            <>
                              <polyline
                                points={walk.map((p) => `${p.x * mmPerMeter},${-p.y * mmPerMeter}`).join(' ')}
                                fill="none"
                                stroke={isColored ? '#0284c7' : '#0f172a'}
                                strokeWidth={0.32}
                              />
                              <circle
                                cx={wStart.x * mmPerMeter}
                                cy={-wStart.y * mmPerMeter}
                                r={0.75}
                                fill="none"
                                stroke={isColored ? '#0284c7' : '#0f172a'}
                                strokeWidth={0.32}
                              />
                              {arrowPts && (
                                <polygon points={arrowPts} fill={isColored ? '#0284c7' : '#0f172a'} />
                              )}
                              <text
                                x={wMid.x * mmPerMeter}
                                y={-wMid.y * mmPerMeter - 1.2}
                                textAnchor="middle"
                                fontSize={PAPER_MM_SPEC.stairLabelFont}
                                fontWeight="700"
                                fill={isColored ? '#0369a1' : '#0f172a'}
                              >
                                {isArrival ? 'DESCE' : 'SOBE'}
                              </text>
                            </>
                          )}
                        </g>
                      );
                    })}

                    {/* Janelas + Tag L/H + Peitoril */}
                    {vpWindows.map((win) => {
                      const host = vpWalls.find((w) => w.id === win.wallId);
                      if (!host) return null;
                      const dx = host.end.x - host.start.x;
                      const dy = host.end.y - host.start.y;
                      const len = Math.hypot(dx, dy);
                      if (len < 0.1) return null;

                      const ux = dx / len;
                      const uy = dy / len;
                      const nx = -uy;
                      const ny = ux;
                      const winCx = host.start.x + ux * (win.offsetRatio * len);
                      const winCy = host.start.y + uy * (win.offsetRatio * len);
                      const halfW = win.width / 2;

                      const p1X = (winCx - ux * halfW) * mmPerMeter;
                      const p1Y = -(winCy - uy * halfW) * mmPerMeter;
                      const p2X = (winCx + ux * halfW) * mmPerMeter;
                      const p2Y = -(winCy + uy * halfW) * mmPerMeter;
                      const frac = formatOpeningFractionTag(
                        win.width,
                        win.height,
                        win.showSillInTag ? win.sillHeight : undefined,
                        undefined
                      );
                      const tagWorld = computeWindowTagWorldPos(win, host) ?? {
                        x: winCx + nx * (host.thickness / 2 + 0.36),
                        y: winCy + ny * (host.thickness / 2 + 0.36),
                      };
                      const tagX = tagWorld.x * mmPerMeter;
                      const tagY = -tagWorld.y * mmPerMeter;

                      return (
                        <g key={win.id}>
                          {!isWire && (
                            <line
                              x1={p1X}
                              y1={p1Y}
                              x2={p2X}
                              y2={p2Y}
                              stroke="#ffffff"
                              strokeWidth={host.thickness * mmPerMeter + 0.4}
                            />
                          )}
                          <line
                            x1={p1X}
                            y1={p1Y}
                            x2={p2X}
                            y2={p2Y}
                            stroke={winStrokeColor}
                            strokeWidth={1.3}
                            strokeDasharray={win.category === 'Basculante' ? '2,1' : undefined}
                          />
                          {showVpOpeningTags && win.showTag !== false && (
                            <g transform={`translate(${tagX}, ${tagY})`}>
                              {/* Fração vertical padrão Prefeitura / ABNT NBR */}
                              {frac.code && (
                                <text
                                  x={-PAPER_MM_SPEC.openingLineHalfW - 0.5}
                                  y={0.5}
                                  textAnchor="end"
                                  fontSize={PAPER_MM_SPEC.openingSillFont}
                                  fontWeight="700"
                                  fill={winTagColor}
                                  fontFamily="Inter, sans-serif"
                                >
                                  {frac.code}
                                </text>
                              )}
                              <text
                                x={0}
                                y={-0.45}
                                textAnchor="middle"
                                fontSize={PAPER_MM_SPEC.openingFont}
                                fontWeight="700"
                                fill={winTagColor}
                                fontFamily="Inter, sans-serif"
                              >
                                {frac.widthText}
                              </text>
                              <line
                                x1={-PAPER_MM_SPEC.openingLineHalfW}
                                y1={0.1}
                                x2={PAPER_MM_SPEC.openingLineHalfW}
                                y2={0.1}
                                stroke={winTagColor}
                                strokeWidth={0.22}
                              />
                              <text
                                x={0}
                                y={PAPER_MM_SPEC.openingFont + 0.15}
                                textAnchor="middle"
                                fontSize={PAPER_MM_SPEC.openingFont}
                                fontWeight="700"
                                fill={winTagColor}
                                fontFamily="Inter, sans-serif"
                              >
                                {frac.heightText}
                              </text>
                              {frac.sillText && (
                                <text
                                  x={PAPER_MM_SPEC.openingLineHalfW + 0.6}
                                  y={0.55}
                                  textAnchor="start"
                                  fontSize={PAPER_MM_SPEC.openingSillFont}
                                  fontWeight="600"
                                  fill="#475569"
                                  fontFamily="Inter, sans-serif"
                                >
                                  {frac.sillText}
                                </text>
                              )}
                            </g>
                          )}
                        </g>
                      );
                    })}

                    {/* Portas (Giro / Dupla / Correr / Vão Livre) + Tag Fração Vertical */}
                    {vpDoors.map((door) => {
                      const host = vpWalls.find((w) => w.id === door.wallId);
                      if (!host) return null;
                      const dx = host.end.x - host.start.x;
                      const dy = host.end.y - host.start.y;
                      const len = Math.hypot(dx, dy);
                      if (len < 0.1) return null;

                      const ux = dx / len;
                      const uy = dy / len;
                      const nx = -uy;
                      const ny = ux;
                      const doorCx = host.start.x + ux * (door.offsetRatio * len);
                      const doorCy = host.start.y + uy * (door.offsetRatio * len);
                      const halfW = door.width / 2;
                      const facing = door.flipFacing ? -1 : 1;
                      const cat = door.category || 'Giro';

                      const leftX = (doorCx - ux * halfW) * mmPerMeter;
                      const leftY = -(doorCy - uy * halfW) * mmPerMeter;
                      const rightX = (doorCx + ux * halfW) * mmPerMeter;
                      const rightY = -(doorCy + uy * halfW) * mmPerMeter;

                      const frac = formatOpeningFractionTag(door.width, door.height, undefined, undefined);
                      const tagWorld = computeDoorTagWorldPos(door, host) ?? {
                        x: doorCx + nx * facing * (door.width * 0.44),
                        y: doorCy + ny * facing * (door.width * 0.44),
                      };
                      const tagX = tagWorld.x * mmPerMeter;
                      const tagY = -tagWorld.y * mmPerMeter;

                      return (
                        <g key={door.id}>
                          {/* Recorte branco da abertura na parede + fechamento de ombreiras */}
                          {!isWire && (
                            <line
                              x1={leftX}
                              y1={leftY}
                              x2={rightX}
                              y2={rightY}
                              stroke="#ffffff"
                              strokeWidth={host.thickness * mmPerMeter + 0.5}
                            />
                          )}
                          <line
                            x1={leftX - nx * ((host.thickness * mmPerMeter) / 2)}
                            y1={leftY + ny * ((host.thickness * mmPerMeter) / 2)}
                            x2={leftX + nx * ((host.thickness * mmPerMeter) / 2)}
                            y2={leftY - ny * ((host.thickness * mmPerMeter) / 2)}
                            stroke="#0f172a"
                            strokeWidth={0.35}
                          />
                          <line
                            x1={rightX - nx * ((host.thickness * mmPerMeter) / 2)}
                            y1={rightY + ny * ((host.thickness * mmPerMeter) / 2)}
                            x2={rightX + nx * ((host.thickness * mmPerMeter) / 2)}
                            y2={rightY - ny * ((host.thickness * mmPerMeter) / 2)}
                            stroke="#0f172a"
                            strokeWidth={0.35}
                          />
                          {cat === 'VaoLivre' ? (
                            <line
                              x1={leftX}
                              y1={leftY}
                              x2={rightX}
                              y2={rightY}
                              stroke={isColored ? '#64748b' : '#0f172a'}
                              strokeWidth={0.6}
                              strokeDasharray="2,1.5"
                            />
                          ) : cat === 'Correr' ? (
                            <>
                              <line
                                x1={leftX + nx * 0.8}
                                y1={leftY - ny * 0.8}
                                x2={(doorCx + ux * (halfW * 0.12)) * mmPerMeter + nx * 0.8}
                                y2={-(doorCy + uy * (halfW * 0.12)) * mmPerMeter - ny * 0.8}
                                stroke={doorStrokeColor}
                                strokeWidth={1.1}
                              />
                              <line
                                x1={(doorCx - ux * (halfW * 0.12)) * mmPerMeter - nx * 0.8}
                                y1={-(doorCy - uy * (halfW * 0.12)) * mmPerMeter + ny * 0.8}
                                x2={rightX - nx * 0.8}
                                y2={rightY + ny * 0.8}
                                stroke={doorStrokeColor}
                                strokeWidth={1.1}
                              />
                            </>
                          ) : cat === 'Dupla' ? (
                            <>
                              <line
                                x1={leftX}
                                y1={leftY}
                                x2={(doorCx - ux * halfW + nx * halfW * facing) * mmPerMeter}
                                y2={-(doorCy - uy * halfW + ny * halfW * facing) * mmPerMeter}
                                stroke={doorStrokeColor}
                                strokeWidth={1.1}
                              />
                              <line
                                x1={rightX}
                                y1={rightY}
                                x2={(doorCx + ux * halfW + nx * halfW * facing) * mmPerMeter}
                                y2={-(doorCy + uy * halfW + ny * halfW * facing) * mmPerMeter}
                                stroke={doorStrokeColor}
                                strokeWidth={1.1}
                              />
                            </>
                          ) : (
                            (() => {
                              const isLeft = !door.flipHand;
                              const hX = isLeft ? doorCx - ux * halfW : doorCx + ux * halfW;
                              const hY = isLeft ? doorCy - uy * halfW : doorCy + uy * halfW;
                              const endX = hX + nx * (door.width * facing);
                              const endY = hY + ny * (door.width * facing);
                              const closeX = isLeft ? rightX : leftX;
                              const closeY = isLeft ? rightY : leftY;
                              const rMm = door.width * mmPerMeter;
                              const sweep = (isLeft ? 1 : 0) ^ (facing > 0 ? 0 : 1);
                              return (
                                <>
                                  <line
                                    x1={hX * mmPerMeter}
                                    y1={-hY * mmPerMeter}
                                    x2={endX * mmPerMeter}
                                    y2={-endY * mmPerMeter}
                                    stroke={doorStrokeColor}
                                    strokeWidth={1.2}
                                  />
                                  <path
                                    d={`M ${endX * mmPerMeter} ${-endY * mmPerMeter} A ${rMm} ${rMm} 0 0 ${sweep} ${closeX} ${closeY}`}
                                    fill="none"
                                    stroke={doorStrokeColor}
                                    strokeWidth={0.45}
                                    strokeDasharray="1.8,1.2"
                                  />
                                </>
                              );
                            })()
                          )}
                          {showVpOpeningTags && door.showTag !== false && (
                            <g transform={`translate(${tagX}, ${tagY})`}>
                              {frac.code && (
                                <text
                                  x={-PAPER_MM_SPEC.openingLineHalfW - 0.5}
                                  y={0.5}
                                  textAnchor="end"
                                  fontSize={PAPER_MM_SPEC.openingSillFont}
                                  fontWeight="700"
                                  fill={doorTagColor}
                                  fontFamily="Inter, sans-serif"
                                >
                                  {frac.code}
                                </text>
                              )}
                              <text
                                x={0}
                                y={-0.45}
                                textAnchor="middle"
                                fontSize={PAPER_MM_SPEC.openingFont}
                                fontWeight="700"
                                fill={doorTagColor}
                                fontFamily="Inter, sans-serif"
                              >
                                {frac.widthText}
                              </text>
                              <line
                                x1={-PAPER_MM_SPEC.openingLineHalfW}
                                y1={0.1}
                                x2={PAPER_MM_SPEC.openingLineHalfW}
                                y2={0.1}
                                stroke={doorTagColor}
                                strokeWidth={0.22}
                              />
                              <text
                                x={0}
                                y={PAPER_MM_SPEC.openingFont + 0.15}
                                textAnchor="middle"
                                fontSize={PAPER_MM_SPEC.openingFont}
                                fontWeight="700"
                                fill={doorTagColor}
                                fontFamily="Inter, sans-serif"
                              >
                                {frac.heightText}
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })}
                    </g>

                    <g clipPath={vpCropActive ? `url(#${annotClipId})` : undefined}>
                    {/* Ambientes com Nome e m² (calibração ABNT NBR: 2.4 mm título / 2.0 mm área) */}
                    {vpRooms.map((room) => {
                      if (room.polygon.length < 3) return null;
                      const lp = getRoomLabelWorldPos(room);
                      const cx = lp.x * mmPerMeter;
                      const cy = -lp.y * mmPerMeter;

                      return (
                        <g key={room.id} transform={`translate(${cx}, ${cy})`}>
                          <text
                            textAnchor="middle"
                            y={-0.6}
                            fontSize={PAPER_MM_SPEC.roomTitleFont}
                            fontWeight="700"
                            fill="#0f172a"
                            fontFamily="Inter, sans-serif"
                          >
                            {room.name.toUpperCase()}
                          </text>
                          <text
                            textAnchor="middle"
                            y={PAPER_MM_SPEC.roomLineGap - 0.4}
                            fontSize={PAPER_MM_SPEC.roomAreaFont}
                            fill={roomAreaColor}
                            fontFamily="Inter, sans-serif"
                          >
                            {room.areaM2.toFixed(2)} m²
                          </text>
                        </g>
                      );
                    })}

                    {/* Cotas da Planta Baixa (calibração ABNT NBR: 2.0 mm + anti-sobreposição e linha líder em 0.15!) */}
                    {vpDims.map((dim, dIdx) => {
                      const resolved = resolveDimensionPoints(dim, vpWalls);
                      if (!resolved.valid) return null;
                      const dx = resolved.end.x - resolved.start.x;
                      const dy = resolved.end.y - resolved.start.y;
                      const len = Math.hypot(dx, dy);
                      if (len < 0.05) return null;

                      const ux = dx / len;
                      const uy = dy / len;
                      const nx = -uy;
                      const ny = ux;
                      const offset = dim.offset ?? 0.4;

                      const s1x = resolved.start.x * mmPerMeter;
                      const s1y = -resolved.start.y * mmPerMeter;
                      const s2x = resolved.end.x * mmPerMeter;
                      const s2y = -resolved.end.y * mmPerMeter;
                      const c1x = (resolved.start.x + nx * offset) * mmPerMeter;
                      const c1y = -(resolved.start.y + ny * offset) * mmPerMeter;
                      const c2x = (resolved.end.x + nx * offset) * mmPerMeter;
                      const c2y = -(resolved.end.y + ny * offset) * mmPerMeter;

                      const extDx = c1x - s1x;
                      const extDy = c1y - s1y;
                      const extLen = Math.hypot(extDx, extDy) || 1;
                      const extUx = extDx / extLen;
                      const extUy = extDy / extLen;
                      const extOver = PAPER_MM_SPEC.dimExtOvershoot;
                      const dimDx = c2x - c1x;
                      const dimDy = c2y - c1y;
                      const dimLen = Math.hypot(dimDx, dimDy) || 1;
                      const dimUx = dimDx / dimLen;
                      const dimUy = dimDy / dimLen;
                      const dimOver = PAPER_MM_SPEC.dimOvershoot;

                      // Tick arquitetônico 45°
                      const tickR = PAPER_MM_SPEC.dimTick;
                      const tAngle = Math.atan2(dimUy, dimUx) - Math.PI / 4;
                      const tdx = Math.cos(tAngle) * tickR;
                      const tdy = Math.sin(tAngle) * tickR;

                      const labelStr = len.toFixed(2);
                      const approxLabelW = labelStr.length * (PAPER_MM_SPEC.dimFont * 0.62);
                      const lblLayout = computeDimensionLabelLayout(
                        { x: c1x, y: c1y },
                        { x: c2x, y: c2y },
                        extUx,
                        extUy,
                        approxLabelW,
                        PAPER_MM_SPEC.dimTextOffset,
                        dIdx
                      );
                      const textAngleDeg = (lblLayout.angleRad * 180) / Math.PI;

                      return (
                        <g key={dim.id}>
                          {/* Linhas de chamada (extensão) */}
                          <line
                            x1={s1x + extUx * 0.5}
                            y1={s1y + extUy * 0.5}
                            x2={c1x + extUx * extOver}
                            y2={c1y + extUy * extOver}
                            stroke={dimColor}
                            strokeWidth={0.18}
                            strokeOpacity={0.75}
                          />
                          <line
                            x1={s2x + extUx * 0.5}
                            y1={s2y + extUy * 0.5}
                            x2={c2x + extUx * extOver}
                            y2={c2y + extUy * extOver}
                            stroke={dimColor}
                            strokeWidth={0.18}
                            strokeOpacity={0.75}
                          />
                          {/* Linha principal da cota */}
                          <line
                            x1={c1x - dimUx * dimOver}
                            y1={c1y - dimUy * dimOver}
                            x2={c2x + dimUx * dimOver}
                            y2={c2y + dimUy * dimOver}
                            stroke={dimColor}
                            strokeWidth={0.24}
                          />
                          {/* Ticks 45° NBR */}
                          <line x1={c1x - tdx} y1={c1y - tdy} x2={c1x + tdx} y2={c1y + tdy} stroke={dimColor} strokeWidth={0.4} />
                          <line x1={c2x - tdx} y1={c2y - tdy} x2={c2x + tdx} y2={c2y + tdy} stroke={dimColor} strokeWidth={0.4} />
                          {/* Linha líder fina se o trecho for curto (ex: 0.15) */}
                          {lblLayout.isTight && (
                            <line
                              x1={lblLayout.leaderStart.x}
                              y1={lblLayout.leaderStart.y}
                              x2={lblLayout.leaderEnd.x}
                              y2={lblLayout.leaderEnd.y}
                              stroke={dimColor}
                              strokeWidth={0.16}
                              strokeOpacity={0.75}
                            />
                          )}
                          {/* Valor numérico */}
                          <text
                            x={lblLayout.textX}
                            y={lblLayout.textY}
                            transform={`rotate(${textAngleDeg}, ${lblLayout.textX}, ${lblLayout.textY})`}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={PAPER_MM_SPEC.dimFont}
                            fontWeight="700"
                            fill={dimColor}
                            fontFamily="Inter, sans-serif"
                          >
                            {labelStr}
                          </text>
                        </g>
                      );
                    })}

                    {/* Linhas de Corte Normativas NBR / Revit com referência da Prancha (ex: 4 / A101, 5 / A101) */}
                    {(showVpSections ? elements.sections || [] : []).map((sec) => {
                      const dx = sec.end.x - sec.start.x;
                      const dy = sec.end.y - sec.start.y;
                      const sLen = Math.hypot(dx, dy);
                      if (sLen < 0.2) return null;
                      const nx = -dy / sLen;
                      const ny = dx / sLen;
                      const dir = sec.direction ?? 1;
                      const lookX = nx * dir;
                      const lookY = ny * dir;
                      const x1 = sec.start.x * mmPerMeter;
                      const y1 = -sec.start.y * mmPerMeter;
                      const x2 = sec.end.x * mmPerMeter;
                      const y2 = -sec.end.y * mmPerMeter;
                      const secRef = resolveSectionSheetReference(sec, sheets);
                      const secColor = isColored ? '#be185d' : '#0f172a';
                      const r = PAPER_MM_SPEC.sectionMarkerRadius;
                      const adx = lookX;
                      const ady = -lookY;
                      const px = -ady;
                      const py = adx;

                      return (
                        <g key={`sec-mark-${sec.id}`}>
                          <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={secColor}
                            strokeWidth={0.3}
                            strokeDasharray="4,1.6,0.7,1.6"
                          />
                          {[
                            { x: x1, y: y1 },
                            { x: x2, y: y2 },
                          ].map((pt, pi) => {
                            const tipX = pt.x + adx * (r + 2.2);
                            const tipY = pt.y + ady * (r + 2.2);
                            const b1X = pt.x + adx * (r * 0.78) - px * 1.7;
                            const b1Y = pt.y + ady * (r * 0.78) - py * 1.7;
                            const b2X = pt.x + adx * (r * 0.78) + px * 1.7;
                            const b2Y = pt.y + ady * (r * 0.78) + py * 1.7;
                            return (
                              <g key={pi}>
                                <polygon points={`${tipX},${tipY} ${b1X},${b1Y} ${b2X},${b2Y}`} fill={secColor} />
                                <circle cx={pt.x} cy={pt.y} r={r} fill="#ffffff" stroke={secColor} strokeWidth={0.38} />
                                <line x1={pt.x - r + 0.4} y1={pt.y} x2={pt.x + r - 0.4} y2={pt.y} stroke={secColor} strokeWidth={0.25} />
                                <text
                                  x={pt.x}
                                  y={pt.y - 0.8}
                                  textAnchor="middle"
                                  fontSize={PAPER_MM_SPEC.sectionTopFont}
                                  fontWeight="700"
                                  fill={secColor}
                                  fontFamily="Inter, sans-serif"
                                >
                                  {secRef.top}
                                </text>
                                <text
                                  x={pt.x}
                                  y={pt.y + 2.2}
                                  textAnchor="middle"
                                  fontSize={PAPER_MM_SPEC.sectionBottomFont}
                                  fontWeight="700"
                                  fill={secColor}
                                  fontFamily="Inter, sans-serif"
                                >
                                  {secRef.bottom}
                                </text>
                              </g>
                            );
                          })}
                        </g>
                      );
                    })}

                    {/* Cotas de Nível NBR 6492 (calibração ABNT NBR: r=1.6mm, texto=2.0mm) */}
                    {vpSpotElevations.map((sp) => {
                      const cx = sp.position.x * mmPerMeter;
                      const cy = -sp.position.y * mmPerMeter;
                      const r = PAPER_MM_SPEC.spotRadius;
                      return (
                        <g key={sp.id} transform={`translate(${cx}, ${cy})`}>
                          <circle cx={0} cy={0} r={r} fill="#ffffff" stroke="#0f172a" strokeWidth={0.3} />
                          <path d={`M 0 0 L ${r} 0 A ${r} ${r} 0 0 1 0 ${r} Z`} fill="#0f172a" />
                          <path d={`M 0 0 L ${-r} 0 A ${r} ${r} 0 0 1 0 ${-r} Z`} fill="#0f172a" />
                          <line x1={-r - 0.7} y1={0} x2={r + 6.5} y2={0} stroke="#0f172a" strokeWidth={0.24} />
                          <line x1={0} y1={-r - 0.7} x2={0} y2={r + 0.7} stroke="#0f172a" strokeWidth={0.24} />
                          <text
                            x={r + 0.9}
                            y={-0.45}
                            fontSize={PAPER_MM_SPEC.spotFont}
                            fontWeight="700"
                            fill="#0f172a"
                            fontFamily="Inter, sans-serif"
                          >
                            {formatElevationNBR(sp.elevation)}
                          </text>
                        </g>
                      );
                    })}

                    {/* Textos Livres (calibração ABNT NBR: 2.2mm base) */}
                    {vpTextNotes.map((tn) => (
                      <text
                        key={tn.id}
                        x={tn.position.x * mmPerMeter}
                        y={-tn.position.y * mmPerMeter}
                        transform={
                          tn.rotation
                            ? `rotate(${-tn.rotation}, ${tn.position.x * mmPerMeter}, ${-tn.position.y * mmPerMeter})`
                            : undefined
                        }
                        fontSize={PAPER_MM_SPEC.textNoteBaseFont * ((tn.fontSize || 12) / 12)}
                        fontWeight="600"
                        fill="#0f172a"
                        fontFamily="Inter, sans-serif"
                      >
                        {tn.text}
                      </text>
                    ))}

                    {/* Seta de Norte se marcada em "Mostrar em Outra Vista" para esta Planta */}
                    {vpForcedNorthArrows.map((na) => {
                      const r = PAPER_MM_SPEC.siteNorthRadius * (na.scale || 1);
                      return (
                        <g
                          key={na.id}
                          transform={`translate(${na.position.x * mmPerMeter}, ${-na.position.y * mmPerMeter}) rotate(${-(na.rotation || 0)})`}
                        >
                          <circle cx={0} cy={0} r={r} fill="#ffffff" stroke="#0f172a" strokeWidth={0.35} />
                          <polygon points={`0,${-r} ${r * 0.45},${r * 0.35} 0,0`} fill="#0f172a" />
                          <polygon points={`0,${-r} ${-r * 0.45},${r * 0.35} 0,0`} fill="none" stroke="#0f172a" strokeWidth={0.32} />
                          <text x={0} y={-r - 1.0} textAnchor="middle" fontSize={PAPER_MM_SPEC.siteNorthFont} fontWeight="bold" fill="#0f172a">
                            N
                          </text>
                        </g>
                      );
                    })}
                    </g>
                    {vpViewCfg.cropVisible && vpCropBox && (
                      <rect
                        x={vpCropBox.minX * mmPerMeter}
                        y={-vpCropBox.maxY * mmPerMeter}
                        width={Math.max(1, (vpCropBox.maxX - vpCropBox.minX) * mmPerMeter)}
                        height={Math.max(1, (vpCropBox.maxY - vpCropBox.minY) * mmPerMeter)}
                        fill="none"
                        stroke="#334155"
                        strokeWidth={0.28}
                      />
                    )}
                  </g>
                </svg>
                  );
                })()}

                {/* Rótulo Técnico Inferior Normativo (NBR 6492) */}
                <div
                  style={{
                    position: 'absolute',
                    bottom: '-34px',
                    left: '0',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    pointerEvents: 'none',
                  }}
                >
                  <div
                    style={{
                      width: '26px',
                      height: '26px',
                      borderRadius: '50%',
                      border: '1.5px solid #0f172a',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '12px',
                      fontWeight: 700,
                      color: '#0f172a',
                      background: '#ffffff',
                    }}
                  >
                    {index + 1}
                  </div>
                  <div style={{ minWidth: 160 }}>
                    <div
                      style={{
                        fontSize: '13px',
                        fontWeight: 700,
                        color: '#0f172a',
                        borderBottom: '1.2px solid #0f172a',
                        paddingBottom: 2,
                      }}
                    >
                      {vpViewCfg.titleOnSheet?.trim() || vp.name}
                    </div>
                    <div style={{ fontSize: '11px', color: '#334155', marginTop: 2 }}>
                      {vp.scale}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {/* 4. Carimbo / Selo Técnico Padrão Prefeitura / ABNT NBR 13142 (185 × 287 mm no canto inferior direito) */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: `${stampXMm * PX_PER_MM}px`,
              top: `${stampYMm * PX_PER_MM}px`,
              width: `${stampWidthMm * PX_PER_MM}px`,
              height: `${stampHeightMm * PX_PER_MM}px`,
              border: '1.5px solid #0f172a',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              color: '#0f172a',
              fontFamily: 'Inter, Arial, sans-serif',
              boxSizing: 'border-box',
              overflow: 'hidden',
            }}
          >
            {/* Bloco 1: Cabeçalho Órgão Aprovador / Prefeitura (Área livre para carimbos de aprovação) */}
            <div
              style={{
                height: `${hHeader * PX_PER_MM}px`,
                borderBottom: '1.2px solid #0f172a',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '8px 14px',
                boxSizing: 'border-box',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              <input
                value={stamp.municipalityHeader ?? 'PREFEITURA'}
                onChange={(e) => updateStampField({ municipalityHeader: e.target.value })}
                placeholder="PMM / PREFEITURA"
                style={{
                  width: '100%',
                  textAlign: 'center',
                  fontWeight: 700,
                  fontSize: `${Math.round(28 * stampFontScale)}px`,
                  letterSpacing: '0.06em',
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: '#0f172a',
                  textTransform: 'uppercase',
                  marginTop: `-${Math.round(14 * stampFontScale)}px`,
                }}
              />
            </div>

            {/* Bloco 2: Escala / Data | Nº Prancha | Plantas */}
            <div
              style={{
                height: `${hMeta * PX_PER_MM}px`,
                borderBottom: '1.2px solid #0f172a',
                display: 'flex',
                boxSizing: 'border-box',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              {/* Col 1 (30%): Escala + Data */}
              <div
                style={{
                  width: '30%',
                  borderRight: '1px solid #0f172a',
                  display: 'flex',
                  flexDirection: 'column',
                  boxSizing: 'border-box',
                }}
              >
                <div
                  style={{
                    flex: 1,
                    borderBottom: '1px solid #0f172a',
                    padding: '0 6px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    overflow: 'hidden',
                  }}
                >
                  <span style={{ fontSize: `${Math.round(8.5 * stampFontScale)}px`, color: '#334155', flexShrink: 0 }}>
                    Escala:
                  </span>
                  <input
                    value={stamp.scale || ''}
                    onChange={(e) => updateStampField({ scale: e.target.value })}
                    style={{
                      width: '100%',
                      minWidth: 0,
                      fontSize: `${Math.round(9 * stampFontScale)}px`,
                      fontWeight: 600,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: '#0f172a',
                    }}
                  />
                </div>
                <div
                  style={{
                    flex: 1,
                    padding: '0 6px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    overflow: 'hidden',
                  }}
                >
                  <span style={{ fontSize: `${Math.round(8.5 * stampFontScale)}px`, color: '#334155', flexShrink: 0 }}>
                    Data:
                  </span>
                  <input
                    value={stamp.date || ''}
                    onChange={(e) => updateStampField({ date: e.target.value })}
                    style={{
                      width: '100%',
                      minWidth: 0,
                      fontSize: `${Math.round(8.5 * stampFontScale)}px`,
                      fontWeight: 600,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: '#0f172a',
                    }}
                  />
                </div>
              </div>

              {/* Col 2 (20%): Nº Prancha */}
              <div
                style={{
                  width: '20%',
                  borderRight: '1px solid #0f172a',
                  padding: '3px 4px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                }}
              >
                <span style={{ fontSize: `${Math.round(8 * stampFontScale)}px`, color: '#334155' }}>Nº Prancha:</span>
                <input
                  value={stamp.sheetNumber || ''}
                  onChange={(e) => updateStampField({ sheetNumber: e.target.value })}
                  style={{
                    width: '100%',
                    textAlign: 'center',
                    fontSize: `${Math.round(10 * stampFontScale)}px`,
                    fontWeight: 700,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    color: '#0f172a',
                    textTransform: 'uppercase',
                  }}
                />
              </div>

              {/* Col 3 (50%): Plantas / Conteúdo */}
              <div
                style={{
                  width: '50%',
                  padding: '3px 6px',
                  display: 'flex',
                  flexDirection: 'column',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                }}
              >
                <span style={{ fontSize: `${Math.round(8 * stampFontScale)}px`, color: '#334155', lineHeight: 1.1 }}>
                  Plantas:
                </span>
                <textarea
                  value={stamp.sheetTitle || ''}
                  onChange={(e) => updateStampField({ sheetTitle: e.target.value })}
                  rows={2}
                  style={{
                    width: '100%',
                    flex: 1,
                    resize: 'none',
                    overflow: 'hidden',
                    fontSize: `${Math.round(8.5 * stampFontScale)}px`,
                    lineHeight: 1.25,
                    fontWeight: 500,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    color: '#0f172a',
                    fontFamily: 'inherit',
                    padding: 0,
                  }}
                />
              </div>
            </div>

            {/* Bloco 3: Objeto / Descrição Completa do Projeto */}
            <div
              style={{
                height: `${hDesc * PX_PER_MM}px`,
                borderBottom: '1.2px solid #0f172a',
                padding: '10px 14px',
                display: 'flex',
                alignItems: 'center',
                boxSizing: 'border-box',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              <textarea
                value={stamp.projectTitle || ''}
                onChange={(e) => updateStampField({ projectTitle: e.target.value })}
                rows={4}
                placeholder="PROJETO ARQUITETÔNICO DE EDIFICAÇÃO RESIDENCIAL..."
                style={{
                  width: '100%',
                  height: '100%',
                  resize: 'none',
                  overflow: 'hidden',
                  fontSize: `${Math.round(10.5 * stampFontScale)}px`,
                  lineHeight: 1.4,
                  fontWeight: 600,
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: '#0f172a',
                  fontFamily: 'inherit',
                  textTransform: 'uppercase',
                  padding: 0,
                }}
              />
            </div>

            {/* Bloco 4: Responsável Técnico (Nome / Título) | Nº Registro (CREA/CAU) | Endereço */}
            <div
              style={{
                height: `${hTech * PX_PER_MM}px`,
                borderBottom: '1.2px solid #0f172a',
                display: 'flex',
                boxSizing: 'border-box',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              {/* Col 1 (38%): Nome + Título */}
              <div
                style={{
                  width: '38%',
                  borderRight: '1px solid #0f172a',
                  display: 'flex',
                  flexDirection: 'column',
                  boxSizing: 'border-box',
                }}
              >
                <div
                  style={{
                    flex: 1,
                    borderBottom: '1px solid #0f172a',
                    padding: '0 6px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    overflow: 'hidden',
                  }}
                >
                  <span style={{ fontSize: `${Math.round(8 * stampFontScale)}px`, color: '#334155', flexShrink: 0 }}>
                    Nome:
                  </span>
                  <input
                    value={stamp.authorName || ''}
                    onChange={(e) => updateStampField({ authorName: e.target.value })}
                    style={{
                      width: '100%',
                      minWidth: 0,
                      fontSize: `${Math.round(8.5 * stampFontScale)}px`,
                      fontWeight: 600,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: '#0f172a',
                      textTransform: 'uppercase',
                    }}
                  />
                </div>
                <div
                  style={{
                    flex: 1,
                    padding: '0 6px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    overflow: 'hidden',
                  }}
                >
                  <span style={{ fontSize: `${Math.round(8 * stampFontScale)}px`, color: '#334155', flexShrink: 0 }}>
                    Título:
                  </span>
                  <input
                    value={stamp.authorTitle ?? ''}
                    onChange={(e) => updateStampField({ authorTitle: e.target.value })}
                    placeholder="ENGENHEIRO CIVIL"
                    style={{
                      width: '100%',
                      minWidth: 0,
                      fontSize: `${Math.round(8.5 * stampFontScale)}px`,
                      fontWeight: 600,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: '#0f172a',
                      textTransform: 'uppercase',
                    }}
                  />
                </div>
              </div>

              {/* Col 2 (22%): Nº Registro */}
              <div
                style={{
                  width: '22%',
                  borderRight: '1px solid #0f172a',
                  padding: '3px 4px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                }}
              >
                <span style={{ fontSize: `${Math.round(7.5 * stampFontScale)}px`, color: '#334155', lineHeight: 1.15 }}>
                  Nº Registro (CREA/CAU)
                </span>
                <input
                  value={stamp.authorRegistry ?? ''}
                  onChange={(e) => updateStampField({ authorRegistry: e.target.value })}
                  placeholder="0000000000"
                  style={{
                    width: '100%',
                    textAlign: 'center',
                    fontSize: `${Math.round(9 * stampFontScale)}px`,
                    fontWeight: 700,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    color: '#0f172a',
                    marginTop: 2,
                  }}
                />
              </div>

              {/* Col 3 (40%): Endereço */}
              <div
                style={{
                  width: '40%',
                  padding: '3px 6px',
                  display: 'flex',
                  flexDirection: 'column',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                }}
              >
                <span style={{ fontSize: `${Math.round(7.5 * stampFontScale)}px`, color: '#334155', lineHeight: 1.1 }}>
                  Endereço:
                </span>
                <textarea
                  value={stamp.address ?? ''}
                  onChange={(e) => updateStampField({ address: e.target.value })}
                  rows={3}
                  placeholder="Rua, Quadra, Lote, Bairro / Município"
                  style={{
                    width: '100%',
                    flex: 1,
                    resize: 'none',
                    overflow: 'hidden',
                    fontSize: `${Math.round(8 * stampFontScale)}px`,
                    lineHeight: 1.25,
                    fontWeight: 500,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    color: '#0f172a',
                    fontFamily: 'inherit',
                    padding: 0,
                  }}
                />
              </div>
            </div>

            {/* Bloco 5: Declaração Legal / Observações */}
            <div
              style={{
                height: `${hDecl * PX_PER_MM}px`,
                borderBottom: '1.2px solid #0f172a',
                padding: '6px 10px',
                display: 'flex',
                alignItems: 'center',
                boxSizing: 'border-box',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              <textarea
                value={stamp.legalDeclaration ?? ''}
                onChange={(e) => updateStampField({ legalDeclaration: e.target.value })}
                rows={4}
                style={{
                  width: '100%',
                  height: '100%',
                  resize: 'none',
                  overflow: 'hidden',
                  fontSize: `${Math.round(8.5 * stampFontScale)}px`,
                  lineHeight: 1.35,
                  fontWeight: 500,
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: '#1e293b',
                  fontFamily: 'inherit',
                  padding: 0,
                }}
              />
            </div>

            {/* Bloco 6: Assinatura — Autor do Projeto */}
            <div
              style={{
                height: `${hAuthorSign * PX_PER_MM}px`,
                borderBottom: '1.2px solid #0f172a',
                padding: '4px 10px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                boxSizing: 'border-box',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              <div style={{ borderTop: '1px solid #334155', paddingTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: '36%',
                    fontSize: `${Math.round(8 * stampFontScale)}px`,
                    fontWeight: 700,
                    color: '#0f172a',
                    flexShrink: 0,
                  }}
                >
                  AUTOR DO PROJETO
                </span>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
                  <input
                    value={stamp.authorName || ''}
                    onChange={(e) => updateStampField({ authorName: e.target.value })}
                    style={{
                      width: '100%',
                      textAlign: 'center',
                      fontSize: `${Math.round(8.5 * stampFontScale)}px`,
                      fontWeight: 700,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: '#0f172a',
                      textTransform: 'uppercase',
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 3, width: '100%' }}>
                    <span style={{ fontSize: `${Math.round(7.5 * stampFontScale)}px`, color: '#475569' }}>CREA/CAU:</span>
                    <input
                      value={stamp.authorRegistry ?? ''}
                      onChange={(e) => updateStampField({ authorRegistry: e.target.value })}
                      placeholder="Registro"
                      style={{
                        width: '90px',
                        fontSize: `${Math.round(7.5 * stampFontScale)}px`,
                        fontWeight: 600,
                        border: 'none',
                        outline: 'none',
                        background: 'transparent',
                        color: '#334155',
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Bloco 7: Assinatura — Proprietário */}
            <div
              style={{
                height: `${hOwnerSign * PX_PER_MM}px`,
                padding: '4px 10px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                boxSizing: 'border-box',
                overflow: 'hidden',
                flex: 1,
              }}
            >
              <div style={{ borderTop: '1px solid #334155', paddingTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: '36%',
                    fontSize: `${Math.round(8 * stampFontScale)}px`,
                    fontWeight: 700,
                    color: '#0f172a',
                    flexShrink: 0,
                  }}
                >
                  PROPRIETÁRIO
                </span>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
                  <input
                    value={stamp.clientName || ''}
                    onChange={(e) => updateStampField({ clientName: e.target.value })}
                    style={{
                      width: '100%',
                      textAlign: 'center',
                      fontSize: `${Math.round(8.5 * stampFontScale)}px`,
                      fontWeight: 700,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: '#0f172a',
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 3, width: '100%' }}>
                    <span style={{ fontSize: `${Math.round(7.5 * stampFontScale)}px`, color: '#475569' }}>CPF:</span>
                    <input
                      value={stamp.clientCpf ?? ''}
                      onChange={(e) => updateStampField({ clientCpf: e.target.value })}
                      placeholder="000.000.000-00"
                      style={{
                        width: '105px',
                        fontSize: `${Math.round(7.5 * stampFontScale)}px`,
                        fontWeight: 600,
                        border: 'none',
                        outline: 'none',
                        background: 'transparent',
                        color: '#334155',
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 5. Coluna Direita de Quadros Normativos acima do Carimbo (Quadro de Áreas + Fossa/Filtro/Sumidouro + Esquadrias) */}
          {(currentSheet?.showAreaSchedule || currentSheet?.showSanitationSchedule || currentSheet?.showSchedules) && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                left: `${stampXMm * PX_PER_MM}px`,
                top: `${(otherMarginMm + 12) * PX_PER_MM}px`,
                width: `${stampWidthMm * PX_PER_MM}px`,
                display: 'flex',
                flexDirection: 'column',
                gap: 20,
                boxSizing: 'border-box',
              }}
            >
              {/* 5A. QUADRO DE ÁREAS URBANÍSTICAS (Padrão Prefeitura) */}
              {currentSheet?.showAreaSchedule && (
                <div
                  style={{
                    background: '#ffffff',
                    border: '1.3px solid #0f172a',
                    color: '#0f172a',
                    fontFamily: 'Inter, Arial, sans-serif',
                    fontSize: '10px',
                  }}
                >
                  <div
                    style={{
                      background: '#f8fafc',
                      borderBottom: '1.2px solid #0f172a',
                      padding: '5px 8px',
                      fontWeight: 700,
                      textAlign: 'center',
                      fontSize: '11px',
                      letterSpacing: '0.03em',
                    }}
                  >
                    QUADRO DE ÁREAS
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <tbody>
                      {urbanMetrics.rows.map((r) => (
                        <tr key={r.label} style={{ borderBottom: '1px solid #0f172a' }}>
                          <td
                            style={{
                              padding: '4px 8px',
                              borderRight: '1px solid #0f172a',
                              fontWeight: 600,
                              width: '62%',
                            }}
                          >
                            {r.label}
                          </td>
                          <td
                            style={{
                              padding: '4px 8px',
                              textAlign: 'center',
                              fontWeight: 600,
                            }}
                          >
                            {r.value}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* 5B. TABELA FOSSA, FILTRO E SUMIDOURO */}
              {currentSheet?.showSanitationSchedule && (
                <div
                  style={{
                    background: '#ffffff',
                    border: '1.3px solid #0f172a',
                    color: '#0f172a',
                    fontFamily: 'Inter, Arial, sans-serif',
                    fontSize: '9.5px',
                  }}
                >
                  <div
                    style={{
                      background: '#f8fafc',
                      borderBottom: '1.2px solid #0f172a',
                      padding: '5px 8px',
                      fontWeight: 700,
                      textAlign: 'center',
                      fontSize: '10.5px',
                      letterSpacing: '0.03em',
                    }}
                  >
                    FOSSA, FILTRO E SUMIDOURO
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid #0f172a', background: '#f8fafc' }}>
                        <th style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }} />
                        <th style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>CAPACIDADE</th>
                        <th style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>C</th>
                        <th style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>Ø</th>
                        <th style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>ALT.</th>
                        <th style={{ padding: '4px 4px' }}>VOL.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sanitationRows.map((row) => (
                        <tr key={row.unit} style={{ borderBottom: '1px solid #0f172a' }}>
                          <td style={{ padding: '4px 5px', borderRight: '1px solid #0f172a', fontWeight: 700, textAlign: 'left' }}>
                            {row.unit}
                          </td>
                          <td style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>{row.spec.capacity}</td>
                          <td style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>{row.spec.length}</td>
                          <td style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>{row.spec.diameter}</td>
                          <td style={{ padding: '4px 4px', borderRight: '1px solid #0f172a' }}>{row.spec.height}</td>
                          <td style={{ padding: '4px 4px', fontWeight: 600 }}>{row.spec.volume}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* 5C. QUADRO DE ESQUADRIAS */}
              {currentSheet?.showSchedules && (
                <div
                  style={{
                    background: '#ffffff',
                    border: '1.2px solid #0f172a',
                    fontSize: '10px',
                    color: '#0f172a',
                    boxSizing: 'border-box',
                  }}
                >
                  <div
                    style={{
                      background: '#f1f5f9',
                      borderBottom: '1.2px solid #0f172a',
                      padding: '5px',
                      fontWeight: 700,
                      textAlign: 'center',
                      fontSize: '11px',
                    }}
                  >
                    QUADRO DE ESQUADRIAS
                  </div>

                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                    <thead>
                      <tr style={{ background: '#f8fafc', borderBottom: '1px solid #cbd5e1' }}>
                        <th style={{ padding: '4px 5px' }}>CÓD</th>
                        <th style={{ padding: '4px 5px' }}>TIPO</th>
                        <th style={{ padding: '4px 5px' }}>L (cm)</th>
                        <th style={{ padding: '4px 5px' }}>H (cm)</th>
                        <th style={{ padding: '4px 5px' }}>PEIT</th>
                        <th style={{ padding: '4px 5px' }}>QTD</th>
                      </tr>
                    </thead>
                    <tbody>
                      {doorSchedule.map((d) => (
                        <tr key={`${d.code}-${d.label}-${d.width}`} style={{ borderBottom: '1px solid #e2e8f0' }}>
                          <td style={{ padding: '3px 5px', fontWeight: 600 }}>{d.code}</td>
                          <td style={{ padding: '3px 5px' }}>{d.label}</td>
                          <td style={{ padding: '3px 5px' }}>{Math.round(d.width * 100)}</td>
                          <td style={{ padding: '3px 5px' }}>{Math.round(d.height * 100)}</td>
                          <td style={{ padding: '3px 5px' }}>0</td>
                          <td style={{ padding: '3px 5px', fontWeight: 600 }}>{d.count}</td>
                        </tr>
                      ))}
                      {windowSchedule.map((w) => (
                        <tr key={`${w.code}-${w.label}-${w.width}`} style={{ borderBottom: '1px solid #e2e8f0' }}>
                          <td style={{ padding: '3px 5px', fontWeight: 600 }}>{w.code}</td>
                          <td style={{ padding: '3px 5px' }}>{w.label}</td>
                          <td style={{ padding: '3px 5px' }}>{Math.round(w.width * 100)}</td>
                          <td style={{ padding: '3px 5px' }}>{Math.round(w.height * 100)}</td>
                          <td style={{ padding: '3px 5px' }}>{Math.round(w.sill * 100)}</td>
                          <td style={{ padding: '3px 5px', fontWeight: 600 }}>{w.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
