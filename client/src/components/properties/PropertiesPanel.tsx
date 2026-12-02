import React, { useState } from 'react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type {
  WallTypeItem,
  DoorTypeItem,
  WindowTypeItem,
  FloorTypeItem,
  RoofTypeItem,
  ToolType,
  BIMElement,
  WallElement,
  DoorElement,
  WindowElement,
  FloorElement,
  RoofElement,
  RoomElement,
  SectionElement,
} from '../../cad-core/types';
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
  stair: 'Escadas',
  room: 'Ambientes',
  roomSeparator: 'Separadores',
  dimension: 'Cotas',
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
    drawMode,
    defaults,
    levels,
    activeLevelId,
    selectedElementIds,
    elements,
    wallTypes,
    doorTypes,
    windowTypes,
    floorTypes,
    roofTypes,
    stairTypes,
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
    ...elements.stairs,
    ...elements.rooms,
    ...elements.roomSeparators,
    ...elements.dimensions,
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
  const selectedRooms = sameTypeSelected && selectedElement?.type === 'room' ? (selectedElements as RoomElement[]) : [];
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
          currentCategory === 'stair') && (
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
                      bimStore.setDoorDefaults(dt.width, dt.height, dt.id);
                      if (selectedDoors.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'door', {
                          width: dt.width,
                          height: dt.height,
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
                      bimStore.setWindowDefaults(wt.width, wt.height, wt.sillHeight, wt.id);
                      if (selectedWindows.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'window', {
                          width: wt.width,
                          height: wt.height,
                          sillHeight: wt.sillHeight,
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
              const commonRoofPitch = selectedRoofs.length > 0 ? getCommonNumber(selectedRoofs, (r) => r.pitch, 0.1) : (defaults.roof?.pitch || 10);
              const matchedRoofTypeId =
                commonRoofPitch === ''
                  ? ''
                  : roofTypes.find((rt) => Math.abs(rt.pitch - commonRoofPitch) < 0.1)?.id || roofTypes[0].id;
              return (
                <select
                  value={matchedRoofTypeId}
                  onChange={(e) => {
                    const rt = roofTypes.find((t) => t.id === e.target.value);
                    if (rt) {
                      bimStore.setRoofDefaults(rt.pitch, rt.overhang, rt.id);
                      if (selectedRoofs.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'roof', {
                          pitch: rt.pitch,
                          overhang: rt.overhang,
                          typeName: rt.name,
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

            {/* Select de Escada */}
            {currentCategory === 'stair' && (
              <select
                value={stairTypes[0]?.id}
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
          </div>
        )}

        {/* 3. MODOS DE DESENHO ESTILO REVIT (DRAW TOOLS: LINHA VS RETÂNGULO) */}
        {(currentCategory === 'wall' ||
          currentCategory === 'floor' ||
          currentCategory === 'roof' ||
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

          {(currentCategory === 'wall' || currentCategory === 'door' || currentCategory === 'window') && (
            <div>
              <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                Restrição Superior (Top Constraint)
              </label>
              <select style={{ width: '100%', fontSize: '11px', padding: '5px 8px' }}>
                <option value="unconnected">Não Conectada (Altura Livre)</option>
                <option value="level_up">Conectada ao Nível Superior</option>
              </select>
            </div>
          )}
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

              <div>
                <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Altura Desconectada (m)
                </label>
                <input
                  type="number"
                  step="0.10"
                  min="0.5"
                  max="10.0"
                  placeholder="<Varia>"
                  value={selectedWalls.length > 0 ? getCommonNumber(selectedWalls, (w) => w.height) : defaults.wall.height}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (isNaN(val) || val < 0.2) return;
                    bimStore.setWallDefaults(defaults.wall.thickness, val);
                    if (selectedWalls.length > 0) {
                      bimStore.updateElements(selectedCategoryIds, 'wall', { height: val });
                    }
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
                />
              </div>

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
            </>
          )}

          {/* Dimensões do Telhado */}
          {currentCategory === 'roof' && (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Inclinação (%)
                  </label>
                  <input
                    type="number"
                    step="1"
                    placeholder="<Varia>"
                    value={selectedRoofs.length > 0 ? getCommonNumber(selectedRoofs, (r) => r.pitch, 0.1) : defaults.roof?.pitch || 10}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0) return;
                      bimStore.setRoofDefaults(val, defaults.roof?.overhang || 0.6);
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
                    placeholder="<Varia>"
                    value={selectedRoofs.length > 0 ? getCommonNumber(selectedRoofs, (r) => r.overhang) : defaults.roof?.overhang || 0.6}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (isNaN(val) || val < 0) return;
                      bimStore.setRoofDefaults(defaults.roof?.pitch || 10, val);
                      if (selectedRoofs.length > 0) {
                        bimStore.updateElements(selectedCategoryIds, 'roof', { overhang: val });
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
            </>
          )}

          {/* Dimensões da Cota Alinhada */}
          {currentCategory === 'dimension' && (
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Estilo Normativo: <strong>ABNT NBR 6492</strong><br />
              Cota associativa paramétrica (acompanha paredes automaticamente).
            </div>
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
