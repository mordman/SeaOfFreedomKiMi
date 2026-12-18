// ============================================================
// Sea of Freedom — Этап 1
// src/ocean.js — шейдерный океан на волнах Герстнера (GLSL) с
// ТОЧНОЙ JS-репликацией математики: getWaveHeight(x,z,time) и
// getWaveNormal(x,z,time). Пена на гребнях, солнечные блики,
// френелевское отражение неба, зависимость от ветра.
// ============================================================
import * as THREE from 'three';
import { G, SETTINGS } from './config.js';

export const NW = 4; // количество суммируемых волн

// Описание волны: { dx, dz (направление, единичный вектор), k (2π/L),
// c (фазовая скорость √(g/k)), a (амплитуда, м), Q (крутизна Герстнера), ph (фаза) }

// ---------- Точная JS-функция высоты волны в точке (x, z) ----------
// Горизонтальное смещение Герстнера инвертируется тремя итерациями
// фиксированной точки, чтобы высота соответствовала видимому шейдеру.
export function getWaveHeight(x, z, time, waves) {
  let px = x, pz = z;
  for (let it = 0; it < 3; it++) {
    let dx = 0, dz = 0;
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const f = w.k * (w.dx * px + w.dz * pz - w.c * time) + w.ph;
      const C = Math.cos(f);
      dx += w.Q * w.a * w.dx * C;
      dz += w.Q * w.a * w.dz * C;
    }
    px = x - dx; pz = z - dz;
  }
  let y = 0;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const f = w.k * (w.dx * px + w.dz * pz - w.c * time) + w.ph;
    y += w.a * Math.sin(f);
  }
  return y;
}

export function getWaveNormal(x, z, time, waves, out = new THREE.Vector3()) {
  let px = x, pz = z;
  for (let it = 0; it < 3; it++) {
    let dx = 0, dz = 0;
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const f = w.k * (w.dx * px + w.dz * pz - w.c * time) + w.ph;
      const C = Math.cos(f);
      dx += w.Q * w.a * w.dx * C;
      dz += w.Q * w.a * w.dz * C;
    }
    px = x - dx; pz = z - dz;
  }
  let tx = 1, ty = 0, tz = 0, bx = 0, by = 0, bz = 1;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const f = w.k * (w.dx * px + w.dz * pz - w.c * time) + w.ph;
    const S = Math.sin(f), C = Math.cos(f);
    const s = w.Q * w.k * w.a;
    tx += -w.dx * w.dx * s * S;
    ty += w.dx * s * C;
    tz += -w.dx * w.dz * s * S;
    bx += -w.dx * w.dz * s * S;
    by += w.dz * s * C;
    bz += -w.dz * w.dz * s * S;
  }
  // N = B × T
  out.set(by * tz - bz * ty, bz * tx - bx * tz, bx * ty - by * tx).normalize();
  return out;
}

const VERT = /* glsl */`
  #define NW ${NW}
  uniform float uTime;
  uniform vec2 uCenter;
  uniform vec4 uWaveA[NW]; // (dirX, dirZ, k, c)
  uniform vec4 uWaveB[NW]; // (amplitude, Q, phase, 0)
  uniform float uWindN;    // нормированный ветер 0..1.5
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vFoam;
  varying float vH;

  void main() {
    vec2 xz = vec2(position.x + uCenter.x, position.z + uCenter.y);
    vec3 disp = vec3(0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 binormal = vec3(0.0, 0.0, 1.0);
    for (int i = 0; i < NW; i++) {
      vec2 d = uWaveA[i].xy;
      float k = uWaveA[i].z;
      float c = uWaveA[i].w;
      float a = uWaveB[i].x;
      float Q = uWaveB[i].y;
      float ph = uWaveB[i].z;
      float f = k * (dot(d, xz) - c * uTime) + ph;
      float S = sin(f), C = cos(f);
      disp.x += Q * a * d.x * C;
      disp.z += Q * a * d.y * C;
      disp.y += a * S;
      float st = Q * k * a;
      tangent  += vec3(-d.x * d.x * st * S, d.x * st * C, -d.x * d.y * st * S);
      binormal += vec3(-d.x * d.y * st * S, d.y * st * C, -d.y * d.y * st * S);
    }
    vec3 wp = vec3(xz.x, 0.0, xz.y) + disp;
    vNormal = normalize(cross(binormal, tangent));
    // Пена: якобиан горизонтального отображения (сжатие гребней)
    float J = tangent.x * binormal.z - tangent.z * binormal.x;
    vFoam = clamp((1.0 - J - 0.42) * 1.5, 0.0, 1.0) * clamp(uWindN, 0.3, 1.0);
    vH = disp.y;
    vWorldPos = wp;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const FRAG = /* glsl */`
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vFoam;
  varying float vH;

  vec3 skyColor(vec3 rd) {
    float h = clamp(rd.y, 0.0, 1.0);
    vec3 col = mix(uHorizon, uZenith, pow(h, 0.55));
    float sd = max(dot(rd, uSunDir), 0.0);
    col += uSunColor * (pow(sd, 700.0) * 3.0 + pow(sd, 14.0) * 0.16);
    return col;
  }

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 R = reflect(-V, N);
    R.y = max(R.y, 0.03);
    vec3 refl = skyColor(normalize(R));
    float tint = clamp(vH * 0.22 + 0.42, 0.0, 1.0);
    vec3 water = mix(uDeep, uShallow, tint);
    vec3 col = mix(water, refl, clamp(fres * 1.55, 0.0, 1.0));
    vec3 H = normalize(uSunDir + V);
    float spec = pow(max(dot(N, H), 0.0), 340.0);
    col += uSunColor * spec * 2.4;
    float foam = clamp(vFoam, 0.0, 1.0);
    col = mix(col, vec3(0.92, 0.97, 0.95), foam);
    float dist = length(cameraPosition - vWorldPos);
    col = mix(col, uFogColor, smoothstep(uFogNear, uFogFar, dist));
    gl_FragColor = vec4(col, 1.0);
  }
`;

const BASE_L = [64, 36, 20, 11];        // длины волн, м
const BASE_A = [1.05, 0.62, 0.40, 0.20]; // амплитуды, м
const BASE_ST = [0.16, 0.13, 0.10, 0.07]; // крутизна Q*k*a
const SPREAD = [-0.38, 0.31, -0.16, 0.55]; // разброс направлений вокруг ветра, рад

export class Ocean {
  constructor(scene, settings) {
    this.scene = scene;
    this.settings = settings;
    this.time = 0;
    this.waves = [];
    this.wind = new THREE.Vector3();

    const SIZE = 1600, SEG = 200;
    const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    this.step = SIZE / SEG;

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uTime: { value: 0 },
        uCenter: { value: new THREE.Vector2() },
        uWaveA: { value: Array.from({ length: NW }, () => new THREE.Vector4()) },
        uWaveB: { value: Array.from({ length: NW }, () => new THREE.Vector4()) },
        uWindN: { value: 1 },
        uSunDir: { value: new THREE.Vector3(0.42, 0.58, -0.7).normalize() },
        uSunColor: { value: new THREE.Color(0xfff0d8) },
        uDeep: { value: new THREE.Color(0x0a3d4d) },
        uShallow: { value: new THREE.Color(0x177a82) },
        uHorizon: { value: new THREE.Color(0xcfe8f2) },
        uZenith: { value: new THREE.Color(0x4f8fc0) },
        uFogColor: { value: new THREE.Color(0xcfe4ee) },
        uFogNear: { value: 260 },
        uFogFar: { value: 1350 }
      }
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    this.rebuildWaves();
  }

  // Пересборка параметров волн из текущих настроек ветра (вызывать при изменении).
  rebuildWaves() {
    const a = this.settings.windDirection * Math.PI / 180;
    const windFactor = Math.min(1.6, Math.max(0.25, this.settings.windSpeed / 9));
    const wx = Math.cos(a), wz = Math.sin(a);
    this.wind.set(wx, 0, wz).multiplyScalar(this.settings.windSpeed);
    this.waves.length = 0;
    for (let i = 0; i < NW; i++) {
      const ang = a + SPREAD[i];
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const k = (2 * Math.PI) / BASE_L[i];
      const amp = BASE_A[i] * this.settings.waveScale * windFactor;
      const st = BASE_ST[i] * this.settings.waveScale; // Q*k*a
      const Q = (k * amp) > 1e-5 ? st / (k * amp) : 0;
      const c = Math.sqrt(G / k);
      this.waves.push({ dx, dz, k, c, a: amp, Q, ph: i * 1.7 });
    }
    // Копируем в uniform-ы
    for (let i = 0; i < NW; i++) {
      const w = this.waves[i];
      this.material.uniforms.uWaveA.value[i].set(w.dx, w.dz, w.k, w.c);
      this.material.uniforms.uWaveB.value[i].set(w.a, w.Q, w.ph, 0);
    }
    this.material.uniforms.uWindN.value = windFactor;
  }

  update(dt, centerPos) {
    this.time += dt;
    this.rebuildWaves();
    this.material.uniforms.uTime.value = this.time;
    // Привязка сетки к центру со снапом на размер ячейки — нет «уплывания» вершин.
    const s = this.step;
    const cx = Math.round(centerPos.x / s) * s;
    const cz = Math.round(centerPos.z / s) * s;
    this.material.uniforms.uCenter.value.set(cx, cz);
  }

  getHeight(x, z) {
    return getWaveHeight(x, z, this.time, this.waves);
  }

  getNormal(x, z, out = new THREE.Vector3()) {
    return getWaveNormal(x, z, this.time, this.waves, out);
  }

  // Смещение, нормаль и высота за один вызов (для плавучести).
  getInfo(x, z, out = { height: 0, nx: 0, ny: 1, nz: 0 }) {
    out.height = getWaveHeight(x, z, this.time, this.waves);
    getWaveNormal(x, z, this.time, this.waves, _n);
    out.nx = _n.x; out.ny = _n.y; out.nz = _n.z;
    return out;
  }

  getWind(out = new THREE.Vector3()) {
    return out.copy(this.wind);
  }
}

const _n = new THREE.Vector3();
