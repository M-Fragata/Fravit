export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export type SnapType =
  | 'endpoint'
  | 'midpoint'
  | 'intersection'
  | 'grid'
  | 'perpendicular'
  | 'wall_center'
  | 'wall_ext'
  | 'wall_int';

export interface SnapResult {
  point: Point2D;
  type: SnapType;
  sourceElementId?: string;
  polarAngle?: number;
  guideLines?: { start: Point2D; end: Point2D; isPolar?: boolean }[];
  label?: string;
}

export interface SnapConfig {
  gridSnap: boolean;
  gridSize: number; // em metros (ex: 0.10m = 10cm)
  objectSnap: boolean;
  snapThresholdPx: number; // raio de captura do mouse em pixels
  orthoMode: boolean; // trava 0°, 90°, 180°, 270°
  polarTracking: boolean; // guias em 45°
}

export type ToolType =
  | 'select'
  | 'wall'
  | 'door'
  | 'window'
  | 'floor'
  | 'roof'
  | 'column'
  | 'block'
  | 'stair'
  | 'railing'
  | 'room'
  | 'roomSeparator'
  | 'dimension'
  | 'spotElevation'
  | 'textNote'
  | 'detailLine'
  | 'filledRegion'
  | 'northArrow'
  | 'siteBoundary'
  | 'section'
  | 'move'
  | 'copy'
  | 'rotate'
  | 'mirror'
  | 'trimExtend'
  | 'split'
  | 'offset'
  | 'align'
  | 'matchProperties'
  | 'array';

export type SketchTargetKind =
  | 'floor'
  | 'roof'
  | 'room'
  | 'filledRegion'
  | 'siteBoundary'
  | 'railing';

export interface SketchEditState {
  elementId: string;
  elementKind: SketchTargetKind;
  elementLabel: string;
  points: Point2D[];
  closed: boolean;
  redrawMode: boolean;
  selectedVertexIndex: number | null;
}

export type DrawMode = 'line' | 'rectangle';
export type RoofStyle = 'flat' | 'shed' | 'gable' | 'hip';
export type StairLayout = 'straight' | 'l-shaped' | 'u-shaped';
export type RailingStyle = 'bars' | 'glass' | 'parapet';
export type ColumnShape = 'rectangular' | 'circular';
export type ElevationDirection = 'south' | 'north' | 'east' | 'west';
export type DoorCategory = 'Giro' | 'Dupla' | 'Correr' | 'Pivotante' | 'VaoLivre';
export type WindowCategory = 'Correr' | 'Basculante' | 'Fixo';
export type HatchPattern = 'none' | 'ceramic45' | 'ceramic90' | 'diagonal' | 'grass' | 'concrete' | 'solid';
export type DetailLineStyle = 'solid' | 'dashed' | 'dashdot';
export type SurfaceKind = 'indoor' | 'paved' | 'permeable';
export type BlockKind =
  | 'toilet'
  | 'sink'
  | 'shower'
  | 'kitchen_sink'
  | 'laundry_tub'
  | 'stove'
  | 'fridge'
  | 'bed_double'
  | 'bed_single'
  | 'sofa'
  | 'dining_table'
  | 'water_tank'
  | 'septic_tank'
  | 'anaerobic_filter'
  | 'soakaway';

export interface WallTypeItem {
  id: string;
  name: string;
  thickness: number;
  height: number;
  material: string;
}

export interface DoorTypeItem {
  id: string;
  name: string;
  width: number;
  height: number;
  category: DoorCategory;
  frameThickness?: number;
  material?: string;
}

export interface WindowTypeItem {
  id: string;
  name: string;
  width: number;
  height: number;
  sillHeight: number;
  category?: WindowCategory;
  material?: string;
}

export interface FloorTypeItem {
  id: string;
  name: string;
  thickness: number;
  material: string;
}

export interface RoofTypeItem {
  id: string;
  name: string;
  pitch: number; // %
  overhang: number; // m
  roofStyle?: RoofStyle;
  material: string;
}

export interface StairTypeItem {
  id: string;
  name: string;
  width: number;
  riserHeight: number;
  treadDepth: number;
  material: string;
}

export interface ColumnTypeItem {
  id: string;
  name: string;
  shape: ColumnShape;
  width: number; // m (ou diâmetro se circular)
  depth: number; // m (ou diâmetro se circular)
  material: string;
}

export interface RailingTypeItem {
  id: string;
  name: string;
  height: number; // m
  style: RailingStyle;
  postSpacing: number; // m
  thickness: number; // m
  material: string;
}

export interface WallElement {
  id: string;
  type: 'wall';
  start: Point2D;
  end: Point2D;
  thickness: number; // em metros (ex: 0.15)
  height: number; // em metros (ex: 2.80) quando não conectada a topLevelId
  baseOffset?: number; // deslocamento vertical da base (ex: -0.90m para muro em desnível)
  topLevelId?: string | null; // restrição superior (Top Constraint)
  topOffset?: number; // deslocamento relativo ao nível superior
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface DoorElement {
  id: string;
  type: 'door';
  wallId: string;
  offsetRatio: number; // 0.0 a 1.0 ao longo da parede hospedeira
  width: number; // em metros (ex: 0.80)
  height: number; // em metros (ex: 2.10)
  flipFacing: boolean; // inverte lado de abertura
  flipHand: boolean; // inverte mão esquerda/direita
  category?: DoorCategory; // Giro | Dupla | Correr | Pivotante | VaoLivre
  tagCode?: string; // ex: P1, P2
  showTag?: boolean;
  tagOffset?: Point2D; // deslocamento manual em metros aplicado pelo usuário ao arrastar a tag
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface WindowElement {
  id: string;
  type: 'window';
  wallId: string;
  offsetRatio: number;
  width: number; // ex: 1.20
  height: number; // ex: 1.00
  sillHeight: number; // peitoril ex: 1.10
  category?: WindowCategory; // Correr | Basculante | Fixo
  tagCode?: string; // ex: J1, J2
  showTag?: boolean;
  showSillInTag?: boolean; // padrão false (oculto); quando true exibe altura do peitoril ao lado da tag (ex: 1.10)
  tagOffset?: Point2D; // deslocamento manual em metros aplicado pelo usuário ao arrastar a tag
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface FloorElement {
  id: string;
  type: 'floor';
  polygon: Point2D[];
  thickness: number; // ex: 0.10
  elevationOffset: number; // ex: 0.00 ou -0.05
  hatchPattern?: HatchPattern; // none | ceramic45 | ceramic90 | grass | concrete
  hatchSpacing?: number; // espaçamento em m (ex: 0.45m)
  surfaceKind?: SurfaceKind; // indoor (construída) | paved (pavimentada) | permeable (permeável/grama)
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface RoofElement {
  id: string;
  type: 'roof';
  polygon: Point2D[];
  pitch: number; // inclinação em % (ex: 30 = 30%)
  overhang: number; // beiral ex: 0.60
  roofStyle?: RoofStyle; // flat | shed (1 água) | gable (2 águas) | hip (4 águas)
  slopeDirectionDeg?: number; // orientação da água / cumeeira em graus (0, 90, 180, 270)
  baseOffset?: number; // altura de base relativa ao nível (se omitido usa o pé-direito do nível)
  thickness?: number; // espessura da estrutura/telha (m)
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface ColumnElement {
  id: string;
  type: 'column';
  position: Point2D;
  shape: ColumnShape;
  width: number; // m
  depth: number; // m
  rotation?: number; // em graus
  height: number; // m (quando desconectado)
  baseOffset?: number;
  topLevelId?: string | null;
  topOffset?: number;
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface StairElement {
  id: string;
  type: 'stair';
  start: Point2D;
  end: Point2D;
  width: number; // ex: 0.90
  riserHeight: number; // espelho ex: 0.175
  treadDepth: number; // piso ex: 0.28
  stepsCount: number;
  layout?: StairLayout; // straight | l-shaped | u-shaped
  turnDirection?: 'left' | 'right'; // sentido da curva em L ou U
  totalRise?: number; // altura total a vencer (m) quando desconectada
  baseOffset?: number; // deslocamento da base (m)
  topLevelId?: string | null; // nível de chegada conectado
  landingDepth?: number; // profundidade do patamar (m)
  hasRailing?: boolean; // guarda-corpo integrado na escada
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface RailingElement {
  id: string;
  type: 'railing';
  points: Point2D[];
  height: number; // ex: 1.05m
  style: RailingStyle; // bars | glass | parapet (mureta)
  postSpacing: number; // ex: 1.20m
  thickness?: number; // ex: 0.05m metálico ou 0.12m mureta
  baseOffset?: number;
  levelId: string;
  pinned?: boolean;
  typeName?: string;
  material?: string;
}

export interface RoomElement {
  id: string;
  type: 'room';
  name: string;
  polygon: Point2D[];
  areaM2: number;
  levelId: string;
  pinned?: boolean;
  number?: string;
  finishFloor?: string;
  finishWall?: string;
  /** Deslocamento manual em metros da etiqueta (nome + m²) do ambiente ao arrastar o texto */
  labelOffset?: Point2D;
}

export interface RoomSeparatorElement {
  id: string;
  type: 'roomSeparator';
  start: Point2D;
  end: Point2D;
  levelId: string;
  pinned?: boolean;
}

export interface DimensionReference {
  wallId: string;
  face: 'wall_ext' | 'wall_int' | 'wall_center';
  anchorKind: 'start' | 'end' | 'face';
  alongRatio: number;
  /** Deslocamento longitudinal exato em metros além de start/end (ex.: -0.075m na quina externa de canto em L) */
  alongOffsetM?: number;
}

export interface DimensionElement {
  id: string;
  type: 'dimension';
  start: Point2D;
  end: Point2D;
  offset: number;
  levelId: string;
  view?: 'plan' | 'section' | 'sitePlan';
  sectionId?: string;
  startRef?: DimensionReference;
  endRef?: DimensionReference;
  pinned?: boolean;
}

export interface SectionElement {
  id: string;
  type: 'section';
  start: Point2D;
  end: Point2D;
  name: string;
  farClipDepth: number; // profundidade do corte em metros
  direction?: 1 | -1; // 1 = +normal, -1 = -normal
  levelId: string;
  pinned?: boolean;
}

export interface BlockElement {
  id: string;
  type: 'block';
  blockType: BlockKind;
  position: Point2D;
  rotation: number; // graus
  width: number;
  depth: number;
  height: number;
  elevationOffset?: number; // deslocamento vertical relativo ao nível (ex: 2.95m p/ caixa d'água)
  label?: string;
  levelId: string;
  pinned?: boolean;
}

export interface SpotElevationElement {
  id: string;
  type: 'spotElevation';
  position: Point2D;
  elevation: number; // cota em metros (ex: 0.00, -0.05, +2.80)
  autoCompute?: boolean;
  label?: string;
  levelId: string;
  view?: 'plan' | 'section' | 'sitePlan';
  sectionId?: string;
  pinned?: boolean;
}

export interface TextNoteElement {
  id: string;
  type: 'textNote';
  position: Point2D;
  text: string;
  fontSize: number; // px base (ex: 12)
  color?: string;
  rotation?: number;
  levelId: string;
  view?: 'plan' | 'sitePlan';
  pinned?: boolean;
}

export interface DetailLineElement {
  id: string;
  type: 'detailLine';
  start: Point2D;
  end: Point2D;
  lineStyle: DetailLineStyle;
  color?: string;
  lineWidth?: number;
  levelId: string;
  pinned?: boolean;
}

export interface FilledRegionElement {
  id: string;
  type: 'filledRegion';
  polygon: Point2D[];
  pattern: HatchPattern;
  spacing: number; // em metros (ex: 0.45m para cerâmica)
  color?: string;
  opacity?: number;
  surfaceKind?: SurfaceKind; // indoor | paved | permeable (alimenta Quadro de Áreas)
  levelId: string;
  pinned?: boolean;
}

export interface NorthArrowElement {
  id: string;
  type: 'northArrow';
  position: Point2D;
  rotation: number; // graus (0 = Norte para cima/+Y)
  scale?: number;
  levelId: string;
  pinned?: boolean;
}

export interface SiteBoundaryElement {
  id: string;
  type: 'siteBoundary';
  polygon: Point2D[];
  streetName?: string; // ex: "RUA GOVERNADOR LEONEL BRIZOLA"
  streetSide?: 'top' | 'bottom' | 'left' | 'right';
  leftNeighbor?: string; // ex: "LOTE 3"
  rightNeighbor?: string; // ex: "LOTE 5"
  backNeighbor?: string; // ex: "FUNDOS"
  lotNumber?: string; // ex: "LOTE 4"
  blockNumber?: string; // ex: "QUADRA 530"
  /** Customizações de cotas automáticas (divisas/recuos) editadas ou ocultadas na Planta de Situação */
  autoDimOverrides?: Record<string, { offset?: number; hidden?: boolean }>;
  levelId: string;
  pinned?: boolean;
}

export interface SanitationUnitSpec {
  capacity: string; // ex: "5 PESSOAS"
  length: string; // C (m) ou "-"
  diameter: string; // Ø (m)
  height: string; // ALT. (m)
  volume: string; // VOL. (ex: "1.413L")
}

export interface ProjectInfo {
  municipalityHeader: string;
  projectDescription: string;
  clientName: string;
  clientCpf: string;
  authorName: string;
  authorTitle: string;
  authorRegistry: string;
  address: string;
  legalDeclaration: string;
  defaultDate: string;
  lotAreaOverrideM2?: number; // opcional se o usuário quiser informar a área de escritura manualmente
  sanitation: {
    septic: SanitationUnitSpec;
    filter: SanitationUnitSpec;
    soakaway: SanitationUnitSpec;
  };
}

export type BIMElement =
  | WallElement
  | DoorElement
  | WindowElement
  | FloorElement
  | RoofElement
  | ColumnElement
  | BlockElement
  | StairElement
  | RailingElement
  | RoomElement
  | RoomSeparatorElement
  | DimensionElement
  | SpotElevationElement
  | TextNoteElement
  | DetailLineElement
  | FilledRegionElement
  | NorthArrowElement
  | SiteBoundaryElement
  | SectionElement;

export interface BIMLevel {
  id: string;
  name: string;
  elevation: number;
  height: number;
}

export type SheetSize = 'A1' | 'A2' | 'A3' | 'A4';
export type SheetOrientation = 'landscape' | 'portrait';
export type ViewportScale = '1:25' | '1:50' | '1:100' | '1:200';
export type ViewportType = 'plan' | 'section' | 'elevation' | 'sitePlan' | '3d';
export type VisualStyle = 'wireframe' | 'hiddenLine' | 'shaded' | 'consistentColors' | 'realistic';

export interface CropBox2D {
  minX: number; // metros (Plan/SitePlan: X mundial; Section/Elevation: U horizontal)
  maxX: number;
  minY: number; // metros (Plan/SitePlan: Y mundial; Section/Elevation: Z elevação)
  maxY: number;
}

export type ViewCategoryKey =
  | 'blocks'
  | 'dimensions'
  | 'openingTags'
  | 'spotElevations'
  | 'rooms'
  | 'hatches'
  | 'sections'
  | 'lowerRoofs'
  | 'textNotes';

export interface ViewSettings {
  scale: ViewportScale;
  visualStyle: VisualStyle;
  /** Extensões — Região de Recorte (Crop Region estilo Autodesk Revit) */
  cropEnabled?: boolean;
  cropVisible?: boolean;
  cropBox?: CropBox2D;
  annotationCrop?: boolean;
  annotationCropOffsetM?: number;
  /** Visibilidade por Categoria (VG / VV) específica desta vista (false = oculto só nesta vista) */
  categoryVisibility?: Partial<Record<ViewCategoryKey, boolean>>;
  /** Dados de Identidade — Título personalizado exibido na Folha e no PDF */
  titleOnSheet?: string;
}

/**
 * Sobreposições de visibilidade por vista (estilo Autodesk Revit: Ocultar na Vista / Mostrar em Outra Vista).
 * Persistidas por chave de vista ("plan:<levelId>", "sitePlan", "section:<sectionId>").
 */
export interface ViewVisibilityOverride {
  hiddenIds: string[];
  shownIds: string[];
}

export interface SheetViewport {
  id: string;
  type: ViewportType;
  targetId?: string; // id do level, id da section ou direção da fachada ('south' | 'north' | 'east' | 'west')
  name: string;
  scale: ViewportScale;
  x: number; // posição X na prancha em mm (relativa à margem interna)
  y: number; // posição Y na prancha em mm (relativa à margem interna)
  width: number; // largura da viewport em mm
  height: number; // altura da viewport em mm
}

export interface SheetStamp {
  projectTitle: string; // Objeto / descrição da obra (Bloco 3)
  clientName: string; // Nome do Proprietário (Bloco 7)
  authorName: string; // Nome do Autor / Responsável Técnico (Blocos 4 e 6)
  sheetNumber: string; // Nº Prancha (ex: "ÚNICA" ou "01/01")
  sheetTitle: string; // Plantas / Conteúdo da prancha (Bloco 2)
  date: string; // Data (ex: "MAIO / 2026")
  scale: string; // Escala (ex: "INDICADA")
  // Campos adicionais do Carimbo Padrão Prefeitura (ABNT NBR 13142 - 185×287mm)
  municipalityHeader?: string; // Órgão aprovador / Prefeitura (Bloco 1, ex: "PMM")
  authorTitle?: string; // Título profissional (ex: "ENGENHEIRO CIVIL")
  authorRegistry?: string; // Nº Registro CREA / CAU
  address?: string; // Endereço completo do imóvel / obra
  legalDeclaration?: string; // Declaração legal / termo de responsabilidade
  clientCpf?: string; // CPF / CNPJ do proprietário
}

export interface Sheet {
  id: string;
  name: string;
  size: SheetSize;
  orientation: SheetOrientation;
  stamp: SheetStamp;
  viewports: SheetViewport[];
  showSchedules: boolean;
  showAreaSchedule?: boolean; // Quadro de Áreas Urbanísticas (TO, TP, Permeabilidade)
  showSanitationSchedule?: boolean; // Tabela Fossa, Filtro e Sumidouro
  schedulePosition?: { x: number; y: number };
}

export interface OpenViewTab {
  id: string; // ex: 'plan:lvl-ground', '3d', 'section:sec-1', 'elevation:south', 'sitePlan', 'sheet:sheet-1'
  type: 'plan' | '3d' | 'section' | 'elevation' | 'sitePlan' | 'sheet';
  targetId?: string;
  label: string;
  pinned?: boolean;
}

