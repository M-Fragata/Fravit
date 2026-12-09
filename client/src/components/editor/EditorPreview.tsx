import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { ProjectDetail } from '../../types';
import type { Point2D } from '../../cad-core/types';
import { projectService } from '../../services/api';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import { getViewVisibilityKey } from '../../cad-core/geometry/viewDisplay';
import { CADViewport } from '../canvas/CADViewport';
import { SitePlanView } from '../canvas/SitePlanView';
import { CADRibbon } from '../layout/CADRibbon';
import { CADStatusBar } from '../layout/CADStatusBar';
import { PropertiesPanel } from '../properties/PropertiesPanel';
import { SheetView } from '../sheets/SheetView';
import { ProjectInfoModal } from './ProjectInfoModal';
import {
  Box,
  Square,
  FileText,
  Scissors,
  Building2,
  Map,
  Plus,
  Trash2,
  X,
  Pin,
  PinOff,
  Edit3,
  LayoutGrid,
  Check,
} from 'lucide-react';

interface EditorPreviewProps {
  projectId: string;
  onBack: () => void;
}

class SheetErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Erro ao renderizar a prancha.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            background: '#090d16',
            color: '#e2e8f0',
            gap: 12,
            padding: 24,
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 700, color: '#f87171' }}>
            Não foi possível exibir esta prancha
          </div>
          <div style={{ fontSize: 12, color: '#94a3b8', maxWidth: 420 }}>{this.state.message}</div>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            style={{
              background: '#2563eb',
              color: '#fff',
              border: 'none',
              padding: '6px 14px',
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Tentar novamente
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const EditorPreview: React.FC<EditorPreviewProps> = ({ projectId, onBack }) => {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [cursorPos, setCursorPos] = useState<Point2D>({ x: 0, y: 0 });
  const [showAddLevel, setShowAddLevel] = useState(false);
  const [newLevelName, setNewLevelName] = useState('');
  const [newLevelElevation, setNewLevelElevation] = useState('2.80');
  const [newLevelHeight, setNewLevelHeight] = useState('2.80');
  const [projectInfoModalTab, setProjectInfoModalTab] = useState<'info' | 'areas' | 'sanitation' | null>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ tabId: string; placeAfter: boolean } | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [renamingTab, setRenamingTab] = useState<{ tabId: string; value: string } | null>(null);
  const tabMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!tabContextMenu) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (tabMenuRef.current && !tabMenuRef.current.contains(e.target as Node)) {
        setTabContextMenu(null);
        setRenamingTab(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTabContextMenu(null);
        setRenamingTab(null);
      }
    };
    window.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tabContextMenu]);

  const {
    activeView,
    levels,
    activeLevelId,
    elements,
    activeSectionId,
    activeElevationDir,
    sheets,
    activeSheetId,
    projectInfo,
    viewSettings,
    viewVisibility,
    openViewTabs,
    activeTabId,
  } = useBIM();

  useEffect(() => {
    let isMounted = true;
    async function loadProject() {
      try {
        if (isMounted) setLoading(true);
        const data = await projectService.get(projectId);
        if (isMounted) {
          setProject(data);
          // Inicializar bimStore com dados do projeto (passando título como fallback p/ carimbo da prancha)
          bimStore.loadProjectData(data.bimData, data.title);
        }
      } catch (err: any) {
        alert(err.message || 'Erro ao carregar projeto.');
        onBack();
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadProject();
    return () => {
      isMounted = false;
    };
  }, [projectId, onBack]);

  const handleSave = useCallback(async () => {
    if (!project) return;
    try {
      const updatedBimData = {
        version: '1.0.0',
        meta: {
          projectName: project.title,
          author: 'Arquiteto',
          unit: 'm',
          createdAt: project.createdAt,
        },
        activeLevelId,
        levels,
        elements,
        sheets,
        activeSheetId,
        projectInfo,
        viewSettings,
        viewVisibility,
      };

      await projectService.update(project.id, {
        bimData: updatedBimData,
      });

      alert('Projeto salvo com sucesso no banco de dados SQLite!');
    } catch (err: any) {
      alert(err.message || 'Erro ao salvar projeto.');
    }
  }, [project, activeLevelId, levels, elements, sheets, activeSheetId, projectInfo, viewSettings, viewVisibility]);

  // Atalhos Globais de Teclado (Ctrl+Z para Desfazer, Ctrl+Shift+Z / Ctrl+Y para Refazer, Ctrl+S para Salvar)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      // Desfazer: Ctrl+Z / Cmd+Z
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          bimStore.redo();
        } else {
          bimStore.undo();
        }
        return;
      }

      // Refazer: Ctrl+Y / Cmd+Y
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        bimStore.redo();
        return;
      }

      // Copiar / Recortar / Colar (Ctrl+C, Ctrl+X, Ctrl+V)
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        const sel = bimStore.getState().selectedElementIds;
        if (sel.length > 0) {
          e.preventDefault();
          bimStore.copyToClipboard(sel);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') {
        const sel = bimStore.getState().selectedElementIds;
        if (sel.length > 0) {
          e.preventDefault();
          bimStore.cutToClipboard(sel);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        if (bimStore.getState().clipboard) {
          e.preventDefault();
          bimStore.pasteFromClipboard();
        }
        return;
      }

      // Tecla Escape: cancela ferramentas e vai para select
      if (e.key === 'Escape') {
        bimStore.setActiveTool('select');
        return;
      }

      // Atalhos Revit de 2 Letras
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && /[a-zA-Z]/.test(e.key)) {
        (window as any).__revitShortcut = ((window as any).__revitShortcut || '') + e.key.toLowerCase();
        if ((window as any).__revitTimer) clearTimeout((window as any).__revitTimer);
        (window as any).__revitTimer = setTimeout(() => {
          (window as any).__revitShortcut = '';
        }, 900);

        const buf = (window as any).__revitShortcut;
        const toolMap: Record<string, any> = {
          wa: 'wall',
          dr: 'door',
          wn: 'window',
          fl: 'floor',
          ro: 'roof',
          cl: 'column',
          cm: 'block',
          st: 'stair',
          rg: 'railing',
          rm: 'room',
          rs: 'roomSeparator',
          di: 'dimension',
          el: 'spotElevation',
          tx: 'textNote',
          dl: 'detailLine',
          hr: 'filledRegion',
          nt: 'northArrow',
          sc: 'section',
        };

        if (buf === 'tg') {
          bimStore.toggleOpeningTags();
          (window as any).__revitShortcut = '';
          return;
        }

        // Atalhos da Fase 9A (Modificar + Menu de Contexto Revit)
        const stNow = bimStore.getState();
        if (buf === 'mv' || buf === 'co' || buf === 'mm' || (buf === 'ro' && stNow.selectedElementIds.length > 0)) {
          const mapMod: Record<string, any> = { mv: 'move', co: 'copy', mm: 'mirror', ro: 'rotate' };
          bimStore.setActiveTool(mapMod[buf]);
          (window as any).__revitShortcut = '';
          return;
        }
        if (buf === 'cs' && stNow.selectedElementIds.length > 0) {
          bimStore.createSimilar(stNow.selectedElementIds[0]);
          (window as any).__revitShortcut = '';
          return;
        }
        if (buf === 'sa' && stNow.selectedElementIds.length > 0) {
          bimStore.selectAllInstances(stNow.selectedElementIds[0], 'view');
          (window as any).__revitShortcut = '';
          return;
        }
        if (buf === 'pn' && stNow.selectedElementIds.length > 0) {
          bimStore.togglePinElements(stNow.selectedElementIds);
          (window as any).__revitShortcut = '';
          return;
        }
        if (buf === 'eh' && stNow.selectedElementIds.length > 0) {
          const vk =
            stNow.activeView === 'plan'
              ? getViewVisibilityKey('plan', stNow.activeLevelId)
              : stNow.activeView === 'sitePlan'
                ? getViewVisibilityKey('sitePlan')
                : stNow.activeView === 'section' && stNow.activeSectionId
                  ? getViewVisibilityKey('section', stNow.activeSectionId)
                  : null;
          if (vk) bimStore.hideInView(vk, stNow.selectedElementIds);
          (window as any).__revitShortcut = '';
          return;
        }
        if (buf === 'rh') {
          bimStore.toggleRevealHidden();
          (window as any).__revitShortcut = '';
          return;
        }

        if (toolMap[buf]) {
          const nextTool = toolMap[buf];
          const curView = bimStore.getState().activeView;
          if (nextTool === 'dimension') {
            if (curView === 'sheet' || curView === '3d' || curView === 'elevation') {
              bimStore.openViewTab('plan');
            }
          } else if (curView !== 'plan') {
            bimStore.openViewTab('plan');
          }
          bimStore.setActiveTool(nextTool);
          (window as any).__revitShortcut = '';
          return;
        }

        if ((window as any).__revitShortcut.length >= 2) {
          (window as any).__revitShortcut = e.key.toLowerCase();
        }
      }

      // Salvar: Ctrl+S / Cmd+S
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [project, activeLevelId, levels, elements, handleSave]);

  if (loading || !project) {
    return (
      <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)' }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: '18px', fontWeight: 600, marginBottom: 8 }}>Carregando modelo BIM Fravit...</div>
          <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>Preparando motor gráfico WebGL e precisão técnica</div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-main)' }}>
      {/* Faixa de Opções Superior estilo Revit (Quick Access + Abas + Ferramentas) */}
      <CADRibbon
        projectTitle={project.title}
        levelsCount={levels.length}
        onBack={onBack}
        onSave={handleSave}
        onOpenProjectInfo={(tab) => setProjectInfoModalTab(tab || 'info')}
        onExportFravit={() =>
          projectService.exportToFile(project, {
            ...project.bimData,
            elements,
            levels,
            sheets,
            activeSheetId,
            projectInfo,
            viewSettings,
            viewVisibility,
          })
        }
      />

      {/* Workspace Completo do CAD: Propriedades (Esq) | Vistas + Canvas (Centro) | Navegador (Dir) */}
      <div style={{ flex: 1, display: 'flex', position: 'relative', overflow: 'hidden', minHeight: 0 }}>
        {/* Painel de Propriedades Paramétricas exclusivamente à Esquerda */}
        <PropertiesPanel />

        {/* Coluna Central: Abas de Vistas Abertas + Viewport Three.js / Prancha */}
        <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Barra de Abas de Vistas Abertas (estilo Revit — arrastar para organizar + menu de clique direito) */}
          <div className="view-tabs-bar" role="tablist" aria-label="Vistas Abertas">
            {openViewTabs.map((tab) => {
              const isTabActive = activeTabId === tab.id;
              const isDragging = draggingTabId === tab.id;
              const isDropBefore = dropTarget?.tabId === tab.id && !dropTarget.placeAfter;
              const isDropAfter = dropTarget?.tabId === tab.id && dropTarget.placeAfter;
              const TabIcon =
                tab.type === '3d'
                  ? Box
                  : tab.type === 'section'
                    ? Scissors
                    : tab.type === 'elevation'
                      ? Building2
                      : tab.type === 'sitePlan'
                        ? Map
                        : tab.type === 'sheet'
                          ? FileText
                          : Square;

              const tabClasses = [
                'view-tab-item',
                isTabActive ? 'active' : '',
                tab.pinned ? 'pinned' : '',
                isDragging ? 'dragging' : '',
                isDropBefore ? 'drop-before' : '',
                isDropAfter ? 'drop-after' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isTabActive}
                  draggable={openViewTabs.length > 1}
                  className={tabClasses}
                  onClick={() => bimStore.openViewTab(tab.type, tab.targetId)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setRenamingTab(null);
                    setTabContextMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1 && !tab.pinned && openViewTabs.length > 1) {
                      e.preventDefault();
                      bimStore.closeViewTab(tab.id);
                    }
                  }}
                  onDragStart={(e) => {
                    setTabContextMenu(null);
                    setDraggingTabId(tab.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', tab.id);
                  }}
                  onDragOver={(e) => {
                    if (!draggingTabId || draggingTabId === tab.id) return;
                    const srcTab = openViewTabs.find((t) => t.id === draggingTabId);
                    if (!srcTab || Boolean(srcTab.pinned) !== Boolean(tab.pinned)) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    const rect = e.currentTarget.getBoundingClientRect();
                    const placeAfter = e.clientX > rect.left + rect.width / 2;
                    if (!dropTarget || dropTarget.tabId !== tab.id || dropTarget.placeAfter !== placeAfter) {
                      setDropTarget({ tabId: tab.id, placeAfter });
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      if (dropTarget?.tabId === tab.id) setDropTarget(null);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const srcId = draggingTabId || e.dataTransfer.getData('text/plain');
                    const rect = e.currentTarget.getBoundingClientRect();
                    const placeAfter = e.clientX > rect.left + rect.width / 2;
                    if (srcId && srcId !== tab.id) {
                      bimStore.reorderViewTabs(srcId, tab.id, placeAfter);
                    }
                    setDraggingTabId(null);
                    setDropTarget(null);
                  }}
                  onDragEnd={() => {
                    setDraggingTabId(null);
                    setDropTarget(null);
                  }}
                  title={
                    tab.pinned
                      ? `${tab.label} (Fixada — clique direito para opções ou arraste para organizar)`
                      : `${tab.label} (Arraste para organizar • Clique direito para opções)`
                  }
                >
                  <TabIcon
                    size={12}
                    style={{
                      color: isTabActive ? 'var(--cad-cyan)' : 'var(--text-dim)',
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {tab.label}
                  </span>
                  {tab.pinned ? (
                    <button
                      type="button"
                      className="view-tab-pin-btn"
                      title="Aba fixada — clique para desafixar"
                      aria-label={`Desafixar ${tab.label}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        bimStore.togglePinViewTab(tab.id);
                      }}
                    >
                      <Pin size={10} />
                    </button>
                  ) : (
                    openViewTabs.length > 1 && (
                      <button
                        type="button"
                        className="view-tab-close"
                        title="Fechar aba de vista"
                        aria-label={`Fechar ${tab.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          bimStore.closeViewTab(tab.id);
                        }}
                      >
                        <X size={11} />
                      </button>
                    )
                  )}
                </div>
              );
            })}
          </div>

          {/* Menu de Contexto da Barra de Abas (Clique Direito estilo Revit + Navegador) */}
          {tabContextMenu && (() => {
            const ctxTab = openViewTabs.find((t) => t.id === tabContextMenu.tabId);
            if (!ctxTab) return null;
            const tabIdx = openViewTabs.findIndex((t) => t.id === ctxTab.id);
            const hasOthersToClose = openViewTabs.some((t) => t.id !== ctxTab.id && !t.pinned);
            const hasRightToClose = openViewTabs.some((t, i) => i > tabIdx && !t.pinned);
            const hasLeftToClose = openViewTabs.some((t, i) => i < tabIdx && !t.pinned);
            const canRename =
              (ctxTab.type === 'plan' && Boolean(ctxTab.targetId)) ||
              (ctxTab.type === 'section' && Boolean(ctxTab.targetId)) ||
              (ctxTab.type === 'sheet' && Boolean(ctxTab.targetId));
            const canSendToSheet =
              ctxTab.type === 'plan' ||
              ctxTab.type === 'section' ||
              ctxTab.type === 'elevation' ||
              ctxTab.type === 'sitePlan';
            const activeSheetObj = sheets.find((s) => s.id === activeSheetId) || sheets[0];

            const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
            const left = Math.max(8, Math.min(tabContextMenu.x, winW - 250));
            const top = Math.max(8, Math.min(tabContextMenu.y, winH - 290));

            const getInitialRenameValue = () => {
              if (ctxTab.type === 'plan' && ctxTab.targetId) {
                return levels.find((l) => l.id === ctxTab.targetId)?.name || ctxTab.label.replace(/^Planta:\s*/i, '');
              }
              if (ctxTab.type === 'sheet' && ctxTab.targetId) {
                return sheets.find((s) => s.id === ctxTab.targetId)?.name || ctxTab.label.replace(/^Prancha:\s*/i, '');
              }
              if (ctxTab.type === 'section' && ctxTab.targetId) {
                return elements.sections.find((s) => s.id === ctxTab.targetId)?.name || ctxTab.label;
              }
              return ctxTab.label;
            };

            const closeMenu = () => {
              setTabContextMenu(null);
              setRenamingTab(null);
            };

            return (
              <div
                ref={tabMenuRef}
                className="view-tab-context-menu"
                style={{ left, top }}
                onContextMenu={(e) => e.preventDefault()}
              >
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
                    gap: 6,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ctxTab.label}
                  </span>
                  {ctxTab.pinned && <span style={{ color: '#38bdf8', flexShrink: 0 }}>FIXADA</span>}
                </div>

                <button
                  type="button"
                  className="view-tab-ctx-btn"
                  onClick={() => {
                    bimStore.togglePinViewTab(ctxTab.id);
                    closeMenu();
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    {ctxTab.pinned ? <PinOff size={13} color="#38bdf8" /> : <Pin size={13} color="#38bdf8" />}
                    {ctxTab.pinned ? 'Desafixar aba' : 'Fixar aba'}
                  </span>
                </button>

                <div className="view-tab-ctx-divider" />

                <button
                  type="button"
                  className="view-tab-ctx-btn danger"
                  disabled={openViewTabs.length <= 1}
                  onClick={() => {
                    bimStore.closeViewTab(ctxTab.id);
                    closeMenu();
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <X size={13} /> Fechar
                  </span>
                </button>

                <button
                  type="button"
                  className="view-tab-ctx-btn"
                  disabled={!hasOthersToClose}
                  onClick={() => {
                    bimStore.closeOtherViewTabs(ctxTab.id);
                    closeMenu();
                  }}
                >
                  <span>Fechar outras abas</span>
                </button>

                <button
                  type="button"
                  className="view-tab-ctx-btn"
                  disabled={!hasRightToClose}
                  onClick={() => {
                    bimStore.closeViewTabsToRight(ctxTab.id);
                    closeMenu();
                  }}
                >
                  <span>Fechar abas à direita</span>
                </button>

                <button
                  type="button"
                  className="view-tab-ctx-btn"
                  disabled={!hasLeftToClose}
                  onClick={() => {
                    bimStore.closeViewTabsToLeft(ctxTab.id);
                    closeMenu();
                  }}
                >
                  <span>Fechar abas à esquerda</span>
                </button>

                {(canRename || canSendToSheet) && <div className="view-tab-ctx-divider" />}

                {canRename &&
                  (renamingTab && renamingTab.tabId === ctxTab.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (bimStore.renameViewTabTarget(ctxTab.id, renamingTab.value)) {
                          closeMenu();
                        }
                      }}
                      style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 6px' }}
                    >
                      <input
                        autoFocus
                        type="text"
                        value={renamingTab.value}
                        onChange={(e) => setRenamingTab({ tabId: ctxTab.id, value: e.target.value })}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: 11.5,
                          padding: '4px 6px',
                          background: '#0f172a',
                          color: '#f8fafc',
                          border: '1px solid #38bdf8',
                          borderRadius: 4,
                          outline: 'none',
                        }}
                      />
                      <button
                        type="submit"
                        title="Confirmar renomeação"
                        style={{
                          background: '#059669',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: 4,
                          width: 24,
                          height: 24,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <Check size={13} />
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      className="view-tab-ctx-btn"
                      onClick={() => setRenamingTab({ tabId: ctxTab.id, value: getInitialRenameValue() })}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                        <Edit3 size={13} color="#38bdf8" />
                        {ctxTab.type === 'sheet'
                          ? 'Renomear prancha'
                          : ctxTab.type === 'section'
                            ? 'Renomear corte'
                            : 'Renomear nível'}
                      </span>
                    </button>
                  ))}

                {canSendToSheet && activeSheetObj && (
                  <button
                    type="button"
                    className="view-tab-ctx-btn"
                    onClick={() => {
                      bimStore.sendViewTabToActiveSheet(ctxTab.id);
                      closeMenu();
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <LayoutGrid size={13} color="#34d399" />
                      Enviar para {activeSheetObj.name.split(' - ')[0]}
                    </span>
                  </button>
                )}
              </div>
            );
          })()}

          {/* Viewport Central Three.js, Situação/Cobertura ou Prancha Técnica Interativa */}
          <div style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0 }}>
            {activeView === 'sheet' ? (
              <SheetErrorBoundary>
                <SheetView onOpenProjectInfo={(tab) => setProjectInfoModalTab(tab || 'info')} />
              </SheetErrorBoundary>
            ) : activeView === 'sitePlan' ? (
              <SitePlanView />
            ) : (
              <CADViewport onCursorMove={(pos) => setCursorPos(pos)} />
            )}
          </div>
        </main>

        {/* Navegador de Projeto Lateral à Direita */}
        <aside
          style={{
            width: '230px',
            background: 'var(--bg-surface)',
            borderLeft: '1px solid var(--border-color)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-color)', fontSize: '13px', fontWeight: 600 }}>
            Navegador de Projeto
          </div>

          {activeView === 'sheet' && (
            <div
              style={{
                margin: '10px 12px 0',
                padding: '6px 8px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(56, 189, 248, 0.1)',
                border: '1px dashed rgba(56, 189, 248, 0.45)',
                fontSize: '10.5px',
                color: '#7dd3fc',
                lineHeight: 1.35,
              }}
            >
              Arraste qualquer <strong>Planta</strong>, <strong>Corte</strong> ou <strong>Fachada</strong> abaixo e solte sobre a folha.
            </div>
          )}

          <div style={{ padding: 12, overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Plantas de Piso / Gerenciador de Níveis */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                  Plantas de Piso
                </span>
                <button
                  onClick={() => {
                    setNewLevelName(`Pavimento ${levels.length + 1}`);
                    const lastLvl = levels[levels.length - 1];
                    const nextElev = lastLvl ? (lastLvl.elevation + (lastLvl.height || 2.8)).toFixed(2) : '2.80';
                    setNewLevelElevation(nextElev);
                    setNewLevelHeight('2.80');
                    setShowAddLevel(!showAddLevel);
                  }}
                  title="Criar novo nível / andar"
                  style={{
                    background: 'rgba(37, 99, 235, 0.15)',
                    border: '1px solid rgba(37, 99, 235, 0.3)',
                    color: 'var(--cad-blue)',
                    cursor: 'pointer',
                    padding: '2px 6px',
                    borderRadius: '4px',
                    display: 'flex',
                    alignItems: 'center',
                    fontSize: '11px',
                    gap: 3,
                  }}
                >
                  <Plus size={12} />
                  <span>Nível</span>
                </button>
              </div>

              {/* Formulário Inline para Adicionar Novo Nível */}
              {showAddLevel && (
                <div
                  style={{
                    padding: '10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(15, 23, 42, 0.9)',
                    border: '1px solid var(--cad-blue)',
                    marginBottom: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--cad-cyan)' }}>
                    Novo Nível Paramétrico
                  </div>
                  <div>
                    <div style={{ fontSize: '10px', color: 'var(--text-dim)', marginBottom: 2 }}>Nome:</div>
                    <input
                      type="text"
                      value={newLevelName}
                      onChange={(e) => setNewLevelName(e.target.value)}
                      placeholder="Ex: 2º Pavimento"
                      style={{
                        width: '100%',
                        background: 'var(--bg-main)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '3px',
                        color: 'var(--text-main)',
                        fontSize: '11px',
                        padding: '4px 6px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '10px', color: 'var(--text-dim)', marginBottom: 2 }}>Elevação (m):</div>
                      <input
                        type="number"
                        step="0.10"
                        value={newLevelElevation}
                        onChange={(e) => setNewLevelElevation(e.target.value)}
                        style={{
                          width: '100%',
                          background: 'var(--bg-main)',
                          border: '1px solid var(--border-color)',
                          borderRadius: '3px',
                          color: 'var(--cad-cyan)',
                          fontSize: '11px',
                          padding: '4px 6px',
                          boxSizing: 'border-box',
                          fontFamily: 'var(--font-mono)',
                        }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '10px', color: 'var(--text-dim)', marginBottom: 2 }}>Pé-Direito (m):</div>
                      <input
                        type="number"
                        step="0.10"
                        value={newLevelHeight}
                        onChange={(e) => setNewLevelHeight(e.target.value)}
                        style={{
                          width: '100%',
                          background: 'var(--bg-main)',
                          border: '1px solid var(--border-color)',
                          borderRadius: '3px',
                          color: 'var(--text-main)',
                          fontSize: '11px',
                          padding: '4px 6px',
                          boxSizing: 'border-box',
                          fontFamily: 'var(--font-mono)',
                        }}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                    <button
                      onClick={() => {
                        const elev = parseFloat(newLevelElevation.replace(',', '.')) || 0;
                        const h = parseFloat(newLevelHeight.replace(',', '.')) || 2.8;
                        bimStore.addLevel(newLevelName || `Pavimento ${levels.length + 1}`, elev, h);
                        setShowAddLevel(false);
                      }}
                      style={{
                        flex: 1,
                        background: 'var(--cad-blue)',
                        border: 'none',
                        color: '#fff',
                        fontSize: '11px',
                        fontWeight: 600,
                        padding: '4px 8px',
                        borderRadius: '3px',
                        cursor: 'pointer',
                      }}
                    >
                      Criar
                    </button>
                    <button
                      onClick={() => setShowAddLevel(false)}
                      style={{
                        background: 'transparent',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-dim)',
                        fontSize: '11px',
                        padding: '4px 8px',
                        borderRadius: '3px',
                        cursor: 'pointer',
                      }}
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}

              {/* Lista de Níveis com Edição Direta de Elevação e Pé-Direito */}
              {levels.map((lvl) => {
                const isSelected = activeView === 'plan' && activeLevelId === lvl.id;
                return (
                  <div
                    key={lvl.id}
                    draggable
                    onDragStart={(e) => {
                      const payload = JSON.stringify({
                        type: 'plan',
                        targetId: lvl.id,
                        name: `Planta Baixa - ${lvl.name}`,
                      });
                      e.dataTransfer.setData('application/x-fravit-view', payload);
                      e.dataTransfer.setData('text/plain', payload);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => bimStore.openViewTab('plan', lvl.id)}
                    title={activeView === 'sheet' ? 'Arraste para a folha ou clique para abrir' : 'Clique para abrir vista'}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: isSelected ? 'rgba(37, 99, 235, 0.15)' : 'rgba(255, 255, 255, 0.02)',
                      border: `1px solid ${isSelected ? 'var(--cad-blue)' : 'var(--border-color)'}`,
                      fontSize: '12px',
                      cursor: activeView === 'sheet' ? 'grab' : 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      marginBottom: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <input
                        value={lvl.name}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => bimStore.updateLevel(lvl.id, { name: e.target.value })}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: isSelected ? 'var(--cad-cyan)' : 'var(--text-main)',
                          fontSize: '12px',
                          fontWeight: isSelected ? 600 : 400,
                          flex: 1,
                          cursor: 'text',
                          padding: '1px 0',
                          outline: 'none',
                        }}
                      />
                      {levels.length > 1 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            bimStore.removeLevel(lvl.id);
                          }}
                          title="Excluir nível"
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--text-dim)',
                            cursor: 'pointer',
                            padding: '2px',
                            borderRadius: '3px',
                            display: 'flex',
                            alignItems: 'center',
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '11px', color: 'var(--text-dim)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        <span>Cota:</span>
                        <input
                          type="number"
                          step="0.10"
                          value={lvl.elevation}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value) || 0;
                            bimStore.updateLevel(lvl.id, { elevation: val });
                          }}
                          style={{
                            width: '46px',
                            background: 'rgba(15, 23, 42, 0.7)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '2px',
                            color: 'var(--cad-cyan)',
                            fontSize: '11px',
                            padding: '1px 3px',
                            textAlign: 'right',
                            fontFamily: 'var(--font-mono)',
                          }}
                        />
                        <span>m</span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                        <span>Pé-dir:</span>
                        <input
                          type="number"
                          step="0.05"
                          value={lvl.height ?? 2.8}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value) || 2.8;
                            bimStore.updateLevel(lvl.id, { height: val });
                          }}
                          style={{
                            width: '42px',
                            background: 'rgba(15, 23, 42, 0.7)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '2px',
                            color: 'var(--text-main)',
                            fontSize: '11px',
                            padding: '1px 3px',
                            textAlign: 'right',
                            fontFamily: 'var(--font-mono)',
                          }}
                        />
                        <span>m</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Vistas 3D */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                  Vistas 3D
                </span>
              </div>
              <div
                onClick={() => bimStore.openViewTab('3d')}
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: activeView === '3d' ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
                  border: `1px solid ${activeView === '3d' ? 'var(--cad-cyan)' : 'transparent'}`,
                  fontSize: '12px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span
                  style={{
                    fontWeight: activeView === '3d' ? 600 : 400,
                    color: activeView === '3d' ? 'var(--cad-cyan)' : 'inherit',
                  }}
                >
                  {'{3D}'} Vista 3D Padrão
                </span>
                <Box size={12} style={{ color: activeView === '3d' ? 'var(--cad-cyan)' : 'var(--text-dim)' }} />
              </div>
            </div>

            {/* Situação e Cobertura (Arrastável para a Prancha) */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                  Situação e Cobertura
                </span>
              </div>
              <div
                draggable
                onDragStart={(e) => {
                  const payload = JSON.stringify({
                    type: 'sitePlan',
                    targetId: 'sitePlan',
                    name: 'Situação e Cobertura',
                  });
                  e.dataTransfer.setData('application/x-fravit-view', payload);
                  e.dataTransfer.setData('text/plain', payload);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => bimStore.openViewTab('sitePlan')}
                title={activeView === 'sheet' ? 'Arraste para a folha ou clique para abrir' : 'Abrir Planta de Situação e Cobertura'}
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: activeView === 'sitePlan' ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
                  border: `1px solid ${activeView === 'sitePlan' ? 'var(--cad-cyan)' : 'transparent'}`,
                  fontSize: '12px',
                  cursor: activeView === 'sheet' ? 'grab' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span style={{ fontWeight: activeView === 'sitePlan' ? 600 : 400, color: activeView === 'sitePlan' ? 'var(--cad-cyan)' : 'inherit' }}>
                  Situação e Cobertura
                </span>
                <Map size={12} style={{ color: activeView === 'sitePlan' ? 'var(--cad-cyan)' : 'var(--text-dim)' }} />
              </div>
            </div>

            {/* Fachadas / Elevações */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                  Fachadas (Elevações)
                </span>
              </div>
              {(
                [
                  { dir: 'south', label: 'Fachada Frontal (Sul)' },
                  { dir: 'north', label: 'Fachada Posterior (Norte)' },
                  { dir: 'east', label: 'Fachada Lateral Dir.' },
                  { dir: 'west', label: 'Fachada Lateral Esq.' },
                ] as const
              ).map((elItem) => {
                const isCurrent = activeView === 'elevation' && activeElevationDir === elItem.dir;
                return (
                  <div
                    key={elItem.dir}
                    draggable
                    onDragStart={(e) => {
                      const payload = JSON.stringify({
                        type: 'elevation',
                        targetId: elItem.dir,
                        name: elItem.label,
                      });
                      e.dataTransfer.setData('application/x-fravit-view', payload);
                      e.dataTransfer.setData('text/plain', payload);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => bimStore.openViewTab('elevation', elItem.dir)}
                    title={activeView === 'sheet' ? 'Arraste para a folha ou clique para abrir' : 'Clique para abrir fachada'}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: isCurrent ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
                      border: `1px solid ${isCurrent ? 'var(--cad-cyan)' : 'transparent'}`,
                      fontSize: '12px',
                      cursor: activeView === 'sheet' ? 'grab' : 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 3,
                    }}
                  >
                    <span style={{ fontWeight: isCurrent ? 600 : 400, color: isCurrent ? 'var(--cad-cyan)' : 'inherit' }}>
                      {elItem.label}
                    </span>
                    <Building2 size={12} style={{ color: isCurrent ? 'var(--cad-cyan)' : 'var(--text-dim)' }} />
                  </div>
                );
              })}
            </div>

            {/* Cortes Paramétricos */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                  Cortes Paramétricos
                </span>
                <button
                  onClick={() => {
                    if (activeView !== 'plan') bimStore.openViewTab('plan');
                    bimStore.setActiveTool('section');
                  }}
                  title="Criar novo corte (Atalho: SC)"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-dim)',
                    cursor: 'pointer',
                    padding: '2px 4px',
                    borderRadius: '3px',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <Plus size={14} />
                </button>
              </div>

              {elements.sections.length === 0 ? (
                <div style={{ fontSize: '11px', color: 'var(--text-dim)', padding: '6px 8px', lineHeight: 1.4 }}>
                  Nenhum corte.<br />
                  Pressione <strong style={{ color: 'var(--cad-cyan)' }}>SC</strong> para criar.
                </div>
              ) : (
                elements.sections.map((sec) => {
                  const isCurrent = activeView === 'section' && activeSectionId === sec.id;
                  return (
                    <div
                      key={sec.id}
                      draggable
                      onDragStart={(e) => {
                        const payload = JSON.stringify({
                          type: 'section',
                          targetId: sec.id,
                          name: `Corte ${sec.name || 'A-A'}`,
                        });
                        e.dataTransfer.setData('application/x-fravit-view', payload);
                        e.dataTransfer.setData('text/plain', payload);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => bimStore.openViewTab('section', sec.id)}
                      title={activeView === 'sheet' ? 'Arraste para a folha ou clique para abrir' : 'Clique para abrir corte'}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-sm)',
                        background: isCurrent ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
                        border: `1px solid ${isCurrent ? 'var(--cad-cyan)' : 'transparent'}`,
                        fontSize: '12px',
                        cursor: activeView === 'sheet' ? 'grab' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginBottom: 4,
                      }}
                    >
                      <span style={{ fontWeight: isCurrent ? 600 : 400, color: isCurrent ? 'var(--cad-cyan)' : 'inherit' }}>
                        Corte {sec.name || 'A-A'}
                      </span>
                      <Scissors size={12} style={{ color: isCurrent ? 'var(--cad-cyan)' : 'var(--text-dim)' }} />
                    </div>
                  );
                })
              )}
            </div>

            {/* Pranchas de Impressão */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                  Pranchas de Impressão
                </span>
                <button
                  onClick={() => {
                    const num = sheets.length + 1;
                    const newSheetId = `sheet-${Date.now()}`;
                      bimStore.addSheet({
                        id: newSheetId,
                        name: `A10${num} - Folha ${num}`,
                        size: 'A1',
                        orientation: 'landscape',
                        stamp: {
                          municipalityHeader: 'PREFEITURA',
                          projectTitle: `PROJETO ARQUITETÔNICO - ${(project?.title || 'PROJETO').toUpperCase()}`,
                          clientName: 'NOME DO PROPRIETÁRIO',
                          clientCpf: '',
                          authorName: 'NOME DO RESPONSÁVEL TÉCNICO',
                          authorTitle: 'ENGENHEIRO CIVIL / ARQUITETO',
                          authorRegistry: '',
                          address: '',
                          legalDeclaration:
                            'Declaro sob as penas da lei que este projeto será fielmente executado conforme normas técnicas vigentes, sem prejuízo das demais cominações legais cíveis, administrativas e criminais quanto à regularidade das declarações prestadas.',
                          sheetNumber: `0${num}/0${num}`,
                          sheetTitle: 'Planta Baixa, Cortes, Fachada, Cobertura e Situação',
                          date: new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).toUpperCase(),
                          scale: 'INDICADA',
                        },
                        viewports: [],
                        showSchedules: false,
                      });
                    }}
                  title="Criar nova prancha"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-dim)',
                    cursor: 'pointer',
                    padding: '2px 4px',
                    borderRadius: '3px',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <Plus size={14} />
                </button>
              </div>

              {sheets.map((s) => {
                const isCurrent = activeView === 'sheet' && activeSheetId === s.id;
                return (
                  <div
                    key={s.id}
                    onClick={() => bimStore.openViewTab('sheet', s.id)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: isCurrent ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
                      border: `1px solid ${isCurrent ? 'var(--cad-cyan)' : 'transparent'}`,
                      fontSize: '12px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginBottom: 4,
                    }}
                  >
                    <FileText size={13} style={{ color: isCurrent ? 'var(--cad-cyan)' : 'var(--text-dim)' }} />
                    <span style={{ fontWeight: isCurrent ? 600 : 400, color: isCurrent ? 'var(--cad-cyan)' : 'inherit' }}>
                      {s.name || 'Prancha A101'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>
      </div>

      {/* Barra de Status Inferior */}
      <CADStatusBar cursorPos={cursorPos} />

      {/* Modal Centralizado: Informações do Projeto, Quadro de Áreas e Fossa/Filtro/Sumidouro */}
      {projectInfoModalTab && (
        <ProjectInfoModal
          initialTab={projectInfoModalTab}
          onClose={() => setProjectInfoModalTab(null)}
        />
      )}
    </div>
  );
};
