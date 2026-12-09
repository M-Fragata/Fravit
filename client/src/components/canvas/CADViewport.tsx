import React, { useRef, useEffect, useCallback, useState } from 'react';
import * as THREE from 'three';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type { Point2D, ViewportScale, ViewportType, VisualStyle } from '../../cad-core/types';
import {
  resolveViewSettings,
  VISUAL_STYLE_OPTIONS,
  VIEW_SCALE_OPTIONS,
  getVisualStyleMeta,
  getViewVisibilityKey,
  countHiddenInView,
  isElementHiddenInView,
  isElementForceShownInView,
} from '../../cad-core/geometry/viewDisplay';
import {
  getWallOpenings,
  getSolidWallSegments,
  analyzeWallEndpoint,
  clipSegmentByWalls,
  clipSegmentByColumns,
  findTouchingColumn,
  findWallEndpointJunction,
  isPointInsideAnyOtherWall,
  isPointInsideOrTouchingColumn,
} from '../../cad-core/geometry/wallGeometry';
import { distance } from '../../cad-core/snaps/snapEngine';
import {
  createInfiniteGrid,
  WORLD_GRID_SIZE,
  WORLD_GRID_HALF,
} from '../../cad-core/geometry/infiniteGrid';
import {
  getVerticalBounds,
  getRoofBaseZ,
  resolveUnderlayLevelId,
} from '../../cad-core/geometry/levelUtils';
import { buildRoofGeometry3D } from '../../cad-core/geometry/roofGeometry';
import { computeStairGeometry } from '../../cad-core/geometry/stairGeometry';
import { buildBlockGroup3D } from '../../cad-core/geometry/blockLibrary';
import { CanvasOverlay } from './CanvasOverlay';
import { SectionOverlay } from './SectionOverlay';
import { ElevationOverlay } from './ElevationOverlay';
import { ZoomIn, ZoomOut, Maximize2, Crosshair, Navigation, Box as CubeIcon, ChevronUp, Lightbulb } from 'lucide-react';

interface CADViewportProps {
  onCursorMove?: (worldPos: Point2D) => void;
}

export const CADViewport: React.FC<CADViewportProps> = ({ onCursorMove }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const threeMountRef = useRef<HTMLDivElement>(null);
  const state = useBIM();
  const {
    activeView,
    elements,
    levels,
    activeLevelId,
    underlayLevelId,
    activeSectionId,
    activeElevationDir,
    selectedElementIds,
    viewSettings,
    viewVisibility,
    revealHiddenMode,
  } = state;

  const currentViewTargetId =
    activeView === 'plan'
      ? activeLevelId
      : activeView === 'section'
        ? activeSectionId || elements.sections[0]?.id
        : activeView === 'elevation'
          ? activeElevationDir
          : undefined;
  const currentViewType: ViewportType =
    activeView === 'plan' || activeView === 'section' || activeView === 'elevation' || activeView === '3d'
      ? activeView
      : 'plan';
  const currentVisKey =
    currentViewType === 'plan' || currentViewType === 'section'
      ? getViewVisibilityKey(currentViewType, currentViewTargetId)
      : '';
  const hiddenCountInView = currentVisKey ? countHiddenInView(currentVisKey, viewVisibility) : 0;
  const currentViewConfig = resolveViewSettings(viewSettings, currentViewType, currentViewTargetId);
  const currentVisualStyle: VisualStyle = currentViewConfig.visualStyle;
  const currentViewScale: ViewportScale = currentViewConfig.scale;
  // Fundo branco quadriculado (Revit) em TODOS os estilos visuais nas vistas 2D; fundo claro suave na Vista 3D
  const isPaperRevit = activeView !== '3d';
  const isPaperRevitRef = useRef(isPaperRevit);
  const [showStyleMenu, setShowStyleMenu] = useState(false);
  const activeElevationDirRef = useRef(activeElevationDir);
  useEffect(() => {
    activeElevationDirRef.current = activeElevationDir;
  }, [activeElevationDir]);

  // Refs mutáveis para garantir sincronização de alta precisão entre Three.js e CanvasOverlay (evitando closure staleness)
  const panRef = useRef<Point2D>({ x: 0, y: 0 });
  const zoomRef = useRef<number>(60); // pixels por metro

  // Estado de renderização para acionar re-render do overlay quando pan/zoom mudar
  const [, setViewportTick] = useState<number>(0);
  const triggerRender = useCallback(() => setViewportTick((t) => (t + 1) % 1000000), []);

  // Referências Three.js
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const orthoCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const perspCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const wallGroupRef = useRef<THREE.Group | null>(null);
  const axisGroupRef = useRef<THREE.Group | null>(null);

  useEffect(() => {
    isPaperRevitRef.current = isPaperRevit;
    if (sceneRef.current) {
      sceneRef.current.background = new THREE.Color(isPaperRevit ? 0xffffff : 0xf1f5f9);
    }
    if (axisGroupRef.current) {
      axisGroupRef.current.visible = !isPaperRevit;
    }
  }, [isPaperRevit]);

  // Estados de navegação 3D (Orbit)
  const orbitRef = useRef({
    theta: Math.PI / 4,
    phi: Math.PI / 3,
    radius: 18,
    target: new THREE.Vector3(0, 0, 1.4),
    isDragging: false,
    lastMouse: { x: 0, y: 0 },
  });

  // Estados de navegação no Corte / Fachada (Section Pan & Drag) + Raycast & Destaque 3D
  const sectionPanRef = useRef({ u: 0, z: 1.4 });
  const isDraggingSectionRef = useRef(false);
  const lastSectionMouseRef = useRef({ x: 0, y: 0 });
  const sectionClipPlaneRef = useRef<THREE.Plane | null>(null);
  const selectionMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const selectionEdgeMatRef = useRef<THREE.LineBasicMaterial | null>(null);

  // Calcula as meias dimensões da área de trabalho proporcionais à tela
  // (assim no zoom out máximo tanto X quanto Y travam exatamente sem sobra para arrastar!)
  const getPlanBoundsHalf = useCallback((): { x: number; y: number } => {
    const w = containerRef.current?.clientWidth || 800;
    const h = containerRef.current?.clientHeight || 600;
    if (w >= h) {
      return { x: WORLD_GRID_HALF, y: WORLD_GRID_HALF * (h / w) };
    }
    return { x: WORLD_GRID_HALF * (w / h), y: WORLD_GRID_HALF };
  }, []);

  // Calcula o zoom mínimo dinâmico exato para preencher 100% da tela com o limite do grid
  const getMinPlanZoom = useCallback((): number => {
    const w = containerRef.current?.clientWidth || 800;
    const h = containerRef.current?.clientHeight || 600;
    return Math.max(w, h) / WORLD_GRID_SIZE;
  }, []);

  // Clampa zoom e pan 2D estritamente dentro dos limites proporcionais do grid
  // No zoom out máximo: maxPanX === 0 e maxPanY === 0 (não arrasta em nenhum eixo até dar zoom in!)
  const clampPlanViewport = useCallback(() => {
    const w = containerRef.current?.clientWidth || 800;
    const h = containerRef.current?.clientHeight || 600;
    const bounds = getPlanBoundsHalf();
    const minZoom = Math.max(w, h) / WORLD_GRID_SIZE;

    if (zoomRef.current < minZoom) zoomRef.current = minZoom;
    if (zoomRef.current > 300) zoomRef.current = 300;

    const halfVisW = w / zoomRef.current / 2;
    const halfVisH = h / zoomRef.current / 2;
    const maxPanX = Math.max(0, bounds.x - halfVisW);
    const maxPanY = Math.max(0, bounds.y - halfVisH);

    panRef.current.x = Math.max(-maxPanX, Math.min(maxPanX, panRef.current.x));
    panRef.current.y = Math.max(-maxPanY, Math.min(maxPanY, panRef.current.y));
  }, [getPlanBoundsHalf]);

  // Calcula a caixa envolvente (bounding box) dos elementos do nível ativo (ou projeto todo no 3D/fallback)
  const getProjectBounds = useCallback(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const expand = (pt: Point2D) => {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    };

    const collectFrom = (filterByLevel: boolean) => {
      const match = (lvlId: string) => !filterByLevel || lvlId === activeLevelId;
      elements.walls.forEach((w) => {
        if (!match(w.levelId)) return;
        expand(w.start);
        expand(w.end);
      });
      elements.floors.forEach((f) => {
        if (!match(f.levelId)) return;
        f.polygon.forEach(expand);
      });
      elements.roofs.forEach((r) => {
        if (!match(r.levelId)) return;
        r.polygon.forEach(expand);
      });
      elements.columns.forEach((c) => {
        if (!match(c.levelId)) return;
        expand({ x: c.position.x - c.width / 2, y: c.position.y - c.depth / 2 });
        expand({ x: c.position.x + c.width / 2, y: c.position.y + c.depth / 2 });
      });
      elements.stairs.forEach((s) => {
        if (!match(s.levelId)) return;
        expand(s.start);
        expand(s.end);
      });
      elements.railings.forEach((rl) => {
        if (!match(rl.levelId)) return;
        rl.points.forEach(expand);
      });
      elements.rooms.forEach((rm) => {
        if (!match(rm.levelId)) return;
        rm.polygon.forEach(expand);
      });
      elements.roomSeparators.forEach((rs) => {
        if (!match(rs.levelId)) return;
        expand(rs.start);
        expand(rs.end);
      });
      elements.dimensions.forEach((d) => {
        if (!match(d.levelId)) return;
        if (!d.view || d.view === 'plan') {
          expand(d.start);
          expand(d.end);
        }
      });
      elements.sections.forEach((s) => {
        expand(s.start);
        expand(s.end);
      });
    };

    collectFrom(activeView === 'plan');
    if (!isFinite(minX) && activeView === 'plan') {
      collectFrom(false);
    }

    if (!isFinite(minX)) return null;
    return {
      minX,
      maxX,
      minY,
      maxY,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      width: Math.max(0.5, maxX - minX),
      height: Math.max(0.5, maxY - minY),
    };
  }, [elements, activeView, activeLevelId]);

  // Enquadrar Projeto (Zoom Extents / Fit - Padrão Revit ZE / ZF / Duplo clique no scroll)
  const zoomToFitProject = useCallback(() => {
    const bounds = getProjectBounds();
    const w = containerRef.current?.clientWidth || 800;
    const h = containerRef.current?.clientHeight || 600;

    if (activeView === '3d') {
      if (bounds) {
        orbitRef.current.target.set(bounds.cx, bounds.cy, 1.4);
        const diag = Math.hypot(bounds.width, bounds.height);
        orbitRef.current.radius = Math.max(8, Math.min(140, diag * 1.35));
      } else {
        orbitRef.current.target.set(0, 0, 1.4);
        orbitRef.current.radius = 18;
      }
      triggerRender();
      return;
    }

    if (activeView === 'section') {
      sectionPanRef.current = { u: 0, z: 1.4 };
      zoomRef.current = 55;
      triggerRender();
      return;
    }

    if (bounds) {
      const marginFactor = 1.28;
      const fitZoomX = w / (bounds.width * marginFactor);
      const fitZoomY = h / (bounds.height * marginFactor);
      const targetZoom = Math.min(fitZoomX, fitZoomY, 120);
      panRef.current = { x: bounds.cx, y: bounds.cy };
      zoomRef.current = Math.max(getMinPlanZoom(), targetZoom);
    } else {
      panRef.current = { x: 0, y: 0 };
      zoomRef.current = 60;
    }
    clampPlanViewport();
    triggerRender();
  }, [activeView, getProjectBounds, getMinPlanZoom, clampPlanViewport, triggerRender]);

  // Voltar para a origem (0, 0)
  const goToOrigin = useCallback(() => {
    if (activeView === '3d') {
      orbitRef.current.target.set(0, 0, 1.4);
      orbitRef.current.radius = 18;
      triggerRender();
      return;
    }
    if (activeView === 'section') {
      sectionPanRef.current = { u: 0, z: 1.4 };
      zoomRef.current = 60;
      triggerRender();
      return;
    }
    panRef.current = { x: 0, y: 0 };
    zoomRef.current = 60;
    clampPlanViewport();
    triggerRender();
  }, [activeView, clampPlanViewport, triggerRender]);

  // Zoom por passo nos botões +/-
  const applyZoomStep = useCallback(
    (factor: number) => {
      if (activeView === '3d') {
        const inv = factor > 1 ? 0.85 : 1.18;
        orbitRef.current.radius = Math.max(3, Math.min(150, orbitRef.current.radius * inv));
        triggerRender();
        return;
      }
      if (activeView === 'section') {
        zoomRef.current = Math.max(10, Math.min(300, zoomRef.current * factor));
        triggerRender();
        return;
      }
      zoomRef.current = Math.max(getMinPlanZoom(), Math.min(300, zoomRef.current * factor));
      clampPlanViewport();
      triggerRender();
    },
    [activeView, getMinPlanZoom, clampPlanViewport, triggerRender]
  );

  const getLevelElevation = (levelId?: string): number => {
    const lvl = levels.find((l) => l.id === levelId);
    return lvl ? lvl.elevation : 0;
  };

  // 1. Inicializar Three.js Engine
  useEffect(() => {
    if (!threeMountRef.current || !containerRef.current) return;
    const mount = threeMountRef.current;
    const width = containerRef.current.clientWidth || 800;
    const height = containerRef.current.clientHeight || 600;

    // Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.localClippingEnabled = true;

    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(isPaperRevitRef.current ? 0xffffff : 0xf1f5f9);
    sceneRef.current = scene;

    // Câmera Ortográfica 2D (Top-Down)
    const aspect = width / height;
    const frustumSize = height / zoomRef.current;
    const orthoCam = new THREE.OrthographicCamera(
      (-frustumSize * aspect) / 2,
      (frustumSize * aspect) / 2,
      frustumSize / 2,
      -frustumSize / 2,
      0.1,
      1000
    );
    orthoCam.position.set(panRef.current.x, panRef.current.y, 200);
    orthoCam.lookAt(panRef.current.x, panRef.current.y, 0);
    orthoCam.up.set(0, 1, 0);
    orthoCameraRef.current = orthoCam;

    // Câmera Perspectiva 3D (far ampliado para fade suave do grid infinito no horizonte)
    const perspCam = new THREE.PerspectiveCamera(50, aspect, 0.1, 2500);
    perspCam.up.set(0, 0, 1);
    perspCameraRef.current = perspCam;

    // Iluminação
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.8);
    scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLight.position.set(15, 20, 25);
    dirLight.castShadow = true;
    scene.add(dirLight);

    const fillLight = new THREE.DirectionalLight(0x38bdf8, 0.35);
    fillLight.position.set(-15, -15, 10);
    scene.add(fillLight);

    // Grupo de Paredes
    const wallGroup = new THREE.Group();
    scene.add(wallGroup);
    wallGroupRef.current = wallGroup;

    // Grid Infinito Adaptativo (GPU Shader: multi-escala no 2D e fade no horizonte no 3D)
    const infiniteGrid = createInfiniteGrid();
    scene.add(infiniteGrid.mesh);

    // Eixos Cartesianos compactos: estendem-se por 5 quadrados (5 metros) em cada direção
    const axisGroup = new THREE.Group();

    // Eixo X: -5m a +5m (vermelho)
    const xPoints = [new THREE.Vector3(-5, 0, 0.01), new THREE.Vector3(5, 0, 0.01)];
    const xGeom = new THREE.BufferGeometry().setFromPoints(xPoints);
    const xMat = new THREE.LineBasicMaterial({ color: 0xef4444, linewidth: 2 });
    axisGroup.add(new THREE.Line(xGeom, xMat));

    // Eixo Y: -5m a +5m (verde)
    const yPoints = [new THREE.Vector3(0, -5, 0.01), new THREE.Vector3(0, 5, 0.01)];
    const yGeom = new THREE.BufferGeometry().setFromPoints(yPoints);
    const yMat = new THREE.LineBasicMaterial({ color: 0x10b981, linewidth: 2 });
    axisGroup.add(new THREE.Line(yGeom, yMat));

    axisGroup.visible = !isPaperRevitRef.current;
    axisGroupRef.current = axisGroup;
    scene.add(axisGroup);

    // Loop de Renderização com sincronização ativa de refs
    let animationId: number;
    const animate = () => {
      animationId = requestAnimationFrame(animate);

      if (activeView === '3d') {
        const o = orbitRef.current;
        perspCam.position.x = o.target.x + o.radius * Math.sin(o.phi) * Math.sin(o.theta);
        perspCam.position.y = o.target.y + o.radius * Math.sin(o.phi) * Math.cos(o.theta);
        perspCam.position.z = o.target.z + o.radius * Math.cos(o.phi);
        perspCam.lookAt(o.target);
        infiniteGrid.update({
          centerX: o.target.x,
          centerY: o.target.y,
          zoom: zoomRef.current,
          is3D: true,
          visible: true,
          lightTheme: true,
          orbitRadius: o.radius,
        });
        renderer.render(scene, perspCam);
      } else if (activeView === 'section') {
        infiniteGrid.update({
          centerX: 0,
          centerY: 0,
          zoom: zoomRef.current,
          is3D: false,
          visible: false,
        });
        const currentSec = elements.sections.find((s) => s.id === activeSectionId) || elements.sections[0];
        if (currentSec) {
          const sDx = currentSec.end.x - currentSec.start.x;
          const sDy = currentSec.end.y - currentSec.start.y;
          const sLen = Math.sqrt(sDx * sDx + sDy * sDy) || 1;
          const uX = sDx / sLen;
          const uY = sDy / sLen;
          const sNx = -uY;
          const sNy = uX;
          const sMidX = (currentSec.start.x + currentSec.end.x) / 2;
          const sMidY = (currentSec.start.y + currentSec.end.y) / 2;
          const dir = currentSec.direction ?? 1;
          const lookNx = sNx * dir;
          const lookNy = sNy * dir;

          const curHeight = containerRef.current?.clientHeight || 600;
          const curWidth = containerRef.current?.clientWidth || 800;
          const curAspect = curWidth / curHeight;
          const fSize = curHeight / zoomRef.current;

          orthoCam.left = (-fSize * curAspect) / 2;
          orthoCam.right = (fSize * curAspect) / 2;
          orthoCam.top = fSize / 2;
          orthoCam.bottom = -fSize / 2;

          // Vetor real de "direita da câmera" = look × up(0,0,1) = (lookNy, -lookNx)
          // Garante que o Pan horizontal acompanhe sempre o cursor, tanto com dir = +1 quanto dir = -1
          const rightX = lookNy;
          const rightY = -lookNx;
          const camTargetX = sMidX + rightX * sectionPanRef.current.u;
          const camTargetY = sMidY + rightY * sectionPanRef.current.u;
          const camTargetZ = sectionPanRef.current.z;

          // Câmera posicionada antes do corte olhando para frente na direção do corte
          orthoCam.up.set(0, 0, 1);
          orthoCam.position.set(camTargetX - lookNx * 50, camTargetY - lookNy * 50, camTargetZ);
          orthoCam.lookAt(camTargetX, camTargetY, camTargetZ);
          orthoCam.updateProjectionMatrix();

          renderer.render(scene, orthoCam);
        } else {
          renderer.render(scene, orthoCam);
        }
      } else if (activeView === 'elevation') {
        infiniteGrid.update({
          centerX: 0,
          centerY: 0,
          zoom: zoomRef.current,
          is3D: false,
          visible: false,
        });
        const curHeight = containerRef.current?.clientHeight || 600;
        const curWidth = containerRef.current?.clientWidth || 800;
        const curAspect = curWidth / curHeight;
        const fSize = curHeight / zoomRef.current;

        orthoCam.left = (-fSize * curAspect) / 2;
        orthoCam.right = (fSize * curAspect) / 2;
        orthoCam.top = fSize / 2;
        orthoCam.bottom = -fSize / 2;

        const dir = activeElevationDirRef.current;
        const panU = sectionPanRef.current.u;
        const panZ = sectionPanRef.current.z;
        const dist = 80;
        orthoCam.up.set(0, 0, 1);
        if (dir === 'south') {
          orthoCam.position.set(panU, -dist, panZ);
          orthoCam.lookAt(panU, 0, panZ);
        } else if (dir === 'north') {
          orthoCam.position.set(-panU, dist, panZ);
          orthoCam.lookAt(-panU, 0, panZ);
        } else if (dir === 'east') {
          orthoCam.position.set(dist, panU, panZ);
          orthoCam.lookAt(0, panU, panZ);
        } else {
          orthoCam.position.set(-dist, -panU, panZ);
          orthoCam.lookAt(0, -panU, panZ);
        }
        orthoCam.updateProjectionMatrix();
        renderer.render(scene, orthoCam);
      } else {
        // Atualiza a câmera ortográfica 2D dinamicamente com base nas refs (sem atraso de closure)
        const pan = panRef.current;
        const zoom = zoomRef.current;
        const curHeight = containerRef.current?.clientHeight || 600;
        const curWidth = containerRef.current?.clientWidth || 800;
        const curAspect = curWidth / curHeight;
        const fSize = curHeight / zoom;

        orthoCam.left = (-fSize * curAspect) / 2;
        orthoCam.right = (fSize * curAspect) / 2;
        orthoCam.top = fSize / 2;
        orthoCam.bottom = -fSize / 2;
        orthoCam.position.set(pan.x, pan.y, 200);
        orthoCam.lookAt(pan.x, pan.y, 0);
        orthoCam.up.set(0, 1, 0);
        orthoCam.updateProjectionMatrix();

        const curBoundsHalfX = curWidth >= curHeight ? WORLD_GRID_HALF : WORLD_GRID_HALF * (curWidth / curHeight);
        const curBoundsHalfY = curWidth >= curHeight ? WORLD_GRID_HALF * (curHeight / curWidth) : WORLD_GRID_HALF;

        infiniteGrid.update({
          centerX: pan.x,
          centerY: pan.y,
          zoom,
          is3D: false,
          visible: true,
          lightTheme: isPaperRevitRef.current,
          boundsHalfX: curBoundsHalfX,
          boundsHalfY: curBoundsHalfY,
        });

        renderer.render(scene, orthoCam);
      }
    };
    animate();

    // Redimensionamento (inclui ResizeObserver para acompanhar recolher/expandir do Ribbon)
    const handleResize = () => {
      if (!containerRef.current) return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      if (w <= 0 || h <= 0) return;
      const newAspect = w / h;

      renderer.setSize(w, h);
      clampPlanViewport();

      const newFrustum = h / zoomRef.current;
      orthoCam.left = (-newFrustum * newAspect) / 2;
      orthoCam.right = (newFrustum * newAspect) / 2;
      orthoCam.top = newFrustum / 2;
      orthoCam.bottom = -newFrustum / 2;
      orthoCam.updateProjectionMatrix();

      perspCam.aspect = newAspect;
      perspCam.updateProjectionMatrix();
      triggerRender();
    };

    window.addEventListener('resize', handleResize);
    const resizeObserver = new ResizeObserver(handleResize);
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      cancelAnimationFrame(animationId);
      infiniteGrid.dispose();
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
      renderer.dispose();
    };
  }, [activeView]);

  // 2. Reconstruir Geometria 3D e 2D de Paredes com Vãos, Portas, Janelas, Pisos, Telhados e Escadas
  useEffect(() => {
    if (!wallGroupRef.current) return;
    const group = wallGroupRef.current;

    // Limpeza profunda de malhas anteriores (preservando materiais compartilhados de seleção)
    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Object3D;
      group.remove(child);
      if ((child as any).geometry) (child as any).geometry.dispose();
      const mat = (child as any).material;
      if (mat) {
        if (Array.isArray(mat)) {
          mat.forEach((m: any) => {
            if (m && m !== selectionMatRef.current && m !== selectionEdgeMatRef.current) m.dispose();
          });
        } else if (mat !== selectionMatRef.current && mat !== selectionEdgeMatRef.current) {
          mat.dispose();
        }
      }
      const origMat = child.userData?.origMaterial;
      if (origMat && origMat !== mat) {
        if (Array.isArray(origMat)) {
          origMat.forEach((m: any) => m?.dispose?.());
        } else {
          origMat.dispose?.();
        }
      }
    }

    const is3D = activeView === '3d' || activeView === 'section' || activeView === 'elevation';

    // Fatiamento Dinâmico de Corte (Clipping Plane Three.js) e Linhas de Nível NBR
    const currentSection = elements.sections.find((s) => s.id === activeSectionId) || elements.sections[0];
    if (activeView === 'section' && currentSection && rendererRef.current) {
      const sDx = currentSection.end.x - currentSection.start.x;
      const sDy = currentSection.end.y - currentSection.start.y;
      const sLen = Math.sqrt(sDx * sDx + sDy * sDy) || 1;
      const sNx = -sDy / sLen;
      const sNy = sDx / sLen;
      const sMidX = (currentSection.start.x + currentSection.end.x) / 2;
      const sMidY = (currentSection.start.y + currentSection.end.y) / 2;
      const dir = currentSection.direction ?? 1;
      const lookNx = sNx * dir;
      const lookNy = sNy * dir;

      const clipPlane = new THREE.Plane();
      clipPlane.setFromNormalAndCoplanarPoint(
        new THREE.Vector3(lookNx, lookNy, 0),
        new THREE.Vector3(sMidX, sMidY, 0)
      );
      rendererRef.current.clippingPlanes = [clipPlane];
      sectionClipPlaneRef.current = clipPlane;

      // Linhas de Nível no Corte com Traço e Altura em Metros
      levels.forEach((lvl) => {
        const lineSpan = Math.max(sLen * 2, 20);
        const uX = sDx / sLen;
        const uY = sDy / sLen;

        const p1 = new THREE.Vector3(sMidX - uX * lineSpan, sMidY - uY * lineSpan, lvl.elevation);
        const p2 = new THREE.Vector3(sMidX + uX * lineSpan, sMidY + uY * lineSpan, lvl.elevation);

        const lvlGeom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
        const lvlMat = new THREE.LineDashedMaterial({
          color: isPaperRevit ? 0x94a3b8 : 0x38bdf8,
          dashSize: 0.6,
          gapSize: 0.3,
          linewidth: 1.5,
        });
        const lvlLine = new THREE.Line(lvlGeom, lvlMat);
        lvlLine.computeLineDistances();
        group.add(lvlLine);
      });
    } else if (rendererRef.current) {
      sectionClipPlaneRef.current = null;
    }

    // Materiais Técnicos adaptados dinamicamente aos 5 Estilos Visuais do Revit
    const isWire = currentVisualStyle === 'wireframe';
    const isHidden = currentVisualStyle === 'hiddenLine';
    const isConsistent = currentVisualStyle === 'consistentColors';
    const isRealistic = currentVisualStyle === 'realistic';
    const enableShadows = is3D && isRealistic;

    const makeStyleMat = (
      hex: number,
      opts?: { roughness?: number; metalness?: number; opacity?: number; hiddenHex?: number }
    ): THREE.Material => {
      if (isWire) {
        return new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.03,
          depthWrite: false,
        });
      }
      if (isHidden) {
        return new THREE.MeshBasicMaterial({
          color: opts?.hiddenHex ?? 0xf8fafc,
          transparent: opts?.opacity !== undefined && opts.opacity < 1,
          opacity: opts?.opacity !== undefined && opts.opacity < 1 ? 0.6 : 1,
        });
      }
      if (isConsistent) {
        return new THREE.MeshBasicMaterial({
          color: hex,
          transparent: opts?.opacity !== undefined && opts.opacity < 1,
          opacity: opts?.opacity ?? 1,
        });
      }
      return new THREE.MeshStandardMaterial({
        color: hex,
        roughness: isRealistic ? (opts?.roughness ?? 0.55) : Math.min(0.85, (opts?.roughness ?? 0.55) + 0.15),
        metalness: isRealistic ? (opts?.metalness ?? 0.06) : 0.02,
        transparent: opts?.opacity !== undefined && opts.opacity < 1,
        opacity: opts?.opacity ?? 1,
      });
    };

    const wall3DMaterial = makeStyleMat(0xf1efe9, { roughness: 0.55, metalness: 0.05, hiddenHex: 0xffffff });
    const wall2DMaterial = isWire
      ? new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.01, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color: isHidden ? 0xe2e8f0 : 0xd6d3d1 });
    const edgeMaterial3D = new THREE.LineBasicMaterial({
      color: isWire ? 0x0284c7 : isHidden ? 0x0f172a : 0x334155,
      linewidth: 1.5,
    });
    const edgeMaterial2D = new THREE.LineBasicMaterial({
      color: isWire ? 0x1e293b : 0x0f172a,
      linewidth: 2,
    });
    const floorEdgeMaterial2D = new THREE.LineBasicMaterial({
      color: isWire ? 0x64748b : 0xcbd5e1,
      linewidth: 1,
    });
    const sillMaterial = makeStyleMat(0xd4d4d8, { roughness: 0.7, hiddenHex: 0xf8fafc });
    const glassMaterial = makeStyleMat(0x7dd3fc, {
      roughness: 0.08,
      metalness: 0.12,
      opacity: is3D ? (isRealistic ? 0.42 : 0.52) : 0.8,
      hiddenHex: 0xe2e8f0,
    });
    const frameMaterial = makeStyleMat(0x0f172a, { roughness: 0.4, hiddenHex: 0x334155 });
    const doorLeafMaterial = makeStyleMat(0xc27803, { roughness: 0.58, hiddenHex: 0xffffff });
    const floorMaterial = makeStyleMat(0xd6d3d1, { roughness: 0.88, hiddenHex: 0xffffff });
    const floor2DIndoorMaterial = isWire
      ? new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.01, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color: isHidden ? 0xffffff : 0xf8f6f2 });
    const floor2DPavedMaterial = isWire
      ? new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.01, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color: isHidden ? 0xf8fafc : 0xf1f5f9 });
    const floor2DPermeableMaterial = isWire
      ? new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.01, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color: isHidden ? 0xf8fafc : 0xecfdf5 });
    const roofTileMaterial = makeStyleMat(0x9c4a32, { roughness: 0.65, metalness: 0.05, hiddenHex: 0xffffff });
    const roofMetalMaterial = makeStyleMat(0x52657a, { roughness: 0.55, metalness: 0.15, hiddenHex: 0xf8fafc });
    const column3DMaterial = makeStyleMat(0xcbd5e1, { roughness: 0.5, metalness: 0.08, hiddenHex: 0xf8fafc });
    const column2DMaterial = isWire
      ? new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.01, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color: isHidden ? 0xe2e8f0 : 0x94a3b8 });
    const stairMaterial = makeStyleMat(0x64748b, { roughness: 0.5, hiddenHex: 0xffffff });
    const handrailMaterial = makeStyleMat(0x94a3b8, { roughness: 0.3, metalness: 0.65, hiddenHex: 0x64748b });
    const parapetMaterial = makeStyleMat(0xe2e8f0, { roughness: 0.65, hiddenHex: 0xffffff });
    const underlayFillMaterial = new THREE.MeshBasicMaterial({
      color: isPaperRevit ? 0x94a3b8 : 0x334155,
      transparent: true,
      opacity: isPaperRevit ? 0.10 : 0.18,
      depthWrite: false,
    });
    const underlayEdgeMaterial = new THREE.LineBasicMaterial({
      color: isPaperRevit ? 0x94a3b8 : 0x64748b,
      transparent: true,
      opacity: isPaperRevit ? 0.35 : 0.45,
    });

    const tagElementObj = (obj: THREE.Object3D, elementId?: string) => {
      if (!elementId) return;
      obj.userData.elementId = elementId;
      obj.traverse((child) => {
        child.userData.elementId = elementId;
      });
    };

    const addMeshWithEdges = (
      geom: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rotZ: number = 0,
      edgeAngle: number = 15,
      elementId?: string
    ) => {
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(x, y, z);
      mesh.rotation.z = rotZ;
      mesh.castShadow = enableShadows;
      mesh.receiveShadow = enableShadows;

      const edges = new THREE.EdgesGeometry(geom, edgeAngle);
      const edgeLine = new THREE.LineSegments(edges, is3D ? edgeMaterial3D : edgeMaterial2D);
      mesh.add(edgeLine);
      tagElementObj(mesh, elementId);
      group.add(mesh);
      return mesh;
    };

    const addCylinderSegment3D = (
      p1: { x: number; y: number; z: number },
      p2: { x: number; y: number; z: number },
      radius: number,
      mat: THREE.Material,
      elementId?: string
    ) => {
      const v1 = new THREE.Vector3(p1.x, p1.y, p1.z);
      const v2 = new THREE.Vector3(p2.x, p2.y, p2.z);
      const dir = new THREE.Vector3().subVectors(v2, v1);
      const len = dir.length();
      if (len < 0.01) return;
      const geom = new THREE.CylinderGeometry(radius, radius, len, 8);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.copy(v1).addScaledVector(dir, 0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      mesh.castShadow = is3D;
      tagElementObj(mesh, elementId);
      group.add(mesh);
    };

    // Isolamento de Pavimento + Sobreposições de Visibilidade por Vista na Planta 2D (3D/Cortes exibem todos)
    const planVisKey = getViewVisibilityKey('plan', activeLevelId);
    const keepInPlan = (id: string, defaultVisible: boolean) => {
      if (is3D) return true;
      if (isElementHiddenInView(id, planVisKey, viewVisibility)) return revealHiddenMode;
      if (isElementForceShownInView(id, planVisKey, viewVisibility)) return true;
      return defaultVisible;
    };
    const visibleFloors = is3D
      ? elements.floors
      : elements.floors.filter((f) => keepInPlan(f.id, f.levelId === activeLevelId));
    const visibleRoofs = is3D
      ? elements.roofs
      : elements.roofs.filter((r) => keepInPlan(r.id, r.levelId === activeLevelId));
    const visibleColumns = is3D
      ? elements.columns
      : elements.columns.filter((c) => keepInPlan(c.id, c.levelId === activeLevelId));
    const visibleStairs = is3D
      ? elements.stairs
      : elements.stairs.filter((s) => keepInPlan(s.id, s.levelId === activeLevelId));
    const visibleRailings = is3D
      ? elements.railings
      : elements.railings.filter((r) => keepInPlan(r.id, r.levelId === activeLevelId));
    const visibleWalls = is3D
      ? elements.walls
      : elements.walls.filter((w) => keepInPlan(w.id, w.levelId === activeLevelId));

    // 0. SUBJACÊNCIA (UNDERLAY) NA PLANTA 2D — Exibe o pavimento inferior em cinza translúcido (não selecionável)
    const resolvedUnderlayId = !is3D ? resolveUnderlayLevelId(underlayLevelId, activeLevelId, levels) : null;
    if (resolvedUnderlayId) {
      const uZ = -0.004;
      elements.walls
        .filter((w) => w.levelId === resolvedUnderlayId)
        .forEach((wall) => {
          const dx = wall.end.x - wall.start.x;
          const dy = wall.end.y - wall.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.02) return;
          const geom = new THREE.BoxGeometry(len, wall.thickness, 0.002);
          const mesh = new THREE.Mesh(geom, underlayFillMaterial);
          mesh.position.set((wall.start.x + wall.end.x) / 2, (wall.start.y + wall.end.y) / 2, uZ);
          mesh.rotation.z = Math.atan2(dy, dx);
          mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), underlayEdgeMaterial));
          group.add(mesh);
        });

      elements.columns
        .filter((c) => c.levelId === resolvedUnderlayId)
        .forEach((col) => {
          const geom =
            col.shape === 'circular'
              ? new THREE.CylinderGeometry(col.width / 2, col.width / 2, 0.002, 16)
              : new THREE.BoxGeometry(col.width, col.depth, 0.002);
          const mesh = new THREE.Mesh(geom, underlayFillMaterial);
          mesh.position.set(col.position.x, col.position.y, uZ);
          if (col.shape === 'circular') {
            mesh.rotation.x = Math.PI / 2;
          } else {
            mesh.rotation.z = ((col.rotation || 0) * Math.PI) / 180;
          }
          mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), underlayEdgeMaterial));
          group.add(mesh);
        });

      elements.stairs
        .filter((s) => s.levelId === resolvedUnderlayId)
        .forEach((st) => {
          const computed = computeStairGeometry(st, levels);
          computed.blocks.forEach((b) => {
            const geom = new THREE.BoxGeometry(b.length, b.width, 0.002);
            const mesh = new THREE.Mesh(geom, underlayFillMaterial);
            mesh.position.set(b.cx, b.cy, uZ);
            mesh.rotation.z = b.angle;
            mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), underlayEdgeMaterial));
            group.add(mesh);
          });
        });
    }

    // A0. TERRENO / LOTE 3D (Base gramada sutil no nível do solo com contorno da divisa)
    if (is3D && (elements.siteBoundaries || []).length > 0) {
      const lotMat = new THREE.MeshStandardMaterial({
        color: 0x3b5249,
        roughness: 0.95,
        metalness: 0.0,
      });
      const lotEdgeMat = new THREE.LineBasicMaterial({ color: 0x10b981, linewidth: 2 });
      (elements.siteBoundaries || []).forEach((sb) => {
        if (sb.polygon.length < 3) return;
        const shape = new THREE.Shape();
        shape.moveTo(sb.polygon[0].x, sb.polygon[0].y);
        for (let i = 1; i < sb.polygon.length; i++) {
          shape.lineTo(sb.polygon[i].x, sb.polygon[i].y);
        }
        shape.closePath();
        const geom = new THREE.ExtrudeGeometry(shape, { depth: 0.06, bevelEnabled: false });
        const mesh = new THREE.Mesh(geom, lotMat);
        mesh.position.set(0, 0, -0.08);
        mesh.receiveShadow = true;
        mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), lotEdgeMat));
        tagElementObj(mesh, sb.id);
        group.add(mesh);
      });
    }

    // A. PISOS / LAJES (Floors) com Elevação por Nível
    visibleFloors.forEach((fl) => {
      if (fl.polygon.length < 3) return;
      const shape = new THREE.Shape();
      shape.moveTo(fl.polygon[0].x, fl.polygon[0].y);
      for (let i = 1; i < fl.polygon.length; i++) {
        shape.lineTo(fl.polygon[i].x, fl.polygon[i].y);
      }
      shape.closePath();

      const thickness = fl.thickness || 0.15;
      const extrudeDepth = is3D ? thickness : 0.004;
      const extrudeSettings = { depth: extrudeDepth, bevelEnabled: false };
      const geom = new THREE.ExtrudeGeometry(shape, extrudeSettings);
      const baseElev = is3D ? getLevelElevation(fl.levelId) : 0;
      // Em Planta 2D, pisos ficam estritamente abaixo de z=0 (-0.014..-0.006) para nunca encobrir paredes (z=0..0.044)
      const elev = is3D
        ? baseElev + (fl.elevationOffset || 0) - thickness
        : -0.012 + Math.max(-0.002, Math.min(0.002, (fl.elevationOffset || 0) * 0.002));

      const matForFloor = is3D
        ? floorMaterial
        : fl.surfaceKind === 'permeable' || fl.hatchPattern === 'grass'
          ? floor2DPermeableMaterial
          : fl.surfaceKind === 'paved'
            ? floor2DPavedMaterial
            : floor2DIndoorMaterial;
      const mesh = new THREE.Mesh(geom, matForFloor);
      mesh.position.set(0, 0, elev);
      mesh.receiveShadow = is3D;

      const edges = new THREE.EdgesGeometry(geom);
      const line = new THREE.LineSegments(edges, is3D ? edgeMaterial3D : floorEdgeMaterial2D);
      mesh.add(line);
      tagElementObj(mesh, fl.id);
      group.add(mesh);
    });

    // B. TELHADOS / COBERTURAS INCLINADOS REAIS (1, 2, 4 águas e plano com beiral)
    if (is3D) {
      visibleRoofs.forEach((rf) => {
        if (rf.polygon.length < 3) return;
        const roofBaseZ = getRoofBaseZ(rf, levels);
        const geom = buildRoofGeometry3D(rf, roofBaseZ);
        if (!geom) return;

        const isCeramic = (rf.material || rf.typeName || '').toLowerCase().includes('cerâm') ||
          (rf.material || rf.typeName || '').toLowerCase().includes('colonial');
        const mesh = new THREE.Mesh(geom, isCeramic ? roofTileMaterial : roofMetalMaterial);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const edges = new THREE.EdgesGeometry(geom, 18);
        mesh.add(new THREE.LineSegments(edges, edgeMaterial3D));
        tagElementObj(mesh, rf.id);
        group.add(mesh);
      });
    }

    // B2. PILARES ESTRUTURAIS / ARQUITETÔNICOS (Columns)
    visibleColumns.forEach((col) => {
      const { baseZ, height: colHeight } = getVerticalBounds(col, levels);
      const h = is3D ? colHeight : 0.05;
      const zCenter = is3D ? baseZ + colHeight / 2 : 0.025;

      if (col.shape === 'circular') {
        const radius = Math.max(0.05, (col.width || 0.2) / 2) + (is3D ? 0.002 : 0);
        const geom = new THREE.CylinderGeometry(radius, radius, h + (is3D ? 0.002 : 0), 20);
        const mesh = new THREE.Mesh(geom, is3D ? column3DMaterial : column2DMaterial);
        mesh.position.set(col.position.x, col.position.y, zCenter);
        mesh.rotation.x = Math.PI / 2;
        mesh.castShadow = is3D;
        mesh.receiveShadow = is3D;
        mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom, 24), is3D ? edgeMaterial3D : edgeMaterial2D));
        tagElementObj(mesh, col.id);
        group.add(mesh);
      } else {
        const pad = is3D ? 0.004 : 0;
        const geom = new THREE.BoxGeometry((col.width || 0.15) + pad, (col.depth || 0.15) + pad, h + (is3D ? 0.002 : 0));
        addMeshWithEdges(
          geom,
          is3D ? column3DMaterial : column2DMaterial,
          col.position.x,
          col.position.y,
          zCenter,
          ((col.rotation || 0) * Math.PI) / 180,
          15,
          col.id
        );
      }
    });

    // B3. BLOCOS / FAMÍLIAS 3D (Louças, Mobiliário, Caixa d'Água sob telhado, Fossa/Filtro/Sumidouro)
    if (is3D) {
      elements.blocks.forEach((blk) => {
        const blkBase = getLevelElevation(blk.levelId);
        const blkGroup = buildBlockGroup3D(blk, blkBase);
        if (isWire || isHidden || isConsistent) {
          blkGroup.traverse((child) => {
            if ((child as THREE.Mesh).isMesh) {
              const m = child as THREE.Mesh;
              const origColor = (m.material as any)?.color?.getHex?.() ?? 0xcbd5e1;
              m.material = makeStyleMat(origColor, { hiddenHex: 0xf8fafc });
              if (isWire || isHidden) {
                const eg = new THREE.EdgesGeometry(m.geometry, 25);
                m.add(new THREE.LineSegments(eg, edgeMaterial3D));
              }
            }
          });
        }
        tagElementObj(blkGroup, blk.id);
        group.add(blkGroup);
      });
    }

    // C. ESCADAS PARAMÉTRICAS REAIS (Reta, L com patamar, U com patamar + Desnível real + Corrimão)
    visibleStairs.forEach((st) => {
      const computed = computeStairGeometry(st, levels);
      const baseElev = is3D ? getLevelElevation(st.levelId) + (st.baseOffset || 0) : 0;

      computed.blocks.forEach((b) => {
        const bh = is3D ? Math.max(0.06, b.topZ - b.bottomZ) : 0.02;
        const bz = is3D ? baseElev + (b.bottomZ + b.topZ) / 2 : 0.01;
        const stepGeom = new THREE.BoxGeometry(b.length, b.width, bh);
        addMeshWithEdges(stepGeom, stairMaterial, b.cx, b.cy, bz, b.angle, 15, st.id);
      });

      if (is3D && computed.railPaths3D.length > 0) {
        computed.railPaths3D.forEach((path) => {
          for (let i = 0; i < path.length - 1; i++) {
            const pA = { x: path[i].x, y: path[i].y, z: baseElev + path[i].z };
            const pB = { x: path[i + 1].x, y: path[i + 1].y, z: baseElev + path[i + 1].z };
            addCylinderSegment3D(pA, pB, 0.022, handrailMaterial, st.id);

            // Montantes verticais no início e fim do trecho
            addCylinderSegment3D({ x: pA.x, y: pA.y, z: pA.z - 0.92 }, pA, 0.016, handrailMaterial, st.id);
            if (i === path.length - 2) {
              addCylinderSegment3D({ x: pB.x, y: pB.y, z: pB.z - 0.92 }, pB, 0.016, handrailMaterial, st.id);
            }
          }
        });
      }
    });

    // C2. GUARDA-CORPOS E MURETAS (Railings)
    visibleRailings.forEach((rl) => {
      if (rl.points.length < 2) return;
      const baseElev = is3D ? getLevelElevation(rl.levelId) + (rl.baseOffset || 0) : 0;
      const h = rl.height || 1.05;
      const thick = rl.thickness || (rl.style === 'parapet' ? 0.12 : 0.05);
      const postSpacing = Math.max(0.4, rl.postSpacing || 1.2);

      for (let i = 0; i < rl.points.length - 1; i++) {
        const p0 = rl.points[i];
        const p1 = rl.points[i + 1];
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 0.05) continue;
        const ang = Math.atan2(dy, dx);
        const mx = (p0.x + p1.x) / 2;
        const my = (p0.y + p1.y) / 2;

        if (!is3D) {
          const geom2D = new THREE.BoxGeometry(segLen, Math.max(0.05, thick), 0.03);
          addMeshWithEdges(geom2D, wall2DMaterial, mx, my, 0.022, ang, 15, rl.id);
          continue;
        }

        if (rl.style === 'parapet') {
          // Mureta / Parapeito de alvenaria + rufo superior
          const bodyGeom = new THREE.BoxGeometry(segLen, thick, h);
          addMeshWithEdges(bodyGeom, parapetMaterial, mx, my, baseElev + h / 2, ang, 15, rl.id);
          const capGeom = new THREE.BoxGeometry(segLen + 0.02, thick + 0.03, 0.035);
          addMeshWithEdges(capGeom, sillMaterial, mx, my, baseElev + h + 0.018, ang, 15, rl.id);
        } else {
          // Corrimão superior + base + montantes
          const topRailGeom = new THREE.BoxGeometry(segLen, 0.045, 0.04);
          addMeshWithEdges(topRailGeom, handrailMaterial, mx, my, baseElev + h - 0.02, ang, 15, rl.id);

          const botRailGeom = new THREE.BoxGeometry(segLen, 0.035, 0.03);
          addMeshWithEdges(botRailGeom, handrailMaterial, mx, my, baseElev + 0.06, ang, 15, rl.id);

          const posts = Math.max(1, Math.ceil(segLen / postSpacing));
          for (let k = 0; k <= posts; k++) {
            const t = k / posts;
            const px = p0.x + dx * t;
            const py = p0.y + dy * t;
            const postGeom = new THREE.BoxGeometry(0.04, 0.04, h);
            addMeshWithEdges(postGeom, handrailMaterial, px, py, baseElev + h / 2, ang, 15, rl.id);
          }

          if (rl.style === 'glass') {
            const panelGeom = new THREE.BoxGeometry(Math.max(0.05, segLen - 0.04), 0.015, Math.max(0.2, h - 0.14));
            addMeshWithEdges(panelGeom, glassMaterial, mx, my, baseElev + 0.08 + (h - 0.14) / 2, ang, 15, rl.id);
          } else {
            // Gradil de barras verticais
            const bars = Math.max(2, Math.floor(segLen / 0.15));
            for (let b = 1; b < bars; b++) {
              const t = b / bars;
              const bx = p0.x + dx * t;
              const by = p0.y + dy * t;
              const barGeom = new THREE.BoxGeometry(0.018, 0.018, Math.max(0.2, h - 0.12));
              const barMesh = new THREE.Mesh(barGeom, handrailMaterial);
              barMesh.position.set(bx, by, baseElev + 0.06 + (h - 0.12) / 2);
              barMesh.rotation.z = ang;
              tagElementObj(barMesh, rl.id);
              group.add(barMesh);
            }
          }
        }
      }
    });

    // D. PAREDES COM VÃOS DE PORTAS E JANELAS + DINTÉIS + PEITORIS + BASE OFFSET / TOP CONSTRAINT
    visibleWalls.forEach((wall) => {
      const dx = wall.end.x - wall.start.x;
      const dy = wall.end.y - wall.start.y;
      const wallLen = Math.sqrt(dx * dx + dy * dy);
      if (wallLen < 0.02) return;

      const angle = Math.atan2(dy, dx);
      const vBounds = getVerticalBounds(wall, levels);
      const wallHeight = vBounds.height;
      const wallThickness = wall.thickness;
      const baseElev = is3D ? vBounds.baseZ : 0;
      const sameLevelWalls = visibleWalls.filter((w) => w.levelId === wall.levelId);
      const sameLevelColumns = visibleColumns.filter((c) => c.levelId === wall.levelId);
      const openings = getWallOpenings(wall, elements.doors, elements.windows);
      const solidSegments = getSolidWallSegments(wall, openings);

      // 1. Segmentos Sólidos de Alvenaria com Encontros 100% Abertos (Padrão NBR 6492 / Revit)
      const ux = dx / wallLen;
      const uy = dy / wallLen;
      const normX = -uy;
      const normY = ux;
      const halfW = wallThickness / 2;

      solidSegments.forEach((seg, sIdx) => {
        const isWallStart = sIdx === 0;
        const isWallEnd = sIdx === solidSegments.length - 1;

        const startAnalysis = isWallStart
          ? analyzeWallEndpoint(wall.start, wall, sameLevelWalls)
          : { connected: false, isDominant: false, drawCap: false, extendAmount: 0, connectedSide: 0 as const };

        const endAnalysis = isWallEnd
          ? analyzeWallEndpoint(wall.end, wall, sameLevelWalls)
          : { connected: false, isDominant: false, drawCap: false, extendAmount: 0, connectedSide: 0 as const };

        let segStart = { ...seg.start };
        let segEnd = { ...seg.end };

        // Parede dominante estende (+T/2) para cobrir 100% da quina externa nos cantos L;
        // Em encontros em T no 2D, recua a malha até a face interna da parede hospedeira (com 2mm de sobreposição p/ 0 fresta) evitando invasão visual
        const startTJunc =
          !is3D && isWallStart && !startAnalysis.connected
            ? findWallEndpointJunction('start', wall, sameLevelWalls)
            : null;
        const endTJunc =
          !is3D && isWallEnd && !endAnalysis.connected
            ? findWallEndpointJunction('end', wall, sameLevelWalls)
            : null;

        if (startAnalysis.connected) {
          segStart.x -= ux * startAnalysis.extendAmount;
          segStart.y -= uy * startAnalysis.extendAmount;
        } else if (startTJunc && startTJunc.kind === 'T') {
          segStart = {
            x: startTJunc.innerFacePt.x - ux * 0.002,
            y: startTJunc.innerFacePt.y - uy * 0.002,
          };
        }
        if (endAnalysis.connected) {
          segEnd.x += ux * endAnalysis.extendAmount;
          segEnd.y += uy * endAnalysis.extendAmount;
        } else if (endTJunc && endTJunc.kind === 'T') {
          segEnd = {
            x: endTJunc.innerFacePt.x + ux * 0.002,
            y: endTJunc.innerFacePt.y + uy * 0.002,
          };
        }

        // Conexão limpa Parede ↔ Pilar: fecha eventual micro-folga na face do pilar para junção estanque
        const startTouchCol = isWallStart ? findTouchingColumn(wall.start, sameLevelColumns, 0.05) : null;
        if (startTouchCol && !startAnalysis.connected) {
          const projTowardCol =
            (startTouchCol.position.x - segStart.x) * -ux + (startTouchCol.position.y - segStart.y) * -uy;
          if (projTowardCol > 0.002) {
            const ext = Math.min(projTowardCol, 0.06);
            segStart.x -= ux * ext;
            segStart.y -= uy * ext;
          }
        }
        const endTouchCol = isWallEnd ? findTouchingColumn(wall.end, sameLevelColumns, 0.05) : null;
        if (endTouchCol && !endAnalysis.connected) {
          const projTowardCol =
            (endTouchCol.position.x - segEnd.x) * ux + (endTouchCol.position.y - segEnd.y) * uy;
          if (projTowardCol > 0.002) {
            const ext = Math.min(projTowardCol, 0.06);
            segEnd.x += ux * ext;
            segEnd.y += uy * ext;
          }
        }

        const segLen = distance(segStart, segEnd);
        if (segLen < 0.02) return;

        const segMidX = (segStart.x + segEnd.x) / 2;
        const segMidY = (segStart.y + segEnd.y) / 2;

        // Malha sólida da parede
        const geom = new THREE.BoxGeometry(segLen, wallThickness, is3D ? wallHeight : 0.04);
        const mesh = new THREE.Mesh(geom, is3D ? wall3DMaterial : wall2DMaterial);
        mesh.position.set(segMidX, segMidY, baseElev + (is3D ? wallHeight / 2 : 0.02));
        mesh.rotation.z = angle;
        mesh.castShadow = is3D;
        mesh.receiveShadow = is3D;
        tagElementObj(mesh, wall.id);
        group.add(mesh);

        // Arestas Técnicas Abertas (recorta tanto por outras paredes quanto por pilares do mesmo nível)
        // Em 2D, topZ=0.044 fica acima do topo da malha da parede (0.040) para evitar oclusão/Z-fighting
        const topZ = baseElev + (is3D ? wallHeight : 0.044);
        const botZ = baseElev + (is3D ? 0.001 : -0.002);
        const edgePoints: THREE.Vector3[] = [];

        // Linha longitudinal 1: Lado +halfW (Mundial)
        const p0_plus = { x: segStart.x + normX * halfW, y: segStart.y + normY * halfW };
        const p1_plus = { x: segEnd.x + normX * halfW, y: segEnd.y + normY * halfW };
        const visiblePlus = clipSegmentByWalls(p0_plus, p1_plus, wall.id, sameLevelWalls).flatMap((sub) =>
          clipSegmentByColumns(sub.start, sub.end, sameLevelColumns)
        );
        visiblePlus.forEach((sub) => {
          edgePoints.push(new THREE.Vector3(sub.start.x, sub.start.y, topZ), new THREE.Vector3(sub.end.x, sub.end.y, topZ));
          if (is3D) {
            edgePoints.push(new THREE.Vector3(sub.start.x, sub.start.y, botZ), new THREE.Vector3(sub.end.x, sub.end.y, botZ));
          }
        });

        // Linha longitudinal 2: Lado -halfW (Mundial)
        const p0_minus = { x: segStart.x - normX * halfW, y: segStart.y - normY * halfW };
        const p1_minus = { x: segEnd.x - normX * halfW, y: segEnd.y - normY * halfW };
        const visibleMinus = clipSegmentByWalls(p0_minus, p1_minus, wall.id, sameLevelWalls).flatMap((sub) =>
          clipSegmentByColumns(sub.start, sub.end, sameLevelColumns)
        );
        visibleMinus.forEach((sub) => {
          edgePoints.push(new THREE.Vector3(sub.start.x, sub.start.y, topZ), new THREE.Vector3(sub.end.x, sub.end.y, topZ));
          if (is3D) {
            edgePoints.push(new THREE.Vector3(sub.start.x, sub.start.y, botZ), new THREE.Vector3(sub.end.x, sub.end.y, botZ));
          }
        });

        // Tampa da ponta inicial: desenha em pontas livres no ar OU em ombreiras de vãos de portas/janelas
        const isStartOpeningJamb = distance(seg.start, wall.start) > 0.015;
        if (
          isStartOpeningJamb ||
          (isWallStart &&
            !isPointInsideAnyOtherWall(wall.start, wall.id, sameLevelWalls) &&
            !isPointInsideOrTouchingColumn(wall.start, sameLevelColumns, 0.05))
        ) {
          const c0 = { x: segStart.x - normX * halfW, y: segStart.y - normY * halfW };
          const c1 = { x: segStart.x + normX * halfW, y: segStart.y + normY * halfW };
          const capSegs = isStartOpeningJamb
            ? clipSegmentByWalls(c0, c1, wall.id, sameLevelWalls)
            : [{ start: c0, end: c1 }];
          capSegs.forEach((cap) => {
            edgePoints.push(
              new THREE.Vector3(cap.start.x, cap.start.y, topZ),
              new THREE.Vector3(cap.end.x, cap.end.y, topZ)
            );
            if (is3D) {
              edgePoints.push(
                new THREE.Vector3(cap.start.x, cap.start.y, botZ),
                new THREE.Vector3(cap.end.x, cap.end.y, botZ)
              );
              edgePoints.push(
                new THREE.Vector3(cap.start.x, cap.start.y, botZ),
                new THREE.Vector3(cap.start.x, cap.start.y, topZ)
              );
              edgePoints.push(
                new THREE.Vector3(cap.end.x, cap.end.y, botZ),
                new THREE.Vector3(cap.end.x, cap.end.y, topZ)
              );
            }
          });
        }

        // Tampa da ponta final: desenha em pontas livres no ar OU em ombreiras de vãos de portas/janelas
        const isEndOpeningJamb = distance(seg.end, wall.end) > 0.015;
        if (
          isEndOpeningJamb ||
          (isWallEnd &&
            !isPointInsideAnyOtherWall(wall.end, wall.id, sameLevelWalls) &&
            !isPointInsideOrTouchingColumn(wall.end, sameLevelColumns, 0.05))
        ) {
          const c0 = { x: segEnd.x - normX * halfW, y: segEnd.y - normY * halfW };
          const c1 = { x: segEnd.x + normX * halfW, y: segEnd.y + normY * halfW };
          const capSegs = isEndOpeningJamb
            ? clipSegmentByWalls(c0, c1, wall.id, sameLevelWalls)
            : [{ start: c0, end: c1 }];
          capSegs.forEach((cap) => {
            edgePoints.push(
              new THREE.Vector3(cap.start.x, cap.start.y, topZ),
              new THREE.Vector3(cap.end.x, cap.end.y, topZ)
            );
            if (is3D) {
              edgePoints.push(
                new THREE.Vector3(cap.start.x, cap.start.y, botZ),
                new THREE.Vector3(cap.end.x, cap.end.y, botZ)
              );
              edgePoints.push(
                new THREE.Vector3(cap.start.x, cap.start.y, botZ),
                new THREE.Vector3(cap.start.x, cap.start.y, topZ)
              );
              edgePoints.push(
                new THREE.Vector3(cap.end.x, cap.end.y, botZ),
                new THREE.Vector3(cap.end.x, cap.end.y, topZ)
              );
            }
          });
        }

        if (edgePoints.length > 0) {
          const edgeGeom = new THREE.BufferGeometry().setFromPoints(edgePoints);
          const edgeLine = new THREE.LineSegments(edgeGeom, is3D ? edgeMaterial3D : edgeMaterial2D);
          tagElementObj(edgeLine, wall.id);
          group.add(edgeLine);
        }
      });

      // 2. Vãos com Dintel, Peitoril, Janelas e Portas
      const levelBaseElev = is3D ? getLevelElevation(wall.levelId) : 0;
      const openingBaseElev = is3D ? Math.max(baseElev, levelBaseElev) : 0;
      const belowDoorH = is3D ? Math.max(0, openingBaseElev - baseElev) : 0;
      const availWallH = Math.max(0.1, baseElev + wallHeight - openingBaseElev);

      // Helper para trechos de parede acima/abaixo de vãos (peitoril, verga/dintel, embasamento)
      // Usa o mesmo material da parede e desenha APENAS arestas horizontais de topo/base, evitando linhas verticais falsas na fachada
      const addWallOpeningFiller = (
        width: number,
        height: number,
        centerZ: number,
        hasTopEdge: boolean,
        hasBotEdge: boolean,
        cx: number,
        cy: number
      ) => {
        const geom = new THREE.BoxGeometry(width, wallThickness, height);
        const mesh = new THREE.Mesh(geom, wall3DMaterial);
        mesh.position.set(cx, cy, centerZ);
        mesh.rotation.z = angle;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        tagElementObj(mesh, wall.id);
        group.add(mesh);

        const fEdgePts: THREE.Vector3[] = [];
        const fHalfL = width / 2;
        const fTopZ = centerZ + height / 2;
        const fBotZ = centerZ - height / 2;
        const x0 = cx - ux * fHalfL;
        const y0 = cy - uy * fHalfL;
        const x1 = cx + ux * fHalfL;
        const y1 = cy + uy * fHalfL;

        if (hasTopEdge) {
          fEdgePts.push(
            new THREE.Vector3(x0 + normX * halfW, y0 + normY * halfW, fTopZ),
            new THREE.Vector3(x1 + normX * halfW, y1 + normY * halfW, fTopZ),
            new THREE.Vector3(x0 - normX * halfW, y0 - normY * halfW, fTopZ),
            new THREE.Vector3(x1 - normX * halfW, y1 - normY * halfW, fTopZ)
          );
        }
        if (hasBotEdge) {
          fEdgePts.push(
            new THREE.Vector3(x0 + normX * halfW, y0 + normY * halfW, fBotZ),
            new THREE.Vector3(x1 + normX * halfW, y1 + normY * halfW, fBotZ),
            new THREE.Vector3(x0 - normX * halfW, y0 - normY * halfW, fBotZ),
            new THREE.Vector3(x1 - normX * halfW, y1 - normY * halfW, fBotZ)
          );
        }
        if (fEdgePts.length > 0) {
          const fEdgeGeom = new THREE.BufferGeometry().setFromPoints(fEdgePts);
          const fEdgeLine = new THREE.LineSegments(fEdgeGeom, edgeMaterial3D);
          tagElementObj(fEdgeLine, wall.id);
          group.add(fEdgeLine);
        }
      };

      openings.forEach((op) => {
        const opCenterX = wall.start.x + (dx / wallLen) * (op.centerRatio * wallLen);
        const opCenterY = wall.start.y + (dy / wallLen) * (op.centerRatio * wallLen);

        if (op.type === 'window') {
          const win = op.element as any;
          const sillH = win.sillHeight || 1.1;
          const winH = win.height || 1.0;
          const totalSillH = belowDoorH + sillH;
          const dintelH = Math.max(0, availWallH - (sillH + winH));

          if (is3D) {
            // Peitoril da Janela (incluindo embasamento se baseOffset < 0) — contínuo com a parede, sem linhas verticais
            if (totalSillH > 0.02) {
              addWallOpeningFiller(op.width, totalSillH, baseElev + totalSillH / 2, false, true, opCenterX, opCenterY);
            }

            // Dintel / Verga acima da janela — contínuo com a parede, sem linhas verticais
            if (dintelH > 0.02) {
              addWallOpeningFiller(
                op.width,
                dintelH,
                openingBaseElev + sillH + winH + dintelH / 2,
                true,
                false,
                opCenterX,
                opCenterY
              );
            }

            // Esquadria da Janela (Frame)
            const frameGeom = new THREE.BoxGeometry(op.width, wallThickness * 0.5, winH);
            addMeshWithEdges(frameGeom, frameMaterial, opCenterX, opCenterY, openingBaseElev + sillH + winH / 2, angle, 15, win.id);

            // Vidro Translúcido
            const glassGeom = new THREE.BoxGeometry(
              Math.max(0.1, op.width - 0.08),
              0.02,
              Math.max(0.1, winH - 0.08)
            );
            addMeshWithEdges(glassGeom, glassMaterial, opCenterX, opCenterY, openingBaseElev + sillH + winH / 2, angle, 15, win.id);
          } else {
            // Representação 2D da Janela (peitoril + linhas de vidro centrais)
            const sillGeom2D = new THREE.BoxGeometry(op.width, wallThickness, 0.02);
            addMeshWithEdges(sillGeom2D, wall2DMaterial, opCenterX, opCenterY, 0.01, angle, 15, win.id);

            const glassLineGeom = new THREE.BoxGeometry(op.width, 0.02, 0.05);
            addMeshWithEdges(glassLineGeom, glassMaterial, opCenterX, opCenterY, 0.02, angle, 15, win.id);
          }
        } else if (op.type === 'door') {
          const door = op.element as any;
          const doorH = door.height || 2.1;
          const dintelH = Math.max(0, availWallH - doorH);

          if (is3D) {
            // Embasamento sob a porta se a parede tiver baseOffset negativo — contínuo, sem linhas verticais
            if (belowDoorH > 0.02) {
              addWallOpeningFiller(op.width, belowDoorH, baseElev + belowDoorH / 2, false, true, opCenterX, opCenterY);
            }

            // Dintel acima da Porta — contínuo com a parede, sem linhas verticais
            if (dintelH > 0.02) {
              addWallOpeningFiller(
                op.width,
                dintelH,
                openingBaseElev + doorH + dintelH / 2,
                true,
                false,
                opCenterX,
                opCenterY
              );
            }

            // Batentes Laterais e Folha da Porta (suporta Giro, Dupla/Portão, Correr, Pivotante e Vão Livre)
            const doorCat = door.category || 'Giro';
            const postW = doorCat === 'VaoLivre' ? 0.02 : 0.04;
            const postGeom = new THREE.BoxGeometry(postW, wallThickness, doorH);
            const leftDist = op.centerRatio * wallLen - op.width / 2 + postW / 2;
            const rightDist = op.centerRatio * wallLen + op.width / 2 - postW / 2;
            const lx = wall.start.x + (dx / wallLen) * leftDist;
            const ly = wall.start.y + (dy / wallLen) * leftDist;
            const rx = wall.start.x + (dx / wallLen) * rightDist;
            const ry = wall.start.y + (dy / wallLen) * rightDist;
            addMeshWithEdges(postGeom, doorCat === 'VaoLivre' ? sillMaterial : frameMaterial, lx, ly, openingBaseElev + doorH / 2, angle, 15, door.id);
            addMeshWithEdges(postGeom, doorCat === 'VaoLivre' ? sillMaterial : frameMaterial, rx, ry, openingBaseElev + doorH / 2, angle, 15, door.id);

            if (doorCat === 'VaoLivre') {
              // Vão Livre: sem folha de porta (apenas passagem aberta com requadro)
            } else if (doorCat === 'Correr') {
              // Porta de Correr 2 Folhas paralelas (alumínio + vidro)
              const panelW = (op.width - postW * 2) * 0.54;
              const panelGeom = new THREE.BoxGeometry(panelW, 0.03, doorH - 0.04);
              const shift = (op.width - postW * 2) * 0.23;
              const nxDoor = -dy / wallLen;
              const nyDoor = dx / wallLen;
              addMeshWithEdges(
                panelGeom,
                glassMaterial,
                opCenterX - ux * shift + nxDoor * 0.02,
                opCenterY - uy * shift + nyDoor * 0.02,
                openingBaseElev + doorH / 2,
                angle,
                15,
                door.id
              );
              addMeshWithEdges(
                panelGeom,
                glassMaterial,
                opCenterX + ux * shift - nxDoor * 0.02,
                opCenterY + uy * shift - nyDoor * 0.02,
                openingBaseElev + doorH / 2,
                angle,
                15,
                door.id
              );
            } else if (doorCat === 'Dupla') {
              // Porta / Portão Folha Dupla (2 folhas fechadas no plano da parede nas vistas 3D / Corte / Fachada)
              const centerGap = 0.008;
              const halfLeafW = Math.max(0.05, (op.width - postW * 2 - centerGap) / 2);
              const leafGeom = new THREE.BoxGeometry(halfLeafW, 0.035, doorH - 0.02);
              const innerOffset = halfLeafW / 2 + centerGap / 2;
              addMeshWithEdges(
                leafGeom,
                doorLeafMaterial,
                opCenterX - ux * innerOffset,
                opCenterY - uy * innerOffset,
                openingBaseElev + doorH / 2,
                angle,
                15,
                door.id
              );
              addMeshWithEdges(
                leafGeom,
                doorLeafMaterial,
                opCenterX + ux * innerOffset,
                opCenterY + uy * innerOffset,
                openingBaseElev + doorH / 2,
                angle,
                15,
                door.id
              );
            } else {
              // Folha simples (Giro / Pivotante) — fechada no plano da parede nas vistas 3D / Corte / Fachada
              const leafWidth = Math.max(0.1, op.width - postW * 2);
              const leafGeom = new THREE.BoxGeometry(leafWidth, 0.035, doorH - 0.02);
              addMeshWithEdges(
                leafGeom,
                doorLeafMaterial,
                opCenterX,
                opCenterY,
                openingBaseElev + doorH / 2,
                angle,
                15,
                door.id
              );
            }
          } else {
            // No 2D, a porta deixa o vão completamente livre na parede física
          }
        }
      });
    });
  }, [
    elements.walls,
    elements.doors,
    elements.windows,
    elements.floors,
    elements.roofs,
    elements.columns,
    elements.blocks,
    elements.stairs,
    elements.railings,
    elements.siteBoundaries,
    elements.sections,
    levels,
    activeLevelId,
    underlayLevelId,
    activeView,
    activeSectionId,
    currentVisualStyle,
    viewVisibility,
    revealHiddenMode,
  ]);

  // 2A. Planos de Recorte Dinâmicos (Região de Recorte / Crop Region em Planta, Corte e Fachada — 60fps sem reconstruir geometria)
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;

    const planes: THREE.Plane[] = [];
    const cropActive = Boolean(currentViewConfig.cropEnabled && currentViewConfig.cropBox);
    const cb = currentViewConfig.cropBox;

    if (activeView === 'section') {
      const currentSection = elements.sections.find((s) => s.id === activeSectionId) || elements.sections[0];
      if (currentSection) {
        const sDx = currentSection.end.x - currentSection.start.x;
        const sDy = currentSection.end.y - currentSection.start.y;
        const sLen = Math.sqrt(sDx * sDx + sDy * sDy) || 1;
        const sNx = -sDy / sLen;
        const sNy = sDx / sLen;
        const sMidX = (currentSection.start.x + currentSection.end.x) / 2;
        const sMidY = (currentSection.start.y + currentSection.end.y) / 2;
        const dir = currentSection.direction ?? 1;
        const lookNx = sNx * dir;
        const lookNy = sNy * dir;

        const secPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
          new THREE.Vector3(lookNx, lookNy, 0),
          new THREE.Vector3(sMidX, sMidY, 0)
        );
        sectionClipPlaneRef.current = secPlane;
        planes.push(secPlane);

        if (cropActive && cb) {
          const rightX = lookNy;
          const rightY = -lookNx;
          const midDotRight = sMidX * rightX + sMidY * rightY;
          planes.push(
            new THREE.Plane(new THREE.Vector3(rightX, rightY, 0), -(midDotRight + cb.minX)),
            new THREE.Plane(new THREE.Vector3(-rightX, -rightY, 0), midDotRight + cb.maxX),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), -cb.minY),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), cb.maxY)
          );
        }
      }
    } else if (activeView === 'plan' && cropActive && cb) {
      planes.push(
        new THREE.Plane(new THREE.Vector3(1, 0, 0), -cb.minX),
        new THREE.Plane(new THREE.Vector3(-1, 0, 0), cb.maxX),
        new THREE.Plane(new THREE.Vector3(0, 1, 0), -cb.minY),
        new THREE.Plane(new THREE.Vector3(0, -1, 0), cb.maxY)
      );
    } else if (activeView === 'elevation' && cropActive && cb) {
      let rx = 1;
      let ry = 0;
      if (activeElevationDir === 'north') {
        rx = -1;
        ry = 0;
      } else if (activeElevationDir === 'east') {
        rx = 0;
        ry = 1;
      } else if (activeElevationDir === 'west') {
        rx = 0;
        ry = -1;
      }
      planes.push(
        new THREE.Plane(new THREE.Vector3(rx, ry, 0), -cb.minX),
        new THREE.Plane(new THREE.Vector3(-rx, -ry, 0), cb.maxX),
        new THREE.Plane(new THREE.Vector3(0, 0, 1), -cb.minY),
        new THREE.Plane(new THREE.Vector3(0, 0, -1), cb.maxY)
      );
    }

    renderer.clippingPlanes = planes;
  }, [
    activeView,
    activeSectionId,
    activeElevationDir,
    elements.sections,
    currentViewConfig.cropEnabled,
    currentViewConfig.cropBox,
  ]);

  // 2B. Destaque Visual Instantâneo de Seleção em 3D / Corte / Fachada (sem reconstruir geometria)
  useEffect(() => {
    const group = wallGroupRef.current;
    if (!group) return;
    if (activeView !== '3d' && activeView !== 'section' && activeView !== 'elevation') return;

    if (!selectionMatRef.current) {
      selectionMatRef.current = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0369a1,
        emissiveIntensity: 0.45,
        roughness: 0.35,
        metalness: 0.1,
      });
    }
    if (!selectionEdgeMatRef.current) {
      selectionEdgeMatRef.current = new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        linewidth: 2,
      });
    }

    const selSet = new Set(selectedElementIds);
    group.traverse((obj) => {
      const elemId = obj.userData?.elementId;
      if (!elemId) return;
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (mesh.userData.origMaterial === undefined) {
          mesh.userData.origMaterial = mesh.material;
        }
        mesh.material = selSet.has(elemId) ? selectionMatRef.current! : mesh.userData.origMaterial;
      } else if ((obj as THREE.LineSegments).isLineSegments) {
        const line = obj as THREE.LineSegments;
        if (line.userData.origMaterial === undefined) {
          line.userData.origMaterial = line.material;
        }
        line.material = selSet.has(elemId) ? selectionEdgeMatRef.current! : line.userData.origMaterial;
      }
    });
  }, [
    selectedElementIds,
    activeView,
    elements.walls,
    elements.doors,
    elements.windows,
    elements.floors,
    elements.roofs,
    elements.columns,
    elements.blocks,
    elements.stairs,
    elements.railings,
    activeSectionId,
  ]);

  // 2C. Raycasting 3D para seleção por clique no Corte e na Fachada (respeitando o plano de corte)
  const pickElementAtScreenPos = useCallback(
    (clientX: number, clientY: number): string | null => {
      const container = containerRef.current;
      const group = wallGroupRef.current;
      const cam = activeView === '3d' ? perspCameraRef.current : orthoCameraRef.current;
      if (!container || !group || !cam) return null;

      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), cam);
      const hits = raycaster.intersectObjects(group.children, true);
      const clipPlane = activeView === 'section' ? sectionClipPlaneRef.current : null;

      for (const hit of hits) {
        if (!(hit.object as THREE.Mesh).isMesh) continue;
        if (clipPlane && clipPlane.distanceToPoint(hit.point) < -0.02) continue;

        let cur: THREE.Object3D | null = hit.object;
        while (cur) {
          if (cur.userData && typeof cur.userData.elementId === 'string') {
            return cur.userData.elementId;
          }
          cur = cur.parent;
        }
      }
      return null;
    },
    [activeView]
  );

  // 2D. Proteção global anti-travamento de Pan/Órbita + Delete no Corte/Fachada/3D
  useEffect(() => {
    const releaseDrags = () => {
      isDraggingSectionRef.current = false;
      orbitRef.current.isDragging = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeView !== 'section' && activeView !== 'elevation' && activeView !== '3d') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const sel = bimStore.getState().selectedElementIds;
        if (sel.length > 0) {
          e.preventDefault();
          bimStore.removeElements(sel);
        }
      } else if (e.key === 'Escape') {
        bimStore.clearSelection();
        bimStore.setActiveTool('select');
      }
    };
    window.addEventListener('pointerup', releaseDrags);
    window.addEventListener('blur', releaseDrags);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerup', releaseDrags);
      window.removeEventListener('blur', releaseDrags);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeView]);

  // 3. Listener nativo de Wheel (sem aviso de passive event listener)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();

      if (activeView === '3d') {
        const factor = e.deltaY > 0 ? 1.1 : 0.9;
        orbitRef.current.radius = Math.max(3, Math.min(150, orbitRef.current.radius * factor));
      } else if (activeView === 'section' || activeView === 'elevation') {
        // Zoom suave centrado na vista de corte ou fachada
        const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
        zoomRef.current = Math.max(10, Math.min(300, zoomRef.current * zoomFactor));
        triggerRender();
      } else {
        const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
        const oldZoom = zoomRef.current;
        const minZoom = getMinPlanZoom();
        const newZoom = Math.max(minZoom, Math.min(300, oldZoom * zoomFactor));

        const rect = container.getBoundingClientRect();
        const mouseX = e.clientX - rect.left - rect.width / 2;
        const mouseY = e.clientY - rect.top - rect.height / 2;

        const worldMouseBeforeX = panRef.current.x + mouseX / oldZoom;
        const worldMouseBeforeY = panRef.current.y - mouseY / oldZoom;

        panRef.current.x = worldMouseBeforeX - mouseX / newZoom;
        panRef.current.y = worldMouseBeforeY + mouseY / newZoom;
        zoomRef.current = newZoom;

        clampPlanViewport();
        triggerRender();
      }
    };

    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, [activeView, triggerRender, getMinPlanZoom, clampPlanViewport]);

  // 3.1. Atalhos globais Revit de Zoom: ZE e ZF (funciona em 2D, 3D e Corte)
  const zoomShortcutBufRef = useRef<string>('');
  const zoomShortcutTimerRef = useRef<any>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;

      const ch = e.key.toLowerCase();
      if (!/[a-z]/.test(ch)) return;

      zoomShortcutBufRef.current += ch;
      if (zoomShortcutTimerRef.current) clearTimeout(zoomShortcutTimerRef.current);
      zoomShortcutTimerRef.current = setTimeout(() => {
        zoomShortcutBufRef.current = '';
      }, 900);

      if (zoomShortcutBufRef.current.endsWith('ze') || zoomShortcutBufRef.current.endsWith('zf')) {
        e.preventDefault();
        zoomShortcutBufRef.current = '';
        zoomToFitProject();
      } else if (zoomShortcutBufRef.current.length > 2) {
        zoomShortcutBufRef.current = ch;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomToFitProject]);

  // Conversores de Coordenadas: Tela <-> Mundo (baseados em refs em tempo real)
  const screenToWorld = useCallback((screenX: number, screenY: number): Point2D => {
    if (!containerRef.current) return { x: 0, y: 0 };
    const rect = containerRef.current.getBoundingClientRect();
    const relX = screenX - rect.left;
    const relY = screenY - rect.top;

    const centerX = rect.width / 2;
    const centerY = rect.height / 2;

    const worldX = panRef.current.x + (relX - centerX) / zoomRef.current;
    const worldY = panRef.current.y - (relY - centerY) / zoomRef.current;

    return { x: worldX, y: worldY };
  }, []);

  const worldToScreen = useCallback((worldX: number, worldY: number): Point2D => {
    if (!containerRef.current) return { x: 0, y: 0 };
    const rect = containerRef.current.getBoundingClientRect();
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;

    const screenX = centerX + (worldX - panRef.current.x) * zoomRef.current;
    const screenY = centerY - (worldY - panRef.current.y) * zoomRef.current;

    return { x: screenX, y: screenY };
  }, []);

  // Manipulação de Mouse no modo 3D (Shift+Scroll para Órbita 3D, Scroll puro para Pan 2D)
  const orbitModeRef = useRef<'orbit' | 'pan'>('orbit');
  const lastMiddleClickRef = useRef<number>(0);

  const handlePointerDownContainer = (e: React.PointerEvent) => {
    if (e.button === 1 && (activeView === '3d' || activeView === 'section' || activeView === 'elevation')) {
      const now = Date.now();
      if (now - lastMiddleClickRef.current < 350) {
        lastMiddleClickRef.current = 0;
        e.preventDefault();
        zoomToFitProject();
        return;
      }
      lastMiddleClickRef.current = now;
    }

    if (activeView === '3d') {
      if (e.button === 1 || e.button === 2 || e.button === 0) {
        const shouldOrbit = e.shiftKey || (e.button === 0 && !e.altKey);
        orbitModeRef.current = shouldOrbit ? 'orbit' : 'pan';

        orbitRef.current.isDragging = true;
        orbitRef.current.lastMouse = { x: e.clientX, y: e.clientY };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
        e.preventDefault();
      }
    } else if (activeView === 'section' || activeView === 'elevation') {
      if (e.button === 1) {
        // Somente botão do meio (Scroll) faz Pan em Corte / Fachada
        isDraggingSectionRef.current = true;
        lastSectionMouseRef.current = { x: e.clientX, y: e.clientY };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
        e.preventDefault();
      } else if (e.button === 2) {
        // Botão direito NÃO arrasta: apenas cancela ferramenta / limpa seleção
        isDraggingSectionRef.current = false;
        e.preventDefault();
        if (bimStore.getState().activeTool !== 'select') {
          bimStore.setActiveTool('select');
        } else {
          bimStore.clearSelection();
        }
      } else if (e.button === 0 && activeView === 'elevation') {
        // Botão esquerdo na Fachada seleciona elementos 3D via Raycaster
        const hitId = pickElementAtScreenPos(e.clientX, e.clientY);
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
    }
  };

  const handlePointerMoveContainer = (e: React.PointerEvent) => {
    if (activeView === '3d') {
      if (!orbitRef.current.isDragging) return;
      if (e.buttons === 0) {
        orbitRef.current.isDragging = false;
        return;
      }

      const dx = e.clientX - orbitRef.current.lastMouse.x;
      const dy = e.clientY - orbitRef.current.lastMouse.y;
      orbitRef.current.lastMouse = { x: e.clientX, y: e.clientY };

      if (orbitModeRef.current === 'orbit') {
        orbitRef.current.theta -= dx * 0.008;
        orbitRef.current.phi = Math.max(0.05, Math.min(Math.PI / 2 - 0.02, orbitRef.current.phi - dy * 0.008));
      } else {
        if (perspCameraRef.current) {
          const cam = perspCameraRef.current;
          const dir = new THREE.Vector3();
          cam.getWorldDirection(dir);
          const right = new THREE.Vector3().crossVectors(dir, cam.up).normalize();
          const up = new THREE.Vector3().crossVectors(right, dir).normalize();

          const panSpeed = orbitRef.current.radius * 0.0016;
          orbitRef.current.target.addScaledVector(right, -dx * panSpeed);
          orbitRef.current.target.addScaledVector(up, dy * panSpeed);
          orbitRef.current.target.x = Math.max(
            -WORLD_GRID_HALF,
            Math.min(WORLD_GRID_HALF, orbitRef.current.target.x)
          );
          orbitRef.current.target.y = Math.max(
            -WORLD_GRID_HALF,
            Math.min(WORLD_GRID_HALF, orbitRef.current.target.y)
          );
        }
      }
    } else if ((activeView === 'section' || activeView === 'elevation') && isDraggingSectionRef.current) {
      // Trava de segurança: se o botão do meio (bit 4) já foi solto, encerra o pan imediatamente
      if ((e.buttons & 4) === 0) {
        isDraggingSectionRef.current = false;
        return;
      }
      const dx = e.clientX - lastSectionMouseRef.current.x;
      const dy = e.clientY - lastSectionMouseRef.current.y;
      lastSectionMouseRef.current = { x: e.clientX, y: e.clientY };

      // Desloca horizontalmente ao longo do plano de corte e verticalmente na altura Z
      sectionPanRef.current.u -= dx / zoomRef.current;
      sectionPanRef.current.z += dy / zoomRef.current;
      triggerRender();
    }
  };

  const handlePointerUpContainer = (e: React.PointerEvent) => {
    orbitRef.current.isDragging = false;
    isDraggingSectionRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        userSelect: 'none',
      }}
      onContextMenu={(e) => e.preventDefault()}
      onAuxClick={(e) => e.preventDefault()}
      onPointerDown={handlePointerDownContainer}
      onPointerMove={handlePointerMoveContainer}
      onPointerUp={handlePointerUpContainer}
      onPointerCancel={handlePointerUpContainer}
      onLostPointerCapture={handlePointerUpContainer}
    >
      {/* Subcontainer isolado para o WebGL do Three.js */}
      <div
        ref={threeMountRef}
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
        }}
      />

      {/* Overlay 2D Interativo (Snaps, Pan/Zoom e Desenho de Paredes - EXCLUSIVO PARA PLANTA BAIXA) */}
      {activeView === 'plan' && (
        <CanvasOverlay
          panRef={panRef}
          zoomRef={zoomRef}
          triggerRender={triggerRender}
          clampPan={clampPlanViewport}
          onZoomToFit={zoomToFitProject}
          screenToWorld={screenToWorld}
          worldToScreen={worldToScreen}
          onCursorMove={onCursorMove}
        />
      )}

      {/* Overlay 2D Interativo para Vistas de Corte (Cotas Técnicas no Corte, Níveis, Seleção e Snaps de Altura) */}
      {activeView === 'section' && (
        <SectionOverlay
          sectionPanRef={sectionPanRef}
          zoomRef={zoomRef}
          triggerRender={triggerRender}
          onCursorMove={onCursorMove}
          onPickModelElement={pickElementAtScreenPos}
          onZoomToFit={zoomToFitProject}
        />
      )}

      {/* Overlay 2D de Níveis e Navegação Cardinal para Vistas de Fachada / Elevação */}
      {activeView === 'elevation' && (
        <ElevationOverlay elevPanRef={sectionPanRef} zoomRef={zoomRef} />
      )}

      {/* Pílula Direcional Automática 'Voltar ao Projeto' (Estilo Figma — aparece apenas se o projeto sair totalmente da tela) */}
      {activeView === 'plan' &&
        (() => {
          const bounds = getProjectBounds();
          const w = containerRef.current?.clientWidth || 0;
          const h = containerRef.current?.clientHeight || 0;
          if (!bounds || w === 0 || h === 0) return null;

          const halfVisW = w / zoomRef.current / 2;
          const halfVisH = h / zoomRef.current / 2;
          const visMinX = panRef.current.x - halfVisW;
          const visMaxX = panRef.current.x + halfVisW;
          const visMinY = panRef.current.y - halfVisH;
          const visMaxY = panRef.current.y + halfVisH;

          const isOffscreen =
            bounds.maxX < visMinX ||
            bounds.minX > visMaxX ||
            bounds.maxY < visMinY ||
            bounds.minY > visMaxY;

          if (!isOffscreen) return null;

          const dx = bounds.cx - panRef.current.x;
          const dy = bounds.cy - panRef.current.y;
          const distM = Math.round(Math.hypot(dx, dy));
          // Ângulo para girar o ícone Navigation (que aponta para 45° NE por padrão, mas usamos rotação simples para apontar na direção real)
          const angleDeg = (Math.atan2(-dy, dx) * 180) / Math.PI + 45;

          return (
            <button
              onPointerDown={(e) => e.stopPropagation()}
              onClick={zoomToFitProject}
              title="Enquadrar projeto na tela (ZE / Duplo clique no scroll)"
              style={{
                position: 'absolute',
                top: 14,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 35,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '7px 14px',
                borderRadius: 999,
                background: 'rgba(15, 23, 42, 0.94)',
                border: '1px solid rgba(56, 189, 248, 0.7)',
                color: '#e0f2fe',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
                backdropFilter: 'blur(8px)',
              }}
            >
              <Navigation
                size={13}
                style={{
                  color: '#38bdf8',
                  transform: `rotate(${angleDeg}deg)`,
                  transition: 'transform 0.1s linear',
                }}
              />
              <span>Voltar ao Projeto</span>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: '#38bdf8',
                  opacity: 0.9,
                }}
              >
                ({distM}m)
              </span>
            </button>
          );
        })()}

      {/* Mini Controles Discretos de Navegação no Canto Inferior Esquerdo */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          bottom: 16,
          left: 16,
          zIndex: 30,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '4px',
          borderRadius: '8px',
          background: 'rgba(15, 23, 42, 0.88)',
          border: '1px solid var(--border-color)',
          boxShadow: '0 4px 14px rgba(0, 0, 0, 0.4)',
          backdropFilter: 'blur(6px)',
        }}
      >
        <button
          onClick={() => applyZoomStep(1.25)}
          title="Aproximar (Zoom In)"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            padding: '5px',
            borderRadius: '5px',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <ZoomIn size={14} />
        </button>
        <button
          onClick={() => applyZoomStep(0.8)}
          title="Afastar (Zoom Out)"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            padding: '5px',
            borderRadius: '5px',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <ZoomOut size={14} />
        </button>
        <div style={{ width: 1, height: 16, background: 'var(--border-color)', margin: '0 2px' }} />
        <button
          onClick={zoomToFitProject}
          title="Enquadrar Projeto (Atalho: ZE / ZF ou Duplo Clique no Scroll)"
          style={{
            background: 'rgba(56, 189, 248, 0.12)',
            border: '1px solid rgba(56, 189, 248, 0.3)',
            color: 'var(--cad-cyan)',
            cursor: 'pointer',
            padding: '4px 8px',
            borderRadius: '5px',
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            fontSize: '11px',
            fontWeight: 600,
          }}
        >
          <Maximize2 size={12} />
          <span>Enquadrar</span>
        </button>
        <button
          onClick={goToOrigin}
          title="Ir para a Origem (0, 0)"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            padding: '5px',
            borderRadius: '5px',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <Crosshair size={14} />
        </button>

        {/* Seletor de Escala da Vista (1:25, 1:50, 1:100, 1:200 — estilo Barra de Controle de Vista Revit) */}
        {(activeView === 'plan' || activeView === 'section' || activeView === 'elevation') && (
          <>
            <div style={{ width: 1, height: 16, background: 'var(--border-color)', margin: '0 2px' }} />
            <select
              value={currentViewScale}
              onChange={(e) =>
                bimStore.setViewScale(currentViewType, currentViewTargetId, e.target.value as ViewportScale)
              }
              title="Escala da Vista (reflete nas cotas, anotações e automaticamente na Prancha)"
              style={{
                background: 'rgba(15, 23, 42, 0.9)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#e0f2fe',
                borderRadius: '5px',
                padding: '3px 6px',
                fontSize: '11px',
                fontWeight: 700,
                fontFamily: 'var(--font-mono)',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              {VIEW_SCALE_OPTIONS.map((sc) => (
                <option key={sc} value={sc} style={{ background: '#0f172a', color: '#f8fafc' }}>
                  {sc}
                </option>
              ))}
            </select>
          </>
        )}

        {/* Seletor de Estilo Visual do Revit (5 estilos oficiais: Arame, Linha Oculta, Sombreado, Cores Consistentes, Realista) */}
        <div style={{ width: 1, height: 16, background: 'var(--border-color)', margin: '0 2px' }} />
        <div style={{ position: 'relative' }}>
          <button
            type="button"
            onClick={() => setShowStyleMenu((prev) => !prev)}
            title={`Estilo Visual: ${getVisualStyleMeta(currentVisualStyle).label}`}
            style={{
              background: showStyleMenu ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255, 255, 255, 0.04)',
              border: `1px solid ${showStyleMenu ? 'var(--cad-cyan)' : 'var(--border-color)'}`,
              color: '#e2e8f0',
              cursor: 'pointer',
              padding: '4px 8px',
              borderRadius: '5px',
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              fontSize: '11px',
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}
          >
            <CubeIcon size={12} color="var(--cad-cyan)" />
            <span>{getVisualStyleMeta(currentVisualStyle).shortLabel}</span>
            <ChevronUp size={11} color="var(--text-dim)" />
          </button>

          {showStyleMenu && (
            <div
              style={{
                position: 'absolute',
                bottom: 'calc(100% + 8px)',
                left: 0,
                width: 245,
                background: 'rgba(15, 23, 42, 0.97)',
                border: '1px solid var(--border-color)',
                borderRadius: 8,
                padding: 5,
                boxShadow: '0 10px 28px rgba(0,0,0,0.6)',
                zIndex: 60,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <div
                style={{
                  fontSize: '10px',
                  fontWeight: 700,
                  color: 'var(--text-muted)',
                  padding: '4px 8px 6px',
                  borderBottom: '1px solid rgba(51, 65, 85, 0.6)',
                  marginBottom: 2,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                }}
              >
                Estilo Visual (Revit)
              </div>
              {VISUAL_STYLE_OPTIONS.map((opt) => {
                const isAct = currentVisualStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      bimStore.setViewVisualStyle(currentViewType, currentViewTargetId, opt.id);
                      setShowStyleMenu(false);
                    }}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 8px',
                      borderRadius: 5,
                      border: `1px solid ${isAct ? 'rgba(56, 189, 248, 0.5)' : 'transparent'}`,
                      background: isAct ? 'rgba(56, 189, 248, 0.14)' : 'transparent',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 1,
                    }}
                  >
                    <span style={{ fontSize: '11.5px', fontWeight: isAct ? 700 : 600, color: isAct ? '#38bdf8' : '#f1f5f9' }}>
                      {opt.label}
                    </span>
                    <span style={{ fontSize: '9.5px', color: '#94a3b8', lineHeight: 1.25 }}>
                      {opt.description}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Botão Lâmpada — Revelar Elementos Ocultos (estilo Revit RH) */}
        {(activeView === 'plan' || activeView === 'section') && (
          <>
            <div style={{ width: 1, height: 16, background: 'var(--border-color)', margin: '0 2px' }} />
            <button
              type="button"
              onClick={() => bimStore.toggleRevealHidden()}
              title={
                revealHiddenMode
                  ? 'Desativar modo Revelar Elementos Ocultos (RH)'
                  : `Revelar Elementos Ocultos nesta vista (RH)${hiddenCountInView > 0 ? ` — ${hiddenCountInView} oculto(s)` : ''}`
              }
              style={{
                background: revealHiddenMode ? 'rgba(236, 72, 153, 0.25)' : 'rgba(255, 255, 255, 0.04)',
                border: `1px solid ${revealHiddenMode ? '#ec4899' : hiddenCountInView > 0 ? 'rgba(236, 72, 153, 0.5)' : 'var(--border-color)'}`,
                color: revealHiddenMode ? '#f9a8d4' : hiddenCountInView > 0 ? '#f472b6' : 'var(--text-muted)',
                cursor: 'pointer',
                padding: '4px 7px',
                borderRadius: '5px',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                fontSize: '11px',
                fontWeight: 700,
              }}
            >
              <Lightbulb size={13} />
              {hiddenCountInView > 0 && <span>{hiddenCountInView}</span>}
            </button>
          </>
        )}
      </div>

      {/* Borda Magenta estilo Revit quando o modo Revelar Elementos Ocultos está ativo */}
      {revealHiddenMode && (activeView === 'plan' || activeView === 'section') && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            border: '3px solid #ec4899',
            boxShadow: 'inset 0 0 18px rgba(236, 72, 153, 0.28)',
            zIndex: 45,
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 10,
              left: '50%',
              transform: 'translateX(-50%)',
              background: 'rgba(131, 24, 67, 0.94)',
              border: '1px solid #f472b6',
              color: '#fce7f3',
              padding: '4px 12px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 700,
              pointerEvents: 'auto',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Lightbulb size={12} />
            <span>Revelando Elementos Ocultos ({hiddenCountInView}) — clique direito para Reexibir</span>
            <button
              type="button"
              onClick={() => bimStore.toggleRevealHidden(false)}
              style={{
                background: 'rgba(255,255,255,0.16)',
                border: 'none',
                color: '#fff',
                borderRadius: 4,
                padding: '1px 6px',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Fechar
            </button>
          </div>
        </div>
      )}

    </div>
  );
};
