import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { Maximize2, ZoomIn, ZoomOut, Map } from 'lucide-react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import { computeSitePlanData } from '../../cad-core/geometry/sheetProjection';
import { computeUrbanMetrics } from '../../cad-core/geometry/urbanMetrics';
import { getBlockCatalogItem } from '../../cad-core/geometry/blockLibrary';
import { computeRoofSlopeSymbolPaper } from '../../cad-core/geometry/annotations2D';

/**
 * Vista dedicada de Situação e Cobertura (Planta de Implantação no Lote + Telhados com Setas % + Recuos + Norte).
 * Suporta Zoom no cursor via Scroll, Pan no botão do meio e duplo clique para enquadrar.
 */
export const SitePlanView: React.FC = () => {
  const { elements, levels, projectInfo } = useBIM();
  const containerRef = useRef<HTMLDivElement>(null);

  const siteData = useMemo(() => computeSitePlanData(elements, levels), [elements, levels]);
  const urban = useMemo(() => computeUrbanMetrics(elements, levels, projectInfo), [elements, levels, projectInfo]);

  const [zoom, setZoom] = useState<number>(28); // px por metro
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const zoomRef = useRef(28);
  const panRef = useRef({ x: 0, y: 0 });
  const isPanningRef = useRef(false);
  const dragStartRef = useRef({ mx: 0, my: 0, px: 0, py: 0 });
  const lastMidRef = useRef(0);

  const fitView = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const w = Math.max(300, el.clientWidth - 280);
    const h = Math.max(240, el.clientHeight - 80);
    const fitZ = Math.max(8, Math.min(80, Math.min(w / (siteData.bounds.widthM + 4), h / (siteData.bounds.heightM + 4))));
    const nextPan = {
      x: (el.clientWidth - 220) / 2 - siteData.bounds.cx * fitZ,
      y: el.clientHeight / 2 + siteData.bounds.cy * fitZ,
    };
    zoomRef.current = fitZ;
    panRef.current = nextPan;
    setZoom(fitZ);
    setPan(nextPan);
  }, [siteData.bounds]);

  useEffect(() => {
    const id = requestAnimationFrame(fitView);
    return () => cancelAnimationFrame(id);
  }, [fitView]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const oldZ = zoomRef.current;
      const oldP = panRef.current;
      const nextZ = Math.max(6, Math.min(140, oldZ * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      const wx = (mx - oldP.x) / oldZ;
      const wy = -(my - oldP.y) / oldZ;
      const nextP = { x: mx - wx * nextZ, y: my + wy * nextZ };
      zoomRef.current = nextZ;
      panRef.current = nextP;
      setZoom(nextZ);
      setPan(nextP);
    };
    const release = () => {
      isPanningRef.current = false;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('pointerup', release);
    window.addEventListener('blur', release);
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('blur', release);
    };
  }, []);

  const toScreen = (x: number, y: number) => ({
    sx: pan.x + x * zoom,
    sy: pan.y - y * zoom,
  });

  return (
    <div
      ref={containerRef}
      onAuxClick={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          const now = Date.now();
          if (now - lastMidRef.current < 350) {
            lastMidRef.current = 0;
            fitView();
            return;
          }
          lastMidRef.current = now;
          isPanningRef.current = true;
          dragStartRef.current = { mx: e.clientX, my: e.clientY, px: panRef.current.x, py: panRef.current.y };
        }
      }}
      onPointerMove={(e) => {
        if (!isPanningRef.current) return;
        if ((e.buttons & 4) === 0) {
          isPanningRef.current = false;
          return;
        }
        const nextP = {
          x: dragStartRef.current.px + (e.clientX - dragStartRef.current.mx),
          y: dragStartRef.current.py + (e.clientY - dragStartRef.current.my),
        };
        panRef.current = nextP;
        setPan(nextP);
      }}
      onPointerUp={() => {
        isPanningRef.current = false;
      }}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        background: '#0b1120',
        userSelect: 'none',
      }}
    >
      {/* Cabeçalho Flutuante da Vista */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          left: 14,
          zIndex: 20,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '6px 12px',
          borderRadius: 8,
          background: 'rgba(15, 23, 42, 0.92)',
          border: '1px solid var(--border-color)',
          fontSize: 12,
        }}
      >
        <Map size={14} color="var(--cad-cyan)" />
        <strong style={{ color: '#f8fafc' }}>Planta de Situação e Cobertura</strong>
        <button
          onClick={() => {
            bimStore.openViewTab('plan');
            bimStore.setActiveTool('siteBoundary');
          }}
          style={{
            background: 'rgba(16, 185, 129, 0.16)',
            color: '#34d399',
            border: '1px solid rgba(16, 185, 129, 0.4)',
            borderRadius: 5,
            padding: '3px 8px',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          + Desenhar Terreno (LT)
        </button>
        <div style={{ display: 'flex', gap: 3 }}>
          <button
            onClick={() => setZoom((z) => Math.max(6, z / 1.2))}
            style={{ background: 'transparent', border: '1px solid var(--border-color)', color: '#cbd5e1', padding: 3, borderRadius: 4, cursor: 'pointer' }}
          >
            <ZoomOut size={12} />
          </button>
          <button
            onClick={fitView}
            style={{ background: 'transparent', border: '1px solid var(--border-color)', color: '#cbd5e1', padding: '3px 6px', borderRadius: 4, cursor: 'pointer' }}
          >
            <Maximize2 size={12} />
          </button>
          <button
            onClick={() => setZoom((z) => Math.min(140, z * 1.2))}
            style={{ background: 'transparent', border: '1px solid var(--border-color)', color: '#cbd5e1', padding: 3, borderRadius: 4, cursor: 'pointer' }}
          >
            <ZoomIn size={12} />
          </button>
        </div>
      </div>

      {/* Painel Resumo de Áreas Urbanísticas ao vivo à direita */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          right: 14,
          zIndex: 20,
          width: 235,
          background: 'rgba(15, 23, 42, 0.94)',
          border: '1px solid var(--border-color)',
          borderRadius: 8,
          overflow: 'hidden',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        }}
      >
        <div
          style={{
            padding: '7px 10px',
            background: 'rgba(56, 189, 248, 0.12)',
            borderBottom: '1px solid var(--border-color)',
            fontSize: 11,
            fontWeight: 700,
            color: '#38bdf8',
          }}
        >
          QUADRO DE ÁREAS URBANÍSTICAS
        </div>
        <div style={{ padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {urban.rows.map((r) => (
            <div
              key={r.label}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 10.5,
                borderBottom: '1px solid rgba(51, 65, 85, 0.45)',
                paddingBottom: 3,
              }}
            >
              <span style={{ color: '#94a3b8' }}>{r.label}</span>
              <strong style={{ color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>{r.value}</strong>
            </div>
          ))}
        </div>
      </div>

      {/* SVG Vetorial da Planta de Situação e Cobertura */}
      <svg style={{ width: '100%', height: '100%', display: 'block' }}>
        {/* Terrenos / Divisas */}
        {siteData.lots.map((lot) => {
          const pts = lot.polygon.map((p) => {
            const s = toScreen(p.x, p.y);
            return `${s.sx},${s.sy}`;
          });
          const midTop = toScreen((lot.bbox.minX + lot.bbox.maxX) / 2, lot.bbox.maxY);
          const midBot = toScreen((lot.bbox.minX + lot.bbox.maxX) / 2, lot.bbox.minY);
          const midLeft = toScreen(lot.bbox.minX, (lot.bbox.minY + lot.bbox.maxY) / 2);
          const midRight = toScreen(lot.bbox.maxX, (lot.bbox.minY + lot.bbox.maxY) / 2);
          const streetPt =
            lot.streetSide === 'bottom'
              ? { x: midBot.sx, y: midBot.sy + 26 }
              : lot.streetSide === 'left'
                ? { x: midLeft.sx - 28, y: midLeft.sy }
                : lot.streetSide === 'right'
                  ? { x: midRight.sx + 28, y: midRight.sy }
                  : { x: midTop.sx, y: midTop.sy - 26 };

          return (
            <g key={lot.id}>
              <polygon
                points={pts.join(' ')}
                fill="rgba(16, 185, 129, 0.06)"
                stroke="#10b981"
                strokeWidth={2.2}
                strokeDasharray="10,4,2,4"
              />
              {lot.edges.map((e, ei) => {
                const ms = toScreen(e.mid.x, e.mid.y);
                return (
                  <text
                    key={ei}
                    x={ms.sx}
                    y={ms.sy - 5}
                    textAnchor="middle"
                    fontSize={10.5}
                    fontWeight="bold"
                    fill="#34d399"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {e.lengthM.toFixed(2)}m
                  </text>
                );
              })}
              {lot.streetName && (
                <text
                  x={streetPt.x}
                  y={streetPt.y}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight="bold"
                  fill="#e2e8f0"
                >
                  {lot.streetName.toUpperCase()}
                </text>
              )}
              {lot.leftNeighbor && (
                <text x={midLeft.sx - 18} y={midLeft.sy} textAnchor="end" fontSize={11} fill="#94a3b8" fontWeight="600">
                  {lot.leftNeighbor}
                </text>
              )}
              {lot.rightNeighbor && (
                <text x={midRight.sx + 18} y={midRight.sy} textAnchor="start" fontSize={11} fill="#94a3b8" fontWeight="600">
                  {lot.rightNeighbor}
                </text>
              )}
            </g>
          );
        })}

        {/* Projeção das paredes do térreo (tracejado sob a cobertura) */}
        {siteData.footprintWalls.map((w) => {
          const s1 = toScreen(w.start.x, w.start.y);
          const s2 = toScreen(w.end.x, w.end.y);
          return (
            <line
              key={w.id}
              x1={s1.sx}
              y1={s1.sy}
              x2={s2.sx}
              y2={s2.sy}
              stroke="#64748b"
              strokeWidth={Math.max(1.5, w.thickness * zoom * 0.6)}
              strokeDasharray={siteData.roofOverlays.length > 0 ? '4,3' : undefined}
            />
          );
        })}

        {/* Coberturas / Telhados com cumeeiras, espigões e setas % */}
        {siteData.roofOverlays.map(({ id, overlay }) => (
          <g key={id}>
            <polygon
              points={overlay.eavesPolygon
                .map((p) => {
                  const s = toScreen(p.x, p.y);
                  return `${s.sx},${s.sy}`;
                })
                .join(' ')}
              fill="rgba(56, 189, 248, 0.12)"
              stroke="#38bdf8"
              strokeWidth={2}
            />
            {[...overlay.ridgeLines, ...overlay.hipLines].map((ln, li) => {
              const a = toScreen(ln.start.x, ln.start.y);
              const b = toScreen(ln.end.x, ln.end.y);
              return <line key={li} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="#7dd3fc" strokeWidth={1.4} />;
            })}
            {overlay.slopeArrows.map((arr, ai) => {
              const a = toScreen(arr.start.x, arr.start.y);
              const b = toScreen(arr.end.x, arr.end.y);
              const sym = computeRoofSlopeSymbolPaper(a.sx, a.sy, b.sx, b.sy, arr.label, zoom / 5);
              if (!sym) return null;
              const [tip, b1, b2] = sym.triangle;
              return (
                <g key={ai}>
                  <polygon
                    points={`${tip.x},${tip.y} ${b1.x},${b1.y} ${b2.x},${b2.y}`}
                    fill="#f59e0b"
                  />
                  <text
                    transform={`translate(${sym.textPos.x}, ${sym.textPos.y}) rotate(${sym.svgRotateDeg})`}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={sym.fontSizeMm}
                    fontWeight="700"
                    fill="#fbbf24"
                  >
                    {sym.label}
                  </text>
                </g>
              );
            })}
          </g>
        ))}

        {/* Blocos externos (Caixa d'Água, Fossa, Filtro, Sumidouro) */}
        {siteData.infraBlocks.map((b) => {
          const c = toScreen(b.position.x, b.position.y);
          const r = Math.max(8, (b.width / 2) * zoom);
          const cat = getBlockCatalogItem(b.blockType);
          return (
            <g key={b.id} transform={`translate(${c.sx}, ${c.sy})`}>
              <circle
                cx={0}
                cy={0}
                r={r}
                fill="rgba(15, 23, 42, 0.85)"
                stroke={b.blockType === 'water_tank' ? '#38bdf8' : '#f59e0b'}
                strokeWidth={1.6}
                strokeDasharray={b.blockType === 'water_tank' ? '4,2' : undefined}
              />
              <text textAnchor="middle" y={3.5} fontSize={9.5} fontWeight="bold" fill="#f8fafc">
                {b.label || cat.shortTag || 'BL'}
              </text>
            </g>
          );
        })}

        {/* Recuos automáticos da edificação ao lote */}
        {siteData.setbacks.map((sb, idx) => {
          const a = toScreen(sb.p1.x, sb.p1.y);
          const b = toScreen(sb.p2.x, sb.p2.y);
          return (
            <g key={idx}>
              <line x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke="#38bdf8" strokeWidth={1.1} strokeDasharray="3,2" />
              <text
                x={(a.sx + b.sx) / 2}
                y={(a.sy + b.sy) / 2 - 4}
                textAnchor="middle"
                fontSize={10}
                fontWeight="bold"
                fill="#38bdf8"
              >
                {sb.label}m
              </text>
            </g>
          );
        })}

        {/* Seta de Norte */}
        {(() => {
          const na = siteData.northArrow;
          const sc = toScreen(na.position.x, na.position.y);
          const r = 18 * na.scale;
          return (
            <g transform={`translate(${sc.sx}, ${sc.sy}) rotate(${-na.rotation})`}>
              <circle cx={0} cy={0} r={r} fill="rgba(15,23,42,0.9)" stroke="#e2e8f0" strokeWidth={1.5} />
              <polygon points={`0,${-r} ${r * 0.45},${r * 0.35} 0,0`} fill="#38bdf8" />
              <polygon points={`0,${-r} ${-r * 0.45},${r * 0.35} 0,0`} fill="none" stroke="#e2e8f0" strokeWidth={1.2} />
              <text x={0} y={-r - 6} textAnchor="middle" fontSize={13} fontWeight="bold" fill="#f8fafc">
                N
              </text>
            </g>
          );
        })()}
      </svg>
    </div>
  );
};
