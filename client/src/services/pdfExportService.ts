import { jsPDF } from 'jspdf';
import type {
  BIMLevel,
  Sheet,
  WallElement,
  DoorElement,
  WindowElement,
  FloorElement,
  RoofElement,
  ColumnElement,
  StairElement,
  RailingElement,
  DimensionElement,
  SectionElement,
  RoomElement,
  BlockElement,
  SpotElevationElement,
  TextNoteElement,
  DetailLineElement,
  FilledRegionElement,
  NorthArrowElement,
  SiteBoundaryElement,
  ProjectInfo,
  ViewSettings,
  ViewVisibilityOverride,
} from '../cad-core/types';
import { computeInteriorLabelPoint } from '../cad-core/geometry/roomDetection';
import { computeStairGeometry } from '../cad-core/geometry/stairGeometry';
import { computeRoofOverlay2D } from '../cad-core/geometry/roofGeometry';
import {
  formatElevationNBR,
  formatOpeningFractionTag,
  computeDoorTagWorldPos,
  computeWindowTagWorldPos,
  computeRoofSlopeSymbolPaper,
  isBlockVisibleInFloorPlan,
  getLowerLevelRoofsVisibleInPlan,
  resolveSectionSheetReference,
} from '../cad-core/geometry/annotations2D';
import { computeDimensionLabelLayout } from '../cad-core/geometry/revitDimension';
import { generateClippedHatchSegments } from '../cad-core/geometry/hatchGeometry';
import { getBlockCatalogItem } from '../cad-core/geometry/blockLibrary';
import {
  computePlanBounds,
  computeOrthoViewProjection,
  computeSitePlanData,
} from '../cad-core/geometry/sheetProjection';
import { computeUrbanMetrics, buildSanitationRows } from '../cad-core/geometry/urbanMetrics';
import { resolveDimensionPoints } from '../cad-core/geometry/associativeDimensions';
import {
  resolveViewSettings,
  PAPER_MM_SPEC,
  paperMmToPdfPt,
  getViewVisibilityKey,
  resolveElementViewVisibility,
  isElementForceShownInView,
  isCategoryVisibleInView,
  getAnnotationCropBox,
  resolveCroppedBounds,
} from '../cad-core/geometry/viewDisplay';

const PDF_DOOR_CAT_LABELS: Record<string, string> = {
  Giro: 'Porta de Abrir',
  Dupla: 'Porta Dupla',
  Correr: 'Porta de Correr',
  Pivotante: 'Porta Pivotante',
  VaoLivre: 'Vão Livre',
};

const PDF_WIN_CAT_LABELS: Record<string, string> = {
  Correr: 'Janela de Correr',
  Basculante: 'Janela Basculante',
  Fixo: 'Vidro Fixo',
};

export const SHEET_DIMENSIONS = {
  A1: { width: 841, height: 594, leftMargin: 25, otherMargin: 10 },
  A2: { width: 594, height: 420, leftMargin: 25, otherMargin: 7 },
  A3: { width: 420, height: 297, leftMargin: 25, otherMargin: 7 },
  A4: { width: 210, height: 297, leftMargin: 25, otherMargin: 7 },
};

export const SCALE_RATIOS: Record<string, number> = {
  '1:25': 40, // 1m = 40mm no papel
  '1:50': 20, // 1m = 20mm no papel
  '1:100': 10, // 1m = 10mm no papel
  '1:200': 5, // 1m = 5mm no papel
};

/**
 * Calcula a geometria exata em milímetros do Carimbo Padrão Prefeitura / ABNT NBR 13142
 * (faixa vertical de 185 × 287 mm no canto inferior direito na A1, com adaptação proporcional p/ A2–A4).
 */
export function computeStampLayout(
  sheetWidthMm: number,
  sheetHeightMm: number,
  leftMarginMm: number,
  otherMarginMm: number
) {
  const rightMarginMm = sheetWidthMm - otherMarginMm;
  const bottomMarginMm = sheetHeightMm - otherMarginMm;
  const printableW = rightMarginMm - leftMarginMm;
  const printableH = bottomMarginMm - otherMarginMm;

  const baseW = 185;
  const baseH = 287;
  const widthMm = Math.min(baseW, printableW);
  const scaleH = Math.min(1, (printableH * 0.65) / baseH);
  const heightMm = Math.round(baseH * scaleH * 10) / 10;
  const xMm = rightMarginMm - widthMm;
  const yMm = bottomMarginMm - heightMm;

  return {
    widthMm,
    heightMm,
    xMm,
    yMm,
    scaleH,
    rows: {
      hHeader: 100 * scaleH,
      hMeta: 22 * scaleH,
      hDesc: 45 * scaleH,
      hTech: 26 * scaleH,
      hDecl: 34 * scaleH,
      hAuthorSign: 30 * scaleH,
      hOwnerSign: 30 * scaleH,
    },
  };
}

export const pdfExportService = {
  exportSheetToPDF: (
    sheet: Sheet,
    elements: {
      walls: WallElement[];
      doors: DoorElement[];
      windows: WindowElement[];
      floors?: FloorElement[];
      roofs?: RoofElement[];
      columns?: ColumnElement[];
      stairs?: StairElement[];
      railings?: RailingElement[];
      dimensions: DimensionElement[];
      sections?: SectionElement[];
      rooms: RoomElement[];
      blocks?: BlockElement[];
      spotElevations?: SpotElevationElement[];
      textNotes?: TextNoteElement[];
      detailLines?: DetailLineElement[];
      filledRegions?: FilledRegionElement[];
      northArrows?: NorthArrowElement[];
      siteBoundaries?: SiteBoundaryElement[];
    },
    showOpeningTags = true,
    levels: BIMLevel[] = [],
    projectInfo?: ProjectInfo,
    viewSettings?: Record<string, ViewSettings>,
    allSheets: Sheet[] = [sheet],
    viewVisibility?: Record<string, ViewVisibilityOverride>
  ) => {
    const dim = SHEET_DIMENSIONS[sheet.size] || SHEET_DIMENSIONS.A1;
    const isLandscape = sheet.orientation === 'landscape';
    const pageWidth = isLandscape ? Math.max(dim.width, dim.height) : Math.min(dim.width, dim.height);
    const pageHeight = isLandscape ? Math.min(dim.width, dim.height) : Math.max(dim.width, dim.height);

    const doc = new jsPDF({
      orientation: isLandscape ? 'landscape' : 'portrait',
      unit: 'mm',
      format: [pageWidth, pageHeight],
    });

    const leftM = dim.leftMargin;
    const topM = dim.otherMargin;
    const rightM = pageWidth - dim.otherMargin;
    const bottomM = pageHeight - dim.otherMargin;

    // 1. Margem Externa / Folha (borda de corte)
    doc.setDrawColor(200, 200, 200);
    doc.setLineWidth(0.2);
    doc.rect(0, 0, pageWidth, pageHeight);

    // 2. Margem Interna Normativa NBR 6492 (Margem esquerda 25mm para fixação)
    doc.setDrawColor(20, 20, 20);
    doc.setLineWidth(0.5);
    doc.rect(leftM, topM, rightM - leftM, bottomM - topM);

    // 3. Carimbo / Selo Técnico Padrão Prefeitura / ABNT NBR 13142 (faixa vertical à direita)
    const stampLayout = computeStampLayout(pageWidth, pageHeight, leftM, dim.otherMargin);
    const stampWidth = stampLayout.widthMm;
    const stampHeight = stampLayout.heightMm;
    const stampX = stampLayout.xMm;
    const stampY = stampLayout.yMm;
    const { hHeader, hMeta, hDesc, hTech, hDecl, hAuthorSign, hOwnerSign } = stampLayout.rows;
    const sScale = stampLayout.scaleH;

    const stamp = sheet.stamp || {
      municipalityHeader: 'PREFEITURA',
      projectTitle: 'PROJETO ARQUITETÔNICO',
      clientName: 'NOME DO PROPRIETÁRIO',
      clientCpf: '',
      authorName: 'NOME DO RESPONSÁVEL TÉCNICO',
      authorTitle: 'ENGENHEIRO CIVIL / ARQUITETO',
      authorRegistry: '',
      address: '',
      legalDeclaration:
        'Declaro sob as penas da lei que este projeto será fielmente executado conforme normas técnicas vigentes.',
      sheetNumber: 'ÚNICA',
      sheetTitle: 'Planta Baixa, Cortes, Fachada, Cobertura e Situação',
      date: new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).toUpperCase(),
      scale: 'INDICADA',
    };

    // Contorno externo do carimbo
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.45);
    doc.rect(stampX, stampY, stampWidth, stampHeight);

    const y1 = stampY + hHeader;
    const y2 = y1 + hMeta;
    const y3 = y2 + hDesc;
    const y4 = y3 + hTech;
    const y5 = y4 + hDecl;
    const y6 = y5 + hAuthorSign;
    const y7 = y6 + hOwnerSign;

    // Linhas horizontais divisórias dos 7 blocos
    doc.setLineWidth(0.3);
    [y1, y2, y3, y4, y5, y6].forEach((yy) => doc.line(stampX, yy, stampX + stampWidth, yy));

    // Bloco 1: Cabeçalho Órgão Aprovador / Prefeitura
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(12, 20 * sScale));
    doc.text((stamp.municipalityHeader || 'PREFEITURA').toUpperCase(), stampX + stampWidth / 2, stampY + hHeader * 0.42, {
      align: 'center',
    });

    // Bloco 2: Escala / Data | Nº Prancha | Plantas
    const b2Col1 = stampWidth * 0.3;
    const b2Col2 = stampWidth * 0.2;
    doc.line(stampX + b2Col1, y1, stampX + b2Col1, y2);
    doc.line(stampX + b2Col1 + b2Col2, y1, stampX + b2Col1 + b2Col2, y2);
    doc.line(stampX, y1 + hMeta / 2, stampX + b2Col1, y1 + hMeta / 2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(Math.max(5.5, 6.8 * sScale));
    doc.text(`Escala: ${stamp.scale || 'INDICADA'}`, stampX + 3, y1 + hMeta * 0.32);
    doc.text(`Data: ${stamp.date || ''}`, stampX + 3, y1 + hMeta * 0.82);

    doc.text('Nº Prancha:', stampX + b2Col1 + b2Col2 / 2, y1 + hMeta * 0.36, { align: 'center' });
    doc.setFont('helvetica', 'bold');
    doc.text((stamp.sheetNumber || 'ÚNICA').toUpperCase(), stampX + b2Col1 + b2Col2 / 2, y1 + hMeta * 0.72, {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    const plantasText = `Plantas: ${stamp.sheetTitle || ''}`;
    const plantasLines = doc.splitTextToSize(plantasText, stampWidth - b2Col1 - b2Col2 - 5);
    doc.text(plantasLines.slice(0, 3), stampX + b2Col1 + b2Col2 + 2.5, y1 + 4.5 * sScale);

    // Bloco 3: Objeto / Descrição da Obra
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(6, 7.6 * sScale));
    const descLines = doc.splitTextToSize((stamp.projectTitle || 'PROJETO ARQUITETÔNICO').toUpperCase(), stampWidth - 14);
    const descStartY = y2 + Math.max(7, (hDesc - descLines.length * 3.8 * sScale) / 2 + 2);
    doc.text(descLines.slice(0, 6), stampX + 7, descStartY);

    // Bloco 4: Responsável Técnico (Nome / Título) | Nº Registro | Endereço
    const b4Col1 = stampWidth * 0.38;
    const b4Col2 = stampWidth * 0.22;
    doc.line(stampX + b4Col1, y3, stampX + b4Col1, y4);
    doc.line(stampX + b4Col1 + b4Col2, y3, stampX + b4Col1 + b4Col2, y4);
    doc.line(stampX, y3 + hTech / 2, stampX + b4Col1, y3 + hTech / 2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(Math.max(5.2, 6.2 * sScale));
    doc.text(`Nome: ${(stamp.authorName || '').toUpperCase()}`, stampX + 2.5, y3 + hTech * 0.34, {
      maxWidth: b4Col1 - 4,
    });
    doc.text(`Título: ${(stamp.authorTitle || '').toUpperCase()}`, stampX + 2.5, y3 + hTech * 0.82, {
      maxWidth: b4Col1 - 4,
    });

    doc.text('Nº Registro (CREA/CAU)', stampX + b4Col1 + b4Col2 / 2, y3 + hTech * 0.38, { align: 'center' });
    doc.setFont('helvetica', 'bold');
    doc.text(stamp.authorRegistry || '-', stampX + b4Col1 + b4Col2 / 2, y3 + hTech * 0.72, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    const addrLines = doc.splitTextToSize(`Endereço: ${stamp.address || ''}`, stampWidth - b4Col1 - b4Col2 - 5);
    doc.text(addrLines.slice(0, 4), stampX + b4Col1 + b4Col2 + 2.5, y3 + 4.5 * sScale);

    // Bloco 5: Declaração Legal
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(Math.max(5.5, 6.8 * sScale));
    const declLines = doc.splitTextToSize(stamp.legalDeclaration || '', stampWidth - 10);
    doc.text(declLines.slice(0, 5), stampX + 5, y4 + 7 * sScale);

    // Bloco 6: Assinatura Autor do Projeto
    doc.setLineWidth(0.25);
    const sigLine6Y = y5 + hAuthorSign * 0.56;
    doc.line(stampX + 6, sigLine6Y, stampX + stampWidth - 6, sigLine6Y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(5.5, 6.5 * sScale));
    doc.text('AUTOR DO PROJETO', stampX + 8, sigLine6Y + 4.5 * sScale);
    doc.setFont('helvetica', 'normal');
    doc.text((stamp.authorName || '').toUpperCase(), stampX + stampWidth * 0.65, sigLine6Y + 4.2 * sScale, {
      align: 'center',
    });
    if (stamp.authorRegistry) {
      doc.setFontSize(Math.max(5, 5.8 * sScale));
      doc.text(`CREA / CAU: ${stamp.authorRegistry}`, stampX + stampWidth * 0.65, sigLine6Y + 8.2 * sScale, {
        align: 'center',
      });
    }

    // Bloco 7: Assinatura Proprietário
    const sigLine7Y = y6 + hOwnerSign * 0.56;
    doc.line(stampX + 6, sigLine7Y, stampX + stampWidth - 6, sigLine7Y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(5.5, 6.5 * sScale));
    doc.text('PROPRIETÁRIO', stampX + 8, sigLine7Y + 4.5 * sScale);
    doc.setFont('helvetica', 'normal');
    doc.text(stamp.clientName || '', stampX + stampWidth * 0.65, sigLine7Y + 4.2 * sScale, {
      align: 'center',
    });
    if (stamp.clientCpf) {
      doc.setFontSize(Math.max(5, 5.8 * sScale));
      doc.text(`CPF: ${stamp.clientCpf}`, stampX + stampWidth * 0.65, sigLine7Y + 8.2 * sScale, {
        align: 'center',
      });
    }
    void y7;

    // 4. Renderização das Viewports na Folha
    (sheet.viewports || []).forEach((vp, vpIndex) => {
      const vpX = leftM + (vp.x || 30);
      const vpY = topM + (vp.y || 30);
      const vpW = vp.width || 300;
      const vpH = vp.height || 220;
      const mmPerMeter = SCALE_RATIOS[vp.scale] || 20;
      const normalizedTarget = vp.type === 'plan' ? vp.targetId || levels[0]?.id : vp.targetId;
      const vpCfg = resolveViewSettings(viewSettings, vp.type, normalizedTarget);
      const vpStyle = vpCfg.visualStyle;
      const isWire = vpStyle === 'wireframe';
      const isHidden = vpStyle === 'hiddenLine';
      const isColored = !isWire && !isHidden;
      const vpCropBox = vpCfg.cropBox;
      const vpCropActive = Boolean(vpCfg.cropEnabled && vpCropBox);
      const vpAnnotCropBox = vpCropBox
        ? getAnnotationCropBox(vpCropBox, vpCfg.scale, vpCfg.annotationCrop, vpCfg.annotationCropOffsetM)
        : null;

      const pushPdfBoxClip = (origX: number, origY: number, box: { minX: number; maxX: number; minY: number; maxY: number }) => {
        doc.saveGraphicsState();
        doc.rect(
          origX + box.minX * mmPerMeter,
          origY - box.maxY * mmPerMeter,
          Math.max(0.5, (box.maxX - box.minX) * mmPerMeter),
          Math.max(0.5, (box.maxY - box.minY) * mmPerMeter),
          null as any
        );
        doc.clip();
        doc.discardPath();
      };

      let vpCropOrigin: { x: number; y: number } | null = null;

      // Recorte (clip) fiel ao crop da viewport no PDF (sem moldura quando Região de recorte visível estiver desmarcada)
      doc.saveGraphicsState();
      doc.rect(vpX, vpY, vpW, vpH, null as any);
      doc.clip();
      doc.discardPath();

      // Desenho dos Elementos da Planta Baixa na Escala (Auto-centralizado no bounding box real ou recortado)
      if (vp.type === 'plan') {
        const vpLevelId = vp.targetId || levels[0]?.id;
        const planBounds = resolveCroppedBounds(computePlanBounds(elements, vpLevelId, levels), vpCfg);
        const centerX = vpX + vpW / 2 - planBounds.cx * mmPerMeter;
        const centerY = vpY + vpH / 2 + planBounds.cy * mmPerMeter;
        vpCropOrigin = { x: centerX, y: centerY };
        const planVisKey = getViewVisibilityKey('plan', vpLevelId);
        const keepInVp = (id: string, defVis: boolean) =>
          resolveElementViewVisibility(id, planVisKey, viewVisibility, defVis);
        const matchLvl = (lvlId?: string) => !vpLevelId || !lvlId || lvlId === vpLevelId;
        const showVpBlocks = isCategoryVisibleInView(vpCfg, 'blocks');
        const showVpDims = isCategoryVisibleInView(vpCfg, 'dimensions');
        const showVpOpeningTags = showOpeningTags && isCategoryVisibleInView(vpCfg, 'openingTags');
        const showVpSpots = isCategoryVisibleInView(vpCfg, 'spotElevations');
        const showVpRooms = isCategoryVisibleInView(vpCfg, 'rooms');
        const showVpHatches = isCategoryVisibleInView(vpCfg, 'hatches');
        const showVpSections = isCategoryVisibleInView(vpCfg, 'sections');
        const showVpLowerRoofs = isCategoryVisibleInView(vpCfg, 'lowerRoofs');
        const showVpTextNotes = isCategoryVisibleInView(vpCfg, 'textNotes');

        const vpWalls = elements.walls.filter((w) => keepInVp(w.id, matchLvl(w.levelId)));
        const vpDoors = elements.doors.filter((d) => keepInVp(d.id, matchLvl(d.levelId)));
        const vpWindows = elements.windows.filter((w) => keepInVp(w.id, matchLvl(w.levelId)));
        const vpFloors = (elements.floors || []).filter((f) => keepInVp(f.id, matchLvl(f.levelId)));
        const vpColumns = (elements.columns || []).filter((c) => keepInVp(c.id, matchLvl(c.levelId)));
        const vpRailings = (elements.railings || []).filter((r) => keepInVp(r.id, matchLvl(r.levelId)));
        const vpStairs = (elements.stairs || []).filter((s) =>
          keepInVp(s.id, matchLvl(s.levelId) || (Boolean(vpLevelId) && s.topLevelId === vpLevelId))
        );
        const vpDims = showVpDims
          ? elements.dimensions.filter((d) =>
              keepInVp(d.id, (!d.view || d.view === 'plan') && matchLvl(d.levelId))
            )
          : [];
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
        const vpDetailLines = (elements.detailLines || []).filter((dl) => keepInVp(dl.id, matchLvl(dl.levelId)));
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

        if (vpCropActive && vpCropBox) {
          pushPdfBoxClip(centerX, centerY, vpCropBox);
        }

        // Telhados de pavimentos inferiores vistos de cima (ex.: cobertura das varandas do 1º piso no 2º piso)
        vpLowerRoofs.forEach((rf) => {
          const ov = computeRoofOverlay2D(rf);
          if (ov.eavesPolygon.length < 3) return;
          doc.setDrawColor(100, 116, 139);
          doc.setFillColor(248, 250, 252);
          doc.setLineWidth(0.22);
          const p0 = ov.eavesPolygon[0];
          const segs: [number, number][] = [];
          for (let i = 1; i < ov.eavesPolygon.length; i++) {
            const prev = ov.eavesPolygon[i - 1];
            const curr = ov.eavesPolygon[i];
            segs.push([(curr.x - prev.x) * mmPerMeter, -(curr.y - prev.y) * mmPerMeter]);
          }
          doc.lines(segs, centerX + p0.x * mmPerMeter, centerY - p0.y * mmPerMeter, [1, 1], isWire ? 'S' : 'FD', true);
          doc.setLineWidth(0.18);
          [...ov.ridgeLines, ...ov.hipLines].forEach((ln) => {
            doc.line(
              centerX + ln.start.x * mmPerMeter,
              centerY - ln.start.y * mmPerMeter,
              centerX + ln.end.x * mmPerMeter,
              centerY - ln.end.y * mmPerMeter
            );
          });
          ov.slopeArrows.forEach((arr) => {
            const sym = computeRoofSlopeSymbolPaper(
              centerX + arr.start.x * mmPerMeter,
              centerY - arr.start.y * mmPerMeter,
              centerX + arr.end.x * mmPerMeter,
              centerY - arr.end.y * mmPerMeter,
              arr.label,
              0.82
            );
            if (!sym) return;
            const [tip, b1, b2] = sym.triangle;
            doc.setFillColor(71, 85, 105);
            doc.triangle(tip.x, tip.y, b1.x, b1.y, b2.x, b2.y, 'F');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(paperMmToPdfPt(sym.fontSizeMm));
            doc.setTextColor(71, 85, 105);
            doc.text(sym.label, sym.textPos.x, sym.textPos.y, {
              align: 'center',
              baseline: 'middle',
              angle: sym.pdfAngleDeg,
            });
          });
        });

        // Hachuras Vetoriais reais em Pisos e Regiões Preenchidas (recortadas ao polígono)
        if (!isWire) {
          vpFloors.forEach((fl) => {
            if (!showVpHatches || fl.polygon.length < 3 || !fl.hatchPattern || fl.hatchPattern === 'none') return;
            const segs = generateClippedHatchSegments(fl.polygon, fl.hatchPattern, fl.hatchSpacing || 0.45, 260);
            if (isColored && fl.hatchPattern === 'grass') doc.setDrawColor(34, 150, 70);
            else doc.setDrawColor(145, 155, 168);
            doc.setLineWidth(0.12);
            segs.forEach((sg) => {
              doc.line(
                centerX + sg.a.x * mmPerMeter,
                centerY - sg.a.y * mmPerMeter,
                centerX + sg.b.x * mmPerMeter,
                centerY - sg.b.y * mmPerMeter
              );
            });
          });

          vpFilledRegions.forEach((fr) => {
            if (fr.polygon.length < 3) return;
            if (isColored && fr.pattern === 'grass') doc.setDrawColor(34, 150, 70);
            else doc.setDrawColor(isHidden ? 100 : 120, isHidden ? 100 : 132, isHidden ? 100 : 148);
            doc.setLineWidth(0.18);
            for (let i = 0; i < fr.polygon.length; i++) {
              const p0 = fr.polygon[i];
              const p1 = fr.polygon[(i + 1) % fr.polygon.length];
              doc.line(
                centerX + p0.x * mmPerMeter,
                centerY - p0.y * mmPerMeter,
                centerX + p1.x * mmPerMeter,
                centerY - p1.y * mmPerMeter
              );
            }
            const segs = generateClippedHatchSegments(fr.polygon, fr.pattern, fr.spacing || 0.45, 280);
            doc.setLineWidth(0.12);
            segs.forEach((sg) => {
              doc.line(
                centerX + sg.a.x * mmPerMeter,
                centerY - sg.a.y * mmPerMeter,
                centerX + sg.b.x * mmPerMeter,
                centerY - sg.b.y * mmPerMeter
              );
            });
          });
        }

        // Linhas de Detalhe 2D
        vpDetailLines.forEach((dl) => {
          doc.setDrawColor(90, 100, 115);
          doc.setLineWidth(Math.max(0.15, (dl.lineWidth || 1) * 0.18));
          if (dl.lineStyle === 'dashed') {
            doc.setLineDashPattern([2.2, 1.4], 0);
          } else if (dl.lineStyle === 'dashdot') {
            doc.setLineDashPattern([3.5, 1.2, 0.8, 1.2], 0);
          } else {
            doc.setLineDashPattern([], 0);
          }
          doc.line(
            centerX + dl.start.x * mmPerMeter,
            centerY - dl.start.y * mmPerMeter,
            centerX + dl.end.x * mmPerMeter,
            centerY - dl.end.y * mmPerMeter
          );
        });
        doc.setLineDashPattern([], 0);

        // Blocos 2D (Louças, Mobiliário, Fossa/Sumidouro/Caixa d'Água)
        vpBlocks.forEach((b) => {
          const cx = centerX + b.position.x * mmPerMeter;
          const cy = centerY - b.position.y * mmPerMeter;
          const w = b.width * mmPerMeter;
          const d = b.depth * mmPerMeter;
          const cat = getBlockCatalogItem(b.blockType);
          const isRound =
            b.blockType === 'water_tank' ||
            b.blockType === 'septic_tank' ||
            b.blockType === 'anaerobic_filter' ||
            b.blockType === 'soakaway';

          doc.setDrawColor(70, 80, 95);
          doc.setLineWidth(0.2);

          if (isRound) {
            const r = Math.min(w, d) / 2;
            if (b.blockType === 'water_tank') doc.setLineDashPattern([1.8, 1.2], 0);
            doc.circle(cx, cy, r, 'S');
            doc.setLineDashPattern([], 0);
            const tag = b.label || cat.shortTag;
            if (tag) {
              doc.setFont('helvetica', 'bold');
              doc.setFontSize(5);
              doc.setTextColor(40, 40, 40);
              doc.text(tag, cx, cy + 1.2, { align: 'center' });
            }
          } else {
            const rad = -((b.rotation || 0) * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            const corners = [
              { x: -w / 2, y: -d / 2 },
              { x: w / 2, y: -d / 2 },
              { x: w / 2, y: d / 2 },
              { x: -w / 2, y: d / 2 },
            ].map((p) => ({
              x: cx + p.x * cos - p.y * sin,
              y: cy + p.x * sin + p.y * cos,
            }));
            for (let i = 0; i < 4; i++) {
              const c0 = corners[i];
              const c1 = corners[(i + 1) % 4];
              doc.line(c0.x, c0.y, c1.x, c1.y);
            }
          }
        });

        // Paredes (Estrutura de Arame = contorno vazado; Linha Oculta/Cor = preenchimento técnico NBR)
        doc.setDrawColor(0, 0, 0);
        doc.setFillColor(30, 40, 50);

        vpWalls.forEach((wall) => {
          const wStartX = centerX + wall.start.x * mmPerMeter;
          const wStartY = centerY - wall.start.y * mmPerMeter;
          const wEndX = centerX + wall.end.x * mmPerMeter;
          const wEndY = centerY - wall.end.y * mmPerMeter;

          if (isWire) {
            const dx = wEndX - wStartX;
            const dy = wEndY - wStartY;
            const wLen = Math.hypot(dx, dy);
            if (wLen < 0.01) return;
            const halfT = (wall.thickness * mmPerMeter) / 2;
            const nx = (-dy / wLen) * halfT;
            const ny = (dx / wLen) * halfT;
            doc.setLineWidth(0.22);
            doc.line(wStartX + nx, wStartY + ny, wEndX + nx, wEndY + ny);
            doc.line(wEndX + nx, wEndY + ny, wEndX - nx, wEndY - ny);
            doc.line(wEndX - nx, wEndY - ny, wStartX - nx, wStartY - ny);
            doc.line(wStartX - nx, wStartY - ny, wStartX + nx, wStartY + ny);
          } else {
            doc.setLineWidth(Math.max(0.4, wall.thickness * mmPerMeter));
            doc.line(wStartX, wStartY, wEndX, wEndY);
          }
        });

        // Pilares estruturais
        doc.setDrawColor(15, 23, 42);
        doc.setFillColor(15, 23, 42);
        doc.setLineWidth(0.25);
        vpColumns.forEach((col) => {
          const cx = centerX + col.position.x * mmPerMeter;
          const cy = centerY - col.position.y * mmPerMeter;
          const colMode = isWire ? 'S' : 'F';
          if (col.shape === 'circular') {
            doc.circle(cx, cy, (col.width / 2) * mmPerMeter, colMode);
          } else {
            const w = col.width * mmPerMeter;
            const d = col.depth * mmPerMeter;
            doc.rect(cx - w / 2, cy - d / 2, w, d, colMode);
          }
        });

        // Guarda-corpos / Muretas
        doc.setDrawColor(71, 85, 105);
        vpRailings.forEach((rl) => {
          doc.setLineWidth(Math.max(0.25, (rl.thickness || 0.06) * mmPerMeter));
          for (let i = 0; i < rl.points.length - 1; i++) {
            const p0 = rl.points[i];
            const p1 = rl.points[i + 1];
            doc.line(
              centerX + p0.x * mmPerMeter,
              centerY - p0.y * mmPerMeter,
              centerX + p1.x * mmPerMeter,
              centerY - p1.y * mmPerMeter
            );
          }
        });

        // Escadas (saída SOBE e chegada DESCE)
        vpStairs.forEach((st) => {
          const geom = computeStairGeometry(st, levels);
          if (geom.blocks.length === 0) return;
          const isArrival = Boolean(vp.targetId) && st.levelId !== vp.targetId && st.topLevelId === vp.targetId;
          doc.setDrawColor(71, 85, 105);
          doc.setFillColor(241, 245, 249);
          doc.setLineWidth(0.2);
          geom.blocks.forEach((b) => {
            if (b.corners.length < 3) return;
            const c0 = b.corners[0];
            const segs: [number, number][] = [];
            for (let i = 1; i < b.corners.length; i++) {
              const prev = b.corners[i - 1];
              const curr = b.corners[i];
              segs.push([(curr.x - prev.x) * mmPerMeter, -(curr.y - prev.y) * mmPerMeter]);
            }
            doc.lines(
              segs,
              centerX + c0.x * mmPerMeter,
              centerY - c0.y * mmPerMeter,
              [1, 1],
              isWire || isHidden ? 'S' : 'FD',
              true
            );
          });

          const walk = isArrival ? [...geom.walkLine].reverse() : geom.walkLine;
          if (walk.length >= 2) {
            if (isColored) {
              doc.setDrawColor(2, 132, 199);
              doc.setFillColor(2, 132, 199);
              doc.setTextColor(3, 105, 161);
            } else {
              doc.setDrawColor(15, 23, 42);
              doc.setFillColor(15, 23, 42);
              doc.setTextColor(15, 23, 42);
            }
            doc.setLineWidth(0.22);
            const w0 = walk[0];
            doc.circle(centerX + w0.x * mmPerMeter, centerY - w0.y * mmPerMeter, 0.7, 'S');
            for (let i = 1; i < walk.length; i++) {
              doc.line(
                centerX + walk[i - 1].x * mmPerMeter,
                centerY - walk[i - 1].y * mmPerMeter,
                centerX + walk[i].x * mmPerMeter,
                centerY - walk[i].y * mmPerMeter
              );
            }
            const wLast = walk[walk.length - 1];
            const wPrev = walk[walk.length - 2];
            const lx = centerX + wLast.x * mmPerMeter;
            const ly = centerY - wLast.y * mmPerMeter;
            const ang = Math.atan2(-(wLast.y - wPrev.y), wLast.x - wPrev.x);
            const hl = 1.5;
            doc.triangle(
              lx,
              ly,
              lx - hl * Math.cos(ang - 0.5),
              ly - hl * Math.sin(ang - 0.5),
              lx - hl * Math.cos(ang + 0.5),
              ly - hl * Math.sin(ang + 0.5),
              'F'
            );
            const wMid = walk[Math.floor(walk.length / 2)];
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.stairLabelFont));
            doc.text(isArrival ? 'DESCE' : 'SOBE', centerX + wMid.x * mmPerMeter, centerY - wMid.y * mmPerMeter - 1.1, {
              align: 'center',
            });
          }
        });

        // Portas (Giro / Dupla / Correr / Vão Livre + Tag L/H)
        vpDoors.forEach((door) => {
          const host = vpWalls.find((w) => w.id === door.wallId);
          if (!host) return;
          const dx = host.end.x - host.start.x;
          const dy = host.end.y - host.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.1) return;

          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          const doorCx = host.start.x + ux * (door.offsetRatio * len);
          const doorCy = host.start.y + uy * (door.offsetRatio * len);
          const halfW = door.width / 2;
          const facing = door.flipFacing ? -1 : 1;
          const cat = door.category || 'Giro';

          const pLeftX = centerX + (doorCx - ux * halfW) * mmPerMeter;
          const pLeftY = centerY - (doorCy - uy * halfW) * mmPerMeter;
          const pRightX = centerX + (doorCx + ux * halfW) * mmPerMeter;
          const pRightY = centerY - (doorCy + uy * halfW) * mmPerMeter;

          // Limpa abertura na parede (exceto em estrutura de arame)
          if (!isWire) {
            doc.setDrawColor(255, 255, 255);
            doc.setLineWidth(Math.max(0.5, host.thickness * mmPerMeter + 0.3));
            doc.line(pLeftX, pLeftY, pRightX, pRightY);
          }

          doc.setLineWidth(0.25);
          if (isColored) doc.setDrawColor(160, 80, 15);
          else doc.setDrawColor(0, 0, 0);

          if (cat === 'VaoLivre') {
            doc.setLineDashPattern([1.5, 1.2], 0);
            doc.line(pLeftX, pLeftY, pRightX, pRightY);
            doc.setLineDashPattern([], 0);
          } else if (cat === 'Correr') {
            doc.line(
              pLeftX + nx * 0.5,
              pLeftY - ny * 0.5,
              centerX + (doorCx + ux * (halfW * 0.12)) * mmPerMeter + nx * 0.5,
              centerY - (doorCy + uy * (halfW * 0.12)) * mmPerMeter - ny * 0.5
            );
            doc.line(
              centerX + (doorCx - ux * (halfW * 0.12)) * mmPerMeter - nx * 0.5,
              centerY - (doorCy - uy * (halfW * 0.12)) * mmPerMeter + ny * 0.5,
              pRightX - nx * 0.5,
              pRightY + ny * 0.5
            );
          } else if (cat === 'Dupla') {
            doc.line(
              pLeftX,
              pLeftY,
              centerX + (doorCx - ux * halfW + nx * halfW * facing) * mmPerMeter,
              centerY - (doorCy - uy * halfW + ny * halfW * facing) * mmPerMeter
            );
            doc.line(
              pRightX,
              pRightY,
              centerX + (doorCx + ux * halfW + nx * halfW * facing) * mmPerMeter,
              centerY - (doorCy + uy * halfW + ny * halfW * facing) * mmPerMeter
            );
          } else {
            const isLeft = !door.flipHand;
            const hX = isLeft ? doorCx - ux * halfW : doorCx + ux * halfW;
            const hY = isLeft ? doorCy - uy * halfW : doorCy + uy * halfW;
            const endX = hX + nx * (door.width * facing);
            const endY = hY + ny * (door.width * facing);
            doc.line(
              centerX + hX * mmPerMeter,
              centerY - hY * mmPerMeter,
              centerX + endX * mmPerMeter,
              centerY - endY * mmPerMeter
            );
          }

          if (showVpOpeningTags && door.showTag !== false) {
            const frac = formatOpeningFractionTag(door.width, door.height, undefined, undefined);
            const tagWorld = computeDoorTagWorldPos(door, host) ?? {
              x: doorCx + nx * facing * (door.width * 0.44),
              y: doorCy + ny * facing * (door.width * 0.44),
            };
            const tagX = centerX + tagWorld.x * mmPerMeter;
            const tagY = centerY - tagWorld.y * mmPerMeter;
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.openingFont));
            if (isColored) {
              doc.setTextColor(120, 60, 10);
              doc.setDrawColor(120, 60, 10);
            } else {
              doc.setTextColor(15, 23, 42);
              doc.setDrawColor(15, 23, 42);
            }
            const hw = PAPER_MM_SPEC.openingLineHalfW;
            if (frac.code) {
              doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.openingSillFont));
              doc.text(frac.code, tagX - hw - 0.5, tagY + 0.4, { align: 'right' });
              doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.openingFont));
            }
            doc.text(frac.widthText, tagX, tagY - 0.4, { align: 'center' });
            doc.setLineWidth(0.16);
            doc.line(tagX - hw, tagY + 0.1, tagX + hw, tagY + 0.1);
            doc.text(frac.heightText, tagX, tagY + PAPER_MM_SPEC.openingFont + 0.15, { align: 'center' });
          }
        });

        // Janelas (Linhas de Batente e Vidro + Tag L/H + P=)
        vpWindows.forEach((win) => {
          const host = vpWalls.find((w) => w.id === win.wallId);
          if (!host) return;
          const dx = host.end.x - host.start.x;
          const dy = host.end.y - host.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.1) return;

          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          const winCx = host.start.x + ux * (win.offsetRatio * len);
          const winCy = host.start.y + uy * (win.offsetRatio * len);
          const halfW = win.width / 2;

          const p1X = centerX + (winCx - ux * halfW) * mmPerMeter;
          const p1Y = centerY - (winCy - uy * halfW) * mmPerMeter;
          const p2X = centerX + (winCx + ux * halfW) * mmPerMeter;
          const p2Y = centerY - (winCy + uy * halfW) * mmPerMeter;

          if (!isWire) {
            doc.setDrawColor(255, 255, 255);
            doc.setLineWidth(Math.max(0.5, host.thickness * mmPerMeter + 0.3));
            doc.line(p1X, p1Y, p2X, p2Y);
          }

          doc.setLineWidth(0.3);
          if (isColored) doc.setDrawColor(0, 100, 180);
          else doc.setDrawColor(15, 23, 42);
          if (win.category === 'Basculante') doc.setLineDashPattern([1.5, 0.9], 0);
          doc.line(p1X, p1Y, p2X, p2Y);
          doc.setLineDashPattern([], 0);

          if (showVpOpeningTags && win.showTag !== false) {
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
            const tagX = centerX + tagWorld.x * mmPerMeter;
            const tagY = centerY - tagWorld.y * mmPerMeter;
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.openingFont));
            if (isColored) {
              doc.setTextColor(0, 90, 150);
              doc.setDrawColor(0, 90, 150);
            } else {
              doc.setTextColor(15, 23, 42);
              doc.setDrawColor(15, 23, 42);
            }
            const hw = PAPER_MM_SPEC.openingLineHalfW;
            if (frac.code) {
              doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.openingSillFont));
              doc.text(frac.code, tagX - hw - 0.5, tagY + 0.4, { align: 'right' });
              doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.openingFont));
            }
            doc.text(frac.widthText, tagX, tagY - 0.4, { align: 'center' });
            doc.setLineWidth(0.16);
            doc.line(tagX - hw, tagY + 0.1, tagX + hw, tagY + 0.1);
            doc.text(frac.heightText, tagX, tagY + PAPER_MM_SPEC.openingFont + 0.15, { align: 'center' });
            if (frac.sillText) {
              doc.setFont('helvetica', 'normal');
              doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.openingSillFont));
              doc.setTextColor(70, 80, 95);
              doc.text(frac.sillText, tagX + hw + 0.6, tagY + 0.45, { align: 'left' });
            }
          }
        });

        // Fecha recorte de Modelo e abre recorte de Anotação para Cotas, Ambientes, Cotas de Nível, Textos e Cortes
        if (vpCropActive && vpCropBox) {
          doc.restoreGraphicsState();
        }
        if (vpCropActive && vpAnnotCropBox) {
          pushPdfBoxClip(centerX, centerY, vpAnnotCropBox);
        }

        // Cotas no Padrão Revit (calibração ABNT NBR: 2.0mm + linhas de chamada + ticks 45° + anti-sobreposição em 0.15)
        vpDims.forEach((dim, dIdx) => {
          const resolved = resolveDimensionPoints(dim, vpWalls);
          if (!resolved.valid) return;
          const dx = resolved.end.x - resolved.start.x;
          const dy = resolved.end.y - resolved.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.05) return;

          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          const offset = dim.offset ?? 0.4;

          const s1X = centerX + resolved.start.x * mmPerMeter;
          const s1Y = centerY - resolved.start.y * mmPerMeter;
          const s2X = centerX + resolved.end.x * mmPerMeter;
          const s2Y = centerY - resolved.end.y * mmPerMeter;
          const c1X = centerX + (resolved.start.x + nx * offset) * mmPerMeter;
          const c1Y = centerY - (resolved.start.y + ny * offset) * mmPerMeter;
          const c2X = centerX + (resolved.end.x + nx * offset) * mmPerMeter;
          const c2Y = centerY - (resolved.end.y + ny * offset) * mmPerMeter;

          if (isColored) doc.setDrawColor(0, 100, 160);
          else doc.setDrawColor(15, 23, 42);

          // Linhas de chamada (extensão)
          const extDx = c1X - s1X;
          const extDy = c1Y - s1Y;
          const extLen = Math.hypot(extDx, extDy) || 1;
          const extUx = extDx / extLen;
          const extUy = extDy / extLen;
          doc.setLineWidth(0.14);
          doc.line(s1X + extUx * 0.5, s1Y + extUy * 0.5, c1X + extUx * PAPER_MM_SPEC.dimExtOvershoot, c1Y + extUy * PAPER_MM_SPEC.dimExtOvershoot);
          doc.line(s2X + extUx * 0.5, s2Y + extUy * 0.5, c2X + extUx * PAPER_MM_SPEC.dimExtOvershoot, c2Y + extUy * PAPER_MM_SPEC.dimExtOvershoot);

          // Linha principal da cota
          doc.setLineWidth(0.2);
          doc.line(c1X, c1Y, c2X, c2Y);

          // Ticks a 45°
          const tk = PAPER_MM_SPEC.dimTick;
          doc.setLineWidth(0.35);
          doc.line(c1X - tk, c1Y + tk, c1X + tk, c1Y - tk);
          doc.line(c2X - tk, c2Y + tk, c2X + tk, c2Y - tk);

          // Texto com anti-sobreposição + linha líder fina para trechos curtos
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
          if (layout.isTight) {
            doc.setLineWidth(0.12);
            doc.line(layout.leaderStart.x, layout.leaderStart.y, layout.leaderEnd.x, layout.leaderEnd.y);
          }

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.dimFont));
          if (isColored) doc.setTextColor(0, 80, 140);
          else doc.setTextColor(15, 23, 42);
          const degCCW = -((layout.angleRad * 180) / Math.PI);
          doc.text(labelStr, layout.textX, layout.textY, { align: 'center', angle: degCCW });
        });

        // Tags de Cômodos com Área m² (calibração única ABNT NBR: 2.4mm / 2.0mm)
        vpRooms.forEach((room) => {
          if (room.polygon.length < 3) return;
          const lp = computeInteriorLabelPoint(room.polygon);
          const cx = lp.x;
          const cy = lp.y;

          const tX = centerX + cx * mmPerMeter;
          const tY = centerY - cy * mmPerMeter;

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.roomTitleFont));
          doc.setTextColor(20, 20, 20);
          doc.text(room.name.toUpperCase(), tX, tY - 0.5, { align: 'center' });

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.roomAreaFont));
          if (isColored) doc.setTextColor(50, 120, 50);
          else doc.setTextColor(55, 65, 81);
          doc.text(`${room.areaM2.toFixed(2)} m²`, tX, tY + PAPER_MM_SPEC.roomLineGap - 0.4, { align: 'center' });
        });

        // Cotas de Nível NBR 6492 (calibração única ABNT NBR: r=1.6mm, texto=2.0mm)
        vpSpotElevations.forEach((sp) => {
          const sx = centerX + sp.position.x * mmPerMeter;
          const sy = centerY - sp.position.y * mmPerMeter;
          const r = PAPER_MM_SPEC.spotRadius;
          doc.setDrawColor(20, 20, 20);
          doc.setLineWidth(0.22);
          doc.circle(sx, sy, r, 'S');
          doc.line(sx - r - 0.7, sy, sx + r + 6.5, sy);
          doc.line(sx, sy - r - 0.7, sx, sy + r + 0.7);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.spotFont));
          doc.setTextColor(20, 20, 20);
          doc.text(formatElevationNBR(sp.elevation), sx + r + 0.9, sy - 0.45);
        });

        // Textos Livres (calibração única ABNT NBR)
        vpTextNotes.forEach((tn) => {
          const tx = centerX + tn.position.x * mmPerMeter;
          const ty = centerY - tn.position.y * mmPerMeter;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.textNoteBaseFont * ((tn.fontSize || 12) / 12)));
          doc.setTextColor(25, 25, 25);
          doc.text(tn.text, tx, ty);
        });

        // Seta de Norte se marcada em "Mostrar em Outra Vista" para esta Planta
        vpForcedNorthArrows.forEach((na) => {
          const nxPos = centerX + na.position.x * mmPerMeter;
          const nyPos = centerY - na.position.y * mmPerMeter;
          const nr = PAPER_MM_SPEC.siteNorthRadius * (na.scale || 1);
          const nRad = -((na.rotation || 0) * Math.PI) / 180;
          doc.setDrawColor(15, 23, 42);
          doc.setFillColor(15, 23, 42);
          doc.setLineWidth(0.26);
          doc.circle(nxPos, nyPos, nr, 'S');
          doc.triangle(
            nxPos + Math.sin(nRad) * nr,
            nyPos - Math.cos(nRad) * nr,
            nxPos + Math.sin(nRad + 2.4) * (nr * 0.6),
            nyPos - Math.cos(nRad + 2.4) * (nr * 0.6),
            nxPos,
            nyPos,
            'F'
          );
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.siteNorthFont));
          doc.setTextColor(15, 23, 42);
          doc.text('N', nxPos + Math.sin(nRad) * (nr + 2.0), nyPos - Math.cos(nRad) * (nr + 2.0) + 0.6, { align: 'center' });
        });

        // Linhas de Corte Normativas NBR / Revit com referência da Prancha (r=3.5mm)
        (showVpSections ? elements.sections || [] : []).forEach((sec) => {
          const dx = sec.end.x - sec.start.x;
          const dy = sec.end.y - sec.start.y;
          const sLen = Math.hypot(dx, dy);
          if (sLen < 0.2) return;
          const nx = -dy / sLen;
          const ny = dx / sLen;
          const dir = sec.direction ?? 1;
          const lookX = nx * dir;
          const lookY = ny * dir;
          const x1 = centerX + sec.start.x * mmPerMeter;
          const y1 = centerY - sec.start.y * mmPerMeter;
          const x2 = centerX + sec.end.x * mmPerMeter;
          const y2 = centerY - sec.end.y * mmPerMeter;
          const secRef = resolveSectionSheetReference(sec, allSheets);

          if (isColored) {
            doc.setDrawColor(190, 24, 93);
            doc.setFillColor(190, 24, 93);
            doc.setTextColor(190, 24, 93);
          } else {
            doc.setDrawColor(15, 23, 42);
            doc.setFillColor(15, 23, 42);
            doc.setTextColor(15, 23, 42);
          }
          doc.setLineWidth(0.24);
          doc.setLineDashPattern([3.2, 1.4, 0.7, 1.4], 0);
          doc.line(x1, y1, x2, y2);
          doc.setLineDashPattern([], 0);

          const r = PAPER_MM_SPEC.sectionMarkerRadius;
          const adx = lookX;
          const ady = -lookY;
          const px = -ady;
          const py = adx;
          [
            { x: x1, y: y1 },
            { x: x2, y: y2 },
          ].forEach((pt) => {
            const tipX = pt.x + adx * (r + 2.2);
            const tipY = pt.y + ady * (r + 2.2);
            const b1X = pt.x + adx * (r * 0.78) - px * 1.7;
            const b1Y = pt.y + ady * (r * 0.78) - py * 1.7;
            const b2X = pt.x + adx * (r * 0.78) + px * 1.7;
            const b2Y = pt.y + ady * (r * 0.78) + py * 1.7;
            if (isColored) doc.setFillColor(190, 24, 93);
            else doc.setFillColor(15, 23, 42);
            doc.triangle(tipX, tipY, b1X, b1Y, b2X, b2Y, 'F');
            doc.setFillColor(255, 255, 255);
            doc.setLineWidth(0.32);
            doc.circle(pt.x, pt.y, r, 'FD');
            doc.setLineWidth(0.2);
            doc.line(pt.x - r + 0.4, pt.y, pt.x + r - 0.4, pt.y);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.sectionTopFont));
            doc.text(secRef.top, pt.x, pt.y - 0.7, { align: 'center' });
            doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.sectionBottomFont));
            doc.text(secRef.bottom, pt.x, pt.y + 2.1, { align: 'center' });
          });
        });

        if (vpCropActive && vpAnnotCropBox) {
          doc.restoreGraphicsState();
        }
      } else if (vp.type === 'section' || vp.type === 'elevation') {
        // Projeção Vetorial Ortográfica 2D Real para Cortes e Fachadas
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
        const effSecBounds = resolveCroppedBounds(natSecBounds, vpCfg);
        const minU = effSecBounds.minX;
        const maxU = effSecBounds.maxX;
        const originX = vpX + vpW / 2 - effSecBounds.cx * mmPerMeter;
        const originY = vpY + vpH / 2 + effSecBounds.cy * mmPerMeter;
        vpCropOrigin = { x: originX, y: originY };
        const showSecRooms = isCategoryVisibleInView(vpCfg, 'rooms');
        const showSecSpots = isCategoryVisibleInView(vpCfg, 'spotElevations');
        const showSecDims = isCategoryVisibleInView(vpCfg, 'dimensions');

        if (vpCropActive && vpAnnotCropBox) {
          pushPdfBoxClip(originX, originY, vpAnnotCropBox);
        }

        // Linhas de Nível NBR
        proj.levelLines.forEach((lvl) => {
          const y = originY - lvl.z * mmPerMeter;
          const xL = originX + (minU - 0.5) * mmPerMeter;
          const xR = originX + (maxU + 0.5) * mmPerMeter;
          doc.setDrawColor(148, 163, 184);
          doc.setLineWidth(0.15);
          doc.setLineDashPattern([2.5, 1.2, 0.5, 1.2], 0);
          doc.line(xL, y, xR, y);
          doc.setLineDashPattern([], 0);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5);
          doc.setTextColor(51, 65, 85);
          doc.text(lvl.elevText, xR + 1.2, y + 0.8);
        });

        if (vpCropActive && vpAnnotCropBox) {
          doc.restoreGraphicsState();
        }
        if (vpCropActive && vpCropBox) {
          pushPdfBoxClip(originX, originY, vpCropBox);
        }

        // Polígonos projetados (paredes cortadas/em vista, lajes, telhados inclinados, aberturas, blocos)
        const parseHex = (hex: string): [number, number, number] => {
          const clean = hex.replace('#', '');
          if (clean.length !== 6) return [245, 247, 250];
          return [
            parseInt(clean.slice(0, 2), 16),
            parseInt(clean.slice(2, 4), 16),
            parseInt(clean.slice(4, 6), 16),
          ];
        };

        proj.polygons.forEach((poly) => {
          if (poly.points.length < 3) return;
          const [fr, fg, fb] = isHidden
            ? poly.isCut
              ? [30, 41, 59]
              : [255, 255, 255]
            : parseHex(poly.fill);
          const [sr, sg, sb] = isWire || isHidden ? [15, 23, 42] : parseHex(poly.stroke);
          doc.setFillColor(fr, fg, fb);
          doc.setDrawColor(sr, sg, sb);
          doc.setLineWidth(Math.max(0.15, poly.strokeWidth * 0.55));
          if (poly.dashed) doc.setLineDashPattern([1.5, 1.0], 0);
          else doc.setLineDashPattern([], 0);

          const p0 = poly.points[0];
          const x0 = originX + p0.u * mmPerMeter;
          const y0 = originY - p0.z * mmPerMeter;
          const segs: [number, number][] = [];
          for (let i = 1; i < poly.points.length; i++) {
            const prev = poly.points[i - 1];
            const curr = poly.points[i];
            segs.push([(curr.u - prev.u) * mmPerMeter, -(curr.z - prev.z) * mmPerMeter]);
          }
          doc.lines(segs, x0, y0, [1, 1], isWire ? 'S' : 'FD', true);
        });
        doc.setLineDashPattern([], 0);

        // Linhas internas (divisões de folhas de janelas/portas)
        proj.lines.forEach((ln) => {
          const [sr, sg, sb] = isWire || isHidden ? [15, 23, 42] : parseHex(ln.stroke);
          doc.setDrawColor(sr, sg, sb);
          doc.setLineWidth(Math.max(0.12, ln.strokeWidth * 0.55));
          doc.line(
            originX + ln.u1 * mmPerMeter,
            originY - ln.z1 * mmPerMeter,
            originX + ln.u2 * mmPerMeter,
            originY - ln.z2 * mmPerMeter
          );
        });

        if (vpCropActive && vpCropBox) {
          doc.restoreGraphicsState();
        }
        if (vpCropActive && vpAnnotCropBox) {
          pushPdfBoxClip(originX, originY, vpAnnotCropBox);
        }

        // Tags de Ambientes cortados pela Linha de Corte (calibração única ABNT NBR)
        (showSecRooms ? proj.roomTags : []).forEach((rt) => {
          const rx = originX + rt.u * mmPerMeter;
          const ry = originY - rt.z * mmPerMeter;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.sectionRoomTitleFont));
          doc.setTextColor(15, 23, 42);
          doc.text(rt.name.toUpperCase(), rx, ry - 0.6, { align: 'center' });
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.sectionRoomAreaFont));
          if (isColored) doc.setTextColor(22, 140, 65);
          else doc.setTextColor(55, 65, 81);
          doc.text(`${rt.areaM2.toFixed(0)} m²`, rx, ry + PAPER_MM_SPEC.sectionRoomLineGap - 0.4, { align: 'center' });
        });

        // Cotas de Nível no Corte (NBR 6492 — calibração única)
        (showSecSpots ? proj.spotElevations : []).forEach((sp) => {
          const sx = originX + sp.u * mmPerMeter;
          const sy = originY - sp.z * mmPerMeter;
          const r = PAPER_MM_SPEC.spotRadius;
          doc.setDrawColor(15, 23, 42);
          doc.setFillColor(255, 255, 255);
          doc.setLineWidth(0.22);
          doc.circle(sx, sy, r, 'FD');
          doc.line(sx - r - 0.6, sy, sx + r + 6.5, sy);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.spotFont));
          doc.setTextColor(15, 23, 42);
          doc.text(formatElevationNBR(sp.elevation), sx + r + 0.9, sy - 0.45);
        });

        // Cotas do Corte (suportando cotas verticais, horizontais e inclinadas + anti-sobreposição!)
        (showSecDims ? proj.dimensions : []).forEach((d, dIdx) => {
          const du = d.end.x - d.start.x;
          const dz = d.end.y - d.start.y;
          const len = Math.hypot(du, dz);
          if (len < 0.05) return;
          const nu = -dz / len;
          const nz = du / len;
          const off = d.offset ?? 0.4;

          const s1X = originX + d.start.x * mmPerMeter;
          const s1Y = originY - d.start.y * mmPerMeter;
          const s2X = originX + d.end.x * mmPerMeter;
          const s2Y = originY - d.end.y * mmPerMeter;
          const c1X = originX + (d.start.x + nu * off) * mmPerMeter;
          const c1Y = originY - (d.start.y + nz * off) * mmPerMeter;
          const c2X = originX + (d.end.x + nu * off) * mmPerMeter;
          const c2Y = originY - (d.end.y + nz * off) * mmPerMeter;

          const extDx = c1X - s1X;
          const extDy = c1Y - s1Y;
          const extLen = Math.hypot(extDx, extDy) || 1;
          const extUx = extDx / extLen;
          const extUy = extDy / extLen;

          if (isColored) doc.setDrawColor(0, 100, 160);
          else doc.setDrawColor(15, 23, 42);
          doc.setLineWidth(0.14);
          doc.line(s1X + extUx * 0.5, s1Y + extUy * 0.5, c1X + extUx * PAPER_MM_SPEC.dimExtOvershoot, c1Y + extUy * PAPER_MM_SPEC.dimExtOvershoot);
          doc.line(s2X + extUx * 0.5, s2Y + extUy * 0.5, c2X + extUx * PAPER_MM_SPEC.dimExtOvershoot, c2Y + extUy * PAPER_MM_SPEC.dimExtOvershoot);

          doc.setLineWidth(0.2);
          doc.line(c1X, c1Y, c2X, c2Y);
          const tk = PAPER_MM_SPEC.dimTick;
          doc.setLineWidth(0.35);
          doc.line(c1X - tk, c1Y + tk, c1X + tk, c1Y - tk);
          doc.line(c2X - tk, c2Y + tk, c2X + tk, c2Y - tk);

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
          if (layout.isTight) {
            doc.setLineWidth(0.12);
            doc.line(layout.leaderStart.x, layout.leaderStart.y, layout.leaderEnd.x, layout.leaderEnd.y);
          }

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.dimFont));
          if (isColored) doc.setTextColor(0, 90, 150);
          else doc.setTextColor(15, 23, 42);
          const degCCW = -((layout.angleRad * 180) / Math.PI);
          doc.text(labelStr, layout.textX, layout.textY, { align: 'center', angle: degCCW });
        });

        if (vpCropActive && vpAnnotCropBox) {
          doc.restoreGraphicsState();
        }
      } else if (vp.type === 'sitePlan') {
        // Projeção Vetorial 1:1 da Planta de Situação e Cobertura
        const siteData = computeSitePlanData(elements, levels, viewVisibility);
        const effSiteBounds = resolveCroppedBounds(siteData.bounds, vpCfg);
        const sOriginX = vpX + vpW / 2 - effSiteBounds.cx * mmPerMeter;
        const sOriginY = vpY + vpH / 2 + effSiteBounds.cy * mmPerMeter;
        vpCropOrigin = { x: sOriginX, y: sOriginY };
        const showSpBlocks = isCategoryVisibleInView(vpCfg, 'blocks');
        const showSpDims = isCategoryVisibleInView(vpCfg, 'dimensions');
        const showSpTexts = isCategoryVisibleInView(vpCfg, 'textNotes');

        if (vpCropActive && vpCropBox) {
          pushPdfBoxClip(sOriginX, sOriginY, vpCropBox);
        }

        // Divisas do lote + rua + vizinhos (posicionados por fora das cotas externas das divisas)
        const maxEdgeOffM = siteData.autoDimensions
          .filter((d) => d.kind === 'lotEdge')
          .reduce((acc, d) => Math.max(acc, Math.abs(d.offset)), 1.05);
        const outerLabelOffMm = (maxEdgeOffM + 1.25) * mmPerMeter;
        siteData.lots.forEach((lot) => {
          doc.setDrawColor(15, 23, 42);
          doc.setLineWidth(0.45);
          doc.setLineDashPattern([3.5, 1.5, 0.7, 1.5], 0);
          for (let i = 0; i < lot.polygon.length; i++) {
            const p0 = lot.polygon[i];
            const p1 = lot.polygon[(i + 1) % lot.polygon.length];
            doc.line(
              sOriginX + p0.x * mmPerMeter,
              sOriginY - p0.y * mmPerMeter,
              sOriginX + p1.x * mmPerMeter,
              sOriginY - p1.y * mmPerMeter
            );
          }
          doc.setLineDashPattern([], 0);

          const lotCx = (lot.bbox.minX + lot.bbox.maxX) / 2;
          const lotCy = (lot.bbox.minY + lot.bbox.maxY) / 2;
          const midTopX = sOriginX + lotCx * mmPerMeter;
          const midTopY = sOriginY - lot.bbox.maxY * mmPerMeter;
          const midBotY = sOriginY - lot.bbox.minY * mmPerMeter;
          const midLeftX = sOriginX + lot.bbox.minX * mmPerMeter;
          const midRightX = sOriginX + lot.bbox.maxX * mmPerMeter;
          const midY = sOriginY - lotCy * mmPerMeter;

          doc.setTextColor(15, 23, 42);
          if (lot.streetName) {
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.siteStreetFont));
            const sx = lot.streetSide === 'left' ? midLeftX - outerLabelOffMm : lot.streetSide === 'right' ? midRightX + outerLabelOffMm : midTopX;
            const sy = lot.streetSide === 'bottom' ? midBotY + outerLabelOffMm : lot.streetSide === 'left' || lot.streetSide === 'right' ? midY : midTopY - outerLabelOffMm;
            doc.text(lot.streetName.toUpperCase(), sx, sy, { align: 'center', baseline: 'middle' });
          }
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.siteNeighborFont));
          if (lot.leftNeighbor) doc.text(lot.leftNeighbor, midLeftX - outerLabelOffMm, midY, { align: 'right', baseline: 'middle' });
          if (lot.rightNeighbor) doc.text(lot.rightNeighbor, midRightX + outerLabelOffMm, midY, { align: 'left', baseline: 'middle' });
        });

        // Projeção tracejada das paredes do térreo
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.25);
        if (siteData.roofOverlays.length > 0) doc.setLineDashPattern([1.6, 1.0], 0);
        siteData.footprintWalls.forEach((w) => {
          doc.line(
            sOriginX + w.start.x * mmPerMeter,
            sOriginY - w.start.y * mmPerMeter,
            sOriginX + w.end.x * mmPerMeter,
            sOriginY - w.end.y * mmPerMeter
          );
        });
        doc.setLineDashPattern([], 0);

        // Coberturas / Telhados com cumeeiras, espigões e setas %
        siteData.roofOverlays.forEach(({ overlay }) => {
          doc.setDrawColor(15, 23, 42);
          if (isColored) doc.setFillColor(254, 215, 170);
          else doc.setFillColor(248, 250, 252);
          doc.setLineWidth(0.4);
          if (overlay.eavesPolygon.length >= 3) {
            const p0 = overlay.eavesPolygon[0];
            const segs: [number, number][] = [];
            for (let i = 1; i < overlay.eavesPolygon.length; i++) {
              const prev = overlay.eavesPolygon[i - 1];
              const curr = overlay.eavesPolygon[i];
              segs.push([(curr.x - prev.x) * mmPerMeter, -(curr.y - prev.y) * mmPerMeter]);
            }
            doc.lines(segs, sOriginX + p0.x * mmPerMeter, sOriginY - p0.y * mmPerMeter, [1, 1], isWire ? 'S' : 'FD', true);
          }
          doc.setLineWidth(0.3);
          [...overlay.ridgeLines, ...overlay.hipLines].forEach((ln) => {
            doc.line(
              sOriginX + ln.start.x * mmPerMeter,
              sOriginY - ln.start.y * mmPerMeter,
              sOriginX + ln.end.x * mmPerMeter,
              sOriginY - ln.end.y * mmPerMeter
            );
          });
          overlay.slopeArrows.forEach((arr) => {
            const sym = computeRoofSlopeSymbolPaper(
              sOriginX + arr.start.x * mmPerMeter,
              sOriginY - arr.start.y * mmPerMeter,
              sOriginX + arr.end.x * mmPerMeter,
              sOriginY - arr.end.y * mmPerMeter,
              arr.label
            );
            if (!sym) return;
            const [tip, b1, b2] = sym.triangle;
            doc.setFillColor(15, 23, 42);
            doc.triangle(tip.x, tip.y, b1.x, b1.y, b2.x, b2.y, 'F');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(paperMmToPdfPt(sym.fontSizeMm));
            doc.setTextColor(15, 23, 42);
            doc.text(sym.label, sym.textPos.x, sym.textPos.y, {
              align: 'center',
              baseline: 'middle',
              angle: sym.pdfAngleDeg,
            });
          });
        });

        // Infraestrutura externa (F.S, F.A, SUM., CX.1000L)
        (showSpBlocks ? siteData.infraBlocks : []).forEach((b) => {
          const cx = sOriginX + b.position.x * mmPerMeter;
          const cy = sOriginY - b.position.y * mmPerMeter;
          const r = Math.max(1.6, (b.width / 2) * mmPerMeter);
          const cat = getBlockCatalogItem(b.blockType);
          doc.setDrawColor(15, 23, 42);
          doc.setFillColor(255, 255, 255);
          doc.setLineWidth(0.25);
          if (b.blockType === 'water_tank') doc.setLineDashPattern([1.2, 0.8], 0);
          doc.circle(cx, cy, r, 'FD');
          doc.setLineDashPattern([], 0);
          const rawTag = b.label || cat.shortTag;
          if (rawTag) {
            const isTwoLine = rawTag.length > 5 && rawTag.includes('.');
            const fsMm = Math.min(PAPER_MM_SPEC.siteInfraFont, r * (isTwoLine ? 0.52 : 0.7));
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(paperMmToPdfPt(fsMm));
            doc.setTextColor(15, 23, 42);
            if (isTwoLine) {
              const p1 = rawTag.slice(0, rawTag.indexOf('.') + 1);
              const p2 = rawTag.slice(rawTag.indexOf('.') + 1);
              doc.text(p1, cx, cy - fsMm * 0.5, { align: 'center', baseline: 'middle' });
              doc.text(p2, cx, cy + fsMm * 0.52, { align: 'center', baseline: 'middle' });
            } else {
              doc.text(rawTag, cx, cy, { align: 'center', baseline: 'middle' });
            }
          }
        });

        if (vpCropActive && vpCropBox) {
          doc.restoreGraphicsState();
        }
        if (vpCropActive && vpAnnotCropBox) {
          pushPdfBoxClip(sOriginX, sOriginY, vpAnnotCropBox);
        }

        // Cotas técnicas completas da Situação (Automáticas de Divisas/Recuos + Manuais)
        const allSiteDims = showSpDims
          ? [
              ...siteData.autoDimensions.map((ad) => ({
                start: ad.start,
                end: ad.end,
                offset: ad.offset,
                isSetback: ad.kind === 'setback',
              })),
              ...siteData.manualDimensions.map((md) => ({
                start: md.start,
                end: md.end,
                offset: md.offset,
                isSetback: true,
              })),
            ]
          : [];
        allSiteDims.forEach((d, dIdx) => {
          const dx = d.end.x - d.start.x;
          const dy = d.end.y - d.start.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.05) return;
          const nx = -dy / len;
          const ny = dx / len;
          const s1X = sOriginX + d.start.x * mmPerMeter;
          const s1Y = sOriginY - d.start.y * mmPerMeter;
          const s2X = sOriginX + d.end.x * mmPerMeter;
          const s2Y = sOriginY - d.end.y * mmPerMeter;
          const c1X = sOriginX + (d.start.x + nx * d.offset) * mmPerMeter;
          const c1Y = sOriginY - (d.start.y + ny * d.offset) * mmPerMeter;
          const c2X = sOriginX + (d.end.x + nx * d.offset) * mmPerMeter;
          const c2Y = sOriginY - (d.end.y + ny * d.offset) * mmPerMeter;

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

          if (isColored && d.isSetback) {
            doc.setDrawColor(0, 100, 160);
            doc.setTextColor(0, 90, 150);
          } else {
            doc.setDrawColor(15, 23, 42);
            doc.setTextColor(15, 23, 42);
          }

          if (hasExt) {
            doc.setLineWidth(0.14);
            doc.line(s1X + extUx * 0.4, s1Y + extUy * 0.4, c1X + extUx * PAPER_MM_SPEC.dimExtOvershoot, c1Y + extUy * PAPER_MM_SPEC.dimExtOvershoot);
            doc.line(s2X + extUx * 0.4, s2Y + extUy * 0.4, c2X + extUx * PAPER_MM_SPEC.dimExtOvershoot, c2Y + extUy * PAPER_MM_SPEC.dimExtOvershoot);
          }

          const over = PAPER_MM_SPEC.dimOvershoot;
          doc.setLineWidth(0.2);
          doc.line(c1X - mainUx * over, c1Y - mainUy * over, c2X + mainUx * over, c2Y + mainUy * over);

          const tk = PAPER_MM_SPEC.dimTick;
          doc.setLineWidth(0.35);
          doc.line(c1X - tk, c1Y + tk, c1X + tk, c1Y - tk);
          doc.line(c2X - tk, c2Y + tk, c2X + tk, c2Y - tk);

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
          if (layout.isTight) {
            doc.setLineWidth(0.12);
            doc.line(layout.leaderStart.x, layout.leaderStart.y, layout.leaderEnd.x, layout.leaderEnd.y);
          }
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.dimFont));
          const degCCW = -((layout.angleRad * 180) / Math.PI);
          doc.text(labelStr, layout.textX, layout.textY, { align: 'center', baseline: 'middle', angle: degCCW });
        });

        // Textos livres da Situação (view === 'sitePlan')
        (showSpTexts ? siteData.siteTextNotes : []).forEach((tn) => {
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.textNoteBaseFont * ((tn.fontSize || 12) / 12)));
          doc.setTextColor(15, 23, 42);
          doc.text(tn.text, sOriginX + tn.position.x * mmPerMeter, sOriginY - tn.position.y * mmPerMeter, {
            align: 'center',
            baseline: 'middle',
          });
        });

        // Seta de Norte
        const na = siteData.northArrow;
        const nxPos = sOriginX + na.position.x * mmPerMeter;
        const nyPos = sOriginY - na.position.y * mmPerMeter;
        const nr = PAPER_MM_SPEC.siteNorthRadius * na.scale;
        const nRad = -(na.rotation * Math.PI) / 180;
        doc.setDrawColor(15, 23, 42);
        doc.setFillColor(15, 23, 42);
        doc.setLineWidth(0.26);
        doc.circle(nxPos, nyPos, nr, 'S');
        doc.triangle(
          nxPos + Math.sin(nRad) * nr,
          nyPos - Math.cos(nRad) * nr,
          nxPos + Math.sin(nRad + 2.4) * (nr * 0.6),
          nyPos - Math.cos(nRad + 2.4) * (nr * 0.6),
          nxPos,
          nyPos,
          'F'
        );
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(paperMmToPdfPt(PAPER_MM_SPEC.siteNorthFont));
        doc.setTextColor(15, 23, 42);
        doc.text('N', nxPos + Math.sin(nRad) * (nr + 2.8), nyPos - Math.cos(nRad) * (nr + 2.8) + 0.8, { align: 'center' });
        if (vpCropActive && vpAnnotCropBox) {
          doc.restoreGraphicsState();
        }
      }

      doc.restoreGraphicsState();

      // Contorno da Região de Recorte somente se "Região de recorte visível" estiver marcada na vista
      if (vpCfg.cropVisible) {
        doc.setDrawColor(51, 65, 85);
        doc.setLineWidth(0.22);
        doc.setLineDashPattern([], 0);
        if (vpCropBox && vpCropOrigin) {
          doc.rect(
            vpCropOrigin.x + vpCropBox.minX * mmPerMeter,
            vpCropOrigin.y - vpCropBox.maxY * mmPerMeter,
            Math.max(0.5, (vpCropBox.maxX - vpCropBox.minX) * mmPerMeter),
            Math.max(0.5, (vpCropBox.maxY - vpCropBox.minY) * mmPerMeter)
          );
        } else {
          doc.rect(vpX, vpY, vpW, vpH);
        }
      }

      // Rótulo Técnico Inferior da Viewport (NBR 6492)
      const labelY = vpY + vpH + 7;
      const numStr = String(vpIndex + 1).padStart(2, '0');
      const displayVpTitle = (vpCfg.titleOnSheet?.trim() || vp.name).toUpperCase();

      doc.setLineWidth(0.35);
      doc.setDrawColor(30, 30, 30);
      doc.circle(vpX + 4, labelY, 3.5);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(30, 30, 30);
      doc.text(numStr, vpX + 4, labelY + 1, { align: 'center' });

      doc.setFontSize(9);
      doc.text(displayVpTitle, vpX + 11, labelY - 0.5);

      // Linha horizontal de extensão do título
      const titleWidth = doc.getTextWidth(displayVpTitle);
      const lineEndX = Math.min(vpX + vpW, vpX + 11 + titleWidth + 40);
      doc.setLineWidth(0.3);
      doc.line(vpX + 11, labelY + 1.2, lineEndX, labelY + 1.2);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(80, 80, 80);
      doc.text(`ESCALA ${vp.scale}`, vpX + 11, labelY + 5);
    });

    // 5. Coluna Direita de Quadros Normativos acima do Carimbo (Quadro de Áreas + Fossa/Filtro/Sumidouro + Esquadrias)
    let rightColCurY = topM + 12;
    const rightColX = stampX;
    const rightColW = stampWidth;

    // 5A. QUADRO DE ÁREAS URBANÍSTICAS
    if (sheet.showAreaSchedule) {
      const urban = computeUrbanMetrics(elements, levels, projectInfo);
      const startY = rightColCurY;
      doc.setLineWidth(0.35);
      doc.setDrawColor(15, 23, 42);
      doc.setFillColor(245, 247, 250);
      doc.rect(rightColX, rightColCurY, rightColW, 6.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text('QUADRO DE ÁREAS', rightColX + rightColW / 2, rightColCurY + 4.5, { align: 'center' });
      rightColCurY += 6.5;

      const splitX = rightColX + rightColW * 0.62;
      urban.rows.forEach((r) => {
        doc.setLineWidth(0.25);
        doc.line(rightColX, rightColCurY, rightColX + rightColW, rightColCurY);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        doc.text(r.label, rightColX + 3, rightColCurY + 3.8);
        doc.setFont('helvetica', 'normal');
        doc.text(r.value, splitX + (rightColW * 0.38) / 2, rightColCurY + 3.8, { align: 'center' });
        rightColCurY += 5.2;
      });
      doc.setLineWidth(0.35);
      doc.rect(rightColX, startY, rightColW, rightColCurY - startY);
      doc.line(splitX, startY + 6.5, splitX, rightColCurY);
      rightColCurY += 8;
    }

    // 5B. TABELA FOSSA, FILTRO E SUMIDOURO
    if (sheet.showSanitationSchedule) {
      const sanRows = buildSanitationRows(projectInfo, elements.blocks);
      const startY = rightColCurY;
      doc.setLineWidth(0.35);
      doc.setDrawColor(15, 23, 42);
      doc.setFillColor(245, 247, 250);
      doc.rect(rightColX, rightColCurY, rightColW, 6.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(15, 23, 42);
      doc.text('FOSSA, FILTRO E SUMIDOURO', rightColX + rightColW / 2, rightColCurY + 4.5, { align: 'center' });
      rightColCurY += 6.5;

      const cols = [0, 0.17, 0.42, 0.56, 0.69, 0.83, 1.0].map((f) => rightColX + rightColW * f);
      doc.setFillColor(248, 250, 252);
      doc.rect(rightColX, rightColCurY, rightColW, 5.2, 'FD');
      doc.setFontSize(5.8);
      ['', 'CAPACIDADE', 'C', 'Ø', 'ALT.', 'VOL.'].forEach((h, i) => {
        if (h) doc.text(h, (cols[i] + cols[i + 1]) / 2, rightColCurY + 3.6, { align: 'center' });
      });
      rightColCurY += 5.2;

      sanRows.forEach((row) => {
        doc.setLineWidth(0.25);
        doc.line(rightColX, rightColCurY, rightColX + rightColW, rightColCurY);
        const vals = [row.unit, row.spec.capacity, row.spec.length, row.spec.diameter, row.spec.height, row.spec.volume];
        vals.forEach((v, i) => {
          doc.setFont('helvetica', i === 0 || i === 5 ? 'bold' : 'normal');
          doc.setFontSize(5.8);
          doc.text(v, (cols[i] + cols[i + 1]) / 2, rightColCurY + 3.6, { align: 'center' });
        });
        rightColCurY += 5.2;
      });
      doc.setLineWidth(0.35);
      doc.rect(rightColX, startY, rightColW, rightColCurY - startY);
      for (let i = 1; i < cols.length - 1; i++) {
        doc.line(cols[i], startY + 6.5, cols[i], rightColCurY);
      }
      rightColCurY += 8;
    }

    // 5C. Quadro de Quantitativos Opcional (Esquadrias)
    if (sheet.showSchedules) {
      const schX = rightColX;
      const schY = rightColCurY;
      const schW = rightColW;

      doc.setLineWidth(0.35);
      doc.setDrawColor(30, 30, 30);
      doc.setFillColor(245, 247, 250);
      doc.rect(schX, schY, schW, 7, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(30, 30, 30);
      doc.text('QUADRO DE ESQUADRIAS', schX + schW / 2, schY + 5, { align: 'center' });

      // Cabeçalho da Tabela
      doc.setFillColor(235, 240, 245);
      doc.rect(schX, schY + 7, schW, 5.5, 'FD');
      doc.setFontSize(6.5);
      doc.text('CÓD', schX + 4, schY + 11);
      doc.text('TIPO', schX + 22, schY + 11);
      doc.text('LARG (cm)', schX + 55, schY + 11);
      doc.text('ALT (cm)', schX + 90, schY + 11);
      doc.text('PEIT (cm)', schX + 125, schY + 11);
      doc.text('QTD', schX + 158, schY + 11);

      // Dados de Portas Agrupadas
      let rowY = schY + 12.5;
      const doorGroups = new Map<string, { code: string; label: string; count: number; width: number; height: number }>();
      let pIndex = 1;
      elements.doors.forEach((d) => {
        const cat = d.category || 'Giro';
        const key = `${cat}-${Math.round(d.width * 100)}x${Math.round(d.height * 100)}`;
        const existing = doorGroups.get(key) || {
          code: d.tagCode || `P${pIndex++}`,
          label: PDF_DOOR_CAT_LABELS[cat] || 'Porta de Abrir',
          count: 0,
          width: d.width,
          height: d.height,
        };
        existing.count += 1;
        doorGroups.set(key, existing);
      });

      doorGroups.forEach((val) => {
        doc.line(schX, rowY, schX + schW, rowY);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);
        doc.text(val.code, schX + 4, rowY + 3.8);
        doc.text(val.label, schX + 22, rowY + 3.8);
        doc.text(`${Math.round(val.width * 100)}`, schX + 55, rowY + 3.8);
        doc.text(`${Math.round(val.height * 100)}`, schX + 90, rowY + 3.8);
        doc.text('0', schX + 125, rowY + 3.8);
        doc.text(`${val.count}`, schX + 158, rowY + 3.8);
        rowY += 5;
      });

      // Dados de Janelas Agrupadas
      const winGroups = new Map<string, { code: string; label: string; count: number; width: number; height: number; sill: number }>();
      let jIndex = 1;
      elements.windows.forEach((w) => {
        const cat = w.category || 'Correr';
        const key = `${cat}-${Math.round(w.width * 100)}x${Math.round(w.height * 100)}x${Math.round(w.sillHeight * 100)}`;
        const existing = winGroups.get(key) || {
          code: w.tagCode || `J${jIndex++}`,
          label: PDF_WIN_CAT_LABELS[cat] || 'Janela de Correr',
          count: 0,
          width: w.width,
          height: w.height,
          sill: w.sillHeight,
        };
        existing.count += 1;
        winGroups.set(key, existing);
      });

      winGroups.forEach((val) => {
        doc.line(schX, rowY, schX + schW, rowY);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);
        doc.text(val.code, schX + 4, rowY + 3.8);
        doc.text(val.label, schX + 22, rowY + 3.8);
        doc.text(`${Math.round(val.width * 100)}`, schX + 55, rowY + 3.8);
        doc.text(`${Math.round(val.height * 100)}`, schX + 90, rowY + 3.8);
        doc.text(`${Math.round(val.sill * 100)}`, schX + 125, rowY + 3.8);
        doc.text(`${val.count}`, schX + 158, rowY + 3.8);
        rowY += 5;
      });

      // Borda total da tabela
      doc.setLineWidth(0.35);
      doc.rect(schX, schY, schW, rowY - schY);
    }

    // Salva o PDF
    const safeTitle = (stamp.projectTitle || 'Projeto_Fravit').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `${safeTitle}_Prancha_${stamp.sheetNumber || '01'}.pdf`;
    doc.save(filename);
  },
};
