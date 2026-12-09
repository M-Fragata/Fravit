import React, { useEffect, useRef, useState } from 'react';
import {
  Move,
  Copy,
  RotateCw,
  FlipHorizontal2,
  Scissors,
  ClipboardCopy,
  ClipboardPaste,
  Layers,
  EyeOff,
  Eye,
  Lightbulb,
  Pin,
  PinOff,
  Sparkles,
  CheckSquare,
  Trash2,
  ChevronRight,
  Check,
  RefreshCw,
  Edit3,
  Rows3,
} from 'lucide-react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import {
  getViewVisibilityKey,
  isElementHiddenInView,
  isElementForceShownInView,
} from '../../cad-core/geometry/viewDisplay';
import type { BIMElement, Point2D } from '../../cad-core/types';

export interface ContextMenuState {
  x: number;
  y: number;
  worldPos: Point2D;
  targetIds: string[];
}

interface ContextMenuProps {
  menu: ContextMenuState;
  viewKey: string;
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ menu, viewKey, onClose }) => {
  const { elements, levels, clipboard, viewVisibility, revealHiddenMode } = useBIM();
  const menuRef = useRef<HTMLDivElement>(null);
  const [openSubmenu, setOpenSubmenu] = useState<'pasteLevel' | 'showInView' | null>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const targetIds = menu.targetIds;
  const hasTargets = targetIds.length > 0;

  // Resolve o elemento primário para opções contextuais (Criar Similar, Inverter, Fixar)
  const allElements = Object.values(elements).flat() as BIMElement[];
  const targetEls = allElements.filter((el) => targetIds.includes(el.id));
  const primaryEl = targetEls[0];
  const allPinned = hasTargets && targetEls.length > 0 && targetEls.every((el) => Boolean((el as any).pinned));
  const anyHiddenInCurrent = hasTargets && targetIds.some((id) => isElementHiddenInView(id, viewKey, viewVisibility));

  // Lista de vistas disponíveis para "Mostrar em Outra Vista"
  const availableViews: { key: string; label: string }[] = [
    ...levels.map((lv) => ({ key: getViewVisibilityKey('plan', lv.id), label: `Planta: ${lv.name}` })),
    { key: getViewVisibilityKey('sitePlan'), label: 'Situação e Cobertura' },
  ].filter((v) => v.key !== viewKey);

  // Posição segura dentro da janela
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuW = 248;
  const estH = hasTargets ? 430 : 180;
  const left = Math.max(8, Math.min(menu.x, winW - menuW - 12));
  const top = Math.max(8, Math.min(menu.y, winH - estH - 12));
  const submenuLeft = left + menuW + 210 > winW;

  const itemStyle = (opts?: { disabled?: boolean; danger?: boolean; highlight?: boolean }): React.CSSProperties => ({
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 10px',
    border: 'none',
    borderRadius: 5,
    background: opts?.highlight ? 'rgba(56, 189, 248, 0.14)' : 'transparent',
    color: opts?.disabled
      ? '#475569'
      : opts?.danger
        ? '#f87171'
        : opts?.highlight
          ? '#7dd3fc'
          : '#e2e8f0',
    fontSize: 12,
    fontWeight: 500,
    cursor: opts?.disabled ? 'not-allowed' : 'pointer',
    textAlign: 'left',
  });

  const divider = (
    <div style={{ height: 1, background: 'rgba(51, 65, 85, 0.7)', margin: '4px 6px' }} />
  );

  const runAndClose = (fn: () => void) => {
    fn();
    onClose();
  };

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left,
        top,
        width: menuW,
        zIndex: 200,
        background: 'rgba(15, 23, 42, 0.98)',
        border: '1px solid rgba(56, 189, 248, 0.35)',
        borderRadius: 8,
        padding: 5,
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(10px)',
        userSelect: 'none',
      }}
    >
      {/* Cabeçalho informativo do elemento clicado */}
      <div
        style={{
          padding: '4px 10px 6px',
          fontSize: 10.5,
          fontWeight: 700,
          color: '#94a3b8',
          textTransform: 'uppercase',
          letterSpacing: '0.04em',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <span>
          {hasTargets
            ? targetIds.length === 1
              ? `Elemento (${primaryEl?.type || 'item'})`
              : `${targetIds.length} elementos selecionados`
            : 'Vista Atual'}
        </span>
        {allPinned && <span style={{ color: '#fbbf24' }}>FIXADO</span>}
      </div>

      {hasTargets && (
        <>
          {targetIds.length === 1 &&
            primaryEl &&
            (primaryEl.type === 'floor' ||
              primaryEl.type === 'roof' ||
              primaryEl.type === 'room' ||
              primaryEl.type === 'filledRegion' ||
              primaryEl.type === 'siteBoundary' ||
              primaryEl.type === 'railing') && (
              <>
                <button
                  type="button"
                  style={itemStyle({ highlight: true, disabled: allPinned })}
                  disabled={allPinned}
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => runAndClose(() => bimStore.startSketchEdit(primaryEl.id))}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, color: '#6ee7b7' }}>
                    <Edit3 size={13} color="#34d399" />
                    {primaryEl.type === 'railing' ? 'Editar Caminho (Croqui)' : 'Editar Limite (Croqui)'}
                  </span>
                  <span style={{ fontSize: 10, color: '#6ee7b7' }}>2× Clique</span>
                </button>
                {primaryEl.type === 'room' && (
                  <>
                    <button
                      type="button"
                      style={itemStyle({ disabled: allPinned })}
                      disabled={allPinned}
                      onMouseEnter={() => setOpenSubmenu(null)}
                      onClick={() => runAndClose(() => bimStore.recalculateRoomBoundaryFromWalls(primaryEl.id))}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                        <RefreshCw size={13} color="#38bdf8" /> Recalcular pelas Paredes
                      </span>
                    </button>
                    {primaryEl.labelOffset && (Math.abs(primaryEl.labelOffset.x) > 0.005 || Math.abs(primaryEl.labelOffset.y) > 0.005) && (
                      <button
                        type="button"
                        style={itemStyle({ disabled: allPinned })}
                        disabled={allPinned}
                        onMouseEnter={() => setOpenSubmenu(null)}
                        onClick={() =>
                          runAndClose(() => bimStore.updateElements([primaryEl.id], 'room', { labelOffset: undefined }))
                        }
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <Move size={13} color="#38bdf8" /> Centralizar texto
                        </span>
                      </button>
                    )}
                  </>
                )}
                {divider}
              </>
            )}

          <button
            type="button"
            style={itemStyle({ highlight: true })}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => runAndClose(() => bimStore.createSimilar(targetIds[0]))}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Sparkles size={13} color="#38bdf8" /> Criar Similar
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>CS</span>
          </button>

          {divider}

          {/* Transformações rápidas */}
          <button
            type="button"
            style={itemStyle({ disabled: allPinned })}
            disabled={allPinned}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() =>
              runAndClose(() => {
                bimStore.setSelectedElementIds(targetIds);
                bimStore.setActiveTool('move');
              })
            }
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Move size={13} /> Mover (Base → Destino)
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>MV</span>
          </button>

          <button
            type="button"
            style={itemStyle()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() =>
              runAndClose(() => {
                bimStore.setSelectedElementIds(targetIds);
                bimStore.setActiveTool('copy');
              })
            }
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Copy size={13} /> Copiar com Vetor
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>CO</span>
          </button>

          <button
            type="button"
            style={itemStyle({ disabled: allPinned })}
            disabled={allPinned}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() =>
              runAndClose(() => {
                bimStore.setSelectedElementIds(targetIds);
                bimStore.setActiveTool('rotate');
              })
            }
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <RotateCw size={13} /> Rotacionar
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>RO</span>
          </button>

          <button
            type="button"
            style={itemStyle()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() =>
              runAndClose(() => {
                bimStore.setSelectedElementIds(targetIds);
                bimStore.setActiveTool('mirror');
              })
            }
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <FlipHorizontal2 size={13} /> Espelhar por Eixo
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>MM</span>
          </button>

          <button
            type="button"
            style={itemStyle()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() =>
              runAndClose(() => {
                bimStore.setSelectedElementIds(targetIds);
                bimStore.setActiveTool('array');
              })
            }
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Rows3 size={13} /> Matriz Linear
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>AR</span>
          </button>

          {primaryEl?.type === 'door' && (
            <button
              type="button"
              style={itemStyle()}
              onMouseEnter={() => setOpenSubmenu(null)}
              onClick={() => runAndClose(() => bimStore.flipDoor(primaryEl.id))}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <RefreshCw size={13} /> Inverter Abertura da Porta
              </span>
              <span style={{ fontSize: 10, color: '#64748b' }}>Space</span>
            </button>
          )}

          {divider}
        </>
      )}

      {/* Área de Transferência */}
      {hasTargets && (
        <>
          <button
            type="button"
            style={itemStyle({ disabled: allPinned })}
            disabled={allPinned}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => runAndClose(() => bimStore.cutToClipboard(targetIds))}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Scissors size={13} /> Recortar
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>Ctrl+X</span>
          </button>
          <button
            type="button"
            style={itemStyle()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => runAndClose(() => bimStore.copyToClipboard(targetIds))}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <ClipboardCopy size={13} /> Copiar
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>Ctrl+C</span>
          </button>
        </>
      )}

      <button
        type="button"
        style={itemStyle({ disabled: !clipboard })}
        disabled={!clipboard}
        onMouseEnter={() => setOpenSubmenu(null)}
        onClick={() => runAndClose(() => bimStore.pasteFromClipboard(menu.worldPos))}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <ClipboardPaste size={13} /> Colar aqui
        </span>
        <span style={{ fontSize: 10, color: '#64748b' }}>Ctrl+V</span>
      </button>

      {/* Submenu: Colar Alinhado a Outro Pavimento */}
      <div
        style={{ position: 'relative' }}
        onMouseEnter={() => setOpenSubmenu(clipboard || hasTargets ? 'pasteLevel' : null)}
      >
        <button
          type="button"
          style={itemStyle({ disabled: !clipboard && !hasTargets })}
          disabled={!clipboard && !hasTargets}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Layers size={13} /> {hasTargets ? 'Copiar para Pavimento' : 'Colar Alinhado ao Nível'}
          </span>
          <ChevronRight size={13} color="#64748b" />
        </button>

        {openSubmenu === 'pasteLevel' && (clipboard || hasTargets) && (
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: submenuLeft ? -206 : menuW - 4,
              width: 204,
              background: 'rgba(15, 23, 42, 0.98)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              borderRadius: 7,
              padding: 4,
              boxShadow: '0 10px 28px rgba(0,0,0,0.6)',
            }}
          >
            {levels.map((lv) => (
              <button
                key={lv.id}
                type="button"
                style={itemStyle()}
                onClick={() =>
                  runAndClose(() => {
                    if (hasTargets) {
                      bimStore.copyElements(targetIds, { x: 0, y: 0 }, lv.id);
                    } else {
                      bimStore.pasteAlignedToLevel(lv.id);
                    }
                  })
                }
              >
                <span>{lv.name}</span>
                <span style={{ fontSize: 10, color: '#64748b' }}>+{lv.elevation.toFixed(2)}m</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {divider}

      {/* Visibilidade por Vista (Ocultar / Reexibir / Mostrar em Outra Vista / Lâmpada) */}
      {hasTargets && (
        <>
          {anyHiddenInCurrent ? (
            <button
              type="button"
              style={itemStyle({ highlight: true })}
              onMouseEnter={() => setOpenSubmenu(null)}
              onClick={() => runAndClose(() => bimStore.unhideInView(viewKey, targetIds))}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <Eye size={13} color="#f472b6" /> Reexibir nesta Vista
              </span>
              <span style={{ fontSize: 10, color: '#f472b6' }}>EU</span>
            </button>
          ) : (
            <button
              type="button"
              style={itemStyle()}
              onMouseEnter={() => setOpenSubmenu(null)}
              onClick={() => runAndClose(() => bimStore.hideInView(viewKey, targetIds))}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <EyeOff size={13} /> Ocultar nesta Vista
              </span>
              <span style={{ fontSize: 10, color: '#64748b' }}>EH</span>
            </button>
          )}

          {/* Submenu: Mostrar em Outra Vista (ex: algo da Cobertura aparecer no 1º Pavimento!) */}
          <div style={{ position: 'relative' }} onMouseEnter={() => setOpenSubmenu('showInView')}>
            <button type="button" style={itemStyle()}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <Eye size={13} color="#34d399" /> Mostrar em Outra Vista
              </span>
              <ChevronRight size={13} color="#64748b" />
            </button>

            {openSubmenu === 'showInView' && (
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  left: submenuLeft ? -218 : menuW - 4,
                  width: 216,
                  background: 'rgba(15, 23, 42, 0.98)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  borderRadius: 7,
                  padding: 4,
                  boxShadow: '0 10px 28px rgba(0,0,0,0.6)',
                }}
              >
                {availableViews.map((v) => {
                  const isShown = targetIds.every((id) => isElementForceShownInView(id, v.key, viewVisibility));
                  return (
                    <button
                      key={v.key}
                      type="button"
                      style={itemStyle({ highlight: isShown })}
                      onClick={() =>
                        runAndClose(() => {
                          if (isShown) {
                            bimStore.removeShownOverrideInView(v.key, targetIds);
                          } else {
                            bimStore.showInView(v.key, targetIds);
                          }
                        })
                      }
                    >
                      <span>{v.label}</span>
                      {isShown && <Check size={13} color="#34d399" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      <button
        type="button"
        style={itemStyle({ highlight: revealHiddenMode })}
        onMouseEnter={() => setOpenSubmenu(null)}
        onClick={() => runAndClose(() => bimStore.toggleRevealHidden())}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <Lightbulb size={13} color={revealHiddenMode ? '#f472b6' : '#94a3b8'} />
          {revealHiddenMode ? 'Fechar Revelar Ocultos' : 'Revelar Elementos Ocultos'}
        </span>
        <span style={{ fontSize: 10, color: '#64748b' }}>RH</span>
      </button>

      {hasTargets && (
        <>
          {divider}
          <button
            type="button"
            style={itemStyle()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => runAndClose(() => bimStore.selectAllInstances(targetIds[0], 'view'))}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <CheckSquare size={13} /> Selecionar Similares na Vista
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>SA</span>
          </button>

          <button
            type="button"
            style={itemStyle()}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => runAndClose(() => bimStore.togglePinElements(targetIds))}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              {allPinned ? <PinOff size={13} color="#fbbf24" /> : <Pin size={13} />}
              {allPinned ? 'Desafixar (Destravar)' : 'Fixar (Travar Posição)'}
            </span>
            <span style={{ fontSize: 10, color: '#64748b' }}>PN</span>
          </button>

          {divider}

          <button
            type="button"
            style={itemStyle({ danger: true, disabled: allPinned })}
            disabled={allPinned}
            onMouseEnter={() => setOpenSubmenu(null)}
            onClick={() => runAndClose(() => bimStore.removeElements(targetIds))}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Trash2 size={13} /> {allPinned ? 'Fixado (desafixe p/ excluir)' : 'Excluir'}
            </span>
            <span style={{ fontSize: 10, color: allPinned ? '#475569' : '#f87171' }}>Del</span>
          </button>
        </>
      )}
    </div>
  );
};
