import type {
  BIMLevel,
  Point2D,
  ProjectInfo,
  SanitationUnitSpec,
  WallElement,
  FloorElement,
  RoomElement,
  FilledRegionElement,
  SiteBoundaryElement,
  BlockElement,
} from '../types';

export interface FloorBuiltBreakdown {
  levelId: string;
  label: string;
  areaM2: number;
}

export interface UrbanMetricsResult {
  hasLotBoundary: boolean;
  lotAreaM2: number;
  floorBreakdowns: FloorBuiltBreakdown[];
  totalBuiltM2: number;
  groundFootprintM2: number;
  freeAreaM2: number;
  occupancyRatePct: number; // TO (%)
  permeableAreaM2: number;
  pavedAreaM2: number;
  permeabilityRatePct: number; // TP (%)
  pavingRatePct: number; // Taxa de Pavimentação (%)
  rows: { label: string; value: string }[];
}

export interface SanitationTableRow {
  unit: 'FOSSA' | 'FILTRO' | 'SUMID.';
  spec: SanitationUnitSpec;
}

/**
 * Calcula a área em m² de um polígono 2D pela fórmula do cadarço (Shoelace).
 */
export function computePolygonAreaM2(polygon: Point2D[]): number {
  if (!polygon || polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const j = (i + 1) % polygon.length;
    sum += polygon[i].x * polygon[j].y - polygon[j].x * polygon[i].y;
  }
  return Math.abs(sum) / 2;
}

function formatAreaBR(val: number): string {
  return `${val.toFixed(2).replace('.', ',')} m²`;
}

function formatPctBR(val: number): string {
  return `${val.toFixed(3).replace('.', ',')} %`;
}

/**
 * Calcula automaticamente o Quadro de Áreas Urbanísticas no padrão de prefeitura brasileiro
 * (Área do Terreno, Construção por Pavimento, Total, Área Livre, TO, Permeável, Pavimentada, TP e Taxa de Pavimentação).
 */
export function computeUrbanMetrics(
  elements: {
    walls: WallElement[];
    floors?: FloorElement[];
    rooms: RoomElement[];
    filledRegions?: FilledRegionElement[];
    siteBoundaries?: SiteBoundaryElement[];
  },
  levels: BIMLevel[],
  projectInfo?: ProjectInfo
): UrbanMetricsResult {
  const sites = elements.siteBoundaries || [];
  const drawnLotArea = sites.reduce((acc, s) => acc + computePolygonAreaM2(s.polygon), 0);
  const overrideLot =
    projectInfo?.lotAreaOverrideM2 && projectInfo.lotAreaOverrideM2 > 0
      ? projectInfo.lotAreaOverrideM2
      : 0;
  const lotAreaM2 = drawnLotArea > 0.1 ? drawnLotArea : overrideLot;
  const hasLotBoundary = drawnLotArea > 0.1 || overrideLot > 0;

  const floors = elements.floors || [];
  const regions = elements.filledRegions || [];

  // Ordenar níveis por elevação crescente (ignorando níveis de cobertura sem construção)
  const sortedLevels = [...levels].sort((a, b) => a.elevation - b.elevation);
  const floorBreakdowns: FloorBuiltBreakdown[] = [];

  sortedLevels.forEach((lvl, idx) => {
    const lvlRooms = elements.rooms.filter((r) => r.levelId === lvl.id);
    const lvlIndoorFloors = floors.filter(
      (f) =>
        f.levelId === lvl.id &&
        f.surfaceKind !== 'permeable' &&
        f.surfaceKind !== 'paved' &&
        f.hatchPattern !== 'grass'
    );

    let area = 0;
    if (lvlRooms.length > 0) {
      area = lvlRooms.reduce((acc, r) => acc + Math.max(0, r.areaM2 || 0), 0);
    } else if (lvlIndoorFloors.length > 0) {
      area = lvlIndoorFloors.reduce((acc, f) => acc + computePolygonAreaM2(f.polygon), 0);
    } else {
      // Fallback: se houver paredes fechando um perímetro sem room/floor, estima pela caixa das paredes
      const lvlWalls = elements.walls.filter((w) => w.levelId === lvl.id);
      if (lvlWalls.length >= 3) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        lvlWalls.forEach((w) => {
          minX = Math.min(minX, w.start.x, w.end.x);
          maxX = Math.max(maxX, w.start.x, w.end.x);
          minY = Math.min(minY, w.start.y, w.end.y);
          maxY = Math.max(maxY, w.start.y, w.end.y);
        });
        if (Number.isFinite(minX)) {
          area = Math.max(0, (maxX - minX) * (maxY - minY));
        }
      }
    }

    if (area > 0.05 || idx === 0) {
      const ordinal = `${idx + 1}º PAVIMENTO`;
      floorBreakdowns.push({
        levelId: lvl.id,
        label: `CONSTRUÇÃO ${ordinal}`,
        areaM2: area,
      });
    }
  });

  const totalBuiltM2 = floorBreakdowns.reduce((acc, fb) => acc + fb.areaM2, 0);
  // Projeção ocupada no solo = maior projeção entre os pavimentos (ou térreo)
  const groundFootprintM2 = floorBreakdowns.length > 0 ? floorBreakdowns[0].areaM2 : 0;

  // Áreas explicitamente marcadas como Pavimentadas ou Permeáveis (em pisos ou hachuras)
  const explicitPaved =
    floors
      .filter((f) => f.surfaceKind === 'paved')
      .reduce((acc, f) => acc + computePolygonAreaM2(f.polygon), 0) +
    regions
      .filter((r) => r.surfaceKind === 'paved')
      .reduce((acc, r) => acc + computePolygonAreaM2(r.polygon), 0);

  const explicitPermeable =
    floors
      .filter((f) => f.surfaceKind === 'permeable' || (!f.surfaceKind && f.hatchPattern === 'grass'))
      .reduce((acc, f) => acc + computePolygonAreaM2(f.polygon), 0) +
    regions
      .filter((r) => r.surfaceKind === 'permeable' || (!r.surfaceKind && r.pattern === 'grass'))
      .reduce((acc, r) => acc + computePolygonAreaM2(r.polygon), 0);

  const freeAreaM2 = lotAreaM2 > 0 ? Math.max(0, lotAreaM2 - groundFootprintM2) : 0;
  const pavedAreaM2 = explicitPaved;
  // Se o usuário não desenhou regiões permeáveis explícitas, assume o remanescente livre não pavimentado do terreno
  const permeableAreaM2 =
    explicitPermeable > 0.05
      ? explicitPermeable
      : lotAreaM2 > 0
        ? Math.max(0, freeAreaM2 - pavedAreaM2)
        : 0;

  const occupancyRatePct = lotAreaM2 > 0 ? (groundFootprintM2 / lotAreaM2) * 100 : 0;
  const permeabilityRatePct = lotAreaM2 > 0 ? (permeableAreaM2 / lotAreaM2) * 100 : 0;
  const pavingRatePct = lotAreaM2 > 0 ? (pavedAreaM2 / lotAreaM2) * 100 : 0;

  const rows: { label: string; value: string }[] = [
    { label: 'ÁREA DO TERRENO', value: formatAreaBR(lotAreaM2) },
    ...floorBreakdowns.map((fb) => ({ label: fb.label, value: formatAreaBR(fb.areaM2) })),
    { label: 'ÁREA TOTAL DE CONSTRUÇÃO', value: formatAreaBR(totalBuiltM2) },
    { label: 'ÁREA LIVRE', value: formatAreaBR(freeAreaM2) },
    { label: 'TAXA DE OCUPAÇÃO', value: formatPctBR(occupancyRatePct) },
    { label: 'ÁREA PERMEÁVEL', value: formatAreaBR(permeableAreaM2) },
    { label: 'ÁREA PAVIMENTADA', value: formatAreaBR(pavedAreaM2) },
    { label: 'TAXA DE PERMEABILIDADE', value: formatPctBR(permeabilityRatePct) },
    { label: 'TAXA DE PAVIMENTAÇÃO', value: formatPctBR(pavingRatePct) },
  ];

  return {
    hasLotBoundary,
    lotAreaM2,
    floorBreakdowns,
    totalBuiltM2,
    groundFootprintM2,
    freeAreaM2,
    occupancyRatePct,
    permeableAreaM2,
    pavedAreaM2,
    permeabilityRatePct,
    pavingRatePct,
    rows,
  };
}

export const DEFAULT_PROJECT_INFO: ProjectInfo = {
  municipalityHeader: 'PREFEITURA',
  projectDescription: 'PROJETO ARQUITETÔNICO RESIDENCIAL UNIFAMILIAR',
  clientName: 'NOME DO PROPRIETÁRIO',
  clientCpf: '',
  authorName: 'NOME DO RESPONSÁVEL TÉCNICO',
  authorTitle: 'ENGENHEIRO CIVIL / ARQUITETO',
  authorRegistry: '',
  address: '',
  legalDeclaration:
    'Declaro sob as penas da lei que este projeto será fielmente executado conforme normas técnicas vigentes, sem prejuízo das demais cominações legais cíveis, administrativas e criminais quanto à regularidade das declarações prestadas.',
  defaultDate: 'MAIO / 2026',
  sanitation: {
    septic: { capacity: '5 PESSOAS', length: '-', diameter: '1,00', height: '1,80', volume: '1.413L' },
    filter: { capacity: '5 PESSOAS', length: '-', diameter: '1,00', height: '1,50', volume: '1.170L' },
    soakaway: { capacity: '5 PESSOAS', length: '1,50', diameter: '1,00', height: '2,00', volume: '1.570L' },
  },
};

/**
 * Monta as 3 linhas da Tabela de Fossa, Filtro e Sumidouro, integrando dimensões dos blocos inseridos
 * caso o usuário ainda esteja usando os valores padrão.
 */
export function buildSanitationRows(
  projectInfo?: ProjectInfo,
  blocks?: BlockElement[]
): SanitationTableRow[] {
  const base = projectInfo?.sanitation || DEFAULT_PROJECT_INFO.sanitation;
  const septicBlk = (blocks || []).find((b) => b.blockType === 'septic_tank');
  const filterBlk = (blocks || []).find((b) => b.blockType === 'anaerobic_filter');
  const soakBlk = (blocks || []).find((b) => b.blockType === 'soakaway');

  const computeCylVolL = (d: number, h: number) =>
    `${Math.round(Math.PI * (d / 2) * (d / 2) * h * 1000).toLocaleString('pt-BR')}L`;

  const septicSpec: SanitationUnitSpec =
    septicBlk && base.septic.diameter === DEFAULT_PROJECT_INFO.sanitation.septic.diameter
      ? {
          ...base.septic,
          diameter: septicBlk.width.toFixed(2).replace('.', ','),
          height: septicBlk.height.toFixed(2).replace('.', ','),
          volume: computeCylVolL(septicBlk.width, septicBlk.height),
        }
      : base.septic;

  const filterSpec: SanitationUnitSpec =
    filterBlk && base.filter.diameter === DEFAULT_PROJECT_INFO.sanitation.filter.diameter
      ? {
          ...base.filter,
          diameter: filterBlk.width.toFixed(2).replace('.', ','),
          height: filterBlk.height.toFixed(2).replace('.', ','),
          volume: computeCylVolL(filterBlk.width, filterBlk.height),
        }
      : base.filter;

  const soakSpec: SanitationUnitSpec =
    soakBlk && base.soakaway.diameter === DEFAULT_PROJECT_INFO.sanitation.soakaway.diameter
      ? {
          ...base.soakaway,
          diameter: soakBlk.width.toFixed(2).replace('.', ','),
          height: soakBlk.height.toFixed(2).replace('.', ','),
          volume: computeCylVolL(soakBlk.width, soakBlk.height),
        }
      : base.soakaway;

  return [
    { unit: 'FOSSA', spec: septicSpec },
    { unit: 'FILTRO', spec: filterSpec },
    { unit: 'SUMID.', spec: soakSpec },
  ];
}
