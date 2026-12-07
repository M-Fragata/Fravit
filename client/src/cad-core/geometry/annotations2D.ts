import type { HatchPattern, Point2D, SectionElement, Sheet } from '../types';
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
  options?: { selected?: boolean; label?: string; alpha?: number; scaleFactor?: number; pxPerMm?: number }
) {
  const sc = worldToScreen(pos.x, pos.y);
  const ppm = options?.pxPerMm;
  const sf = options?.scaleFactor ?? 1;
  const r = ppm !== undefined ? PAPER_MM_SPEC.spotRadius * ppm : 7 * sf;
  const fontSize = ppm !== undefined ? PAPER_MM_SPEC.spotFont * ppm : Math.max(8, Math.round(11 * sf));
  const labelFontSize = ppm !== undefined ? PAPER_MM_SPEC.spotLabelFont * ppm : Math.max(7, Math.round(9 * sf));
  const tickExt = ppm !== undefined ? 0.7 * ppm : 4 * sf;
  const tailLen = ppm !== undefined ? 7.2 * ppm : 38 * sf;
  const strokeW = ppm !== undefined ? Math.max(0.65, Math.min(1.6, 0.22 * ppm)) : 1.3;
  const accent = options?.selected ? '#38bdf8' : '#e2e8f0';

  if (r < 1.2) return;

  ctx.save();
  if (options?.alpha !== undefined) ctx.globalAlpha = options.alpha;

  // Círculo central com 2 quadrantes opostos preenchidos (padrão NBR)
  ctx.beginPath();
  ctx.arc(sc.x, sc.y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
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
    ctx.fillStyle = options?.selected ? '#38bdf8' : '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(txt, sc.x + r + tickExt, sc.y - Math.max(1, tickExt * 0.4));

    if (options?.label && labelFontSize >= 1.8) {
      ctx.font = `600 ${labelFontSize}px "Inter", sans-serif`;
      ctx.fillStyle = '#94a3b8';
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
  options?: { selected?: boolean; alpha?: number; pxPerMm?: number }
) {
  const sc = worldToScreen(pos.x, pos.y);
  const ppm = options?.pxPerMm;
  const r =
    ppm !== undefined
      ? PAPER_MM_SPEC.northRadius * (scale || 1) * ppm
      : 20 * (scale || 1);
  const nFont =
    ppm !== undefined
      ? PAPER_MM_SPEC.northFont * (scale || 1) * ppm
      : Math.round(12 * (scale || 1));
  const strokeW = ppm !== undefined ? Math.max(0.7, Math.min(1.8, 0.24 * ppm)) : 1.5;
  const accent = options?.selected ? '#38bdf8' : '#f8fafc';

  if (r < 1.5) return;

  ctx.save();
  if (options?.alpha !== undefined) ctx.globalAlpha = options.alpha;
  ctx.translate(sc.x, sc.y);
  ctx.rotate(-((rotationDeg || 0) * Math.PI) / 180);

  // Círculo externo
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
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
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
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
    ctx.fillStyle = options?.selected ? '#38bdf8' : '#f59e0b';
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
  pxPerMm?: number
) {
  const sf = scaleFactor || 1;
  const numFont = pxPerMm !== undefined ? PAPER_MM_SPEC.openingFont * pxPerMm : Math.max(7.5, Math.round(9.2 * sf * 10) / 10);
  const sillFont = pxPerMm !== undefined ? PAPER_MM_SPEC.openingSillFont * pxPerMm : Math.max(7, Math.round(8.2 * sf * 10) / 10);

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
    ctx.fillStyle = '#f8fafc';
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
  ctx.fillStyle = '#f8fafc';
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
