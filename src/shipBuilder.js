// ============================================================
// Sea of Freedom — Этап 1
// src/shipBuilder.js — процедурная постройка парусного фрегата:
// киль, шпангоуты, секции обшивки, вельсы, транец, штевни, палубы,
// надстройки, мачты с парусами и такелажем, орудия с портами,
// штурвал, руль, флаг, мелкий декор (бочки, ящики, шлюпка, фонари).
// Каждая секция обшивки — отдельный меш со своим AABB (ship-local),
// здоровьем и сопротивлением: она может быть выбита снарядом.
// ============================================================
import * as THREE from 'three';
import { makeSailCanvas, makeFlagTexture } from './textures.js';

// ---------- Кривые обводов (t: 0 — нос, 1 — корма) ----------
const BEAM_PTS = [
  { t: 0.00, v: 0.13 }, { t: 0.06, v: 0.45 }, { t: 0.16, v: 0.82 },
  { t: 0.30, v: 0.98 }, { t: 0.50, v: 1.00 }, { t: 0.70, v: 0.94 },
  { t: 0.88, v: 0.80 }, { t: 1.00, v: 0.60 }
];
const KEEL_PTS = [
  { t: 0.00, v: -0.62 }, { t: 0.10, v: -0.93 }, { t: 0.28, v: -1.00 },
  { t: 0.72, v: -1.00 }, { t: 0.90, v: -0.96 }, { t: 1.00, v: -0.84 }
];
const DECK_PTS = [
  { t: 0.00, v: 3.35 }, { t: 0.12, v: 2.85 }, { t: 0.42, v: 2.20 },
  { t: 0.62, v: 2.25 }, { t: 0.85, v: 2.75 }, { t: 1.00, v: 3.25 }
];

function catmull1d(pts, t) {
  t = Math.max(pts[0].t, Math.min(pts[pts.length - 1].t, t));
  let i = 0;
  while (i < pts.length - 2 && t > pts[i + 1].t) i++;
  const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1];
  const p3 = pts[Math.min(pts.length - 1, i + 2)];
  const u = (t - p1.t) / (p2.t - p1.t);
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * (
    2 * p1.v + (-p0.v + p2.v) * u +
    (2 * p0.v - 5 * p1.v + 4 * p2.v - p3.v) * u2 +
    (-p0.v + 3 * p1.v - 3 * p2.v + p3.v) * u3
  );
}

export function makeCurves(config) {
  const halfL = config.length / 2;
  const halfBeam = config.beam / 2;
  const draft = config.draft;
  return {
    halfL,
    halfBeam,
    draft,
    W: (t) => catmull1d(BEAM_PTS, t) * halfBeam,
    keelY: (t) => catmull1d(KEEL_PTS, t) * draft,
    deckY: (t) => catmull1d(DECK_PTS, t),
    railY: (t) => catmull1d(DECK_PTS, t) + 1.85,
    zOfT: (t) => halfL * (1 - 2 * t),
    tOfZ: (z) => Math.max(0, Math.min(1, (halfL - z) / (2 * halfL))),
    tumble: (y) => 1 - 0.055 * Math.max(0, Math.min(1, (y - 0.6) / 3.2))
  };
}

// ---------- Геометрия полосы обшивки (грид по t и высоте) ----------
function sideStripGeometry(c, sign, t0, t1, yLowFn, yHighFn, outset = 0, nz = 4, ny = 2) {
  const pos = [], uv = [], idx = [];
  const z0 = c.zOfT(t0), z1 = c.zOfT(t1);
  for (let iz = 0; iz <= nz; iz++) {
    const t = t0 + (t1 - t0) * (iz / nz);
    const z = c.zOfT(t);
    const u = (z - z0) / Math.max(0.001, z1 - z0);
    for (let iy = 0; iy <= ny; iy++) {
      const yLo = yLowFn(t), yHi = yHighFn(t);
      const y = yLo + (yHi - yLo) * (iy / ny);
      const x = sign * (c.W(t) * c.tumble(y) + outset);
      pos.push(x, y, z);
      uv.push(u * Math.abs(z1 - z0) / 6, (y - yLo) / Math.max(0.5, yHi - yLo));
    }
  }
  const row = ny + 1;
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      const a = iz * row + iy, b = a + 1, d = a + row, e = d + 1;
      if (sign > 0) idx.push(a, d, b, b, d, e);
      else idx.push(a, b, d, b, e, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// ---------- Корпус ----------
const BAND_DEF = [
  { yLow: (c, t) => c.keelY(t), yHigh: () => -0.85, health: 150, res: 52000, below: true },
  { yLow: () => -0.85, yHigh: () => 0.7, health: 130, res: 46000, below: true },
  { yLow: () => 0.7, yHigh: (c, t) => c.deckY(t), health: 120, res: 42000, below: false },
  { yLow: (c, t) => c.deckY(t), yHigh: (c, t) => c.railY(t), health: 85, res: 26000, below: false }
];
const NST = 15;

export function buildHull(ship) {
  const c = ship.curves;
  const L = c.halfL * 2;

  // Киль (силовой набор, не разрушается на Этапе 1)
  const keel = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.55, L * 0.82), ship.mats.frame);
  keel.position.set(0, c.keelY(0.5) - 0.18, 0);
  ship.group.add(keel);

  // Шпангоуты — видны сквозь пробоины, их разрушение ослабляет обшивку
  const frameIdx = [1, 3, 5, 7, 9, 11, 13];
  for (const i of frameIdx) {
    const t = i / NST;
    const h = c.deckY(t) - c.keelY(t);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(c.W(t) * 2 * 0.86, h, 0.28), ship.mats.frame);
    mesh.position.set(0, c.keelY(t) + h / 2, c.zOfT(t));
    ship.group.add(mesh);
    ship.addSection(mesh, {
      kind: 'panel', isFrame: true, band: -1, side: 0, station: i,
      health: 260, resistance: 52000, belowWater: false, frame: true
    });
  }

  // Пояса обшивки по бортам
  for (let b = 0; b < 4; b++) {
    const def = BAND_DEF[b];
    for (let i = 0; i < NST; i++) {
      for (const sign of [1, -1]) {
        const geo = sideStripGeometry(c, sign, i / NST, (i + 1) / NST, (t) => def.yLow(c, t), (t) => def.yHigh(c, t));
        const mesh = new THREE.Mesh(geo, ship.mats.hull);
        ship.group.add(mesh);
        ship.addSection(mesh, {
          kind: 'panel', band: b, side: sign, station: i,
          health: def.health, resistance: def.res, belowWater: def.below
        });
      }
    }
  }

  // Вельсы (продольные усиленные планшири)
  for (const wy of [0.95, 2.62]) {
    for (let i = 0; i < NST; i += 2) {
      for (const sign of [1, -1]) {
        const geo = sideStripGeometry(c, sign, i / NST, (i + 2) / NST,
          () => wy - 0.09, () => wy + 0.09, 0.09, 3, 1);
        const mesh = new THREE.Mesh(geo, ship.mats.wale);
        ship.group.add(mesh);
        ship.addSection(mesh, {
          kind: 'panel', wale: true, band: 2, side: sign, station: i,
          health: 70, resistance: 15000, belowWater: false
        });
      }
    }
  }

  // Штевень (нос) и старнпост (корма)
  const stemLen = Math.hypot(c.deckY(0) + 0.6 - c.keelY(0), 1.1);
  const stem = new THREE.Mesh(new THREE.BoxGeometry(0.5, stemLen, 0.42), ship.mats.frame);
  stem.position.set(0, (c.deckY(0) + 0.6 + c.keelY(0)) / 2, c.zOfT(0) + 0.12);
  stem.rotation.x = 0.24;
  ship.group.add(stem);
  ship.addSection(stem, { kind: 'panel', band: 2, side: 0, station: 0, health: 220, resistance: 48000, aabb: { min: [-0.5, c.keelY(0) - 0.5, c.halfL - 0.2], max: [0.5, c.deckY(0) + 0.9, c.halfL + 0.6] } });

  const postLen = Math.hypot(c.deckY(1) - c.keelY(1), 0.8);
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.45, postLen, 0.4), ship.mats.frame);
  post.position.set(0, (c.deckY(1) + c.keelY(1)) / 2, c.zOfT(1) - 0.15);
  post.rotation.x = -0.18;
  ship.group.add(post);
  ship.addSection(post, { kind: 'panel', band: 2, side: 0, station: NST, health: 200, resistance: 42000, aabb: { min: [-0.45, c.keelY(1) - 0.4, -c.halfL - 0.6], max: [0.45, c.deckY(1) + 0.4, -c.halfL + 0.2] } });

  // Транец (корма) с окнами каюты
  const tw = c.W(1) * 2 * 0.98;
  const bands = [
    { y0: c.keelY(1), y1: -0.3, below: true },
    { y0: -0.3, y1: c.deckY(1), below: false },
    { y0: c.deckY(1), y1: c.deckY(1) + 1.55, below: false }
  ];
  bands.forEach((bnd, bi) => {
    const h = bnd.y1 - bnd.y0;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(tw, h, 0.3), ship.mats.hull);
    mesh.position.set(0, (bnd.y0 + bnd.y1) / 2, c.zOfT(1) + 0.16);
    ship.group.add(mesh);
    if (bi === 2) {
      // Окна кормовой галереи
      for (let wi = -2; wi <= 2; wi++) {
        const win = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.75), ship.mats.window);
        win.position.set(wi * (tw / 5.6), 0, 0.18);
        win.rotation.y = Math.PI;
        mesh.add(win);
      }
      // Кормовой фонарь
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), ship.mats.lantern);
      lamp.position.set(0, h / 2 + 0.25, 0);
      mesh.add(lamp);
    }
    ship.addSection(mesh, {
      kind: 'panel', transom: true, band: bi, side: 0, station: NST + 1,
      health: [130, 120, 100][bi], resistance: 36000, belowWater: bnd.below
    });
  });
}

// ---------- Палубы, надстройки, интерьер ----------
export function buildDecks(ship) {
  const c = ship.curves;
  const cfg = ship.config;

  const deckPanel = (t0, t1, yFn) => {
    const tm = (t0 + t1) / 2;
    const zA = c.zOfT(t0), zB = c.zOfT(t1);
    const len = Math.abs(zB - zA) + 0.04;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(c.W(tm) * 2 * 0.97 + 0.04, 0.14, len), ship.mats.deck);
    mesh.position.set(0, yFn(tm) + 0.07, (zA + zB) / 2);
    ship.group.add(mesh);
    ship.addSection(mesh, { kind: 'deck', station: Math.round(tm * 14), health: 100, resistance: 26000 });
  };

  // Верхняя палуба по всей длине
  for (let i = 0; i < 14; i++) deckPanel(i / 14, (i + 1) / 14, (t) => c.deckY(t));
  // Бак и шканцы
  const [fc0, fc1] = cfg.fcT, [qd0, qd1] = cfg.qdT;
  const fcN = 3, qdN = 5;
  for (let i = 0; i < fcN; i++) deckPanel(fc0 + (fc1 - fc0) * i / fcN, fc0 + (fc1 - fc0) * (i + 1) / fcN, (t) => c.deckY(t) + 1.02);
  for (let i = 0; i < qdN; i++) deckPanel(qd0 + (qd1 - qd0) * i / qdN, qd0 + (qd1 - qd0) * (i + 1) / qdN, (t) => c.deckY(t) + 1.5);

  // Фронтальные переборки надстроек с дверными проёмами
  const bulkhead = (t, rise) => {
    const z = c.zOfT(t);
    const totalW = c.W(t) * 2 * 0.9;
    const sideW = (totalW - 1.5) / 2;
    for (const s of [1, -1]) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sideW, rise, 0.2), ship.mats.frame);
      mesh.position.set(s * (1.5 / 2 + sideW / 2), c.deckY(t) + rise / 2, z);
      ship.group.add(mesh);
      ship.addSection(mesh, { kind: 'deck', bulkhead: true, health: 70, resistance: 16000 });
    }
    // Трап между палубами
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.1, 2.9), ship.mats.deck);
    ramp.position.set(0, c.deckY(t) + rise / 2, z + (t < 0.5 ? 1.3 : -1.3));
    ramp.rotation.x = Math.atan2(rise, 2.6) * (t < 0.5 ? 1 : -1);
    ship.group.add(ramp);
  };
  bulkhead(fc1, 1.02);
  bulkhead(qd0, 1.5);

  // Бимсы под палубой (видны сквозь пробоины в палубе)
  for (let i = 2; i < 13; i += 2) {
    const t = i / 14;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(c.W(t) * 2 * 0.82, 0.2, 0.28), ship.mats.frame);
    beam.position.set(0, c.deckY(t) - 0.32, c.zOfT(t));
    ship.group.add(beam);
  }
}

export function buildInterior(ship) {
  const c = ship.curves;
  // Настил второго дна трюма
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(c.halfBeam * 2 * 0.72, 0.14, c.halfL * 2 * 0.62),
    ship.mats.frame
  );
  floor.position.set(0, -1.55, 0);
  ship.group.add(floor);

  // Груз в трюме — виден через пробоины ниже ватерлинии
  const cargo = [
    ['barrel', -2.2, -6], ['crate', 2.1, -4.5], ['barrel', 2.4, -8],
    ['crate', -2.4, -11], ['barrel', -2.5, -1.5], ['crate', 2.2, 0]
  ];
  for (const [type, x, z] of cargo) {
    const mesh = type === 'barrel'
      ? new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.95, 12), ship.mats.deck)
      : new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85), ship.mats.deck);
    mesh.position.set(x, -1.0, z);
    ship.group.add(mesh);
    ship.addSection(mesh, { kind: 'prop', prop: type, health: 30, resistance: 4000 });
  }
}

// ---------- Рангоут, такелаж, паруса ----------
export function buildMasts(ship) {
  const c = ship.curves;

  for (const m of ship.config.masts) {
    const t = c.tOfZ(m.z);
    const baseY = c.deckY(t);
    const group = new THREE.Group();
    group.position.set(0, baseY, m.z);
    ship.group.add(group);

    const lower = new THREE.Mesh(
      new THREE.CylinderGeometry(m.rBottom * 0.74, m.rBottom, m.lower, 10), ship.mats.mast);
    lower.position.y = m.lower / 2;
    group.add(lower);
    const top = new THREE.Mesh(
      new THREE.CylinderGeometry(m.rTop, m.rBottom * 0.74, m.top - m.lower, 8), ship.mats.mast);
    top.position.y = m.lower + (m.top - m.lower) / 2;
    group.add(top);
    const mars = new THREE.Mesh(new THREE.CylinderGeometry(0.78, 0.78, 0.1, 12), ship.mats.deck);
    mars.position.y = m.lower;
    group.add(mars);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.32, 8), ship.mats.frame);
    cap.position.y = m.top;
    group.add(cap);

    // Ванты (visual)
    const shroudPts = [];
    const sx = c.W(t) * 0.84;
    for (const sign of [1, -1]) {
      const lines = m.name.startsWith('Бизань') ? 2 : 3;
      for (let i = 0; i < lines; i++) {
        shroudPts.push(
          sign * sx, 1.1, (i - (lines - 1) / 2) * 1.1 + (i - 1) * 0.6,
          0, m.lower * 0.94, 0
        );
      }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(shroudPts, 3));
    group.add(new THREE.LineSegments(sg, ship.mats.rope));

    const entry = {
      name: m.name, group, m,
      basePos: new THREE.Vector3(0, baseY, m.z),
      baseQuat: new THREE.Quaternion(),
      height: m.top, radius: m.rBottom,
      topY: baseY + m.top, alive: true,
      fallenBody: null, sails: []
    };

    // Реф-бакштаг? Нет: рей и паруса
    for (const yd of m.yards) {
      const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, yd.w, 8), ship.mats.mast);
      yard.rotation.z = Math.PI / 2;
      yard.position.y = yd.y;
      group.add(yard);

      if (yd.sail) {
        const s = yd.sail;
        const canvasObj = makeSailCanvas(ship.config.woodSeed + yd.y);
        const mat = new THREE.MeshStandardMaterial({
          map: canvasObj.texture, side: THREE.DoubleSide,
          roughness: 0.92, metalness: 0, alphaTest: 0.4
        });
        const geo = new THREE.PlaneGeometry(s.w, s.top - s.bot, 12, 8);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(0, (s.top + s.bot) / 2, 0.62);
        mesh.castShadow = true;
        group.add(mesh);

        const sail = {
          mast: entry, mesh, canvasObj, mat,
          w: s.w, h: s.top - s.bot,
          area: s.w * (s.top - s.bot),
          top: baseY + s.top, bot: baseY + s.bot,
          holes: 0, alive: true,
          base: Float32Array.from(geo.attributes.position.array),
          flutter: Math.random() * 10
        };
        entry.sails.push(sail);
        ship.sails.push(sail);
        ship.addSection(mesh, {
          kind: 'sail', ref: sail, health: 1, resistance: 0,
          aabb: { min: [-s.w / 2 - 0.6, baseY + s.bot - 0.3, m.z - 0.9], max: [s.w / 2 + 0.6, baseY + s.top + 0.4, m.z + 1.3] },
          meshHidden: false
        });
      }
    }

    // Бизань: латинское (гафельное) парусное вооружение
    if (m.gaff) {
      const gf = m.gaff;
      const P1 = new THREE.Vector3(0, gf.peakY, 0);
      const P2 = new THREE.Vector3(0, gf.endY, gf.endZ);
      const dir = P2.clone().sub(P1);
      const len = dir.length();
      const spar = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, len, 8), ship.mats.mast);
      spar.position.copy(P1).add(P2).multiplyScalar(0.5);
      spar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      group.add(spar);
      const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, Math.abs(gf.sailEndZ) + 0.6, 8), ship.mats.mast);
      boom.rotation.x = Math.PI / 2;
      boom.position.set(0, gf.sailBotY - 0.55, gf.sailEndZ / 2);
      group.add(boom);

      const canvasObj = makeSailCanvas(ship.config.woodSeed + 3);
      const mat = new THREE.MeshStandardMaterial({
        map: canvasObj.texture, side: THREE.DoubleSide,
        roughness: 0.92, metalness: 0, alphaTest: 0.4
      });
      const verts = new Float32Array([
        0, gf.sailTopY, 0.35,
        0, gf.sailBotY, 0.35,
        0, gf.sailBotY + (gf.sailTopY - gf.sailBotY) * 0.28, gf.sailEndZ
      ]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0]), 2));
      geo.setIndex([0, 1, 2]);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      group.add(mesh);
      const sail = {
        mast: entry, mesh, canvasObj, mat,
        w: Math.abs(gf.sailEndZ), h: gf.sailTopY - gf.sailBotY,
        area: gf.area, top: baseY + gf.sailTopY, bot: baseY + gf.sailBotY,
        holes: 0, alive: true, flat: true
      };
      entry.sails.push(sail);
      ship.sails.push(sail);
      ship.addSection(mesh, {
        kind: 'sail', ref: sail, health: 1, resistance: 0,
        aabb: { min: [-1.2, baseY + gf.sailBotY - 0.4, m.z + gf.sailEndZ - 0.6], max: [1.2, baseY + gf.sailTopY + 0.4, m.z + 0.6] }
      });
    }

    const zMin = m.z - 1.35 + (m.gaff ? Math.min(0, m.gaff.sailEndZ) - 0.8 : 0);
    ship.addSection(group, {
      kind: 'mast', ref: entry, health: 220, resistance: 95000,
      aabb: { min: [-1.35, baseY - 0.4, zMin], max: [1.35, baseY + m.top + 0.4, m.z + 1.35] }
    });
    ship.masts.push(entry);
    ship.avoid.push({ x: 0, z: m.z, r: 0.75 });
  }

  // Бушприт
  const t0 = 0;
  const bowY = c.deckY(t0) + 1.1;
  const bsGroup = new THREE.Group();
  bsGroup.position.set(0, bowY, c.zOfT(t0) + 0.3);
  bsGroup.rotation.x = -0.24;
  ship.group.add(bsGroup);
  const bsGeo = new THREE.CylinderGeometry(0.08, 0.17, 9.5, 8);
  bsGeo.rotateX(Math.PI / 2);
  bsGeo.translate(0, 0, 4.75);
  const spar = new THREE.Mesh(bsGeo, ship.mats.mast);
  bsGroup.add(spar);
  // Ванты бушприта (бакштаги)
  const bsPts = [];
  for (const sign of [1, -1]) {
    bsPts.push(sign * c.W(0.05) * 0.95, c.deckY(0.05) + 1.2, c.zOfT(0.05), 0, 0.1, 8.6);
  }
  const bsg = new THREE.BufferGeometry();
  bsg.setAttribute('position', new THREE.Float32BufferAttribute(bsPts, 3));
  bsGroup.add(new THREE.LineSegments(bsg, ship.mats.rope));

  const bsEntry = {
    name: 'Бушприт', group: bsGroup,
    basePos: bsGroup.position.clone(),
    baseQuat: bsGroup.quaternion.clone(),
    height: 9.5, radius: 0.15, topY: bowY + 3,
    alive: true, fallenBody: null, sails: []
  };
  ship.addSection(bsGroup, {
    kind: 'mast', ref: bsEntry, bowsprit: true, health: 120, resistance: 45000,
    aabb: { min: [-0.85, bowY - 0.6, c.halfL - 0.6], max: [0.85, bowY + 3.6, c.halfL + 9.2] }
  });
  ship.masts.push(bsEntry);
}

// ---------- Артиллерия ----------
export function buildGuns(ship) {
  const c = ship.curves;
  const cfg = ship.config;
  const zStart = c.zOfT(cfg.fcT[1]) + 1.6;
  const zEnd = c.zOfT(cfg.qdT[0]) - 2.2;
  const n = Math.max(2, cfg.gunsPerSide);

  for (const sign of [1, -1]) {
    for (let i = 0; i < n; i++) {
      const z = zStart + (zEnd - zStart) * (n === 1 ? 0.5 : i / (n - 1));
      const t = c.tOfZ(z);
      const dkY = c.deckY(t);
      const gx = sign * (c.W(t) - 1.05);

      // Орудийный порт (крышка люка)
      const lid = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.95, 1.15), ship.mats.lid);
      lid.position.set(sign * (c.W(t) * 0.99 + 0.02), dkY + 1.38, z);
      ship.group.add(lid);

      // Пушка: лафет + колёса + ствол
      const group = new THREE.Group();
      group.position.set(gx, dkY + 0.30, z);
      ship.group.add(group);
      const carriage = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.36, 0.92), ship.mats.frame);
      carriage.position.y = 0.18;
      group.add(carriage);
      for (const wz of [0.32, -0.32]) {
        for (const wx of [0.26, -0.26]) {
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.09, 10), ship.mats.mast);
          wheel.rotation.x = Math.PI / 2;
          wheel.position.set(wx, 0.1, wz);
          group.add(wheel);
        }
      }
      const barrelGeo = new THREE.CylinderGeometry(0.10, 0.145, 2.35, 12);
      barrelGeo.rotateZ(Math.PI / 2);
      const barrel = new THREE.Mesh(barrelGeo, ship.mats.iron);
      barrel.position.set(sign * 0.45, 0.44, 0);
      group.add(barrel);

      const gun = {
        ship, side: sign, z, x: gx, deckY: dkY,
        group, lid, barrel,
        state: 'ready', open: 0, runout: 0, delay: 0, cooldown: 0,
        reload: cfg.gunReload, aimPoint: null, alive: true
      };
      ship.guns.push(gun);
      ship.addSection(group, {
        kind: 'gun', ref: gun, health: 70, resistance: 9000,
        aabb: {
          min: [sign > 0 ? c.W(t) - 1.9 : -c.W(t) - 1.2, dkY - 0.1, z - 0.8],
          max: [sign > 0 ? c.W(t) + 1.2 : -c.W(t) + 1.9, dkY + 2.0, z + 0.8]
        }
      });
    }
  }
}

// ---------- Мелкий декор и штурвал ----------
export function buildProps(ship) {
  const c = ship.curves;
  const addProp = (mesh, r) => {
    ship.group.add(mesh);
    mesh.updateMatrixWorld(false);
    const bb = new THREE.Box3().setFromObject(mesh);
    ship.addSection(mesh, {
      kind: 'prop', health: 30, resistance: 5000,
      aabb: { min: [bb.min.x, bb.min.y, bb.min.z], max: [bb.max.x, bb.max.y, bb.max.z] }
    });
    ship.avoid.push({ x: mesh.position.x, z: mesh.position.z, r: r || 0.6 });
  };
  const atDeck = (x, z) => [x, ship.deckLevelLocal(z), z];

  // Бочки
  const barrels = [[-2.3, 6.5], [2.6, -2.4], [-2.5, -5.2], [2.4, 10.2]];
  for (const [x, z] of barrels) {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.95, 12), ship.mats.deck);
    b.position.set(...atDeck(x, z)); b.position.y += 0.48;
    addProp(b, 0.55);
  }
  // Ящики
  const crates = [[2.1, 8.0], [-2.2, 1.5]];
  for (const [x, z] of crates) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85), ship.mats.frame);
    b.position.set(...atDeck(x, z)); b.position.y += 0.43;
    b.rotation.y = Math.random();
    addProp(b, 0.65);
  }
  // Бухты канатов
  const coils = [[-1.7, 3.2], [1.8, -5.6], [0.9, 12.4]];
  for (const [x, z] of coils) {
    const b = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.13, 8, 18), ship.mats.rope);
    b.rotation.x = Math.PI / 2;
    b.position.set(...atDeck(x, z)); b.position.y += 0.13;
    addProp(b, 0.5);
  }
  // Решётчатый люк
  const grate = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.07, 1.4), ship.mats.frame);
  grate.position.set(...atDeck(0, 4.6)); grate.position.y += 0.05;
  addProp(grate, 0.9);

  // Шлюпка (boat) поперёк палубы
  const boat = new THREE.Group();
  const hull = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.6, 6.0), ship.mats.deck);
  boat.add(hull);
  const inner = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.5, 5.6), ship.mats.frame);
  inner.position.y = 0.16;
  boat.add(inner);
  for (const bz of [-1.4, 1.0]) {
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.08, 0.3), ship.mats.mast);
    bench.position.set(0, 0.42, bz);
    boat.add(bench);
  }
  boat.rotation.y = Math.PI / 2;
  boat.position.set(...atDeck(0.2, 0.5)); boat.position.y += 0.62;
  ship.group.add(boat);
  const bb = new THREE.Box3().setFromObject(boat);
  ship.addSection(hull, {
    kind: 'prop', health: 40, resistance: 8000,
    aabb: { min: [bb.min.x, bb.min.y, bb.min.z], max: [bb.max.x, bb.max.y, bb.max.z] }
  });
  ship.avoid.push({ x: 0.2, z: 0.5, r: 2.6 });

  // Штурвал на шканцах
  const zQd = c.zOfT(ship.config.qdT[0]) + 0.9;
  const wheel = new THREE.Group();
  wheel.position.set(0, ship.deckLevelLocal(zQd) + 1.05, zQd);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.055, 10, 22), ship.mats.mast);
  wheel.add(rim);
  for (let i = 0; i < 8; i++) {
    const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.52, 6), ship.mats.mast);
    sp.rotation.z = i * Math.PI / 8;
    wheel.add(sp);
  }
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.22, 8), ship.mats.frame);
  hub.rotation.x = Math.PI / 2;
  wheel.add(hub);
  const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.9, 0.42), ship.mats.frame);
  pedestal.position.y = -0.55;
  wheel.add(pedestal);
  ship.group.add(wheel);
  ship.wheel = wheel;
  ship.avoid.push({ x: 0, z: zQd, r: 0.9 });

  // Фонари на кормовых раковинах шканцев
  const zL = c.zOfT(0.96);
  for (const sign of [1, -1]) {
    const lamp = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.36, 0.22), ship.mats.iron);
    lamp.add(frame);
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), ship.mats.lantern);
    lamp.add(core);
    lamp.position.set(sign * c.W(0.96) * 0.6, c.deckY(0.96) + 1.5 + 0.5, zL - 0.2);
    lamp.traverse((o) => { if (o.isMesh) o.castShadow = false; });
    ship.group.add(lamp);
    ship.addSection(frame, {
      kind: 'prop', prop: 'lantern', health: 10, resistance: 2500,
      aabb: {
        min: [lamp.position.x - 0.25, lamp.position.y - 0.3, lamp.position.z - 0.25],
        max: [lamp.position.x + 0.25, lamp.position.y + 0.3, lamp.position.z + 0.25]
      }
    });
  }
}

// ---------- Флаг ----------
export function buildFlag(ship) {
  const c = ship.curves;
  const zStern = c.zOfT(1);
  const poleTopY = c.deckY(1) + 1.55 + 3.4;

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 3.6, 8), ship.mats.mast);
  pole.position.set(0, c.deckY(1) + 1.55 + 1.8, zStern + 0.3);
  ship.group.add(pole);

  const group = new THREE.Group();
  group.position.set(0, poleTopY - 0.75, zStern + 0.3);
  ship.group.add(group);

  const geo = new THREE.PlaneGeometry(3.2, 1.9, 14, 7);
  geo.translate(1.6, 0, 0);
  const mat = new THREE.MeshStandardMaterial({
    map: makeFlagTexture(ship.flagNation), side: THREE.DoubleSide, roughness: 0.9
  });
  const mesh = new THREE.Mesh(geo, mat);
  group.add(mesh);

  ship.flag = {
    group, mesh, mat,
    base: Float32Array.from(geo.attributes.position.array),
    width: 3.2
  };
}

// ---------- Перо руля ----------
export function buildRudder(ship) {
  const c = ship.curves;
  const zR = c.zOfT(1);
  const g = new THREE.Group();
  g.position.set(0, -0.55, zR + 0.15);
  ship.group.add(g);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.26, 3.4, 2.0), ship.mats.frame);
  blade.position.set(0, 0, -1.05);
  g.add(blade);
  ship.rudder = g;
  ship.addSection(blade, {
    kind: 'rudder', health: 110, resistance: 30000, belowWater: true,
    aabb: { min: [-0.55, -2.35, zR - 1.95], max: [0.55, 1.2, zR + 0.35] }
  });
}

// ---------- Вода в трюме (визуализация затопления) ----------
export function buildInnerWater(ship) {
  const c = ship.curves;
  const geo = new THREE.PlaneGeometry(c.halfBeam * 2 * 0.78, c.halfL * 2 * 0.6);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, ship.mats.innerWater);
  mesh.position.set(0, -1.5, 0);
  mesh.visible = false;
  mesh.renderOrder = 2;
  ship.group.add(mesh);
  ship.innerWater = mesh;
}
