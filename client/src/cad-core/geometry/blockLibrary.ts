import * as THREE from 'three';
import type { BlockElement, BlockKind, Point2D } from '../types';

export interface BlockCatalogItem {
  kind: BlockKind;
  name: string;
  group: 'Áreas Molhadas' | 'Mobiliário' | 'Instalações / Prefeitura';
  width: number;
  depth: number;
  height: number;
  defaultElevationOffset?: number;
  shortTag?: string;
}

export const BLOCK_CATALOG: BlockCatalogItem[] = [
  // Áreas Molhadas
  { kind: 'toilet', name: 'Vaso Sanitário c/ Caixa Acoplada', group: 'Áreas Molhadas', width: 0.42, depth: 0.68, height: 0.78 },
  { kind: 'sink', name: 'Lavatório / Bancada Banheiro', group: 'Áreas Molhadas', width: 0.65, depth: 0.45, height: 0.85 },
  { kind: 'shower', name: 'Box / Chuveiro (0.90×0.90m)', group: 'Áreas Molhadas', width: 0.90, depth: 0.90, height: 2.00 },
  { kind: 'kitchen_sink', name: 'Bancada + Pia de Cozinha', group: 'Áreas Molhadas', width: 1.80, depth: 0.60, height: 0.90 },
  { kind: 'laundry_tub', name: 'Tanque de Lavar Roupa', group: 'Áreas Molhadas', width: 0.60, depth: 0.55, height: 0.88 },
  { kind: 'stove', name: 'Fogão 4 Bocas', group: 'Áreas Molhadas', width: 0.60, depth: 0.60, height: 0.88 },
  { kind: 'fridge', name: 'Geladeira / Refrigerador', group: 'Áreas Molhadas', width: 0.72, depth: 0.72, height: 1.78 },

  // Mobiliário
  { kind: 'bed_double', name: 'Cama de Casal Padrão', group: 'Mobiliário', width: 1.58, depth: 2.05, height: 0.55 },
  { kind: 'bed_single', name: 'Cama de Solteiro', group: 'Mobiliário', width: 0.95, depth: 1.98, height: 0.52 },
  { kind: 'sofa', name: 'Sofá 3 Lugares', group: 'Mobiliário', width: 2.10, depth: 0.88, height: 0.82 },
  { kind: 'dining_table', name: 'Mesa de Jantar 6 Lugares', group: 'Mobiliário', width: 1.60, depth: 0.90, height: 0.76 },

  // Instalações / Prefeitura
  { kind: 'water_tank', name: "Caixa d'Água 1000L (Ø1.45m)", group: 'Instalações / Prefeitura', width: 1.45, depth: 1.45, height: 0.98, defaultElevationOffset: 2.95, shortTag: "CX.1000L" },
  { kind: 'septic_tank', name: 'Fossa Séptica (F.S)', group: 'Instalações / Prefeitura', width: 1.40, depth: 1.40, height: 1.40, defaultElevationOffset: -1.40, shortTag: 'F.S' },
  { kind: 'anaerobic_filter', name: 'Filtro Anaeróbio (F.A)', group: 'Instalações / Prefeitura', width: 1.10, depth: 1.10, height: 1.30, defaultElevationOffset: -1.30, shortTag: 'F.A' },
  { kind: 'soakaway', name: 'Sumidouro (SUM.)', group: 'Instalações / Prefeitura', width: 1.20, depth: 1.20, height: 1.80, defaultElevationOffset: -1.80, shortTag: 'SUM.' },
];

export function getBlockCatalogItem(kind: BlockKind): BlockCatalogItem {
  return BLOCK_CATALOG.find((b) => b.kind === kind) || BLOCK_CATALOG[0];
}

/**
 * Renderiza o símbolo técnico 2D NBR 6492 do bloco no Canvas 2D (Planta Baixa).
 */
export function drawBlock2D(
  ctx: CanvasRenderingContext2D,
  block: Pick<BlockElement, 'blockType' | 'position' | 'rotation' | 'width' | 'depth' | 'label'>,
  worldToScreen: (x: number, y: number) => Point2D,
  zoom: number,
  options?: { stroke?: string; fill?: string; alpha?: number }
) {
  const sc = worldToScreen(block.position.x, block.position.y);
  const w = Math.max(8, block.width * zoom);
  const d = Math.max(8, block.depth * zoom);
  const stroke = options?.stroke || '#cbd5e1';
  const fill = options?.fill || 'rgba(148, 163, 184, 0.14)';

  ctx.save();
  if (options?.alpha !== undefined) ctx.globalAlpha = options.alpha;
  ctx.translate(sc.x, sc.y);
  ctx.rotate(-((block.rotation || 0) * Math.PI) / 180);
  ctx.strokeStyle = stroke;
  ctx.fillStyle = fill;
  ctx.lineWidth = 1.25;

  switch (block.blockType) {
    case 'toilet': {
      // Caixa acoplada atrás (-d/2) + bacia oval à frente
      const tankH = d * 0.28;
      ctx.fillRect(-w * 0.48, -d / 2, w * 0.96, tankH);
      ctx.strokeRect(-w * 0.48, -d / 2, w * 0.96, tankH);
      ctx.beginPath();
      ctx.ellipse(0, -d / 2 + tankH + (d - tankH) * 0.48, w * 0.44, (d - tankH) * 0.48, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, -d / 2 + tankH + (d - tankH) * 0.52, w * 0.26, (d - tankH) * 0.30, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'sink': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      ctx.beginPath();
      ctx.ellipse(0, d * 0.05, w * 0.32, d * 0.30, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -d * 0.28, Math.max(1.5, w * 0.05), 0, Math.PI * 2);
      ctx.fillStyle = stroke;
      ctx.fill();
      break;
    }

    case 'shower': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      // Linhas de caimento em X para o ralo
      ctx.beginPath();
      ctx.moveTo(-w / 2, -d / 2);
      ctx.lineTo(w / 2, d / 2);
      ctx.moveTo(w / 2, -d / 2);
      ctx.lineTo(-w / 2, d / 2);
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(2.5, Math.min(w, d) * 0.08), 0, Math.PI * 2);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      break;
    }

    case 'kitchen_sink': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      // Cuba da pia + escorredor
      const bowlW = w * 0.28;
      const bowlD = d * 0.64;
      ctx.strokeRect(-bowlW / 2, -bowlD / 2, bowlW, bowlD);
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(1.8, bowlW * 0.1), 0, Math.PI * 2);
      ctx.stroke();
      // Frisos do escorredor
      for (let i = 1; i <= 4; i++) {
        const x = bowlW / 2 + (w / 2 - bowlW / 2) * (i / 5.5);
        ctx.beginPath();
        ctx.moveTo(x, -bowlD * 0.42);
        ctx.lineTo(x, bowlD * 0.42);
        ctx.stroke();
      }
      break;
    }

    case 'laundry_tub': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w * 0.38, -d * 0.34, w * 0.76, d * 0.68);
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(-w * 0.3, d * (0.04 + i * 0.07));
        ctx.lineTo(w * 0.3, d * (0.04 + i * 0.07));
        ctx.stroke();
      }
      break;
    }

    case 'stove': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      const r = Math.min(w, d) * 0.15;
      for (const sx of [-0.24, 0.24]) {
        for (const sy of [-0.22, 0.22]) {
          ctx.beginPath();
          ctx.arc(w * sx, d * sy, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      break;
    }

    case 'fridge': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      ctx.beginPath();
      ctx.moveTo(-w / 2, d * 0.38);
      ctx.lineTo(w / 2, d * 0.38);
      ctx.stroke();
      ctx.font = `700 ${Math.max(8, Math.min(11, w * 0.24))}px "JetBrains Mono", monospace`;
      ctx.fillStyle = stroke;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('GEL', 0, -d * 0.06);
      break;
    }

    case 'bed_double':
    case 'bed_single': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      // Dobra do lençol
      ctx.beginPath();
      ctx.moveTo(-w / 2, -d * 0.12);
      ctx.lineTo(w / 2, -d * 0.12);
      ctx.stroke();
      // Travesseiros
      const pH = d * 0.18;
      if (block.blockType === 'bed_double') {
        ctx.strokeRect(-w * 0.44, -d * 0.45, w * 0.40, pH);
        ctx.strokeRect(w * 0.04, -d * 0.45, w * 0.40, pH);
      } else {
        ctx.strokeRect(-w * 0.36, -d * 0.45, w * 0.72, pH);
      }
      break;
    }

    case 'sofa': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      // Encosto + braços + 3 almofadas
      ctx.strokeRect(-w / 2, -d / 2, w, d * 0.26);
      ctx.strokeRect(-w / 2, -d / 2, w * 0.11, d);
      ctx.strokeRect(w * 0.39, -d / 2, w * 0.11, d);
      ctx.beginPath();
      ctx.moveTo(-w * 0.13, -d * 0.24);
      ctx.lineTo(-w * 0.13, d / 2);
      ctx.moveTo(w * 0.13, -d * 0.24);
      ctx.lineTo(w * 0.13, d / 2);
      ctx.stroke();
      break;
    }

    case 'dining_table': {
      ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeRect(-w / 2, -d / 2, w, d);
      // Cadeiras ao redor
      const chW = w * 0.22;
      const chD = d * 0.2;
      for (const sx of [-0.30, 0, 0.30]) {
        ctx.strokeRect(w * sx - chW / 2, -d / 2 - chD * 0.75, chW, chD * 0.75);
        ctx.strokeRect(w * sx - chW / 2, d / 2, chW, chD * 0.75);
      }
      break;
    }

    case 'water_tank':
    case 'septic_tank':
    case 'anaerobic_filter':
    case 'soakaway': {
      const r = Math.min(w, d) / 2;
      const accent = block.blockType === 'water_tank' ? '#38bdf8' : '#f59e0b';
      ctx.strokeStyle = options?.stroke || accent;
      ctx.fillStyle =
        block.blockType === 'water_tank' ? 'rgba(56, 189, 248, 0.16)' : 'rgba(245, 158, 11, 0.14)';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      const tag = block.label || getBlockCatalogItem(block.blockType).shortTag || '';
      if (tag) {
        ctx.rotate(((block.rotation || 0) * Math.PI) / 180); // mantém texto horizontal
        ctx.fillStyle = options?.stroke || accent;
        ctx.font = `700 ${Math.max(9, Math.min(12, r * 0.42))}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, 0, 0);
      }
      break;
    }
  }

  ctx.restore();
}

/**
 * Constrói um THREE.Group 3D para o bloco (aparece na Vista 3D, nos Cortes e nas Fachadas).
 */
export function buildBlockGroup3D(block: BlockElement, baseZ: number): THREE.Group {
  const grp = new THREE.Group();
  const z0 = baseZ + (block.elevationOffset || 0);
  grp.position.set(block.position.x, block.position.y, z0);
  grp.rotation.z = ((block.rotation || 0) * Math.PI) / 180;

  const ceramicMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.25, metalness: 0.05 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0xb47842, roughness: 0.65 });
  const fabricMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.85 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.3, metalness: 0.6 });
  const tankMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.85 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.35, roughness: 0.1 });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x1e293b });

  const addBox = (w: number, d: number, h: number, x: number, y: number, z: number, mat: THREE.Material) => {
    const geom = new THREE.BoxGeometry(w, d, h);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), edgeMat));
    grp.add(mesh);
  };

  const addCyl = (rTop: number, rBot: number, h: number, x: number, y: number, z: number, mat: THREE.Material) => {
    const geom = new THREE.CylinderGeometry(rTop, rBot, h, 20);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom, 24), edgeMat));
    grp.add(mesh);
  };

  const { width: w, depth: d, height: h } = block;

  switch (block.blockType) {
    case 'toilet':
      addBox(w * 0.9, d * 0.28, h, 0, -d * 0.36, h / 2, ceramicMat);
      addCyl(w * 0.42, w * 0.32, h * 0.52, 0, d * 0.12, h * 0.26, ceramicMat);
      break;
    case 'sink':
      addBox(w, d, 0.12, 0, 0, h - 0.06, ceramicMat);
      addBox(w * 0.86, d * 0.82, h - 0.16, 0, 0, (h - 0.16) / 2, woodMat);
      break;
    case 'shower':
      addBox(w, d, 0.06, 0, 0, 0.03, ceramicMat);
      addBox(w, 0.02, h, 0, d / 2 - 0.01, h / 2, glassMat);
      addBox(0.02, d, h, w / 2 - 0.01, 0, h / 2, glassMat);
      break;
    case 'kitchen_sink':
      addBox(w, d, 0.08, 0, 0, h - 0.04, ceramicMat);
      addBox(w * 0.96, d * 0.92, h - 0.08, 0, 0, (h - 0.08) / 2, woodMat);
      break;
    case 'laundry_tub':
      addBox(w, d, 0.32, 0, 0, h - 0.16, ceramicMat);
      addBox(w * 0.4, d * 0.4, h - 0.32, 0, 0, (h - 0.32) / 2, ceramicMat);
      break;
    case 'stove':
      addBox(w, d, h, 0, 0, h / 2, metalMat);
      break;
    case 'fridge':
      addBox(w, d, h, 0, 0, h / 2, metalMat);
      break;
    case 'bed_double':
    case 'bed_single':
      addBox(w, d, h * 0.72, 0, 0, h * 0.36, fabricMat);
      addBox(w, 0.08, h * 1.65, 0, -d / 2 + 0.04, h * 0.825, woodMat);
      break;
    case 'sofa':
      addBox(w, d, h * 0.48, 0, 0, h * 0.24, fabricMat);
      addBox(w, d * 0.25, h, 0, -d / 2 + d * 0.125, h / 2, fabricMat);
      addBox(w * 0.1, d, h * 0.72, -w / 2 + w * 0.05, 0, h * 0.36, fabricMat);
      addBox(w * 0.1, d, h * 0.72, w / 2 - w * 0.05, 0, h * 0.36, fabricMat);
      break;
    case 'dining_table':
      addBox(w, d, 0.06, 0, 0, h - 0.03, woodMat);
      for (const sx of [-0.42, 0.42]) {
        for (const sy of [-0.38, 0.38]) {
          addBox(0.06, 0.06, h - 0.06, w * sx, d * sy, (h - 0.06) / 2, woodMat);
        }
      }
      break;
    case 'water_tank':
      addCyl(w * 0.5, w * 0.44, h * 0.88, 0, 0, h * 0.44, tankMat);
      addCyl(w * 0.52, w * 0.52, h * 0.12, 0, 0, h * 0.94, tankMat);
      break;
    case 'septic_tank':
    case 'anaerobic_filter':
    case 'soakaway':
      addCyl(w * 0.5, w * 0.5, h, 0, 0, h / 2, concreteMat);
      break;
  }

  return grp;
}
