import React, { useRef, useEffect } from 'react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type { ElevationDirection } from '../../cad-core/types';
import { formatElevationNBR } from '../../cad-core/geometry/annotations2D';
import { resolveViewSettings } from '../../cad-core/geometry/viewDisplay';

interface ElevationOverlayProps {
  elevPanRef: React.MutableRefObject<{ u: number; z: number }>;
  zoomRef: React.MutableRefObject<number>;
}

const CARDINAL_TABS: { dir: ElevationDirection; label: string }[] = [
  { dir: 'south', label: 'Frontal (Sul)' },
  { dir: 'north', label: 'Posterior (Norte)' },
  { dir: 'east', label: 'Lateral Dir. (Leste)' },
  { dir: 'west', label: 'Lateral Esq. (Oeste)' },
];

export const ElevationOverlay: React.FC<ElevationOverlayProps> = ({ elevPanRef, zoomRef }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { levels, activeElevationDir, viewSettings } = useBIM();
  const elevCfg = resolveViewSettings(viewSettings, 'elevation', activeElevationDir);
  const isPaper = elevCfg.visualStyle === 'hiddenLine';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !canvas.parentElement) return;
    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, parent.clientWidth * dpr);
      canvas.height = Math.max(1, parent.clientHeight * dpr);
    };
    resize();
    const obs = new ResizeObserver(resize);
    obs.observe(canvas.parentElement);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let rafId = 0;
    const draw = () => {
      rafId = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const zoom = zoomRef.current;
      const panZ = elevPanRef.current.z;

      // Desenha Linhas de Nível NBR 6492 (Cotas de Elevação dos Pavimentos) na Fachada
      levels.forEach((lvl) => {
        const yScreen = h / 2 - (lvl.elevation - panZ) * zoom;
        if (yScreen < -20 || yScreen > h + 20) return;

        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([10, 5, 2, 5]);
        ctx.strokeStyle = isPaper ? 'rgba(100, 116, 139, 0.65)' : 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.moveTo(24, yScreen);
        ctx.lineTo(w - 24, yScreen);
        ctx.stroke();
        ctx.setLineDash([]);

        // Marcador triangular NBR à direita
        const mx = w - 160;
        ctx.fillStyle = isPaper ? '#0f172a' : '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(mx, yScreen);
        ctx.lineTo(mx - 6, yScreen - 9);
        ctx.lineTo(mx + 6, yScreen - 9);
        ctx.closePath();
        ctx.fill();

        // Etiqueta com nome do nível e cota
        const badgeText = `${lvl.name} (${formatElevationNBR(lvl.elevation)}m)`;
        ctx.font = '700 11px "JetBrains Mono", monospace';
        const tw = ctx.measureText(badgeText).width;
        ctx.fillStyle = isPaper ? 'rgba(255, 255, 255, 0.94)' : 'rgba(12, 16, 23, 0.9)';
        ctx.strokeStyle = isPaper ? '#0f172a' : 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(mx + 10, yScreen - 19, tw + 12, 18, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isPaper ? '#0f172a' : '#e0f2fe';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, mx + 16, yScreen - 10);
        ctx.restore();
      });
    };
    draw();
    return () => cancelAnimationFrame(rafId);
  }, [levels, elevPanRef, zoomRef, isPaper]);

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 12 }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />

      {/* Seletor rápido de orientação da Fachada no topo */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          top: 12,
          left: '50%',
          transform: 'translateX(-50%)',
          pointerEvents: 'auto',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '4px 6px',
          background: 'rgba(15, 23, 42, 0.92)',
          border: '1px solid var(--border-color)',
          borderRadius: 8,
          boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
        }}
      >
        {CARDINAL_TABS.map((item) => {
          const isActive = activeElevationDir === item.dir;
          return (
            <button
              key={item.dir}
              onClick={() => bimStore.openViewTab('elevation', item.dir)}
              style={{
                padding: '4px 10px',
                borderRadius: 5,
                fontSize: '11px',
                fontWeight: isActive ? 700 : 500,
                background: isActive ? 'var(--cad-blue)' : 'transparent',
                color: isActive ? '#fff' : 'var(--text-muted)',
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
