import React, { useState, useMemo } from 'react';
import { X, Building2, Table, Droplets, Check } from 'lucide-react';
import { useBIM, bimStore } from '../../cad-core/engine/bimStore';
import type { ProjectInfo } from '../../cad-core/types';
import { computeUrbanMetrics, buildSanitationRows } from '../../cad-core/geometry/urbanMetrics';

interface ProjectInfoModalProps {
  initialTab?: 'info' | 'areas' | 'sanitation';
  onClose: () => void;
}

export const ProjectInfoModal: React.FC<ProjectInfoModalProps> = ({
  initialTab = 'info',
  onClose,
}) => {
  const { projectInfo, elements, levels } = useBIM();
  const [tab, setTab] = useState<'info' | 'areas' | 'sanitation'>(initialTab);
  const [draft, setDraft] = useState<ProjectInfo>(() => structuredClone(projectInfo));
  const [syncAllSheets, setSyncAllSheets] = useState<boolean>(true);

  const urban = useMemo(
    () => computeUrbanMetrics(elements, levels, draft),
    [elements, levels, draft]
  );
  const sanitationPreview = useMemo(
    () => buildSanitationRows(draft, elements.blocks),
    [draft, elements.blocks]
  );

  const handleSave = () => {
    bimStore.updateProjectInfo(draft, syncAllSheets);
    onClose();
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 200,
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(760px, 95vw)',
          maxHeight: '88vh',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-color)',
          borderRadius: 10,
          boxShadow: '0 24px 60px rgba(0,0,0,0.65)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: 'var(--text-main)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '12px 16px',
            borderBottom: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Building2 size={16} color="var(--cad-cyan)" />
            <strong style={{ fontSize: 13 }}>Informações do Projeto, Quadro de Áreas e Saneamento (Prefeitura)</strong>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Sub-abas */}
        <div
          style={{
            display: 'flex',
            gap: 4,
            padding: '8px 16px 0',
            borderBottom: '1px solid var(--border-color)',
            background: 'rgba(15, 23, 42, 0.45)',
          }}
        >
          {(
            [
              { id: 'info', label: 'Dados do Carimbo / Prefeitura', icon: <Building2 size={13} /> },
              { id: 'areas', label: 'Quadro de Áreas Urbanísticas', icon: <Table size={13} /> },
              { id: 'sanitation', label: 'Fossa, Filtro e Sumidouro', icon: <Droplets size={13} /> },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '7px 12px',
                  fontSize: 11.5,
                  fontWeight: active ? 700 : 500,
                  background: active ? 'var(--bg-surface)' : 'transparent',
                  color: active ? 'var(--cad-cyan)' : 'var(--text-muted)',
                  border: '1px solid transparent',
                  borderColor: active ? 'var(--border-color) var(--border-color) transparent' : 'transparent',
                  borderRadius: '6px 6px 0 0',
                  cursor: 'pointer',
                  marginBottom: -1,
                }}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div style={{ padding: 16, overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {tab === 'info' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Cabeçalho Prefeitura / Órgão Aprovador (ex: PMM)
                  </label>
                  <input
                    value={draft.municipalityHeader}
                    onChange={(e) => setDraft({ ...draft, municipalityHeader: e.target.value })}
                    style={{ width: '100%', fontSize: 12 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Data / Mês de Emissão (ex: MAIO / 2026)
                  </label>
                  <input
                    value={draft.defaultDate}
                    onChange={(e) => setDraft({ ...draft, defaultDate: e.target.value })}
                    style={{ width: '100%', fontSize: 12 }}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Objeto / Descrição Completa da Obra
                </label>
                <textarea
                  rows={3}
                  value={draft.projectDescription}
                  onChange={(e) => setDraft({ ...draft, projectDescription: e.target.value })}
                  style={{ width: '100%', fontSize: 12, padding: 8, background: 'var(--bg-card)', color: 'var(--text-main)', border: '1px solid var(--border-color)', borderRadius: 5 }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 0.8fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Responsável Técnico / Autor
                  </label>
                  <input
                    value={draft.authorName}
                    onChange={(e) => setDraft({ ...draft, authorName: e.target.value })}
                    style={{ width: '100%', fontSize: 12 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Título Profissional
                  </label>
                  <input
                    value={draft.authorTitle}
                    onChange={(e) => setDraft({ ...draft, authorTitle: e.target.value })}
                    style={{ width: '100%', fontSize: 12 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    CREA / CAU
                  </label>
                  <input
                    value={draft.authorRegistry}
                    onChange={(e) => setDraft({ ...draft, authorRegistry: e.target.value })}
                    style={{ width: '100%', fontSize: 12 }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    Proprietário / Cliente
                  </label>
                  <input
                    value={draft.clientName}
                    onChange={(e) => setDraft({ ...draft, clientName: e.target.value })}
                    style={{ width: '100%', fontSize: 12 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                    CPF / CNPJ do Proprietário
                  </label>
                  <input
                    value={draft.clientCpf}
                    onChange={(e) => setDraft({ ...draft, clientCpf: e.target.value })}
                    placeholder="000.000.000-00"
                    style={{ width: '100%', fontSize: 12 }}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Endereço do Imóvel (Loteamento, Quadra, Lote, Rua, Distrito / Município)
                </label>
                <input
                  value={draft.address}
                  onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                  style={{ width: '100%', fontSize: 12 }}
                />
              </div>

              <div>
                <label style={{ fontSize: 11, color: 'var(--text-dim)', display: 'block', marginBottom: 4 }}>
                  Declaração Legal / Termo de Responsabilidade
                </label>
                <textarea
                  rows={3}
                  value={draft.legalDeclaration}
                  onChange={(e) => setDraft({ ...draft, legalDeclaration: e.target.value })}
                  style={{ width: '100%', fontSize: 11.5, padding: 8, background: 'var(--bg-card)', color: 'var(--text-main)', border: '1px solid var(--border-color)', borderRadius: 5 }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: '#94a3b8', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={syncAllSheets}
                  onChange={(e) => setSyncAllSheets(e.target.checked)}
                />
                <span>Sincronizar automaticamente com o Carimbo de todas as Pranchas do projeto</span>
              </label>
            </>
          )}

          {tab === 'areas' && (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: 'rgba(56, 189, 248, 0.08)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  fontSize: 11.5,
                }}
              >
                <div>
                  {urban.hasLotBoundary ? (
                    <span style={{ color: '#34d399' }}>
                      Terreno detectado: <strong>{urban.lotAreaM2.toFixed(2)} m²</strong>. Todos os índices abaixo são atualizados em tempo real.
                    </span>
                  ) : (
                    <span style={{ color: '#fbbf24' }}>
                      Nenhum polígono de Terreno (<strong>LT</strong>) desenhado ainda. Você pode desenhar o lote ou informar a área da escritura ao lado:
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Área Escritura (m²):</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Auto"
                    value={draft.lotAreaOverrideM2 ?? ''}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      setDraft({ ...draft, lotAreaOverrideM2: isNaN(val) || val <= 0 ? undefined : val });
                    }}
                    style={{ width: 90, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                  />
                </div>
              </div>

              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: 'rgba(15, 23, 42, 0.7)', borderBottom: '1px solid var(--border-color)' }}>
                    <th style={{ padding: '7px 10px', textAlign: 'left' }}>PARÂMETRO URBANÍSTICO</th>
                    <th style={{ padding: '7px 10px', textAlign: 'right' }}>VALOR CALCULADO</th>
                  </tr>
                </thead>
                <tbody>
                  {urban.rows.map((r) => (
                    <tr key={r.label} style={{ borderBottom: '1px solid rgba(51, 65, 85, 0.5)' }}>
                      <td style={{ padding: '7px 10px', color: '#cbd5e1', fontWeight: 500 }}>{r.label}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 700, color: '#38bdf8' }}>
                        {r.value}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          {tab === 'sanitation' && (
            <>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Dimensões exibidas na tabela <strong>FOSSA, FILTRO E SUMIDOURO</strong> na Prancha e no PDF 1:1 (alinhada acima do Carimbo).
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                <thead>
                  <tr style={{ background: 'rgba(15, 23, 42, 0.7)', borderBottom: '1px solid var(--border-color)' }}>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>UNIDADE</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>CAPACIDADE</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>C (m)</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>Ø (m)</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>ALT. (m)</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>VOL.</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      { key: 'septic', label: 'FOSSA' },
                      { key: 'filter', label: 'FILTRO' },
                      { key: 'soakaway', label: 'SUMID.' },
                    ] as const
                  ).map(({ key, label }, idx) => {
                    const spec = draft.sanitation[key];
                    const updateSan = (field: keyof typeof spec, value: string) => {
                      setDraft({
                        ...draft,
                        sanitation: {
                          ...draft.sanitation,
                          [key]: { ...spec, [field]: value },
                        },
                      });
                    };
                    return (
                      <tr key={key} style={{ borderBottom: '1px solid rgba(51, 65, 85, 0.45)' }}>
                        <td style={{ padding: '6px 8px', fontWeight: 700, color: '#38bdf8' }}>{label}</td>
                        <td style={{ padding: '4px 6px' }}>
                          <input value={spec.capacity} onChange={(e) => updateSan('capacity', e.target.value)} style={{ width: '100%', fontSize: 11 }} />
                        </td>
                        <td style={{ padding: '4px 6px' }}>
                          <input value={spec.length} onChange={(e) => updateSan('length', e.target.value)} style={{ width: 64, fontSize: 11, fontFamily: 'var(--font-mono)' }} />
                        </td>
                        <td style={{ padding: '4px 6px' }}>
                          <input value={spec.diameter} onChange={(e) => updateSan('diameter', e.target.value)} style={{ width: 64, fontSize: 11, fontFamily: 'var(--font-mono)' }} />
                        </td>
                        <td style={{ padding: '4px 6px' }}>
                          <input value={spec.height} onChange={(e) => updateSan('height', e.target.value)} style={{ width: 64, fontSize: 11, fontFamily: 'var(--font-mono)' }} />
                        </td>
                        <td style={{ padding: '4px 6px' }}>
                          <input
                            value={spec.volume}
                            placeholder={sanitationPreview[idx]?.spec.volume}
                            onChange={(e) => updateSan('volume', e.target.value)}
                            style={{ width: 82, fontSize: 11, fontFamily: 'var(--font-mono)' }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border-color)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            background: 'rgba(15, 23, 42, 0.5)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '6px 14px',
              background: 'transparent',
              border: '1px solid var(--border-color)',
              color: 'var(--text-muted)',
              borderRadius: 5,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSave}
            style={{
              padding: '6px 16px',
              background: '#2563eb',
              border: 'none',
              color: '#fff',
              borderRadius: 5,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Check size={14} />
            <span>Salvar e Aplicar nas Pranchas</span>
          </button>
        </div>
      </div>
    </div>
  );
};
