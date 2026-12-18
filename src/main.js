// ============================================================
// Sea of Freedom — Этап 1
// src/main.js — инициализация рендера (Three.js), физического
// мира (Rapier3D), освещения и неба, океана, кораблей и полигона,
// игрового цикла с фиксированным шагом физики, обработка
// управления (залпы, руль, паруса, режимы камеры).
// ============================================================
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { FIXED_DT, SETTINGS, AMMO, AMMO_ORDER, PLAYER_CONFIG, ENEMY_CONFIG, windVecFromSettings } from './config.js';
import { Ocean } from './ocean.js';
import { Particles } from './particles.js';
import { Ship } from './ship.js';
import { Destruction } from './destruction.js';
import { Ballistics } from './ballistics.js';
import { PlayerController } from './player.js';
import { EnemyBrain } from './ai.js';
import { UI } from './ui.js';

const SUN_DIR = new THREE.Vector3(0.42, 0.58, -0.7).normalize();

async function boot() {
  await RAPIER.init();
  const app = document.getElementById('app');

  // ---------- Рендер ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xcfe8f2, 260, 1350);
  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 4200);

  // ---------- Небо (градиентный купол с солнцем) ----------
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(2600, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSunDir: { value: SUN_DIR.clone() },
        uSunColor: { value: new THREE.Color(0xfff0d8) },
        uHorizon: { value: new THREE.Color(0xcfe8f2) },
        uZenith: { value: new THREE.Color(0x3f7fb8) },
        uFog: { value: new THREE.Color(0xcfe8f2) }
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir, uSunColor, uHorizon, uZenith, uFog;
        varying vec3 vDir;
        void main() {
          vec3 nd = normalize(vDir);
          vec3 col = mix(uHorizon, uZenith, smoothstep(-0.02, 0.55, nd.y));
          float sd = max(dot(nd, uSunDir), 0.0);
          col += uSunColor * (pow(sd, 800.0) * 5.0 + pow(sd, 16.0) * 0.15);
          col = mix(col, uFog, smoothstep(0.02, -0.12, nd.y));
          gl_FragColor = vec4(col, 1.0);
        }
      `
    })
  );
  sky.frustumCulled = false;
  scene.add(sky);

  // ---------- Освещение ----------
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 60;
  sun.shadow.camera.far = 900;
  sun.shadow.camera.left = -75;
  sun.shadow.camera.right = 75;
  sun.shadow.camera.top = 75;
  sun.shadow.camera.bottom = -75;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.4;
  scene.add(sun);
  scene.add(sun.target);
  scene.add(new THREE.HemisphereLight(0xbfd9e8, 0x2c3f4a, 0.55));

  // ---------- Физика ----------
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = FIXED_DT;

  // ---------- Мир ----------
  const ocean = new Ocean(scene, SETTINGS);
  const particles = new Particles(scene, ocean);

  let destruction, ballistics, playerShip, enemyShip, player, brain;

  const ui = new UI({
    settings: SETTINGS,
    onRepairAll: () => {
      destruction.repairAll();
      ui.notify('Все корабли полностью отремонтированы', 'good');
    },
    onReset: () => resetPolygon(),
    onFlagChange: (id) => { playerShip.setFlag(id); }
  });
  const notify = (m, c) => ui.notify(m, c);

  destruction = new Destruction(scene, RAPIER, world, ocean, particles, notify);

  playerShip = new Ship(RAPIER, world, scene, PLAYER_CONFIG, { isPlayer: true, flag: SETTINGS.flag });
  enemyShip = new Ship(RAPIER, world, scene, ENEMY_CONFIG, { isPlayer: false, flag: 'pirates' });
  destruction.registerShip(playerShip);
  destruction.registerShip(enemyShip);

  ballistics = new Ballistics(scene, ocean, particles, destruction);
  playerShip.ballistics = ballistics;
  enemyShip.ballistics = ballistics;
  playerShip.particles = particles;
  enemyShip.particles = particles;

  playerShip.reset(new THREE.Vector3(0, 0.15, 0), 0);
  enemyShip.reset(new THREE.Vector3(150, 0.15, -55), -Math.PI / 2);
  playerShip.initial = { pos: new THREE.Vector3(0, 0.15, 0), yaw: 0 };
  enemyShip.initial = { pos: new THREE.Vector3(150, 0.15, -55), yaw: -Math.PI / 2 };

  const keys = new Set();
  player = new PlayerController(camera, renderer.domElement, playerShip, keys, ui);
  brain = new EnemyBrain(enemyShip, playerShip, SETTINGS, ui);

  // Отладочный доступ из консоли браузера
  window.SOF = { playerShip, enemyShip, destruction, ballistics, ocean, world, ui, SETTINGS };

  function resetPolygon() {
    destruction.resetAll();
    ballistics.reset();
    playerShip.reset(playerShip.initial.pos, playerShip.initial.yaw);
    enemyShip.reset(enemyShip.initial.pos, enemyShip.initial.yaw);
    brain.reset();
    ui.notify('Полигон сброшен: корабли и позиции восстановлены', 'info');
  }

  function fireBroadside(side) {
    const aim = enemyShip.sunk ? null : enemyShip.aimPointWorld(new THREE.Vector3());
    const n = playerShip.fireBroadside(side, aim);
    if (n === 0) {
      ui.notify(aim ? 'Батарея перезаряжается или цель вне сектора обстрела' : 'Батарея перезаряжается', 'warn');
    }
  }

  function setSails(v) {
    const clamped = Math.max(0, Math.min(1, v));
    playerShip.sailSet = clamped;
    ui.notify(clamped <= 0 ? 'Паруса убраны — корабль теряет ход' : `Паруса: ${Math.round(clamped * 100)}%`, 'info');
  }

  function cycleAmmo() {
    const idx = AMMO_ORDER.indexOf(SETTINGS.ammo);
    SETTINGS.ammo = AMMO_ORDER[(idx + 1) % AMMO_ORDER.length];
    const def = AMMO[SETTINGS.ammo];
    ui.notify(`Заряжаем: ${def.label} (${def.hint})`, 'info');
  }

  // ---------- Управление ----------
  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.target.tagName)) return;
    keys.add(e.code);
    if (e.repeat) return;
    switch (e.code) {
      case 'KeyC': player.toggleMode(); break;
      case 'KeyQ': fireBroadside(-1); break;
      case 'KeyE': fireBroadside(1); break;
      case 'KeyT': cycleAmmo(); break;
      case 'KeyR': setSails(playerShip.sailSet + 0.25); break;
      case 'KeyF': setSails(playerShip.sailSet - 0.25); break;
      default: break;
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  // ---------- Постобработка ----------
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight), 0.27, 0.55, 0.85);
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  function onResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
    particles.setRenderScale(renderer.domElement.height * 0.96);
  }
  window.addEventListener('resize', onResize);
  onResize();

  // ---------- Игровой цикл ----------
  const clock = new THREE.Clock();
  const wind = new THREE.Vector3();
  let acc = 0;
  let fpsFrames = 0, fpsTime = 0, fps = 0;
  let firstFrame = true;

  function frame() {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, clock.getDelta());
    acc += dt;

    // Физика фиксированным шагом
    let steps = 0;
    while (acc >= FIXED_DT && steps < 3) {
      windVecFromSettings(wind);
      playerShip.rudderInput = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      brain.update(FIXED_DT);
      playerShip.preStep(FIXED_DT, ocean, wind);
      enemyShip.preStep(FIXED_DT, ocean, wind);
      world.step();
      ballistics.update(FIXED_DT);
      destruction.update(FIXED_DT);
      acc -= FIXED_DT;
      steps++;
    }
    if (steps === 3) acc = 0;

    // Визуальный кадр
    ocean.update(dt, playerShip.group.position);
    ocean.getWind(wind);
    playerShip.postStep(dt, ocean, wind);
    enemyShip.postStep(dt, ocean, wind);
    particles.update(dt, wind);
    player.update(dt);

    sky.position.copy(camera.position);
    const sp = playerShip.group.position;
    sun.position.set(sp.x + SUN_DIR.x * 380, sp.y + SUN_DIR.y * 380, sp.z + SUN_DIR.z * 380);
    sun.target.position.copy(sp);
    bloomPass.enabled = SETTINGS.bloom;

    fpsFrames++; fpsTime += dt;
    if (fpsTime > 0.5) { fps = Math.round(fpsFrames / fpsTime); fpsFrames = 0; fpsTime = 0; }

    if (playerShip.justSunk) {
      playerShip.justSunk = false;
      ui.notify('Наш корабль затонул! «Починить все корабли» поднимет его со дна', 'bad');
    }
    if (enemyShip.justSunk) {
      enemyShip.justSunk = false;
      ui.notify('Вражеский корабль затонул! Полигон зачищен', 'good');
    }

    ui.update({
      speed: playerShip.speedKnots(),
      sails: playerShip.sailSet,
      rudder: playerShip.rudderAngle * 57.29578,
      windMs: SETTINGS.windSpeed,
      windDeg: SETTINGS.windDirection,
      hull: playerShip.hullIntegrity(),
      water: playerShip.waterPercent(),
      leaks: playerShip.leaks.length,
      gunsPort: playerShip.gunsReady(-1),
      gunsStar: playerShip.gunsReady(1),
      enemySunk: enemyShip.sunk,
      mode: player.mode,
      locked: player.locked,
      nearWheel: player.nearWheel,
      fps
    });

    composer.render();

    if (firstFrame) {
      firstFrame = false;
      const loading = document.getElementById('loading');
      if (loading) {
        loading.style.opacity = '0';
        setTimeout(() => loading.remove(), 750);
      }
      ui.notify('Добро пожаловать на полигон! Q/E — бортовые залпы, C — камера капитана', 'info');
    }
  }
  frame();
}

boot().catch((err) => {
  console.error(err);
  const loading = document.getElementById('loading');
  if (loading) loading.innerHTML = `<div style="color:#ff8a7d">Ошибка инициализации: ${err.message}</div>`;
});
