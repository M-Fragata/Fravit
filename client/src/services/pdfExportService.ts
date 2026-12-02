import { jsPDF } from 'jspdf';
import type {
  Sheet,
  WallElement,
  DoorElement,
  WindowElement,
  ColumnElement,
  RailingElement,
  DimensionElement,
  RoomElement,
  BlockElement,
  SpotElevationElement,
  TextNoteElement,
  DetailLineElement,
  FilledRegionElement,
  NorthArrowElement,
} from '../cad-core/types';
import { computeInteriorLabelPoint } from '../cad-core/geometry/roomDetection';
import { formatElevationNBR, formatOpeningDimensionTag } from '../cad-core/geometry/annotations2D';
import { getBlockCatalogItem } from '../cad-core/geometry/blockLibrary';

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

export const pdfExportService = {
  exportSheetToPDF: (
    sheet: Sheet,
    elements: {
      walls: WallElement[];
      doors: DoorElement[];
      windows: WindowElement[];
      columns?: ColumnElement[];
      railings?: RailingElement[];
      dimensions: DimensionElement[];
      rooms: RoomElement[];
      blocks?: BlockElement[];
      spotElevations?: SpotElevationElement[];
      textNotes?: TextNoteElement[];
      detailLines?: DetailLineElement[];
      filledRegions?: FilledRegionElement[];
      northArrows?: NorthArrowElement[];
    },
    showOpeningTags = true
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

    // 3. Carimbo / Selo Técnico NBR no canto inferior direito
    const stampWidth = Math.min(178, rightM - leftM - 10);
    const stampHeight = 65;
    const stampX = rightM - stampWidth;
    const stampY = bottomM - stampHeight;

    doc.setLineWidth(0.4);
    doc.rect(stampX, stampY, stampWidth, stampHeight);

    // Divisões do Carimbo
    doc.line(stampX, stampY + 14, stampX + stampWidth, stampY + 14);
    doc.line(stampX, stampY + 28, stampX + stampWidth, stampY + 28);
    doc.line(stampX, stampY + 44, stampX + stampWidth, stampY + 44);

    doc.line(stampX + stampWidth * 0.65, stampY + 28, stampX + stampWidth * 0.65, stampY + stampHeight);
    doc.line(stampX + stampWidth * 0.35, stampY + 44, stampX + stampWidth * 0.35, stampY + stampHeight);

    // Textos do Carimbo
    doc.setTextColor(30, 30, 30);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(sheet.stamp.projectTitle || 'PROJETO ARQUITETÔNICO', stampX + 4, stampY + 9);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text('PROPRIETÁRIO / CLIENTE:', stampX + 4, stampY + 19);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(sheet.stamp.clientName || 'CLIENTE', stampX + 4, stampY + 24);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text('CONTEÚDO:', stampX + 4, stampY + 33);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(sheet.stamp.sheetTitle || 'PLANTAS, CORTES E QUADROS', stampX + 4, stampY + 39);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text('RESPONSÁVEL TÉCNICO / AUTOR:', stampX + stampWidth * 0.65 + 3, stampY + 33);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(sheet.stamp.authorName || 'FRAVIT BIM', stampX + stampWidth * 0.65 + 3, stampY + 39);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text('DATA:', stampX + 4, stampY + 49);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(sheet.stamp.date || new Date().toLocaleDateString('pt-BR'), stampX + 4, stampY + 56);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text('ESCALA:', stampX + stampWidth * 0.35 + 3, stampY + 49);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(sheet.stamp.scale || 'INDICADA', stampX + stampWidth * 0.35 + 3, stampY + 56);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text('PRANCHA:', stampX + stampWidth * 0.65 + 3, stampY + 49);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(sheet.stamp.sheetNumber || '01/01', stampX + stampWidth * 0.65 + 3, stampY + 58);

    // 4. Renderização das Viewports na Folha
    sheet.viewports.forEach((vp, vpIndex) => {
      const vpX = leftM + (vp.x || 30);
      const vpY = topM + (vp.y || 30);
      const vpW = vp.width || 300;
      const vpH = vp.height || 220;
      const mmPerMeter = SCALE_RATIOS[vp.scale] || 20;

      // Moldura da Viewport (tracejado fino de referência)
      doc.setDrawColor(210, 215, 220);
      doc.setLineWidth(0.15);
      doc.setLineDashPattern([2, 2], 0);
      doc.rect(vpX, vpY, vpW, vpH);
      doc.setLineDashPattern([], 0);

      // Centro geométrico da viewport para projeção do modelo
      const centerX = vpX + vpW / 2;
      const centerY = vpY + vpH / 2;

      // Desenho dos Elementos da Planta Baixa na Escala (Filtrado pelo Nível da Viewport)
      if (vp.type === 'plan') {
        const matchLvl = (lvlId?: string) => !vp.targetId || !lvlId || lvlId === vp.targetId;
        const vpWalls = elements.walls.filter((w) => matchLvl(w.levelId));
        const vpDoors = elements.doors.filter((d) => matchLvl(d.levelId));
        const vpWindows = elements.windows.filter((w) => matchLvl(w.levelId));
        const vpColumns = (elements.columns || []).filter((c) => matchLvl(c.levelId));
        const vpRailings = (elements.railings || []).filter((r) => matchLvl(r.levelId));
        const vpDims = elements.dimensions.filter((d) => (!d.view || d.view === 'plan') && matchLvl(d.levelId));
        const vpRooms = elements.rooms.filter((rm) => matchLvl(rm.levelId));
        const vpBlocks = (elements.blocks || []).filter((b) => matchLvl(b.levelId));
        const vpFilledRegions = (elements.filledRegions || []).filter((fr) => matchLvl(fr.levelId));
        const vpDetailLines = (elements.detailLines || []).filter((dl) => matchLvl(dl.levelId));
        const vpSpotElevations = (elements.spotElevations || []).filter((sp) => matchLvl(sp.levelId));
        const vpTextNotes = (elements.textNotes || []).filter((tn) => matchLvl(tn.levelId));
        const vpNorthArrows = (elements.northArrows || []).filter((na) => matchLvl(na.levelId));

        // Regiões preenchidas / Hachuras (contorno técnico suave)
        vpFilledRegions.forEach((fr) => {
          if (fr.polygon.length < 3) return;
          doc.setDrawColor(140, 150, 165);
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
        });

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

        // Paredes com Linhas Fortes de Corte NBR
        doc.setDrawColor(0, 0, 0);
        doc.setFillColor(30, 40, 50);

        vpWalls.forEach((wall) => {
          const wStartX = centerX + wall.start.x * mmPerMeter;
          const wStartY = centerY - wall.start.y * mmPerMeter;
          const wEndX = centerX + wall.end.x * mmPerMeter;
          const wEndY = centerY - wall.end.y * mmPerMeter;

          doc.setLineWidth(Math.max(0.4, wall.thickness * mmPerMeter));
          doc.line(wStartX, wStartY, wEndX, wEndY);
        });

        // Pilares estruturais
        doc.setFillColor(15, 23, 42);
        vpColumns.forEach((col) => {
          const cx = centerX + col.position.x * mmPerMeter;
          const cy = centerY - col.position.y * mmPerMeter;
          if (col.shape === 'circular') {
            doc.circle(cx, cy, (col.width / 2) * mmPerMeter, 'F');
          } else {
            const w = col.width * mmPerMeter;
            const d = col.depth * mmPerMeter;
            doc.rect(cx - w / 2, cy - d / 2, w, d, 'F');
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

          // Limpa abertura na parede
          doc.setDrawColor(255, 255, 255);
          doc.setLineWidth(Math.max(0.5, host.thickness * mmPerMeter + 0.3));
          doc.line(pLeftX, pLeftY, pRightX, pRightY);

          doc.setLineWidth(0.25);
          doc.setDrawColor(0, 0, 0);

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

          if (showOpeningTags && door.showTag !== false) {
            const tag = formatOpeningDimensionTag(door.width, door.height, undefined, door.tagCode);
            const tagX = centerX + (doorCx - nx * facing * (host.thickness / 2 + 0.3)) * mmPerMeter;
            const tagY = centerY - (doorCy - ny * facing * (host.thickness / 2 + 0.3)) * mmPerMeter;
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(5.5);
            doc.setTextColor(120, 60, 10);
            doc.text(tag.main, tagX, tagY, { align: 'center' });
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

          doc.setDrawColor(255, 255, 255);
          doc.setLineWidth(Math.max(0.5, host.thickness * mmPerMeter + 0.3));
          doc.line(p1X, p1Y, p2X, p2Y);

          doc.setLineWidth(0.3);
          doc.setDrawColor(0, 100, 180);
          if (win.category === 'Basculante') doc.setLineDashPattern([1.5, 0.9], 0);
          doc.line(p1X, p1Y, p2X, p2Y);
          doc.setLineDashPattern([], 0);

          if (showOpeningTags && win.showTag !== false) {
            const tag = formatOpeningDimensionTag(win.width, win.height, win.sillHeight, win.tagCode);
            const tagX = centerX + (winCx + nx * (host.thickness / 2 + 0.32)) * mmPerMeter;
            const tagY = centerY - (winCy + ny * (host.thickness / 2 + 0.32)) * mmPerMeter;
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(5.5);
            doc.setTextColor(0, 90, 150);
            doc.text(tag.main, tagX, tagY, { align: 'center' });
            if (tag.sub) {
              doc.setFontSize(4.8);
              doc.setTextColor(80, 90, 105);
              doc.text(tag.sub, tagX, tagY + 2.2, { align: 'center' });
            }
          }
        });

        // Cotas no Padrão Revit
        vpDims.forEach((dim) => {
            const dx = dim.end.x - dim.start.x;
            const dy = dim.end.y - dim.start.y;
            const len = Math.hypot(dx, dy);
            if (len < 0.05) return;

            const ux = dx / len;
            const uy = dy / len;
            const nx = -uy;
            const ny = ux;
            const offset = dim.offset || 0.4;

            const c1X = centerX + (dim.start.x + nx * offset) * mmPerMeter;
            const c1Y = centerY - (dim.start.y + ny * offset) * mmPerMeter;
            const c2X = centerX + (dim.end.x + nx * offset) * mmPerMeter;
            const c2Y = centerY - (dim.end.y + ny * offset) * mmPerMeter;

            doc.setLineWidth(0.2);
            doc.setDrawColor(0, 100, 160);
            doc.line(c1X, c1Y, c2X, c2Y);

            // Ticks a 45°
            doc.setLineWidth(0.4);
            doc.line(c1X - 1.2, c1Y + 1.2, c1X + 1.2, c1Y - 1.2);
            doc.line(c2X - 1.2, c2Y + 1.2, c2X + 1.2, c2Y - 1.2);

            // Texto sem 'm'
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7);
            doc.setTextColor(0, 80, 140);
            doc.text(len.toFixed(2), (c1X + c2X) / 2, (c1Y + c2Y) / 2 - 1.2, { align: 'center' });
          });

        // Tags de Cômodos com Área m² (ponto interno garantido para ambientes em L/U)
        vpRooms.forEach((room) => {
          if (room.polygon.length < 3) return;
          const lp = computeInteriorLabelPoint(room.polygon);
          const cx = lp.x;
          const cy = lp.y;

          const tX = centerX + cx * mmPerMeter;
          const tY = centerY - cy * mmPerMeter;

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8);
          doc.setTextColor(30, 30, 30);
          doc.text(room.name.toUpperCase(), tX, tY, { align: 'center' });

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7);
          doc.setTextColor(50, 120, 50);
          doc.text(`${room.areaM2.toFixed(2)} m²`, tX, tY + 3.5, { align: 'center' });
        });

        // Cotas de Nível NBR 6492
        vpSpotElevations.forEach((sp) => {
          const sx = centerX + sp.position.x * mmPerMeter;
          const sy = centerY - sp.position.y * mmPerMeter;
          const r = 2.0;
          doc.setDrawColor(20, 20, 20);
          doc.setLineWidth(0.25);
          doc.circle(sx, sy, r, 'S');
          doc.line(sx - r - 1, sy, sx + r + 1, sy);
          doc.line(sx, sy - r - 1, sx, sy + r + 1);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6);
          doc.setTextColor(20, 20, 20);
          doc.text(formatElevationNBR(sp.elevation), sx + r + 1.8, sy + 0.9);
        });

        // Textos Livres
        vpTextNotes.forEach((tn) => {
          const tx = centerX + tn.position.x * mmPerMeter;
          const ty = centerY - tn.position.y * mmPerMeter;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(Math.max(5.5, (tn.fontSize || 12) * 0.5));
          doc.setTextColor(25, 25, 25);
          doc.text(tn.text, tx, ty);
        });

        // Seta de Norte
        vpNorthArrows.forEach((na) => {
          const nxPos = centerX + na.position.x * mmPerMeter;
          const nyPos = centerY - na.position.y * mmPerMeter;
          const r = 5.5 * (na.scale || 1);
          const rad = -((na.rotation || 0) * Math.PI) / 180;
          const tipX = nxPos + Math.sin(rad) * r;
          const tipY = nyPos - Math.cos(rad) * r;
          const baseLX = nxPos + Math.sin(rad - 2.4) * (r * 0.6);
          const baseLY = nyPos - Math.cos(rad - 2.4) * (r * 0.6);
          const baseRX = nxPos + Math.sin(rad + 2.4) * (r * 0.6);
          const baseRY = nyPos - Math.cos(rad + 2.4) * (r * 0.6);

          doc.setDrawColor(20, 20, 20);
          doc.setFillColor(20, 20, 20);
          doc.setLineWidth(0.3);
          doc.circle(nxPos, nyPos, r, 'S');
          doc.triangle(tipX, tipY, baseRX, baseRY, nxPos, nyPos, 'F');
          doc.triangle(tipX, tipY, baseLX, baseLY, nxPos, nyPos, 'S');

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7);
          doc.setTextColor(20, 20, 20);
          doc.text('N', nxPos + Math.sin(rad) * (r + 3.2), nyPos - Math.cos(rad) * (r + 3.2) + 1, { align: 'center' });
        });
      }

      // Rótulo Técnico Inferior da Viewport (NBR 6492)
      const labelY = vpY + vpH + 7;
      const numStr = String(vpIndex + 1).padStart(2, '0');

      doc.setLineWidth(0.35);
      doc.setDrawColor(30, 30, 30);
      doc.circle(vpX + 4, labelY, 3.5);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(30, 30, 30);
      doc.text(numStr, vpX + 4, labelY + 1, { align: 'center' });

      doc.setFontSize(9);
      doc.text(vp.name.toUpperCase(), vpX + 11, labelY - 0.5);

      // Linha horizontal de extensão do título
      const titleWidth = doc.getTextWidth(vp.name.toUpperCase());
      const lineEndX = Math.min(vpX + vpW, vpX + 11 + titleWidth + 40);
      doc.setLineWidth(0.3);
      doc.line(vpX + 11, labelY + 1.2, lineEndX, labelY + 1.2);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(80, 80, 80);
      doc.text(`ESCALA ${vp.scale}`, vpX + 11, labelY + 5);
    });

    // 5. Quadro de Quantitativos Opcional (Tabela de Esquadrias e Ambientes)
    if (sheet.showSchedules) {
      const schX = sheet.schedulePosition?.x ? leftM + sheet.schedulePosition.x : rightM - stampWidth;
      const schY = sheet.schedulePosition?.y ? topM + sheet.schedulePosition.y : topM + 15;
      const schW = stampWidth;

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
    const safeTitle = (sheet.stamp.projectTitle || 'Projeto_Fravit').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `${safeTitle}_Prancha_${sheet.stamp.sheetNumber || '01'}.pdf`;
    doc.save(filename);
  },
};
