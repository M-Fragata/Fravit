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
  OpenViewTab,
  Point2D,
} from '../types';
import {
  calculateStretchedWall,
  getConnectedWallAdjustments,
} from '../geometry/wallConnections';
import { syncDimensionsWithWalls } from '../geometry/associativeDimensions';
import { DEFAULT_PROJECT_INFO } from '../geometry/urbanMetrics';
import { getViewKey, resolveViewSettings } from '../geometry/viewDisplay';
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
    ? state.openViewTabs.map((t) => (t.id === tab.id ? tab : t))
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
    currentState = { ...currentState, activeTool: tool };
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

  setActiveView: (view: 'plan' | '3d' | 'section' | 'elevation' | 'sitePlan' | 'sheet') => {
    currentState = withOpenedViewTab(currentState, view);
    emitChange();
  },

  /**
   * Altera a escala de uma vista (Planta, Corte, Fachada ou Situação) e sincroniza bidirecionalmente
   * todas as viewports dessa vista já inseridas nas Pranchas (atualizando escala + tamanho proporcional).
   */
  setViewScale: (type: ViewportType, targetId: string | undefined, scale: ViewportScale) => {
    const key = getViewKey(type, targetId);
    const prev = resolveViewSettings(currentState.viewSettings, type, targetId);
    const nextViewSettings: Record<string, ViewSettings> = {
      ...currentState.viewSettings,
      [key]: { ...prev, scale },
    };

    // Sincronizar automaticamente todas as viewports nas Pranchas ligadas a esta vista
    const nextSheets = currentState.sheets.map((sheet) => {
      let changed = false;
      const nextViewports = (sheet.viewports || []).map((vp) => {
        const vpTarget = vp.type === 'plan' ? vp.targetId || currentState.levels[0]?.id : vp.targetId;
        const resolvedTarget = type === 'plan' ? targetId || currentState.levels[0]?.id : targetId;
        if (vp.type === type && getViewKey(vp.type, vpTarget) === getViewKey(type, resolvedTarget)) {
          changed = true;
          let widthM = 12;
          let heightM = 8;
          if (vp.type === 'plan') {
            const b = computePlanBounds(currentState.elements, vpTarget);
            widthM = b.widthM;
            heightM = b.heightM;
          } else if (vp.type === 'section' || vp.type === 'elevation') {
            const p = computeOrthoViewProjection(vp.type, vpTarget, currentState.elements, currentState.levels);
            widthM = p.bounds.widthM;
            heightM = p.bounds.heightM;
          } else if (vp.type === 'sitePlan') {
            const sp = computeSitePlanData(currentState.elements, currentState.levels);
            widthM = sp.bounds.widthM;
            heightM = sp.bounds.heightM;
          }
          const { width: nextW, height: nextH } = computeViewportSizeMm(widthM, heightM, scale, 16);
          const cx = vp.x + vp.width / 2;
          const cy = vp.y + vp.height / 2;
          return {
            ...vp,
            scale,
            width: nextW,
            height: nextH,
            x: Math.max(2, Math.round(cx - nextW / 2)),
            y: Math.max(2, Math.round(cy - nextH / 2)),
          };
        }
        return vp;
      });
      return changed ? { ...sheet, viewports: nextViewports } : sheet;
    });

    currentState = {
      ...currentState,
      viewSettings: nextViewSettings,
      sheets: nextSheets,
    };
    emitChange();
  },

  /**
   * Altera o Estilo Visual (Revit: Estrutura de Arame, Linha Oculta, Sombreado, Cores Consistentes, Realista)
   * de uma vista específica — refletindo imediatamente na vista, na Prancha e no PDF 1:1.
   */
  setViewVisualStyle: (type: ViewportType, targetId: string | undefined, visualStyle: VisualStyle) => {
    const key = getViewKey(type, targetId);
    const prev = resolveViewSettings(currentState.viewSettings, type, targetId);
    currentState = {
      ...currentState,
      viewSettings: {
        ...currentState.viewSettings,
        [key]: { ...prev, visualStyle },
      },
    };
    emitChange();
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

  // Mover elementos selecionados em lote (Move / Drag com auto-healing de paredes conectadas)
  moveElements: (ids: string[], delta: Point2D, disjoin: boolean = false) => {
    if (ids.length === 0 || (delta.x === 0 && delta.y === 0)) return;
    const currentClone = structuredClone(currentState.elements);
    const idSet = new Set(ids);

    // Ajuste automático de paredes conectadas (L-joins, T-joins e conexões Pilar ↔ Parede) caso disjoin seja false
    const { adjustedWalls, updatedDoors: connDoors, updatedWindows: connWins } =
      getConnectedWallAdjustments(
        currentState.elements.walls,
        ids,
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

  // Deslizar porta ou janela na parede hospedeira
  slideDoorOrWindow: (id: string, type: 'door' | 'window', targetPoint: Point2D) => {
    const currentClone = structuredClone(currentState.elements);
    if (type === 'door') {
      const door = currentState.elements.doors.find((d) => d.id === id);
      if (!door) return;
      const host = currentState.elements.walls.find((w) => w.id === door.wallId);
      if (!host) return;
      const dx = host.end.x - host.start.x;
      const dy = host.end.y - host.start.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.1) return;
      const t = ((targetPoint.x - host.start.x) * dx + (targetPoint.y - host.start.y) * dy) / (len * len);
      const halfW = (door.width / 2) / len;
      const clampedRatio = Math.max(halfW, Math.min(1 - halfW, t));
      const newDoors = currentState.elements.doors.map((d) =>
        d.id === id ? { ...d, offsetRatio: clampedRatio } : d
      );
      currentState = {
        ...currentState,
        elements: { ...currentState.elements, doors: newDoors },
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
    } else {
      const win = currentState.elements.windows.find((w) => w.id === id);
      if (!win) return;
      const host = currentState.elements.walls.find((w) => w.id === win.wallId);
      if (!host) return;
      const dx = host.end.x - host.start.x;
      const dy = host.end.y - host.start.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.1) return;
      const t = ((targetPoint.x - host.start.x) * dx + (targetPoint.y - host.start.y) * dy) / (len * len);
      const halfW = (win.width / 2) / len;
      const clampedRatio = Math.max(halfW, Math.min(1 - halfW, t));
      const newWins = currentState.elements.windows.map((w) =>
        w.id === id ? { ...w, offsetRatio: clampedRatio } : w
      );
      currentState = {
        ...currentState,
        elements: { ...currentState.elements, windows: newWins },
        history: { past: [...currentState.history.past, currentClone], future: [] },
      };
      emitChange();
    }
  },

  // Remover múltiplos elementos em lote com histórico atômico e exclusão automática de cotas associadas (Revit)
  removeElements: (ids: string[]) => {
    if (ids.length === 0) return;
    const currentClone = structuredClone(currentState.elements);
    const idSet = new Set(ids);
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
