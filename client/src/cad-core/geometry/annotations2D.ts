import type {
  BIMLevel,
  DoorElement,
  HatchPattern,
  Point2D,
  RoofElement,
  SectionElement,
  Sheet,
  WallElement,
  WindowElement,
} from '../types';
import { PAPER_MM_SPEC } from './viewDisplay';

/**
 * Formata uma cota de nível no padrão ABNT NBR 6492 (+0.00, -0.05, +2.80).
 */
export function formatElevationNBR(elev: number): string {
  if (Math.abs(elev) < 0.005) return '0.00';
  return `${elev > 0 ? '+' : ''}${elev.toFixed(2)}`;
}

/**
 * Formata a tag de esquadria no padrão de prefeitura brasileiro (ex: 80/2.10 ou 1.20/1.00).
 */
export function formatOpeningDimensionTag(width: number, height: number, sillHeight?: number, code?: string): {
  main: string;
  sub?: string;
} {
  const wStr = width < 1 ? `${Math.round(width * 100)}` : width.toFixed(2);
  const hStr = height.toFixed(2);
  const base = `${wStr}/${hStr}`;
  const main = code ? `${code} ${base}` : base;
  const sub = sillHeight !== undefined ? `P=${sillHeight.toFixed(2)}` : undefined;
  return { main, sub };
}

/**
 * Partes estruturadas da tag de esquadria em formato fração vertical (padrão Revit / Prefeitura):
 * Largura acima do traço horizontal, Altura abaixo e Peitoril ao lado (janelas).
 */
export interface OpeningFractionTag {
  widthText: string;
  heightText: string;
  sillText?: string;
  code?: string;
}

export function formatOpeningFractionTag(
  width: number,
  height: number,
  sillHeight?: number,
  code?: string
): OpeningFractionTag {
  const widthText = width < 1 ? `${Math.round(width * 100)}` : width.toFixed(2);
  const heightText = height.toFixed(2);
  const sillText = sillHeight !== undefined ? sillHeight.toFixed(2) : undefined;
  return { widthText, heightText, sillText, code };
}

/**
 * Calcula a posição mundial (em metros) da tag de uma Porta:
 * - Giro / Pivotante: centralizada DENTRO do arco de abertura (circunferência)
 * - Dupla: centralizada entre os dois arcos
 * - Correr / Vão Livre: rente ao vão, centralizada ao lado da folha
 * Soma `door.tagOffset` caso o usuário tenha arrastado a tag manualmente.
 */
export function computeDoorTagWorldPos(
  door: Pick<DoorElement, 'offsetRatio' | 'width' | 'flipFacing' | 'flipHand' | 'category' | 'tagOffset'>,
  host: Pick<WallElement, 'start' | 'end' | 'thickness'>
): Point2D | null {
  const dx = host.end.x - host.start.x;
  const dy = host.end.y - host.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.05) return null;

  const ux = dx / len;
  const uy = dy / len;
  const perpX = -uy;
  const perpY = ux;
  const doorCx = host.start.x + ux * (door.offsetRatio * len);
  const doorCy = host.start.y + uy * (door.offsetRatio * len);
  const facingSign = door.flipFacing ? -1 : 1;
  const cat = door.category || 'Giro';

  let baseX = doorCx;
  let baseY = doorCy;

  if (cat === 'Correr' || cat === 'VaoLivre') {
    const offM = host.thickness / 2 + 0.28;
    baseX = doorCx - perpX * offM * facingSign;
    baseY = doorCy - perpY * offM * facingSign;
  } else if (cat === 'Dupla') {
    // Centralizada entre os dois arcos de abertura
    const offM = Math.max(host.thickness / 2 + 0.22, door.width * 0.24);
    baseX = doorCx + perpX * offM * facingSign;
    baseY = doorCy + perpY * offM * facingSign;
  } else {
    // Giro / Pivotante: posicionada exatamente dentro do setor circular do arco
    const isLeftHinge = !door.flipHand;
    const halfW = door.width / 2;
    const hingeX = isLeftHinge ? doorCx - ux * halfW : doorCx + ux * halfW;
    const hingeY = isLeftHinge ? doorCy - uy * halfW : doorCy + uy * halfW;
    const alongSign = isLeftHinge ? 1 : -1;
    const dist = door.width * 0.42;
    baseX = hingeX + ux * (alongSign * dist) + perpX * (facingSign * dist);
    baseY = hingeY + uy * (alongSign * dist) + perpY * (facingSign * dist);
  }

  return {
    x: baseX + (door.tagOffset?.x || 0),
    y: baseY + (door.tagOffset?.y || 0),
  };
}

/**
 * Calcula a posição mundial (em metros) da tag de uma Janela,
 * somando `win.tagOffset` caso o usuário tenha arrastado a tag manualmente.
 */
export function computeWindowTagWorldPos(
  win: Pick<WindowElement, 'offsetRatio' | 'tagOffset'>,
  host: Pick<WallElement, 'start' | 'end' | 'thickness'>
): Point2D | null {
  const dx = host.end.x - host.start.x;
  const dy = host.end.y - host.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.05) return null;

  const ux = dx / len;
  const uy = dy / len;
  const perpX = -uy;
  const perpY = ux;
  const winCx = host.start.x + ux * (win.offsetRatio * len);
  const winCy = host.start.y + uy * (win.offsetRatio * len);
  const offM = host.thickness / 2 + 0.32;

  return {
    x: winCx + perpX * offM + (win.tagOffset?.x || 0),
    y: winCy + perpY * offM + (win.tagOffset?.y || 0),
  };
}

/**
 * Resolve o símbolo normativo de referência de corte na prancha (padrão Revit / Prefeitura):
 * Ex: vista nº 4 na prancha "A101 - Folha Principal" => { top: '4', bottom: 'A101', isLinked: true }.
 * Caso o corte ainda não tenha sido inserido em nenhuma folha => { top: 'A', bottom: '--', isLinked: false }.
 */
export interface SectionSheetReference {
  top: string;
  bottom: string;
  isLinked: boolean;
}

export function resolveSectionSheetReference(
  section: Pick<SectionElement, 'id' | 'name'>,
  sheets: Sheet[] = []
): SectionSheetReference {
  for (const sheet of sheets) {
    const vps = Array.isArray(sheet.viewports) ? sheet.viewports : [];
    const vpIndex = vps.findIndex((vp) => vp.type === 'section' && vp.targetId === section.id);
    if (vpIndex >= 0) {
      const codeMatch = (sheet.name || '').trim().match(/^([A-Za-z0-9.\-_]+)/);
      const rawCode = codeMatch ? codeMatch[1] : sheet.stamp?.sheetNumber || 'A101';
      const bottom = rawCode.length > 6 ? rawCode.slice(0, 6) : rawCode.toUpperCase();
      return {
        top: String(vpIndex + 1),
        bottom,
        isLinked: true,
      };
    }
  }
  const letterMatch = (section.name || 'A').match(/[A-Za-z]/);
  const letter = letterMatch ? letterMatch[0].toUpperCase() : 'A';
  return {
    top: letter,
    bottom: '--',
    isLinked: false,
  };
}

/**
 * Desenha uma hachura técnica recortada (clipped) ao interior de um polígono 2D no Canvas.
 * Suporta paginação cerâmica 45°, grade 90°, diagonal, grama, concreto e preenchimento sólido.
 */
export function drawHatchPolygon2D(
  ctx: CanvasRenderingContext2D,
  polygon: Point2D[],
  pattern: HatchPattern,
  spacingMeters: number,
  color: string,
  opacity: number,
  worldToScreen: (x: number, y: number) => Point2D,
  zoom: number
) {
  if (polygon.length < 3 || pattern === 'none') return;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  ctx.save();
  ctx.beginPath();
  const p0 = worldToScreen(polygon[0].x, polygon[0].y);
  ctx.moveTo(p0.x, p0.y);
  for (let i = 1; i < polygon.length; i++) {
    const pi = worldToScreen(polygon[i].x, polygon[i].y);
    ctx.lineTo(pi.x, pi.y);
  }
  ctx.closePath();

  // Preenchimento base sutil
  ctx.globalAlpha = pattern === 'solid' ? Math.max(0.22, opacity) : Math.min(0.14, opacity * 0.45);
  ctx.fillStyle = color;
  ctx.fill();

  if (pattern === 'solid') {
    ctx.restore();
    return;
  }

  ctx.clip();
  ctx.globalAlpha = Math.max(0.28, opacity);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 0.9;

  const stepM = Math.max(0.15, spacingMeters || 0.45);
  // Evita excesso de linhas quando muito afastado
  const minWorldStep = 8 / Math.max(zoom, 1);
  const effStep = Math.max(stepM, minWorldStep);

  const drawParallelLines = (angleDeg: number, spacing: number) => {
    const rad = (angleDeg * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const nx = -uy;
    const ny = ux;

    const corners = [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ];
    let nMin = Infinity;
    let nMax = -Infinity;
    let uMin = Infinity;
    let uMax = -Infinity;
    for (const c of corners) {
      const nVal = c.x * nx + c.y * ny;
      const uVal = c.x * ux + c.y * uy;
      if (nVal < nMin) nMin = nVal;
      if (nVal > nMax) nMax = nVal;
      if (uVal < uMin) uMin = uVal;
      if (uVal > uMax) uMax = uVal;
    }

    const startN = Math.floor(nMin / spacing) * spacing;
    let guard = 0;
    ctx.beginPath();
    for (let n = startN; n <= nMax + spacing && guard < 400; n += spacing, guard++) {
      const a = { x: ux * uMin + nx * n, y: uy * uMin + ny * n };
      const b = { x: ux * uMax + nx * n, y: uy * uMax + ny * n };
      const sa = worldToScreen(a.x, a.y);
      const sb = worldToScreen(b.x, b.y);
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
    }
    ctx.stroke();
  };

  if (pattern === 'ceramic45') {
    drawParallelLines(45, effStep);
    drawParallelLines(135, effStep);
  } else if (pattern === 'ceramic90') {
    drawParallelLines(0, effStep);
    drawParallelLines(90, effStep);
  } else if (pattern === 'diagonal') {
    drawParallelLines(45, effStep);
  } else if (pattern === 'grass') {
    const gStep = Math.max(0.65, effStep * 1.4);
    const startX = Math.floor(minX / gStep) * gStep;
    const startY = Math.floor(minY / gStep) * gStep;
    let count = 0;
    ctx.beginPath();
    for (let x = startX; x <= maxX && count < 600; x += gStep) {
      for (let y = startY; y <= maxY && count < 600; y += gStep) {
        count++;
        const offset = (Math.abs(Math.round(x * 7 + y * 13)) % 3) * 0.12;
        const sc = worldToScreen(x + offset, y + offset * 0.6);
        // Pequeno tufo de grama arquitetônico
        ctx.moveTo(sc.x - 4, sc.y + 2);
        ctx.lineTo(sc.x - 2, sc.y - 3);
        ctx.moveTo(sc.x, sc.y + 2);
        ctx.lineTo(sc.x, sc.y - 4);
        ctx.moveTo(sc.x + 4, sc.y + 2);
        ctx.lineTo(sc.x + 2, sc.y - 3);
      }
    }
    ctx.stroke();
  } else if (pattern === 'concrete') {
    const cStep = Math.max(0.55, effStep * 1.2);
    const startX = Math.floor(minX / cStep) * cStep;
    const startY = Math.floor(minY / cStep) * cStep;
    let count = 0;
    for (let x = startX; x <= maxX && count < 600; x += cStep) {
      for (let y = startY; y <= maxY && count < 600; y += cStep) {
        count++;
        const sc = worldToScreen(x, y);
        ctx.beginPath();
        ctx.arc(sc.x, sc.y, 1.3, 0, Math.PI * 2);
        ctx.fill();
        if (count % 2 === 0) {
          ctx.beginPath();
          ctx.moveTo(sc.x + 6, sc.y - 3);
          ctx.lineTo(sc.x + 10, sc.y + 2);
          ctx.lineTo(sc.x + 5, sc.y + 2);
          ctx.closePath();
          ctx.stroke();
        }
      }
    }
  }

  ctx.restore();
}

/**
 * Desenha o símbolo oficial ABNT NBR 6492 de Cota de Nível (Spot Elevation) em planta.
 */
export function drawSpotElevation2D(
  ctx: CanvasRenderingContext2D,
  pos: Point2D,
  elevation: number,
  worldToScreen: (x: number, y: number) => Point2D,
  options?: { selected?: boolean; label?: string; alpha?: number; scaleFactor?: number; pxPerMm?: number; paperMode?: boolean }
) {
  const sc = worldToScreen(pos.x, pos.y);
  const ppm = options?.pxPerMm;
  const sf = options?.scaleFactor ?? 1;
  const isPaper = !!options?.paperMode;
  const r = ppm !== undefined ? PAPER_MM_SPEC.spotRadius * ppm : 7 * sf;
  const fontSize = ppm !== undefined ? PAPER_MM_SPEC.spotFont * ppm : Math.max(8, Math.round(11 * sf));
  const labelFontSize = ppm !== undefined ? PAPER_MM_SPEC.spotLabelFont * ppm : Math.max(7, Math.round(9 * sf));
  const tickExt = ppm !== undefined ? 0.7 * ppm : 4 * sf;
  const tailLen = ppm !== undefined ? 7.2 * ppm : 38 * sf;
  const strokeW = ppm !== undefined ? Math.max(0.65, Math.min(1.6, 0.22 * ppm)) : 1.3;
  const accent = options?.selected ? (isPaper ? '#0284c7' : '#38bdf8') : (isPaper ? '#0f172a' : '#e2e8f0');

  if (r < 1.2) return;

  ctx.save();
  if (options?.alpha !== undefined) ctx.globalAlpha = options.alpha;

  // Círculo central com 2 quadrantes opostos preenchidos (padrão NBR)
  ctx.beginPath();
  ctx.arc(sc.x, sc.y, r, 0, Math.PI * 2);
  ctx.fillStyle = isPaper ? '#ffffff' : 'rgba(15, 23, 42, 0.92)';
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = strokeW;
  ctx.stroke();

  // Quadrante superior direito e inferior esquerdo preenchidos
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.moveTo(sc.x, sc.y);
  ctx.arc(sc.x, sc.y, r, -Math.PI / 2, 0);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(sc.x, sc.y);
  ctx.arc(sc.x, sc.y, r, Math.PI / 2, Math.PI);
  ctx.closePath();
  ctx.fill();

  // Mira estendida (crosshair) + linha de chamada do texto
  ctx.beginPath();
  ctx.moveTo(sc.x - r - tickExt, sc.y);
  ctx.lineTo(sc.x + r + tailLen, sc.y);
  ctx.moveTo(sc.x, sc.y - r - tickExt);
  ctx.lineTo(sc.x, sc.y + r + tickExt);
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(0.55, strokeW * 0.8);
  ctx.stroke();

  // Texto da cota acima da linha (limpo, sem caixinha)
  if (fontSize >= 1.8) {
    const txt = formatElevationNBR(elevation);
    ctx.font = `700 ${fontSize}px "JetBrains Mono", monospace`;
    ctx.fillStyle = options?.selected ? (isPaper ? '#0284c7' : '#38bdf8') : (isPaper ? '#0f172a' : '#f8fafc');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(txt, sc.x + r + tickExt, sc.y - Math.max(1, tickExt * 0.4));

    if (options?.label && labelFontSize >= 1.8) {
      ctx.font = `600 ${labelFontSize}px "Inter", sans-serif`;
      ctx.fillStyle = isPaper ? '#475569' : '#94a3b8';
      ctx.textBaseline = 'top';
      ctx.fillText(options.label, sc.x + r + tickExt, sc.y + Math.max(1, tickExt * 0.5));
    }
  }

  ctx.restore();
}

/**
 * Desenha o símbolo arquitetônico da Seta de Norte (Compass / North Arrow).
 */
export function drawNorthArrow2D(
  ctx: CanvasRenderingContext2D,
  pos: Point2D,
  rotationDeg: number,
  scale: number,
  worldToScreen: (x: number, y: number) => Point2D,
  options?: { selected?: boolean; alpha?: number; pxPerMm?: number; paperMode?: boolean }
) {
  const sc = worldToScreen(pos.x, pos.y);
  const ppm = options?.pxPerMm;
  const isPaper = !!options?.paperMode;
  const r =
    ppm !== undefined
      ? PAPER_MM_SPEC.northRadius * (scale || 1) * ppm
      : 20 * (scale || 1);
  const nFont =
    ppm !== undefined
      ? PAPER_MM_SPEC.northFont * (scale || 1) * ppm
      : Math.round(12 * (scale || 1));
  const strokeW = ppm !== undefined ? Math.max(0.7, Math.min(1.8, 0.24 * ppm)) : 1.5;
  const accent = options?.selected ? (isPaper ? '#0284c7' : '#38bdf8') : (isPaper ? '#0f172a' : '#f8fafc');

  if (r < 1.5) return;

  ctx.save();
  if (options?.alpha !== undefined) ctx.globalAlpha = options.alpha;
  ctx.translate(sc.x, sc.y);
  ctx.rotate(-((rotationDeg || 0) * Math.PI) / 180);

  // Círculo externo
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = isPaper ? '#ffffff' : 'rgba(15, 23, 42, 0.72)';
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = strokeW;
  ctx.stroke();

  // Cruz cardinal
  const ext = r * 0.2;
  ctx.beginPath();
  ctx.moveTo(-r - ext, 0);
  ctx.lineTo(r + ext, 0);
  ctx.moveTo(0, -r - ext);
  ctx.lineTo(0, r + ext);
  ctx.strokeStyle = isPaper ? 'rgba(100, 116, 139, 0.45)' : 'rgba(148, 163, 184, 0.5)';
  ctx.lineWidth = Math.max(0.5, strokeW * 0.65);
  ctx.stroke();

  // Metade direita da seta preenchida (estilo clássico arquitetônico)
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.92);
  ctx.lineTo(r * 0.36, r * 0.58);
  ctx.lineTo(0, r * 0.3);
  ctx.closePath();
  ctx.fillStyle = accent;
  ctx.fill();

  // Metade esquerda vazada
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.92);
  ctx.lineTo(-r * 0.36, r * 0.58);
  ctx.lineTo(0, r * 0.3);
  ctx.closePath();
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(0.6, strokeW * 0.85);
  ctx.stroke();

  // Letra "N" no topo
  if (nFont >= 2) {
    ctx.font = `800 ${nFont}px "Inter", sans-serif`;
    ctx.fillStyle = options?.selected ? (isPaper ? '#0284c7' : '#38bdf8') : (isPaper ? '#0f172a' : '#f59e0b');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('N', 0, -r - ext * 1.1);
  }

  ctx.restore();
}

/**
 * Desenha a etiqueta técnica limpa de porta ou janela (sem caixinha — padrão Revit / Prefeitura):
 *   80           1.20
 *  ----   ou     ---- 1.10  (com peitoril ao lado para janelas)
 *  2.10          1.00
 */
export function drawOpeningTag2D(
  ctx: CanvasRenderingContext2D,
  screenPos: Point2D,
  mainText: string,
  subText?: string,
  accent: string = '#f59e0b',
  scaleFactor: number = 1,
  fraction?: OpeningFractionTag,
  pxPerMm?: number,
  paperMode: boolean = false
) {
  const sf = scaleFactor || 1;
  const numFont = pxPerMm !== undefined ? PAPER_MM_SPEC.openingFont * pxPerMm : Math.max(7.5, Math.round(9.2 * sf * 10) / 10);
  const sillFont = pxPerMm !== undefined ? PAPER_MM_SPEC.openingSillFont * pxPerMm : Math.max(7, Math.round(8.2 * sf * 10) / 10);
  const numColor = paperMode ? '#0f172a' : '#f8fafc';

  if (numFont < 2.0) return;

  if (fraction) {
    ctx.save();
    ctx.font = `700 ${numFont}px "JetBrains Mono", monospace`;
    const wTop = ctx.measureText(fraction.widthText).width;
    const wBot = ctx.measureText(fraction.heightText).width;
    const fracW = Math.max(wTop, wBot) + numFont * 0.35;
    const gap = numFont * 0.28;
    const codeW = fraction.code ? ctx.measureText(fraction.code).width + gap : 0;
    ctx.font = `600 ${sillFont}px "JetBrains Mono", monospace`;
    const sillW = fraction.sillText ? ctx.measureText(fraction.sillText).width + gap : 0;

    const totalW = codeW + fracW + sillW;
    const leftX = screenPos.x - totalW / 2;
    let cursorX = leftX;

    ctx.textBaseline = 'middle';

    // Código opcional (ex: P1 / J2)
    if (fraction.code) {
      ctx.font = `700 ${sillFont}px "JetBrains Mono", monospace`;
      ctx.fillStyle = accent;
      ctx.textAlign = 'left';
      ctx.fillText(fraction.code, cursorX, screenPos.y);
      cursorX += codeW;
    }

    // Fração vertical limpa: Largura / traço horizontal / Altura (sem caixinha!)
    const fracCx = cursorX + fracW / 2;
    const rowOff = numFont * 0.64;
    ctx.font = `700 ${numFont}px "JetBrains Mono", monospace`;
    ctx.fillStyle = numColor;
    ctx.textAlign = 'center';
    ctx.fillText(fraction.widthText, fracCx, screenPos.y - rowOff);
    ctx.fillText(fraction.heightText, fracCx, screenPos.y + rowOff);

    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(0.6, Math.min(1.5, numFont * 0.1));
    ctx.beginPath();
    ctx.moveTo(cursorX, screenPos.y);
    ctx.lineTo(cursorX + fracW, screenPos.y);
    ctx.stroke();

    cursorX += fracW;

    // Peitoril ao lado direito (padrão Prefeitura / Casa do Pedro)
    if (fraction.sillText) {
      ctx.font = `600 ${sillFont}px "JetBrains Mono", monospace`;
      ctx.fillStyle = accent;
      ctx.textAlign = 'left';
      ctx.fillText(fraction.sillText, cursorX + gap, screenPos.y);
    }

    ctx.restore();
    return;
  }

  // Fallback linear limpo (sem caixinha)
  ctx.save();
  ctx.fillStyle = numColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${numFont}px "JetBrains Mono", monospace`;
  if (subText) {
    ctx.fillText(mainText, screenPos.x, screenPos.y - numFont * 0.55);
    ctx.fillStyle = accent;
    ctx.font = `600 ${sillFont}px "JetBrains Mono", monospace`;
    ctx.fillText(subText, screenPos.x, screenPos.y + numFont * 0.55);
  } else {
    ctx.fillText(mainText, screenPos.x, screenPos.y);
  }
  ctx.restore();
}

export interface RoofSlopeSymbolPaper {
  triangle: [Point2D, Point2D, Point2D]; // [tip, base1, base2] em mm de papel (Y para baixo)
  textPos: Point2D;
  fontSizeMm: number;
  svgRotateDeg: number; // rotação horária em graus (SVG)
  pdfAngleDeg: number; // rotação anti-horária em graus (jsPDF)
  label: string;
}

/**
 * Calcula a simbologia arquitetônica de inclinação de telhado (triângulo sólido apontando no sentido
 * do caimento + percentual orientado alinhado atrás da base do triângulo, sem haste).
 * Coordenadas em mm de papel (eixo Y crescente para baixo, padrão SVG / jsPDF).
 */
export function computeRoofSlopeSymbolPaper(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  label: string,
  unitScale = 1
): RoofSlopeSymbolPaper | null {
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) return null;

  const ux = dx / dist;
  const uy = dy / dist;
  const px = -uy;
  const py = ux;

  // Triângulo isósceles largo e sólido (estilo planta de cobertura/situação NBR)
  const s = Math.max(0.01, unitScale);
  const triH = Math.min(2.6 * s, Math.max(1.3 * s, dist * 0.36));
  const triHalfBase = triH * 1.1;

  // Ponta ligeiramente avançada em direção ao beiral para deixar folga confortável ao texto atrás da base
  const tipX = bx + ux * (triH * 0.25);
  const tipY = by + uy * (triH * 0.25);
  const baseX = tipX - ux * triH;
  const baseY = tipY - uy * triH;

  const b1: Point2D = { x: baseX + px * triHalfBase, y: baseY + py * triHalfBase };
  const b2: Point2D = { x: baseX - px * triHalfBase, y: baseY - py * triHalfBase };

  // Fonte proporcional em mm de papel (ou px via unitScale) + posição atrás da base do triângulo
  const fontSizeMm = Math.min(2.2 * s, Math.max(1.6 * s, dist * 0.28));
  const textBack = Math.max(1.8 * s, label.length * fontSizeMm * 0.3 + 0.7 * s);
  const textPos: Point2D = {
    x: baseX - ux * textBack,
    y: baseY - uy * textBack,
  };

  // Orientação do texto: horizontal para setas L/O, vertical de baixo para cima (-90° SVG / +90° PDF) para N/S
  let svgRotateDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (svgRotateDeg > 89) svgRotateDeg -= 180;
  else if (svgRotateDeg <= -91) svgRotateDeg += 180;

  return {
    triangle: [{ x: tipX, y: tipY }, b1, b2],
    textPos,
    fontSizeMm,
    svgRotateDeg,
    pdfAngleDeg: -svgRotateDeg,
    label,
  };
}

/**
 * Blocos de infraestrutura de terreno/cobertura exibidos exclusivamente na Planta de Situação e Cobertura
 * (além de Cortes e 3D), mantendo as Plantas Baixas de Piso limpas conforme ABNT NBR 6492.
 */
export const SITE_ONLY_BLOCK_TYPES = new Set([
  'water_tank',
  'septic_tank',
  'anaerobic_filter',
  'soakaway',
]);

/**
 * Regra de visibilidade de blocos em Planta Baixa de Piso (ABNT NBR 6492 / Revit View Range ~1.20m):
 * Oculta blocos exclusivos da Situação/Cobertura (caixa d'água, fossa, filtro, sumidouro) e elementos
 * com elevação >= 1.80m acima do piso ativo.
 */
export function isBlockVisibleInFloorPlan(block: {
  blockType?: string;
  elevationOffset?: number;
}): boolean {
  if (block.blockType && SITE_ONLY_BLOCK_TYPES.has(block.blockType)) return false;
  if ((block.elevationOffset ?? 0) >= 1.8) return false;
  return true;
}

/**
 * Retorna os telhados de pavimentos inferiores visíveis em vista superior na Planta Baixa
 * do pavimento alvo (ex.: telhados das varandas do 1º pavimento vistos no 2º pavimento).
 * Regra geral: o telhado pertence a um nível abaixo e sua base fica abaixo do plano de corte (+1.25m).
 */
export function getLowerLevelRoofsVisibleInPlan(
  roofs: RoofElement[],
  levels: BIMLevel[],
  targetLevelId?: string
): RoofElement[] {
  if (!targetLevelId || !roofs || roofs.length === 0) return [];
  const targetLevel = levels.find((l) => l.id === targetLevelId);
  if (!targetLevel) return [];

  const getElev = (lvlId?: string) => levels.find((l) => l.id === lvlId)?.elevation ?? 0;

  return roofs
    .filter((rf) => {
      if (rf.polygon.length < 3 || rf.levelId === targetLevel.id) return false;
      const hostElev = getElev(rf.levelId);
      if (hostElev >= targetLevel.elevation - 0.05) return false;
      const roofBaseZ = hostElev + (rf.baseOffset || 0);
      return roofBaseZ <= targetLevel.elevation + 1.25;
    })
    .sort((a, b) => getElev(a.levelId) + (a.baseOffset || 0) - (getElev(b.levelId) + (b.baseOffset || 0)));
}
