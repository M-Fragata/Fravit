import React, { useEffect, useRef, useState } from 'react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import { getViewVisibilityKey } from '../../cad-core/geometry/viewDisplay';
import type { ToolType } from '../../cad-core/types';
import {
  ArrowLeft,
  Save,
  Download,
  Undo2,
  Redo2,
  MousePointer,
  Square,
  DoorOpen,
  Grid2x2,
  Layers,
  Home,
  Columns2,
  Package,
  TrendingUp,
  SlidersHorizontal,
  Tag,
  Minus,
  Ruler,
  Target,
  Type,
  PenTool,
  LayoutGrid,
  Bookmark,
  Map,
  Trees,
  Compass,
  Droplets,
  Box,
  Scissors,
  Building2,
  FileText,
  Table,
  Move,
  Copy,
  RotateCw,
  FlipHorizontal2,
  CornerDownRight,
  Split,
  CopyPlus,
  AlignLeft,
  Trash2,
  Pin,
  EyeOff,
  Sparkles,
  ClipboardPaste,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';

type RibbonTabId = 'architecture' | 'annotate' | 'site' | 'view' | 'modify';

interface CADRibbonProps {
  projectTitle: string;
  levelsCount: number;
  onBack: () => void;
  onSave: () => void;
  onExportFravit: () => void;
  onOpenProjectInfo?: (tab?: 'info' | 'areas' | 'sanitation') => void;
}

interface RibbonToolDef {
  id: string;
  label: string;
  tooltip: string;
  icon: React.ReactNode;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  upcoming?: boolean;
  danger?: boolean;
  onClick?: () => void;
}

interface RibbonGroupDef {
  id: string;
  title: string;
  tools: RibbonToolDef[];
}

const TOOL_LABELS: Record<ToolType, string> = {
  select: 'Modificar (Esc)',
  wall: 'Parede (WA)',
  door: 'Porta (DR)',
  window: 'Janela (WN)',
  floor: 'Piso / Laje (FL)',
  roof: 'Telhado (RO)',
  column: 'Pilar (CL)',
  block: 'Bloco / Família (CM)',
  stair: 'Escada (ST)',
  railing: 'Guarda-corpo (RG)',
  room: 'Ambiente (RM)',
  roomSeparator: 'Separador (RS)',
  dimension: 'Cota Alinhada (DI)',
  spotElevation: 'Cota de Nível (EL)',
  textNote: 'Texto / Nota (TX)',
  detailLine: 'Linha de Detalhe (DL)',
  filledRegion: 'Hachura / Região (HR)',
  northArrow: 'Seta de Norte (NT)',
  siteBoundary: 'Terreno / Lote (LT)',
  section: 'Corte (SC)',
  move: 'Mover (MV)',
  copy: 'Copiar (CO)',
  rotate: 'Rotacionar (RO)',
  mirror: 'Espelhar (MM)',
};

export const CADRibbon: React.FC<CADRibbonProps> = ({
  projectTitle,
  levelsCount,
  onBack,
  onSave,
  onExportFravit,
  onOpenProjectInfo,
}) => {
  const {
    activeTool,
    activeView,
    activeLevelId,
    activeSectionId,
    history,
    selectedElementIds,
    showOpeningTags,
    clipboard,
  } = useBIM();
  const [activeRibbonTab, setActiveRibbonTab] = useState<RibbonTabId>('architecture');
  const [isCollapsed, setIsCollapsed] = useState(false);
  const prevTabBeforeModifyRef = useRef<RibbonTabId>('architecture');
  const prevSelectionCountRef = useRef<number>(0);

  // Troca contextual automática para a aba Modificar ao selecionar elementos (estilo Autodesk Revit)
  useEffect(() => {
    const prevCount = prevSelectionCountRef.current;
    const currCount = selectedElementIds.length;
    if (prevCount === 0 && currCount > 0) {
      if (activeRibbonTab !== 'modify') {
        prevTabBeforeModifyRef.current = activeRibbonTab;
        setActiveRibbonTab('modify');
      }
    } else if (prevCount > 0 && currCount === 0) {
      if (activeRibbonTab === 'modify' && activeTool === 'select') {
        setActiveRibbonTab(prevTabBeforeModifyRef.current || 'architecture');
      }
    }
    prevSelectionCountRef.current = currCount;
  }, [selectedElementIds.length, activeRibbonTab, activeTool]);

  const currentVisKey =
    activeView === 'plan'
      ? getViewVisibilityKey('plan', activeLevelId)
      : activeView === 'sitePlan'
        ? getViewVisibilityKey('sitePlan')
        : activeView === 'section' && activeSectionId
          ? getViewVisibilityKey('section', activeSectionId)
          : null;

  const activateTool = (tool: ToolType) => {
    if (tool === 'select') {
      bimStore.setActiveTool('select');
      return;
    }

    // Ferramentas de transformação e Situação funcionam diretamente em Planta ou Situação
    if (
      activeView === 'sitePlan' &&
      (tool === 'dimension' ||
        tool === 'textNote' ||
        tool === 'northArrow' ||
        tool === 'block' ||
        tool === 'move' ||
        tool === 'copy' ||
        tool === 'rotate' ||
        tool === 'mirror')
    ) {
      bimStore.setActiveTool(tool);
      return;
    }

    if (tool === 'move' || tool === 'copy' || tool === 'rotate' || tool === 'mirror') {
      if (activeView !== 'plan' && activeView !== 'sitePlan') {
        bimStore.openViewTab('plan');
      }
      bimStore.setActiveTool(tool);
      return;
    }

    if (tool === 'dimension' || tool === 'spotElevation') {
      if (activeView === 'sheet' || activeView === '3d' || activeView === 'elevation' || activeView === 'sitePlan') {
        bimStore.openViewTab('plan');
      }
      bimStore.setActiveTool(tool);
      return;
    }

    if (activeView !== 'plan') {
      bimStore.openViewTab('plan');
    }
    bimStore.setActiveTool(tool);
  };

  const tabs: { id: RibbonTabId; label: string; badge?: number }[] = [
    { id: 'architecture', label: 'Arquitetura' },
    { id: 'annotate', label: 'Anotar' },
    { id: 'site', label: 'Terreno e Situação' },
    { id: 'view', label: 'Vista' },
    {
      id: 'modify',
      label: 'Modificar',
      badge: selectedElementIds.length > 0 ? selectedElementIds.length : undefined,
    },
  ];

  const groupsByTab: Record<RibbonTabId, RibbonGroupDef[]> = {
    architecture: [
      {
        id: 'build',
        title: 'Construir',
        tools: [
          {
            id: 'wall',
            label: 'Parede',
            tooltip: 'Parede Arquitetônica (WA)',
            shortcut: 'WA',
            icon: <Square size={20} />,
            active: activeTool === 'wall',
            onClick: () => activateTool('wall'),
          },
          {
            id: 'door',
            label: 'Porta',
            tooltip: 'Porta hospedada em parede (DR)',
            shortcut: 'DR',
            icon: <DoorOpen size={20} />,
            active: activeTool === 'door',
            onClick: () => activateTool('door'),
          },
          {
            id: 'window',
            label: 'Janela',
            tooltip: 'Janela hospedada em parede (WN)',
            shortcut: 'WN',
            icon: <Grid2x2 size={20} />,
            active: activeTool === 'window',
            onClick: () => activateTool('window'),
          },
          {
            id: 'floor',
            label: 'Piso',
            tooltip: 'Piso / Laje por polígono (FL)',
            shortcut: 'FL',
            icon: <Layers size={20} />,
            active: activeTool === 'floor',
            onClick: () => activateTool('floor'),
          },
          {
            id: 'roof',
            label: 'Telhado',
            tooltip: 'Telhado / Cobertura (RO)',
            shortcut: 'RO',
            icon: <Home size={20} />,
            active: activeTool === 'roof',
            onClick: () => activateTool('roof'),
          },
          {
            id: 'column',
            label: 'Pilar',
            tooltip: 'Pilar estrutural / arquitetônico (CL)',
            shortcut: 'CL',
            icon: <Columns2 size={20} />,
            active: activeTool === 'column',
            onClick: () => activateTool('column'),
          },
          {
            id: 'component',
            label: 'Bloco',
            tooltip: 'Bloco / Família 2D/3D (louças, mobiliário, caixa d’água, fossa) (CM)',
            shortcut: 'CM',
            icon: <Package size={20} />,
            active: activeTool === 'block',
            onClick: () => activateTool('block'),
          },
        ],
      },
      {
        id: 'circulation',
        title: 'Circulação',
        tools: [
          {
            id: 'stair',
            label: 'Escada',
            tooltip: 'Escada paramétrica (ST)',
            shortcut: 'ST',
            icon: <TrendingUp size={20} />,
            active: activeTool === 'stair',
            onClick: () => activateTool('stair'),
          },
          {
            id: 'railing',
            label: 'Guarda-corpo',
            tooltip: 'Guarda-corpo / Mureta / Corrimão (RG)',
            shortcut: 'RG',
            icon: <SlidersHorizontal size={20} />,
            active: activeTool === 'railing',
            onClick: () => activateTool('railing'),
          },
        ],
      },
      {
        id: 'rooms',
        title: 'Ambiente e Área',
        tools: [
          {
            id: 'room',
            label: 'Ambiente',
            tooltip: 'Identificador de Ambiente com m² (RM)',
            shortcut: 'RM',
            icon: <Tag size={20} />,
            active: activeTool === 'room',
            onClick: () => activateTool('room'),
          },
          {
            id: 'roomSeparator',
            label: 'Separador',
            tooltip: 'Linha Separadora de Ambiente (RS)',
            shortcut: 'RS',
            icon: <Minus size={20} />,
            active: activeTool === 'roomSeparator',
            onClick: () => activateTool('roomSeparator'),
          },
        ],
      },
    ],

    annotate: [
      {
        id: 'dimensions',
        title: 'Cota',
        tools: [
          {
            id: 'dimension',
            label: 'Alinhada',
            tooltip: 'Cota Alinhada Associativa (DI)',
            shortcut: 'DI',
            icon: <Ruler size={20} />,
            active: activeTool === 'dimension',
            onClick: () => activateTool('dimension'),
          },
          {
            id: 'spotElevation',
            label: 'Cota Nível',
            tooltip: 'Símbolo ABNT de Cota de Nível (+0.00 / -0.05 / +2.80) (EL)',
            shortcut: 'EL',
            icon: <Target size={20} />,
            active: activeTool === 'spotElevation',
            onClick: () => activateTool('spotElevation'),
          },
        ],
      },
      {
        id: 'detail',
        title: 'Detalhe',
        tools: [
          {
            id: 'textNote',
            label: 'Texto',
            tooltip: 'Texto / Nota técnica livre 2D (TX)',
            shortcut: 'TX',
            icon: <Type size={20} />,
            active: activeTool === 'textNote',
            onClick: () => activateTool('textNote'),
          },
          {
            id: 'detailLine',
            label: 'Linha Det.',
            tooltip: 'Linha de Detalhe 2D contínua/tracejada/traço-ponto (DL)',
            shortcut: 'DL',
            icon: <PenTool size={20} />,
            active: activeTool === 'detailLine',
            onClick: () => activateTool('detailLine'),
          },
          {
            id: 'filledRegion',
            label: 'Hachura',
            tooltip: 'Região Preenchida / Hachura Cerâmica 45°, Grama, Concreto (HR)',
            shortcut: 'HR',
            icon: <LayoutGrid size={20} />,
            active: activeTool === 'filledRegion',
            onClick: () => activateTool('filledRegion'),
          },
        ],
      },
      {
        id: 'tags',
        title: 'Identificador',
        tools: [
          {
            id: 'openingTag',
            label: 'Tag Esquad.',
            tooltip: showOpeningTags
              ? 'Ocultar tags L/H de Portas e Janelas (TG)'
              : 'Exibir tags L/H automáticas em Portas e Janelas (TG)',
            shortcut: 'TG',
            icon: <Bookmark size={20} />,
            active: showOpeningTags,
            onClick: () => bimStore.toggleOpeningTags(),
          },
        ],
      },
    ],

    site: [
      {
        id: 'lot',
        title: 'Lote e Divisa',
        tools: [
          {
            id: 'propertyLine',
            label: 'Terreno',
            tooltip: 'Traçar Perímetro do Lote, Divisas, Testada e Recuos (LT)',
            shortcut: 'LT',
            icon: <Map size={20} />,
            active: activeTool === 'siteBoundary',
            onClick: () => activateTool('siteBoundary'),
          },
          {
            id: 'permeableArea',
            label: 'Área Perm.',
            tooltip: 'Desenhar Região Permeável / Gramado (alimenta Taxa de Permeabilidade)',
            icon: <Trees size={20} />,
            active: activeTool === 'filledRegion' && bimStore.getState().defaults.filledRegion.pattern === 'grass',
            onClick: () => {
              bimStore.setFilledRegionDefaults({ pattern: 'grass', color: '#22c55e', spacing: 0.45 });
              activateTool('filledRegion');
            },
          },
        ],
      },
      {
        id: 'situation',
        title: 'Situação e Saneamento',
        tools: [
          {
            id: 'northArrow',
            label: 'Norte',
            tooltip: 'Seta de Norte / Orientação Solar (NT)',
            shortcut: 'NT',
            icon: <Compass size={20} />,
            active: activeTool === 'northArrow',
            onClick: () => activateTool('northArrow'),
          },
          {
            id: 'septicSystem',
            label: 'Fossa/Sum.',
            tooltip: 'Inserir bloco de Fossa Séptica (F.S) — mude para F.A / SUM. em Propriedades',
            icon: <Droplets size={20} />,
            active: activeTool === 'block' && bimStore.getState().defaults.block.blockType === 'septic_tank',
            onClick: () => {
              bimStore.setBlockDefaults({ blockType: 'septic_tank' });
              activateTool('block');
            },
          },
        ],
      },
    ],

    view: [
      {
        id: 'createViews',
        title: 'Criar Vistas',
        tools: [
          {
            id: 'view3d',
            label: 'Vista 3D',
            tooltip: 'Abrir Vista 3D Padrão ({3D})',
            icon: <Box size={20} />,
            active: activeView === '3d',
            onClick: () => bimStore.openViewTab('3d'),
          },
          {
            id: 'sectionTool',
            label: 'Corte',
            tooltip: 'Traçar nova linha de Corte Paramétrico (SC)',
            shortcut: 'SC',
            icon: <Scissors size={20} />,
            active: activeTool === 'section',
            onClick: () => activateTool('section'),
          },
          {
            id: 'elevation',
            label: 'Fachada',
            tooltip: 'Abrir Vista de Fachada / Elevação (Frontal, Posterior, Laterais)',
            icon: <Building2 size={20} />,
            active: activeView === 'elevation',
            onClick: () => bimStore.openViewTab('elevation', 'south'),
          },
          {
            id: 'roofPlan',
            label: 'Situação/Cob.',
            tooltip: 'Abrir Vista de Situação e Cobertura (Lote, Telhados %, Recuos e Norte)',
            icon: <Layers size={20} />,
            active: activeView === 'sitePlan',
            onClick: () => bimStore.openViewTab('sitePlan'),
          },
        ],
      },
      {
        id: 'sheetComposition',
        title: 'Composição',
        tools: [
          {
            id: 'sheetView',
            label: 'Prancha',
            tooltip: 'Abrir Prancha Técnica de Impressão (A1–A4)',
            icon: <FileText size={20} />,
            active: activeView === 'sheet',
            onClick: () => bimStore.openViewTab('sheet'),
          },
          {
            id: 'areaSchedule',
            label: 'Quadro Áreas',
            tooltip: 'Abrir Quadro de Áreas Urbanísticas (TO, TP, Permeabilidade) e Saneamento',
            icon: <Table size={20} />,
            onClick: () => onOpenProjectInfo?.('areas'),
          },
          {
            id: 'projectInfo',
            label: 'Info. Projeto',
            tooltip: 'Informações do Projeto e Prefeitura (alimenta o Carimbo de todas as pranchas)',
            icon: <Building2 size={20} />,
            onClick: () => onOpenProjectInfo?.('info'),
          },
        ],
      },
    ],

    modify: [
      {
        id: 'transform',
        title: 'Transformar',
        tools: [
          {
            id: 'move',
            label: 'Mover',
            tooltip: 'Mover elementos com ponto base → destino e distância exata (MV)',
            shortcut: 'MV',
            icon: <Move size={20} />,
            active: activeTool === 'move',
            disabled: selectedElementIds.length === 0 && activeTool !== 'move',
            onClick: () => activateTool('move'),
          },
          {
            id: 'copy',
            label: 'Copiar',
            tooltip: 'Copiar elementos com vetor base → destino (CO)',
            shortcut: 'CO',
            icon: <Copy size={20} />,
            active: activeTool === 'copy',
            disabled: selectedElementIds.length === 0 && activeTool !== 'copy',
            onClick: () => activateTool('copy'),
          },
          {
            id: 'rotate',
            label: 'Rotacionar',
            tooltip: 'Rotacionar elementos em torno do pivô por ângulo interativo ou digitado (RO)',
            shortcut: 'RO',
            icon: <RotateCw size={20} />,
            active: activeTool === 'rotate',
            disabled: selectedElementIds.length === 0 && activeTool !== 'rotate',
            onClick: () => activateTool('rotate'),
          },
          {
            id: 'mirror',
            label: 'Espelhar',
            tooltip: 'Espelhar elementos desenhando um eixo de simetria (MM)',
            shortcut: 'MM',
            icon: <FlipHorizontal2 size={20} />,
            active: activeTool === 'mirror',
            disabled: selectedElementIds.length === 0 && activeTool !== 'mirror',
            onClick: () => activateTool('mirror'),
          },
        ],
      },
      {
        id: 'geometry',
        title: 'Geometria (9B)',
        tools: [
          {
            id: 'trimExtend',
            label: 'Aparar',
            tooltip: 'Aparar / Estender canto entre paredes (Trim/Extend) — Fase 9B',
            icon: <CornerDownRight size={20} />,
            upcoming: true,
          },
          {
            id: 'splitWall',
            label: 'Dividir',
            tooltip: 'Dividir parede em dois segmentos (Split) — Fase 9B',
            icon: <Split size={20} />,
            upcoming: true,
          },
          {
            id: 'offset',
            label: 'Deslocar',
            tooltip: 'Criar cópia paralela a distância fixa (Offset) — Fase 9B',
            icon: <CopyPlus size={20} />,
            upcoming: true,
          },
          {
            id: 'align',
            label: 'Alinhar',
            tooltip: 'Alinhar faces ou eixos entre elementos (Align) — Fase 9B',
            icon: <AlignLeft size={20} />,
            upcoming: true,
          },
        ],
      },
      {
        id: 'actions',
        title: 'Ação & Vista',
        tools: [
          {
            id: 'createSimilar',
            label: 'Similar',
            tooltip: 'Criar Similar — copia tipo/dimensões e ativa a ferramenta de criação (CS)',
            shortcut: 'CS',
            icon: <Sparkles size={20} />,
            disabled: selectedElementIds.length === 0,
            onClick: () => {
              if (selectedElementIds.length > 0) bimStore.createSimilar(selectedElementIds[0]);
            },
          },
          {
            id: 'pinSelected',
            label: 'Fixar',
            tooltip: 'Fixar / Desafixar elementos contra movimentação e exclusão acidental (PN)',
            shortcut: 'PN',
            icon: <Pin size={20} />,
            disabled: selectedElementIds.length === 0,
            onClick: () => {
              if (selectedElementIds.length > 0) bimStore.togglePinElements(selectedElementIds);
            },
          },
          {
            id: 'hideInView',
            label: 'Ocultar',
            tooltip: 'Ocultar elementos selecionados nesta vista (EH) — use a Lâmpada para reexibir',
            shortcut: 'EH',
            icon: <EyeOff size={20} />,
            disabled: selectedElementIds.length === 0 || !currentVisKey,
            onClick: () => {
              if (selectedElementIds.length > 0 && currentVisKey) {
                bimStore.hideInView(currentVisKey, selectedElementIds);
              }
            },
          },
          {
            id: 'pasteClipboard',
            label: 'Colar',
            tooltip: clipboard
              ? `Colar ${clipboard.elements.length} elemento(s) da Área de Transferência (Ctrl+V)`
              : 'Copie um elemento primeiro com Ctrl+C',
            shortcut: 'Ctrl+V',
            icon: <ClipboardPaste size={20} />,
            disabled: !clipboard,
            onClick: () => bimStore.pasteFromClipboard(),
          },
          {
            id: 'deleteSelected',
            label: 'Excluir',
            tooltip:
              selectedElementIds.length > 0
                ? `Excluir ${selectedElementIds.length} elemento(s) selecionado(s) (Del)`
                : 'Selecione um ou mais elementos para excluir (Del)',
            shortcut: 'Del',
            icon: <Trash2 size={20} />,
            disabled: selectedElementIds.length === 0,
            danger: true,
            onClick: () => {
              if (selectedElementIds.length > 0) {
                bimStore.removeElements(selectedElementIds);
              }
            },
          },
        ],
      },
    ],
  };

  const activeGroups = groupsByTab[activeRibbonTab];

  return (
    <header className="cad-ribbon">
      {/* Linha 1: Barra de Acesso Rápido (Quick Access Toolbar) */}
      <div className="ribbon-qat">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <button
            className="btn-secondary"
            onClick={onBack}
            style={{ padding: '4px 9px', fontSize: '12px', borderRadius: 6, gap: 5 }}
            title="Voltar ao Painel de Projetos"
          >
            <ArrowLeft size={14} />
            <span>Projetos</span>
          </button>

          <div style={{ height: 18, width: 1, background: 'var(--border-color)' }} />

          <div
            className="logo-badge"
            style={{ width: 22, height: 22, fontSize: 12, borderRadius: 5, flexShrink: 0 }}
          >
            F
          </div>

          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
            <span
              style={{
                fontSize: '13px',
                fontWeight: 600,
                color: 'var(--text-main)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                maxWidth: 260,
              }}
              title={projectTitle}
            >
              {projectTitle}
            </span>
            <span style={{ fontSize: '10.5px', color: 'var(--cad-cyan)', whiteSpace: 'nowrap' }}>
              {levelsCount} {levelsCount === 1 ? 'Nível' : 'Níveis'}
            </span>
          </div>

          <div style={{ height: 18, width: 1, background: 'var(--border-color)', margin: '0 2px' }} />

          {/* Atalhos Rápidos Revit (QAT) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button
              className="ribbon-qat-btn"
              onClick={onSave}
              title="Salvar Projeto (Ctrl+S)"
            >
              <Save size={14} />
            </button>
            <button
              className="ribbon-qat-btn"
              onClick={() => bimStore.undo()}
              disabled={history.past.length === 0}
              title="Desfazer (Ctrl+Z)"
            >
              <Undo2 size={14} />
            </button>
            <button
              className="ribbon-qat-btn"
              onClick={() => bimStore.redo()}
              disabled={history.future.length === 0}
              title="Refazer (Ctrl+Y)"
            >
              <Redo2 size={14} />
            </button>

            <div style={{ height: 15, width: 1, background: 'var(--border-color)', margin: '0 4px' }} />

            <button
              className={`ribbon-qat-btn ${activeTool === 'dimension' ? 'active' : ''}`}
              onClick={() => activateTool('dimension')}
              title="Cota Alinhada (DI)"
            >
              <Ruler size={14} />
            </button>
            <button
              className={`ribbon-qat-btn ${activeView === '3d' ? 'active' : ''}`}
              onClick={() => bimStore.openViewTab('3d')}
              title="Vista 3D Padrão ({3D})"
            >
              <Box size={14} />
            </button>
            <button
              className={`ribbon-qat-btn ${activeTool === 'section' ? 'active' : ''}`}
              onClick={() => activateTool('section')}
              title="Criar Corte (SC)"
            >
              <Scissors size={14} />
            </button>
            <button
              className={`ribbon-qat-btn ${activeView === 'sheet' ? 'active' : ''}`}
              onClick={() => bimStore.openViewTab('sheet')}
              title="Abrir Prancha de Impressão"
            >
              <FileText size={14} />
            </button>
          </div>
        </div>

        {/* Ações Direitas */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            className="btn-secondary"
            style={{ padding: '4px 10px', fontSize: '12px', borderRadius: 6, gap: 5 }}
            onClick={onExportFravit}
            title="Baixar arquivo .fravit"
          >
            <Download size={13} />
            <span>.fravit</span>
          </button>
          <button
            className="btn-primary"
            style={{ padding: '4px 12px', fontSize: '12px', borderRadius: 6, gap: 5, boxShadow: 'none' }}
            onClick={onSave}
            title="Salvar projeto no banco (Ctrl+S)"
          >
            <Save size={13} />
            <span>Salvar</span>
          </button>
        </div>
      </div>

      {/* Linha 2: Abas da Faixa de Opções (Ribbon Tabs) */}
      <div className="ribbon-tabs-row">
        <div className="ribbon-tabs-list" role="tablist" aria-label="Abas de Ferramentas">
          {tabs.map((tab) => {
            const isTabActive = activeRibbonTab === tab.id;
            const tabClass = isTabActive
              ? isCollapsed
                ? 'ribbon-tab-btn collapsed-active'
                : 'ribbon-tab-btn active'
              : 'ribbon-tab-btn';

            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={isTabActive}
                className={tabClass}
                onClick={() => {
                  setActiveRibbonTab(tab.id);
                  if (isCollapsed) setIsCollapsed(false);
                }}
              >
                <span>{tab.label}</span>
                {tab.badge !== undefined && (
                  <span
                    style={{
                      fontSize: '10px',
                      fontWeight: 700,
                      padding: '0 5px',
                      borderRadius: 999,
                      background: 'rgba(56, 189, 248, 0.2)',
                      color: 'var(--cad-cyan)',
                      lineHeight: '15px',
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Status compacto + botão recolher/expandir Ribbon */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 3 }}>
          {isCollapsed && (
            <span
              style={{
                fontSize: '11px',
                color: 'var(--cad-cyan)',
                background: 'rgba(56, 189, 248, 0.1)',
                border: '1px solid rgba(56, 189, 248, 0.28)',
                borderRadius: 4,
                padding: '1px 7px',
                whiteSpace: 'nowrap',
              }}
            >
              Ferramenta: {TOOL_LABELS[activeTool]}
            </span>
          )}
          <button
            className="ribbon-qat-btn"
            style={{ width: 22, height: 22 }}
            onClick={() => setIsCollapsed((prev) => !prev)}
            title={isCollapsed ? 'Expandir faixa de opções' : 'Recolher faixa de opções'}
            aria-label={isCollapsed ? 'Expandir faixa de opções' : 'Recolher faixa de opções'}
          >
            {isCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
        </div>
      </div>

      {/* Linha 3: Corpo da Faixa de Opções (Ferramentas agrupadas por categoria) */}
      {!isCollapsed && (
        <div className="ribbon-body">
          {/* Botão Modificar fixo à esquerda de TODAS as abas (padrão Revit) */}
          <div className="ribbon-group">
            <div className="ribbon-group-tools">
              <button
                className={`ribbon-tool-btn select-pin ${activeTool === 'select' ? 'active' : ''}`}
                onClick={() => activateTool('select')}
                title="Modificar / Selecionar elementos (Esc)"
              >
                <span className="ribbon-tool-badge">Esc</span>
                <MousePointer size={20} />
                <span className="ribbon-tool-label">Modificar</span>
              </button>
            </div>
            <div className="ribbon-group-label">Selecionar</div>
          </div>

          {/* Grupos da aba selecionada */}
          {activeGroups.map((group) => (
            <div key={group.id} className="ribbon-group">
              <div className="ribbon-group-tools">
                {group.tools.map((tool) => {
                  const isDisabled = Boolean(tool.upcoming || tool.disabled);
                  const classes = [
                    'ribbon-tool-btn',
                    tool.active ? 'active' : '',
                    tool.upcoming ? 'upcoming' : '',
                    tool.danger ? 'danger' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  return (
                    <button
                      key={tool.id}
                      className={classes}
                      disabled={isDisabled}
                      onClick={isDisabled ? undefined : tool.onClick}
                      title={tool.tooltip}
                    >
                      {tool.upcoming ? (
                        <span className="ribbon-soon-pill">Breve</span>
                      ) : tool.shortcut ? (
                        <span className="ribbon-tool-badge">{tool.shortcut}</span>
                      ) : null}
                      {tool.icon}
                      <span className="ribbon-tool-label">{tool.label}</span>
                    </button>
                  );
                })}
              </div>
              <div className="ribbon-group-label">{group.title}</div>
            </div>
          ))}
        </div>
      )}
    </header>
  );
};
