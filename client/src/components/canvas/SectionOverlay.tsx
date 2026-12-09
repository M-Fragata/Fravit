import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type { Point2D, DimensionElement, SpotElevationElement, CropBox2D } from '../../cad-core/types';
import { drawRevitDimension } from '../../cad-core/geometry/revitDimension';
import { drawSpotElevation2D, formatElevationNBR } from '../../cad-core/geometry/annotations2D';
import { computeOrthoViewProjection } from '../../cad-core/geometry/sheetProjection';
import {
  resolveViewSettings,
  PAPER_MM_SPEC,
  paperMmToPx,
  isCategoryVisibleInView,
  getAnnotationCropBox,
  normalizeCropBox,
} from '../../cad-core/geometry/viewDisplay';

interface SectionOverlayProps {
  sectionPanRef: React.MutableRefObject<{ u: number; z: number }>;
  zoomRef: React.MutableRefObject<number>;
  triggerRender: () => void;
  onCursorMove?: (worldPos: Point2D) => void;
  onPickModelElement?: (clientX: number, clientY: number) => string | null;
  onZoomToFit?: () => void;
}

function distPointToSegment2D(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

interface SectionSnapTarget {
  z: number;
  label: string;
  type: 'level' | 'wall_top' | 'opening';
}

export const SectionOverlay: React.FC<SectionOverlayProps> = ({
  sectionPanRef,
  zoomRef,
  triggerRender,
  onCursorMove,
  onPickModelElement,
  onZoomToFit,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const state = useBIM();
  const { activeTool, activeLevelId, activeSectionId, elements, levels, selectedElementIds, viewSettings } = state;

  const currentSection =
    elements.sections.find((s) => s.id === activeSectionId) || elements.sections[0];
  const secViewCfg = resolveViewSettings(viewSettings, 'section', currentSection?.id);
  const secIsMono = secViewCfg.visualStyle === 'hiddenLine';

  // Projeção analítica dos ambientes cortados e cotas de nível da planta próximas ao corte
  const sectionAnnotations = useMemo(() => {
    if (!currentSection) return { roomTags: [], spotElevations: [] };
    const proj = computeOrthoViewProjection('section', currentSection.id, elements, levels);
    return {
      roomTags: proj.roomTags,
      spotElevations: proj.spotElevations,
    };
  }, [currentSection, elements, levels]);

  // Estados de cotagem interativa no corte (coordenadas u, z em metros)
  const [secDimP1, setSecDimP1] = useState<{ u: number; z: number } | null>(null);
  const [secDimP2, setSecDimP2] = useState<{ u: number; z: number } | null>(null);
  const [currentSectionSnap, setCurrentSectionSnap] = useState<{
    point: { u: number; z: number };
    label?: string;
  } | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [hoveredCropEdge, setHoveredCropEdge] = useState<'left' | 'right' | 'top' | 'bottom' | null>(null);

  const rawMousePosRef = useRef<{ x: number; y: number }>({ x: -100, y: -100 });
  const isDraggingPanRef = useRef<boolean>(false);
  const startDragMouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const lastMiddleClickRef = useRef<number>(0);
  const cropDragRef = useRef<{
    edge: 'left' | 'right' | 'top' | 'bottom';
    currentBox: CropBox2D;
  } | null>(null);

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

  // Conversores de Coordenadas: Espaço de Seção (u: horizontal, z: elevação) <-> Tela
  const sectionToScreen = useCallback(
    (u: number, z: number): Point2D => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const centerX = canvas.width / 2;
      const centerY = canvas.height / 2;
      const zoom = zoomRef.current;

      const sx = centerX + (u - sectionPanRef.current.u) * zoom;
      const sy = centerY - (z - sectionPanRef.current.z) * zoom;
      return { x: sx, y: sy };
    },
    [sectionPanRef, zoomRef]
  );

  const screenToSection = useCallback(
    (sx: number, sy: number): { u: number; z: number } => {
      const canvas = canvasRef.current;
      if (!canvas) return { u: 0, z: 0 };
      const centerX = canvas.width / 2;
      const centerY = canvas.height / 2;
      const zoom = zoomRef.current;

      const u = sectionPanRef.current.u + (sx - centerX) / zoom;
      const z = sectionPanRef.current.z - (sy - centerY) / zoom;
      return { u, z };
    },
    [sectionPanRef, zoomRef]
  );

  // Lista de pontos de snap verticais na seção
  const getSnapTargets = useCallback((): SectionSnapTarget[] => {
    const targets: SectionSnapTarget[] = [];

    // Níveis
    levels.forEach((lvl) => {
      targets.push({
        z: lvl.elevation,
        label: `${lvl.name} (${lvl.elevation.toFixed(2)}m)`,
        type: 'level',
      });
    });

    // Topo de paredes
    elements.walls.forEach((w) => {
      const lvl = levels.find((l) => l.id === w.levelId) || levels[0];
      const topZ = (lvl?.elevation || 0) + (w.height || 2.8);
      if (!targets.some((t) => Math.abs(t.z - topZ) < 0.01)) {
        targets.push({
          z: topZ,
          label: `Topo Parede (${topZ.toFixed(2)}m)`,
          type: 'wall_top',
        });
      }
    });

    // Aberturas (peitoris e dintéis)
    elements.windows.forEach((win) => {
      const lvl = levels.find((l) => l.id === win.levelId) || levels[0];
      const sillZ = (lvl?.elevation || 0) + win.sillHeight;
      const lintelZ = sillZ + win.height;
      if (!targets.some((t) => Math.abs(t.z - sillZ) < 0.01)) {
        targets.push({
          z: sillZ,
          label: `Peitoril (${sillZ.toFixed(2)}m)`,
          type: 'opening',
        });
      }
      if (!targets.some((t) => Math.abs(t.z - lintelZ) < 0.01)) {
        targets.push({
          z: lintelZ,
          label: `Dintel Janela (${lintelZ.toFixed(2)}m)`,
          type: 'opening',
        });
      }
    });

    elements.doors.forEach((door) => {
      const lvl = levels.find((l) => l.id === door.levelId) || levels[0];
      const lintelZ = (lvl?.elevation || 0) + door.height;
      if (!targets.some((t) => Math.abs(t.z - lintelZ) < 0.01)) {
        targets.push({
          z: lintelZ,
          label: `Vão Porta (${lintelZ.toFixed(2)}m)`,
          type: 'opening',
        });
      }
    });

    // Pisos (incluindo pisos externos com desnível ex: -0.05, -0.80, -0.90)
    elements.floors.forEach((fl) => {
      const lvl = levels.find((l) => l.id === fl.levelId) || levels[0];
      const zFl = (lvl?.elevation || 0) + (fl.elevationOffset || 0);
      if (!targets.some((t) => Math.abs(t.z - zFl) < 0.01)) {
        targets.push({
          z: zFl,
          label: `Piso (${formatElevationNBR(zFl)}m)`,
          type: 'level',
        });
      }
    });

    return targets;
  }, [levels, elements.walls, elements.windows, elements.doors, elements.floors]);

  // Loop de Renderização no Canvas da Seção
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (!currentSection) return;

      const snapped = currentSectionSnap?.point;
      // Escala real de papel no Corte (padrão Revit): cresce no zoom in e encolhe no zoom out junto com a edificação!
      const pxPerMm = paperMmToPx(1, secViewCfg.scale, zoomRef.current);

      const showSecRooms = isCategoryVisibleInView(secViewCfg, 'rooms');
      const showSecSpots = isCategoryVisibleInView(secViewCfg, 'spotElevations');
      const showSecDims = isCategoryVisibleInView(secViewCfg, 'dimensions');
      const cropBox = secViewCfg.cropBox;
      const isCropActive = Boolean(secViewCfg.cropEnabled && cropBox);
      const annotBox = cropBox
        ? getAnnotationCropBox(cropBox, secViewCfg.scale, secViewCfg.annotationCrop, secViewCfg.annotationCropOffsetM)
        : null;

      if (isCropActive && annotBox) {
        const tl = sectionToScreen(annotBox.minX, annotBox.maxY);
        const br = sectionToScreen(annotBox.maxX, annotBox.minY);
        ctx.save();
        ctx.beginPath();
        ctx.rect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        ctx.clip();
      }

      // ==========================================
      // A0. Tags de Ambientes cortados pela Linha de Corte (texto limpo sem caixinha)
      // ==========================================
      const titleFs = PAPER_MM_SPEC.sectionRoomTitleFont * pxPerMm;
      const areaFs = PAPER_MM_SPEC.sectionRoomAreaFont * pxPerMm;
      const lineGap = PAPER_MM_SPEC.sectionRoomLineGap * pxPerMm;
      if (showSecRooms && titleFs >= 1.8) {
        sectionAnnotations.roomTags.forEach((rt) => {
          const sc = sectionToScreen(rt.u, rt.z);
          const title = rt.name.toUpperCase();
          const areaStr = `${rt.areaM2.toFixed(0)} m²`;

          ctx.save();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = secIsMono ? '#0f172a' : '#f8fafc';
          ctx.font = `700 ${titleFs}px "Inter", sans-serif`;
          ctx.fillText(title, sc.x, sc.y - lineGap * 0.45);

          ctx.fillStyle = secIsMono ? '#475569' : '#4ade80';
          ctx.font = `700 ${areaFs}px "JetBrains Mono", monospace`;
          ctx.fillText(areaStr, sc.x, sc.y + lineGap * 0.5);
          ctx.restore();
        });
      }

      // ==========================================
      // A1. Cotas de Nível no Corte (Spot Elevations NBR 6492 — escala real de papel)
      // ==========================================
      if (showSecSpots) {
        sectionAnnotations.spotElevations.forEach((sp) => {
          drawSpotElevation2D(ctx, { x: sp.u, y: sp.z }, sp.elevation, sectionToScreen, {
            selected: selectedElementIds.includes(sp.id),
            label: sp.label,
            pxPerMm,
            paperMode: secIsMono,
          });
        });
      }

      // ==========================================
      // A2. Cotas Técnicas do Corte Salvas (verticais, horizontais e inclinadas — escala real de papel!)
      // ==========================================
      const secDimensions = showSecDims
        ? elements.dimensions.filter(
            (d) => d.view === 'section' && (!d.sectionId || d.sectionId === currentSection.id)
          )
        : [];

      secDimensions.forEach((dim, dimIdx) => {
        const p1Screen = sectionToScreen(dim.start.x, dim.start.y);
        const p2Screen = sectionToScreen(dim.end.x, dim.end.y);

        const du = dim.end.x - dim.start.x;
        const dz = dim.end.y - dim.start.y;
        const len = Math.hypot(du, dz);
        if (len < 0.01) return;

        // Vetor normal perpendicular real em coordenadas de seção (u, z)
        const nu = -dz / len;
        const nz = du / len;
        const off = dim.offset ?? 0.4;
        const sc1 = sectionToScreen(dim.start.x + nu * off, dim.start.y + nz * off);
        const sc2 = sectionToScreen(dim.end.x + nu * off, dim.end.y + nz * off);
        const isSelected = selectedElementIds.includes(dim.id);

        drawRevitDimension(ctx, p1Screen, p2Screen, sc1, sc2, len, {
          pxPerMm,
          color: isSelected ? (secIsMono ? '#0284c7' : '#f59e0b') : secIsMono ? '#0f172a' : '#38bdf8',
          textColor: isSelected ? (secIsMono ? '#0284c7' : '#f59e0b') : secIsMono ? '#0f172a' : '#f8fafc',
          staggerIndex: dimIdx,
        });
      });

      if (isCropActive && annotBox) {
        ctx.restore();
      }

      // Moldura da Região de Recorte no Corte + 4 alças azuis arrastáveis
      if (secViewCfg.cropVisible && cropBox) {
        const tl = sectionToScreen(cropBox.minX, cropBox.maxY);
        const br = sectionToScreen(cropBox.maxX, cropBox.minY);
        ctx.save();
        if (secViewCfg.annotationCrop && annotBox) {
          const atl = sectionToScreen(annotBox.minX, annotBox.maxY);
          const abr = sectionToScreen(annotBox.maxX, annotBox.minY);
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = secIsMono ? 'rgba(71, 85, 105, 0.55)' : 'rgba(148, 163, 184, 0.55)';
          ctx.lineWidth = 1.1;
          ctx.strokeRect(atl.x, atl.y, abr.x - atl.x, abr.y - atl.y);
          ctx.setLineDash([]);
        }
        const isInteracting = Boolean(cropDragRef.current || hoveredCropEdge);
        ctx.strokeStyle = isInteracting ? '#0284c7' : secIsMono ? '#0f172a' : '#38bdf8';
        ctx.lineWidth = isInteracting ? 2.0 : 1.4;
        ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

        const midU = (cropBox.minX + cropBox.maxX) / 2;
        const midZ = (cropBox.minY + cropBox.maxY) / 2;
        const handles = [
          { edge: 'left' as const, pt: sectionToScreen(cropBox.minX, midZ) },
          { edge: 'right' as const, pt: sectionToScreen(cropBox.maxX, midZ) },
          { edge: 'top' as const, pt: sectionToScreen(midU, cropBox.maxY) },
          { edge: 'bottom' as const, pt: sectionToScreen(midU, cropBox.minY) },
        ];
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
      // B. Preview Interativo da Ferramenta Cota (DI) ou Cota de Nível (EL)
      // ==========================================
      if (activeTool === 'spotElevation' && snapped) {
        drawSpotElevation2D(ctx, { x: snapped.u, y: snapped.z }, Math.round(snapped.z * 100) / 100, sectionToScreen, {
          selected: true,
          alpha: 0.85,
          pxPerMm,
          paperMode: secIsMono,
        });
      }

      if (activeTool === 'dimension' && snapped) {
        if (!secDimP1) {
          // Fase 1: Seleção do Primeiro Ponto
          const sPos = sectionToScreen(snapped.u, snapped.z);

          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(sPos.x, sPos.y, 6, 0, Math.PI * 2);
          ctx.stroke();

          // Dica Flutuante
          const label = currentSectionSnap?.label || 'Clique no primeiro ponto da cota no corte';
          ctx.font = '500 11px "Inter", sans-serif';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
          ctx.strokeStyle = '#38bdf8';
          ctx.beginPath();
          ctx.roundRect(sPos.x - lw / 2 - 8, sPos.y - 30, lw + 16, 22, 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#38bdf8';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, sPos.x, sPos.y - 19);
          ctx.restore();
        } else if (secDimP1 && !secDimP2) {
          // Fase 2: Seleção do Segundo Ponto
          const s1 = sectionToScreen(secDimP1.u, secDimP1.z);
          const s2 = sectionToScreen(snapped.u, snapped.z);

          const segLen = Math.hypot(snapped.u - secDimP1.u, snapped.z - secDimP1.z);

          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.stroke();
          ctx.restore();

          // Dica Flutuante com Distância em Metros
          const label = `${segLen.toFixed(2)} m • Clique no segundo ponto do corte`;
          ctx.save();
          ctx.font = '500 11px "Inter", sans-serif';
          const lw = ctx.measureText(label).width;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
          ctx.strokeStyle = '#38bdf8';
          ctx.beginPath();
          ctx.roundRect(s2.x - lw / 2 - 8, s2.y - 30, lw + 16, 22, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, s2.x, s2.y - 19);
          ctx.restore();
        } else if (secDimP1 && secDimP2) {
          // Fase 3: Definição do Offset perpendicular real da Cota (funciona p/ verticais e horizontais!)
          const s1 = sectionToScreen(secDimP1.u, secDimP1.z);
          const s2 = sectionToScreen(secDimP2.u, secDimP2.z);

          const du = secDimP2.u - secDimP1.u;
          const dz = secDimP2.z - secDimP1.z;
          const len = Math.hypot(du, dz) || 1;
          const nu = -dz / len;
          const nz = du / len;
          const off = (snapped.u - (secDimP1.u + secDimP2.u) / 2) * nu + (snapped.z - (secDimP1.z + secDimP2.z) / 2) * nz;

          const sc1 = sectionToScreen(secDimP1.u + nu * off, secDimP1.z + nz * off);
          const sc2 = sectionToScreen(secDimP2.u + nu * off, secDimP2.z + nz * off);

          drawRevitDimension(ctx, s1, s2, sc1, sc2, len, {
            pxPerMm,
            color: secIsMono ? '#0284c7' : '#38bdf8',
            textColor: secIsMono ? '#0f172a' : '#f8fafc',
            extraNote: 'Clique para fixar posição da cota',
          });
        }
      }

      // ==========================================
      // C. Crosshair e Indicador de Snap
      // ==========================================
      if (snapped && (activeTool === 'dimension' || activeTool === 'spotElevation')) {
        const sScreen = sectionToScreen(snapped.u, snapped.z);
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);

        // Linha guia horizontal na elevação
        ctx.beginPath();
        ctx.moveTo(0, sScreen.y);
        ctx.lineTo(canvas.width, sScreen.y);
        ctx.stroke();

        ctx.restore();
      }

      animId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animId);
  }, [
    currentSection,
    elements.dimensions,
    sectionAnnotations,
    selectedElementIds,
    secViewCfg.scale,
    secIsMono,
    secViewCfg.cropEnabled,
    secViewCfg.cropVisible,
    secViewCfg.cropBox,
    secViewCfg.annotationCrop,
    secViewCfg.annotationCropOffsetM,
    secViewCfg.categoryVisibility,
    hoveredCropEdge,
    activeTool,
    secDimP1,
    secDimP2,
    currentSectionSnap,
    sectionToScreen,
    zoomRef,
  ]);

  // Interações de Mouse e Teclado
  const stopPan = useCallback(() => {
    if (isDraggingPanRef.current) {
      isDraggingPanRef.current = false;
      setIsPanning(false);
    }
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    rawMousePosRef.current = { x: sx, y: sy };

    // Pan no Corte (exclusivo do botão do meio / scroll, com guarda anti-travamento)
    if (isDraggingPanRef.current) {
      if ((e.buttons & 4) === 0) {
        stopPan();
        return;
      }
      const dx = e.clientX - startDragMouseRef.current.x;
      const dy = e.clientY - startDragMouseRef.current.y;
      startDragMouseRef.current = { x: e.clientX, y: e.clientY };

      sectionPanRef.current.u -= dx / zoomRef.current;
      sectionPanRef.current.z += dy / zoomRef.current;
      triggerRender();
      return;
    }

    const { u, z } = screenToSection(sx, sy);

    // Arraste das 4 alças azuis da Região de Recorte no Corte
    if (cropDragRef.current && currentSection) {
      const cd = cropDragRef.current;
      const minSpan = 1.0;
      const nextBox: CropBox2D = { ...cd.currentBox };
      if (cd.edge === 'left') nextBox.minX = Math.min(nextBox.maxX - minSpan, u);
      else if (cd.edge === 'right') nextBox.maxX = Math.max(nextBox.minX + minSpan, u);
      else if (cd.edge === 'top') nextBox.maxY = Math.max(nextBox.minY + minSpan, z);
      else if (cd.edge === 'bottom') nextBox.minY = Math.min(nextBox.maxY - minSpan, z);
      const norm = normalizeCropBox(nextBox, minSpan);
      cropDragRef.current = { edge: cd.edge, currentBox: norm };
      bimStore.updateViewSettings('section', currentSection.id, { cropBox: norm }, false);
      triggerRender();
      return;
    }

    if (secViewCfg.cropVisible && secViewCfg.cropBox) {
      const cb = secViewCfg.cropBox;
      const midU = (cb.minX + cb.maxX) / 2;
      const midZ = (cb.minY + cb.maxY) / 2;
      const handles = [
        { edge: 'left' as const, pt: sectionToScreen(cb.minX, midZ) },
        { edge: 'right' as const, pt: sectionToScreen(cb.maxX, midZ) },
        { edge: 'top' as const, pt: sectionToScreen(midU, cb.maxY) },
        { edge: 'bottom' as const, pt: sectionToScreen(midU, cb.minY) },
      ];
      let foundEdge: 'left' | 'right' | 'top' | 'bottom' | null = null;
      for (const h of handles) {
        if (Math.hypot(sx - h.pt.x, sy - h.pt.y) <= 11) {
          foundEdge = h.edge;
          break;
        }
      }
      if (foundEdge !== hoveredCropEdge) {
        setHoveredCropEdge(foundEdge);
      }
    } else if (hoveredCropEdge !== null) {
      setHoveredCropEdge(null);
    }

    if (onCursorMove) {
      onCursorMove({ x: u, y: z });
    }

    // Snapping em elevações de níveis e elementos cortados
    const targets = getSnapTargets();
    let bestTarget: SectionSnapTarget | null = null;
    let minPixDist = 16; // limite de 16px para atrair

    for (const tgt of targets) {
      const tgtScreenY = sectionToScreen(u, tgt.z).y;
      const dist = Math.abs(sy - tgtScreenY);
      if (dist < minPixDist) {
        minPixDist = dist;
        bestTarget = tgt;
      }
    }

    let snappedU = u;
    const snappedZ = bestTarget ? bestTarget.z : z;
    const label = bestTarget ? bestTarget.label : undefined;

    // Alinhamento ortogonal vertical OU horizontal com o P1 se já estiver selecionado
    let finalZ = snappedZ;
    if (secDimP1 && !secDimP2) {
      const p1Screen = sectionToScreen(secDimP1.u, secDimP1.z);
      if (Math.abs(sx - p1Screen.x) < 18) {
        snappedU = secDimP1.u;
      } else if (!bestTarget && Math.abs(sy - p1Screen.y) < 18) {
        finalZ = secDimP1.z;
      }
    }

    setCurrentSectionSnap({
      point: { u: snappedU, z: finalZ },
      label,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Impede que o container CADViewport capture o mesmo evento e conflite no pointerCapture
    e.stopPropagation();

    // 1. Scroll / Botão do Meio (1): Pan (e duplo clique enquadra a vista)
    if (e.button === 1) {
      e.preventDefault();
      const now = Date.now();
      if (now - lastMiddleClickRef.current < 350 && onZoomToFit) {
        lastMiddleClickRef.current = 0;
        onZoomToFit();
        return;
      }
      lastMiddleClickRef.current = now;

      isDraggingPanRef.current = true;
      setIsPanning(true);
      startDragMouseRef.current = { x: e.clientX, y: e.clientY };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    // 2. Botão Direito (2): NÃO arrasta — cancela ferramenta em andamento ou limpa seleção
    if (e.button === 2) {
      e.preventDefault();
      stopPan();
      if (secDimP1 || secDimP2 || activeTool !== 'select') {
        setSecDimP1(null);
        setSecDimP2(null);
        bimStore.setActiveTool('select');
      } else {
        bimStore.clearSelection();
      }
      return;
    }

    // 3. Clique Esquerdo (0): Alças da Região de Recorte, Cota de Nível (EL), Cotagem (DI) ou Seleção
    if (e.button === 0) {
      if (secViewCfg.cropVisible && secViewCfg.cropBox && canvasRef.current) {
        const rect = canvasRef.current.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const cb = secViewCfg.cropBox;
        const midU = (cb.minX + cb.maxX) / 2;
        const midZ = (cb.minY + cb.maxY) / 2;
        const handles = [
          { edge: 'left' as const, pt: sectionToScreen(cb.minX, midZ) },
          { edge: 'right' as const, pt: sectionToScreen(cb.maxX, midZ) },
          { edge: 'top' as const, pt: sectionToScreen(midU, cb.maxY) },
          { edge: 'bottom' as const, pt: sectionToScreen(midU, cb.minY) },
        ];
        for (const h of handles) {
          if (Math.hypot(cx - h.pt.x, cy - h.pt.y) <= 11) {
            e.preventDefault();
            cropDragRef.current = { edge: h.edge, currentBox: { ...cb } };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
            return;
          }
        }
      }

      if (activeTool === 'spotElevation' && currentSection) {
        const snapped = currentSectionSnap?.point;
        if (!snapped) return;
        const newSpot: SpotElevationElement = {
          id: `spot-sec-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          type: 'spotElevation',
          position: { x: snapped.u, y: snapped.z },
          elevation: Math.round(snapped.z * 100) / 100,
          autoCompute: false,
          levelId: activeLevelId,
          view: 'section',
          sectionId: currentSection.id,
        };
        bimStore.addSpotElevation(newSpot);
        return;
      }

      if (activeTool === 'dimension') {
        const snapped = currentSectionSnap?.point;
        if (!snapped) return;

        if (!secDimP1) {
          setSecDimP1({ ...snapped });
        } else if (secDimP1 && !secDimP2) {
          if (Math.hypot(snapped.u - secDimP1.u, snapped.z - secDimP1.z) > 0.03) {
            setSecDimP2({ ...snapped });
          }
        } else if (secDimP1 && secDimP2 && currentSection) {
          // Finaliza a cota do corte com offset perpendicular real (funciona p/ vertical, horizontal e inclinada!)
          const du = secDimP2.u - secDimP1.u;
          const dz = secDimP2.z - secDimP1.z;
          const len = Math.hypot(du, dz) || 1;
          const nu = -dz / len;
          const nz = du / len;
          const offset =
            (snapped.u - (secDimP1.u + secDimP2.u) / 2) * nu +
            (snapped.z - (secDimP1.z + secDimP2.z) / 2) * nz;
          const newSecDim: DimensionElement = {
            id: `dim-sec-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            type: 'dimension',
            start: { x: secDimP1.u, y: secDimP1.z },
            end: { x: secDimP2.u, y: secDimP2.z },
            offset,
            levelId: activeLevelId,
            view: 'section',
            sectionId: currentSection.id,
          };
          bimStore.addDimension(newSecDim);

          setSecDimP1(null);
          setSecDimP2(null);
        }
        return;
      }

      // Modo Seleção: 1º hit-test em cotas de nível do corte, 2º cotas lineares, 3º Raycast 3D no modelo cortado
      const canvas = canvasRef.current;
      let hitId: string | null = null;
      if (canvas && currentSection) {
        const rect = canvas.getBoundingClientRect();
        const clickPt: Point2D = { x: e.clientX - rect.left, y: e.clientY - rect.top };

        // Hit-test em Cotas de Nível do corte
        for (const sp of sectionAnnotations.spotElevations) {
          if (!sp.fromSection) continue;
          const spS = sectionToScreen(sp.u, sp.z);
          if (Math.hypot(clickPt.x - spS.x, clickPt.y - spS.y) <= 18) {
            hitId = sp.id;
            break;
          }
        }

        // Hit-test em Cotas lineares do corte
        if (!hitId) {
          const secDims = elements.dimensions.filter(
            (d) => d.view === 'section' && (!d.sectionId || d.sectionId === currentSection.id)
          );
          let bestDist = 14;
          for (const dim of secDims) {
            const p1S = sectionToScreen(dim.start.x, dim.start.y);
            const p2S = sectionToScreen(dim.end.x, dim.end.y);
            const du = dim.end.x - dim.start.x;
            const dz = dim.end.y - dim.start.y;
            const len = Math.hypot(du, dz) || 1;
            const nu = -dz / len;
            const nz = du / len;
            const off = dim.offset ?? 0.4;
            const sc1 = sectionToScreen(dim.start.x + nu * off, dim.start.y + nz * off);
            const sc2 = sectionToScreen(dim.end.x + nu * off, dim.end.y + nz * off);
            const dLine = Math.min(
              distPointToSegment2D(clickPt, sc1, sc2),
              distPointToSegment2D(clickPt, p1S, sc1),
              distPointToSegment2D(clickPt, p2S, sc2)
            );
            if (dLine < bestDist) {
              bestDist = dLine;
              hitId = dim.id;
            }
          }
        }
      }

      if (!hitId && onPickModelElement) {
        hitId = onPickModelElement(e.clientX, e.clientY);
      }

      if (hitId) {
        if (e.shiftKey) {
          const curSel = bimStore.getState().selectedElementIds;
          const nextSel = curSel.includes(hitId)
            ? curSel.filter((id) => id !== hitId)
            : [...curSel, hitId];
          bimStore.setSelectedElementIds(nextSel);
        } else {
          bimStore.setSelectedElementIds([hitId]);
        }
      } else if (!e.shiftKey) {
        bimStore.clearSelection();
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.stopPropagation();
    if (cropDragRef.current && currentSection) {
      const finalBox = cropDragRef.current.currentBox;
      cropDragRef.current = null;
      bimStore.updateViewSettings('section', currentSection.id, { cropBox: finalBox }, true);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      triggerRender();
      return;
    }
    stopPan();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  // Teclado global (Esc) e proteção global anti-travamento do Pan ao soltar fora do canvas
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSecDimP1(null);
        setSecDimP2(null);
        bimStore.setActiveTool('select');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerup', stopPan);
    window.addEventListener('blur', stopPan);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerup', stopPan);
      window.removeEventListener('blur', stopPan);
    };
  }, [stopPan]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'auto',
        cursor: isPanning
          ? 'grabbing'
          : hoveredCropEdge === 'left' || hoveredCropEdge === 'right'
            ? 'ew-resize'
            : hoveredCropEdge === 'top' || hoveredCropEdge === 'bottom'
              ? 'ns-resize'
              : activeTool === 'dimension' || activeTool === 'spotElevation'
                ? 'crosshair'
                : 'default',
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onAuxClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handlePointerUp}
    />
  );
};
