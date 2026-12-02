import type { BIMLevel, Point2D, Point3D, StairElement } from '../types';
import { getStairTotalRise } from './levelUtils';

export interface StairBlock {
  cx: number;
  cy: number;
  length: number; // dimensão ao longo da direção `angle`
  width: number;  // dimensão perpendicular
  angle: number;  // radianos
  bottomZ: number; // relativo à base da escada
  topZ: number;    // relativo à base da escada
  isLanding: boolean;
  corners: Point2D[];
}

export interface ComputedStairGeometry {
  totalRise: number;
  stepsCount: number;
  actualRiser: number;
  treadDepth: number;
  width: number;
  blocks: StairBlock[];
  walkLine: Point2D[];
  railPaths3D: Point3D[][]; // em coordenadas Z relativas à base da escada
  boundingPolygon: Point2D[];
}

function makeRectCorners(cx: number, cy: number, length: number, width: number, angle: number): Point2D[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const hl = length / 2;
  const hw = width / 2;
  const dx1 = cos * hl;
  const dy1 = sin * hl;
  const dx2 = -sin * hw;
  const dy2 = cos * hw;
  return [
    { x: cx - dx1 - dx2, y: cy - dy1 - dy2 },
    { x: cx + dx1 - dx2, y: cy + dy1 - dy2 },
    { x: cx + dx1 + dx2, y: cy + dy1 + dy2 },
    { x: cx - dx1 + dx2, y: cy - dy1 + dy2 },
  ];
}

function computeConvexHullOrBounds(blocks: StairBlock[]): Point2D[] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const b of blocks) {
    for (const c of b.corners) {
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }
  }
  if (!isFinite(minX)) return [];
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

/**
 * Calcula geometria completa 2D e 3D da escada (reta, em L com patamar ou em U com patamar)
 * respeitando desnível real entre pavimentos e guarda-corpo lateral opcional.
 */
export function computeStairGeometry(stair: StairElement, levels: BIMLevel[]): ComputedStairGeometry {
  const dx = stair.end.x - stair.start.x;
  const dy = stair.end.y - stair.start.y;
  const drawnLen = Math.hypot(dx, dy);
  const ux = drawnLen > 1e-4 ? dx / drawnLen : 1;
  const uy = drawnLen > 1e-4 ? dy / drawnLen : 0;
  const angle1 = Math.atan2(uy, ux);
  // Vetor normal à esquerda (+90°)
  const lx = -uy;
  const ly = ux;

  const width = Math.max(0.55, stair.width || 0.9);
  const totalRise = getStairTotalRise(stair, levels);
  const targetRiser = Math.max(0.12, Math.min(0.22, stair.riserHeight || 0.175));
  const stepsCount = Math.max(2, Math.round(totalRise / targetRiser));
  const actualRiser = totalRise / stepsCount;
  const defaultTread = Math.max(0.22, stair.treadDepth || 0.28);
  const layout = stair.layout || 'straight';
  const turnSign = stair.turnDirection === 'left' ? 1 : -1;
  const landingDepth = Math.max(width, stair.landingDepth || width);

  const blocks: StairBlock[] = [];
  const walkLine: Point2D[] = [];
  const railPaths3D: Point3D[][] = [];
  const railH = 0.92;
  const waistThick = 0.18;

  if (layout === 'straight' || stepsCount < 4) {
    const effectiveLen = Math.max(0.4, drawnLen);
    const stepLen = effectiveLen / stepsCount;

    for (let s = 0; s < stepsCount; s++) {
      const dist = (s + 0.5) * stepLen;
      const cx = stair.start.x + ux * dist;
      const cy = stair.start.y + uy * dist;
      const topZ = (s + 1) * actualRiser;
      const bottomZ = s === 0 ? 0 : Math.max(0, s * actualRiser - waistThick);

      blocks.push({
        cx,
        cy,
        length: stepLen,
        width,
        angle: angle1,
        bottomZ,
        topZ,
        isLanding: false,
        corners: makeRectCorners(cx, cy, stepLen, width, angle1),
      });
    }

    walkLine.push(
      { x: stair.start.x + ux * (stepLen * 0.4), y: stair.start.y + uy * (stepLen * 0.4) },
      { x: stair.start.x + ux * (effectiveLen - stepLen * 0.3), y: stair.start.y + uy * (effectiveLen - stepLen * 0.3) }
    );

    if (stair.hasRailing !== false) {
      const hw = width / 2 - 0.03;
      for (const side of [-1, 1]) {
        railPaths3D.push([
          { x: stair.start.x + lx * (hw * side), y: stair.start.y + ly * (hw * side), z: railH },
          { x: stair.start.x + ux * effectiveLen + lx * (hw * side), y: stair.start.y + uy * effectiveLen + ly * (hw * side), z: totalRise + railH },
        ]);
      }
    }

    return {
      totalRise,
      stepsCount,
      actualRiser,
      treadDepth: stepLen,
      width,
      blocks,
      walkLine,
      railPaths3D,
      boundingPolygon: computeConvexHullOrBounds(blocks),
    };
  }

  if (layout === 'l-shaped') {
    const run1Steps = Math.max(1, Math.floor((stepsCount - 1) / 2));
    const run2Steps = Math.max(1, stepsCount - 1 - run1Steps);
    const run1Len = Math.max(run1Steps * 0.22, drawnLen > landingDepth + 0.4 ? drawnLen - landingDepth : run1Steps * defaultTread);
    const tread1 = run1Len / run1Steps;
    const tread2 = defaultTread;

    // 1º Lance ao longo de u
    for (let s = 0; s < run1Steps; s++) {
      const dist = (s + 0.5) * tread1;
      const cx = stair.start.x + ux * dist;
      const cy = stair.start.y + uy * dist;
      const topZ = (s + 1) * actualRiser;
      const bottomZ = s === 0 ? 0 : Math.max(0, s * actualRiser - waistThick);

      blocks.push({
        cx,
        cy,
        length: tread1,
        width,
        angle: angle1,
        bottomZ,
        topZ,
        isLanding: false,
        corners: makeRectCorners(cx, cy, tread1, width, angle1),
      });
    }

    // Patamar intermediário (landing)
    const landCx = stair.start.x + ux * (run1Len + landingDepth / 2);
    const landCy = stair.start.y + uy * (run1Len + landingDepth / 2);
    const landTopZ = (run1Steps + 1) * actualRiser;
    const landBotZ = Math.max(0, landTopZ - waistThick);

    blocks.push({
      cx: landCx,
      cy: landCy,
      length: landingDepth,
      width,
      angle: angle1,
      bottomZ: landBotZ,
      topZ: landTopZ,
      isLanding: true,
      corners: makeRectCorners(landCx, landCy, landingDepth, width, angle1),
    });

    // 2º Lance perpendicular na direção (turnSign * l)
    const u2x = lx * turnSign;
    const u2y = ly * turnSign;
    const angle2 = Math.atan2(u2y, u2x);
    const run2StartX = landCx + u2x * (width / 2);
    const run2StartY = landCy + u2y * (width / 2);

    for (let s = 0; s < run2Steps; s++) {
      const dist = (s + 0.5) * tread2;
      const cx = run2StartX + u2x * dist;
      const cy = run2StartY + u2y * dist;
      const stepIdx = run1Steps + 1 + s;
      const topZ = (stepIdx + 1) * actualRiser;
      const bottomZ = Math.max(0, stepIdx * actualRiser - waistThick);

      blocks.push({
        cx,
        cy,
        length: tread2,
        width: landingDepth,
        angle: angle2,
        bottomZ,
        topZ,
        isLanding: false,
        corners: makeRectCorners(cx, cy, tread2, landingDepth, angle2),
      });
    }

    const run2EndX = run2StartX + u2x * (run2Steps * tread2);
    const run2EndY = run2StartY + u2y * (run2Steps * tread2);

    walkLine.push(
      { x: stair.start.x + ux * (tread1 * 0.4), y: stair.start.y + uy * (tread1 * 0.4) },
      { x: landCx, y: landCy },
      { x: run2EndX - u2x * (tread2 * 0.3), y: run2EndY - u2y * (tread2 * 0.3) }
    );

    if (stair.hasRailing !== false) {
      const hw = width / 2 - 0.03;
      const hw2 = landingDepth / 2 - 0.03;
      // Lado externo (oposto à curva) contorna o patamar inteiro
      const outSign = -turnSign;
      const l2x = -u2y;
      const l2y = u2x;
      const out2Sign = turnSign > 0 ? -1 : 1;

      const pStartOut = { x: stair.start.x + lx * (hw * outSign), y: stair.start.y + ly * (hw * outSign), z: railH };
      const pCornerOut = {
        x: stair.start.x + ux * (run1Len + landingDepth - 0.03) + lx * (hw * outSign),
        y: stair.start.y + uy * (run1Len + landingDepth - 0.03) + ly * (hw * outSign),
        z: landTopZ + railH,
      };
      const pLandEndOut = {
        x: run2StartX + l2x * (hw2 * out2Sign),
        y: run2StartY + l2y * (hw2 * out2Sign),
        z: landTopZ + railH,
      };
      const pRun2EndOut = {
        x: run2EndX + l2x * (hw2 * out2Sign),
        y: run2EndY + l2y * (hw2 * out2Sign),
        z: totalRise + railH,
      };
      railPaths3D.push([pStartOut, pCornerOut, pLandEndOut, pRun2EndOut]);

      // Lado interno
      const pStartIn = { x: stair.start.x + lx * (hw * turnSign), y: stair.start.y + ly * (hw * turnSign), z: railH };
      const pCornerIn = {
        x: stair.start.x + ux * run1Len + lx * (hw * turnSign),
        y: stair.start.y + uy * run1Len + ly * (hw * turnSign),
        z: landTopZ + railH,
      };
      const pRun2EndIn = {
        x: run2EndX - l2x * (hw2 * out2Sign),
        y: run2EndY - l2y * (hw2 * out2Sign),
        z: totalRise + railH,
      };
      railPaths3D.push([pStartIn, pCornerIn, pRun2EndIn]);
    }

    return {
      totalRise,
      stepsCount,
      actualRiser,
      treadDepth: tread1,
      width,
      blocks,
      walkLine,
      railPaths3D,
      boundingPolygon: computeConvexHullOrBounds(blocks),
    };
  }

  // 'u-shaped' (Escada em U com patamar duplo)
  const gap = 0.12;
  const run1Steps = Math.max(1, Math.floor((stepsCount - 1) / 2));
  const run2Steps = Math.max(1, stepsCount - 1 - run1Steps);
  const run1Len = Math.max(run1Steps * 0.22, drawnLen > landingDepth + 0.4 ? drawnLen - landingDepth : run1Steps * defaultTread);
  const tread1 = run1Len / run1Steps;
  const tread2 = run1Len / Math.max(1, run2Steps);
  const lateralShift = (width + gap) * turnSign;

  // 1º Lance
  for (let s = 0; s < run1Steps; s++) {
    const dist = (s + 0.5) * tread1;
    const cx = stair.start.x + ux * dist;
    const cy = stair.start.y + uy * dist;
    const topZ = (s + 1) * actualRiser;
    const bottomZ = s === 0 ? 0 : Math.max(0, s * actualRiser - waistThick);

    blocks.push({
      cx,
      cy,
      length: tread1,
      width,
      angle: angle1,
      bottomZ,
      topZ,
      isLanding: false,
      corners: makeRectCorners(cx, cy, tread1, width, angle1),
    });
  }

  // Patamar em U unindo ambos os lances
  const uLandWidth = width * 2 + gap;
  const landCx = stair.start.x + ux * (run1Len + landingDepth / 2) + lx * (lateralShift / 2);
  const landCy = stair.start.y + uy * (run1Len + landingDepth / 2) + ly * (lateralShift / 2);
  const landTopZ = (run1Steps + 1) * actualRiser;
  const landBotZ = Math.max(0, landTopZ - waistThick);

  blocks.push({
    cx: landCx,
    cy: landCy,
    length: landingDepth,
    width: uLandWidth,
    angle: angle1,
    bottomZ: landBotZ,
    topZ: landTopZ,
    isLanding: true,
    corners: makeRectCorners(landCx, landCy, landingDepth, uLandWidth, angle1),
  });

  // 2º Lance voltando paralelo (-u)
  const angle2 = angle1 + Math.PI;
  const run2StartX = stair.start.x + ux * run1Len + lx * lateralShift;
  const run2StartY = stair.start.y + uy * run1Len + ly * lateralShift;

  for (let s = 0; s < run2Steps; s++) {
    const dist = (s + 0.5) * tread2;
    const cx = run2StartX - ux * dist;
    const cy = run2StartY - uy * dist;
    const stepIdx = run1Steps + 1 + s;
    const topZ = (stepIdx + 1) * actualRiser;
    const bottomZ = Math.max(0, stepIdx * actualRiser - waistThick);

    blocks.push({
      cx,
      cy,
      length: tread2,
      width,
      angle: angle2,
      bottomZ,
      topZ,
      isLanding: false,
      corners: makeRectCorners(cx, cy, tread2, width, angle2),
    });
  }

  const run2EndX = run2StartX - ux * (run2Steps * tread2);
  const run2EndY = run2StartY - uy * (run2Steps * tread2);

  walkLine.push(
    { x: stair.start.x + ux * (tread1 * 0.4), y: stair.start.y + uy * (tread1 * 0.4) },
    { x: stair.start.x + ux * (run1Len + landingDepth * 0.5), y: stair.start.y + uy * (run1Len + landingDepth * 0.5) },
    { x: run2StartX + ux * (landingDepth * 0.5), y: run2StartY + uy * (landingDepth * 0.5) },
    { x: run2EndX + ux * (tread2 * 0.3), y: run2EndY + uy * (tread2 * 0.3) }
  );

  if (stair.hasRailing !== false) {
    const hw = width / 2 - 0.03;
    const out1 = -turnSign;
    const out2 = turnSign;
    // Perímetro externo contínuo
    railPaths3D.push([
      { x: stair.start.x + lx * (hw * out1), y: stair.start.y + ly * (hw * out1), z: railH },
      { x: stair.start.x + ux * (run1Len + landingDepth - 0.03) + lx * (hw * out1), y: stair.start.y + uy * (run1Len + landingDepth - 0.03) + ly * (hw * out1), z: landTopZ + railH },
      { x: stair.start.x + ux * (run1Len + landingDepth - 0.03) + lx * (lateralShift + hw * out2), y: stair.start.y + uy * (run1Len + landingDepth - 0.03) + ly * (lateralShift + hw * out2), z: landTopZ + railH },
      { x: run2EndX + lx * (hw * out2), y: run2EndY + ly * (hw * out2), z: totalRise + railH },
    ]);
    // Miolo interno
    railPaths3D.push([
      { x: stair.start.x + lx * (hw * turnSign), y: stair.start.y + ly * (hw * turnSign), z: railH },
      { x: stair.start.x + ux * run1Len + lx * (hw * turnSign), y: stair.start.y + uy * run1Len + ly * (hw * turnSign), z: landTopZ + railH },
      { x: run2StartX - lx * (hw * turnSign), y: run2StartY - ly * (hw * turnSign), z: landTopZ + railH },
      { x: run2EndX - lx * (hw * turnSign), y: run2EndY - ly * (hw * turnSign), z: totalRise + railH },
    ]);
  }

  return {
    totalRise,
    stepsCount,
    actualRiser,
    treadDepth: tread1,
    width,
    blocks,
    walkLine,
    railPaths3D,
    boundingPolygon: computeConvexHullOrBounds(blocks),
  };
}
