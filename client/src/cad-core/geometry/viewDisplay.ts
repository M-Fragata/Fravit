import type {
  CropBox2D,
  ViewCategoryKey,
  ViewportScale,
  ViewportType,
  ViewSettings,
  ViewVisibilityOverride,
  VisualStyle,
} from '../types';

export interface VisualStyleOption {
  id: VisualStyle;
  label: string;
  shortLabel: string;
  description: string;
}

export const VISUAL_STYLE_OPTIONS: VisualStyleOption[] = [
  {
    id: 'wireframe',
    label: 'Estrutura de Arame',
    shortLabel: 'Arame',
    description: 'Apenas linhas e arestas transparentes sem preenchimento',
  },
  {
    id: 'hiddenLine',
    label: 'Linha Oculta (P&B)',
    shortLabel: 'Linha Oculta',
    description: 'Desenho técnico preto e branco limpo com faces opacas (padrão NBR)',
  },
  {
    id: 'shaded',
    label: 'Sombreado',
    shortLabel: 'Sombreado',
    description: 'Cores dos materiais com sombreamento de luz direcional',
  },
  {
    id: 'consistentColors',
    label: 'Cores Consistentes',
    shortLabel: 'Cores Consist.',
    description: 'Cores uniformes por material sem escurecimento de sombra',
  },
  {
    id: 'realistic',
    label: 'Realista',
    shortLabel: 'Realista',
    description: 'Materiais com iluminação realista, reflexos sutis e sombras projetadas',
  },
];

export const VIEW_SCALE_OPTIONS: ViewportScale[] = ['1:25', '1:50', '1:100', '1:200'];

export interface ViewCategoryOption {
  key: ViewCategoryKey;
  label: string;
  views: ViewportType[];
}

export const VIEW_CATEGORY_OPTIONS: ViewCategoryOption[] = [
  { key: 'blocks', label: 'Mobiliário / Blocos', views: ['plan', 'sitePlan'] },
  { key: 'dimensions', label: 'Cotas', views: ['plan', 'section', 'sitePlan'] },
  { key: 'openingTags', label: 'Tags de Esquadrias', views: ['plan'] },
  { key: 'spotElevations', label: 'Cotas de Nível', views: ['plan', 'section'] },
  { key: 'rooms', label: 'Ambientes (Nomes/m²)', views: ['plan', 'section'] },
  { key: 'hatches', label: 'Hachuras', views: ['plan'] },
  { key: 'sections', label: 'Linhas de Corte', views: ['plan'] },
  { key: 'lowerRoofs', label: 'Telhados Inferiores', views: ['plan'] },
  { key: 'textNotes', label: 'Textos Livres', views: ['plan', 'sitePlan'] },
];

export function isCategoryVisibleInView(
  cfg: ViewSettings | undefined,
  category: ViewCategoryKey
): boolean {
  if (!cfg?.categoryVisibility) return true;
  return cfg.categoryVisibility[category] !== false;
}

export function getDefaultAnnotationCropOffsetM(scale: ViewportScale): number {
  switch (scale) {
    case '1:25':
      return 0.75;
    case '1:50':
      return 1.25;
    case '1:100':
      return 2.1;
    case '1:200':
      return 3.6;
    default:
      return 1.25;
  }
}

export function getAnnotationCropBox(
  cropBox: CropBox2D,
  scale: ViewportScale,
  annotationCrop?: boolean,
  offsetM?: number
): CropBox2D {
  if (!annotationCrop) return cropBox;
  const pad = Math.max(0.1, offsetM ?? getDefaultAnnotationCropOffsetM(scale));
  return {
    minX: cropBox.minX - pad,
    maxX: cropBox.maxX + pad,
    minY: cropBox.minY - pad,
    maxY: cropBox.maxY + pad,
  };
}

export function normalizeCropBox(box: CropBox2D, minSpan = 1.0): CropBox2D {
  let minX = Math.min(box.minX, box.maxX);
  let maxX = Math.max(box.minX, box.maxX);
  let minY = Math.min(box.minY, box.maxY);
  let maxY = Math.max(box.minY, box.maxY);
  if (maxX - minX < minSpan) {
    const cx = (minX + maxX) / 2;
    minX = cx - minSpan / 2;
    maxX = cx + minSpan / 2;
  }
  if (maxY - minY < minSpan) {
    const cy = (minY + maxY) / 2;
    minY = cy - minSpan / 2;
    maxY = cy + minSpan / 2;
  }
  return {
    minX: Number(minX.toFixed(3)),
    maxX: Number(maxX.toFixed(3)),
    minY: Number(minY.toFixed(3)),
    maxY: Number(maxY.toFixed(3)),
  };
}

export function resolveCroppedBounds<
  T extends { minX: number; maxX: number; minY: number; maxY: number; widthM: number; heightM: number; cx: number; cy: number }
>(naturalBounds: T, cfg: ViewSettings | undefined): T {
  if (!cfg?.cropEnabled || !cfg.cropBox) return naturalBounds;
  const b = normalizeCropBox(cfg.cropBox, 0.5);
  const eff = cfg.annotationCrop
    ? getAnnotationCropBox(b, cfg.scale, true, cfg.annotationCropOffsetM)
    : b;
  const widthM = Math.max(0.5, eff.maxX - eff.minX);
  const heightM = Math.max(0.5, eff.maxY - eff.minY);
  return {
    ...naturalBounds,
    minX: eff.minX,
    maxX: eff.maxX,
    minY: eff.minY,
    maxY: eff.maxY,
    widthM,
    heightM,
    cx: (eff.minX + eff.maxX) / 2,
    cy: (eff.minY + eff.maxY) / 2,
  };
}

export function getViewKey(type: ViewportType, targetId?: string): string {
  if (type === '3d') return '3d';
  if (type === 'sitePlan') return 'sitePlan';
  return `${type}:${targetId || 'default'}`;
}

export function getDefaultViewSettings(type: ViewportType): ViewSettings {
  if (type === 'sitePlan') {
    return { scale: '1:200', visualStyle: 'hiddenLine' };
  }
  if (type === '3d') {
    return { scale: '1:50', visualStyle: 'realistic' };
  }
  // Plantas, Cortes e Fachadas abrem em Modo Papel Revit (Linha Oculta P&B) por padrão
  return { scale: '1:50', visualStyle: 'hiddenLine' };
}

export function resolveViewSettings(
  viewSettings: Record<string, ViewSettings> | undefined,
  type: ViewportType,
  targetId?: string
): ViewSettings {
  const key = getViewKey(type, targetId);
  const defaults = getDefaultViewSettings(type);
  const found = viewSettings?.[key];
  if (!found) return defaults;
  return {
    ...found,
    scale: found.scale || defaults.scale,
    visualStyle: found.visualStyle || defaults.visualStyle,
  };
}

/**
 * Fator de escala anotativa no padrão Revit (base 1:50 = 1.0):
 * Em escalas menores (1:100, 1:200), cotas/tags/textos crescem proporcionalmente ao modelo
 * para manter legibilidade constante no papel; em 1:25 ficam mais finos e detalhados.
 */
export function getAnnotationScaleFactor(scale: ViewportScale): number {
  switch (scale) {
    case '1:25':
      return 0.65;
    case '1:50':
      return 1.0;
    case '1:100':
      return 1.5;
    case '1:200':
      return 2.1;
    default:
      return 1.0;
  }
}

export function getVisualStyleMeta(style: VisualStyle): VisualStyleOption {
  return VISUAL_STYLE_OPTIONS.find((o) => o.id === style) || VISUAL_STYLE_OPTIONS[2];
}

/**
 * Calibração tipográfica única ABNT NBR 6492 / Prefeitura em MILÍMETROS REAIS NO PAPEL.
 * Compartilhada igualmente entre:
 * - Editor interativo (Plantas e Cortes via paperMmToPx)
 * - Folha na tela (SheetView SVG em viewBox mm)
 * - Exportação PDF 1:1 (pdfExportService via paperMmToPdfPt)
 */
export const PAPER_MM_SPEC = {
  // Cotas técnicas (Revit / NBR)
  dimFont: 2.0,
  dimTick: 0.95,
  dimOvershoot: 1.15,
  dimExtOvershoot: 1.15,
  dimTextOffset: 1.35,

  // Tags de esquadrias (fração vertical 80 / 2.10 + peitoril)
  openingFont: 1.7,
  openingSillFont: 1.45,
  openingLineHalfW: 2.0,

  // Ambientes (Planta Baixa)
  roomTitleFont: 2.4,
  roomAreaFont: 2.0,
  roomLineGap: 2.6,

  // Ambientes (Cortes)
  sectionRoomTitleFont: 2.1,
  sectionRoomAreaFont: 1.75,
  sectionRoomLineGap: 2.3,

  // Cotas de nível (Spot Elevations NBR 6492)
  spotRadius: 1.6,
  spotFont: 2.0,
  spotLabelFont: 1.5,

  // Símbolo de corte (4 / A101)
  sectionMarkerRadius: 3.5,
  sectionTopFont: 2.2,
  sectionBottomFont: 1.75,

  // Seta de norte
  northRadius: 4.5,
  northFont: 2.6,

  // Textos livres, terreno e cobertura (Planta de Situação calibrada em mm reais de papel)
  textNoteBaseFont: 2.2,
  siteEdgeFont: 2.0,
  siteStreetFont: 2.4,
  siteNeighborFont: 2.0,
  siteSetbackFont: 1.9,
  siteInfraFont: 1.45,
  siteNorthRadius: 3.6,
  siteNorthFont: 2.2,
  roofSlopeFont: 1.8,
  stairLabelFont: 1.9,
} as const;

export function getScaleDenominator(scale: ViewportScale): number {
  switch (scale) {
    case '1:25':
      return 25;
    case '1:50':
      return 50;
    case '1:100':
      return 100;
    case '1:200':
      return 200;
    default:
      return 50;
  }
}

/**
 * Converte milímetros reais no papel para metros no espaço do modelo, conforme a escala da vista.
 * Ex.: 2.0 mm no papel em 1:100 = 0.20 m no modelo; em 1:50 = 0.10 m no modelo.
 */
export function paperMmToWorldM(mm: number, scale: ViewportScale): number {
  return mm * (getScaleDenominator(scale) / 1000);
}

/**
 * Converte milímetros reais no papel para pixels na tela do Editor (padrão Autodesk Revit):
 * cresce no Zoom In e encolhe no Zoom Out junto com o desenho!
 */
export function paperMmToPx(mm: number, scale: ViewportScale, zoomPxPerMeter: number): number {
  return paperMmToWorldM(mm, scale) * zoomPxPerMeter;
}

/**
 * Converte milímetros reais no papel para pontos tipográficos do jsPDF (1 mm = 2.83465 pt),
 * garantindo fidelidade 1:1 entre o SVG da Folha e o PDF exportado.
 */
export function paperMmToPdfPt(mm: number): number {
  return Math.round(mm * 2.83465 * 100) / 100;
}

/**
 * Chave padronizada de visibilidade por vista ("plan:<levelId>", "sitePlan", "section:<sectionId>").
 */
export function getViewVisibilityKey(
  viewType: 'plan' | 'sitePlan' | 'section' | 'elevation' | '3d',
  targetId?: string
): string {
  if (viewType === 'sitePlan') return 'sitePlan';
  if (viewType === '3d') return '3d';
  return targetId ? `${viewType}:${targetId}` : viewType;
}

export function isElementHiddenInView(
  id: string,
  viewKey: string,
  viewVisibility?: Record<string, ViewVisibilityOverride>
): boolean {
  const ov = viewVisibility?.[viewKey];
  return Boolean(ov?.hiddenIds?.includes(id));
}

export function isElementForceShownInView(
  id: string,
  viewKey: string,
  viewVisibility?: Record<string, ViewVisibilityOverride>
): boolean {
  const ov = viewVisibility?.[viewKey];
  return Boolean(ov?.shownIds?.includes(id));
}

export function resolveElementViewVisibility(
  id: string,
  viewKey: string,
  viewVisibility: Record<string, ViewVisibilityOverride> | undefined,
  defaultVisible: boolean
): boolean {
  if (isElementHiddenInView(id, viewKey, viewVisibility)) return false;
  if (isElementForceShownInView(id, viewKey, viewVisibility)) return true;
  return defaultVisible;
}

export function countHiddenInView(
  viewKey: string,
  viewVisibility?: Record<string, ViewVisibilityOverride>
): number {
  return viewVisibility?.[viewKey]?.hiddenIds?.length ?? 0;
}
