import { useSyncExternalStore } from 'react';
import type {
  BIMLevel,
  ToolType,
  DrawMode,
  WallTypeItem,
  DoorTypeItem,
  WindowTypeItem,
  FloorTypeItem,
  RoofTypeItem,
  StairTypeItem,
  ColumnTypeItem,
  RailingTypeItem,
  RoofStyle,
  StairLayout,
  RailingStyle,
  ColumnShape,
  ElevationDirection,
  DoorCategory,
  WindowCategory,
  HatchPattern,
  DetailLineStyle,
  SurfaceKind,
  BlockKind,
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
  SpotElevationElement,
  TextNoteElement,
  DetailLineElement,
  FilledRegionElement,
  NorthArrowElement,
  SiteBoundaryElement,
  ProjectInfo,
  SectionElement,
  SnapConfig,
  Sheet,
  SheetViewport,
  ViewportScale,
  ViewportType,
  VisualStyle,
  ViewSettings,
  ViewVisibilityOverride,
  BIMElement,
  OpenViewTab,
  Point2D,
} from '../types';
import {
  calculateStretchedWall,
  getConnectedWallAdjustments,
} from '../geometry/wallConnections';
import { resolveApertureSlideTarget } from '../geometry/wallGeometry';
import { syncDimensionsWithWalls } from '../geometry/associativeDimensions';
import { DEFAULT_PROJECT_INFO, computePolygonAreaM2 } from '../geometry/urbanMetrics';
import {
  getViewKey,
  resolveViewSettings,
  resolveCroppedBounds,
  normalizeCropBox,
} from '../geometry/viewDisplay';
import type { CropBox2D, ViewCategoryKey, SketchEditState, SketchTargetKind } from '../types';
import {
  translateElement,
  rotateElement,
  mirrorElement,
  cloneElementWithNewId,
  computeElementsCentroid,
} from '../geometry/modifyTransforms';
import {
  trimExtendSegments,
  splitWallAtPoint,
  computeOffsetSegment,
  computeOffsetPolygon,
  computeAlignDelta,
  computeLinearArrayDeltas,
  projectPointOnLine,
} from '../geometry/modifyGeometry';
import { detectClosedRoomPlanar, computeInteriorLabelPoint } from '../geometry/roomDetection';
import {
  computePlanBounds,
  computeOrthoViewProjection,
  computeSitePlanData,
  computeViewportSizeMm,
} from '../geometry/sheetProjection';

export interface BIMState {
  levels: BIMLevel[];
  activeLevelId: string;
  activeTool: ToolType;
  drawMode: DrawMode;
  activeView: 'plan' | '3d' | 'section' | 'elevation' | 'sitePlan' | 'sheet';
  activeSectionId: string | null;
  activeElevationDir: ElevationDirection;
  activeSheetId: string;
  sheets: Sheet[];
  projectInfo: ProjectInfo;
  viewSettings: Record<string, ViewSettings>;
  viewVisibility: Record<string, ViewVisibilityOverride>;
  revealHiddenMode: boolean;
  clipboard: {
    elements: BIMElement[];
    anchor: Point2D;
    sourceLevelId: string;
  } | null;
  sketchEdit: SketchEditState | null;
  modifyOptions: {
    offsetDistance: number;
    offsetCopy: boolean;
    arrayCount: number;
    arrayMode: 'second' | 'last';
    copyMultiple: boolean;
    matchSourceId: string | null;
  };
  openViewTabs: OpenViewTab[];
  activeTabId: string;
  underlayLevelId: string; // 'auto' (nível abaixo) | 'none' | '<levelId>'
  showOpeningTags: boolean; // exibe tags L/H automáticas em portas e janelas
  selectedElementIds: string[];
  snapConfig: SnapConfig;

  // Catálogo de Famílias / Tipos no Padrão Revit
  wallTypes: WallTypeItem[];
  doorTypes: DoorTypeItem[];
  windowTypes: WindowTypeItem[];
  floorTypes: FloorTypeItem[];
  roofTypes: RoofTypeItem[];
  stairTypes: StairTypeItem[];
  columnTypes: ColumnTypeItem[];
  railingTypes: RailingTypeItem[];

  // Parâmetros padrão de criação
  defaults: {
    wall: { thickness: number; height: number; baseOffset?: number; topLevelId?: string | null; topOffset?: number; typeId?: string };
    door: { width: number; height: number; category?: DoorCategory; typeId?: string };
    window: { width: number; height: number; sillHeight: number; category?: WindowCategory; typeId?: string };
    floor: { thickness: number; hatchPattern?: HatchPattern; hatchSpacing?: number; surfaceKind?: SurfaceKind; typeId?: string };
    roof: { pitch: number; overhang: number; roofStyle?: RoofStyle; slopeDirectionDeg?: number; baseOffset?: number; typeId?: string };
    column: { shape: ColumnShape; width: number; depth: number; height: number; baseOffset?: number; topLevelId?: string | null; topOffset?: number; typeId?: string };
    block: { blockType: BlockKind; rotation: number };
    stair: { width: number; riserHeight: number; treadDepth: number; layout: StairLayout; turnDirection: 'left' | 'right'; totalRise?: number; hasRailing: boolean; typeId?: string };
    railing: { height: number; style: RailingStyle; postSpacing: number; thickness: number; baseOffset?: number; typeId?: string };
    textNote: { text: string; fontSize: number; color: string };
    detailLine: { lineStyle: DetailLineStyle; color: string; lineWidth: number };
    filledRegion: { pattern: HatchPattern; spacing: number; color: string; surfaceKind?: SurfaceKind };
    siteBoundary: { streetName: string; streetSide: 'top' | 'bottom' | 'left' | 'right'; leftNeighbor: string; rightNeighbor: string };
  };

  elements: {
    walls: WallElement[];
    doors: DoorElement[];
    windows: WindowElement[];
    floors: FloorElement[];
    roofs: RoofElement[];
    columns: ColumnElement[];
    blocks: BlockElement[];
    stairs: StairElement[];
    railings: RailingElement[];
    rooms: RoomElement[];
    roomSeparators: RoomSeparatorElement[];
    dimensions: DimensionElement[];
    spotElevations: SpotElevationElement[];
    textNotes: TextNoteElement[];
    detailLines: DetailLineElement[];
    filledRegions: FilledRegionElement[];
    northArrows: NorthArrowElement[];
    siteBoundaries: SiteBoundaryElement[];
    sections: SectionElement[];
  };

  history: {
    past: Array<BIMState['elements']>;
    future: Array<BIMState['elements']>;
  };
}

const initialWallTypes: WallTypeItem[] = [
  { id: 'wt-15-comum', name: 'Alvenaria Cerâmica 15cm (Padrão)', thickness: 0.15, height: 2.8, material: 'Tijolo Cerâmico com Emboço' },
  { id: 'wt-20-externa', name: 'Alvenaria Externa 20cm', thickness: 0.20, height: 2.8, material: 'Alvenaria com Reboco 20cm' },
  { id: 'wt-10-drywall', name: 'Divisória Drywall 10cm', thickness: 0.10, height: 2.8, material: 'Gesso Acartonado / Lã de Vidro' },
  { id: 'wt-15-concreto', name: 'Parede Concreto Armado 15cm', thickness: 0.15, height: 2.8, material: 'Concreto Estrutural' },
  { id: 'wt-19-bloco', name: 'Alvenaria Estrutural Bloco 19cm', thickness: 0.19, height: 2.8, material: 'Bloco de Concreto Estrutural' },
];

const initialDoorTypes: DoorTypeItem[] = [
  { id: 'dt-p60', name: 'Porta de Giro - P60 (0.60 x 2.10m)', width: 0.60, height: 2.10, category: 'Giro', frameThickness: 0.05, material: 'Madeira Lisa Envernizada' },
  { id: 'dt-p70', name: 'Porta de Giro - P70 (0.70 x 2.10m)', width: 0.70, height: 2.10, category: 'Giro', frameThickness: 0.05, material: 'Madeira Lisa Esmaltada' },
  { id: 'dt-p80', name: 'Porta de Giro - P80 (0.80 x 2.10m)', width: 0.80, height: 2.10, category: 'Giro', frameThickness: 0.05, material: 'Madeira Semisólida' },
  { id: 'dt-p90', name: 'Porta de Giro - P90 (0.90 x 2.10m)', width: 0.90, height: 2.10, category: 'Giro', frameThickness: 0.05, material: 'Madeira Maciça / Entrada' },
  { id: 'dt-p100', name: 'Porta de Giro - P100 (1.00 x 2.10m)', width: 1.00, height: 2.10, category: 'Giro', frameThickness: 0.05, material: 'Madeira Maciça Acessibilidade NBR 9050' },
  { id: 'dt-correr-160', name: 'Porta de Correr 2 Folhas (1.60 x 2.10m)', width: 1.60, height: 2.10, category: 'Correr', frameThickness: 0.05, material: 'Alumínio e Vidro Temperado' },
  { id: 'dt-dupla-160', name: 'Porta Dupla 2 Folhas Giro (1.60 x 2.10m)', width: 1.60, height: 2.10, category: 'Dupla', frameThickness: 0.05, material: 'Madeira Maciça Dupla' },
  { id: 'dt-portao-260', name: 'Portão Duplo Garagem (2.60 x 2.10m)', width: 2.60, height: 2.10, category: 'Dupla', frameThickness: 0.06, material: 'Alumínio / Ferro Pintado' },
  { id: 'dt-pivot-110', name: 'Porta Pivotante - P110 (1.10 x 2.40m)', width: 1.10, height: 2.40, category: 'Pivotante', frameThickness: 0.08, material: 'Madeira Nobre Pivotante' },
  { id: 'dt-vao-150', name: 'Vão Livre / Passagem s/ Folha (1.50 x 2.10m)', width: 1.50, height: 2.10, category: 'VaoLivre', frameThickness: 0.02, material: 'Requadro em Alvenaria' },
];

const initialWindowTypes: WindowTypeItem[] = [
  { id: 'wt-j100', name: 'Janela de Correr - J100 (1.00 x 1.00m • Peit 1.10m)', width: 1.00, height: 1.00, sillHeight: 1.10, category: 'Correr', material: 'Alumínio Preto / Vidro 6mm' },
  { id: 'wt-j120', name: 'Janela de Correr - J120 (1.20 x 1.00m • Peit 1.10m)', width: 1.20, height: 1.00, sillHeight: 1.10, category: 'Correr', material: 'Alumínio Branco / Vidro 6mm' },
  { id: 'wt-j150', name: 'Janela de Correr - J150 (1.50 x 1.20m • Peit 1.00m)', width: 1.50, height: 1.20, sillHeight: 1.00, category: 'Correr', material: 'Alumínio Anodizado / Vidro 8mm' },
  { id: 'wt-j060-max', name: 'Janela Maxim-ar / Basculante (0.60 x 0.60m • Peit 1.60m)', width: 0.60, height: 0.60, sillHeight: 1.60, category: 'Basculante', material: 'Alumínio com Vidro Mini-boreal' },
  { id: 'wt-j060-basc', name: 'Basculante Banheiro (0.60 x 0.40m • Peit 1.80m)', width: 0.60, height: 0.40, sillHeight: 1.80, category: 'Basculante', material: 'Alumínio Branco / Vidro Jateado' },
  { id: 'wt-j200-pan', name: 'Janela Panorâmica Fixa - J200 (2.00 x 1.50m • Peit 0.80m)', width: 2.00, height: 1.50, sillHeight: 0.80, category: 'Fixo', material: 'Pele de Vidro / Alumínio' },
];

const initialFloorTypes: FloorTypeItem[] = [
  { id: 'ft-cer-10', name: 'Piso Cerâmico Interno - 10cm', thickness: 0.10, material: 'Porcelanato Polido + Argamassa' },
  { id: 'ft-laje-15', name: 'Laje Concreto Armado - 15cm (Padrão)', thickness: 0.15, material: 'Concreto FCK 25MPa' },
  { id: 'ft-vinil-8', name: 'Piso Vinílico / Laminado - 8cm', thickness: 0.08, material: 'Vinílico Amadeirado' },
  { id: 'ft-deck-12', name: 'Deck de Madeira Externo - 12cm', thickness: 0.12, material: 'Cumaru / Ipê Tratado' },
  { id: 'ft-ind-20', name: 'Radier / Piso Industrial - 20cm', thickness: 0.20, material: 'Concreto Polido Alta Resistência' },
];

const initialRoofTypes: RoofTypeItem[] = [
  { id: 'rt-cer-30', name: 'Telhado Cerâmico 4 Águas (30% • Beiral 0.60m)', pitch: 30, overhang: 0.60, roofStyle: 'hip', material: 'Telha Cerâmica Vermelha' },
  { id: 'rt-cer-2a', name: 'Telhado Cerâmico 2 Águas (30% • Beiral 0.60m)', pitch: 30, overhang: 0.60, roofStyle: 'gable', material: 'Telha Cerâmica Colonial' },
  { id: 'rt-met-10', name: 'Telhado Fibrocimento / Metálico 1 Água (10% • Beiral 0.50m)', pitch: 10, overhang: 0.50, roofStyle: 'shed', material: 'Telha Aluzinco Trapezoidal' },
  { id: 'rt-sand-5', name: 'Telha Termoacústica 1 Água (20% • Beiral 0.40m)', pitch: 20, overhang: 0.40, roofStyle: 'shed', material: 'Telha Sandwich EPS' },
  { id: 'rt-laje-2', name: 'Laje Plana Impermeabilizada (2% • Beiral 0.00m)', pitch: 2, overhang: 0.00, roofStyle: 'flat', material: 'Manta Asfáltica + Argamassa de Proteção' },
];

const initialStairTypes: StairTypeItem[] = [
  { id: 'st-conc', name: 'Escada Moldada em Concreto (Piso 28cm • Espelho 17.5cm)', width: 0.90, riserHeight: 0.175, treadDepth: 0.28, material: 'Concreto com Revestimento Granito' },
  { id: 'st-met', name: 'Escada Metálica Industrial (Piso 26cm • Espelho 18cm)', width: 0.80, riserHeight: 0.18, treadDepth: 0.26, material: 'Aço Estrutural com Chapa Xadrez' },
  { id: 'st-mad', name: 'Escada de Madeira Nobre (Piso 30cm • Espelho 17cm)', width: 1.00, riserHeight: 0.17, treadDepth: 0.30, material: 'Madeira Maciça Ipê' },
];

const initialColumnTypes: ColumnTypeItem[] = [
  { id: 'col-15x15', name: 'Pilar Concreto 15×15 cm', shape: 'rectangular', width: 0.15, depth: 0.15, material: 'Concreto Armado FCK 25MPa' },
  { id: 'col-20x20', name: 'Pilar Concreto 20×20 cm', shape: 'rectangular', width: 0.20, depth: 0.20, material: 'Concreto Armado FCK 25MPa' },
  { id: 'col-15x30', name: 'Pilar Retangular 15×30 cm', shape: 'rectangular', width: 0.15, depth: 0.30, material: 'Concreto Armado FCK 30MPa' },
  { id: 'col-circ-20', name: 'Pilar Circular Ø20 cm', shape: 'circular', width: 0.20, depth: 0.20, material: 'Concreto Aparente' },
  { id: 'col-met-15', name: 'Pilar Metálico 15×15 cm', shape: 'rectangular', width: 0.15, depth: 0.15, material: 'Aço Estrutural ASTM A36' },
];

const initialRailingTypes: RailingTypeItem[] = [
  { id: 'rl-parapet', name: 'Mureta / Parapeito Alvenaria (H=1.05m)', height: 1.05, style: 'parapet', postSpacing: 1.5, thickness: 0.12, material: 'Alvenaria com Pintura Acrílica' },
  { id: 'rl-glass', name: 'Guarda-Corpo Vidro + Inox (H=1.05m)', height: 1.05, style: 'glass', postSpacing: 1.2, thickness: 0.05, material: 'Vidro Temperado 10mm + Inox' },
  { id: 'rl-bars', name: 'Guarda-Corpo Metálico Gradil (H=1.05m)', height: 1.05, style: 'bars', postSpacing: 1.1, thickness: 0.05, material: 'Tubo Metálico Preto Fosco' },
];

const initialBimState: BIMState = {
  levels: [
    { id: 'lvl-ground', name: 'Nível 1 - Térreo', elevation: 0.0, height: 2.8 },
    { id: 'lvl-upper', name: 'Nível 2 - Superior', elevation: 2.8, height: 2.8 },
    { id: 'lvl-roof', name: 'Cobertura', elevation: 5.6, height: 0.0 },
  ],
  activeLevelId: 'lvl-ground',
  activeTool: 'select',
  drawMode: 'line',
  activeView: 'plan',
  activeSectionId: null,
  activeElevationDir: 'south',
  activeSheetId: 'sheet-1',
  sheets: [
    {
      id: 'sheet-1',
      name: 'A101 - Folha Principal',
      size: 'A1',
      orientation: 'landscape',
      stamp: {
        municipalityHeader: 'PREFEITURA',
        projectTitle: 'PROJETO ARQUITETÔNICO RESIDENCIAL UNIFAMILIAR',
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
        date: 'MAIO / 2026',
        scale: 'INDICADA',
      },
      viewports: [],
      showSchedules: false,
      showAreaSchedule: true,
      showSanitationSchedule: false,
      schedulePosition: { x: 460, y: 45 },
    },
  ],
  projectInfo: structuredClone(DEFAULT_PROJECT_INFO),
  viewSettings: {},
  viewVisibility: {},
  revealHiddenMode: false,
  clipboard: null,
  sketchEdit: null,
  modifyOptions: {
    offsetDistance: 0.15,
    offsetCopy: true,
    arrayCount: 3,
    arrayMode: 'second',
    copyMultiple: false,
    matchSourceId: null,
  },
  openViewTabs: [
    {
      id: 'plan:lvl-ground',
      type: 'plan',
      targetId: 'lvl-ground',
      label: 'Planta: Nível 1 - Térreo',
    },
  ],
  activeTabId: 'plan:lvl-ground',
  underlayLevelId: 'auto',
  showOpeningTags: true,
  selectedElementIds: [],
  snapConfig: {
    gridSnap: true,
    gridSize: 0.1, // 10 cm
    objectSnap: true,
    snapThresholdPx: 14,
    orthoMode: false,
    polarTracking: true,
  },
  wallTypes: initialWallTypes,
  doorTypes: initialDoorTypes,
  windowTypes: initialWindowTypes,
  floorTypes: initialFloorTypes,
  roofTypes: initialRoofTypes,
  stairTypes: initialStairTypes,
  columnTypes: initialColumnTypes,
  railingTypes: initialRailingTypes,
  defaults: {
    wall: { thickness: 0.15, height: 2.8, baseOffset: 0, topLevelId: null, topOffset: 0, typeId: 'wt-15-comum' },
    door: { width: 0.8, height: 2.1, category: 'Giro', typeId: 'dt-p80' },
    window: { width: 1.2, height: 1.0, sillHeight: 1.1, category: 'Correr', typeId: 'wt-j120' },
    floor: { thickness: 0.15, hatchPattern: 'none', hatchSpacing: 0.45, surfaceKind: 'indoor', typeId: 'ft-laje-15' },
    roof: { pitch: 30, overhang: 0.6, roofStyle: 'hip', slopeDirectionDeg: 0, typeId: 'rt-cer-30' },
    column: { shape: 'rectangular', width: 0.15, depth: 0.15, height: 2.8, baseOffset: 0, topLevelId: null, topOffset: 0, typeId: 'col-15x15' },
    block: { blockType: 'toilet', rotation: 0 },
    stair: { width: 0.9, riserHeight: 0.175, treadDepth: 0.28, layout: 'straight', turnDirection: 'right', hasRailing: true, typeId: 'st-conc' },
    railing: { height: 1.05, style: 'parapet', postSpacing: 1.2, thickness: 0.12, baseOffset: 0, typeId: 'rl-parapet' },
    textNote: { text: 'NOTA TÉCNICA', fontSize: 12, color: '#f8fafc' },
    detailLine: { lineStyle: 'dashed', color: '#94a3b8', lineWidth: 1.5 },
    filledRegion: { pattern: 'ceramic45', spacing: 0.45, color: '#38bdf8', surfaceKind: 'indoor' },
    siteBoundary: { streetName: 'RUA PRINCIPAL', streetSide: 'top', leftNeighbor: 'LOTE VIZINHO ESQ.', rightNeighbor: 'LOTE VIZINHO DIR.' },
  },
  elements: {
    walls: [
      // Parede exemplo inicial para testar renderização 2D/3D e snaps
      { id: 'wall-init-1', type: 'wall', start: { x: -4, y: -2.5 }, end: { x: 4, y: -2.5 }, thickness: 0.15, height: 2.8, levelId: 'lvl-ground' },
      { id: 'wall-init-2', type: 'wall', start: { x: 4, y: -2.5 }, end: { x: 4, y: 2.5 }, thickness: 0.15, height: 2.8, levelId: 'lvl-ground' },
      { id: 'wall-init-3', type: 'wall', start: { x: 4, y: 2.5 }, end: { x: -4, y: 2.5 }, thickness: 0.15, height: 2.8, levelId: 'lvl-ground' },
      { id: 'wall-init-4', type: 'wall', start: { x: -4, y: 2.5 }, end: { x: -4, y: -2.5 }, thickness: 0.15, height: 2.8, levelId: 'lvl-ground' },
    ],
    doors: [],
    windows: [],
    floors: [],
    roofs: [],
    columns: [],
    blocks: [],
    stairs: [],
    railings: [],
    rooms: [],
    roomSeparators: [],
    dimensions: [],
    spotElevations: [],
    textNotes: [],
    detailLines: [],
    filledRegions: [],
    northArrows: [],
    siteBoundaries: [],
    sections: [],
  },
  history: {
    past: [],
    future: [],
  },
};

// Store observável simples e veloz
let currentState: BIMState = initialBimState;
const listeners = new Set<() => void>();

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

const ELEVATION_LABELS: Record<ElevationDirection, string> = {
  south: 'Fachada Frontal (Sul)',
  north: 'Fachada Posterior (Norte)',
  east: 'Fachada Lateral Dir. (Leste)',
  west: 'Fachada Lateral Esq. (Oeste)',
};

function buildViewTab(
  state: BIMState,
  type: 'plan' | '3d' | 'section' | 'elevation' | 'sitePlan' | 'sheet',
  targetId?: string
): {
  tab: OpenViewTab;
  nextLevelId: string;
  nextSectionId: string | null;
  nextElevationDir: ElevationDirection;
  nextSheetId: string;
} {
  let nextLevelId = state.activeLevelId;
  let nextSectionId = state.activeSectionId;
  let nextElevationDir = state.activeElevationDir;
  let nextSheetId = state.activeSheetId;

  if (type === '3d') {
    return {
      tab: { id: '3d', type: '3d', label: '{3D} Vista 3D' },
      nextLevelId,
      nextSectionId,
      nextElevationDir,
      nextSheetId,
    };
  }

  if (type === 'sitePlan') {
    return {
      tab: { id: 'sitePlan', type: 'sitePlan', label: 'Situação e Cobertura' },
      nextLevelId,
      nextSectionId,
      nextElevationDir,
      nextSheetId,
    };
  }

  if (type === 'elevation') {
    const dir = (['south', 'north', 'east', 'west'].includes(targetId || '')
      ? targetId
      : state.activeElevationDir) as ElevationDirection;
    nextElevationDir = dir;
    return {
      tab: {
        id: `elevation:${dir}`,
        type: 'elevation',
        targetId: dir,
        label: ELEVATION_LABELS[dir],
      },
      nextLevelId,
      nextSectionId,
      nextElevationDir,
      nextSheetId,
    };
  }

  if (type === 'plan') {
    const lvl = state.levels.find((l) => l.id === targetId) || state.levels.find((l) => l.id === state.activeLevelId) || state.levels[0];
    const resolvedId = lvl?.id || state.activeLevelId;
    nextLevelId = resolvedId;
    return {
      tab: {
        id: `plan:${resolvedId}`,
        type: 'plan',
        targetId: resolvedId,
        label: `Planta: ${lvl?.name || 'Térreo'}`,
      },
      nextLevelId,
      nextSectionId,
      nextElevationDir,
      nextSheetId,
    };
  }

  if (type === 'section') {
    const sec =
      state.elements.sections.find((s) => s.id === targetId) ||
      state.elements.sections.find((s) => s.id === state.activeSectionId) ||
      state.elements.sections[0];
    const resolvedId = sec?.id || 'default';
    nextSectionId = sec?.id || null;
    return {
      tab: {
        id: `section:${resolvedId}`,
        type: 'section',
        targetId: sec?.id,
        label: sec ? (sec.name?.toLowerCase().startsWith('corte') ? sec.name : `Corte ${sec.name}`) : 'Cortes',
      },
      nextLevelId,
      nextSectionId,
      nextElevationDir,
      nextSheetId,
    };
  }

  const sheet =
    state.sheets.find((s) => s.id === targetId) ||
    state.sheets.find((s) => s.id === state.activeSheetId) ||
    state.sheets[0];
  const resolvedId = sheet?.id || state.activeSheetId;
  nextSheetId = resolvedId;
  return {
    tab: {
      id: `sheet:${resolvedId}`,
      type: 'sheet',
      targetId: resolvedId,
      label: `Prancha: ${sheet?.name || 'A101'}`,
    },
    nextLevelId,
    nextSectionId,
    nextElevationDir,
    nextSheetId,
  };
}

function withOpenedViewTab(
  state: BIMState,
  type: 'plan' | '3d' | 'section' | 'elevation' | 'sitePlan' | 'sheet',
  targetId?: string
): BIMState {
  const { tab, nextLevelId, nextSectionId, nextElevationDir, nextSheetId } = buildViewTab(state, type, targetId);
  const exists = state.openViewTabs.some((t) => t.id === tab.id);
  const nextTabs = exists
    ? state.openViewTabs.map((t) => (t.id === tab.id ? { ...tab, pinned: t.pinned } : t))
    : [...state.openViewTabs, tab];

  return {
    ...state,
    activeView: type,
    activeLevelId: nextLevelId,
    activeSectionId: nextSectionId,
    activeElevationDir: nextElevationDir,
    activeSheetId: nextSheetId,
    openViewTabs: nextTabs,
    activeTabId: tab.id,
  };
}

export const bimStore = {
  getState: () => currentState,

  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  setActiveTool: (tool: ToolType) => {
    currentState = {
      ...currentState,
      activeTool: tool,
      sketchEdit: tool === 'select' ? currentState.sketchEdit : null,
      modifyOptions:
        tool === 'matchProperties'
          ? currentState.modifyOptions
          : { ...currentState.modifyOptions, matchSourceId: null },
    };
    emitChange();
  },

  setModifyOptions: (
    partial: Partial<BIMState['modifyOptions']>
  ) => {
    currentState = {
      ...currentState,
      modifyOptions: {
        ...currentState.modifyOptions,
        ...partial,
      },
    };
    emitChange();
  },

  setDrawMode: (mode: DrawMode) => {
    currentState = { ...currentState, drawMode: mode };
    emitChange();
  },

  setSelectedElementIds: (ids: string[]) => {
    currentState = { ...currentState, selectedElementIds: ids };
    emitChange();
  },

  clearSelection: () => {
    currentState = { ...currentState, selectedElementIds: [] };
    emitChange();
  },

  openViewTab: (type: 'plan' | '3d' | 'section' | 'elevation' | 'sitePlan' | 'sheet', targetId?: string) => {
    currentState = withOpenedViewTab(currentState, type, targetId);
    emitChange();
  },

  closeViewTab: (tabId: string) => {
    if (currentState.openViewTabs.length <= 1) return;
    const idx = currentState.openViewTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    const nextTabs = currentState.openViewTabs.filter((t) => t.id !== tabId);
    if (currentState.activeTabId !== tabId) {
      currentState = { ...currentState, openViewTabs: nextTabs };
      emitChange();
      return;
    }

    const fallbackTab = nextTabs[Math.max(0, idx - 1)] || nextTabs[0];
    const baseState: BIMState = { ...currentState, openViewTabs: nextTabs };
    currentState = withOpenedViewTab(baseState, fallbackTab.type, fallbackTab.targetId);
    emitChange();
  },

  reorderViewTabs: (sourceTabId: string, targetTabId: string, placeAfter: boolean) => {
    if (sourceTabId === targetTabId) return;
    const tabs = [...currentState.openViewTabs];
    const srcIdx = tabs.findIndex((t) => t.id === sourceTabId);
    const dstIdx = tabs.findIndex((t) => t.id === targetTabId);
    if (srcIdx === -1 || dstIdx === -1) return;

    const srcTab = tabs[srcIdx];
    const dstTab = tabs[dstIdx];
    // Respeita o agrupamento de abas fixadas sempre à esquerda (estilo Revit / VS Code)
    if (Boolean(srcTab.pinned) !== Boolean(dstTab.pinned)) return;

    const [moved] = tabs.splice(srcIdx, 1);
    const newDstIdx = tabs.findIndex((t) => t.id === targetTabId);
    if (newDstIdx === -1) return;
    const insertAt = placeAfter ? newDstIdx + 1 : newDstIdx;
    tabs.splice(insertAt, 0, moved);

    currentState = { ...currentState, openViewTabs: tabs };
    emitChange();
  },

  togglePinViewTab: (tabId: string) => {
    const tabs = [...currentState.openViewTabs];
    const idx = tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    const target = tabs[idx];
    const nextPinned = !target.pinned;
    tabs.splice(idx, 1);

    const updated: OpenViewTab = { ...target, pinned: nextPinned };
    const lastPinnedIdx = tabs.reduce((acc, t, i) => (t.pinned ? i : acc), -1);
    const insertAt = lastPinnedIdx + 1;
    tabs.splice(insertAt, 0, updated);

    currentState = { ...currentState, openViewTabs: tabs };
    emitChange();
  },

  closeOtherViewTabs: (keepTabId: string) => {
    const keepTab = currentState.openViewTabs.find((t) => t.id === keepTabId);
    if (!keepTab) return;
    const nextTabs = currentState.openViewTabs.filter((t) => t.id === keepTabId || Boolean(t.pinned));
    if (nextTabs.length === currentState.openViewTabs.length) return;

    const activeStillExists = nextTabs.some((t) => t.id === currentState.activeTabId);
    if (activeStillExists) {
      currentState = { ...currentState, openViewTabs: nextTabs };
    } else {
      const baseState: BIMState = { ...currentState, openViewTabs: nextTabs };
      currentState = withOpenedViewTab(baseState, keepTab.type, keepTab.targetId);
    }
    emitChange();
  },

  closeViewTabsToRight: (tabId: string) => {
    const idx = currentState.openViewTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const nextTabs = currentState.openViewTabs.filter((t, i) => i <= idx || Boolean(t.pinned));
    if (nextTabs.length === currentState.openViewTabs.length) return;

    const activeStillExists = nextTabs.some((t) => t.id === currentState.activeTabId);
    if (activeStillExists) {
      currentState = { ...currentState, openViewTabs: nextTabs };
    } else {
      const anchor = currentState.openViewTabs[idx];
      const baseState: BIMState = { ...currentState, openViewTabs: nextTabs };
      currentState = withOpenedViewTab(baseState, anchor.type, anchor.targetId);
    }
    emitChange();
  },

  closeViewTabsToLeft: (tabId: string) => {
    const idx = currentState.openViewTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const nextTabs = currentState.openViewTabs.filter((t, i) => i >= idx || Boolean(t.pinned));
    if (nextTabs.length === currentState.openViewTabs.length) return;

    const activeStillExists = nextTabs.some((t) => t.id === currentState.activeTabId);
    if (activeStillExists) {
      currentState = { ...currentState, openViewTabs: nextTabs };
    } else {
      const anchor = currentState.openViewTabs[idx];
      const baseState: BIMState = { ...currentState, openViewTabs: nextTabs };
      currentState = withOpenedViewTab(baseState, anchor.type, anchor.targetId);
    }
    emitChange();
  },

  renameViewTabTarget: (tabId: string, rawName: string): boolean => {
    const trimmed = rawName.trim();
    if (!trimmed) return false;
    const tab = currentState.openViewTabs.find((t) => t.id === tabId);
    if (!tab) return false;

    if (tab.type === 'plan' && tab.targetId) {
      bimStore.updateLevel(tab.targetId, { name: trimmed });
      return true;
    }
    if (tab.type === 'sheet' && tab.targetId) {
      bimStore.updateSheet(tab.targetId, { name: trimmed });
      return true;
    }
    if (tab.type === 'section' && tab.targetId) {
      const exists = currentState.elements.sections.some((s) => s.id === tab.targetId);
      if (!exists) return false;
      const currentClone = structuredClone(currentState.elements);
      const nextSections = currentState.elements.sections.map((s) =>
        s.id === tab.targetId ? { ...s, name: trimmed } : s
      );
      const label = trimmed.toLowerCase().startsWith('corte') ? trimmed : `Corte ${trimmed}`;
      const nextTabs = currentState.openViewTabs.map((t) => (t.id === tabId ? { ...t, label } : t));
      currentState = {
        ...currentState,
        elements: { ...currentState.elements, sections: nextSections },
        openViewTabs: nextTabs,
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
      return true;
    }
    return false;
  },

  sendViewTabToActiveSheet: (tabId: string): SheetViewport | null => {
    const tab = currentState.openViewTabs.find((t) => t.id === tabId);
    if (!tab) return null;
    if (tab.type !== 'plan' && tab.type !== 'section' && tab.type !== 'elevation' && tab.type !== 'sitePlan') {
      return null;
    }
    const targetSheet =
      currentState.sheets.find((s) => s.id === currentState.activeSheetId) || currentState.sheets[0];
    if (!targetSheet) return null;

    const vpType: ViewportType = tab.type;
    const targetId = vpType === 'plan' ? tab.targetId || currentState.levels[0]?.id : tab.targetId;
    const cfg = resolveViewSettings(currentState.viewSettings, vpType, targetId);

    let widthM = 12;
    let heightM = 10;
    if (vpType === 'plan') {
      const b = resolveCroppedBounds(computePlanBounds(currentState.elements, targetId, currentState.levels), cfg);
      widthM = b.widthM;
      heightM = b.heightM;
    } else if (vpType === 'sitePlan') {
      const s = computeSitePlanData(currentState.elements, currentState.levels, currentState.viewVisibility);
      const b = resolveCroppedBounds(s.bounds, cfg);
      widthM = b.widthM;
      heightM = b.heightM;
    } else {
      const p = computeOrthoViewProjection(vpType, targetId, currentState.elements, currentState.levels);
      const b = resolveCroppedBounds(
        {
          minX: p.bounds.minU,
          maxX: p.bounds.maxU,
          minY: p.bounds.minZ,
          maxY: p.bounds.maxZ,
          widthM: p.bounds.widthM,
          heightM: p.bounds.heightM,
          cx: p.bounds.cu,
          cy: p.bounds.cz,
        },
        cfg
      );
      widthM = b.widthM;
      heightM = b.heightM;
    }

    const sz = computeViewportSizeMm(widthM, heightM, cfg.scale, cfg.cropEnabled && cfg.cropBox ? 2 : 14);
    const offsetCount = targetSheet.viewports.length;
    const xMm = 20 + (offsetCount % 3) * 35;
    const yMm = 20 + Math.floor(offsetCount / 3) * 35;

    const vpName =
      cfg.titleOnSheet?.trim() ||
      tab.label.replace(/^Planta:\s*/i, '').trim() ||
      tab.label;

    const newVp: SheetViewport = {
      id: `vp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: vpType,
      targetId,
      name: vpName,
      scale: cfg.scale,
      x: xMm,
      y: yMm,
      width: sz.width,
      height: sz.height,
    };

    bimStore.addViewportToSheet(targetSheet.id, newVp);
    bimStore.openViewTab('sheet', targetSheet.id);
    return newVp;
  },

  setActiveView: (view: 'plan' | '3d' | 'section' | 'elevation' | 'sitePlan' | 'sheet') => {
    currentState = withOpenedViewTab(currentState, view);
    emitChange();
  },

  /**
   * Calcula o retângulo natural (CropBox2D em metros) envolvendo todo o conteúdo de uma vista 2D,
   * usado ao ligar "Recortar vista" / "Região de recorte visível" pela primeira vez ou ao clicar "Ajustar ao Projeto".
   */
  computeNaturalViewCropBox: (type: ViewportType, targetId?: string): CropBox2D => {
    const resolvedTarget = type === 'plan' ? targetId || currentState.levels[0]?.id : targetId;
    if (type === 'plan') {
      const b = computePlanBounds(currentState.elements, resolvedTarget, currentState.levels);
      return normalizeCropBox({ minX: b.minX - 0.6, maxX: b.maxX + 0.6, minY: b.minY - 0.6, maxY: b.maxY + 0.6 });
    }
    if (type === 'section' || type === 'elevation') {
      const p = computeOrthoViewProjection(type, resolvedTarget, currentState.elements, currentState.levels);
      return normalizeCropBox({
        minX: p.bounds.minU - 0.8,
        maxX: p.bounds.maxU + 0.8,
        minY: p.bounds.minZ - 0.6,
        maxY: p.bounds.maxZ + 0.8,
      });
    }
    if (type === 'sitePlan') {
      const sp = computeSitePlanData(
        currentState.elements,
        currentState.levels,
        currentState.viewVisibility,
        false
      );
      return normalizeCropBox({
        minX: sp.bounds.minX - 1.2,
        maxX: sp.bounds.maxX + 1.2,
        minY: sp.bounds.minY - 1.2,
        maxY: sp.bounds.maxY + 1.2,
      });
    }
    return { minX: -8, maxX: 8, minY: -6, maxY: 6 };
  },

  /**
   * Atualiza configurações de uma vista (escala, estilo visual, Região de Recorte, VG por categoria, Título na Folha)
   * e sincroniza automaticamente o tamanho das viewports correspondentes nas Pranchas.
   */
  updateViewSettings: (
    type: ViewportType,
    targetId: string | undefined,
    patch: Partial<ViewSettings>,
    syncSheetViewports = true
  ) => {
    const resolvedTarget = type === 'plan' ? targetId || currentState.levels[0]?.id : targetId;
    const key = getViewKey(type, resolvedTarget);
    const prev = resolveViewSettings(currentState.viewSettings, type, resolvedTarget);
    const merged: ViewSettings = {
      ...prev,
      ...patch,
      categoryVisibility: patch.categoryVisibility
        ? { ...(prev.categoryVisibility || {}), ...patch.categoryVisibility }
        : prev.categoryVisibility,
    };
    if (merged.cropBox) {
      merged.cropBox = normalizeCropBox(merged.cropBox, 1.0);
    }

    const nextViewSettings: Record<string, ViewSettings> = {
      ...currentState.viewSettings,
      [key]: merged,
    };

    const shouldSyncSheets =
      syncSheetViewports &&
      (patch.scale !== undefined ||
        patch.cropEnabled !== undefined ||
        patch.cropBox !== undefined ||
        patch.annotationCrop !== undefined ||
        patch.annotationCropOffsetM !== undefined);

    const nextSheets = shouldSyncSheets
      ? currentState.sheets.map((sheet) => {
          let changed = false;
          const nextViewports = (sheet.viewports || []).map((vp) => {
            const vpTarget = vp.type === 'plan' ? vp.targetId || currentState.levels[0]?.id : vp.targetId;
            if (vp.type === type && getViewKey(vp.type, vpTarget) === key) {
              changed = true;
              let widthM = 12;
              let heightM = 8;
              if (vp.type === 'plan') {
                const nat = computePlanBounds(currentState.elements, vpTarget, currentState.levels);
                const eff = resolveCroppedBounds(nat, merged);
                widthM = eff.widthM;
                heightM = eff.heightM;
              } else if (vp.type === 'section' || vp.type === 'elevation') {
                const p = computeOrthoViewProjection(vp.type, vpTarget, currentState.elements, currentState.levels);
                const nat = {
                  minX: p.bounds.minU,
                  maxX: p.bounds.maxU,
                  minY: p.bounds.minZ,
                  maxY: p.bounds.maxZ,
                  widthM: p.bounds.widthM,
                  heightM: p.bounds.heightM,
                  cx: (p.bounds.minU + p.bounds.maxU) / 2,
                  cy: (p.bounds.minZ + p.bounds.maxZ) / 2,
                };
                const eff = resolveCroppedBounds(nat, merged);
                widthM = eff.widthM;
                heightM = eff.heightM;
              } else if (vp.type === 'sitePlan') {
                const sp = computeSitePlanData(
                  currentState.elements,
                  currentState.levels,
                  currentState.viewVisibility,
                  false
                );
                const eff = resolveCroppedBounds(sp.bounds, merged);
                widthM = eff.widthM;
                heightM = eff.heightM;
              }
              const padMm = merged.cropEnabled ? 4 : 16;
              const { width: nextW, height: nextH } = computeViewportSizeMm(widthM, heightM, merged.scale, padMm);
              const cx = vp.x + vp.width / 2;
              const cy = vp.y + vp.height / 2;
              return {
                ...vp,
                scale: merged.scale,
                width: nextW,
                height: nextH,
                x: Math.max(2, Math.round(cx - nextW / 2)),
                y: Math.max(2, Math.round(cy - nextH / 2)),
              };
            }
            return vp;
          });
          return changed ? { ...sheet, viewports: nextViewports } : sheet;
        })
      : currentState.sheets;

    currentState = {
      ...currentState,
      viewSettings: nextViewSettings,
      sheets: nextSheets,
    };
    emitChange();
  },

  toggleViewCategoryVisibility: (
    type: ViewportType,
    targetId: string | undefined,
    category: ViewCategoryKey,
    visible: boolean
  ) => {
    bimStore.updateViewSettings(type, targetId, { categoryVisibility: { [category]: visible } }, false);
  },

  resetViewCropBox: (type: ViewportType, targetId?: string) => {
    const box = bimStore.computeNaturalViewCropBox(type, targetId);
    bimStore.updateViewSettings(type, targetId, { cropBox: box }, true);
  },

  /**
   * Altera a escala de uma vista (Planta, Corte, Fachada ou Situação) e sincroniza bidirecionalmente
   * todas as viewports dessa vista já inseridas nas Pranchas (atualizando escala + tamanho proporcional).
   */
  setViewScale: (type: ViewportType, targetId: string | undefined, scale: ViewportScale) => {
    bimStore.updateViewSettings(type, targetId, { scale }, true);
  },

  /**
   * Altera o Estilo Visual (Revit: Estrutura de Arame, Linha Oculta, Sombreado, Cores Consistentes, Realista)
   * de uma vista específica — refletindo imediatamente na vista, na Prancha e no PDF 1:1.
   */
  setViewVisualStyle: (type: ViewportType, targetId: string | undefined, visualStyle: VisualStyle) => {
    bimStore.updateViewSettings(type, targetId, { visualStyle }, false);
  },

  updateProjectInfo: (patch: Partial<ProjectInfo>, syncToSheets = true) => {
    const nextInfo: ProjectInfo = {
      ...currentState.projectInfo,
      ...patch,
      sanitation: patch.sanitation
        ? {
            septic: { ...currentState.projectInfo.sanitation.septic, ...patch.sanitation.septic },
            filter: { ...currentState.projectInfo.sanitation.filter, ...patch.sanitation.filter },
            soakaway: { ...currentState.projectInfo.sanitation.soakaway, ...patch.sanitation.soakaway },
          }
        : currentState.projectInfo.sanitation,
    };

    const nextSheets = syncToSheets
      ? currentState.sheets.map((s) => ({
          ...s,
          stamp: {
            ...s.stamp,
            municipalityHeader: nextInfo.municipalityHeader,
            projectTitle: nextInfo.projectDescription,
            clientName: nextInfo.clientName,
            clientCpf: nextInfo.clientCpf,
            authorName: nextInfo.authorName,
            authorTitle: nextInfo.authorTitle,
            authorRegistry: nextInfo.authorRegistry,
            address: nextInfo.address,
            legalDeclaration: nextInfo.legalDeclaration,
            date: nextInfo.defaultDate || s.stamp.date,
          },
        }))
      : currentState.sheets;

    currentState = {
      ...currentState,
      projectInfo: nextInfo,
      sheets: nextSheets,
    };
    emitChange();
  },

  setSiteBoundaryDefaults: (patch: Partial<BIMState['defaults']['siteBoundary']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        siteBoundary: { ...currentState.defaults.siteBoundary, ...patch },
      },
    };
    emitChange();
  },

  setActiveSheetId: (sheetId: string) => {
    currentState = { ...currentState, activeSheetId: sheetId };
    emitChange();
  },

  addSheet: (sheet: Sheet) => {
    const nextState: BIMState = {
      ...currentState,
      sheets: [...currentState.sheets, sheet],
      activeSheetId: sheet.id,
    };
    currentState = withOpenedViewTab(nextState, 'sheet', sheet.id);
    emitChange();
  },

  updateSheet: (sheetId: string, patch: Partial<Sheet>) => {
    const nextSheets = currentState.sheets.map((s) => (s.id === sheetId ? { ...s, ...patch } : s));
    const nextTabs = currentState.openViewTabs.map((t) =>
      t.id === `sheet:${sheetId}` && patch.name ? { ...t, label: `Prancha: ${patch.name}` } : t
    );
    currentState = {
      ...currentState,
      sheets: nextSheets,
      openViewTabs: nextTabs,
    };
    emitChange();
  },

  removeSheet: (sheetId: string) => {
    if (currentState.sheets.length <= 1) return;
    const newSheets = currentState.sheets.filter((s) => s.id !== sheetId);
    const filteredTabs = currentState.openViewTabs.filter((t) => t.id !== `sheet:${sheetId}`);
    const nextBase: BIMState = {
      ...currentState,
      sheets: newSheets,
      activeSheetId: newSheets[0].id,
      openViewTabs: filteredTabs,
    };
    if (currentState.activeTabId === `sheet:${sheetId}` || filteredTabs.length === 0) {
      currentState = withOpenedViewTab(nextBase, 'plan', nextBase.activeLevelId);
    } else {
      currentState = nextBase;
    }
    emitChange();
  },

  addViewportToSheet: (sheetId: string, viewport: SheetViewport) => {
    currentState = {
      ...currentState,
      sheets: currentState.sheets.map((s) =>
        s.id === sheetId ? { ...s, viewports: [...s.viewports, viewport] } : s
      ),
    };
    emitChange();
  },

  updateViewport: (sheetId: string, viewportId: string, patch: Partial<SheetViewport>) => {
    currentState = {
      ...currentState,
      sheets: currentState.sheets.map((s) =>
        s.id === sheetId
          ? {
              ...s,
              viewports: s.viewports.map((v) => (v.id === viewportId ? { ...v, ...patch } : v)),
            }
          : s
      ),
    };
    emitChange();
  },

  removeViewport: (sheetId: string, viewportId: string) => {
    currentState = {
      ...currentState,
      sheets: currentState.sheets.map((s) =>
        s.id === sheetId
          ? { ...s, viewports: s.viewports.filter((v) => v.id !== viewportId) }
          : s
      ),
    };
    emitChange();
  },

  setActiveLevelId: (levelId: string) => {
    currentState = { ...currentState, activeLevelId: levelId };
    emitChange();
  },

  setUnderlayLevelId: (mode: string) => {
    currentState = { ...currentState, underlayLevelId: mode };
    emitChange();
  },

  toggleOpeningTags: () => {
    currentState = { ...currentState, showOpeningTags: !currentState.showOpeningTags };
    emitChange();
  },

  toggleOrtho: () => {
    currentState = {
      ...currentState,
      snapConfig: {
        ...currentState.snapConfig,
        orthoMode: !currentState.snapConfig.orthoMode,
      },
    };
    emitChange();
  },

  toggleGridSnap: () => {
    currentState = {
      ...currentState,
      snapConfig: {
        ...currentState.snapConfig,
        gridSnap: !currentState.snapConfig.gridSnap,
      },
    };
    emitChange();
  },

  toggleObjectSnap: () => {
    currentState = {
      ...currentState,
      snapConfig: {
        ...currentState.snapConfig,
        objectSnap: !currentState.snapConfig.objectSnap,
      },
    };
    emitChange();
  },

  togglePolar: () => {
    currentState = {
      ...currentState,
      snapConfig: {
        ...currentState.snapConfig,
        polarTracking: !currentState.snapConfig.polarTracking,
      },
    };
    emitChange();
  },

  setWallDefaults: (
    thickness: number,
    height: number,
    typeId?: string,
    extra?: { baseOffset?: number; topLevelId?: string | null; topOffset?: number }
  ) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        wall: {
          ...currentState.defaults.wall,
          thickness,
          height,
          typeId: typeId || currentState.defaults.wall.typeId,
          ...(extra ?? {}),
        },
      },
    };
    emitChange();
  },

  setDoorDefaults: (width: number, height: number, typeId?: string, category?: DoorCategory) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        door: {
          ...currentState.defaults.door,
          width,
          height,
          typeId: typeId || currentState.defaults.door.typeId,
          ...(category ? { category } : {}),
        },
      },
    };
    emitChange();
  },

  setWindowDefaults: (width: number, height: number, sillHeight: number, typeId?: string, category?: WindowCategory) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        window: {
          ...currentState.defaults.window,
          width,
          height,
          sillHeight,
          typeId: typeId || currentState.defaults.window.typeId,
          ...(category ? { category } : {}),
        },
      },
    };
    emitChange();
  },

  setFloorDefaults: (thickness: number, typeId?: string, extra?: { hatchPattern?: HatchPattern; hatchSpacing?: number }) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        floor: {
          ...currentState.defaults.floor,
          thickness,
          typeId: typeId || currentState.defaults.floor.typeId,
          ...(extra ?? {}),
        },
      },
    };
    emitChange();
  },

  setRoofDefaults: (
    pitch: number,
    overhang: number,
    typeId?: string,
    extra?: { roofStyle?: RoofStyle; slopeDirectionDeg?: number; baseOffset?: number }
  ) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        roof: {
          ...currentState.defaults.roof,
          pitch,
          overhang,
          typeId: typeId || currentState.defaults.roof.typeId,
          ...(extra ?? {}),
        },
      },
    };
    emitChange();
  },

  setColumnDefaults: (patch: Partial<BIMState['defaults']['column']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        column: { ...currentState.defaults.column, ...patch },
      },
    };
    emitChange();
  },

  setStairDefaults: (patch: Partial<BIMState['defaults']['stair']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        stair: { ...currentState.defaults.stair, ...patch },
      },
    };
    emitChange();
  },

  setRailingDefaults: (patch: Partial<BIMState['defaults']['railing']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        railing: { ...currentState.defaults.railing, ...patch },
      },
    };
    emitChange();
  },

  setBlockDefaults: (patch: Partial<BIMState['defaults']['block']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        block: { ...currentState.defaults.block, ...patch },
      },
    };
    emitChange();
  },

  setTextNoteDefaults: (patch: Partial<BIMState['defaults']['textNote']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        textNote: { ...currentState.defaults.textNote, ...patch },
      },
    };
    emitChange();
  },

  setDetailLineDefaults: (patch: Partial<BIMState['defaults']['detailLine']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        detailLine: { ...currentState.defaults.detailLine, ...patch },
      },
    };
    emitChange();
  },

  setFilledRegionDefaults: (patch: Partial<BIMState['defaults']['filledRegion']>) => {
    currentState = {
      ...currentState,
      defaults: {
        ...currentState.defaults,
        filledRegion: { ...currentState.defaults.filledRegion, ...patch },
      },
    };
    emitChange();
  },

  addColumnType: (type: ColumnTypeItem) => {
    currentState = {
      ...currentState,
      columnTypes: [...currentState.columnTypes, type],
    };
    emitChange();
  },

  addRailingType: (type: RailingTypeItem) => {
    currentState = {
      ...currentState,
      railingTypes: [...currentState.railingTypes, type],
    };
    emitChange();
  },

  addWallType: (type: WallTypeItem) => {
    currentState = {
      ...currentState,
      wallTypes: [...currentState.wallTypes, type],
    };
    emitChange();
  },

  addDoorType: (type: DoorTypeItem) => {
    currentState = {
      ...currentState,
      doorTypes: [...currentState.doorTypes, type],
    };
    emitChange();
  },

  addWindowType: (type: WindowTypeItem) => {
    currentState = {
      ...currentState,
      windowTypes: [...currentState.windowTypes, type],
    };
    emitChange();
  },

  addFloorType: (type: FloorTypeItem) => {
    currentState = {
      ...currentState,
      floorTypes: [...currentState.floorTypes, type],
    };
    emitChange();
  },

  addRoofType: (type: RoofTypeItem) => {
    currentState = {
      ...currentState,
      roofTypes: [...currentState.roofTypes, type],
    };
    emitChange();
  },

  addStairType: (type: StairTypeItem) => {
    currentState = {
      ...currentState,
      stairTypes: [...currentState.stairTypes, type],
    };
    emitChange();
  },

  // Atualizar propriedades de um ou vários elementos do mesmo tipo em lote (Batch Update atômico para Ctrl+Z)
  updateElements: (ids: string[], elementType: string, patch: any) => {
    if (ids.length === 0) return;
    const currentClone = structuredClone(currentState.elements);
    const idSet = new Set(ids);
    let updated = false;

    const mapList = <T extends { id: string }>(list: T[]): T[] =>
      list.map((item) => {
        if (idSet.has(item.id)) {
          updated = true;
          return { ...item, ...patch };
        }
        return item;
      });

    const nextWalls = elementType === 'wall' ? mapList(currentState.elements.walls) : currentState.elements.walls;
    const rawDimensions = elementType === 'dimension' ? mapList(currentState.elements.dimensions) : currentState.elements.dimensions;
    const syncedDimensions = elementType === 'wall' ? syncDimensionsWithWalls(rawDimensions, nextWalls) : rawDimensions;

    const newElements = {
      walls: nextWalls,
      doors: elementType === 'door' ? mapList(currentState.elements.doors) : currentState.elements.doors,
      windows: elementType === 'window' ? mapList(currentState.elements.windows) : currentState.elements.windows,
      floors: elementType === 'floor' ? mapList(currentState.elements.floors) : currentState.elements.floors,
      roofs: elementType === 'roof' ? mapList(currentState.elements.roofs) : currentState.elements.roofs,
      columns: elementType === 'column' ? mapList(currentState.elements.columns) : currentState.elements.columns,
      blocks: elementType === 'block' ? mapList(currentState.elements.blocks) : currentState.elements.blocks,
      stairs: elementType === 'stair' ? mapList(currentState.elements.stairs) : currentState.elements.stairs,
      railings: elementType === 'railing' ? mapList(currentState.elements.railings) : currentState.elements.railings,
      rooms: elementType === 'room' ? mapList(currentState.elements.rooms) : currentState.elements.rooms,
      roomSeparators: elementType === 'roomSeparator' ? mapList(currentState.elements.roomSeparators) : currentState.elements.roomSeparators,
      dimensions: syncedDimensions,
      spotElevations: elementType === 'spotElevation' ? mapList(currentState.elements.spotElevations) : currentState.elements.spotElevations,
      textNotes: elementType === 'textNote' ? mapList(currentState.elements.textNotes) : currentState.elements.textNotes,
      detailLines: elementType === 'detailLine' ? mapList(currentState.elements.detailLines) : currentState.elements.detailLines,
      filledRegions: elementType === 'filledRegion' ? mapList(currentState.elements.filledRegions) : currentState.elements.filledRegions,
      northArrows: elementType === 'northArrow' ? mapList(currentState.elements.northArrows) : currentState.elements.northArrows,
      siteBoundaries: elementType === 'siteBoundary' ? mapList(currentState.elements.siteBoundaries) : currentState.elements.siteBoundaries,
      sections: elementType === 'section' ? mapList(currentState.elements.sections) : currentState.elements.sections,
    };

    if (updated) {
      currentState = {
        ...currentState,
        elements: newElements,
        history: {
          past: [...currentState.history.past, currentClone],
          future: [],
        },
      };
      emitChange();
    }
  },

  // Atualizar propriedades de qualquer elemento existente
  updateElement: (id: string, elementType: string, patch: any) => {
    bimStore.updateElements([id], elementType, patch);
  },

  // Mover elementos selecionados em lote (Move / Drag com auto-healing de paredes conectadas; respeita pinned)
  moveElements: (ids: string[], delta: Point2D, disjoin: boolean = false) => {
    if (ids.length === 0 || (delta.x === 0 && delta.y === 0)) return;
    // Ignora elementos fixados (pinned === true)
    const pinnedIds = new Set<string>();
    const collectPinned = (arr: Array<{ id: string; pinned?: boolean }>) => {
      for (const it of arr) if (it.pinned) pinnedIds.add(it.id);
    };
    Object.values(currentState.elements).forEach((arr) => {
      if (Array.isArray(arr)) collectPinned(arr as Array<{ id: string; pinned?: boolean }>);
    });
    const movableIds = ids.filter((id) => !pinnedIds.has(id));
    if (movableIds.length === 0) return;

    const currentClone = structuredClone(currentState.elements);
    const idSet = new Set(movableIds);

    // Ajuste automático de paredes conectadas (L-joins, T-joins e conexões Pilar ↔ Parede) caso disjoin seja false
    const { adjustedWalls, updatedDoors: connDoors, updatedWindows: connWins } =
      getConnectedWallAdjustments(
        currentState.elements.walls,
        movableIds,
        delta,
        disjoin,
        currentState.elements.doors,
        currentState.elements.windows,
        currentState.elements.columns
      );

    const newWalls = currentState.elements.walls.map((w) => {
      if (idSet.has(w.id)) {
        return {
          ...w,
          start: { x: w.start.x + delta.x, y: w.start.y + delta.y },
          end: { x: w.end.x + delta.x, y: w.end.y + delta.y },
        };
      }
      if (adjustedWalls.has(w.id)) {
        const adj = adjustedWalls.get(w.id)!;
        return {
          ...w,
          start: adj.start ? { ...adj.start } : w.start,
          end: adj.end ? { ...adj.end } : w.end,
        };
      }
      return w;
    });

    const connDoorMap = new Map(connDoors.map((d) => [d.id, d]));
    const newDoors = currentState.elements.doors.map((d) => connDoorMap.get(d.id) || d);

    const connWinMap = new Map(connWins.map((w) => [w.id, w]));
    const newWindows = currentState.elements.windows.map((w) => connWinMap.get(w.id) || w);

    const newSeparators = currentState.elements.roomSeparators.map((s) => {
      if (idSet.has(s.id)) {
        return {
          ...s,
          start: { x: s.start.x + delta.x, y: s.start.y + delta.y },
          end: { x: s.end.x + delta.x, y: s.end.y + delta.y },
        };
      }
      return s;
    });

    const newFloors = currentState.elements.floors.map((fl) => {
      if (idSet.has(fl.id)) {
        return {
          ...fl,
          polygon: fl.polygon.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y })),
        };
      }
      return fl;
    });

    const newRoofs = currentState.elements.roofs.map((rf) => {
      if (idSet.has(rf.id)) {
        return {
          ...rf,
          polygon: rf.polygon.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y })),
        };
      }
      return rf;
    });

    const newColumns = currentState.elements.columns.map((col) => {
      if (idSet.has(col.id)) {
        return {
          ...col,
          position: { x: col.position.x + delta.x, y: col.position.y + delta.y },
        };
      }
      return col;
    });

    const newBlocks = currentState.elements.blocks.map((blk) =>
      idSet.has(blk.id)
        ? { ...blk, position: { x: blk.position.x + delta.x, y: blk.position.y + delta.y } }
        : blk
    );

    const newSpotElevations = currentState.elements.spotElevations.map((sp) =>
      idSet.has(sp.id)
        ? { ...sp, position: { x: sp.position.x + delta.x, y: sp.position.y + delta.y } }
        : sp
    );

    const newTextNotes = currentState.elements.textNotes.map((tn) =>
      idSet.has(tn.id)
        ? { ...tn, position: { x: tn.position.x + delta.x, y: tn.position.y + delta.y } }
        : tn
    );

    const newDetailLines = currentState.elements.detailLines.map((dl) =>
      idSet.has(dl.id)
        ? {
            ...dl,
            start: { x: dl.start.x + delta.x, y: dl.start.y + delta.y },
            end: { x: dl.end.x + delta.x, y: dl.end.y + delta.y },
          }
        : dl
    );

    const newFilledRegions = currentState.elements.filledRegions.map((fr) =>
      idSet.has(fr.id)
        ? { ...fr, polygon: fr.polygon.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y })) }
        : fr
    );

    const newNorthArrows = currentState.elements.northArrows.map((na) =>
      idSet.has(na.id)
        ? { ...na, position: { x: na.position.x + delta.x, y: na.position.y + delta.y } }
        : na
    );

    const newSiteBoundaries = currentState.elements.siteBoundaries.map((sb) =>
      idSet.has(sb.id)
        ? { ...sb, polygon: sb.polygon.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y })) }
        : sb
    );

    const newStairs = currentState.elements.stairs.map((st) => {
      if (idSet.has(st.id)) {
        return {
          ...st,
          start: { x: st.start.x + delta.x, y: st.start.y + delta.y },
          end: { x: st.end.x + delta.x, y: st.end.y + delta.y },
        };
      }
      return st;
    });

    const newRailings = currentState.elements.railings.map((rl) => {
      if (idSet.has(rl.id)) {
        return {
          ...rl,
          points: rl.points.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y })),
        };
      }
      return rl;
    });

    const newRooms = currentState.elements.rooms.map((rm) => {
      if (idSet.has(rm.id)) {
        return {
          ...rm,
          polygon: rm.polygon.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y })),
        };
      }
      return rm;
    });

    const newDimensions = currentState.elements.dimensions.map((dim) => {
      if (idSet.has(dim.id)) {
        return {
          ...dim,
          start: { x: dim.start.x + delta.x, y: dim.start.y + delta.y },
          end: { x: dim.end.x + delta.x, y: dim.end.y + delta.y },
        };
      }
      return dim;
    });

    const newSections = currentState.elements.sections.map((sec) => {
      if (idSet.has(sec.id)) {
        return {
          ...sec,
          start: { x: sec.start.x + delta.x, y: sec.start.y + delta.y },
          end: { x: sec.end.x + delta.x, y: sec.end.y + delta.y },
        };
      }
      return sec;
    });

    const syncedDimensions = syncDimensionsWithWalls(newDimensions, newWalls);

    currentState = {
      ...currentState,
      elements: {
        ...currentState.elements,
        walls: newWalls,
        doors: newDoors,
        windows: newWindows,
        roomSeparators: newSeparators,
        floors: newFloors,
        roofs: newRoofs,
        columns: newColumns,
        blocks: newBlocks,
        stairs: newStairs,
        railings: newRailings,
        rooms: newRooms,
        dimensions: syncedDimensions,
        spotElevations: newSpotElevations,
        textNotes: newTextNotes,
        detailLines: newDetailLines,
        filledRegions: newFilledRegions,
        northArrows: newNorthArrows,
        siteBoundaries: newSiteBoundaries,
        sections: newSections,
      },
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Esticar extremidade de parede por grip com bloqueio ao atingir esquadrias e fixação de mundo
  updateWallEndpoint: (wallId: string, endpoint: 'start' | 'end', newPos: Point2D) => {
    const currentClone = structuredClone(currentState.elements);
    const wall = currentState.elements.walls.find((w) => w.id === wallId);
    if (!wall) return;

    const { newWall, updatedDoors, updatedWindows } = calculateStretchedWall(
      wall,
      endpoint,
      newPos,
      currentState.elements.doors,
      currentState.elements.windows
    );

    const newWalls = currentState.elements.walls.map((w) => (w.id === wallId ? newWall : w));

    const updatedDoorMap = new Map(updatedDoors.map((d) => [d.id, d]));
    const newDoors = currentState.elements.doors.map((d) => updatedDoorMap.get(d.id) || d);

    const updatedWinMap = new Map(updatedWindows.map((w) => [w.id, w]));
    const newWindows = currentState.elements.windows.map((w) => updatedWinMap.get(w.id) || w);

    const syncedDimensions = syncDimensionsWithWalls(currentState.elements.dimensions, newWalls);

    currentState = {
      ...currentState,
      elements: {
        ...currentState.elements,
        walls: newWalls,
        doors: newDoors,
        windows: newWindows,
        dimensions: syncedDimensions,
      },
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Deslizar porta ou janela na parede hospedeira (ou re-hospedar se arrastar sobre outra parede do mesmo nível)
  slideDoorOrWindow: (id: string, type: 'door' | 'window', targetPoint: Point2D) => {
    const currentClone = structuredClone(currentState.elements);
    if (type === 'door') {
      const door = currentState.elements.doors.find((d) => d.id === id);
      if (!door || door.pinned) return;
      const target = resolveApertureSlideTarget(door, targetPoint, currentState.elements.walls);
      if (!target) return;
      const newDoors = currentState.elements.doors.map((d) =>
        d.id === id ? { ...d, wallId: target.wall.id, offsetRatio: target.offsetRatio } : d
      );
      currentState = {
        ...currentState,
        elements: { ...currentState.elements, doors: newDoors },
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
    } else {
      const win = currentState.elements.windows.find((w) => w.id === id);
      if (!win || win.pinned) return;
      const target = resolveApertureSlideTarget(win, targetPoint, currentState.elements.walls);
      if (!target) return;
      const newWins = currentState.elements.windows.map((w) =>
        w.id === id ? { ...w, wallId: target.wall.id, offsetRatio: target.offsetRatio } : w
      );
      currentState = {
        ...currentState,
        elements: { ...currentState.elements, windows: newWins },
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
    }
  },

  // Remover múltiplos elementos em lote com histórico atômico e exclusão automática de cotas associadas (Revit; respeita pinned)
  removeElements: (ids: string[]) => {
    if (ids.length === 0) return;
    const pinnedIds = new Set<string>();
    Object.values(currentState.elements).forEach((arr) => {
      if (Array.isArray(arr)) {
        for (const it of arr as Array<{ id: string; pinned?: boolean }>) {
          if (it.pinned) pinnedIds.add(it.id);
        }
      }
    });
    const removableIds = ids.filter((id) => !pinnedIds.has(id));
    if (removableIds.length === 0) return;

    const currentClone = structuredClone(currentState.elements);
    const idSet = new Set(removableIds);
    const filterList = <T extends { id: string }>(list: T[]): T[] =>
      list.filter((item) => !idSet.has(item.id));

    const nextWalls = filterList(currentState.elements.walls);
    const remainingWallIds = new Set(nextWalls.map((w) => w.id));
    const nextDoors = filterList(currentState.elements.doors).filter((d) =>
      remainingWallIds.has(d.wallId)
    );
    const nextWindows = filterList(currentState.elements.windows).filter((w) =>
      remainingWallIds.has(w.wallId)
    );
    const rawDimensions = filterList(currentState.elements.dimensions);
    const syncedDimensions = syncDimensionsWithWalls(rawDimensions, nextWalls);
    const nextSections = filterList(currentState.elements.sections);
    const remainingSectionIds = new Set(nextSections.map((s) => s.id));

    const filteredTabs = currentState.openViewTabs.filter(
      (t) => t.type !== 'section' || !t.targetId || remainingSectionIds.has(t.targetId)
    );
    const nextActiveSectionId =
      currentState.activeSectionId && remainingSectionIds.has(currentState.activeSectionId)
        ? currentState.activeSectionId
        : nextSections[0]?.id ?? null;

    const nextBase: BIMState = {
      ...currentState,
      activeSectionId: nextActiveSectionId,
      openViewTabs: filteredTabs,
      selectedElementIds: currentState.selectedElementIds.filter((selId) => !idSet.has(selId)),
      elements: {
        walls: nextWalls,
        doors: nextDoors,
        windows: nextWindows,
        floors: filterList(currentState.elements.floors),
        roofs: filterList(currentState.elements.roofs),
        columns: filterList(currentState.elements.columns),
        blocks: filterList(currentState.elements.blocks),
        stairs: filterList(currentState.elements.stairs),
        railings: filterList(currentState.elements.railings),
        rooms: filterList(currentState.elements.rooms),
        roomSeparators: filterList(currentState.elements.roomSeparators),
        dimensions: syncedDimensions,
        spotElevations: filterList(currentState.elements.spotElevations),
        textNotes: filterList(currentState.elements.textNotes),
        detailLines: filterList(currentState.elements.detailLines),
        filledRegions: filterList(currentState.elements.filledRegions),
        northArrows: filterList(currentState.elements.northArrows),
        siteBoundaries: filterList(currentState.elements.siteBoundaries),
        sections: nextSections,
      },
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };

    const activeTabStillExists = filteredTabs.some((t) => t.id === currentState.activeTabId);
    if (!activeTabStillExists || filteredTabs.length === 0) {
      currentState = withOpenedViewTab(nextBase, 'plan', nextBase.activeLevelId);
    } else {
      currentState = nextBase;
    }
    emitChange();
  },

  // Remover elemento pelo ID com histórico de desfazer
  removeElement: (id: string) => {
    bimStore.removeElements([id]);
  },

  // === FASE 9A: ABA MODIFICAR (COPIAR, ROTACIONAR, ESPELHAR, PIN, CLIPBOARD, CRIAR SIMILAR, VISIBILIDADE POR VISTA) ===

  // Copiar elementos selecionados aplicando deslocamento (delta) e opcionalmente para outro pavimento
  copyElements: (ids: string[], delta: Point2D, targetLevelId?: string): string[] => {
    if (ids.length === 0) return [];
    const currentClone = structuredClone(currentState.elements);
    const idSet = new Set(ids);
    const wallIdMap = new Map<string, string>();
    const newIds: string[] = [];
    let seq = 0;
    const makeId = (prefix: string) => `${prefix}-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 5)}`;

    // 1. Clona paredes selecionadas primeiro para mapear wallId de portas/janelas hospedadas
    const clonedWalls: WallElement[] = [];
    currentState.elements.walls.forEach((w) => {
      if (!idSet.has(w.id)) return;
      const newId = makeId('wall');
      wallIdMap.set(w.id, newId);
      const c = translateElement(cloneElementWithNewId(w, newId, wallIdMap, targetLevelId), delta.x, delta.y);
      clonedWalls.push(c);
      newIds.push(newId);
    });

    // 2. Clona portas e janelas que estejam selecionadas OU hospedadas em paredes copiadas
    const clonedDoors: DoorElement[] = [];
    currentState.elements.doors.forEach((d) => {
      if (!wallIdMap.has(d.wallId)) return;
      const newId = makeId('door');
      const c = cloneElementWithNewId(d, newId, wallIdMap, targetLevelId);
      clonedDoors.push(c);
      newIds.push(newId);
    });

    const clonedWindows: WindowElement[] = [];
    currentState.elements.windows.forEach((w) => {
      if (!wallIdMap.has(w.wallId)) return;
      const newId = makeId('win');
      const c = cloneElementWithNewId(w, newId, wallIdMap, targetLevelId);
      clonedWindows.push(c);
      newIds.push(newId);
    });

    const cloneList = <T extends BIMElement>(list: T[], prefix: string): T[] => {
      const added: T[] = [];
      list.forEach((item) => {
        if (!idSet.has(item.id)) return;
        const newId = makeId(prefix);
        const c = translateElement(cloneElementWithNewId(item, newId, wallIdMap, targetLevelId), delta.x, delta.y);
        added.push(c);
        newIds.push(newId);
      });
      return added;
    };

    const nextElements = {
      ...currentState.elements,
      walls: [...currentState.elements.walls, ...clonedWalls],
      doors: [...currentState.elements.doors, ...clonedDoors],
      windows: [...currentState.elements.windows, ...clonedWindows],
      floors: [...currentState.elements.floors, ...cloneList(currentState.elements.floors, 'floor')],
      roofs: [...currentState.elements.roofs, ...cloneList(currentState.elements.roofs, 'roof')],
      columns: [...currentState.elements.columns, ...cloneList(currentState.elements.columns, 'col')],
      blocks: [...currentState.elements.blocks, ...cloneList(currentState.elements.blocks, 'blk')],
      stairs: [...currentState.elements.stairs, ...cloneList(currentState.elements.stairs, 'stair')],
      railings: [...currentState.elements.railings, ...cloneList(currentState.elements.railings, 'rail')],
      rooms: [...currentState.elements.rooms, ...cloneList(currentState.elements.rooms, 'room')],
      roomSeparators: [...currentState.elements.roomSeparators, ...cloneList(currentState.elements.roomSeparators, 'sep')],
      dimensions: [...currentState.elements.dimensions, ...cloneList(currentState.elements.dimensions, 'dim')],
      spotElevations: [...currentState.elements.spotElevations, ...cloneList(currentState.elements.spotElevations, 'spot')],
      textNotes: [...currentState.elements.textNotes, ...cloneList(currentState.elements.textNotes, 'txt')],
      detailLines: [...currentState.elements.detailLines, ...cloneList(currentState.elements.detailLines, 'dl')],
      filledRegions: [...currentState.elements.filledRegions, ...cloneList(currentState.elements.filledRegions, 'fr')],
      northArrows: [...currentState.elements.northArrows, ...cloneList(currentState.elements.northArrows, 'na')],
      siteBoundaries: [...currentState.elements.siteBoundaries, ...cloneList(currentState.elements.siteBoundaries, 'site')],
      sections: [...currentState.elements.sections, ...cloneList(currentState.elements.sections, 'sec')],
    };

    if (newIds.length === 0) return [];
    currentState = {
      ...currentState,
      selectedElementIds: newIds,
      elements: nextElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
    return newIds;
  },

  // Rotacionar elementos selecionados em torno de um pivô (respeita pinned)
  rotateElements: (ids: string[], pivot: Point2D, angleRad: number) => {
    if (ids.length === 0 || Math.abs(angleRad) < 1e-5) return;
    const idSet = new Set(ids);
    const currentClone = structuredClone(currentState.elements);
    let changed = false;

    const mapRot = <T extends BIMElement>(list: T[]): T[] =>
      list.map((item) => {
        if (!idSet.has(item.id) || (item as any).pinned) return item;
        changed = true;
        return rotateElement(item, pivot, angleRad);
      });

    const nextWalls = mapRot(currentState.elements.walls);
    const rawDims = mapRot(currentState.elements.dimensions);
    const nextElements = {
      ...currentState.elements,
      walls: nextWalls,
      floors: mapRot(currentState.elements.floors),
      roofs: mapRot(currentState.elements.roofs),
      columns: mapRot(currentState.elements.columns),
      blocks: mapRot(currentState.elements.blocks),
      stairs: mapRot(currentState.elements.stairs),
      railings: mapRot(currentState.elements.railings),
      rooms: mapRot(currentState.elements.rooms),
      roomSeparators: mapRot(currentState.elements.roomSeparators),
      dimensions: syncDimensionsWithWalls(rawDims, nextWalls),
      spotElevations: mapRot(currentState.elements.spotElevations),
      textNotes: mapRot(currentState.elements.textNotes),
      detailLines: mapRot(currentState.elements.detailLines),
      filledRegions: mapRot(currentState.elements.filledRegions),
      northArrows: mapRot(currentState.elements.northArrows),
      siteBoundaries: mapRot(currentState.elements.siteBoundaries),
      sections: mapRot(currentState.elements.sections),
    };

    if (!changed) return;
    currentState = {
      ...currentState,
      elements: nextElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Espelhar elementos selecionados por eixo (keepOriginal = true cria cópia espelhada; false move no lugar)
  mirrorElements: (ids: string[], axisP1: Point2D, axisP2: Point2D, keepOriginal: boolean = true): string[] => {
    if (ids.length === 0) return [];
    if (Math.hypot(axisP2.x - axisP1.x, axisP2.y - axisP1.y) < 1e-4) return [];
    const idSet = new Set(ids);
    const currentClone = structuredClone(currentState.elements);

    if (!keepOriginal) {
      let changed = false;
      const mirroredWallIds = new Set<string>();
      const nextWalls = currentState.elements.walls.map((w) => {
        if (!idSet.has(w.id) || w.pinned) return w;
        changed = true;
        mirroredWallIds.add(w.id);
        return mirrorElement(w, axisP1, axisP2);
      });
      const nextDoors = currentState.elements.doors.map((d) => {
        if (d.pinned) return d;
        if (idSet.has(d.id) || mirroredWallIds.has(d.wallId)) {
          changed = true;
          return mirrorElement(d, axisP1, axisP2);
        }
        return d;
      });
      const mapMir = <T extends BIMElement>(list: T[]): T[] =>
        list.map((item) => {
          if (!idSet.has(item.id) || (item as any).pinned) return item;
          changed = true;
          return mirrorElement(item, axisP1, axisP2);
        });
      const rawDims = mapMir(currentState.elements.dimensions);
      const nextElements = {
        ...currentState.elements,
        walls: nextWalls,
        doors: nextDoors,
        floors: mapMir(currentState.elements.floors),
        roofs: mapMir(currentState.elements.roofs),
        columns: mapMir(currentState.elements.columns),
        blocks: mapMir(currentState.elements.blocks),
        stairs: mapMir(currentState.elements.stairs),
        railings: mapMir(currentState.elements.railings),
        rooms: mapMir(currentState.elements.rooms),
        roomSeparators: mapMir(currentState.elements.roomSeparators),
        dimensions: syncDimensionsWithWalls(rawDims, nextWalls),
        spotElevations: mapMir(currentState.elements.spotElevations),
        textNotes: mapMir(currentState.elements.textNotes),
        detailLines: mapMir(currentState.elements.detailLines),
        filledRegions: mapMir(currentState.elements.filledRegions),
        northArrows: mapMir(currentState.elements.northArrows),
        siteBoundaries: mapMir(currentState.elements.siteBoundaries),
        sections: mapMir(currentState.elements.sections),
      };
      if (!changed) return [];
      currentState = {
        ...currentState,
        elements: nextElements,
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
      return ids;
    }

    // Modo Copiar Espelhado (padrão Revit)
    const wallIdMap = new Map<string, string>();
    const newIds: string[] = [];
    let seq = 0;
    const makeId = (prefix: string) => `${prefix}-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 5)}`;

    const clonedWalls: WallElement[] = [];
    currentState.elements.walls.forEach((w) => {
      if (!idSet.has(w.id)) return;
      const newId = makeId('wall');
      wallIdMap.set(w.id, newId);
      clonedWalls.push(mirrorElement(cloneElementWithNewId(w, newId, wallIdMap), axisP1, axisP2));
      newIds.push(newId);
    });

    const clonedDoors: DoorElement[] = [];
    currentState.elements.doors.forEach((d) => {
      if (!wallIdMap.has(d.wallId)) return;
      const newId = makeId('door');
      clonedDoors.push(mirrorElement(cloneElementWithNewId(d, newId, wallIdMap), axisP1, axisP2));
      newIds.push(newId);
    });

    const clonedWindows: WindowElement[] = [];
    currentState.elements.windows.forEach((w) => {
      if (!wallIdMap.has(w.wallId)) return;
      const newId = makeId('win');
      clonedWindows.push(mirrorElement(cloneElementWithNewId(w, newId, wallIdMap), axisP1, axisP2));
      newIds.push(newId);
    });

    const cloneMir = <T extends BIMElement>(list: T[], prefix: string): T[] => {
      const added: T[] = [];
      list.forEach((item) => {
        if (!idSet.has(item.id)) return;
        const newId = makeId(prefix);
        added.push(mirrorElement(cloneElementWithNewId(item, newId, wallIdMap), axisP1, axisP2));
        newIds.push(newId);
      });
      return added;
    };

    const nextElements = {
      ...currentState.elements,
      walls: [...currentState.elements.walls, ...clonedWalls],
      doors: [...currentState.elements.doors, ...clonedDoors],
      windows: [...currentState.elements.windows, ...clonedWindows],
      floors: [...currentState.elements.floors, ...cloneMir(currentState.elements.floors, 'floor')],
      roofs: [...currentState.elements.roofs, ...cloneMir(currentState.elements.roofs, 'roof')],
      columns: [...currentState.elements.columns, ...cloneMir(currentState.elements.columns, 'col')],
      blocks: [...currentState.elements.blocks, ...cloneMir(currentState.elements.blocks, 'blk')],
      stairs: [...currentState.elements.stairs, ...cloneMir(currentState.elements.stairs, 'stair')],
      railings: [...currentState.elements.railings, ...cloneMir(currentState.elements.railings, 'rail')],
      rooms: [...currentState.elements.rooms, ...cloneMir(currentState.elements.rooms, 'room')],
      roomSeparators: [...currentState.elements.roomSeparators, ...cloneMir(currentState.elements.roomSeparators, 'sep')],
      dimensions: [...currentState.elements.dimensions, ...cloneMir(currentState.elements.dimensions, 'dim')],
      spotElevations: [...currentState.elements.spotElevations, ...cloneMir(currentState.elements.spotElevations, 'spot')],
      textNotes: [...currentState.elements.textNotes, ...cloneMir(currentState.elements.textNotes, 'txt')],
      detailLines: [...currentState.elements.detailLines, ...cloneMir(currentState.elements.detailLines, 'dl')],
      filledRegions: [...currentState.elements.filledRegions, ...cloneMir(currentState.elements.filledRegions, 'fr')],
      northArrows: [...currentState.elements.northArrows, ...cloneMir(currentState.elements.northArrows, 'na')],
      siteBoundaries: [...currentState.elements.siteBoundaries, ...cloneMir(currentState.elements.siteBoundaries, 'site')],
      sections: [...currentState.elements.sections, ...cloneMir(currentState.elements.sections, 'sec')],
    };

    if (newIds.length === 0) return [];
    currentState = {
      ...currentState,
      selectedElementIds: newIds,
      elements: nextElements,
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
    return newIds;
  },

  // Área de Transferência (Ctrl+C / Ctrl+X / Ctrl+V / Colar Alinhado a Outro Pavimento)
  copyToClipboard: (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const collected: BIMElement[] = [];
    const selectedWallIds = new Set<string>();
    currentState.elements.walls.forEach((w) => {
      if (idSet.has(w.id)) {
        collected.push(structuredClone(w));
        selectedWallIds.add(w.id);
      }
    });
    currentState.elements.doors.forEach((d) => {
      if (selectedWallIds.has(d.wallId)) collected.push(structuredClone(d));
    });
    currentState.elements.windows.forEach((w) => {
      if (selectedWallIds.has(w.wallId)) collected.push(structuredClone(w));
    });
    const addFrom = (arr: BIMElement[]) => {
      arr.forEach((it) => {
        if (idSet.has(it.id)) collected.push(structuredClone(it));
      });
    };
    addFrom(currentState.elements.floors);
    addFrom(currentState.elements.roofs);
    addFrom(currentState.elements.columns);
    addFrom(currentState.elements.blocks);
    addFrom(currentState.elements.stairs);
    addFrom(currentState.elements.railings);
    addFrom(currentState.elements.rooms);
    addFrom(currentState.elements.roomSeparators);
    addFrom(currentState.elements.dimensions);
    addFrom(currentState.elements.spotElevations);
    addFrom(currentState.elements.textNotes);
    addFrom(currentState.elements.detailLines);
    addFrom(currentState.elements.filledRegions);
    addFrom(currentState.elements.northArrows);
    addFrom(currentState.elements.siteBoundaries);
    addFrom(currentState.elements.sections);

    if (collected.length === 0) return;
    const anchor = computeElementsCentroid(ids, currentState.elements) || { x: 0, y: 0 };
    currentState = {
      ...currentState,
      clipboard: {
        elements: collected,
        anchor,
        sourceLevelId: currentState.activeLevelId,
      },
    };
    emitChange();
  },

  cutToClipboard: (ids: string[]) => {
    if (ids.length === 0) return;
    bimStore.copyToClipboard(ids);
    bimStore.removeElements(ids);
  },

  pasteFromClipboard: (targetPoint?: Point2D, targetLevelId?: string): string[] => {
    const clip = currentState.clipboard;
    if (!clip || clip.elements.length === 0) return [];
    const currentClone = structuredClone(currentState.elements);
    const resolvedLevelId = targetLevelId || currentState.activeLevelId;
    const dx = targetPoint ? targetPoint.x - clip.anchor.x : targetLevelId ? 0 : 0.6;
    const dy = targetPoint ? targetPoint.y - clip.anchor.y : targetLevelId ? 0 : -0.6;

    const wallIdMap = new Map<string, string>();
    const newIds: string[] = [];
    let seq = 0;
    const makeId = (prefix: string) => `${prefix}-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 5)}`;

    const nextElements = structuredClone(currentState.elements);

    // 1. Paredes primeiro para mapear wallId
    clip.elements
      .filter((el): el is WallElement => el.type === 'wall')
      .forEach((w) => {
        const newId = makeId('wall');
        wallIdMap.set(w.id, newId);
        nextElements.walls.push(
          translateElement(cloneElementWithNewId(w, newId, wallIdMap, resolvedLevelId), dx, dy)
        );
        newIds.push(newId);
      });

    // 2. Demais elementos
    clip.elements
      .filter((el) => el.type !== 'wall')
      .forEach((el) => {
        if ((el.type === 'door' || el.type === 'window') && !wallIdMap.has(el.wallId)) return;
        const newId = makeId(el.type);
        const cloned = translateElement(cloneElementWithNewId(el, newId, wallIdMap, resolvedLevelId), dx, dy);
        newIds.push(newId);
        switch (cloned.type) {
          case 'door': nextElements.doors.push(cloned); break;
          case 'window': nextElements.windows.push(cloned); break;
          case 'floor': nextElements.floors.push(cloned); break;
          case 'roof': nextElements.roofs.push(cloned); break;
          case 'column': nextElements.columns.push(cloned); break;
          case 'block': nextElements.blocks.push(cloned); break;
          case 'stair': nextElements.stairs.push(cloned); break;
          case 'railing': nextElements.railings.push(cloned); break;
          case 'room': nextElements.rooms.push(cloned); break;
          case 'roomSeparator': nextElements.roomSeparators.push(cloned); break;
          case 'dimension': nextElements.dimensions.push(cloned); break;
          case 'spotElevation': nextElements.spotElevations.push(cloned); break;
          case 'textNote': nextElements.textNotes.push(cloned); break;
          case 'detailLine': nextElements.detailLines.push(cloned); break;
          case 'filledRegion': nextElements.filledRegions.push(cloned); break;
          case 'northArrow': nextElements.northArrows.push(cloned); break;
          case 'siteBoundary': nextElements.siteBoundaries.push(cloned); break;
          case 'section': nextElements.sections.push(cloned); break;
        }
      });

    if (newIds.length === 0) return [];
    currentState = {
      ...currentState,
      selectedElementIds: newIds,
      elements: nextElements,
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
    return newIds;
  },

  pasteAlignedToLevel: (targetLevelId: string): string[] => {
    return bimStore.pasteFromClipboard(undefined, targetLevelId);
  },

  // Fixar / Desafixar elementos (Pin / Unpin estilo Revit)
  togglePinElements: (ids: string[], forcePinned?: boolean) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const currentClone = structuredClone(currentState.elements);

    // Se forcePinned não informado, fixa se houver pelo menos 1 não-fixado; senão desafixa todos
    let anyUnpinned = false;
    Object.values(currentState.elements).forEach((arr) => {
      if (Array.isArray(arr)) {
        for (const it of arr as Array<{ id: string; pinned?: boolean }>) {
          if (idSet.has(it.id) && !it.pinned) anyUnpinned = true;
        }
      }
    });
    const nextPinned = forcePinned !== undefined ? forcePinned : anyUnpinned;

    const mapPin = <T extends { id: string; pinned?: boolean }>(arr: T[]): T[] =>
      arr.map((it) => (idSet.has(it.id) ? { ...it, pinned: nextPinned } : it));

    currentState = {
      ...currentState,
      elements: {
        walls: mapPin(currentState.elements.walls),
        doors: mapPin(currentState.elements.doors),
        windows: mapPin(currentState.elements.windows),
        floors: mapPin(currentState.elements.floors),
        roofs: mapPin(currentState.elements.roofs),
        columns: mapPin(currentState.elements.columns),
        blocks: mapPin(currentState.elements.blocks),
        stairs: mapPin(currentState.elements.stairs),
        railings: mapPin(currentState.elements.railings),
        rooms: mapPin(currentState.elements.rooms),
        roomSeparators: mapPin(currentState.elements.roomSeparators),
        dimensions: mapPin(currentState.elements.dimensions),
        spotElevations: mapPin(currentState.elements.spotElevations),
        textNotes: mapPin(currentState.elements.textNotes),
        detailLines: mapPin(currentState.elements.detailLines),
        filledRegions: mapPin(currentState.elements.filledRegions),
        northArrows: mapPin(currentState.elements.northArrows),
        siteBoundaries: mapPin(currentState.elements.siteBoundaries),
        sections: mapPin(currentState.elements.sections),
      },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Criar Similar (CS — estilo Revit: copia propriedades do elemento para defaults e ativa sua ferramenta)
  createSimilar: (elementId: string) => {
    const el = Object.values(currentState.elements)
      .flat()
      .find((item: any) => item.id === elementId) as BIMElement | undefined;
    if (!el) return;

    const nextDefaults = structuredClone(currentState.defaults);
    let nextTool: ToolType = 'select';

    switch (el.type) {
      case 'wall':
        nextDefaults.wall = {
          ...nextDefaults.wall,
          thickness: el.thickness,
          height: el.height,
          baseOffset: el.baseOffset ?? 0,
          topLevelId: el.topLevelId ?? null,
          topOffset: el.topOffset ?? 0,
        };
        nextTool = 'wall';
        break;
      case 'door':
        nextDefaults.door = {
          ...nextDefaults.door,
          width: el.width,
          height: el.height,
          category: el.category || 'Giro',
        };
        nextTool = 'door';
        break;
      case 'window':
        nextDefaults.window = {
          ...nextDefaults.window,
          width: el.width,
          height: el.height,
          sillHeight: el.sillHeight,
          category: el.category || 'Correr',
        };
        nextTool = 'window';
        break;
      case 'floor':
        nextDefaults.floor = {
          ...nextDefaults.floor,
          thickness: el.thickness,
          hatchPattern: el.hatchPattern || 'none',
          hatchSpacing: el.hatchSpacing || 0.45,
          surfaceKind: el.surfaceKind || 'indoor',
        };
        nextTool = 'floor';
        break;
      case 'roof':
        nextDefaults.roof = {
          ...nextDefaults.roof,
          pitch: el.pitch,
          overhang: el.overhang,
          roofStyle: el.roofStyle || 'hip',
          slopeDirectionDeg: el.slopeDirectionDeg ?? 0,
          baseOffset: el.baseOffset,
        };
        nextTool = 'roof';
        break;
      case 'column':
        nextDefaults.column = {
          ...nextDefaults.column,
          shape: el.shape,
          width: el.width,
          depth: el.depth,
          height: el.height,
          baseOffset: el.baseOffset ?? 0,
          topLevelId: el.topLevelId ?? null,
          topOffset: el.topOffset ?? 0,
        };
        nextTool = 'column';
        break;
      case 'block':
        nextDefaults.block = { blockType: el.blockType, rotation: el.rotation || 0 };
        nextTool = 'block';
        break;
      case 'stair':
        nextDefaults.stair = {
          ...nextDefaults.stair,
          width: el.width,
          riserHeight: el.riserHeight,
          treadDepth: el.treadDepth,
          layout: el.layout || 'straight',
          turnDirection: el.turnDirection || 'right',
          hasRailing: el.hasRailing !== false,
        };
        nextTool = 'stair';
        break;
      case 'railing':
        nextDefaults.railing = {
          ...nextDefaults.railing,
          height: el.height,
          style: el.style,
          postSpacing: el.postSpacing,
          thickness: el.thickness || 0.1,
          baseOffset: el.baseOffset ?? 0,
        };
        nextTool = 'railing';
        break;
      case 'room': nextTool = 'room'; break;
      case 'roomSeparator': nextTool = 'roomSeparator'; break;
      case 'dimension': nextTool = 'dimension'; break;
      case 'spotElevation': nextTool = 'spotElevation'; break;
      case 'textNote':
        nextDefaults.textNote = { text: el.text, fontSize: el.fontSize, color: el.color || '#f8fafc' };
        nextTool = 'textNote';
        break;
      case 'detailLine':
        nextDefaults.detailLine = {
          lineStyle: el.lineStyle,
          color: el.color || '#94a3b8',
          lineWidth: el.lineWidth || 1.5,
        };
        nextTool = 'detailLine';
        break;
      case 'filledRegion':
        nextDefaults.filledRegion = {
          pattern: el.pattern,
          spacing: el.spacing,
          color: el.color || '#38bdf8',
          surfaceKind: el.surfaceKind || 'indoor',
        };
        nextTool = 'filledRegion';
        break;
      case 'northArrow': nextTool = 'northArrow'; break;
      case 'siteBoundary': nextTool = 'siteBoundary'; break;
      case 'section': nextTool = 'section'; break;
    }

    currentState = {
      ...currentState,
      defaults: nextDefaults,
      activeTool: nextTool,
      selectedElementIds: [],
    };
    emitChange();
  },

  // =========================================================================
  // MODO CROQUI (EDITAR PERÍMETRO / CAMINHO — ESTILO AUTODESK REVIT)
  // =========================================================================
  startSketchEdit: (elementId: string): boolean => {
    const els = currentState.elements;
    let kind: SketchTargetKind | null = null;
    let label = '';
    let pts: Point2D[] = [];
    let closed = true;

    const fl = els.floors.find((f) => f.id === elementId);
    if (fl && !fl.pinned) {
      kind = 'floor';
      label = fl.typeName || 'Piso / Laje';
      pts = fl.polygon.map((p) => ({ ...p }));
      closed = true;
    }
    const rf = !kind ? els.roofs.find((r) => r.id === elementId) : undefined;
    if (rf && !rf.pinned) {
      kind = 'roof';
      label = rf.typeName || 'Telhado';
      pts = rf.polygon.map((p) => ({ ...p }));
      closed = true;
    }
    const rm = !kind ? els.rooms.find((r) => r.id === elementId) : undefined;
    if (rm && !rm.pinned) {
      kind = 'room';
      label = `Ambiente: ${rm.name}`;
      pts = rm.polygon.map((p) => ({ ...p }));
      closed = true;
    }
    const fr = !kind ? els.filledRegions.find((f) => f.id === elementId) : undefined;
    if (fr && !fr.pinned) {
      kind = 'filledRegion';
      label = 'Região Preenchida / Hachura';
      pts = fr.polygon.map((p) => ({ ...p }));
      closed = true;
    }
    const sb = !kind ? els.siteBoundaries.find((s) => s.id === elementId) : undefined;
    if (sb && !sb.pinned) {
      kind = 'siteBoundary';
      label = sb.lotNumber ? `Terreno (${sb.lotNumber})` : 'Perímetro do Terreno / Lote';
      pts = sb.polygon.map((p) => ({ ...p }));
      closed = true;
    }
    const rl = !kind ? els.railings.find((r) => r.id === elementId) : undefined;
    if (rl && !rl.pinned) {
      kind = 'railing';
      label = rl.typeName || 'Guarda-Corpo';
      pts = rl.points.map((p) => ({ ...p }));
      closed = false;
    }

    if (!kind || pts.length < (closed ? 3 : 2)) return false;

    currentState = {
      ...currentState,
      activeTool: 'select',
      selectedElementIds: [elementId],
      sketchEdit: {
        elementId,
        elementKind: kind,
        elementLabel: label,
        points: pts,
        closed,
        redrawMode: false,
        selectedVertexIndex: null,
      },
    };
    emitChange();
    return true;
  },

  updateSketchPoints: (points: Point2D[], selectedVertexIndex?: number | null) => {
    if (!currentState.sketchEdit) return;
    currentState = {
      ...currentState,
      sketchEdit: {
        ...currentState.sketchEdit,
        points: points.map((p) => ({ ...p })),
        selectedVertexIndex:
          selectedVertexIndex !== undefined ? selectedVertexIndex : currentState.sketchEdit.selectedVertexIndex,
      },
    };
    emitChange();
  },

  setSketchRedrawMode: (redrawMode: boolean) => {
    if (!currentState.sketchEdit) return;
    currentState = {
      ...currentState,
      sketchEdit: {
        ...currentState.sketchEdit,
        redrawMode,
        points: redrawMode ? [] : currentState.sketchEdit.points,
        selectedVertexIndex: null,
      },
    };
    emitChange();
  },

  setSketchSelectedVertex: (vertexIndex: number | null) => {
    if (!currentState.sketchEdit) return;
    currentState = {
      ...currentState,
      sketchEdit: {
        ...currentState.sketchEdit,
        selectedVertexIndex: vertexIndex,
      },
    };
    emitChange();
  },

  commitSketchEdit: (): boolean => {
    const sk = currentState.sketchEdit;
    if (!sk) return false;
    const minPts = sk.closed ? 3 : 2;
    if (sk.points.length < minPts) return false;

    const cleanPts = sk.points.map((p) => ({ x: Number(p.x.toFixed(4)), y: Number(p.y.toFixed(4)) }));
    const currentClone = structuredClone(currentState.elements);
    const nextElements = { ...currentState.elements };

    switch (sk.elementKind) {
      case 'floor':
        nextElements.floors = nextElements.floors.map((f) =>
          f.id === sk.elementId ? { ...f, polygon: cleanPts } : f
        );
        break;
      case 'roof':
        nextElements.roofs = nextElements.roofs.map((r) =>
          r.id === sk.elementId ? { ...r, polygon: cleanPts } : r
        );
        break;
      case 'room': {
        const areaM2 = Number(computePolygonAreaM2(cleanPts).toFixed(2));
        nextElements.rooms = nextElements.rooms.map((rm) =>
          rm.id === sk.elementId ? { ...rm, polygon: cleanPts, areaM2 } : rm
        );
        break;
      }
      case 'filledRegion':
        nextElements.filledRegions = nextElements.filledRegions.map((fr) =>
          fr.id === sk.elementId ? { ...fr, polygon: cleanPts } : fr
        );
        break;
      case 'siteBoundary':
        nextElements.siteBoundaries = nextElements.siteBoundaries.map((sb) =>
          sb.id === sk.elementId ? { ...sb, polygon: cleanPts } : sb
        );
        break;
      case 'railing':
        nextElements.railings = nextElements.railings.map((rl) =>
          rl.id === sk.elementId ? { ...rl, points: cleanPts } : rl
        );
        break;
    }

    currentState = {
      ...currentState,
      sketchEdit: null,
      elements: nextElements,
      selectedElementIds: [sk.elementId],
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
    return true;
  },

  cancelSketchEdit: () => {
    if (!currentState.sketchEdit) return;
    currentState = {
      ...currentState,
      sketchEdit: null,
    };
    emitChange();
  },

  recalculateRoomBoundaryFromWalls: (roomId: string): boolean => {
    const room = currentState.elements.rooms.find((r) => r.id === roomId);
    if (!room || room.pinned) return false;
    const probe = computeInteriorLabelPoint(room.polygon);
    const lvlWalls = currentState.elements.walls.filter((w) => w.levelId === room.levelId);
    const lvlSeps = currentState.elements.roomSeparators.filter((s) => s.levelId === room.levelId);
    const lvlCols = currentState.elements.columns.filter((c) => c.levelId === room.levelId);
    const detected = detectClosedRoomPlanar(probe, lvlWalls, lvlSeps, lvlCols);
    if (!detected || detected.polygon.length < 3) return false;

    if (currentState.sketchEdit && currentState.sketchEdit.elementId === roomId) {
      currentState = {
        ...currentState,
        sketchEdit: {
          ...currentState.sketchEdit,
          points: detected.polygon.map((p) => ({ ...p })),
          redrawMode: false,
          selectedVertexIndex: null,
        },
      };
      emitChange();
      return true;
    }

    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: {
        ...currentState.elements,
        rooms: currentState.elements.rooms.map((r) =>
          r.id === roomId ? { ...r, polygon: detected.polygon, areaM2: detected.areaM2 } : r
        ),
      },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
    return true;
  },

  // =========================================================================
  // GEOMETRIA 9B: APARAR/ESTENDER (TR), DIVIDIR (SL), DESLOCAR (OF), ALINHAR (AL)
  // =========================================================================
  trimExtendElements: (
    id1: string,
    pick1: Point2D,
    id2: string,
    pick2: Point2D
  ): boolean => {
    if (id1 === id2) return false;
    type SegKind = 'wall' | 'detailLine' | 'roomSeparator';
    const findSeg = (id: string): { kind: SegKind; start: Point2D; end: Point2D; pinned?: boolean } | null => {
      const w = currentState.elements.walls.find((x) => x.id === id);
      if (w) return { kind: 'wall', start: w.start, end: w.end, pinned: w.pinned };
      const dl = currentState.elements.detailLines.find((x) => x.id === id);
      if (dl) return { kind: 'detailLine', start: dl.start, end: dl.end, pinned: dl.pinned };
      const sep = currentState.elements.roomSeparators.find((x) => x.id === id);
      if (sep) return { kind: 'roomSeparator', start: sep.start, end: sep.end, pinned: sep.pinned };
      return null;
    };

    const s1 = findSeg(id1);
    const s2 = findSeg(id2);
    if (!s1 || !s2 || s1.pinned || s2.pinned) return false;

    const result = trimExtendSegments(
      { start: s1.start, end: s1.end },
      pick1,
      { start: s2.start, end: s2.end },
      pick2
    );
    if (!result) return false;

    const currentClone = structuredClone(currentState.elements);
    let nextWalls = currentState.elements.walls;
    let nextDetailLines = currentState.elements.detailLines;
    let nextSeps = currentState.elements.roomSeparators;

    const applySeg = (id: string, kind: SegKind, seg: { start: Point2D; end: Point2D }) => {
      if (kind === 'wall') {
        nextWalls = nextWalls.map((w) => (w.id === id ? { ...w, start: seg.start, end: seg.end } : w));
      } else if (kind === 'detailLine') {
        nextDetailLines = nextDetailLines.map((d) => (d.id === id ? { ...d, start: seg.start, end: seg.end } : d));
      } else {
        nextSeps = nextSeps.map((s) => (s.id === id ? { ...s, start: seg.start, end: seg.end } : s));
      }
    };

    applySeg(id1, s1.kind, result.seg1);
    applySeg(id2, s2.kind, result.seg2);

    const syncedDims = syncDimensionsWithWalls(currentState.elements.dimensions, nextWalls);
    currentState = {
      ...currentState,
      elements: {
        ...currentState.elements,
        walls: nextWalls,
        detailLines: nextDetailLines,
        roomSeparators: nextSeps,
        dimensions: syncedDims,
      },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
    return true;
  },

  splitElementAtPoint: (elementId: string, splitPoint: Point2D): string[] | null => {
    const wall = currentState.elements.walls.find((w) => w.id === elementId);
    if (wall) {
      if (wall.pinned) return null;
      const newIdB = `wall-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const res = splitWallAtPoint(
        wall,
        splitPoint,
        currentState.elements.doors,
        currentState.elements.windows,
        newIdB
      );
      if (!res) return null;

      const currentClone = structuredClone(currentState.elements);
      const nextWalls = currentState.elements.walls.flatMap((w) =>
        w.id === wall.id ? [res.wallA, res.wallB] : [w]
      );
      const syncedDims = syncDimensionsWithWalls(currentState.elements.dimensions, nextWalls);
      currentState = {
        ...currentState,
        elements: {
          ...currentState.elements,
          walls: nextWalls,
          doors: res.updatedDoors,
          windows: res.updatedWindows,
          dimensions: syncedDims,
        },
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
      return [res.wallA.id, res.wallB.id];
    }

    const dl = currentState.elements.detailLines.find((d) => d.id === elementId);
    if (dl && !dl.pinned) {
      const proj = projectPointOnLine(splitPoint, dl.start, dl.end);
      if (proj.t <= 0.05 || proj.t >= 0.95) return null;
      const newIdB = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const currentClone = structuredClone(currentState.elements);
      const segA: DetailLineElement = { ...dl, end: { ...proj.point } };
      const segB: DetailLineElement = { ...dl, id: newIdB, start: { ...proj.point } };
      currentState = {
        ...currentState,
        elements: {
          ...currentState.elements,
          detailLines: currentState.elements.detailLines.flatMap((d) => (d.id === dl.id ? [segA, segB] : [d])),
        },
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
      return [segA.id, segB.id];
    }

    const sep = currentState.elements.roomSeparators.find((s) => s.id === elementId);
    if (sep && !sep.pinned) {
      const proj = projectPointOnLine(splitPoint, sep.start, sep.end);
      if (proj.t <= 0.05 || proj.t >= 0.95) return null;
      const newIdB = `sep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const currentClone = structuredClone(currentState.elements);
      const segA: RoomSeparatorElement = { ...sep, end: { ...proj.point } };
      const segB: RoomSeparatorElement = { ...sep, id: newIdB, start: { ...proj.point } };
      currentState = {
        ...currentState,
        elements: {
          ...currentState.elements,
          roomSeparators: currentState.elements.roomSeparators.flatMap((s) => (s.id === sep.id ? [segA, segB] : [s])),
        },
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
      return [segA.id, segB.id];
    }

    return null;
  },

  offsetElement: (
    elementId: string,
    distance: number,
    sidePoint: Point2D,
    makeCopy = true
  ): string | null => {
    const absDist = Math.abs(distance);
    if (absDist < 0.01) return null;

    const wall = currentState.elements.walls.find((w) => w.id === elementId);
    if (wall) {
      if (!makeCopy && wall.pinned) return null;
      const seg = computeOffsetSegment(wall.start, wall.end, absDist, sidePoint);
      if (!seg) return null;
      const currentClone = structuredClone(currentState.elements);
      if (makeCopy) {
        const newId = `wall-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const copyWall: WallElement = { ...wall, id: newId, pinned: false, start: seg.start, end: seg.end };
        currentState = {
          ...currentState,
          selectedElementIds: [newId],
          elements: { ...currentState.elements, walls: [...currentState.elements.walls, copyWall] },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
        return newId;
      } else {
        const nextWalls = currentState.elements.walls.map((w) =>
          w.id === wall.id ? { ...w, start: seg.start, end: seg.end } : w
        );
        const syncedDims = syncDimensionsWithWalls(currentState.elements.dimensions, nextWalls);
        currentState = {
          ...currentState,
          elements: { ...currentState.elements, walls: nextWalls, dimensions: syncedDims },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
        return wall.id;
      }
    }

    const dl = currentState.elements.detailLines.find((d) => d.id === elementId);
    if (dl) {
      if (!makeCopy && dl.pinned) return null;
      const seg = computeOffsetSegment(dl.start, dl.end, absDist, sidePoint);
      if (!seg) return null;
      const currentClone = structuredClone(currentState.elements);
      if (makeCopy) {
        const newId = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const copyLine: DetailLineElement = { ...dl, id: newId, pinned: false, start: seg.start, end: seg.end };
        currentState = {
          ...currentState,
          selectedElementIds: [newId],
          elements: { ...currentState.elements, detailLines: [...currentState.elements.detailLines, copyLine] },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
        return newId;
      } else {
        currentState = {
          ...currentState,
          elements: {
            ...currentState.elements,
            detailLines: currentState.elements.detailLines.map((d) =>
              d.id === dl.id ? { ...d, start: seg.start, end: seg.end } : d
            ),
          },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
        return dl.id;
      }
    }

    const sep = currentState.elements.roomSeparators.find((s) => s.id === elementId);
    if (sep) {
      if (!makeCopy && sep.pinned) return null;
      const seg = computeOffsetSegment(sep.start, sep.end, absDist, sidePoint);
      if (!seg) return null;
      const currentClone = structuredClone(currentState.elements);
      if (makeCopy) {
        const newId = `sep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const copySep: RoomSeparatorElement = { ...sep, id: newId, pinned: false, start: seg.start, end: seg.end };
        currentState = {
          ...currentState,
          selectedElementIds: [newId],
          elements: { ...currentState.elements, roomSeparators: [...currentState.elements.roomSeparators, copySep] },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
        return newId;
      } else {
        currentState = {
          ...currentState,
          elements: {
            ...currentState.elements,
            roomSeparators: currentState.elements.roomSeparators.map((s) =>
              s.id === sep.id ? { ...s, start: seg.start, end: seg.end } : s
            ),
          },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
        return sep.id;
      }
    }

    // Também suporta Offset em polígonos (Piso / Telhado / Hachura)
    const offsetPolyItem = <T extends { id: string; polygon: Point2D[]; pinned?: boolean }>(
      item: T | undefined,
      prefix: string,
      applyFn: (nextPoly: Point2D[], newId?: string) => void
    ): string | null => {
      if (!item || (!makeCopy && item.pinned)) return null;
      const c = computeInteriorLabelPoint(item.polygon);
      const distSide = Math.hypot(sidePoint.x - c.x, sidePoint.y - c.y);
      const avgR =
        item.polygon.reduce((acc, p) => acc + Math.hypot(p.x - c.x, p.y - c.y), 0) /
        Math.max(1, item.polygon.length);
      const outward = distSide >= avgR * 0.75;
      const nextPoly = computeOffsetPolygon(item.polygon, absDist, outward);
      if (!nextPoly || nextPoly.length < 3) return null;
      const newId = makeCopy ? `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : undefined;
      applyFn(nextPoly, newId);
      return newId || item.id;
    };

    const fl = currentState.elements.floors.find((f) => f.id === elementId);
    if (fl) {
      return offsetPolyItem(fl, 'floor', (nextPoly, newId) => {
        const currentClone = structuredClone(currentState.elements);
        currentState = {
          ...currentState,
          selectedElementIds: [newId || fl.id],
          elements: {
            ...currentState.elements,
            floors: newId
              ? [...currentState.elements.floors, { ...fl, id: newId, pinned: false, polygon: nextPoly }]
              : currentState.elements.floors.map((f) => (f.id === fl.id ? { ...f, polygon: nextPoly } : f)),
          },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
      });
    }

    const rf = currentState.elements.roofs.find((r) => r.id === elementId);
    if (rf) {
      return offsetPolyItem(rf, 'roof', (nextPoly, newId) => {
        const currentClone = structuredClone(currentState.elements);
        currentState = {
          ...currentState,
          selectedElementIds: [newId || rf.id],
          elements: {
            ...currentState.elements,
            roofs: newId
              ? [...currentState.elements.roofs, { ...rf, id: newId, pinned: false, polygon: nextPoly }]
              : currentState.elements.roofs.map((r) => (r.id === rf.id ? { ...r, polygon: nextPoly } : r)),
          },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
        emitChange();
      });
    }

    return null;
  },

  alignElementToLine: (
    targetId: string,
    refStart: Point2D,
    refEnd: Point2D,
    targetPickPt?: Point2D
  ): boolean => {
    const els = currentState.elements;
    let anchor: Point2D | null = null;
    let isPinned = false;

    const wall = els.walls.find((w) => w.id === targetId);
    if (wall) {
      isPinned = Boolean(wall.pinned);
      anchor = { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 };
    }
    const col = !anchor ? els.columns.find((c) => c.id === targetId) : undefined;
    if (col) {
      isPinned = Boolean(col.pinned);
      anchor = { ...col.position };
    }
    const blk = !anchor ? els.blocks.find((b) => b.id === targetId) : undefined;
    if (blk) {
      isPinned = Boolean(blk.pinned);
      anchor = { ...blk.position };
    }
    const dl = !anchor ? els.detailLines.find((d) => d.id === targetId) : undefined;
    if (dl) {
      isPinned = Boolean(dl.pinned);
      anchor = { x: (dl.start.x + dl.end.x) / 2, y: (dl.start.y + dl.end.y) / 2 };
    }
    const sep = !anchor ? els.roomSeparators.find((s) => s.id === targetId) : undefined;
    if (sep) {
      isPinned = Boolean(sep.pinned);
      anchor = { x: (sep.start.x + sep.end.x) / 2, y: (sep.start.y + sep.end.y) / 2 };
    }
    const sec = !anchor ? els.sections.find((s) => s.id === targetId) : undefined;
    if (sec) {
      isPinned = Boolean(sec.pinned);
      anchor = { x: (sec.start.x + sec.end.x) / 2, y: (sec.start.y + sec.end.y) / 2 };
    }
    const txt = !anchor ? els.textNotes.find((t) => t.id === targetId) : undefined;
    if (txt) {
      isPinned = Boolean(txt.pinned);
      anchor = { ...txt.position };
    }
    const spot = !anchor ? els.spotElevations.find((s) => s.id === targetId) : undefined;
    if (spot) {
      isPinned = Boolean(spot.pinned);
      anchor = { ...spot.position };
    }
    // Esquadrias (Porta/Janela): desliza ao longo da parede hospedeira até o cruzamento com a linha de referência
    const door = !anchor ? els.doors.find((d) => d.id === targetId) : undefined;
    const win = !anchor && !door ? els.windows.find((w) => w.id === targetId) : undefined;
    if (door || win) {
      const opening = (door || win)!;
      if (opening.pinned) return false;
      const host = els.walls.find((w) => w.id === opening.wallId);
      if (!host) return false;
      const dx = host.end.x - host.start.x;
      const dy = host.end.y - host.start.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.2) return false;
      const rdx = refEnd.x - refStart.x;
      const rdy = refEnd.y - refStart.y;
      const denom = dx * rdy - dy * rdx;
      if (Math.abs(denom) < 1e-6) return false;
      const t = ((refStart.x - host.start.x) * rdy - (refStart.y - host.start.y) * rdx) / denom;
      const halfRatio = opening.width / 2 / len;
      const clampedT = Math.max(halfRatio + 0.01, Math.min(1 - halfRatio - 0.01, t));
      const currentClone = structuredClone(currentState.elements);
      if (door) {
        currentState = {
          ...currentState,
          elements: {
            ...currentState.elements,
            doors: currentState.elements.doors.map((d) => (d.id === door.id ? { ...d, offsetRatio: clampedT } : d)),
          },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
      } else if (win) {
        currentState = {
          ...currentState,
          elements: {
            ...currentState.elements,
            windows: currentState.elements.windows.map((w) => (w.id === win.id ? { ...w, offsetRatio: clampedT } : w)),
          },
          history: { past: [...currentState.history.past, currentClone], future: [] },
        };
      }
      emitChange();
      return true;
    }

    if (!anchor || isPinned) return false;
    // Para paredes/linhas, se targetPickPt foi informado e a parede é paralela à referência, alinha pelo centro
    const delta = computeAlignDelta(refStart, refEnd, targetPickPt && !wall && !dl && !sep ? targetPickPt : anchor);
    if (Math.hypot(delta.x, delta.y) < 1e-5) return false;

    bimStore.moveElements([targetId], delta, false);
    return true;
  },

  // =========================================================================
  // IGUALAR PROPRIEDADES DE TIPO (REVIT MATCH TYPE PROPERTIES — MA)
  // =========================================================================
  matchElementProperties: (sourceId: string, targetId: string): boolean => {
    if (sourceId === targetId) return false;
    const els = currentState.elements;

    const findEl = (id: string): BIMElement | null => {
      const lists: BIMElement[][] = [
        els.walls,
        els.doors,
        els.windows,
        els.floors,
        els.roofs,
        els.columns,
        els.blocks,
        els.stairs,
        els.railings,
        els.rooms,
        els.detailLines,
        els.filledRegions,
        els.textNotes,
      ];
      for (const l of lists) {
        const hit = l.find((x) => x.id === id);
        if (hit) return hit;
      }
      return null;
    };

    const src = findEl(sourceId);
    const dst = findEl(targetId);
    if (!src || !dst || src.type !== dst.type) return false;

    const currentClone = structuredClone(currentState.elements);
    const next = { ...currentState.elements };

    switch (src.type) {
      case 'wall':
        next.walls = next.walls.map((w) =>
          w.id === dst.id
            ? {
                ...w,
                thickness: src.thickness,
                height: src.height,
                baseOffset: src.baseOffset,
                topLevelId: src.topLevelId,
                topOffset: src.topOffset,
                typeName: src.typeName,
                material: src.material,
              }
            : w
        );
        break;
      case 'door':
        next.doors = next.doors.map((d) =>
          d.id === dst.id
            ? {
                ...d,
                width: src.width,
                height: src.height,
                category: src.category,
                typeName: src.typeName,
                material: src.material,
              }
            : d
        );
        break;
      case 'window':
        next.windows = next.windows.map((w) =>
          w.id === dst.id
            ? {
                ...w,
                width: src.width,
                height: src.height,
                sillHeight: src.sillHeight,
                category: src.category,
                showSillInTag: src.showSillInTag,
                typeName: src.typeName,
                material: src.material,
              }
            : w
        );
        break;
      case 'floor':
        next.floors = next.floors.map((f) =>
          f.id === dst.id
            ? {
                ...f,
                thickness: src.thickness,
                elevationOffset: src.elevationOffset,
                hatchPattern: src.hatchPattern,
                hatchSpacing: src.hatchSpacing,
                surfaceKind: src.surfaceKind,
                typeName: src.typeName,
                material: src.material,
              }
            : f
        );
        break;
      case 'roof':
        next.roofs = next.roofs.map((r) =>
          r.id === dst.id
            ? {
                ...r,
                pitch: src.pitch,
                overhang: src.overhang,
                roofStyle: src.roofStyle,
                thickness: src.thickness,
                typeName: src.typeName,
                material: src.material,
              }
            : r
        );
        break;
      case 'column':
        next.columns = next.columns.map((c) =>
          c.id === dst.id
            ? {
                ...c,
                shape: src.shape,
                width: src.width,
                depth: src.depth,
                height: src.height,
                baseOffset: src.baseOffset,
                topLevelId: src.topLevelId,
                topOffset: src.topOffset,
                typeName: src.typeName,
                material: src.material,
              }
            : c
        );
        break;
      case 'railing':
        next.railings = next.railings.map((r) =>
          r.id === dst.id
            ? {
                ...r,
                height: src.height,
                style: src.style,
                postSpacing: src.postSpacing,
                thickness: src.thickness,
                baseOffset: src.baseOffset,
                typeName: src.typeName,
                material: src.material,
              }
            : r
        );
        break;
      case 'stair':
        next.stairs = next.stairs.map((s) =>
          s.id === dst.id
            ? {
                ...s,
                width: src.width,
                riserHeight: src.riserHeight,
                treadDepth: src.treadDepth,
                hasRailing: src.hasRailing,
                typeName: src.typeName,
                material: src.material,
              }
            : s
        );
        break;
      case 'filledRegion':
        next.filledRegions = next.filledRegions.map((fr) =>
          fr.id === dst.id
            ? {
                ...fr,
                pattern: src.pattern,
                spacing: src.spacing,
                color: src.color,
                opacity: src.opacity,
                surfaceKind: src.surfaceKind,
              }
            : fr
        );
        break;
      case 'detailLine':
        next.detailLines = next.detailLines.map((dl) =>
          dl.id === dst.id
            ? { ...dl, lineStyle: src.lineStyle, color: src.color, lineWidth: src.lineWidth }
            : dl
        );
        break;
      case 'textNote':
        next.textNotes = next.textNotes.map((tn) =>
          tn.id === dst.id ? { ...tn, fontSize: src.fontSize, color: src.color } : tn
        );
        break;
      case 'room':
        next.rooms = next.rooms.map((rm) =>
          rm.id === dst.id ? { ...rm, finishFloor: src.finishFloor, finishWall: src.finishWall } : rm
        );
        break;
      default:
        return false;
    }

    currentState = {
      ...currentState,
      elements: next,
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
    return true;
  },

  // =========================================================================
  // MATRIZ LINEAR (REVIT LINEAR ARRAY — AR)
  // =========================================================================
  arrayElements: (
    ids: string[],
    basePt: Point2D,
    targetPt: Point2D,
    count: number,
    mode: 'second' | 'last'
  ): string[] => {
    if (ids.length === 0) return [];
    const deltas = computeLinearArrayDeltas(basePt, targetPt, count, mode);
    if (deltas.length === 0) return [];

    const idSet = new Set(ids);
    const currentClone = structuredClone(currentState.elements);
    const nextElements = structuredClone(currentState.elements);
    const allNewIds: string[] = [];
    let seq = 0;
    const makeId = (prefix: string) =>
      `${prefix}-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 5)}`;

    for (const delta of deltas) {
      const wallIdMap = new Map<string, string>();
      currentState.elements.walls.forEach((w) => {
        if (!idSet.has(w.id)) return;
        const newId = makeId('wall');
        wallIdMap.set(w.id, newId);
        nextElements.walls.push(translateElement(cloneElementWithNewId(w, newId, wallIdMap), delta.x, delta.y));
        allNewIds.push(newId);
      });

      currentState.elements.doors.forEach((d) => {
        if (!wallIdMap.has(d.wallId)) return;
        const newId = makeId('door');
        nextElements.doors.push(translateElement(cloneElementWithNewId(d, newId, wallIdMap), delta.x, delta.y));
        allNewIds.push(newId);
      });

      currentState.elements.windows.forEach((w) => {
        if (!wallIdMap.has(w.wallId)) return;
        const newId = makeId('win');
        nextElements.windows.push(translateElement(cloneElementWithNewId(w, newId, wallIdMap), delta.x, delta.y));
        allNewIds.push(newId);
      });

      const cloneList = <T extends BIMElement>(srcList: T[], dstList: T[], prefix: string) => {
        srcList.forEach((it) => {
          if (!idSet.has(it.id)) return;
          const newId = makeId(prefix);
          dstList.push(translateElement(cloneElementWithNewId(it, newId, wallIdMap), delta.x, delta.y));
          allNewIds.push(newId);
        });
      };

      cloneList(currentState.elements.floors, nextElements.floors, 'floor');
      cloneList(currentState.elements.roofs, nextElements.roofs, 'roof');
      cloneList(currentState.elements.columns, nextElements.columns, 'col');
      cloneList(currentState.elements.blocks, nextElements.blocks, 'blk');
      cloneList(currentState.elements.stairs, nextElements.stairs, 'stair');
      cloneList(currentState.elements.railings, nextElements.railings, 'rail');
      cloneList(currentState.elements.rooms, nextElements.rooms, 'room');
      cloneList(currentState.elements.roomSeparators, nextElements.roomSeparators, 'sep');
      cloneList(currentState.elements.dimensions, nextElements.dimensions, 'dim');
      cloneList(currentState.elements.spotElevations, nextElements.spotElevations, 'spot');
      cloneList(currentState.elements.textNotes, nextElements.textNotes, 'txt');
      cloneList(currentState.elements.detailLines, nextElements.detailLines, 'dl');
      cloneList(currentState.elements.filledRegions, nextElements.filledRegions, 'fr');
      cloneList(currentState.elements.northArrows, nextElements.northArrows, 'na');
      cloneList(currentState.elements.siteBoundaries, nextElements.siteBoundaries, 'site');
      cloneList(currentState.elements.sections, nextElements.sections, 'sec');
    }

    if (allNewIds.length === 0) return [];
    currentState = {
      ...currentState,
      selectedElementIds: allNewIds,
      elements: nextElements,
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
    return allNewIds;
  },

  // Ações contextuais rápidas da aba Modificar (Portas e Telhados)
  flipSelectedDoorsFacing: () => {
    const idSet = new Set(currentState.selectedElementIds);
    const hasDoor = currentState.elements.doors.some((d) => idSet.has(d.id) && !d.pinned);
    if (!hasDoor) return;
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: {
        ...currentState.elements,
        doors: currentState.elements.doors.map((d) =>
          idSet.has(d.id) && !d.pinned ? { ...d, flipFacing: !d.flipFacing } : d
        ),
      },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  flipSelectedDoorsHand: () => {
    const idSet = new Set(currentState.selectedElementIds);
    const hasDoor = currentState.elements.doors.some((d) => idSet.has(d.id) && !d.pinned);
    if (!hasDoor) return;
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: {
        ...currentState.elements,
        doors: currentState.elements.doors.map((d) =>
          idSet.has(d.id) && !d.pinned ? { ...d, flipHand: !d.flipHand } : d
        ),
      },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  rotateRoofSlope90: (roofId: string) => {
    const roof = currentState.elements.roofs.find((r) => r.id === roofId);
    if (!roof || roof.pinned) return;
    const currentClone = structuredClone(currentState.elements);
    const nextDeg = ((roof.slopeDirectionDeg ?? 0) + 90) % 360;
    currentState = {
      ...currentState,
      elements: {
        ...currentState.elements,
        roofs: currentState.elements.roofs.map((r) =>
          r.id === roofId ? { ...r, slopeDirectionDeg: nextDeg } : r
        ),
      },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Selecionar Todas as Instâncias (SA — na vista ativa ou no projeto inteiro)
  selectAllInstances: (elementId: string, scope: 'view' | 'project' = 'view'): string[] => {
    const allLists: BIMElement[][] = [
      currentState.elements.walls,
      currentState.elements.doors,
      currentState.elements.windows,
      currentState.elements.floors,
      currentState.elements.roofs,
      currentState.elements.columns,
      currentState.elements.blocks,
      currentState.elements.stairs,
      currentState.elements.railings,
      currentState.elements.rooms,
      currentState.elements.roomSeparators,
      currentState.elements.dimensions,
      currentState.elements.spotElevations,
      currentState.elements.textNotes,
      currentState.elements.detailLines,
      currentState.elements.filledRegions,
      currentState.elements.northArrows,
      currentState.elements.siteBoundaries,
      currentState.elements.sections,
    ];
    let targetList: BIMElement[] | null = null;
    let targetEl: BIMElement | null = null;
    for (const list of allLists) {
      const found = list.find((it) => it.id === elementId);
      if (found) {
        targetList = list;
        targetEl = found;
        break;
      }
    }
    if (!targetList || !targetEl) return [];

    const isSameSignature = (a: BIMElement, b: BIMElement): boolean => {
      if (a.type !== b.type) return false;
      if (a.type === 'wall' && b.type === 'wall') return Math.abs(a.thickness - b.thickness) < 0.005;
      if (a.type === 'door' && b.type === 'door') {
        return Math.abs(a.width - b.width) < 0.01 && Math.abs(a.height - b.height) < 0.01 && (a.category || 'Giro') === (b.category || 'Giro');
      }
      if (a.type === 'window' && b.type === 'window') {
        return Math.abs(a.width - b.width) < 0.01 && Math.abs(a.height - b.height) < 0.01 && Math.abs(a.sillHeight - b.sillHeight) < 0.01;
      }
      if (a.type === 'block' && b.type === 'block') return a.blockType === b.blockType;
      if (a.type === 'column' && b.type === 'column') {
        return a.shape === b.shape && Math.abs(a.width - b.width) < 0.01 && Math.abs(a.depth - b.depth) < 0.01;
      }
      if (a.type === 'roof' && b.type === 'roof') return (a.roofStyle || 'hip') === (b.roofStyle || 'hip');
      return true;
    };

    const matchedIds = targetList
      .filter((item) => {
        if (!isSameSignature(targetEl!, item)) return false;
        if (scope === 'view' && currentState.activeView === 'plan') {
          return item.levelId === currentState.activeLevelId;
        }
        return true;
      })
      .map((item) => item.id);

    currentState = {
      ...currentState,
      selectedElementIds: matchedIds,
    };
    emitChange();
    return matchedIds;
  },

  // Visibilidade por Vista (Ocultar nesta Vista / Mostrar em Outra Vista / Lâmpada Revelar Ocultos)
  hideInView: (viewKey: string, ids: string[]) => {
    if (!viewKey || ids.length === 0) return;
    const prev = currentState.viewVisibility[viewKey] || { hiddenIds: [], shownIds: [] };
    const nextHidden = Array.from(new Set([...prev.hiddenIds, ...ids]));
    const idSet = new Set(ids);
    const nextShown = prev.shownIds.filter((id) => !idSet.has(id));
    currentState = {
      ...currentState,
      selectedElementIds: currentState.selectedElementIds.filter((id) => !idSet.has(id)),
      viewVisibility: {
        ...currentState.viewVisibility,
        [viewKey]: { hiddenIds: nextHidden, shownIds: nextShown },
      },
    };
    emitChange();
  },

  unhideInView: (viewKey: string, ids: string[]) => {
    if (!viewKey || ids.length === 0) return;
    const prev = currentState.viewVisibility[viewKey];
    if (!prev) return;
    const idSet = new Set(ids);
    const nextHidden = prev.hiddenIds.filter((id) => !idSet.has(id));
    currentState = {
      ...currentState,
      viewVisibility: {
        ...currentState.viewVisibility,
        [viewKey]: { hiddenIds: nextHidden, shownIds: prev.shownIds },
      },
    };
    emitChange();
  },

  showInView: (viewKey: string, ids: string[]) => {
    if (!viewKey || ids.length === 0) return;
    const prev = currentState.viewVisibility[viewKey] || { hiddenIds: [], shownIds: [] };
    const idSet = new Set(ids);
    const nextShown = Array.from(new Set([...prev.shownIds, ...ids]));
    const nextHidden = prev.hiddenIds.filter((id) => !idSet.has(id));
    currentState = {
      ...currentState,
      viewVisibility: {
        ...currentState.viewVisibility,
        [viewKey]: { hiddenIds: nextHidden, shownIds: nextShown },
      },
    };
    emitChange();
  },

  removeShownOverrideInView: (viewKey: string, ids: string[]) => {
    if (!viewKey || ids.length === 0) return;
    const prev = currentState.viewVisibility[viewKey];
    if (!prev) return;
    const idSet = new Set(ids);
    currentState = {
      ...currentState,
      viewVisibility: {
        ...currentState.viewVisibility,
        [viewKey]: {
          hiddenIds: prev.hiddenIds,
          shownIds: prev.shownIds.filter((id) => !idSet.has(id)),
        },
      },
    };
    emitChange();
  },

  toggleRevealHidden: (force?: boolean) => {
    currentState = {
      ...currentState,
      revealHiddenMode: force !== undefined ? force : !currentState.revealHiddenMode,
    };
    emitChange();
  },

  // Adição de Parede com Histórico (Undo)
  addWall: (wall: WallElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      walls: [...currentState.elements.walls, wall],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Porta (ancorada em parede hospedeira)
  addDoor: (door: DoorElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      doors: [...currentState.elements.doors, door],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Inverter sentido de abertura da porta (tecla Espaço - Ciclo de 4 opções: lado e abertura)
  flipDoor: (doorId: string) => {
    const currentClone = structuredClone(currentState.elements);
    const updatedDoors = currentState.elements.doors.map((d) => {
      if (d.id === doorId) {
        let nextFacing = d.flipFacing;
        let nextHand = d.flipHand ?? false;
        if (!nextFacing && !nextHand) {
          nextHand = true;
        } else if (!nextFacing && nextHand) {
          nextFacing = true;
          nextHand = false;
        } else if (nextFacing && !nextHand) {
          nextHand = true;
        } else {
          nextFacing = false;
          nextHand = false;
        }
        return { ...d, flipFacing: nextFacing, flipHand: nextHand };
      }
      return d;
    });
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, doors: updatedDoors },
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Janela
  addWindow: (win: WindowElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      windows: [...currentState.elements.windows, win],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Piso / Laje
  addFloor: (floor: FloorElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      floors: [...currentState.elements.floors, floor],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Telhado
  addRoof: (roof: RoofElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      roofs: [...currentState.elements.roofs, roof],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Pilar / Coluna
  addColumn: (col: ColumnElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      columns: [...currentState.elements.columns, col],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Escada
  addStair: (stair: StairElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      stairs: [...currentState.elements.stairs, stair],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Guarda-Corpo / Mureta
  addRailing: (railing: RailingElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      railings: [...currentState.elements.railings, railing],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Ambiente com m²
  addRoom: (room: RoomElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      rooms: [...currentState.elements.rooms, room],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Linha Separadora de Ambiente
  addRoomSeparator: (separator: RoomSeparatorElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      roomSeparators: [...currentState.elements.roomSeparators, separator],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Cota Alinhada (Dimension)
  addDimension: (dim: DimensionElement) => {
    bimStore.addDimensions([dim]);
  },

  // Adição de Cadeia de Cotas Alinhadas em lote (atômico no histórico Ctrl+Z)
  addDimensions: (dims: DimensionElement[]) => {
    if (dims.length === 0) return;
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      dimensions: [...currentState.elements.dimensions, ...dims],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  // Adição de Bloco / Família 2D/3D
  addBlock: (blk: BlockElement) => {
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, blocks: [...currentState.elements.blocks, blk] },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Adição de Cota de Nível (Spot Elevation)
  addSpotElevation: (sp: SpotElevationElement) => {
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, spotElevations: [...currentState.elements.spotElevations, sp] },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Adição de Texto / Nota
  addTextNote: (tn: TextNoteElement) => {
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, textNotes: [...currentState.elements.textNotes, tn] },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Adição de Linha de Detalhe 2D
  addDetailLine: (dl: DetailLineElement) => {
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, detailLines: [...currentState.elements.detailLines, dl] },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Adição de Região Preenchida / Hachura 2D
  addFilledRegion: (fr: FilledRegionElement) => {
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, filledRegions: [...currentState.elements.filledRegions, fr] },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Adição de Seta de Norte
  addNorthArrow: (na: NorthArrowElement) => {
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, northArrows: [...currentState.elements.northArrows, na] },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Adição de Terreno / Divisa do Lote
  addSiteBoundary: (sb: SiteBoundaryElement) => {
    const currentClone = structuredClone(currentState.elements);
    currentState = {
      ...currentState,
      elements: { ...currentState.elements, siteBoundaries: [...currentState.elements.siteBoundaries, sb] },
      history: { past: [...currentState.history.past, currentClone], future: [] },
    };
    emitChange();
  },

  // Adição de Linha de Corte (Section)
  addSection: (sec: SectionElement) => {
    const currentClone = structuredClone(currentState.elements);
    const newElements = {
      ...currentState.elements,
      sections: [...currentState.elements.sections, sec],
    };
    currentState = {
      ...currentState,
      elements: newElements,
      activeSectionId: sec.id,
      history: {
        past: [...currentState.history.past, currentClone],
        future: [],
      },
    };
    emitChange();
  },

  setActiveSectionId: (id: string | null) => {
    currentState = {
      ...currentState,
      activeSectionId: id,
    };
    emitChange();
  },

  // Gerenciamento de Níveis / Andares
  addLevel: (name: string, elevation: number, height: number = 2.8) => {
    const newLevel: BIMLevel = {
      id: `lvl-${Date.now()}`,
      name,
      elevation,
      height,
    };
    // Ordena os níveis por elevação crescente
    const nextLevels = [...currentState.levels, newLevel].sort((a, b) => a.elevation - b.elevation);
    const nextState: BIMState = {
      ...currentState,
      levels: nextLevels,
      activeLevelId: newLevel.id,
    };
    currentState = withOpenedViewTab(nextState, 'plan', newLevel.id);
    emitChange();
  },

  updateLevel: (levelId: string, updates: Partial<BIMLevel>) => {
    const nextLevels = currentState.levels
      .map((lvl) => (lvl.id === levelId ? { ...lvl, ...updates } : lvl))
      .sort((a, b) => a.elevation - b.elevation);

    // Se o pé-direito (height) foi alterado, atualiza também as paredes desse nível
    let updatedWalls = currentState.elements.walls;
    if (updates.height !== undefined) {
      const h = updates.height;
      updatedWalls = updatedWalls.map((w) =>
        w.levelId === levelId ? { ...w, height: h } : w
      );
    }

    const nextTabs = currentState.openViewTabs.map((t) =>
      t.id === `plan:${levelId}` && updates.name ? { ...t, label: `Planta: ${updates.name}` } : t
    );

    currentState = {
      ...currentState,
      levels: nextLevels,
      openViewTabs: nextTabs,
      elements: {
        ...currentState.elements,
        walls: updatedWalls,
      },
    };
    emitChange();
  },

  removeLevel: (levelId: string) => {
    if (currentState.levels.length <= 1) {
      return;
    }
    const nextLevels = currentState.levels.filter((lvl) => lvl.id !== levelId);
    const fallbackLevelId = nextLevels[0].id;
    const reassign = <T extends { levelId: string }>(items: T[]): T[] =>
      items.map((item) => (item.levelId === levelId ? { ...item, levelId: fallbackLevelId } : item));

    const filteredTabs = currentState.openViewTabs.filter((t) => t.id !== `plan:${levelId}`);
    const nextBase: BIMState = {
      ...currentState,
      levels: nextLevels,
      activeLevelId: currentState.activeLevelId === levelId ? fallbackLevelId : currentState.activeLevelId,
      openViewTabs: filteredTabs,
      elements: {
        ...currentState.elements,
        walls: reassign(currentState.elements.walls),
        doors: reassign(currentState.elements.doors),
        windows: reassign(currentState.elements.windows),
        floors: reassign(currentState.elements.floors),
        roofs: reassign(currentState.elements.roofs),
        columns: reassign(currentState.elements.columns),
        blocks: reassign(currentState.elements.blocks),
        stairs: reassign(currentState.elements.stairs),
        railings: reassign(currentState.elements.railings),
        rooms: reassign(currentState.elements.rooms),
        roomSeparators: reassign(currentState.elements.roomSeparators),
        dimensions: reassign(currentState.elements.dimensions),
        spotElevations: reassign(currentState.elements.spotElevations),
        textNotes: reassign(currentState.elements.textNotes),
        detailLines: reassign(currentState.elements.detailLines),
        filledRegions: reassign(currentState.elements.filledRegions),
        northArrows: reassign(currentState.elements.northArrows),
        siteBoundaries: reassign(currentState.elements.siteBoundaries),
        sections: reassign(currentState.elements.sections),
      },
    };

    if (currentState.activeTabId === `plan:${levelId}` || filteredTabs.length === 0) {
      currentState = withOpenedViewTab(nextBase, 'plan', fallbackLevelId);
    } else {
      currentState = nextBase;
    }
    emitChange();
  },

  // Desfazer (Ctrl+Z)
  undo: () => {
    const { past, future } = currentState.history;
    if (past.length === 0) return;

    const previous = past[past.length - 1];
    const newPast = past.slice(0, past.length - 1);
    const currentClone = structuredClone(currentState.elements);

    currentState = {
      ...currentState,
      elements: previous,
      history: {
        past: newPast,
        future: [currentClone, ...future],
      },
    };
    emitChange();
  },

  // Refazer (Ctrl+Y / Ctrl+Shift+Z)
  redo: () => {
    const { past, future } = currentState.history;
    if (future.length === 0) return;

    const next = future[0];
    const newFuture = future.slice(1);
    const currentClone = structuredClone(currentState.elements);

    currentState = {
      ...currentState,
      elements: next,
      history: {
        past: [...past, currentClone],
        future: newFuture,
      },
    };
    emitChange();
  },

  // Carregar dados de um projeto aberto (com normalização completa de pranchas antigas/incompletas)
  loadProjectData: (bimData: any, fallbackProjectTitle?: string) => {
    if (!bimData) return;
    const nextLevels: BIMLevel[] = bimData.levels || currentState.levels;
    const nextActiveLevelId: string = bimData.activeLevelId || nextLevels[0]?.id || currentState.activeLevelId;
    const activeLvl = nextLevels.find((l) => l.id === nextActiveLevelId) || nextLevels[0];
    const resolvedProjectTitle = (
      fallbackProjectTitle ||
      bimData.meta?.projectName ||
      'PROJETO ARQUITETÔNICO'
    ).toUpperCase();

    const rawSheets: any[] =
      Array.isArray(bimData.sheets) && bimData.sheets.length > 0 ? bimData.sheets : [];
    const normalizedSheets: Sheet[] =
      rawSheets.length > 0
        ? rawSheets.map((s: any, idx: number) => {
            const numLabel = s?.number || `A10${idx + 1}`;
            const defaultName = s?.title ? `${numLabel} - ${s.title}` : `${numLabel} - Folha ${idx + 1}`;
            const rawStamp = s?.stamp || {};
            const validSizes = ['A1', 'A2', 'A3', 'A4'];
            return {
              id: s?.id || `sheet-${idx + 1}`,
              name: typeof s?.name === 'string' && s.name.trim() ? s.name : defaultName,
              size: validSizes.includes(s?.size) ? s.size : 'A1',
              orientation: s?.orientation === 'portrait' ? 'portrait' : 'landscape',
              stamp: {
                municipalityHeader: rawStamp.municipalityHeader ?? 'PREFEITURA',
                projectTitle: rawStamp.projectTitle || resolvedProjectTitle,
                clientName: rawStamp.clientName || 'NOME DO PROPRIETÁRIO',
                clientCpf: rawStamp.clientCpf ?? '',
                authorName: rawStamp.authorName || bimData.meta?.author || 'NOME DO RESPONSÁVEL TÉCNICO',
                authorTitle: rawStamp.authorTitle ?? 'ENGENHEIRO CIVIL / ARQUITETO',
                authorRegistry: rawStamp.authorRegistry ?? '',
                address: rawStamp.address ?? '',
                legalDeclaration:
                  rawStamp.legalDeclaration ??
                  'Declaro sob as penas da lei que este projeto será fielmente executado conforme normas técnicas vigentes, sem prejuízo das demais cominações legais cíveis, administrativas e criminais quanto à regularidade das declarações prestadas.',
                sheetNumber: rawStamp.sheetNumber || (rawSheets.length === 1 ? 'ÚNICA' : `0${idx + 1}/0${rawSheets.length}`),
                sheetTitle: rawStamp.sheetTitle || s?.title || 'Planta Baixa, Cortes, Fachada, Cobertura e Situação',
                date:
                  rawStamp.date ||
                  new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).toUpperCase(),
                scale: rawStamp.scale || 'INDICADA',
              },
              viewports: Array.isArray(s?.viewports) ? s.viewports : [],
              showSchedules: typeof s?.showSchedules === 'boolean' ? s.showSchedules : false,
              showAreaSchedule: typeof s?.showAreaSchedule === 'boolean' ? s.showAreaSchedule : true,
              showSanitationSchedule: typeof s?.showSanitationSchedule === 'boolean' ? s.showSanitationSchedule : false,
              schedulePosition: s?.schedulePosition || { x: 460, y: 45 },
            };
          })
        : [
            {
              id: 'sheet-1',
              name: 'A101 - Folha Principal',
              size: 'A1',
              orientation: 'landscape',
              stamp: {
                municipalityHeader: 'PREFEITURA',
                projectTitle: resolvedProjectTitle,
                clientName: 'NOME DO PROPRIETÁRIO',
                clientCpf: '',
                authorName: bimData.meta?.author || 'NOME DO RESPONSÁVEL TÉCNICO',
                authorTitle: 'ENGENHEIRO CIVIL / ARQUITETO',
                authorRegistry: '',
                address: '',
                legalDeclaration:
                  'Declaro sob as penas da lei que este projeto será fielmente executado conforme normas técnicas vigentes, sem prejuízo das demais cominações legais cíveis, administrativas e criminais quanto à regularidade das declarações prestadas.',
                sheetNumber: 'ÚNICA',
                sheetTitle: 'Planta Baixa, Cortes, Fachada, Cobertura e Situação',
                date: new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).toUpperCase(),
                scale: 'INDICADA',
              },
              viewports: [],
              showSchedules: false,
              showAreaSchedule: true,
              showSanitationSchedule: false,
              schedulePosition: { x: 460, y: 45 },
            },
          ];

    const firstStamp = normalizedSheets[0]?.stamp;
    const rawInfo = bimData.projectInfo || {};
    const loadedProjectInfo: ProjectInfo = {
      municipalityHeader: rawInfo.municipalityHeader ?? firstStamp?.municipalityHeader ?? DEFAULT_PROJECT_INFO.municipalityHeader,
      projectDescription: rawInfo.projectDescription ?? firstStamp?.projectTitle ?? resolvedProjectTitle,
      clientName: rawInfo.clientName ?? firstStamp?.clientName ?? DEFAULT_PROJECT_INFO.clientName,
      clientCpf: rawInfo.clientCpf ?? firstStamp?.clientCpf ?? '',
      authorName: rawInfo.authorName ?? firstStamp?.authorName ?? DEFAULT_PROJECT_INFO.authorName,
      authorTitle: rawInfo.authorTitle ?? firstStamp?.authorTitle ?? DEFAULT_PROJECT_INFO.authorTitle,
      authorRegistry: rawInfo.authorRegistry ?? firstStamp?.authorRegistry ?? '',
      address: rawInfo.address ?? firstStamp?.address ?? '',
      legalDeclaration: rawInfo.legalDeclaration ?? firstStamp?.legalDeclaration ?? DEFAULT_PROJECT_INFO.legalDeclaration,
      defaultDate: rawInfo.defaultDate ?? firstStamp?.date ?? DEFAULT_PROJECT_INFO.defaultDate,
      lotAreaOverrideM2: rawInfo.lotAreaOverrideM2,
      sanitation: {
        septic: { ...DEFAULT_PROJECT_INFO.sanitation.septic, ...(rawInfo.sanitation?.septic || {}) },
        filter: { ...DEFAULT_PROJECT_INFO.sanitation.filter, ...(rawInfo.sanitation?.filter || {}) },
        soakaway: { ...DEFAULT_PROJECT_INFO.sanitation.soakaway, ...(rawInfo.sanitation?.soakaway || {}) },
      },
    };

    const resolvedActiveSheetId =
      normalizedSheets.find((s) => s.id === bimData.activeSheetId)?.id || normalizedSheets[0].id;

    const initialTab: OpenViewTab = {
      id: `plan:${nextActiveLevelId}`,
      type: 'plan',
      targetId: nextActiveLevelId,
      label: `Planta: ${activeLvl?.name || 'Térreo'}`,
    };

    currentState = {
      ...currentState,
      levels: nextLevels,
      activeLevelId: nextActiveLevelId,
      activeView: 'plan',
      activeSectionId: null,
      activeSheetId: resolvedActiveSheetId,
      sheets: normalizedSheets,
      projectInfo: loadedProjectInfo,
      viewSettings: bimData.viewSettings && typeof bimData.viewSettings === 'object' ? bimData.viewSettings : {},
      viewVisibility: bimData.viewVisibility && typeof bimData.viewVisibility === 'object' ? bimData.viewVisibility : {},
      revealHiddenMode: false,
      clipboard: null,
      sketchEdit: null,
      modifyOptions: {
        ...currentState.modifyOptions,
        matchSourceId: null,
      },
      openViewTabs: [initialTab],
      activeTabId: initialTab.id,
      elements: {
        walls: bimData.elements?.walls || [],
        doors: bimData.elements?.doors || [],
        windows: bimData.elements?.windows || [],
        floors: bimData.elements?.floors || [],
        roofs: bimData.elements?.roofs || [],
        columns: bimData.elements?.columns || [],
        blocks: bimData.elements?.blocks || [],
        stairs: bimData.elements?.stairs || [],
        railings: bimData.elements?.railings || [],
        rooms: bimData.elements?.rooms || [],
        roomSeparators: bimData.elements?.roomSeparators || [],
        dimensions: bimData.elements?.dimensions || [],
        spotElevations: bimData.elements?.spotElevations || [],
        textNotes: bimData.elements?.textNotes || [],
        detailLines: bimData.elements?.detailLines || [],
        filledRegions: bimData.elements?.filledRegions || [],
        northArrows: bimData.elements?.northArrows || [],
        siteBoundaries: bimData.elements?.siteBoundaries || [],
        sections: bimData.elements?.sections || [],
      },
      history: { past: [], future: [] },
    };
    emitChange();
  },
};

// Hook React para sincronização instantânea
export function useBIM() {
  return useSyncExternalStore(bimStore.subscribe, bimStore.getState);
}
