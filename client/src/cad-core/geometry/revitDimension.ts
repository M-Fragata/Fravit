import type { Point2D } from '../types';
import { PAPER_MM_SPEC } from './viewDisplay';

export interface RevitDimensionStyle {
  color?: string; // Cor das linhas (default: '#38bdf8')
  textColor?: string; // Cor do texto (default: '#f8fafc')
  dimOvershoot?: number; // Prolongamento da linha de dimensão em pixels (default: 8)
  extOvershoot?: number; // Prolongamento da linha de extensão em pixels (default: 8)
  tickSize?: number; // Meio tamanho do tick a 45° em pixels (default: 6)
  tickWidth?: number; // Espessura do tick (default: 2.2)
  lineWidth?: number; // Espessura das linhas (default: 1.0)
  textOffset?: number; // Distância do texto acima da linha em pixels (default: 8)
  fontSize?: number; // Tamanho da fonte em pixels (default: 12)
  scaleFactor?: number; // Fator anotativo legado (usado apenas se pxPerMm não for informado)
  pxPerMm?: number; // Escala real de papel em px/mm (padrão Revit: cresce no zoom in e encolhe no zoom out)
  staggerIndex?: number; // Índice na cadeia para alternar lado/patamar de textos curtos (ex: 0.15)
  extraNote?: string; // Nota extra opcional abaixo do número (ex: dica durante comando)
}

export interface DimensionLabelLayout {
  textX: number;
  textY: number;
  angleRad: number;
  isTight: boolean;
  leaderStart: Point2D;
  leaderEnd: Point2D;
}

/**
 * Calcula o posicionamento inteligente do texto de uma cota (Canvas, SVG e PDF):
 * quando o segmento é mais curto que a largura do texto (ex: espessura de parede 0.15 em 1:100),
 * desloca o texto com alternância (staggering) e fornece linha líder fina estilo Autodesk Revit.
 */
export function computeDimensionLabelLayout(
  sc1: Point2D,
  sc2: Point2D,
  extUx: number,
  extUy: number,
  labelWidth: number,
  baseTextOffset: number,
  staggerIndex = 0
): DimensionLabelLayout {
  const dx = sc2.x - sc1.x;
  const dy = sc2.y - sc1.y;
  const segLen = Math.hypot(dx, dy) || 1;
  const midX = (sc1.x + sc2.x) / 2;
  const midY = (sc1.y + sc2.y) / 2;

  let angleRad = Math.atan2(dy, dx);
  if (angleRad > Math.PI / 2 || angleRad < -Math.PI / 2) {
    angleRad += Math.PI;
  }

  const isTight = segLen < labelWidth * 1.15;
  if (!isTight) {
    return {
      textX: midX + extUx * baseTextOffset,
      textY: midY + extUy * baseTextOffset,
      angleRad,
      isTight: false,
      leaderStart: { x: midX, y: midY },
      leaderEnd: { x: midX, y: midY },
    };
  }

  // Alterna o lado/altura do deslocamento em cotas curtas adjacentes (0.15 | 2.99 | 0.15)
  const dirSign = staggerIndex % 2 === 0 ? 1 : -1;
  const outDist = dirSign > 0 ? baseTextOffset * 2.35 : -baseTextOffset * 1.85;
  const ux = dx / segLen;
  const uy = dy / segLen;
  const lateralShift = (staggerIndex % 3 === 1 ? 1 : staggerIndex % 3 === 2 ? -1 : 0) * (labelWidth * 0.28);

  const textX = midX + extUx * outDist + ux * lateralShift;
  const textY = midY + extUy * outDist + uy * lateralShift;
  const leaderEnd = {
    x: midX + extUx * (outDist * 0.72) + ux * (lateralShift * 0.6),
    y: midY + extUy * (outDist * 0.72) + uy * (lateralShift * 0.6),
  };

  return {
    textX,
    textY,
    angleRad,
    isTight: true,
    leaderStart: { x: midX, y: midY },
    leaderEnd,
  };
}

/**
 * Desenha cotas técnicas estritamente alinhadas ao padrão Autodesk Revit / NBR:
 * - Linha de dimensão contínua com overshoot passando dos ticks
 * - Linhas de extensão contínuas com overshoot passando além da linha de dimensão
 * - Ticks arquitetônicos a 45° nítidos e mais grossos nas interseções
 * - Valor numérico limpo flutuando acima da linha (sem sufixo 'm', sem caixa/pill de fundo)
 */
export function drawRevitDimension(
  ctx: CanvasRenderingContext2D,
  s1: Point2D,
  s2: Point2D,
  sc1: Point2D,
  sc2: Point2D,
  distVal: number,
  style?: RevitDimensionStyle
): void {
  const color = style?.color ?? '#38bdf8';
  const textColor = style?.textColor ?? '#f8fafc';
  const ppm = style?.pxPerMm;
  const sf = style?.scaleFactor ?? 1;

  const dimOvershoot = ppm !== undefined ? PAPER_MM_SPEC.dimOvershoot * ppm : (style?.dimOvershoot ?? 8) * sf;
  const extOvershoot = ppm !== undefined ? PAPER_MM_SPEC.dimExtOvershoot * ppm : (style?.extOvershoot ?? 8) * sf;
  const tickSize = ppm !== undefined ? PAPER_MM_SPEC.dimTick * ppm : (style?.tickSize ?? 6) * sf;
  const tickWidth =
    ppm !== undefined
      ? Math.max(0.9, Math.min(2.8, 0.34 * ppm))
      : (style?.tickWidth ?? 2.2) * Math.max(0.75, Math.min(1.4, sf));
  const lineWidth =
    ppm !== undefined
      ? Math.max(0.6, Math.min(1.6, 0.16 * ppm))
      : (style?.lineWidth ?? 1.0);
  const textOffset = ppm !== undefined ? PAPER_MM_SPEC.dimTextOffset * ppm : (style?.textOffset ?? 8) * sf;
  const fontSize =
    ppm !== undefined
      ? PAPER_MM_SPEC.dimFont * ppm
      : Math.max(8, Math.round((style?.fontSize ?? 12) * sf));

  const dx = sc2.x - sc1.x;
  const dy = sc2.y - sc1.y;
  const lenDim = Math.hypot(dx, dy);
  if (lenDim < 1) return;

  const ux = dx / lenDim;
  const uy = dy / lenDim;

  // Direção de extensão (de s1 para sc1)
  const extDx = sc1.x - s1.x;
  const extDy = sc1.y - s1.y;
  const extLen = Math.hypot(extDx, extDy);
  // Se sc1 e s1 forem praticamente coincidentes, usa a normal (-uy, ux)
  const extUx = extLen > 0.5 ? extDx / extLen : -uy;
  const extUy = extLen > 0.5 ? extDy / extLen : ux;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;

  // 1. Linhas de extensão contínuas com overshoot além da linha de dimensão
  ctx.beginPath();
  ctx.moveTo(s1.x, s1.y);
  ctx.lineTo(sc1.x + extUx * extOvershoot, sc1.y + extUy * extOvershoot);
  ctx.moveTo(s2.x, s2.y);
  ctx.lineTo(sc2.x + extUx * extOvershoot, sc2.y + extUy * extOvershoot);
  ctx.stroke();

  // 2. Linha de dimensão contínua com overshoot além dos ticks
  ctx.beginPath();
  ctx.moveTo(sc1.x - ux * dimOvershoot, sc1.y - uy * dimOvershoot);
  ctx.lineTo(sc2.x + ux * dimOvershoot, sc2.y + uy * dimOvershoot);
  ctx.stroke();

  // 3. Ticks arquitetônicos a 45° nítidos e mais grossos nas interseções
  ctx.lineWidth = tickWidth;
  ctx.beginPath();
  ctx.moveTo(sc1.x - tickSize, sc1.y + tickSize);
  ctx.lineTo(sc1.x + tickSize, sc1.y - tickSize);
  ctx.moveTo(sc2.x - tickSize, sc2.y + tickSize);
  ctx.lineTo(sc2.x + tickSize, sc2.y - tickSize);
  ctx.stroke();

  // 4. Valor numérico puro no estilo Revit (com deslocamento automático + líder quando o trecho é curto, ex: 0.15)
  if (fontSize >= 1.8) {
    const label = distVal.toFixed(2);
    ctx.font = `600 ${fontSize}px "Inter", -apple-system, sans-serif`;
    const labelW = ctx.measureText(label).width;
    const layout = computeDimensionLabelLayout(
      sc1,
      sc2,
      extUx,
      extUy,
      labelW,
      textOffset,
      style?.staggerIndex ?? 0
    );

    if (layout.isTight) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.75;
      ctx.lineWidth = Math.max(0.55, lineWidth * 0.8);
      ctx.beginPath();
      ctx.moveTo(layout.leaderStart.x, layout.leaderStart.y);
      ctx.lineTo(layout.leaderEnd.x, layout.leaderEnd.y);
      ctx.stroke();
      ctx.restore();
    }

    ctx.translate(layout.textX, layout.textY);
    ctx.rotate(layout.angleRad);
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, 0);

    if (style?.extraNote) {
      ctx.font = `500 10px "Inter", sans-serif`;
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(style.extraNote, 0, Math.max(12, fontSize + 4));
    }
  }

  ctx.restore();
}
