import React, { useRef, useEffect, useState } from 'react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type { CropBox2D, ElevationDirection } from '../../cad-core/types';
import { formatElevationNBR } from '../../cad-core/geometry/annotations2D';
import {
  resolveViewSettings,
  getAnnotationCropBox,
  normalizeCropBox,
} from '../../cad-core/geometry/viewDisplay';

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
  // Todas as fachadas usam fundo branco papel (Revit) em todos os 5 estilos visuais
  const isPaper = true;
  const cropDragRef = useRef<{ edge: 'left' | 'right' | 'top' | 'bottom'; currentBox: CropBox2D } | null>(null);
  const [handlePositions, setHandlePositions] = useState<
    { edge: 'left' | 'right' | 'top' | 'bottom'; x: number; y: number }[]
  >([]);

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
      const panU = elevPanRef.current.u;
      const panZ = elevPanRef.current.z;
      const uToScreenX = (u: number) => w / 2 + (u - panU) * zoom;
      const zToScreenY = (z: number) => h / 2 - (z - panZ) * zoom;

      const cropBox = elevCfg.cropBox;
      const isCropActive = Boolean(elevCfg.cropEnabled && cropBox);
      const annotBox = cropBox
        ? getAnnotationCropBox(cropBox, elevCfg.scale, elevCfg.annotationCrop, elevCfg.annotationCropOffsetM)
        : null;

      if (isCropActive && annotBox) {
        const tlX = uToScreenX(annotBox.minX);
        const tlY = zToScreenY(annotBox.maxY);
        const brX = uToScreenX(annotBox.maxX);
        const brY = zToScreenY(annotBox.minY);
        ctx.save();
        ctx.beginPath();
        ctx.rect(tlX, tlY, brX - tlX, brY - tlY);
        ctx.clip();
      }

      // Desenha Linhas de Nível NBR 6492 (Cotas de Elevação dos Pavimentos) na Fachada
      levels.forEach((lvl) => {
        const yScreen = zToScreenY(lvl.elevation);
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
        const mx = isCropActive && annotBox ? Math.min(w - 160, uToScreenX(annotBox.maxX) - 110) : w - 160;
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

      if (isCropActive && annotBox) {
        ctx.restore();
      }

      // Moldura da Região de Recorte na Fachada
      if (elevCfg.cropVisible && cropBox) {
        const tlX = uToScreenX(cropBox.minX);
        const tlY = zToScreenY(cropBox.maxY);
        const brX = uToScreenX(cropBox.maxX);
        const brY = zToScreenY(cropBox.minY);
        ctx.save();
        if (elevCfg.annotationCrop && annotBox) {
          const atlX = uToScreenX(annotBox.minX);
          const atlY = zToScreenY(annotBox.maxY);
          const abrX = uToScreenX(annotBox.maxX);
          const abrY = zToScreenY(annotBox.minY);
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = isPaper ? 'rgba(71, 85, 105, 0.55)' : 'rgba(148, 163, 184, 0.55)';
          ctx.lineWidth = 1.1;
          ctx.strokeRect(atlX, atlY, abrX - atlX, abrY - atlY);
          ctx.setLineDash([]);
        }
        ctx.strokeStyle = cropDragRef.current ? '#0284c7' : isPaper ? '#0f172a' : '#38bdf8';
        ctx.lineWidth = cropDragRef.current ? 2.0 : 1.4;
        ctx.strokeRect(tlX, tlY, brX - tlX, brY - tlY);
        ctx.restore();

        const midX = (tlX + brX) / 2;
        const midY = (tlY + brY) / 2;
        const nextHandles: { edge: 'left' | 'right' | 'top' | 'bottom'; x: number; y: number }[] = [
          { edge: 'left', x: tlX, y: midY },
          { edge: 'right', x: brX, y: midY },
          { edge: 'top', x: midX, y: tlY },
          { edge: 'bottom', x: midX, y: brY },
        ];
        setHandlePositions((prev) => {
          if (
            prev.length === 4 &&
            prev.every((p, i) => Math.abs(p.x - nextHandles[i].x) < 0.5 && Math.abs(p.y - nextHandles[i].y) < 0.5)
          ) {
            return prev;
          }
          return nextHandles;
        });
      } else {
        setHandlePositions((prev) => (prev.length === 0 ? prev : []));
      }
    };
    draw();
    return () => cancelAnimationFrame(rafId);
  }, [
    levels,
    elevPanRef,
    zoomRef,
    isPaper,
    elevCfg.cropEnabled,
    elevCfg.cropVisible,
    elevCfg.cropBox,
    elevCfg.annotationCrop,
    elevCfg.annotationCropOffsetM,
    elevCfg.scale,
  ]);

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 12 }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />

      {/* 4 Alças azuis arrastáveis da Região de Recorte na Fachada */}
      {elevCfg.cropVisible && elevCfg.cropBox && handlePositions.map((h) => (
        <div
          key={h.edge}
          title="Arraste para expandir ou retrair a Região de Recorte"
          onPointerDown={(e) => {
            if (e.button !== 0 || !elevCfg.cropBox) return;
            e.stopPropagation();
            cropDragRef.current = { edge: h.edge, currentBox: { ...elevCfg.cropBox } };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
          }}
          onPointerMove={(e) => {
            if (!cropDragRef.current || !canvasRef.current) return;
            e.stopPropagation();
            const rect = canvasRef.current.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            const u = elevPanRef.current.u + (sx - rect.width / 2) / zoomRef.current;
            const z = elevPanRef.current.z - (sy - rect.height / 2) / zoomRef.current;
            const cd = cropDragRef.current;
            const minSpan = 1.0;
            const nextBox: CropBox2D = { ...cd.currentBox };
            if (cd.edge === 'left') nextBox.minX = Math.min(nextBox.maxX - minSpan, u);
            else if (cd.edge === 'right') nextBox.maxX = Math.max(nextBox.minX + minSpan, u);
            else if (cd.edge === 'top') nextBox.maxY = Math.max(nextBox.minY + minSpan, z);
            else if (cd.edge === 'bottom') nextBox.minY = Math.min(nextBox.maxY - minSpan, z);
            const norm = normalizeCropBox(nextBox, minSpan);
            cropDragRef.current = { edge: cd.edge, currentBox: norm };
            bimStore.updateViewSettings('elevation', activeElevationDir, { cropBox: norm }, false);
          }}
          onPointerUp={(e) => {
            if (!cropDragRef.current) return;
            e.stopPropagation();
            const finalBox = cropDragRef.current.currentBox;
            cropDragRef.current = null;
            bimStore.updateViewSettings('elevation', activeElevationDir, { cropBox: finalBox }, true);
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {}
          }}
          style={{
            position: 'absolute',
            left: h.x - 6,
            top: h.y - 6,
            width: 12,
            height: 12,
            borderRadius: '50%',
            background: '#2563eb',
            border: '2px solid #ffffff',
            boxShadow: '0 1px 4px rgba(0,0,0,0.45)',
            pointerEvents: 'auto',
            cursor: h.edge === 'left' || h.edge === 'right' ? 'ew-resize' : 'ns-resize',
            zIndex: 20,
          }}
        />
      ))}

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
