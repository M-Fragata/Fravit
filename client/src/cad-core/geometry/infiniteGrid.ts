import * as THREE from 'three';

export interface InfiniteGridHandle {
  mesh: THREE.Mesh;
  update: (params: {
    centerX: number;
    centerY: number;
    zoom: number;
    is3D: boolean;
    visible: boolean;
    orbitRadius?: number;
  }) => void;
  dispose: () => void;
}

const VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vWorldPos;

  uniform float uZoom;
  uniform float uIs3D;
  uniform vec2 uCenter;
  uniform float uFadeStart;
  uniform float uFadeEnd;

  float gridLine(vec2 coord, float stepSize) {
    vec2 scaled = coord / stepSize;
    vec2 deriv = max(fwidth(scaled), vec2(0.0001));
    vec2 grid = abs(fract(scaled - 0.5) - 0.5) / deriv;
    float line = min(grid.x, grid.y);
    return 1.0 - min(line, 1.0);
  }

  void main() {
    vec2 p = vWorldPos.xy;

    // Paleta azul-ardósia técnica harmonizada com o fundo #090d14 do Fravit
    vec3 colSub = vec3(0.095, 0.145, 0.225);
    vec3 col1m  = vec3(0.115, 0.175, 0.275);
    vec3 col5m  = vec3(0.165, 0.245, 0.375);
    vec3 col10m = vec3(0.215, 0.315, 0.465);

    vec3 finalColor = vec3(0.0);
    float finalAlpha = 0.0;

    if (uIs3D < 0.5) {
      // MODO 2D (PLANTA BAIXA): Infinito com transição adaptativa suave conforme o zoom (px/m)
      float g05 = gridLine(p, 0.5);
      float g1  = gridLine(p, 1.0);
      float g5  = gridLine(p, 5.0);
      float g10 = gridLine(p, 10.0);

      // Subdivisão 0.5m aparece apenas quando bem aproximado (> 45 px/m)
      float w05 = smoothstep(45.0, 110.0, uZoom) * 0.42;
      // Grade 1m visível no zoom médio/perto; faz fade suave no zoom out para não embolar
      float w1  = smoothstep(8.0, 24.0, uZoom) * 0.78;
      // Grade 5m sempre presente como referência modular (reforça no zoom out)
      float w5  = mix(0.62, 0.88, smoothstep(55.0, 14.0, uZoom));
      // Grade 10m assume protagonismo no zoom out máximo
      float w10 = smoothstep(38.0, 11.0, uZoom) * 0.92;

      float a05 = g05 * w05;
      float a1  = g1 * w1;
      float a5  = g5 * w5;
      float a10 = g10 * w10;

      // Composição por prioridade (linhas maiores sobrepõem as menores com nitidez)
      finalColor = colSub;
      finalAlpha = a05;

      if (a1 > finalAlpha) {
        finalColor = mix(finalColor, col1m, a1);
        finalAlpha = a1;
      }
      if (a5 > finalAlpha) {
        finalColor = mix(finalColor, col5m, a5);
        finalAlpha = a5;
      }
      if (a10 > finalAlpha) {
        finalColor = mix(finalColor, col10m, a10);
        finalAlpha = a10;
      }
    } else {
      // MODO 3D: Grid infinito no plano Z=0 com fade circular suave no horizonte (estilo Blender / CAD)
      float dist = length(p - uCenter);
      float horizonFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, dist);
      if (horizonFade <= 0.002) discard;

      float g1  = gridLine(p, 1.0);
      float g5  = gridLine(p, 5.0);
      float g10 = gridLine(p, 10.0);

      float nearFade = 1.0 - smoothstep(uFadeStart * 0.35, uFadeEnd * 0.72, dist);
      float a1  = g1 * 0.55 * nearFade;
      float a5  = g5 * 0.75 * horizonFade;
      float a10 = g10 * 0.90 * horizonFade;

      finalColor = col1m;
      finalAlpha = a1;

      if (a5 > finalAlpha) {
        finalColor = col5m;
        finalAlpha = a5;
      }
      if (a10 > finalAlpha) {
        finalColor = col10m;
        finalAlpha = a10;
      }
    }

    if (finalAlpha <= 0.005) discard;
    gl_FragColor = vec4(finalColor, finalAlpha);
  }
`;

/**
 * Cria um Grid Infinito Adaptativo baseado em Shader GPU (2 triângulos, zero perda de performance).
 * Funciona na Planta Baixa 2D (multi-escala adaptativa ao zoom) e na Vista 3D (com fade no horizonte).
 */
export function createInfiniteGrid(): InfiniteGridHandle {
  const geometry = new THREE.PlaneGeometry(8000, 8000, 1, 1);

  const uniforms = {
    uZoom: { value: 60.0 },
    uIs3D: { value: 0.0 },
    uCenter: { value: new THREE.Vector2(0, 0) },
    uFadeStart: { value: 35.0 },
    uFadeEnd: { value: 110.0 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, 0, -0.015);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;

  return {
    mesh,
    update: ({ centerX, centerY, zoom, is3D, visible, orbitRadius }) => {
      mesh.visible = visible;
      if (!visible) return;

      // Centraliza o plano na câmera para manter cobertura infinita sem jamais acabar
      mesh.position.x = centerX;
      mesh.position.y = centerY;

      uniforms.uZoom.value = zoom;
      uniforms.uIs3D.value = is3D ? 1.0 : 0.0;
      uniforms.uCenter.value.set(centerX, centerY);

      if (is3D) {
        const r = Math.max(15, orbitRadius || 25);
        uniforms.uFadeStart.value = r * 1.4;
        uniforms.uFadeEnd.value = r * 4.5;
      }
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}
