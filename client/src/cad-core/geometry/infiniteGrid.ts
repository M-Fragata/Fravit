import * as THREE from 'three';

export const WORLD_GRID_SIZE = 300; // 300m x 300m
export const WORLD_GRID_HALF = WORLD_GRID_SIZE / 2; // -150m a +150m

export interface InfiniteGridHandle {
  mesh: THREE.Mesh;
  update: (params: {
    centerX: number;
    centerY: number;
    zoom: number;
    is3D: boolean;
    visible: boolean;
    lightTheme?: boolean;
    orbitRadius?: number;
    boundsHalfX?: number;
    boundsHalfY?: number;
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
  uniform float uLightTheme;
  uniform vec2 uCenter;
  uniform float uFadeStart;
  uniform float uFadeEnd;
  uniform vec2 uBoundsHalf;

  float gridLine(vec2 coord, float stepSize) {
    vec2 scaled = coord / stepSize;
    vec2 deriv = max(fwidth(scaled), vec2(0.0001));
    vec2 grid = abs(fract(scaled - 0.5) - 0.5) / deriv;
    float line = min(grid.x, grid.y);
    return 1.0 - min(line, 1.0);
  }

  void main() {
    vec2 p = vWorldPos.xy;

    // Respeita o limite proporcional da prancheta/grid (sem sobra fora das bordas)
    if (abs(p.x) > uBoundsHalf.x + 0.05 || abs(p.y) > uBoundsHalf.y + 0.05) discard;

    // Paleta adaptativa: Dark CAD (#090d14) ou Modo Papel Revit (#ffffff ultra-sutil)
    vec3 colSub = mix(vec3(0.095, 0.145, 0.225), vec3(0.86, 0.89, 0.93), uLightTheme);
    vec3 col1m  = mix(vec3(0.115, 0.175, 0.275), vec3(0.81, 0.85, 0.90), uLightTheme);
    vec3 col5m  = mix(vec3(0.165, 0.245, 0.375), vec3(0.73, 0.78, 0.84), uLightTheme);
    vec3 col10m = mix(vec3(0.210, 0.310, 0.455), vec3(0.65, 0.71, 0.78), uLightTheme);
    vec3 col50m = mix(vec3(0.255, 0.380, 0.560), vec3(0.58, 0.64, 0.72), uLightTheme);
    vec3 colBorder = mix(vec3(0.220, 0.550, 0.850), vec3(0.72, 0.77, 0.84), uLightTheme);

    vec3 finalColor = vec3(0.0);
    float finalAlpha = 0.0;

    if (uIs3D < 0.5) {
      // MODO 2D: Todas as escalas são múltiplos exatos entre si (0.5 -> 1 -> 5 -> 10 -> 50)
      // garantindo 100% de quadrados perfeitos em qualquer nível de zoom!
      float g05 = gridLine(p, 0.5);
      float g1  = gridLine(p, 1.0);
      float g5  = gridLine(p, 5.0);
      float g10 = gridLine(p, 10.0);
      float g50 = gridLine(p, 50.0);

      // Subdivisão 0.5m: perto (> 45 px/m)
      float w05 = smoothstep(45.0, 110.0, uZoom) * 0.42;
      // Grade 1m: zoom médio/perto; fade suave abaixo de 20 px/m para nunca embolar
      float w1  = smoothstep(8.0, 24.0, uZoom) * 0.78;
      // Grade 5m: referência intermediária; fade suave abaixo de 6 px/m
      float w5  = smoothstep(3.0, 9.0, uZoom) * mix(0.60, 0.82, smoothstep(55.0, 12.0, uZoom));
      // Grade 10m: quadrados perfeitos e nítidos no zoom médio-distante até zoom out máximo
      float w10 = smoothstep(40.0, 12.0, uZoom) * 0.88;
      // Grade 50m: subdivisão macro (5x10m) exatamente alinhada sobre os quadrados de 10m
      float w50 = smoothstep(14.0, 4.5, uZoom) * 0.92;

      float a05 = g05 * w05;
      float a1  = g1 * w1;
      float a5  = g5 * w5;
      float a10 = g10 * w10;
      float a50 = g50 * w50;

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
      if (a50 > finalAlpha) {
        finalColor = mix(finalColor, col50m, a50);
        finalAlpha = a50;
      }

      // Moldura sutil nos limites externos da prancheta
      vec2 distToEdge = abs(uBoundsHalf - abs(p));
      vec2 edgeDeriv = max(fwidth(p), vec2(0.0001));
      float borderLine = 1.0 - min(min(distToEdge.x / edgeDeriv.x, distToEdge.y / edgeDeriv.y), 1.0);
      if (borderLine > 0.01) {
        finalColor = mix(finalColor, colBorder, borderLine * 0.65);
        finalAlpha = max(finalAlpha, borderLine * 0.7);
      }
    } else {
      // MODO 3D: Grid limitado a 300m x 300m com fade circular suave no horizonte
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

    if (uLightTheme > 0.5) {
      finalAlpha *= 0.34;
    }

    if (finalAlpha <= 0.005) discard;
    gl_FragColor = vec4(finalColor, finalAlpha);
  }
`;

/**
 * Cria o Grid Adaptativo Delimitado (300m x 300m) baseado em Shader GPU.
 */
export function createInfiniteGrid(): InfiniteGridHandle {
  const geometry = new THREE.PlaneGeometry(WORLD_GRID_SIZE + 2, WORLD_GRID_SIZE + 2, 1, 1);

  const uniforms = {
    uZoom: { value: 60.0 },
    uIs3D: { value: 0.0 },
    uLightTheme: { value: 0.0 },
    uCenter: { value: new THREE.Vector2(0, 0) },
    uFadeStart: { value: 35.0 },
    uFadeEnd: { value: 130.0 },
    uBoundsHalf: { value: new THREE.Vector2(WORLD_GRID_HALF, WORLD_GRID_HALF) },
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
    update: ({ centerX, centerY, zoom, is3D, visible, lightTheme, orbitRadius, boundsHalfX, boundsHalfY }) => {
      mesh.visible = visible;
      if (!visible) return;

      uniforms.uZoom.value = zoom;
      uniforms.uIs3D.value = is3D ? 1.0 : 0.0;
      uniforms.uLightTheme.value = lightTheme ? 1.0 : 0.0;
      uniforms.uCenter.value.set(centerX, centerY);
      uniforms.uBoundsHalf.value.set(
        boundsHalfX ?? WORLD_GRID_HALF,
        boundsHalfY ?? WORLD_GRID_HALF
      );

      if (is3D) {
        const r = Math.max(15, orbitRadius || 25);
        uniforms.uFadeStart.value = r * 1.4;
        uniforms.uFadeEnd.value = Math.min(WORLD_GRID_HALF, r * 4.5);
      }
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}
