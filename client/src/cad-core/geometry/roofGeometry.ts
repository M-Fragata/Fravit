import * as THREE from 'three';
import type { Point2D, RoofElement, RoofStyle } from '../types';

export interface RoofSlopeArrow {
  start: Point2D;
  end: Point2D;
  label: string;
}

export interface RoofOverlay2D {
  eavesPolygon: Point2D[];
  ridgeLines: { start: Point2D; end: Point2D }[];
  hipLines: { start: Point2D; end: Point2D }[];
  slopeArrows: RoofSlopeArrow[];
  effectiveStyle: RoofStyle;
}

export function getEffectiveRoofStyle(roof: Pick<RoofElement, 'roofStyle' | 'pitch'>): RoofStyle {
  if (roof.roofStyle) return roof.roofStyle;
  return (roof.pitch || 0) <= 3 ? 'flat' : 'hip';
}

function signedArea(poly: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    a += poly[i].x * poly[j].y - poly[j].x * poly[i].y;
  }
  return a / 2;
}

function cleanPolygonCCW(raw: Point2D[]): Point2D[] {
  const pts: Point2D[] = [];
  for (const p of raw) {
    if (pts.length === 0 || Math.hypot(p.x - pts[pts.length - 1].x, p.y - pts[pts.length - 1].y) > 0.01) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  if (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 0.01) {
    pts.pop();
  }
  if (pts.length < 3) return pts;
  if (signedArea(pts) < 0) {
    pts.reverse();
  }
  return pts;
}

/**
 * Expande um polígono 2D para fora pela distância do beiral (overhang) com limite de miter.
 */
export function expandPolygonOutward(rawPoly: Point2D[], overhang: number): Point2D[] {
  const poly = cleanPolygonCCW(rawPoly);
  if (poly.length < 3 || overhang <= 0.001) return poly;

  const n = poly.length;
  const result: Point2D[] = [];

  for (let i = 0; i < n; i++) {
    const pPrev = poly[(i - 1 + n) % n];
    const pCurr = poly[i];
    const pNext = poly[(i + 1) % n];

    const e1x = pCurr.x - pPrev.x;
    const e1y = pCurr.y - pPrev.y;
    const len1 = Math.hypot(e1x, e1y) || 1;
    const n1x = e1y / len1;
    const n1y = -e1x / len1;

    const e2x = pNext.x - pCurr.x;
    const e2y = pNext.y - pCurr.y;
    const len2 = Math.hypot(e2x, e2y) || 1;
    const n2x = e2y / len2;
    const n2y = -e2x / len2;

    // Interseção das duas retas deslocadas
    const a1x = pCurr.x + n1x * overhang;
    const a1y = pCurr.y + n1y * overhang;
    const d1x = e1x / len1;
    const d1y = e1y / len1;

    const a2x = pCurr.x + n2x * overhang;
    const a2y = pCurr.y + n2y * overhang;
    const d2x = e2x / len2;
    const d2y = e2y / len2;

    const cross = d1x * d2y - d1y * d2x;
    if (Math.abs(cross) < 1e-4) {
      result.push({ x: pCurr.x + n2x * overhang, y: pCurr.y + n2y * overhang });
    } else {
      const t = ((a2x - a1x) * d2y - (a2y - a1y) * d2x) / cross;
      let ix = a1x + t * d1x;
      let iy = a1y + t * d1y;
      const miterDist = Math.hypot(ix - pCurr.x, iy - pCurr.y);
      const maxMiter = overhang * 2.5;
      if (miterDist > maxMiter) {
        const scale = maxMiter / miterDist;
        ix = pCurr.x + (ix - pCurr.x) * scale;
        iy = pCurr.y + (iy - pCurr.y) * scale;
      }
      result.push({ x: ix, y: iy });
    }
  }

  return result;
}

interface LocalFrame {
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  uMid: number;
  vMid: number;
  uSpan: number;
  vSpan: number;
}

function computeLocalFrame(poly: Point2D[], angleDeg: number): LocalFrame {
  const rad = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;

  for (const p of poly) {
    const u = p.x * ux + p.y * uy;
    const v = p.x * vx + p.y * vy;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }

  return {
    ux,
    uy,
    vx,
    vy,
    uMin,
    uMax,
    vMin,
    vMax,
    uMid: (uMin + uMax) / 2,
    vMid: (vMin + vMax) / 2,
    uSpan: Math.max(0.05, uMax - uMin),
    vSpan: Math.max(0.05, vMax - vMin),
  };
}

function fromUV(u: number, v: number, f: LocalFrame): Point2D {
  return {
    x: u * f.ux + v * f.vx,
    y: u * f.uy + v * f.vy,
  };
}

function clipPolygonByU(poly: Point2D[], f: LocalFrame, uSplit: number, keepLower: boolean): Point2D[] {
  const out: Point2D[] = [];
  const val = (p: Point2D) => p.x * f.ux + p.y * f.uy;
  const inside = (u: number) => (keepLower ? u <= uSplit + 1e-6 : u >= uSplit - 1e-6);

  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ua = val(a);
    const ub = val(b);
    const inA = inside(ua);
    const inB = inside(ub);

    if (inA && inB) {
      out.push(b);
    } else if (inA && !inB) {
      const t = (uSplit - ua) / (ub - ua || 1e-9);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    } else if (!inA && inB) {
      const t = (uSplit - ua) / (ub - ua || 1e-9);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      out.push(b);
    }
  }
  return cleanPolygonCCW(out);
}

function getPolygonCentroid(poly: Point2D[]): Point2D {
  let sx = 0;
  let sy = 0;
  for (const p of poly) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / (poly.length || 1), y: sy / (poly.length || 1) };
}

function isNearlyRectangular(poly: Point2D[], f: LocalFrame): boolean {
  if (poly.length !== 4) return false;
  const polyArea = Math.abs(signedArea(poly));
  const boxArea = f.uSpan * f.vSpan;
  return boxArea > 0.01 && polyArea / boxArea > 0.92;
}

/**
 * Calcula linhas técnicas 2D do telhado: beiral expandido, cumeeira, espigões e setas de caimento (%).
 */
export function computeRoofOverlay2D(roof: RoofElement): RoofOverlay2D {
  const effectiveStyle = getEffectiveRoofStyle(roof);
  const eavesPolygon = expandPolygonOutward(roof.polygon, roof.overhang || 0);
  const ridgeLines: { start: Point2D; end: Point2D }[] = [];
  const hipLines: { start: Point2D; end: Point2D }[] = [];
  const slopeArrows: RoofSlopeArrow[] = [];

  if (eavesPolygon.length < 3) {
    return { eavesPolygon, ridgeLines, hipLines, slopeArrows, effectiveStyle };
  }

  const angleDeg = roof.slopeDirectionDeg ?? 0;
  const f = computeLocalFrame(eavesPolygon, angleDeg);
  const pitchLabel = `${Math.round((roof.pitch || 0) * 10) / 10}%`;
  const arrowLen = Math.max(0.55, Math.min(1.6, Math.min(f.uSpan, f.vSpan) * 0.28));

  if (effectiveStyle === 'flat') {
    const c = getPolygonCentroid(eavesPolygon);
    if ((roof.pitch || 0) > 0) {
      slopeArrows.push({
        start: { x: c.x + f.ux * (arrowLen * 0.5), y: c.y + f.uy * (arrowLen * 0.5) },
        end: { x: c.x - f.ux * (arrowLen * 0.5), y: c.y - f.uy * (arrowLen * 0.5) },
        label: pitchLabel,
      });
    }
    return { eavesPolygon, ridgeLines, hipLines, slopeArrows, effectiveStyle };
  }

  if (effectiveStyle === 'shed') {
    const c = getPolygonCentroid(eavesPolygon);
    // Água desce na direção -u (do lado alto uMax para o lado baixo uMin)
    slopeArrows.push({
      start: { x: c.x + f.ux * (arrowLen * 0.55), y: c.y + f.uy * (arrowLen * 0.55) },
      end: { x: c.x - f.ux * (arrowLen * 0.55), y: c.y - f.uy * (arrowLen * 0.55) },
      label: pitchLabel,
    });
    return { eavesPolygon, ridgeLines, hipLines, slopeArrows, effectiveStyle };
  }

  if (effectiveStyle === 'gable') {
    // Cumeeira ao longo de v em u = uMid; encontra os extremos reais onde a linha u = uMid cruza o polígono
    const ridgeVs: number[] = [];
    for (let i = 0; i < eavesPolygon.length; i++) {
      const a = eavesPolygon[i];
      const b = eavesPolygon[(i + 1) % eavesPolygon.length];
      const ua = a.x * f.ux + a.y * f.uy;
      const ub = b.x * f.ux + b.y * f.uy;
      if ((ua <= f.uMid && ub >= f.uMid) || (ub <= f.uMid && ua >= f.uMid)) {
        const t = Math.abs(ub - ua) < 1e-6 ? 0.5 : (f.uMid - ua) / (ub - ua);
        const ix = a.x + (b.x - a.x) * t;
        const iy = a.y + (b.y - a.y) * t;
        ridgeVs.push(ix * f.vx + iy * f.vy);
      }
    }
    const vStart = ridgeVs.length >= 2 ? Math.min(...ridgeVs) : f.vMin;
    const vEnd = ridgeVs.length >= 2 ? Math.max(...ridgeVs) : f.vMax;
    ridgeLines.push({ start: fromUV(f.uMid, vStart, f), end: fromUV(f.uMid, vEnd, f) });

    const sideArrow = Math.max(0.45, Math.min(1.2, f.uSpan * 0.22));
    const cLeft = fromUV((f.uMin + f.uMid) / 2, (vStart + vEnd) / 2, f);
    const cRight = fromUV((f.uMid + f.uMax) / 2, (vStart + vEnd) / 2, f);
    slopeArrows.push({
      start: { x: cLeft.x + f.ux * (sideArrow * 0.5), y: cLeft.y + f.uy * (sideArrow * 0.5) },
      end: { x: cLeft.x - f.ux * (sideArrow * 0.5), y: cLeft.y - f.uy * (sideArrow * 0.5) },
      label: pitchLabel,
    });
    slopeArrows.push({
      start: { x: cRight.x - f.ux * (sideArrow * 0.5), y: cRight.y - f.uy * (sideArrow * 0.5) },
      end: { x: cRight.x + f.ux * (sideArrow * 0.5), y: cRight.y + f.uy * (sideArrow * 0.5) },
      label: pitchLabel,
    });
    return { eavesPolygon, ridgeLines, hipLines, slopeArrows, effectiveStyle };
  }

  // 'hip' (4 águas)
  if (isNearlyRectangular(eavesPolygon, f)) {
    const c1 = fromUV(f.uMin, f.vMin, f);
    const c2 = fromUV(f.uMax, f.vMin, f);
    const c3 = fromUV(f.uMax, f.vMax, f);
    const c4 = fromUV(f.uMin, f.vMax, f);

    if (f.uSpan >= f.vSpan) {
      const half = f.vSpan / 2;
      const rA = fromUV(f.uMin + half, f.vMid, f);
      const rB = fromUV(f.uMax - half, f.vMid, f);
      if (Math.hypot(rB.x - rA.x, rB.y - rA.y) > 0.05) {
        ridgeLines.push({ start: rA, end: rB });
      }
      hipLines.push({ start: c1, end: rA }, { start: c4, end: rA }, { start: c2, end: rB }, { start: c3, end: rB });

      const aLen = Math.max(0.4, Math.min(1.0, half * 0.45));
      const south = fromUV(f.uMid, f.vMin + half * 0.5, f);
      const north = fromUV(f.uMid, f.vMax - half * 0.5, f);
      const west = fromUV(f.uMin + half * 0.45, f.vMid, f);
      const east = fromUV(f.uMax - half * 0.45, f.vMid, f);

      slopeArrows.push(
        { start: { x: south.x + f.vx * (aLen * 0.5), y: south.y + f.vy * (aLen * 0.5) }, end: { x: south.x - f.vx * (aLen * 0.5), y: south.y - f.vy * (aLen * 0.5) }, label: pitchLabel },
        { start: { x: north.x - f.vx * (aLen * 0.5), y: north.y - f.vy * (aLen * 0.5) }, end: { x: north.x + f.vx * (aLen * 0.5), y: north.y + f.vy * (aLen * 0.5) }, label: pitchLabel },
        { start: { x: west.x + f.ux * (aLen * 0.45), y: west.y + f.uy * (aLen * 0.45) }, end: { x: west.x - f.ux * (aLen * 0.45), y: west.y - f.uy * (aLen * 0.45) }, label: pitchLabel },
        { start: { x: east.x - f.ux * (aLen * 0.45), y: east.y - f.uy * (aLen * 0.45) }, end: { x: east.x + f.ux * (aLen * 0.45), y: east.y + f.uy * (aLen * 0.45) }, label: pitchLabel }
      );
    } else {
      const half = f.uSpan / 2;
      const rA = fromUV(f.uMid, f.vMin + half, f);
      const rB = fromUV(f.uMid, f.vMax - half, f);
      if (Math.hypot(rB.x - rA.x, rB.y - rA.y) > 0.05) {
        ridgeLines.push({ start: rA, end: rB });
      }
      hipLines.push({ start: c1, end: rA }, { start: c2, end: rA }, { start: c3, end: rB }, { start: c4, end: rB });

      const aLen = Math.max(0.4, Math.min(1.0, half * 0.45));
      const west = fromUV(f.uMin + half * 0.5, f.vMid, f);
      const east = fromUV(f.uMax - half * 0.5, f.vMid, f);
      const south = fromUV(f.uMid, f.vMin + half * 0.45, f);
      const north = fromUV(f.uMid, f.vMax - half * 0.45, f);

      slopeArrows.push(
        { start: { x: west.x + f.ux * (aLen * 0.5), y: west.y + f.uy * (aLen * 0.5) }, end: { x: west.x - f.ux * (aLen * 0.5), y: west.y - f.uy * (aLen * 0.5) }, label: pitchLabel },
        { start: { x: east.x - f.ux * (aLen * 0.5), y: east.y - f.uy * (aLen * 0.5) }, end: { x: east.x + f.ux * (aLen * 0.5), y: east.y + f.uy * (aLen * 0.5) }, label: pitchLabel },
        { start: { x: south.x + f.vx * (aLen * 0.45), y: south.y + f.vy * (aLen * 0.45) }, end: { x: south.x - f.vx * (aLen * 0.45), y: south.y - f.vy * (aLen * 0.45) }, label: pitchLabel },
        { start: { x: north.x - f.vx * (aLen * 0.45), y: north.y - f.vy * (aLen * 0.45) }, end: { x: north.x + f.vx * (aLen * 0.45), y: north.y + f.vy * (aLen * 0.45) }, label: pitchLabel }
      );
    }
    return { eavesPolygon, ridgeLines, hipLines, slopeArrows, effectiveStyle };
  }

  // Fallback para polígonos irregulares em 4 águas (pirâmide convergente ao centroide)
  const center = getPolygonCentroid(eavesPolygon);
  for (let i = 0; i < eavesPolygon.length; i++) {
    const p1 = eavesPolygon[i];
    const p2 = eavesPolygon[(i + 1) % eavesPolygon.length];
    hipLines.push({ start: p1, end: center });

    const edgeMid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const dx = edgeMid.x - center.x;
    const dy = edgeMid.y - center.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.6) {
      const ux = dx / dist;
      const uy = dy / dist;
      const mid = { x: (center.x + edgeMid.x) / 2, y: (center.y + edgeMid.y) / 2 };
      const aLen = Math.min(0.8, dist * 0.35);
      slopeArrows.push({
        start: { x: mid.x - ux * (aLen * 0.5), y: mid.y - uy * (aLen * 0.5) },
        end: { x: mid.x + ux * (aLen * 0.5), y: mid.y + uy * (aLen * 0.5) },
        label: pitchLabel,
      });
    }
  }
  return { eavesPolygon, ridgeLines, hipLines, slopeArrows, effectiveStyle };
}

function pushTri(arr: number[], a: [number, number, number], b: [number, number, number], c: [number, number, number]) {
  arr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
}

/**
 * Emite um plano inclinado com espessura (face superior + face inferior + testeiras perimetrais).
 * Os vértices 2D devem estar em ordem anti-horária (CCW).
 */
function addSlopedSlab(
  pts2D: Point2D[],
  zAt: (p: Point2D) => number,
  thickness: number,
  positions: number[]
) {
  const clean = cleanPolygonCCW(pts2D);
  if (clean.length < 3) return;

  const contour = clean.map((p) => new THREE.Vector2(p.x, p.y));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);

  const botPts: [number, number, number][] = clean.map((p) => [p.x, p.y, zAt(p)]);
  const topPts: [number, number, number][] = clean.map((p) => [p.x, p.y, zAt(p) + thickness]);

  for (const [i0, i1, i2] of tris) {
    // Face superior (CCW -> normal +Z)
    pushTri(positions, topPts[i0], topPts[i1], topPts[i2]);
    // Face inferior (CW -> normal -Z)
    pushTri(positions, botPts[i0], botPts[i2], botPts[i1]);
  }

  // Testeira / Borda lateral ao redor do perímetro
  const n = clean.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    pushTri(positions, botPts[i], botPts[j], topPts[j]);
    pushTri(positions, botPts[i], topPts[j], topPts[i]);
  }
}

/**
 * Emite um fechamento triangular de oitão (gable wall) sob a cobertura de 2 águas.
 */
function addGableWallTriangle(
  pLeft: Point2D,
  pRight: Point2D,
  pRidge: Point2D,
  baseZ: number,
  ridgeZ: number,
  positions: number[],
  flipWinding: boolean
) {
  const a: [number, number, number] = [pLeft.x, pLeft.y, baseZ];
  const b: [number, number, number] = [pRight.x, pRight.y, baseZ];
  const c: [number, number, number] = [pRidge.x, pRidge.y, ridgeZ];
  if (flipWinding) {
    pushTri(positions, a, c, b);
  } else {
    pushTri(positions, a, b, c);
  }
}

export interface RoofFace3D {
  points: { x: number; y: number; z: number }[];
  /** Vetor unitário 2D de queda da água (aponta do ponto alto para o beiral baixo) */
  fallDir: Point2D;
}

/**
 * Avalia a cota Z da superfície inferior do telhado em um ponto (x, y),
 * respeitando o tipo (flat/shed/gable/hip) e a direção `slopeDirectionDeg`.
 */
export function evaluateRoofSurfaceZ(roof: RoofElement, baseZ: number, pt: Point2D, eavesPoly?: Point2D[]): number {
  const poly = eavesPoly || expandPolygonOutward(roof.polygon, roof.overhang || 0);
  if (poly.length < 3) return baseZ;
  const style = getEffectiveRoofStyle(roof);
  const f = computeLocalFrame(poly, roof.slopeDirectionDeg ?? 0);
  const slopeRatio = Math.max(0, roof.pitch || 0) / 100;
  const u = pt.x * f.ux + pt.y * f.uy;
  const v = pt.x * f.vx + pt.y * f.vy;

  if (style === 'flat') {
    return baseZ + Math.max(0, u - f.uMin) * Math.min(0.05, slopeRatio);
  }
  if (style === 'shed') {
    return baseZ + Math.max(0, u - f.uMin) * slopeRatio;
  }
  if (style === 'gable') {
    const distFromEdge = u <= f.uMid ? Math.max(0, u - f.uMin) : Math.max(0, f.uMax - u);
    return baseZ + distFromEdge * slopeRatio;
  }
  // hip (4 águas)
  const d = Math.max(0, Math.min(u - f.uMin, f.uMax - u, v - f.vMin, f.vMax - v));
  return baseZ + d * slopeRatio;
}

/**
 * Retorna os polígonos 3D exatos de cada água (face) do telhado para projeção ortográfica fiel em Cortes e Fachadas.
 */
export function computeRoofFaces3D(roof: RoofElement, baseZ: number): RoofFace3D[] {
  const eavesPoly = expandPolygonOutward(roof.polygon, roof.overhang || 0);
  if (eavesPoly.length < 3) return [];

  const style = getEffectiveRoofStyle(roof);
  const f = computeLocalFrame(eavesPoly, roof.slopeDirectionDeg ?? 0);
  const slopeRatio = Math.max(0, roof.pitch || 0) / 100;
  const faces: RoofFace3D[] = [];

  const lift = (pts: Point2D[], zFn: (p: Point2D) => number, fallDir: Point2D) => {
    const clean = cleanPolygonCCW(pts);
    if (clean.length < 3) return;
    faces.push({
      points: clean.map((p) => ({ x: p.x, y: p.y, z: zFn(p) })),
      fallDir,
    });
  };

  if (style === 'flat') {
    const sFlat = Math.min(0.05, slopeRatio);
    lift(eavesPoly, (p) => baseZ + Math.max(0, p.x * f.ux + p.y * f.uy - f.uMin) * sFlat, { x: -f.ux, y: -f.uy });
    return faces;
  }

  if (style === 'shed') {
    lift(eavesPoly, (p) => baseZ + Math.max(0, p.x * f.ux + p.y * f.uy - f.uMin) * slopeRatio, { x: -f.ux, y: -f.uy });
    return faces;
  }

  if (style === 'gable') {
    const leftPoly = clipPolygonByU(eavesPoly, f, f.uMid, true);
    const rightPoly = clipPolygonByU(eavesPoly, f, f.uMid, false);
    if (leftPoly.length >= 3) {
      lift(leftPoly, (p) => baseZ + Math.max(0, p.x * f.ux + p.y * f.uy - f.uMin) * slopeRatio, { x: -f.ux, y: -f.uy });
    }
    if (rightPoly.length >= 3) {
      lift(rightPoly, (p) => baseZ + Math.max(0, f.uMax - (p.x * f.ux + p.y * f.uy)) * slopeRatio, { x: f.ux, y: f.uy });
    }
    return faces;
  }

  // hip (4 águas)
  if (isNearlyRectangular(eavesPoly, f)) {
    const c1 = fromUV(f.uMin, f.vMin, f);
    const c2 = fromUV(f.uMax, f.vMin, f);
    const c3 = fromUV(f.uMax, f.vMax, f);
    const c4 = fromUV(f.uMin, f.vMax, f);
    const zHip = (p: Point2D) => {
      const u = p.x * f.ux + p.y * f.uy;
      const v = p.x * f.vx + p.y * f.vy;
      const d = Math.max(0, Math.min(u - f.uMin, f.uMax - u, v - f.vMin, f.vMax - v));
      return baseZ + d * slopeRatio;
    };

    if (f.uSpan >= f.vSpan) {
      const half = f.vSpan / 2;
      const rA = fromUV(f.uMin + half, f.vMid, f);
      const rB = fromUV(f.uMax - half, f.vMid, f);
      const isSquare = Math.hypot(rB.x - rA.x, rB.y - rA.y) < 0.03;
      if (isSquare) {
        const apex = fromUV(f.uMid, f.vMid, f);
        lift([c1, c2, apex], zHip, { x: -f.vx, y: -f.vy });
        lift([c2, c3, apex], zHip, { x: f.ux, y: f.uy });
        lift([c3, c4, apex], zHip, { x: f.vx, y: f.vy });
        lift([c4, c1, apex], zHip, { x: -f.ux, y: -f.uy });
      } else {
        lift([c1, c2, rB, rA], zHip, { x: -f.vx, y: -f.vy });
        lift([c2, c3, rB], zHip, { x: f.ux, y: f.uy });
        lift([c3, c4, rA, rB], zHip, { x: f.vx, y: f.vy });
        lift([c4, c1, rA], zHip, { x: -f.ux, y: -f.uy });
      }
    } else {
      const half = f.uSpan / 2;
      const rA = fromUV(f.uMid, f.vMin + half, f);
      const rB = fromUV(f.uMid, f.vMax - half, f);
      const isSquare = Math.hypot(rB.x - rA.x, rB.y - rA.y) < 0.03;
      if (isSquare) {
        const apex = fromUV(f.uMid, f.vMid, f);
        lift([c1, c2, apex], zHip, { x: -f.vx, y: -f.vy });
        lift([c2, c3, apex], zHip, { x: f.ux, y: f.uy });
        lift([c3, c4, apex], zHip, { x: f.vx, y: f.vy });
        lift([c4, c1, apex], zHip, { x: -f.ux, y: -f.uy });
      } else {
        lift([c1, c2, rA], zHip, { x: -f.vx, y: -f.vy });
        lift([c2, c3, rB, rA], zHip, { x: f.ux, y: f.uy });
        lift([c3, c4, rB], zHip, { x: f.vx, y: f.vy });
        lift([c4, c1, rA, rB], zHip, { x: -f.ux, y: -f.uy });
      }
    }
    return faces;
  }

  // Fallback irregular 4 águas
  const center = getPolygonCentroid(eavesPoly);
  let minDist = Infinity;
  for (let i = 0; i < eavesPoly.length; i++) {
    const a = eavesPoly[i];
    const b = eavesPoly[(i + 1) % eavesPoly.length];
    const d = Math.hypot((a.x + b.x) / 2 - center.x, (a.y + b.y) / 2 - center.y);
    if (d < minDist) minDist = d;
  }
  const peakH = Math.max(0.2, (isFinite(minDist) ? minDist : 2) * slopeRatio);
  for (let i = 0; i < eavesPoly.length; i++) {
    const p1 = eavesPoly[i];
    const p2 = eavesPoly[(i + 1) % eavesPoly.length];
    const mx = (p1.x + p2.x) / 2 - center.x;
    const my = (p1.y + p2.y) / 2 - center.y;
    const mLen = Math.hypot(mx, my) || 1;
    lift(
      [p1, p2, center],
      (p) => (Math.hypot(p.x - center.x, p.y - center.y) < 1e-3 ? baseZ + peakH : baseZ),
      { x: mx / mLen, y: my / mLen }
    );
  }
  return faces;
}

/**
 * Constrói a geometria 3D real do telhado (com beiral, inclinação em %, cumeeiras, espigões e testeiras)
 * posicionada na cota mundial Z a partir de `baseZ`.
 */
export function buildRoofGeometry3D(roof: RoofElement, baseZ: number): THREE.BufferGeometry | null {
  const eavesPoly = expandPolygonOutward(roof.polygon, roof.overhang || 0);
  if (eavesPoly.length < 3) return null;

  const style = getEffectiveRoofStyle(roof);
  const angleDeg = roof.slopeDirectionDeg ?? 0;
  const f = computeLocalFrame(eavesPoly, angleDeg);
  const slopeRatio = Math.max(0, roof.pitch || 0) / 100;
  const thickness = roof.thickness ?? 0.16;
  const positions: number[] = [];

  if (style === 'flat') {
    const sFlat = Math.min(0.05, slopeRatio);
    addSlopedSlab(
      eavesPoly,
      (p) => {
        const u = p.x * f.ux + p.y * f.uy;
        return baseZ + (u - f.uMin) * sFlat;
      },
      thickness,
      positions
    );
  } else if (style === 'shed') {
    addSlopedSlab(
      eavesPoly,
      (p) => {
        const u = p.x * f.ux + p.y * f.uy;
        return baseZ + Math.max(0, u - f.uMin) * slopeRatio;
      },
      thickness,
      positions
    );
  } else if (style === 'gable') {
    const leftPoly = clipPolygonByU(eavesPoly, f, f.uMid, true);
    const rightPoly = clipPolygonByU(eavesPoly, f, f.uMid, false);

    if (leftPoly.length >= 3) {
      addSlopedSlab(
        leftPoly,
        (p) => {
          const u = p.x * f.ux + p.y * f.uy;
          return baseZ + Math.max(0, u - f.uMin) * slopeRatio;
        },
        thickness,
        positions
      );
    }
    if (rightPoly.length >= 3) {
      addSlopedSlab(
        rightPoly,
        (p) => {
          const u = p.x * f.ux + p.y * f.uy;
          return baseZ + Math.max(0, f.uMax - u) * slopeRatio;
        },
        thickness,
        positions
      );
    }

    // Fechamento de oitões para plantas quase retangulares (deixa 3D e cortes fechados!)
    if (isNearlyRectangular(eavesPoly, f) && slopeRatio > 0.01) {
      const ridgeH = (f.uSpan / 2) * slopeRatio;
      const ridgeZ = baseZ + ridgeH;
      const p1 = fromUV(f.uMin, f.vMin, f);
      const p2 = fromUV(f.uMax, f.vMin, f);
      const r1 = fromUV(f.uMid, f.vMin, f);
      addGableWallTriangle(p1, p2, r1, baseZ, ridgeZ, positions, false);
      addGableWallTriangle(p1, p2, r1, baseZ, ridgeZ, positions, true);

      const p4 = fromUV(f.uMin, f.vMax, f);
      const p3 = fromUV(f.uMax, f.vMax, f);
      const r2 = fromUV(f.uMid, f.vMax, f);
      addGableWallTriangle(p3, p4, r2, baseZ, ridgeZ, positions, false);
      addGableWallTriangle(p3, p4, r2, baseZ, ridgeZ, positions, true);
    }
  } else {
    // 'hip' (4 águas)
    if (isNearlyRectangular(eavesPoly, f)) {
      const c1 = fromUV(f.uMin, f.vMin, f);
      const c2 = fromUV(f.uMax, f.vMin, f);
      const c3 = fromUV(f.uMax, f.vMax, f);
      const c4 = fromUV(f.uMin, f.vMax, f);

      const zHip = (p: Point2D) => {
        const u = p.x * f.ux + p.y * f.uy;
        const v = p.x * f.vx + p.y * f.vy;
        const d = Math.max(0, Math.min(u - f.uMin, f.uMax - u, v - f.vMin, f.vMax - v));
        return baseZ + d * slopeRatio;
      };

      if (f.uSpan >= f.vSpan) {
        const half = f.vSpan / 2;
        const rA = fromUV(f.uMin + half, f.vMid, f);
        const rB = fromUV(f.uMax - half, f.vMid, f);
        const isSquare = Math.hypot(rB.x - rA.x, rB.y - rA.y) < 0.03;

        if (isSquare) {
          const apex = fromUV(f.uMid, f.vMid, f);
          addSlopedSlab([c1, c2, apex], zHip, thickness, positions);
          addSlopedSlab([c2, c3, apex], zHip, thickness, positions);
          addSlopedSlab([c3, c4, apex], zHip, thickness, positions);
          addSlopedSlab([c4, c1, apex], zHip, thickness, positions);
        } else {
          addSlopedSlab([c1, c2, rB, rA], zHip, thickness, positions);
          addSlopedSlab([c2, c3, rB], zHip, thickness, positions);
          addSlopedSlab([c3, c4, rA, rB], zHip, thickness, positions);
          addSlopedSlab([c4, c1, rA], zHip, thickness, positions);
        }
      } else {
        const half = f.uSpan / 2;
        const rA = fromUV(f.uMid, f.vMin + half, f);
        const rB = fromUV(f.uMid, f.vMax - half, f);
        const isSquare = Math.hypot(rB.x - rA.x, rB.y - rA.y) < 0.03;

        if (isSquare) {
          const apex = fromUV(f.uMid, f.vMid, f);
          addSlopedSlab([c1, c2, apex], zHip, thickness, positions);
          addSlopedSlab([c2, c3, apex], zHip, thickness, positions);
          addSlopedSlab([c3, c4, apex], zHip, thickness, positions);
          addSlopedSlab([c4, c1, apex], zHip, thickness, positions);
        } else {
          addSlopedSlab([c1, c2, rA], zHip, thickness, positions);
          addSlopedSlab([c2, c3, rB, rA], zHip, thickness, positions);
          addSlopedSlab([c3, c4, rB], zHip, thickness, positions);
          addSlopedSlab([c4, c1, rA, rB], zHip, thickness, positions);
        }
      }
    } else {
      // Polígono irregular em 4 águas: águas triangulares convergindo ao centroide elevado
      const center = getPolygonCentroid(eavesPoly);
      let minDist = Infinity;
      for (let i = 0; i < eavesPoly.length; i++) {
        const a = eavesPoly[i];
        const b = eavesPoly[(i + 1) % eavesPoly.length];
        const d = Math.hypot((a.x + b.x) / 2 - center.x, (a.y + b.y) / 2 - center.y);
        if (d < minDist) minDist = d;
      }
      const peakH = Math.max(0.2, (isFinite(minDist) ? minDist : 2) * slopeRatio);

      for (let i = 0; i < eavesPoly.length; i++) {
        const p1 = eavesPoly[i];
        const p2 = eavesPoly[(i + 1) % eavesPoly.length];
        addSlopedSlab(
          [p1, p2, center],
          (p) => (Math.hypot(p.x - center.x, p.y - center.y) < 1e-3 ? baseZ + peakH : baseZ),
          thickness,
          positions
        );
      }
    }
  }

  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}
