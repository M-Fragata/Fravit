import React, { useState } from 'react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type {
  WallTypeItem,
  DoorTypeItem,
  WindowTypeItem,
  FloorTypeItem,
  RoofTypeItem,
  RoofStyle,
  StairLayout,
  RailingStyle,
  ColumnShape,
  DoorCategory,
  WindowCategory,
  HatchPattern,
  DetailLineStyle,
  SurfaceKind,
  BlockKind,
  ToolType,
  BIMElement,
  WallElement,
  DoorElement,
  WindowElement,
  FloorElement,
  RoofElement,
  ColumnElement,
  BlockElement,
  StairElement,
  RailingElement,
  RoomElement,
  SpotElevationElement,
  TextNoteElement,
  DetailLineElement,
  FilledRegionElement,
  NorthArrowElement,
  SiteBoundaryElement,
  SectionElement,
  ViewportScale,
  ViewportType,
  VisualStyle,
} from '../../cad-core/types';
import {
  VIEW_SCALE_OPTIONS,
  VISUAL_STYLE_OPTIONS,
  VIEW_CATEGORY_OPTIONS,
  resolveViewSettings,
  isCategoryVisibleInView,
  getDefaultAnnotationCropOffsetM,
} from '../../cad-core/geometry/viewDisplay';
import { computePolygonAreaM2 } from '../../cad-core/geometry/urbanMetrics';
import { getVerticalBounds, getLevelAbove } from '../../cad-core/geometry/levelUtils';
import { computeStairGeometry } from '../../cad-core/geometry/stairGeometry';
import { BLOCK_CATALOG, getBlockCatalogItem } from '../../cad-core/geometry/blockLibrary';
import {
  Sliders,
  Copy,
  Trash2,
  Square,
  Minus,
  Check,
  X,
  FlipHorizontal,
  FlipVertical,
  Filter,
} from 'lucide-react';

const CATEGORY_LABELS: Record<string, string> = {
  wall: 'Paredes',
  door: 'Portas',
  window: 'Janelas',
  floor: 'Pisos',
  roof: 'Telhados',
  column: 'Pilares',
  block: 'Blocos / Famílias',
  stair: 'Escadas',
  railing: 'Guarda-corpos',
  room: 'Ambientes',
  roomSeparator: 'Separadores',
  dimension: 'Cotas',
  spotElevation: 'Cotas de Nível',
  textNote: 'Textos / Notas',
  detailLine: 'Linhas de Detalhe',
  filledRegion: 'Hachuras / Regiões',
  northArrow: 'Seta de Norte',
  siteBoundary: 'Terreno / Lote',
  section: 'Cortes',
};

function getCommonNumber<T>(items: T[], getter: (item: T) => number, tol = 0.001): number | '' {
  if (items.length === 0) return '';
  const first = getter(items[0]);
  for (let i = 1; i < items.length; i++) {
    if (Math.abs(getter(items[i]) - first) > tol) return '';
  }
  return first;
}

function getCommonString<T>(items: T[], getter: (item: T) => string | undefined): string {
  if (items.length === 0) return '';
  const first = getter(items[0]) ?? '';
  for (let i = 1; i < items.length; i++) {
    if ((getter(items[i]) ?? '') !== first) return '';
  }
  return first;
}

export const PropertiesPanel: React.FC = () => {
  const {
    activeTool,
    activeView,
    activeSectionId,
    activeElevationDir,
    viewSettings,
    drawMode,
    defaults,
    levels,
    activeLevelId,
    underlayLevelId,
    selectedElementIds,
    elements,
    wallTypes,
    doorTypes,
    windowTypes,
    floorTypes,
    roofTypes,
    stairTypes,
    columnTypes,
    railingTypes,
  } = useBIM();

  // Modal / Gaveta de Criação / Edição de Tipo (Type Properties do Revit)
  const [showEditTypeModal, setShowEditTypeModal] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [newTypeThickness, setNewTypeThickness] = useState('0.15');
  const [newTypeWidth, setNewTypeWidth] = useState('0.80');
  const [newTypeHeight, setNewTypeHeight] = useState('2.10');
  const [newTypeSill, setNewTypeSill] = useState('1.10');
  const [newTypePitch, setNewTypePitch] = useState('10');
  const [newTypeOverhang, setNewTypeOverhang] = useState('0.60');
  const [newTypeMaterial, setNewTypeMaterial] = useState('');

  // Identificação de Todos os Elementos Selecionados (Suporte a Multiseleção e Filtro de Seleção Revit)
  const allElementsList: BIMElement[] = [
    ...elements.walls,
    ...elements.doors,
    ...elements.windows,
    ...elements.floors,
    ...elements.roofs,
    ...elements.columns,
    ...elements.blocks,
    ...elements.stairs,
    ...elements.railings,
    ...elements.rooms,
    ...elements.roomSeparators,
    ...elements.dimensions,
    ...elements.spotElevations,
    ...elements.textNotes,
    ...elements.detailLines,
    ...elements.filledRegions,
    ...elements.northArrows,
    ...(elements.siteBoundaries || []),
    ...elements.sections,
  ];
  const selectedIdSet = new Set(selectedElementIds);
  const selectedElements = allElementsList.filter((el) => selectedIdSet.has(el.id));

  // Agrupamento por categoria para o Filtro de Seleção (Selection Filter)
  const categoryGroups = selectedElements.reduce<Record<string, BIMElement[]>>((acc, el) => {
    if (!acc[el.type]) acc[el.type] = [];
    acc[el.type].push(el);
    return acc;
  }, {});
  const uniqueSelectedTypes = Object.keys(categoryGroups);
  const isMixedSelection = uniqueSelectedTypes.length > 1;
  const sameTypeSelected = !isMixedSelection && selectedElements.length > 0;
  const selectedCategoryIds = sameTypeSelected ? selectedElements.map((el) => el.id) : [];

  // Elemento representativo (quando 1 ou N itens do mesmo tipo estão selecionados)
  const selectedElement = sameTypeSelected ? selectedElements[0] : null;
  const selectedWalls = sameTypeSelected && selectedElement?.type === 'wall' ? (selectedElements as WallElement[]) : [];
  const selectedDoors = sameTypeSelected && selectedElement?.type === 'door' ? (selectedElements as DoorElement[]) : [];
  const selectedWindows = sameTypeSelected && selectedElement?.type === 'window' ? (selectedElements as WindowElement[]) : [];
  const selectedFloors = sameTypeSelected && selectedElement?.type === 'floor' ? (selectedElements as FloorElement[]) : [];
  const selectedRoofs = sameTypeSelected && selectedElement?.type === 'roof' ? (selectedElements as RoofElement[]) : [];
  const selectedColumns = sameTypeSelected && selectedElement?.type === 'column' ? (selectedElements as ColumnElement[]) : [];
  const selectedBlocks = sameTypeSelected && selectedElement?.type === 'block' ? (selectedElements as BlockElement[]) : [];
  const selectedStairs = sameTypeSelected && selectedElement?.type === 'stair' ? (selectedElements as StairElement[]) : [];
  const selectedRailings = sameTypeSelected && selectedElement?.type === 'railing' ? (selectedElements as RailingElement[]) : [];
  const selectedRooms = sameTypeSelected && selectedElement?.type === 'room' ? (selectedElements as RoomElement[]) : [];
  const selectedSpots = sameTypeSelected && selectedElement?.type === 'spotElevation' ? (selectedElements as SpotElevationElement[]) : [];
  const selectedTextNotes = sameTypeSelected && selectedElement?.type === 'textNote' ? (selectedElements as TextNoteElement[]) : [];
  const selectedDetailLines = sameTypeSelected && selectedElement?.type === 'detailLine' ? (selectedElements as DetailLineElement[]) : [];
  const selectedFilledRegions = sameTypeSelected && selectedElement?.type === 'filledRegion' ? (selectedElements as FilledRegionElement[]) : [];
  const selectedNorthArrows = sameTypeSelected && selectedElement?.type === 'northArrow' ? (selectedElements as NorthArrowElement[]) : [];
  const selectedSiteBoundaries = sameTypeSelected && selectedElement?.type === 'siteBoundary' ? (selectedElements as SiteBoundaryElement[]) : [];
  const selectedSections = sameTypeSelected && selectedElement?.type === 'section' ? (selectedElements as SectionElement[]) : [];

  // Categoria ativa (ou do conjunto selecionado do mesmo tipo, ou da ferramenta de desenho ativa)
  const currentCategory: ToolType = selectedElement ? (selectedElement.type as ToolType) : activeTool;

  // Handlers para Abertura do Modal de Tipo
  const handleOpenEditType = () => {
    if (currentCategory === 'wall') {
      const current = wallTypes.find((wt) => Math.abs(wt.thickness - defaults.wall.thickness) < 0.001) || wallTypes[0];
      setNewTypeName(`${current?.name || 'Parede'} (Novo Tipo)`);
      setNewTypeThickness(defaults.wall.thickness.toString());
      setNewTypeHeight(defaults.wall.height.toString());
      setNewTypeMaterial(current?.material || 'Alvenaria');
    } else if (currentCategory === 'door') {
      const current = doorTypes.find((dt) => Math.abs(dt.width - defaults.door.width) < 0.001) || doorTypes[0];
      setNewTypeName(`${current?.name || 'Porta'} (Novo Tipo)`);
      setNewTypeWidth(defaults.door.width.toString());
      setNewTypeHeight(defaults.door.height.toString());
      setNewTypeMaterial(current?.material || 'Madeira');
    } else if (currentCategory === 'window') {
      const current = windowTypes.find((wt) => Math.abs(wt.width - defaults.window.width) < 0.001) || windowTypes[0];
      setNewTypeName(`${current?.name || 'Janela'} (Novo Tipo)`);
      setNewTypeWidth(defaults.window.width.toString());
      setNewTypeHeight(defaults.window.height.toString());
      setNewTypeSill(defaults.window.sillHeight.toString());
      setNewTypeMaterial(current?.material || 'Alumínio e Vidro');
    } else if (currentCategory === 'floor') {
      const current = floorTypes.find((ft) => Math.abs(ft.thickness - (defaults.floor?.thickness || 0.15)) < 0.001) || floorTypes[0];
      setNewTypeName(`${current?.name || 'Piso'} (Novo Tipo)`);
      setNewTypeThickness((defaults.floor?.thickness || 0.15).toString());
      setNewTypeMaterial(current?.material || 'Porcelanato');
    } else if (currentCategory === 'roof') {
      const current = roofTypes[0];
      setNewTypeName(`${current?.name || 'Telhado'} (Novo Tipo)`);
      setNewTypePitch((defaults.roof?.pitch || 10).toString());
      setNewTypeOverhang((defaults.roof?.overhang || 0.6).toString());
      setNewTypeMaterial(current?.material || 'Telha Cerâmica');
    }
    setShowEditTypeModal(true);
  };

  // Salvar Novo Tipo Criado
  const handleSaveNewType = () => {
    if (currentCategory === 'wall') {
      const th = parseFloat(newTypeThickness.replace(',', '.')) || 0.15;
      const h = parseFloat(newTypeHeight.replace(',', '.')) || 2.8;
      const newType: WallTypeItem = {
        id: `wt-${Date.now()}`,
        name: newTypeName || `Alvenaria ${Math.round(th * 100)}cm`,
        thickness: th,
        height: h,
        material: newTypeMaterial || 'Alvenaria',
      };
      bimStore.addWallType(newType);
      bimStore.setWallDefaults(th, h, newType.id);
      if (selectedWalls.length > 0) {
        bimStore.updateElements(selectedCategoryIds, 'wall', { thickness: th, height: h, typeName: newType.name, material: newType.material });
      }
    } else if (currentCategory === 'door') {
      const w = parseFloat(newTypeWidth.replace(',', '.')) || 0.8;
      const h = parseFloat(newTypeHeight.replace(',', '.')) || 2.1;
      const newType: DoorTypeItem = {
        id: `dt-${Date.now()}`,
        name: newTypeName || `Porta ${w.toFixed(2)} x ${h.toFixed(2)}m`,
        width: w,
        height: h,
        category: 'Giro',
        material: newTypeMaterial || 'Madeira',
      };
      bimStore.addDoorType(newType);
      bimStore.setDoorDefaults(w, h, newType.id);
      if (selectedDoors.length > 0) {
        bimStore.updateElements(selectedCategoryIds, 'door', { width: w, height: h, typeName: newType.name });
      }
    } else if (currentCategory === 'window') {
      const w = parseFloat(newTypeWidth.replace(',', '.')) || 1.2;
      const h = parseFloat(newTypeHeight.replace(',', '.')) || 1.0;
      const sill = parseFloat(newTypeSill.replace(',', '.')) || 1.1;
      const newType: WindowTypeItem = {
        id: `wt-${Date.now()}`,
        name: newTypeName || `Janela ${w.toFixed(2)} x ${h.toFixed(2)}m`,
        width: w,
        height: h,
        sillHeight: sill,
        material: newTypeMaterial || 'Alumínio e Vidro',
      };
      bimStore.addWindowType(newType);
      bimStore.setWindowDefaults(w, h, sill, newType.id);
      if (selectedWindows.length > 0) {
        bimStore.updateElements(selectedCategoryIds, 'window', { width: w, height: h, sillHeight: sill, typeName: newType.name });
      }
    } else if (currentCategory === 'floor') {
      const th = parseFloat(newTypeThickness.replace(',', '.')) || 0.15;
      const newType: FloorTypeItem = {
        id: `ft-${Date.now()}`,
        name: newTypeName || `Piso ${Math.round(th * 100)}cm`,
        thickness: th,
        material: newTypeMaterial || 'Cerâmica',
      };
      bimStore.addFloorType(newType);
      bimStore.setFloorDefaults(th, newType.id);
      if (selectedFloors.length > 0) {
        bimStore.updateElements(selectedCategoryIds, 'floor', { thickness: th, typeName: newType.name, material: newType.material });
      }
    } else if (currentCategory === 'roof') {
      const pitch = parseFloat(newTypePitch.replace(',', '.')) || 10;
      const ov = parseFloat(newTypeOverhang.replace(',', '.')) || 0.6;
      const newType: RoofTypeItem = {
        id: `rt-${Date.now()}`,
        name: newTypeName || `Telhado ${pitch}%`,
        pitch,
        overhang: ov,
        material: newTypeMaterial || 'Telha Cerâmica',
      };
      bimStore.addRoofType(newType);
      bimStore.setRoofDefaults(pitch, ov, newType.id);
      if (selectedRoofs.length > 0) {
        bimStore.updateElements(selectedCategoryIds, 'roof', { pitch, overhang: ov, typeName: newType.name });
      }
    }
    setShowEditTypeModal(false);
  };

  return (
    <aside
      style={{
        width: '290px',
        background: 'var(--bg-surface)',
        borderRight: '1px solid var(--border-color)',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 10,
        userSelect: 'none',
      }}
    >
      {/* 1. CABEÇALHO DO PAINEL DE PROPRIEDADES ESTILO AUTODESK REVIT */}
      <div
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid var(--border-color)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'rgba(15, 23, 42, 0.6)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Sliders size={15} style={{ color: 'var(--cad-cyan)' }} />
          <span style={{ fontSize: '13px', fontWeight: 600, letterSpacing: '0.2px' }}>
            Propriedades
          </span>
        </div>
        {selectedElements.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              onClick={() => bimStore.clearSelection()}
              title="Desmarcar seleção (Esc)"
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-dim)',
                cursor: 'pointer',
                padding: '2px',
                borderRadius: '3px',
                display: 'flex',
              }}
            >
              <X size={14} />
            </button>
            <button
              onClick={() => bimStore.removeElements(selectedElements.map((el) => el.id))}
              title="Excluir elemento(s) selecionado(s) (Delete)"
              style={{
                background: 'rgba(239, 68, 68, 0.15)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                color: '#ef4444',
                cursor: 'pointer',
                padding: '2px 5px',
                borderRadius: '3px',
                display: 'flex',
                alignItems: 'center',
                gap: 3,
                fontSize: '11px',
              }}
            >
              <Trash2 size={12} />
              <span>{selectedElements.length > 1 ? `Del (${selectedElements.length})` : 'Del'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Faixa Informativa de Elemento(s) Selecionado(s) vs Ferramenta Ativa */}
      {selectedElements.length > 0 ? (
        <div
          style={{
            padding: '7px 16px',
            background: 'rgba(37, 99, 235, 0.12)',
            borderBottom: '1px solid rgba(37, 99, 235, 0.25)',
            fontSize: '11px',
            color: 'var(--cad-cyan)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>
            {isMixedSelection
              ? `Seleção Múltipla (${selectedElements.length})`
              : selectedElements.length > 1
              ? `${CATEGORY_LABELS[currentCategory] || currentCategory} (${selectedElements.length})`
              : 'Instância Selecionada'}
          </span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: 'var(--text-dim)' }}>
            {selectedElements.length === 1
              ? `ID: ${selectedElements[0].id.slice(-6)}`
              : isMixedSelection
              ? `${uniqueSelectedTypes.length} categorias`
              : 'Edição em lote'}
          </span>
        </div>
      ) : null}

      <div style={{ padding: '14px 16px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* FILTRO DE SELEÇÃO ESTILO REVIT (quando há múltiplos tipos selecionados) */}
        {isMixedSelection ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div
              style={{
                padding: '12px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(15, 23, 42, 0.9)',
                border: '1px solid var(--border-color)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '11px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                <Filter size={13} />
                <span>Filtro de Seleção (Revit)</span>
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-dim)', lineHeight: 1.4 }}>
                Vários tipos de elementos estão selecionados. Clique em uma categoria abaixo para filtrar e editar todas as instâncias em lote:
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {Object.entries(categoryGroups).map(([catType, items]) => (
                  <button
                    key={catType}
                    onClick={() => bimStore.setSelectedElementIds(items.map((it) => it.id))}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderRadius: '4px',
                      background: 'rgba(37, 99, 235, 0.12)',
                      border: '1px solid rgba(56, 189, 248, 0.25)',
                      color: 'var(--text-main)',
                      cursor: 'pointer',
                      fontSize: '12px',
                      fontWeight: 500,
                      textAlign: 'left',
                    }}
                  >
                    <span>{CATEGORY_LABELS[catType] || catType}</span>
                    <span
                      style={{
                        background: 'rgba(56, 189, 248, 0.2)',
                        color: 'var(--cad-cyan)',
                        padding: '1px 7px',
                        borderRadius: '10px',
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        fontWeight: 700,
                      }}
                    >
                      {items.length}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
        <>
        {/* 2. TYPE SELECTOR (SELETOR DE TIPO / FAMÍLIA EM DROPDOWN ESTILO REVIT) */}
        {(currentCategory === 'wall' ||
          currentCategory === 'door' ||
          currentCategory === 'window' ||
          currentCategory === 'floor' ||
          currentCategory === 'roof' ||
          currentCategory === 'column' ||
          currentCategory === 'stair' ||
          currentCategory === 'railing') && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(15, 23, 42, 0.9)',
              border: '1px solid var(--border-color)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: '10px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
                Seletor de Tipo (Família)
              </span>
              <button
                onClick={handleOpenEditType}
                title="Editar parâmetros de tipo ou criar novo"
                style={{
                  background: 'rgba(56, 189, 248, 0.1)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  color: 'var(--cad-cyan)',
                  cursor: 'pointer',
                  padding: '2px 6px',
                  borderRadius: '3px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: '11px',
                  fontWeight: 500,
                }}
              >
                <Copy size={11} />
                <span>Editar Tipo</span>
              </button>
            </div>

            {/* Select de Parede */}
            {currentCategory === 'wall' && (() => {
              const commonWallTh = selectedWalls.length > 0 ? getCommonNumber(selectedWalls, (w) => w.thickness) : defaults.wall.thickness;
              const matchedWallTypeId =
                commonWallTh === ''
                  ? ''
                  : wallTypes.find((wt) => Math.abs(wt.thickness - commonWallTh) < 0.001)?.id || wallTypes[0].id;
              return (
                <select
                  value={matchedWallTypeId}
                  onChange={(e) => {
                    const wt = wallTypes.find((t) => t.id === e.target.value);
                    if (wt) {
                      bimStore.setWallDefaults(wt.thickness, wt.height, wt.id);
                      if (selectedWalls.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'wall', {
                          thickness: wt.thickness,
                          height: wt.height,
                          typeName: wt.name,
                          material: wt.material,
                        });
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    background: 'var(--bg-main)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-main)',
                    fontSize: '11px',
                    padding: '6px 8px',
                    borderRadius: '4px',
                  }}
                >
                  {matchedWallTypeId === '' && <option value="">— &lt;Varia&gt; —</option>}
                  {wallTypes.map((wt) => (
                    <option key={wt.id} value={wt.id}>
                      {wt.name} ({Math.round(wt.thickness * 100)}cm)
                    </option>
                  ))}
                </select>
              );
            })()}

            {/* Select de Porta */}
            {currentCategory === 'door' && (() => {
              const commonDoorW = selectedDoors.length > 0 ? getCommonNumber(selectedDoors, (d) => d.width) : defaults.door.width;
              const matchedDoorTypeId =
                commonDoorW === ''
                  ? ''
                  : doorTypes.find((dt) => Math.abs(dt.width - commonDoorW) < 0.001)?.id || doorTypes[0].id;
              return (
                <select
                  value={matchedDoorTypeId}
                  onChange={(e) => {
                    const dt = doorTypes.find((t) => t.id === e.target.value);
                    if (dt) {
                      bimStore.setDoorDefaults(dt.width, dt.height, dt.id, dt.category);
                      if (selectedDoors.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'door', {
                          width: dt.width,
                          height: dt.height,
                          category: dt.category,
                          typeName: dt.name,
                        });
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    background: 'var(--bg-main)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-main)',
                    fontSize: '11px',
                    padding: '6px 8px',
                    borderRadius: '4px',
                  }}
                >
                  {matchedDoorTypeId === '' && <option value="">— &lt;Varia&gt; —</option>}
                  {doorTypes.map((dt) => (
                    <option key={dt.id} value={dt.id}>
                      {dt.name}
                    </option>
                  ))}
                </select>
              );
            })()}

            {/* Select de Janela */}
            {currentCategory === 'window' && (() => {
              const commonWinW = selectedWindows.length > 0 ? getCommonNumber(selectedWindows, (w) => w.width) : defaults.window.width;
              const matchedWinTypeId =
                commonWinW === ''
                  ? ''
                  : windowTypes.find((wt) => Math.abs(wt.width - commonWinW) < 0.001)?.id || windowTypes[0].id;
              return (
                <select
                  value={matchedWinTypeId}
                  onChange={(e) => {
                    const wt = windowTypes.find((t) => t.id === e.target.value);
                    if (wt) {
                      bimStore.setWindowDefaults(wt.width, wt.height, wt.sillHeight, wt.id, wt.category);
                      if (selectedWindows.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'window', {
                          width: wt.width,
                          height: wt.height,
                          sillHeight: wt.sillHeight,
                          category: wt.category,
                          typeName: wt.name,
                        });
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    background: 'var(--bg-main)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-main)',
                    fontSize: '11px',
                    padding: '6px 8px',
                    borderRadius: '4px',
                  }}
                >
                  {matchedWinTypeId === '' && <option value="">— &lt;Varia&gt; —</option>}
                  {windowTypes.map((wt) => (
                    <option key={wt.id} value={wt.id}>
                      {wt.name}
                    </option>
                  ))}
                </select>
              );
            })()}

            {/* Select de Piso */}
            {currentCategory === 'floor' && (() => {
              const commonFloorTh = selectedFloors.length > 0 ? getCommonNumber(selectedFloors, (f) => f.thickness) : (defaults.floor?.thickness || 0.15);
              const matchedFloorTypeId =
                commonFloorTh === ''
                  ? ''
                  : floorTypes.find((ft) => Math.abs(ft.thickness - commonFloorTh) < 0.001)?.id || floorTypes[0].id;
              return (
                <select
                  value={matchedFloorTypeId}
                  onChange={(e) => {
                    const ft = floorTypes.find((t) => t.id === e.target.value);
                    if (ft) {
                      bimStore.setFloorDefaults(ft.thickness, ft.id);
                      if (selectedFloors.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'floor', {
                          thickness: ft.thickness,
                          typeName: ft.name,
                          material: ft.material,
                        });
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    background: 'var(--bg-main)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-main)',
                    fontSize: '11px',
                    padding: '6px 8px',
                    borderRadius: '4px',
                  }}
                >
                  {matchedFloorTypeId === '' && <option value="">— &lt;Varia&gt; —</option>}
                  {floorTypes.map((ft) => (
                    <option key={ft.id} value={ft.id}>
                      {ft.name}
                    </option>
                  ))}
                </select>
              );
            })()}

            {/* Select de Telhado */}
            {currentCategory === 'roof' && (() => {
              const commonRoofPitch = selectedRoofs.length > 0 ? getCommonNumber(selectedRoofs, (r) => r.pitch, 0.1) : (defaults.roof?.pitch ?? 30);
              const matchedRoofTypeId =
                commonRoofPitch === ''
                  ? ''
                  : roofTypes.find((rt) => rt.id === defaults.roof?.typeId)?.id ||
                    roofTypes.find((rt) => Math.abs(rt.pitch - commonRoofPitch) < 0.1)?.id ||
                    roofTypes[0].id;
              return (
                <select
                  value={matchedRoofTypeId}
                  onChange={(e) => {
                    const rt = roofTypes.find((t) => t.id === e.target.value);
                    if (rt) {
                      bimStore.setRoofDefaults(rt.pitch, rt.overhang, rt.id, { roofStyle: rt.roofStyle });
                      if (selectedRoofs.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'roof', {
                          pitch: rt.pitch,
                          overhang: rt.overhang,
                          roofStyle: rt.roofStyle,
                          typeName: rt.name,
                          material: rt.material,
                        });
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    background: 'var(--bg-main)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-main)',
                    fontSize: '11px',
                    padding: '6px 8px',
                    borderRadius: '4px',
                  }}
                >
                  {matchedRoofTypeId === '' && <option value="">— &lt;Varia&gt; —</option>}
                  {roofTypes.map((rt) => (
                    <option key={rt.id} value={rt.id}>
                      {rt.name}
                    </option>
                  ))}
                </select>
              );
            })()}

            {/* Select de Pilar */}
            {currentCategory === 'column' && (
              <select
                value={defaults.column.typeId || columnTypes[0]?.id}
                onChange={(e) => {
                  const ct = columnTypes.find((c) => c.id === e.target.value);
                  if (ct) {
                    bimStore.setColumnDefaults({
                      shape: ct.shape,
                      width: ct.width,
                      depth: ct.depth,
                      typeId: ct.id,
                    });
                    if (selectedColumns.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'column', {
                        shape: ct.shape,
                        width: ct.width,
                        depth: ct.depth,
                        typeName: ct.name,
                        material: ct.material,
                      });
                    }
                  }
                }}
                style={{
                  width: '100%',
                  background: 'var(--bg-main)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-main)',
                  fontSize: '11px',
                  padding: '6px 8px',
                  borderRadius: '4px',
                }}
              >
                {columnTypes.map((ct) => (
                  <option key={ct.id} value={ct.id}>
                    {ct.name}
                  </option>
                ))}
              </select>
            )}

            {/* Select de Escada */}
            {currentCategory === 'stair' && (
              <select
                value={defaults.stair.typeId || stairTypes[0]?.id}
                onChange={(e) => {
                  const st = stairTypes.find((t) => t.id === e.target.value);
                  if (st) {
                    bimStore.setStairDefaults({
                      width: st.width,
                      riserHeight: st.riserHeight,
                      treadDepth: st.treadDepth,
                      typeId: st.id,
                    });
                    if (selectedStairs.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'stair', {
                        width: st.width,
                        riserHeight: st.riserHeight,
                        treadDepth: st.treadDepth,
                        typeName: st.name,
                        material: st.material,
                      });
                    }
                  }
                }}
                style={{
                  width: '100%',
                  background: 'var(--bg-main)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-main)',
                  fontSize: '11px',
                  padding: '6px 8px',
                  borderRadius: '4px',
                }}
              >
                {stairTypes.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </select>
            )}

            {/* Select de Guarda-Corpo / Mureta */}
            {currentCategory === 'railing' && (
              <select
                value={defaults.railing.typeId || railingTypes[0]?.id}
                onChange={(e) => {
                  const rt = railingTypes.find((t) => t.id === e.target.value);
                  if (rt) {
                    bimStore.setRailingDefaults({
                      height: rt.height,
                      style: rt.style,
                      postSpacing: rt.postSpacing,
                      thickness: rt.thickness,
                      typeId: rt.id,
                    });
                    if (selectedRailings.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'railing', {
                        height: rt.height,
                        style: rt.style,
                        postSpacing: rt.postSpacing,
                        thickness: rt.thickness,
                        typeName: rt.name,
                        material: rt.material,
                      });
                    }
                  }
                }}
                style={{
                  width: '100%',
                  background: 'var(--bg-main)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-main)',
                  fontSize: '11px',
                  padding: '6px 8px',
                  borderRadius: '4px',
                }}
              >
                {railingTypes.map((rt) => (
                  <option key={rt.id} value={rt.id}>
                    {rt.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* 3. MODOS DE DESENHO ESTILO REVIT (DRAW TOOLS: LINHA VS RETÂNGULO) */}
        {(currentCategory === 'wall' ||
          currentCategory === 'floor' ||
          currentCategory === 'roof' ||
          currentCategory === 'filledRegion' ||
          currentCategory === 'siteBoundary' ||
          currentCategory === 'roomSeparator') && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(255, 255, 255, 0.02)',
              border: '1px solid var(--border-color)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase' }}>
              Modo de Desenho (Draw Tools)
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => bimStore.setDrawMode('line')}
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: '4px',
                  background: drawMode === 'line' ? 'rgba(37, 99, 235, 0.2)' : 'var(--bg-main)',
                  border: `1px solid ${drawMode === 'line' ? 'var(--cad-blue)' : 'var(--border-color)'}`,
                  color: drawMode === 'line' ? 'var(--cad-cyan)' : 'var(--text-dim)',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: drawMode === 'line' ? 600 : 400,
                }}
              >
                <Minus size={14} />
                <span>Linha</span>
              </button>
              <button
                onClick={() => bimStore.setDrawMode('rectangle')}
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: '4px',
                  background: drawMode === 'rectangle' ? 'rgba(37, 99, 235, 0.2)' : 'var(--bg-main)',
                  border: `1px solid ${drawMode === 'rectangle' ? 'var(--cad-blue)' : 'var(--border-color)'}`,
                  color: drawMode === 'rectangle' ? 'var(--cad-cyan)' : 'var(--text-dim)',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: drawMode === 'rectangle' ? 600 : 400,
                }}
              >
                <Square size={13} />
                <span>Retângulo</span>
              </button>
            </div>
            <div style={{ fontSize: '10px', color: 'var(--text-dim)', lineHeight: 1.4 }}>
              {drawMode === 'rectangle'
                ? currentCategory === 'wall'
                  ? 'Clique em 2 cantos diagonais opostos para erguer 4 paredes conectadas instantaneamente.'
                  : currentCategory === 'roomSeparator'
                  ? 'Clique em 2 cantos para criar um recinto fechado com 4 separadores automáticos.'
                  : 'Clique em 2 cantos para delimitar o retângulo em 2 cliques.'
                : 'Clique vértice por vértice para traçar livremente segmento a segmento.'}
            </div>
          </div>
        )}

        {/* 4. SEÇÃO DE RESTRIÇÕES (CONSTRAINTS - PADRÃO REVIT) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Restrições (Constraints)
          </div>

          <div>
            <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
              Nível Base (Base Constraint)
            </label>
            <select
              value={sameTypeSelected ? getCommonString(selectedElements, (el) => el.levelId) : activeLevelId}
              onChange={(e) => {
                const newLvl = e.target.value;
                if (!newLvl) return;
                bimStore.setActiveLevelId(newLvl);
                if (sameTypeSelected) {
                  bimStore.updateElements(selectedCategoryIds, currentCategory, { levelId: newLvl });
                }
              }}
              style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
            >
              {sameTypeSelected && getCommonString(selectedElements, (el) => el.levelId) === '' && (
                <option value="">— &lt;Varia&gt; —</option>
              )}
              {levels.map((lvl) => (
                <option key={lvl.id} value={lvl.id}>
                  {lvl.name} (+{lvl.elevation.toFixed(2)}m)
                </option>
              ))}
            </select>
          </div>

          {/* ============================================================== */}
          {/* PROPRIEDADES DA VISTA ATIVA (ESTILO AUTODESK REVIT)            */}
          {/* ============================================================== */}
          {currentCategory === 'select' && activeView !== 'sheet' && (() => {
            const viewType: ViewportType =
              activeView === 'plan' ||
              activeView === 'section' ||
              activeView === 'elevation' ||
              activeView === 'sitePlan' ||
              activeView === '3d'
                ? activeView
                : 'plan';
            const viewTargetId =
              viewType === 'plan'
                ? activeLevelId
                : viewType === 'section'
                  ? activeSectionId || elements.sections[0]?.id
                  : viewType === 'elevation'
                    ? activeElevationDir
                    : undefined;
            const viewCfg = resolveViewSettings(viewSettings, viewType, viewTargetId);
            const is2DView = viewType !== '3d';
            const activeLvl = levels.find((l) => l.id === activeLevelId);
            const activeSec = elements.sections.find((s) => s.id === viewTargetId);
            const elevNames: Record<string, string> = {
              south: 'Frontal (Sul)',
              north: 'Posterior (Norte)',
              east: 'Lateral Dir. (Leste)',
              west: 'Lateral Esq. (Oeste)',
            };
            const defaultViewTitle =
              viewType === 'plan'
                ? `Planta Baixa — ${activeLvl?.name || '1º Pavimento'}`
                : viewType === 'section'
                  ? activeSec?.name || 'Corte'
                  : viewType === 'elevation'
                    ? `Fachada ${elevNames[activeElevationDir] || activeElevationDir}`
                    : viewType === 'sitePlan'
                      ? 'Situação e Cobertura'
                      : 'Vista 3D';
            const applicableCategories = VIEW_CATEGORY_OPTIONS.filter((c) => c.views.includes(viewType));
            const hiddenCatCount = applicableCategories.filter((c) => !isCategoryVisibleInView(viewCfg, c.key)).length;
            const cropW = viewCfg.cropBox ? (viewCfg.cropBox.maxX - viewCfg.cropBox.minX).toFixed(2) : null;
            const cropH = viewCfg.cropBox ? (viewCfg.cropBox.maxY - viewCfg.cropBox.minY).toFixed(2) : null;

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {/* 1. GRÁFICOS (ESCALA + ESTILO VISUAL) */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(15, 23, 42, 0.45)',
                    border: '1px solid var(--border-color)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                    Gráficos — {defaultViewTitle}
                  </div>

                  {is2DView && (
                    <div>
                      <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                        Escala da Vista
                      </label>
                      <select
                        value={viewCfg.scale}
                        onChange={(e) => bimStore.setViewScale(viewType, viewTargetId, e.target.value as ViewportScale)}
                        style={{ width: '100%', fontSize: '11px', padding: '5px 8px', fontFamily: 'var(--font-mono)' }}
                      >
                        {VIEW_SCALE_OPTIONS.map((sc) => (
                          <option key={sc} value={sc}>
                            Escala {sc}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Estilo Visual
                    </label>
                    <select
                      value={viewCfg.visualStyle}
                      onChange={(e) => bimStore.setViewVisualStyle(viewType, viewTargetId, e.target.value as VisualStyle)}
                      style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                    >
                      {VISUAL_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 2. SUBJACÊNCIA (UNDERLAY — SOMENTE EM PLANTA BAIXA) */}
                {viewType === 'plan' && (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'rgba(56, 189, 248, 0.05)',
                      border: '1px solid rgba(56, 189, 248, 0.22)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <label style={{ fontSize: '11px', color: 'var(--cad-cyan)', fontWeight: 600 }}>
                      Subjacência (Underlay — Piso Inferior)
                    </label>
                    <select
                      value={underlayLevelId}
                      onChange={(e) => bimStore.setUnderlayLevelId(e.target.value)}
                      style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                    >
                      <option value="auto">Automático (Pavimento Abaixo)</option>
                      <option value="none">Nenhum (Ocultar outros pisos)</option>
                      {levels
                        .filter((l) => l.id !== activeLevelId)
                        .map((lvl) => (
                          <option key={lvl.id} value={lvl.id}>
                            Referência: {lvl.name} (+{lvl.elevation.toFixed(2)}m)
                          </option>
                        ))}
                    </select>
                    <span style={{ fontSize: '10px', color: 'var(--text-dim)', lineHeight: 1.35 }}>
                      Exibe o pavimento de referência em cinza translúcido como guia ao desenhar pavimentos superiores.
                    </span>
                  </div>
                )}

                {/* 3. EXTENSÕES — REGIÃO DE RECORTE (CROP REGION ESTILO REVIT) */}
                {is2DView && (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'rgba(2, 132, 199, 0.07)',
                      border: `1px solid ${viewCfg.cropEnabled || viewCfg.cropVisible ? 'rgba(56, 189, 248, 0.5)' : 'var(--border-color)'}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--cad-cyan)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                        Extensões (Recorte)
                      </span>
                      {cropW && cropH && (viewCfg.cropEnabled || viewCfg.cropVisible) && (
                        <span style={{ fontSize: '10px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                          {cropW}×{cropH}m
                        </span>
                      )}
                    </div>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: '11px', color: 'var(--text-main)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(viewCfg.cropEnabled)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          const box = viewCfg.cropBox || bimStore.computeNaturalViewCropBox(viewType, viewTargetId);
                          bimStore.updateViewSettings(viewType, viewTargetId, {
                            cropEnabled: checked,
                            cropBox: box,
                            cropVisible: checked ? (viewCfg.cropVisible ?? true) : viewCfg.cropVisible,
                          });
                        }}
                      />
                      <span>Recortar vista (reflete na Folha/PDF)</span>
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: '11px', color: 'var(--text-main)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(viewCfg.cropVisible)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          const box = viewCfg.cropBox || bimStore.computeNaturalViewCropBox(viewType, viewTargetId);
                          bimStore.updateViewSettings(
                            viewType,
                            viewTargetId,
                            {
                              cropVisible: checked,
                              cropBox: box,
                            },
                            false
                          );
                        }}
                      />
                      <span>Região de recorte visível (4 alças)</span>
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: '11px', color: 'var(--text-main)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(viewCfg.annotationCrop)}
                        disabled={!viewCfg.cropEnabled && !viewCfg.cropVisible}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          bimStore.updateViewSettings(viewType, viewTargetId, {
                            annotationCrop: checked,
                            annotationCropOffsetM:
                              viewCfg.annotationCropOffsetM ?? getDefaultAnnotationCropOffsetM(viewCfg.scale),
                          });
                        }}
                      />
                      <span style={{ opacity: !viewCfg.cropEnabled && !viewCfg.cropVisible ? 0.55 : 1 }}>
                        Recorte de anotação (margem p/ cotas)
                      </span>
                    </label>

                    {viewCfg.annotationCrop && (viewCfg.cropEnabled || viewCfg.cropVisible) && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingLeft: 20 }}>
                        <span style={{ fontSize: '10px', color: 'var(--text-dim)' }}>Margem cotas (m):</span>
                        <input
                          type="number"
                          step="0.25"
                          min="0.2"
                          max="8"
                          value={viewCfg.annotationCropOffsetM ?? getDefaultAnnotationCropOffsetM(viewCfg.scale)}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            if (isNaN(v) || v < 0.1) return;
                            bimStore.updateViewSettings(viewType, viewTargetId, { annotationCropOffsetM: v });
                          }}
                          style={{ width: 68, fontSize: '11px', fontFamily: 'var(--font-mono)', padding: '2px 6px' }}
                        />
                      </div>
                    )}

                    {(viewCfg.cropEnabled || viewCfg.cropVisible) && (
                      <button
                        type="button"
                        onClick={() => bimStore.resetViewCropBox(viewType, viewTargetId)}
                        style={{
                          marginTop: 2,
                          padding: '5px 8px',
                          fontSize: '10.5px',
                          fontWeight: 600,
                          borderRadius: 5,
                          border: '1px solid rgba(56, 189, 248, 0.35)',
                          background: 'rgba(56, 189, 248, 0.1)',
                          color: '#7dd3fc',
                          cursor: 'pointer',
                        }}
                      >
                        Ajustar Recorte ao Projeto
                      </button>
                    )}

                    <span style={{ fontSize: '10px', color: 'var(--text-dim)', lineHeight: 1.35 }}>
                      Arraste as 4 alças azuis na vista para escolher exatamente qual parte do projeto aparece na Folha e no PDF.
                    </span>
                  </div>
                )}

                {/* 4. VISIBILIDADE POR CATEGORIA (VG / VV — ESPECÍFICA DESTA VISTA) */}
                {applicableCategories.length > 0 && (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'rgba(15, 23, 42, 0.45)',
                      border: '1px solid var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                        Visibilidade (VG)
                      </span>
                      {hiddenCatCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const resetCats: Record<string, boolean> = {};
                            applicableCategories.forEach((c) => {
                              resetCats[c.key] = true;
                            });
                            bimStore.updateViewSettings(viewType, viewTargetId, { categoryVisibility: resetCats }, false);
                          }}
                          style={{
                            fontSize: '10px',
                            color: '#38bdf8',
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          Mostrar todas
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px 8px' }}>
                      {applicableCategories.map((cat) => {
                        const checked = isCategoryVisibleInView(viewCfg, cat.key);
                        return (
                          <label
                            key={cat.key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 5,
                              fontSize: '10.5px',
                              color: checked ? 'var(--text-main)' : 'var(--text-dim)',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                bimStore.toggleViewCategoryVisibility(viewType, viewTargetId, cat.key, e.target.checked)
                              }
                            />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {cat.label}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 5. DADOS DE IDENTIDADE — TÍTULO NA FOLHA */}
                {is2DView && (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'rgba(15, 23, 42, 0.45)',
                      border: '1px solid var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <span style={{ fontSize: '10.5px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                      Dados de Identidade
                    </span>
                    <div>
                      <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                        Título na Folha (opcional)
                      </label>
                      <input
                        type="text"
                        placeholder={defaultViewTitle.toUpperCase()}
                        value={viewCfg.titleOnSheet || ''}
                        onChange={(e) =>
                          bimStore.updateViewSettings(
                            viewType,
                            viewTargetId,
                            { titleOnSheet: e.target.value },
                            false
                          )
                        }
                        style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Restrições Verticais Reais (Base Offset + Top Constraint + Top Offset) para Parede e Pilar */}
          {(currentCategory === 'wall' || currentCategory === 'column') && (() => {
            const isWall = currentCategory === 'wall';
            const selItems: Array<WallElement | ColumnElement> = isWall ? selectedWalls : selectedColumns;
            const defBaseOffset = isWall ? (defaults.wall.baseOffset ?? 0) : (defaults.column.baseOffset ?? 0);
            const defTopLevel = isWall ? (defaults.wall.topLevelId ?? '') : (defaults.column.topLevelId ?? '');
            const defTopOffset = isWall ? (defaults.wall.topOffset ?? 0) : (defaults.column.topOffset ?? 0);

            const curBaseOffset = selItems.length > 0 ? getCommonNumber(selItems, (el) => el.baseOffset ?? 0) : defBaseOffset;
            const curTopLevel = selItems.length > 0 ? getCommonString(selItems, (el) => el.topLevelId ?? '') : defTopLevel;
            const curTopOffset = selItems.length > 0 ? getCommonNumber(selItems, (el) => el.topOffset ?? 0) : defTopOffset;
            const refLevelId = selItems.length > 0 ? selItems[0].levelId : activeLevelId;
            const refLvl = levels.find((l) => l.id === refLevelId);
            const upperLevels = levels.filter((l) => l.elevation > (refLvl?.elevation ?? -Infinity) + 0.01);

            return (
              <>
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Deslocamento de Base (Base Offset, m)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    placeholder="<Varia>"
                    value={curBaseOffset}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val)) return;
                      if (isWall) {
                        bimStore.setWallDefaults(defaults.wall.thickness, defaults.wall.height, undefined, { baseOffset: val });
                        if (selectedWalls.length > 0) bimStore.updateElements(selectedCategoryIds, 'wall', { baseOffset: val });
                      } else {
                        bimStore.setColumnDefaults({ baseOffset: val });
                        if (selectedColumns.length > 0) bimStore.updateElements(selectedCategoryIds, 'column', { baseOffset: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                  <span style={{ fontSize: '10px', color: 'var(--text-dim)', marginTop: 2, display: 'block' }}>
                    Aceita valores negativos (ex: -0.90m p/ muros em desnível).
                  </span>
                </div>

                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Restrição Superior (Top Constraint)
                  </label>
                  <select
                    value={curTopLevel}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      if (isWall) {
                        bimStore.setWallDefaults(defaults.wall.thickness, defaults.wall.height, undefined, { topLevelId: val });
                        if (selectedWalls.length > 0) bimStore.updateElements(selectedCategoryIds, 'wall', { topLevelId: val });
                      } else {
                        bimStore.setColumnDefaults({ topLevelId: val });
                        if (selectedColumns.length > 0) bimStore.updateElements(selectedCategoryIds, 'column', { topLevelId: val });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                  >
                    <option value="">Não Conectada (Altura Livre)</option>
                    {upperLevels.map((ul) => (
                      <option key={ul.id} value={ul.id}>
                        Até o nível: {ul.name} (+{ul.elevation.toFixed(2)}m)
                      </option>
                    ))}
                  </select>
                </div>

                {curTopLevel && (
                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Deslocamento Superior (Top Offset, m)
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      placeholder="<Varia>"
                      value={curTopOffset}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (isNaN(val)) return;
                        if (isWall) {
                          bimStore.setWallDefaults(defaults.wall.thickness, defaults.wall.height, undefined, { topOffset: val });
                          if (selectedWalls.length > 0) bimStore.updateElements(selectedCategoryIds, 'wall', { topOffset: val });
                        } else {
                          bimStore.setColumnDefaults({ topOffset: val });
                          if (selectedColumns.length > 0) bimStore.updateElements(selectedCategoryIds, 'column', { topOffset: val });
                        }
                      }}
                      style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                    />
                  </div>
                )}
              </>
            );
          })()}
        </div>

        {/* 5. SEÇÃO DE DIMENSÕES (DIMENSIONS - PADRÃO REVIT) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Dimensões Paramétricas
          </div>

          {/* Dimensões da Parede */}
          {currentCategory === 'wall' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Espessura da Parede (m)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.05"
                  max="1.00"
                  placeholder="<Varia>"
                  value={selectedWalls.length > 0 ? getCommonNumber(selectedWalls, (w) => w.thickness) : defaults.wall.thickness}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val) || val < 0.05) return;
                    bimStore.setWallDefaults(val, defaults.wall.height);
                    if (selectedWalls.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'wall', { thickness: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
              </div>

              {(() => {
                const isConnected =
                  selectedWalls.length > 0
                    ? selectedWalls.every((w) => Boolean(w.topLevelId))
                    : Boolean(defaults.wall.topLevelId);
                const computedH =
                  selectedWalls.length > 0
                    ? getVerticalBounds(selectedWalls[0], levels).height
                    : getVerticalBounds(
                        {
                          levelId: activeLevelId,
                          height: defaults.wall.height,
                          baseOffset: defaults.wall.baseOffset,
                          topLevelId: defaults.wall.topLevelId,
                          topOffset: defaults.wall.topOffset,
                        },
                        levels
                      ).height;

                return (
                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      {isConnected ? 'Altura Calculada (Conectada, m)' : 'Altura Desconectada (m)'}
                    </label>
                    <input
                      type="number"
                      step="0.10"
                      min="0.2"
                      max="15.0"
                      disabled={isConnected}
                      placeholder="<Varia>"
                      value={
                        isConnected
                          ? Number(computedH.toFixed(2))
                          : selectedWalls.length > 0
                            ? getCommonNumber(selectedWalls, (w) => w.height)
                            : defaults.wall.height
                      }
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (isNaN(val) || val < 0.2) return;
                        bimStore.setWallDefaults(defaults.wall.thickness, val);
                        if (selectedWalls.length > 0) {
                          bimStore.updateElements(selectedCategoryIds, 'wall', { height: val });
                        }
                      }}
                      style={{
                        width: '100%',
                        fontFamily: 'var(--font-mono)',
                        fontSize: '11px',
                        opacity: isConnected ? 0.65 : 1,
                      }}
                    />
                  </div>
                );
              })()}

              {selectedWalls.length > 0 && (
                <div style={{ padding: '6px 8px', background: 'rgba(255,255,255,0.02)', borderRadius: '3px', fontSize: '11px' }}>
                  <span style={{ color: 'var(--text-dim)' }}>
                    {selectedWalls.length > 1 ? `Comprimento Total (${selectedWalls.length}): ` : 'Comprimento Linear: '}
                  </span>
                  <strong style={{ color: 'var(--cad-cyan)', fontFamily: 'var(--font-mono)' }}>
                    {selectedWalls
                      .reduce((acc, w) => acc + Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y), 0)
                      .toFixed(2)}{' '}
                    m
                  </strong>
                </div>
              )}
            </>
          )}

          {/* Dimensões da Porta */}
          {currentCategory === 'door' && (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Largura (m)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    placeholder="<Varia>"
                    value={selectedDoors.length > 0 ? getCommonNumber(selectedDoors, (d) => d.width) : defaults.door.width}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.3) return;
                      bimStore.setDoorDefaults(val, defaults.door.height);
                      if (selectedDoors.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'door', { width: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Altura (m)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    placeholder="<Varia>"
                    value={selectedDoors.length > 0 ? getCommonNumber(selectedDoors, (d) => d.height) : defaults.door.height}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.5) return;
                      bimStore.setDoorDefaults(defaults.door.width, val);
                      if (selectedDoors.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'door', { height: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
              </div>

              {/* Botões de Inversão da Porta (Revit Flip Facing / Flip Hand) */}
              {selectedDoors.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                  <span style={{ fontSize: '10px', color: 'var(--text-dim)' }}>Controle de Abertura:</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      onClick={() =>
                        bimStore.updateElements(selectedCategoryIds, 'door', {
                          flipFacing: !selectedDoors[0].flipFacing,
                        })
                      }
                      style={{
                        flex: 1,
                        background: 'var(--bg-main)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-main)',
                        padding: '5px 8px',
                        borderRadius: '3px',
                        cursor: 'pointer',
                        fontSize: '11px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                      }}
                      title="Inverter lado interno / externo da folha"
                    >
                      <FlipVertical size={12} />
                      <span>Inverter Lado</span>
                    </button>
                    <button
                      onClick={() =>
                        bimStore.updateElements(selectedCategoryIds, 'door', {
                          flipHand: !selectedDoors[0].flipHand,
                        })
                      }
                      style={{
                        flex: 1,
                        background: 'var(--bg-main)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-main)',
                        padding: '5px 8px',
                        borderRadius: '3px',
                        cursor: 'pointer',
                        fontSize: '11px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                      }}
                      title="Inverter mão direita / esquerda de giro"
                    >
                      <FlipHorizontal size={12} />
                      <span>Inverter Mão</span>
                    </button>
                  </div>
                  <div style={{ fontSize: '10px', color: 'var(--cad-cyan)' }}>
                    Atalho: pressione <strong>[Espaço]</strong> para alternar as 4 posições.
                  </div>
                </div>
              )}

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Tipo de Abertura da Porta
                </label>
                <select
                  value={selectedDoors.length > 0 ? getCommonString(selectedDoors, (d) => d.category || 'Giro') : (defaults.door.category || 'Giro')}
                  onChange={(e) => {
                    const cat = e.target.value as DoorCategory;
                    if (!cat) return;
                    bimStore.setDoorDefaults(defaults.door.width, defaults.door.height, undefined, cat);
                    if (selectedDoors.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'door', { category: cat });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="Giro">Porta de Giro (1 Folha)</option>
                  <option value="Dupla">Porta / Portão Folha Dupla</option>
                  <option value="Correr">Porta de Correr (2 Folhas)</option>
                  <option value="Pivotante">Porta Pivotante</option>
                  <option value="VaoLivre">Vão Livre (Abertura s/ Folha)</option>
                </select>
              </div>

              {selectedDoors.length > 0 && (
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Código da Tag (ex: P1, P2)
                  </label>
                  <input
                    type="text"
                    placeholder="Opcional (ex: P1)"
                    value={getCommonString(selectedDoors, (d) => d.tagCode || '')}
                    onChange={(e) =>
                      bimStore.updateElements(selectedCategoryIds, 'door', { tagCode: e.target.value })
                    }
                    style={{ width: '100%', fontSize: '11px', fontFamily: 'var(--font-mono)' }}
                  />
                </div>
              )}
            </>
          )}

          {/* Dimensões da Janela */}
          {currentCategory === 'window' && (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Largura (m)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    placeholder="<Varia>"
                    value={selectedWindows.length > 0 ? getCommonNumber(selectedWindows, (w) => w.width) : defaults.window.width}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.3) return;
                      bimStore.setWindowDefaults(val, defaults.window.height, defaults.window.sillHeight);
                      if (selectedWindows.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'window', { width: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Altura (m)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    placeholder="<Varia>"
                    value={selectedWindows.length > 0 ? getCommonNumber(selectedWindows, (w) => w.height) : defaults.window.height}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.2) return;
                      bimStore.setWindowDefaults(defaults.window.width, val, defaults.window.sillHeight);
                      if (selectedWindows.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'window', { height: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Altura do Peitoril (m)
                </label>
                <input
                  type="number"
                  step="0.05"
                  placeholder="<Varia>"
                  value={selectedWindows.length > 0 ? getCommonNumber(selectedWindows, (w) => w.sillHeight) : defaults.window.sillHeight}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val) || val < 0) return;
                    bimStore.setWindowDefaults(defaults.window.width, defaults.window.height, val);
                    if (selectedWindows.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'window', { sillHeight: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Tipo de Janela
                </label>
                <select
                  value={selectedWindows.length > 0 ? getCommonString(selectedWindows, (w) => w.category || 'Correr') : (defaults.window.category || 'Correr')}
                  onChange={(e) => {
                    const cat = e.target.value as WindowCategory;
                    if (!cat) return;
                    bimStore.setWindowDefaults(defaults.window.width, defaults.window.height, defaults.window.sillHeight, undefined, cat);
                    if (selectedWindows.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'window', { category: cat });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="Correr">Janela de Correr</option>
                  <option value="Basculante">Basculante / Maxim-ar</option>
                  <option value="Fixo">Vidro Fixo / Panorâmica</option>
                </select>
              </div>

              {selectedWindows.length > 0 && (
                <>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      fontSize: '11px',
                      color: 'var(--text-main)',
                      cursor: 'pointer',
                      padding: '4px 2px',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedWindows.every((w) => w.showSillInTag === true)}
                      onChange={(e) =>
                        bimStore.updateElements(selectedCategoryIds, 'window', {
                          showSillInTag: e.target.checked,
                        })
                      }
                    />
                    <span>Exibir Peitoril na Tag (ex: {selectedWindows[0].sillHeight.toFixed(2)})</span>
                  </label>

                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Código da Tag (ex: J1, J2)
                    </label>
                    <input
                      type="text"
                      placeholder="Opcional (ex: J1)"
                      value={getCommonString(selectedWindows, (w) => w.tagCode || '')}
                      onChange={(e) =>
                        bimStore.updateElements(selectedCategoryIds, 'window', { tagCode: e.target.value })
                      }
                      style={{ width: '100%', fontSize: '11px', fontFamily: 'var(--font-mono)' }}
                    />
                  </div>
                </>
              )}
            </>
          )}

          {/* Dimensões do Piso */}
          {currentCategory === 'floor' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Espessura da Laje (m)
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="<Varia>"
                  value={selectedFloors.length > 0 ? getCommonNumber(selectedFloors, (f) => f.thickness) : defaults.floor?.thickness || 0.15}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val) || val < 0.02) return;
                    bimStore.setFloorDefaults(val);
                    if (selectedFloors.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'floor', { thickness: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Deslocamento de Elevação (m)
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="<Varia>"
                  value={selectedFloors.length > 0 ? getCommonNumber(selectedFloors, (f) => f.elevationOffset || 0) : 0}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val)) return;
                    if (selectedFloors.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'floor', { elevationOffset: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
                <span style={{ fontSize: '10px', color: 'var(--text-dim)', marginTop: 2, display: 'block' }}>
                  Ex: -0.05m para desnível de área molhada (banheiro / varanda).
                </span>
              </div>

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Hachura / Paginação de Piso
                </label>
                <select
                  value={selectedFloors.length > 0 ? getCommonString(selectedFloors, (f) => f.hatchPattern || 'none') : (defaults.floor.hatchPattern || 'none')}
                  onChange={(e) => {
                    const pat = e.target.value as HatchPattern;
                    if (!pat) return;
                    bimStore.setFloorDefaults(defaults.floor.thickness, undefined, { hatchPattern: pat });
                    if (selectedFloors.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'floor', { hatchPattern: pat });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="none">Nenhuma (Liso)</option>
                  <option value="ceramic45">Cerâmica 45° (Áreas Molhadas)</option>
                  <option value="ceramic90">Cerâmica 90° (Grade Reta)</option>
                  <option value="grass">Grama / Área Permeável</option>
                  <option value="concrete">Concreto / Cimentado</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Classificação Urbanística (Quadro de Áreas)
                </label>
                <select
                  value={
                    selectedFloors.length > 0
                      ? getCommonString(selectedFloors, (f) => f.surfaceKind || (f.hatchPattern === 'grass' ? 'permeable' : 'indoor'))
                      : (defaults.floor.surfaceKind || 'indoor')
                  }
                  onChange={(e) => {
                    const sk = e.target.value as SurfaceKind;
                    if (!sk) return;
                    if (selectedFloors.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'floor', { surfaceKind: sk });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="indoor">Área Construída / Interna</option>
                  <option value="paved">Área Pavimentada (Externa)</option>
                  <option value="permeable">Área Permeável (Grama / Solo)</option>
                </select>
              </div>
            </>
          )}

          {/* Dimensões do Telhado (1, 2, 4 Águas, Plano, Beiral, Direção e Altura de Base) */}
          {currentCategory === 'roof' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Tipo de Caimento (Águas)
                </label>
                <select
                  value={
                    selectedRoofs.length > 0
                      ? getCommonString(selectedRoofs, (r) => r.roofStyle || (r.pitch <= 3 ? 'flat' : 'hip'))
                      : (defaults.roof?.roofStyle || 'hip')
                  }
                  onChange={(e) => {
                    const style = e.target.value as RoofStyle;
                    if (!style) return;
                    bimStore.setRoofDefaults(defaults.roof.pitch, defaults.roof.overhang, undefined, { roofStyle: style });
                    if (selectedRoofs.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'roof', { roofStyle: style });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  {selectedRoofs.length > 0 &&
                    getCommonString(selectedRoofs, (r) => r.roofStyle || (r.pitch <= 3 ? 'flat' : 'hip')) === '' && (
                      <option value="">— &lt;Varia&gt; —</option>
                    )}
                  <option value="hip">4 Águas (Quatro Águas c/ Cumeeira)</option>
                  <option value="gable">2 Águas (Duas Águas c/ Oitão)</option>
                  <option value="shed">1 Água (Meia-Água)</option>
                  <option value="flat">Laje Plana / Impermeabilizada</option>
                </select>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Inclinação (%)
                  </label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="100"
                    placeholder="<Varia>"
                    value={selectedRoofs.length > 0 ? getCommonNumber(selectedRoofs, (r) => r.pitch, 0.1) : defaults.roof?.pitch ?? 30}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0) return;
                      bimStore.setRoofDefaults(val, defaults.roof?.overhang ?? 0.6);
                      if (selectedRoofs.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'roof', { pitch: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Beiral (m)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    placeholder="<Varia>"
                    value={selectedRoofs.length > 0 ? getCommonNumber(selectedRoofs, (r) => r.overhang) : defaults.roof?.overhang ?? 0.6}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0) return;
                      bimStore.setRoofDefaults(defaults.roof?.pitch ?? 30, val);
                      if (selectedRoofs.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'roof', { overhang: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  {(() => {
                    const effStyle =
                      selectedRoofs.length > 0
                        ? getCommonString(selectedRoofs, (r) => r.roofStyle || (r.pitch <= 3 ? 'flat' : 'hip'))
                        : defaults.roof?.roofStyle || 'hip';
                    return effStyle === 'shed'
                      ? 'Direção da Queda (1 Água)'
                      : effStyle === 'gable'
                        ? 'Orientação da Cumeeira (2 Águas)'
                        : 'Orientação do Caimento / Cumeeira';
                  })()}
                </label>
                {(() => {
                  const effStyle =
                    selectedRoofs.length > 0
                      ? getCommonString(selectedRoofs, (r) => r.roofStyle || (r.pitch <= 3 ? 'flat' : 'hip'))
                      : defaults.roof?.roofStyle || 'hip';
                  const curDeg =
                    selectedRoofs.length > 0
                      ? getCommonNumber(selectedRoofs, (r) => r.slopeDirectionDeg ?? 0, 0.5)
                      : defaults.roof?.slopeDirectionDeg ?? 0;
                  const dirOptions =
                    effStyle === 'shed'
                      ? [
                          { deg: 0, label: '← Oeste', title: 'Água cai para a Esquerda (-X / 0°)' },
                          { deg: 90, label: '↓ Sul', title: 'Água cai para Baixo (-Y / 90°)' },
                          { deg: 180, label: '→ Leste', title: 'Água cai para a Direita (+X / 180°)' },
                          { deg: 270, label: '↑ Norte', title: 'Água cai para Cima (+Y / 270°)' },
                        ]
                      : effStyle === 'gable'
                        ? [
                            { deg: 0, label: '↕ N–S', title: 'Cumeeira Vertical Norte-Sul (0°)' },
                            { deg: 90, label: '↔ L–O', title: 'Cumeeira Horizontal Leste-Oeste (90°)' },
                            { deg: 45, label: '⤢ 45°', title: 'Cumeeira Diagonal 45°' },
                            { deg: 135, label: '⤡ 135°', title: 'Cumeeira Diagonal 135°' },
                          ]
                        : [
                            { deg: 0, label: '0°', title: 'Orientação padrão 0°' },
                            { deg: 90, label: '90°', title: 'Orientação 90°' },
                            { deg: 180, label: '180°', title: 'Orientação 180°' },
                            { deg: 270, label: '270°', title: 'Orientação 270°' },
                          ];
                  return (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                        {dirOptions.map((opt) => {
                          const isAct = curDeg === opt.deg;
                          return (
                            <button
                              key={opt.deg}
                              title={opt.title}
                              onClick={() => {
                                bimStore.setRoofDefaults(defaults.roof.pitch, defaults.roof.overhang, undefined, {
                                  slopeDirectionDeg: opt.deg,
                                });
                                if (selectedRoofs.length > 0) {
                                  bimStore.updateElements(selectedCategoryIds, 'roof', { slopeDirectionDeg: opt.deg });
                                }
                              }}
                              style={{
                                padding: '5px 2px',
                                fontSize: '10.5px',
                                fontWeight: isAct ? 700 : 500,
                                borderRadius: '4px',
                                background: isAct ? 'rgba(37, 99, 235, 0.25)' : 'var(--bg-main)',
                                border: `1px solid ${isAct ? 'var(--cad-blue)' : 'var(--border-color)'}`,
                                color: isAct ? 'var(--cad-cyan)' : 'var(--text-muted)',
                                cursor: 'pointer',
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                      <div style={{ fontSize: '10px', color: 'var(--text-dim)', marginTop: 4 }}>
                        Atalho: pressione <strong>[Espaço]</strong> com o telhado selecionado para girar 90°.
                      </div>
                    </>
                  );
                })()}
              </div>

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Altura de Base no Nível (m)
                </label>
                <input
                  type="number"
                  step="0.10"
                  placeholder="Pé-direito do nível"
                  value={
                    selectedRoofs.length > 0
                      ? getCommonNumber(
                          selectedRoofs,
                          (r) => r.baseOffset ?? (levels.find((l) => l.id === r.levelId)?.height || 2.8)
                        )
                      : (defaults.roof?.baseOffset ?? (levels.find((l) => l.id === activeLevelId)?.height || 2.8))
                  }
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val)) return;
                    bimStore.setRoofDefaults(defaults.roof.pitch, defaults.roof.overhang, undefined, { baseOffset: val });
                    if (selectedRoofs.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'roof', { baseOffset: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
              </div>
            </>
          )}

          {/* Propriedades do Terreno / Lote */}
          {currentCategory === 'siteBoundary' && (
            <>
              {selectedSiteBoundaries.length > 0 && (
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 4,
                    background: 'rgba(16, 185, 129, 0.12)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    fontSize: 11,
                    fontWeight: 700,
                    color: '#34d399',
                  }}
                >
                  Área do Terreno: {computePolygonAreaM2(selectedSiteBoundaries[0].polygon).toFixed(2)} m²
                </div>
              )}
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Nome da Rua / Logradouro
                </label>
                <input
                  type="text"
                  value={
                    selectedSiteBoundaries.length > 0
                      ? getCommonString(selectedSiteBoundaries, (s) => s.streetName || '')
                      : defaults.siteBoundary.streetName
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    bimStore.setSiteBoundaryDefaults({ streetName: val });
                    if (selectedSiteBoundaries.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { streetName: val });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Lado da Testada (Rua)
                </label>
                <select
                  value={
                    selectedSiteBoundaries.length > 0
                      ? getCommonString(selectedSiteBoundaries, (s) => s.streetSide || 'top')
                      : defaults.siteBoundary.streetSide
                  }
                  onChange={(e) => {
                    const val = e.target.value as 'top' | 'bottom' | 'left' | 'right';
                    bimStore.setSiteBoundaryDefaults({ streetSide: val });
                    if (selectedSiteBoundaries.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { streetSide: val });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="top">Superior (Norte / +Y)</option>
                  <option value="bottom">Inferior (Sul / -Y)</option>
                  <option value="left">Esquerda (Oeste / -X)</option>
                  <option value="right">Direita (Leste / +X)</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <div>
                  <label style={{ fontSize: '10px', color: 'var(--text-dim)', display: 'block', marginBottom: 3 }}>
                    Lote Vizinho Esq.
                  </label>
                  <input
                    type="text"
                    value={
                      selectedSiteBoundaries.length > 0
                        ? getCommonString(selectedSiteBoundaries, (s) => s.leftNeighbor || '')
                        : defaults.siteBoundary.leftNeighbor
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      bimStore.setSiteBoundaryDefaults({ leftNeighbor: val });
                      if (selectedSiteBoundaries.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { leftNeighbor: val });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '10px', color: 'var(--text-dim)', display: 'block', marginBottom: 3 }}>
                    Lote Vizinho Dir.
                  </label>
                  <input
                    type="text"
                    value={
                      selectedSiteBoundaries.length > 0
                        ? getCommonString(selectedSiteBoundaries, (s) => s.rightNeighbor || '')
                        : defaults.siteBoundary.rightNeighbor
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      bimStore.setSiteBoundaryDefaults({ rightNeighbor: val });
                      if (selectedSiteBoundaries.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { rightNeighbor: val });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
              </div>
            </>
          )}

          {/* Dimensões do Pilar (Column) */}
          {currentCategory === 'column' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Seção Transversal
                </label>
                <select
                  value={selectedColumns.length > 0 ? getCommonString(selectedColumns, (c) => c.shape) : defaults.column.shape}
                  onChange={(e) => {
                    const shape = e.target.value as ColumnShape;
                    if (!shape) return;
                    bimStore.setColumnDefaults({ shape });
                    if (selectedColumns.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'column', { shape });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="rectangular">Retangular / Quadrado</option>
                  <option value="circular">Circular (Ø)</option>
                </select>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    {(selectedColumns[0]?.shape || defaults.column.shape) === 'circular' ? 'Diâmetro (m)' : 'Largura X (m)'}
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    min="0.10"
                    placeholder="<Varia>"
                    value={selectedColumns.length > 0 ? getCommonNumber(selectedColumns, (c) => c.width) : defaults.column.width}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.08) return;
                      const isCirc = (selectedColumns[0]?.shape || defaults.column.shape) === 'circular';
                      bimStore.setColumnDefaults(isCirc ? { width: val, depth: val } : { width: val });
                      if (selectedColumns.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'column', isCirc ? { width: val, depth: val } : { width: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
                {(selectedColumns[0]?.shape || defaults.column.shape) !== 'circular' && (
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Profundidade Y (m)
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      min="0.10"
                      placeholder="<Varia>"
                      value={selectedColumns.length > 0 ? getCommonNumber(selectedColumns, (c) => c.depth) : defaults.column.depth}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (isNaN(val) || val < 0.08) return;
                        bimStore.setColumnDefaults({ depth: val });
                        if (selectedColumns.length > 0) {
                          bimStore.updateElements(selectedCategoryIds, 'column', { depth: val });
                        }
                      }}
                      style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                    />
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Altura (m)
                  </label>
                  <input
                    type="number"
                    step="0.10"
                    min="0.3"
                    disabled={selectedColumns.length > 0 ? selectedColumns.every((c) => Boolean(c.topLevelId)) : Boolean(defaults.column.topLevelId)}
                    placeholder="<Varia>"
                    value={selectedColumns.length > 0 ? getCommonNumber(selectedColumns, (c) => getVerticalBounds(c, levels).height) : defaults.column.height}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.2) return;
                      bimStore.setColumnDefaults({ height: val });
                      if (selectedColumns.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'column', { height: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Rotação (°)
                  </label>
                  <input
                    type="number"
                    step="15"
                    placeholder="<Varia>"
                    value={selectedColumns.length > 0 ? getCommonNumber(selectedColumns, (c) => c.rotation || 0, 0.5) : 0}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val)) return;
                      if (selectedColumns.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'column', { rotation: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
              </div>
            </>
          )}

          {/* Dimensões da Escada (Reta, L, U + Desnível Real + Corrimão) */}
          {currentCategory === 'stair' && (() => {
            const curLayout =
              selectedStairs.length > 0
                ? getCommonString(selectedStairs, (s) => s.layout || 'straight')
                : defaults.stair.layout;
            const curTurn =
              selectedStairs.length > 0
                ? getCommonString(selectedStairs, (s) => s.turnDirection || 'right')
                : defaults.stair.turnDirection;
            const curWidth =
              selectedStairs.length > 0 ? getCommonNumber(selectedStairs, (s) => s.width) : defaults.stair.width;
            const defaultRise =
              getLevelAbove(levels, selectedStairs[0]?.levelId || activeLevelId)?.elevation !== undefined
                ? (getLevelAbove(levels, selectedStairs[0]?.levelId || activeLevelId)!.elevation -
                    (levels.find((l) => l.id === (selectedStairs[0]?.levelId || activeLevelId))?.elevation || 0))
                : (levels.find((l) => l.id === activeLevelId)?.height || 2.8);
            const curRise =
              selectedStairs.length > 0
                ? getCommonNumber(selectedStairs, (s) => s.totalRise ?? defaultRise)
                : (defaults.stair.totalRise ?? defaultRise);
            const curHasRail =
              selectedStairs.length > 0
                ? selectedStairs.every((s) => s.hasRailing !== false)
                : defaults.stair.hasRailing;
            const sampleGeom =
              selectedStairs.length > 0 ? computeStairGeometry(selectedStairs[0], levels) : null;

            return (
              <>
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Formato da Escada
                  </label>
                  <select
                    value={curLayout}
                    onChange={(e) => {
                      const layout = e.target.value as StairLayout;
                      if (!layout) return;
                      bimStore.setStairDefaults({ layout });
                      if (selectedStairs.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'stair', { layout });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                  >
                    <option value="straight">Lance Reto Único</option>
                    <option value="l-shaped">Em L com Patamar</option>
                    <option value="u-shaped">Em U com Patamar Duplo</option>
                  </select>
                </div>

                {(curLayout === 'l-shaped' || curLayout === 'u-shaped') && (
                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Sentido da Curva (Atalho: Espaço)
                    </label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {(['left', 'right'] as const).map((dir) => (
                        <button
                          key={dir}
                          onClick={() => {
                            bimStore.setStairDefaults({ turnDirection: dir });
                            if (selectedStairs.length > 0) {
                              bimStore.updateElements(selectedCategoryIds, 'stair', { turnDirection: dir });
                            }
                          }}
                          style={{
                            flex: 1,
                            padding: '5px 8px',
                            fontSize: '11px',
                            borderRadius: '4px',
                            background: curTurn === dir ? 'rgba(37, 99, 235, 0.25)' : 'var(--bg-main)',
                            border: `1px solid ${curTurn === dir ? 'var(--cad-blue)' : 'var(--border-color)'}`,
                            color: curTurn === dir ? 'var(--cad-cyan)' : 'var(--text-muted)',
                          }}
                        >
                          {dir === 'left' ? 'Esquerda' : 'Direita'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Largura (m)
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      min="0.60"
                      placeholder="<Varia>"
                      value={curWidth}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (isNaN(val) || val < 0.5) return;
                        bimStore.setStairDefaults({ width: val });
                        if (selectedStairs.length > 0) {
                          bimStore.updateElements(selectedCategoryIds, 'stair', { width: val });
                        }
                      }}
                      style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Desnível Total (m)
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      min="0.20"
                      placeholder="<Varia>"
                      value={curRise === '' ? '' : Number(curRise.toFixed(2))}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (isNaN(val) || val < 0.2) return;
                        bimStore.setStairDefaults({ totalRise: val });
                        if (selectedStairs.length > 0) {
                          bimStore.updateElements(selectedCategoryIds, 'stair', { totalRise: val, topLevelId: null });
                        }
                      }}
                      style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                    />
                  </div>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '11px', color: 'var(--text-main)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={curHasRail}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      bimStore.setStairDefaults({ hasRailing: checked });
                      if (selectedStairs.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'stair', { hasRailing: checked });
                      }
                    }}
                  />
                  <span>Incluir guarda-corpo / corrimão 3D</span>
                </label>

                {sampleGeom && (
                  <div style={{ padding: '7px 10px', background: 'rgba(56, 189, 248, 0.08)', borderRadius: '4px', border: '1px solid rgba(56, 189, 248, 0.2)', fontSize: '11px', fontFamily: 'var(--font-mono)' }}>
                    <div style={{ color: 'var(--cad-cyan)', fontWeight: 700 }}>
                      {sampleGeom.stepsCount} degraus • H={sampleGeom.totalRise.toFixed(2)}m
                    </div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '10px', marginTop: 2 }}>
                      Espelho {(sampleGeom.actualRiser * 100).toFixed(1)}cm • Piso {(sampleGeom.treadDepth * 100).toFixed(1)}cm
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          {/* Dimensões do Guarda-Corpo / Mureta (Railing) */}
          {currentCategory === 'railing' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Estilo Construtivo
                </label>
                <select
                  value={selectedRailings.length > 0 ? getCommonString(selectedRailings, (r) => r.style) : defaults.railing.style}
                  onChange={(e) => {
                    const style = e.target.value as RailingStyle;
                    if (!style) return;
                    const defaultThick = style === 'parapet' ? 0.12 : 0.05;
                    bimStore.setRailingDefaults({ style, thickness: defaultThick });
                    if (selectedRailings.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'railing', { style, thickness: defaultThick });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="parapet">Mureta / Parapeito Alvenaria</option>
                  <option value="glass">Vidro Temperado + Inox</option>
                  <option value="bars">Gradil Metálico (Barras)</option>
                </select>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Altura (m)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    min="0.40"
                    max="2.50"
                    placeholder="<Varia>"
                    value={selectedRailings.length > 0 ? getCommonNumber(selectedRailings, (r) => r.height) : defaults.railing.height}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.3) return;
                      bimStore.setRailingDefaults({ height: val });
                      if (selectedRailings.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'railing', { height: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Espessura (m)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.03"
                    max="0.40"
                    placeholder="<Varia>"
                    value={selectedRailings.length > 0 ? getCommonNumber(selectedRailings, (r) => r.thickness || 0.05) : defaults.railing.thickness}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0.02) return;
                      bimStore.setRailingDefaults({ thickness: val });
                      if (selectedRailings.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'railing', { thickness: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
              </div>
            </>
          )}

          {/* Dimensões do Ambiente (Room) */}
          {currentCategory === 'room' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Nome do Ambiente
                </label>
                <select
                  value={selectedRooms.length > 0 ? getCommonString(selectedRooms, (rm) => rm.name) : 'Sala de Estar'}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    if (selectedRooms.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'room', { name: val });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  {selectedRooms.length > 0 && getCommonString(selectedRooms, (rm) => rm.name) === '' && (
                    <option value="">— &lt;Varia&gt; —</option>
                  )}
                  {[
                    'Sala de Estar',
                    'Sala de Jantar',
                    'Cozinha',
                    'Dormitório 01',
                    'Dormitório 02',
                    'Suíte Master',
                    'Banheiro Social',
                    'Lavabo',
                    'Área de Serviço',
                    'Varanda Gourmet',
                    'Escritório / Home Office',
                    'Garagem',
                    'Circulação / Hall',
                  ].map((nom) => (
                    <option key={nom} value={nom}>
                      {nom}
                    </option>
                  ))}
                </select>
              </div>

              {selectedRooms.length > 0 && (
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Nome Customizado
                  </label>
                  <input
                    type="text"
                    placeholder="<Varia>"
                    value={getCommonString(selectedRooms, (rm) => rm.name)}
                    onChange={(e) =>
                      bimStore.updateElements(selectedCategoryIds, 'room', { name: e.target.value })
                    }
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
              )}

              {selectedRooms.length > 0 && (
                <div style={{ padding: '8px 10px', background: 'rgba(34, 197, 94, 0.08)', borderRadius: '4px', border: '1px solid rgba(34, 197, 94, 0.2)' }}>
                  <div style={{ fontSize: '10px', color: '#22c55e', fontWeight: 600, textTransform: 'uppercase' }}>
                    {selectedRooms.length > 1 ? `Área Útil Total (${selectedRooms.length})` : 'Área Útil Computada'}
                  </div>
                  <div style={{ fontSize: '16px', fontWeight: 700, color: '#22c55e', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                    {selectedRooms.reduce((acc, rm) => acc + rm.areaM2, 0).toFixed(2)} m²
                  </div>
                </div>
              )}

              {selectedRooms.some((rm) => rm.labelOffset && (Math.abs(rm.labelOffset.x) > 0.005 || Math.abs(rm.labelOffset.y) > 0.005)) && (
                <button
                  type="button"
                  onClick={() => bimStore.updateElements(selectedCategoryIds, 'room', { labelOffset: undefined })}
                  style={{
                    width: '100%',
                    padding: '6px 10px',
                    fontSize: '11px',
                    fontWeight: 600,
                    background: 'rgba(56, 189, 248, 0.12)',
                    color: '#38bdf8',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    borderRadius: 5,
                    cursor: 'pointer',
                  }}
                >
                  Centralizar texto do ambiente
                </button>
              )}
            </>
          )}

          {/* Dimensões da Cota Alinhada */}
          {currentCategory === 'dimension' && (
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Estilo Normativo: <strong>ABNT NBR 6492</strong><br />
              Cota associativa paramétrica (acompanha paredes automaticamente).
            </div>
          )}

          {/* Propriedades do Bloco / Família 2D/3D */}
          {currentCategory === 'block' && (() => {
            const activeKind =
              selectedBlocks.length > 0 ? selectedBlocks[0].blockType : defaults.block.blockType;
            const groups = ['Áreas Molhadas', 'Mobiliário', 'Instalações / Prefeitura'] as const;
            return (
              <>
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Biblioteca de Blocos / Famílias
                  </label>
                  <select
                    value={activeKind}
                    onChange={(e) => {
                      const kind = e.target.value as BlockKind;
                      const cat = getBlockCatalogItem(kind);
                      bimStore.setBlockDefaults({ blockType: kind });
                      if (selectedBlocks.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'block', {
                          blockType: kind,
                          width: cat.width,
                          depth: cat.depth,
                          height: cat.height,
                          label: cat.shortTag,
                        });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px', padding: '6px 8px' }}
                  >
                    {groups.map((grp) => (
                      <optgroup key={grp} label={grp}>
                        {BLOCK_CATALOG.filter((b) => b.group === grp).map((b) => (
                          <option key={b.kind} value={b.kind}>
                            {b.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Rotação (°)
                    </label>
                    <input
                      type="number"
                      step="45"
                      value={selectedBlocks.length > 0 ? getCommonNumber(selectedBlocks, (b) => b.rotation || 0, 0.5) : defaults.block.rotation}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (isNaN(val)) return;
                        bimStore.setBlockDefaults({ rotation: val });
                        if (selectedBlocks.length > 0) {
                          bimStore.updateElements(selectedCategoryIds, 'block', { rotation: val });
                        }
                      }}
                      style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Elevação Base (m)
                    </label>
                    <input
                      type="number"
                      step="0.10"
                      value={selectedBlocks.length > 0 ? getCommonNumber(selectedBlocks, (b) => b.elevationOffset || 0) : (getBlockCatalogItem(activeKind).defaultElevationOffset ?? 0)}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (isNaN(val)) return;
                        if (selectedBlocks.length > 0) {
                          bimStore.updateElements(selectedCategoryIds, 'block', { elevationOffset: val });
                        }
                      }}
                      style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                    />
                  </div>
                </div>

                {selectedBlocks.length > 0 && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                        Largura (m)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        value={getCommonNumber(selectedBlocks, (b) => b.width)}
                        onChange={(e) => {
                          const val = parseFloat(e.target.value);
                          if (isNaN(val) || val < 0.1) return;
                          bimStore.updateElements(selectedCategoryIds, 'block', { width: val });
                        }}
                        style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                        Profund. (m)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        value={getCommonNumber(selectedBlocks, (b) => b.depth)}
                        onChange={(e) => {
                          const val = parseFloat(e.target.value);
                          if (isNaN(val) || val < 0.1) return;
                          bimStore.updateElements(selectedCategoryIds, 'block', { depth: val });
                        }}
                        style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                      />
                    </div>
                  </div>
                )}

                <div style={{ fontSize: '10px', color: 'var(--cad-cyan)' }}>
                  Pressione <strong>[Espaço]</strong> para girar 90° antes de inserir.
                </div>
              </>
            );
          })()}

          {/* Propriedades da Cota de Nível (Spot Elevation NBR) */}
          {currentCategory === 'spotElevation' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Valor da Cota de Nível (m)
                </label>
                <input
                  type="number"
                  step="0.05"
                  placeholder="<Varia>"
                  value={selectedSpots.length > 0 ? getCommonNumber(selectedSpots, (s) => s.elevation) : (levels.find((l) => l.id === activeLevelId)?.elevation ?? 0)}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val)) return;
                    if (selectedSpots.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'spotElevation', { elevation: val, autoCompute: false });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
                <span style={{ fontSize: '10px', color: 'var(--text-dim)', marginTop: 2, display: 'block' }}>
                  Ao clicar sobre um piso, lê automaticamente a elevação real (ex: -0.05, +2.80).
                </span>
              </div>
              {selectedSpots.length > 0 && (
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Legenda Opcional
                  </label>
                  <input
                    type="text"
                    placeholder="Ex: Piso Acabado"
                    value={getCommonString(selectedSpots, (s) => s.label || '')}
                    onChange={(e) =>
                      bimStore.updateElements(selectedCategoryIds, 'spotElevation', { label: e.target.value })
                    }
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
              )}
            </>
          )}

          {/* Propriedades do Texto / Nota 2D */}
          {currentCategory === 'textNote' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Conteúdo do Texto
                </label>
                <textarea
                  rows={3}
                  value={selectedTextNotes.length > 0 ? getCommonString(selectedTextNotes, (t) => t.text) : defaults.textNote.text}
                  onChange={(e) => {
                    bimStore.setTextNoteDefaults({ text: e.target.value });
                    if (selectedTextNotes.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'textNote', { text: e.target.value });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '6px 8px', resize: 'vertical' }}
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Fonte (px)
                  </label>
                  <input
                    type="number"
                    min="8"
                    max="36"
                    value={selectedTextNotes.length > 0 ? getCommonNumber(selectedTextNotes, (t) => t.fontSize) : defaults.textNote.fontSize}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 6) return;
                      bimStore.setTextNoteDefaults({ fontSize: val });
                      if (selectedTextNotes.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'textNote', { fontSize: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Rotação (°)
                  </label>
                  <input
                    type="number"
                    step="15"
                    value={selectedTextNotes.length > 0 ? getCommonNumber(selectedTextNotes, (t) => t.rotation || 0, 0.5) : 0}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val)) return;
                      if (selectedTextNotes.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'textNote', { rotation: val });
                      }
                    }}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                  />
                </div>
              </div>
            </>
          )}

          {/* Propriedades da Linha de Detalhe 2D */}
          {currentCategory === 'detailLine' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Estilo do Traço
                </label>
                <select
                  value={selectedDetailLines.length > 0 ? getCommonString(selectedDetailLines, (d) => d.lineStyle) : defaults.detailLine.lineStyle}
                  onChange={(e) => {
                    const lineStyle = e.target.value as DetailLineStyle;
                    if (!lineStyle) return;
                    bimStore.setDetailLineDefaults({ lineStyle });
                    if (selectedDetailLines.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'detailLine', { lineStyle });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="solid">Contínua (Projeção / Divisa)</option>
                  <option value="dashed">Tracejada (Projeção Beiral / Acima)</option>
                  <option value="dashdot">Traço-Ponto (Eixo)</option>
                </select>
              </div>
            </>
          )}

          {/* Propriedades da Região Preenchida / Hachura 2D */}
          {currentCategory === 'filledRegion' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Padrão de Hachura
                </label>
                <select
                  value={selectedFilledRegions.length > 0 ? getCommonString(selectedFilledRegions, (f) => f.pattern) : defaults.filledRegion.pattern}
                  onChange={(e) => {
                    const pattern = e.target.value as HatchPattern;
                    if (!pattern) return;
                    const color = pattern === 'grass' ? '#22c55e' : pattern === 'concrete' ? '#94a3b8' : '#38bdf8';
                    bimStore.setFilledRegionDefaults({ pattern, color });
                    if (selectedFilledRegions.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'filledRegion', { pattern, color });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="ceramic45">Cerâmica 45° (Banheiro / Cozinha)</option>
                  <option value="ceramic90">Cerâmica 90° (Grade Reta)</option>
                  <option value="diagonal">Diagonal 45° (Corte / Alvenaria)</option>
                  <option value="grass">Grama / Área Permeável</option>
                  <option value="concrete">Concreto / Pavimentado</option>
                  <option value="solid">Preenchimento Sólido</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Espaçamento / Módulo (m)
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="0.15"
                  max="2.00"
                  value={selectedFilledRegions.length > 0 ? getCommonNumber(selectedFilledRegions, (f) => f.spacing) : defaults.filledRegion.spacing}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val) || val < 0.15) return;
                    bimStore.setFilledRegionDefaults({ spacing: val });
                    if (selectedFilledRegions.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'filledRegion', { spacing: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Classificação no Quadro de Áreas
                </label>
                <select
                  value={
                    selectedFilledRegions.length > 0
                      ? getCommonString(selectedFilledRegions, (f) => f.surfaceKind || (f.pattern === 'grass' ? 'permeable' : 'indoor'))
                      : (defaults.filledRegion.surfaceKind || 'indoor')
                  }
                  onChange={(e) => {
                    const sk = e.target.value as SurfaceKind;
                    if (!sk) return;
                    if (selectedFilledRegions.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'filledRegion', { surfaceKind: sk });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="indoor">Apenas Hachura / Interna</option>
                  <option value="paved">Área Pavimentada</option>
                  <option value="permeable">Área Permeável (Grama / Solo)</option>
                </select>
              </div>
            </>
          )}

          {/* Propriedades do Terreno / Lote */}
          {currentCategory === 'siteBoundary' && (
            <>
              {selectedSiteBoundaries.length > 0 && (
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 4,
                    background: 'rgba(16, 185, 129, 0.12)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    fontSize: 11,
                    fontWeight: 700,
                    color: '#34d399',
                  }}
                >
                  Área do Terreno: {computePolygonAreaM2(selectedSiteBoundaries[0].polygon).toFixed(2)} m²
                </div>
              )}
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Nome da Rua / Logradouro
                </label>
                <input
                  type="text"
                  value={
                    selectedSiteBoundaries.length > 0
                      ? getCommonString(selectedSiteBoundaries, (s) => s.streetName || '')
                      : defaults.siteBoundary.streetName
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    bimStore.setSiteBoundaryDefaults({ streetName: val });
                    if (selectedSiteBoundaries.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { streetName: val });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Lado da Testada (Rua)
                </label>
                <select
                  value={
                    selectedSiteBoundaries.length > 0
                      ? getCommonString(selectedSiteBoundaries, (s) => s.streetSide || 'top')
                      : defaults.siteBoundary.streetSide
                  }
                  onChange={(e) => {
                    const val = e.target.value as 'top' | 'bottom' | 'left' | 'right';
                    bimStore.setSiteBoundaryDefaults({ streetSide: val });
                    if (selectedSiteBoundaries.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { streetSide: val });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="top">Superior (Norte / +Y)</option>
                  <option value="bottom">Inferior (Sul / -Y)</option>
                  <option value="left">Esquerda (Oeste / -X)</option>
                  <option value="right">Direita (Leste / +X)</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <div>
                  <label style={{ fontSize: '10px', color: 'var(--text-dim)', display: 'block', marginBottom: 3 }}>
                    Lote Vizinho Esq.
                  </label>
                  <input
                    type="text"
                    value={
                      selectedSiteBoundaries.length > 0
                        ? getCommonString(selectedSiteBoundaries, (s) => s.leftNeighbor || '')
                        : defaults.siteBoundary.leftNeighbor
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      bimStore.setSiteBoundaryDefaults({ leftNeighbor: val });
                      if (selectedSiteBoundaries.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { leftNeighbor: val });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '10px', color: 'var(--text-dim)', display: 'block', marginBottom: 3 }}>
                    Lote Vizinho Dir.
                  </label>
                  <input
                    type="text"
                    value={
                      selectedSiteBoundaries.length > 0
                        ? getCommonString(selectedSiteBoundaries, (s) => s.rightNeighbor || '')
                        : defaults.siteBoundary.rightNeighbor
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      bimStore.setSiteBoundaryDefaults({ rightNeighbor: val });
                      if (selectedSiteBoundaries.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { rightNeighbor: val });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
              </div>
            </>
          )}

          {/* Propriedades da Seta de Norte */}
          {currentCategory === 'northArrow' && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Ângulo do Norte (°)
                </label>
                <input
                  type="number"
                  step="15"
                  value={selectedNorthArrows.length > 0 ? getCommonNumber(selectedNorthArrows, (n) => n.rotation, 0.5) : 0}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val)) return;
                    if (selectedNorthArrows.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'northArrow', { rotation: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
                <span style={{ fontSize: '10px', color: 'var(--cad-cyan)', marginTop: 3, display: 'block' }}>
                  0° aponta para cima. Pressione [Espaço] para girar 45° ao inserir.
                </span>
              </div>
            </>
          )}

          {/* Dimensões do Corte */}
          {currentCategory === 'section' && selectedSections.length > 0 && (
            <>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Nome da Vista de Corte
                </label>
                <input
                  type="text"
                  placeholder="<Varia>"
                  value={getCommonString(selectedSections, (s) => s.name)}
                  onChange={(e) =>
                    bimStore.updateElements(selectedCategoryIds, 'section', { name: e.target.value })
                  }
                  style={{ width: '100%', fontSize: '11px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Profundidade de Visão (Far Clip Depth - m)
                </label>
                <input
                  type="number"
                  step="0.5"
                  placeholder="<Varia>"
                  value={getCommonNumber(selectedSections, (s) => s.farClipDepth || 5.0)}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val) || val < 0.5) return;
                    bimStore.updateElements(selectedCategoryIds, 'section', {
                      farClipDepth: val,
                    });
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Classificação no Quadro de Áreas
                </label>
                <select
                  value={
                    selectedFilledRegions.length > 0
                      ? getCommonString(selectedFilledRegions, (f) => f.surfaceKind || (f.pattern === 'grass' ? 'permeable' : 'indoor'))
                      : (defaults.filledRegion.surfaceKind || 'indoor')
                  }
                  onChange={(e) => {
                    const sk = e.target.value as SurfaceKind;
                    if (!sk) return;
                    if (selectedFilledRegions.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'filledRegion', { surfaceKind: sk });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="indoor">Apenas Hachura / Interna</option>
                  <option value="paved">Área Pavimentada</option>
                  <option value="permeable">Área Permeável (Grama / Solo)</option>
                </select>
              </div>
            </>
          )}

          {/* Propriedades do Terreno / Lote */}
          {currentCategory === 'siteBoundary' && (
            <>
              {selectedSiteBoundaries.length > 0 && (
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 4,
                    background: 'rgba(16, 185, 129, 0.12)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    fontSize: 11,
                    fontWeight: 700,
                    color: '#34d399',
                  }}
                >
                  Área do Terreno: {computePolygonAreaM2(selectedSiteBoundaries[0].polygon).toFixed(2)} m²
                </div>
              )}
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Nome da Rua / Logradouro
                </label>
                <input
                  type="text"
                  value={
                    selectedSiteBoundaries.length > 0
                      ? getCommonString(selectedSiteBoundaries, (s) => s.streetName || '')
                      : defaults.siteBoundary.streetName
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    bimStore.setSiteBoundaryDefaults({ streetName: val });
                    if (selectedSiteBoundaries.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { streetName: val });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Lado da Testada (Rua)
                </label>
                <select
                  value={
                    selectedSiteBoundaries.length > 0
                      ? getCommonString(selectedSiteBoundaries, (s) => s.streetSide || 'top')
                      : defaults.siteBoundary.streetSide
                  }
                  onChange={(e) => {
                    const val = e.target.value as 'top' | 'bottom' | 'left' | 'right';
                    bimStore.setSiteBoundaryDefaults({ streetSide: val });
                    if (selectedSiteBoundaries.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { streetSide: val });
                    }
                  }}
                  style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}
                >
                  <option value="top">Superior (Norte / +Y)</option>
                  <option value="bottom">Inferior (Sul / -Y)</option>
                  <option value="left">Esquerda (Oeste / -X)</option>
                  <option value="right">Direita (Leste / +X)</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <div>
                  <label style={{ fontSize: '10px', color: 'var(--text-dim)', display: 'block', marginBottom: 3 }}>
                    Lote Vizinho Esq.
                  </label>
                  <input
                    type="text"
                    value={
                      selectedSiteBoundaries.length > 0
                        ? getCommonString(selectedSiteBoundaries, (s) => s.leftNeighbor || '')
                        : defaults.siteBoundary.leftNeighbor
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      bimStore.setSiteBoundaryDefaults({ leftNeighbor: val });
                      if (selectedSiteBoundaries.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { leftNeighbor: val });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '10px', color: 'var(--text-dim)', display: 'block', marginBottom: 3 }}>
                    Lote Vizinho Dir.
                  </label>
                  <input
                    type="text"
                    value={
                      selectedSiteBoundaries.length > 0
                        ? getCommonString(selectedSiteBoundaries, (s) => s.rightNeighbor || '')
                        : defaults.siteBoundary.rightNeighbor
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      bimStore.setSiteBoundaryDefaults({ rightNeighbor: val });
                      if (selectedSiteBoundaries.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'siteBoundary', { rightNeighbor: val });
                      }
                    }}
                    style={{ width: '100%', fontSize: '11px' }}
                  />
                </div>
              </div>
            </>
          )}
        </div>

        {/* 6. DADOS DE IDENTIDADE (IDENTITY DATA - PADRÃO REVIT) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border-color)', paddingTop: 12 }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Dados de Identidade
          </div>
          <div>
            <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
              Material / Composição Estrutural
            </label>
            <input
              type="text"
              readOnly
              value={
                currentCategory === 'wall'
                  ? 'Alvenaria com Reboco 15cm'
                  : currentCategory === 'door'
                  ? 'Madeira Maciça Envernizada'
                  : currentCategory === 'window'
                  ? 'Esquadria de Alumínio e Vidro'
                  : currentCategory === 'floor'
                  ? 'Laje de Concreto Armado FCK 25MPa'
                  : currentCategory === 'roof'
                  ? 'Estrutura de Madeira e Telha Cerâmica'
                  : 'Padrão NBR'
              }
              style={{ width: '100%', fontSize: '11px', color: 'var(--text-dim)', background: 'var(--bg-main)' }}
            />
          </div>
        </div>
        </>
        )}
      </div>

      {/* 7. MODAL / DIALOG FLUTUANTE DE PROPRIEDADES DE TIPO (EDIT TYPE / DUPLICATE DO REVIT) */}
      {showEditTypeModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.65)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backdropFilter: 'blur(2px)',
          }}
        >
          <div
            style={{
              width: '380px',
              background: 'var(--bg-surface)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-color)',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            {/* Topo do Modal */}
            <div
              style={{
                padding: '12px 16px',
                borderBottom: '1px solid var(--border-color)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'rgba(15, 23, 42, 0.8)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Copy size={14} style={{ color: 'var(--cad-cyan)' }} />
                <span style={{ fontSize: '13px', fontWeight: 600 }}>
                  Criar Novo Tipo Paramétrico
                </span>
              </div>
              <button
                onClick={() => setShowEditTypeModal(false)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-dim)', cursor: 'pointer' }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Corpo do Modal */}
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Nome do Tipo:
                </label>
                <input
                  type="text"
                  value={newTypeName}
                  onChange={(e) => setNewTypeName(e.target.value)}
                  placeholder="Ex: Parede Bloco 14cm"
                  style={{ width: '100%', fontSize: '12px', padding: '6px 8px' }}
                />
              </div>

              {currentCategory === 'wall' && (
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Espessura Estrutural (m):
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={newTypeThickness}
                    onChange={(e) => setNewTypeThickness(e.target.value)}
                    style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                  />
                </div>
              )}

              {currentCategory === 'door' && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Largura (m):
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      value={newTypeWidth}
                      onChange={(e) => setNewTypeWidth(e.target.value)}
                      style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Altura (m):
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      value={newTypeHeight}
                      onChange={(e) => setNewTypeHeight(e.target.value)}
                      style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                    />
                  </div>
                </div>
              )}

              {currentCategory === 'window' && (
                <>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                        Largura (m):
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        value={newTypeWidth}
                        onChange={(e) => setNewTypeWidth(e.target.value)}
                        style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                        Altura (m):
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        value={newTypeHeight}
                        onChange={(e) => setNewTypeHeight(e.target.value)}
                        style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                      />
                    </div>
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Peitoril Padrão (m):
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      value={newTypeSill}
                      onChange={(e) => setNewTypeSill(e.target.value)}
                      style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                    />
                  </div>
                </>
              )}

              {currentCategory === 'floor' && (
                <div>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Espessura da Laje (m):
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={newTypeThickness}
                    onChange={(e) => setNewTypeThickness(e.target.value)}
                    style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                  />
                </div>
              )}

              {currentCategory === 'roof' && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Inclinação (%):
                    </label>
                    <input
                      type="number"
                      step="1"
                      value={newTypePitch}
                      onChange={(e) => setNewTypePitch(e.target.value)}
                      style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                      Beiral (m):
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      value={newTypeOverhang}
                      onChange={(e) => setNewTypeOverhang(e.target.value)}
                      style={{ width: '100%', fontSize: '12px', padding: '6px 8px', fontFamily: 'var(--font-mono)' }}
                    />
                  </div>
                </div>
              )}

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Material / Camadas:
                </label>
                <input
                  type="text"
                  value={newTypeMaterial}
                  onChange={(e) => setNewTypeMaterial(e.target.value)}
                  placeholder="Ex: Concreto Armado / Cerâmica"
                  style={{ width: '100%', fontSize: '12px', padding: '6px 8px' }}
                />
              </div>
            </div>

            {/* Rodapé do Modal */}
            <div
              style={{
                padding: '12px 16px',
                borderTop: '1px solid var(--border-color)',
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
                background: 'rgba(15, 23, 42, 0.4)',
              }}
            >
              <button
                onClick={() => setShowEditTypeModal(false)}
                style={{
                  background: 'transparent',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-dim)',
                  padding: '6px 12px',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontSize: '11px',
                }}
              >
                Cancelar
              </button>
              <button
                onClick={handleSaveNewType}
                style={{
                  background: 'var(--cad-blue)',
                  border: 'none',
                  color: '#ffffff',
                  padding: '6px 14px',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Check size={13} />
                <span>Salvar e Aplicar</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
