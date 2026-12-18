// ============================================================
// Sea of Freedom — Этап 1
// src/ship.js — класс Ship: физическое тело Rapier3D,
// многоточечная гидростатическая плавучесть, аэродинамика
// парусов, руль с потерей управляемости, орудия с откатом
// и портами, затопление через пробоины, ремонт и сброс.
// ============================================================
import * as THREE from 'three';
import { G, RHO_WATER, RHO_AIR, SETTINGS, GROUP_SHIP, AMMO, currentAmmo } from './config.js';
import { makeCurves, buildHull, buildDecks, buildInterior, buildMasts, buildGuns, buildProps, buildFlag, buildRudder, buildInnerWater } from './shipBuilder.js';
import { makeWoodTexture, makeDeckTexture, makeFlagTexture } from './textures.js';

const UP = new THREE.Vector3(0, 1, 0);

export class Ship {
  constructor(RAPIER, world, scene, config, opts = {}) {
    this.RAPIER = RAPIER;
    this.world = world;
    this.scene = scene;
    this.config = config;
    this.isPlayer = !!opts.isPlayer;
    this.flagNation = opts.flag || 'england';
    this.name = config.name;

    this.sections = [];
    this.masts = [];
    this.guns = [];
    this.sails = [];
    this.rigging = []; // разрушаемые линьи такелажа (ванты, штаги)
    this.avoid = [];
    this.leaks = [];
    this.floodedVolume = 0;
    this.rudderInput = 0;
    this.rudderAngle = 0;
    this.rudderFactor = 1;
    this.sailSet = 1;
    this.sunk = false;
    this.justSunk = false;
    this.initial = null;
    this.ballistics = null;
    this.particles = null;
    this.time = 0;

    this.curves = makeCurves(config);
    this.fcFrontZ = this.curves.zOfT(config.fcT[1]);
    this.qdFrontZ = this.curves.zOfT(config.qdT[0]);

    this.group = new THREE.Group();
    scene.add(this.group);

    this._buildMaterials();
    this._buildBody();

    buildHull(this);
    buildDecks(this);
    buildInterior(this);
    buildMasts(this);
    buildGuns(this);
    buildProps(this);
    buildFlag(this);
    buildRudder(this);
    buildInnerWater(this);

    this.innerFloorArea = (this.curves.halfBeam * 2 * 0.78) * (this.curves.halfL * 2 * 0.6);
    this.floodCapacity = (config.mass / RHO_WATER) * 0.25;
    this.floodCentroidLocal = new THREE.Vector3(0, -1, 0);

    // Широкая фаза для баллистики (ship-local): высота — до топа самого
    // высокого рангоута, по носу — с запасом на бушприт (иначе снаряды
    // пролетали над парусами и мачтами, не регистрируя попаданий).
    let topmost = 7.2;
    for (const m of config.masts) {
      topmost = Math.max(topmost, this.curves.deckY(this.curves.tOfZ(m.z)) + m.top + 1.6);
    }
    this.hullAabb = {
      min: [-this.curves.halfBeam - 1.5, -config.draft - 1.6, -this.curves.halfL - 2],
      max: [this.curves.halfBeam + 1.5, topmost, this.curves.halfL + 10]
    };

    // Многоточечная плавучесть: 5 шпаций × 3 точки по ширине
    this.buoyPts = [];
    for (const fz of [-0.8, -0.4, 0, 0.4, 0.8]) {
      for (const fx of [-0.55, 0, 0.55]) {
        this.buoyPts.push({
          local: new THREE.Vector3(fx * this.curves.halfBeam * 0.62, -config.draft * 0.46, fz * this.curves.halfL)
        });
      }
    }
    this._pts = this.buoyPts.map(() => ({ wp: new THREE.Vector3(), f: 0 }));

    // Временные векторы (без аллокаций в цикле)
    this._q = new THREE.Quaternion();
    this._qi = new THREE.Quaternion();
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._wi = { height: 0, nx: 0, ny: 1, nz: 0 };
    this._windLocal = new THREE.Vector3();
    this._leakAcc = 0;
    this._capsizeT = 0;
  }

  // ---------------- Материалы PBR с процедурными текстурами ----------------
  _buildMaterials() {
    const cfg = this.config;
    const hullTex = makeWoodTexture({ base: '#6e4a2c', plank: 42, seed: cfg.woodSeed });
    hullTex.repeat.set(3, 1);
    const deckTex = makeDeckTexture(cfg.woodSeed + 5);
    deckTex.repeat.set(1, 3);
    const mastTex = makeWoodTexture({ base: '#8a6644', plank: 64, seed: cfg.woodSeed + 9, vertical: true });
    mastTex.repeat.set(1, 2);
    const frameTex = makeWoodTexture({ base: '#503a26', plank: 30, seed: cfg.woodSeed + 17 });
    frameTex.repeat.set(2, 1);

    this.mats = {
      hull: new THREE.MeshStandardMaterial({
        map: hullTex, color: cfg.woodTint, roughness: 0.86, metalness: 0.02, side: THREE.DoubleSide
      }),
      deck: new THREE.MeshStandardMaterial({ map: deckTex, color: 0xcbb08a, roughness: 0.9, metalness: 0.02 }),
      frame: new THREE.MeshStandardMaterial({ map: frameTex, color: 0x7a5f44, roughness: 0.95, side: THREE.DoubleSide }),
      mast: new THREE.MeshStandardMaterial({ map: mastTex, color: 0xb08a5c, roughness: 0.75 }),
      wale: new THREE.MeshStandardMaterial({ map: hullTex, color: 0x3f2d1c, roughness: 0.9 }),
      iron: new THREE.MeshStandardMaterial({ color: 0x25282d, roughness: 0.5, metalness: 0.78 }),
      lid: new THREE.MeshStandardMaterial({ color: 0x6e1d1d, roughness: 0.85 }),
      rope: new THREE.LineBasicMaterial({ color: 0x33291e }),
      window: new THREE.MeshStandardMaterial({ color: 0x1a1208, emissive: 0xffb64f, emissiveIntensity: 1.4, roughness: 0.4 }),
      lantern: new THREE.MeshStandardMaterial({ color: 0x241a0c, emissive: 0xffc46a, emissiveIntensity: 2.6, roughness: 0.4 }),
      innerWater: new THREE.MeshStandardMaterial({ color: 0x1c4a44, transparent: true, opacity: 0.6, roughness: 0.15, metalness: 0.1, depthWrite: false })
    };
  }

  // ---------------- Физическое тело ----------------
  _buildBody() {
    const c = this.curves;
    const R = this.RAPIER;
    const m = this.config.mass;

    this.body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setLinearDamping(0.05)
        .setAngularDamping(1.6)
        .setCanSleep(false)
        // CCD не нужен: за шаг 1/60 с корпус смещается на сантиметры.
        // В rapier 0.14 CCD-контакты лёгких обломков с тяжёлым корпусом
        // ловили wasm-трап «unreachable» в солвере.
    );
    this.world.createCollider(
      R.ColliderDesc.cuboid(c.halfBeam * 0.88, 2.45, c.halfL * 0.94)
        .setTranslation(0, -0.18, 0).setMass(m * 0.93).setCollisionGroups(GROUP_SHIP),
      this.body
    );
    this.world.createCollider(
      R.ColliderDesc.cuboid(c.halfBeam * 0.7, 0.12, c.halfL * 0.88)
        .setTranslation(0, 2.2, 0).setMass(m * 0.03).setCollisionGroups(GROUP_SHIP),
      this.body
    );
    // Палуба шканцев (обломки ложатся на неё)
    const qdZ0 = this.qdFrontZ, qdHalf = (c.halfL - qdZ0) / 2, qdMid = (qdZ0 + c.halfL) / 2;
    this.world.createCollider(
      R.ColliderDesc.cuboid(c.halfBeam * 0.55, 0.12, qdHalf)
        .setTranslation(0, c.deckY(0.8) + 1.5, qdMid).setMass(m * 0.02).setCollisionGroups(GROUP_SHIP),
      this.body
    );
    // Палуба бака
    const fcZ1 = this.fcFrontZ, fcHalf = (c.halfL - fcZ1) / 2, fcMid = (fcZ1 + c.halfL) / 2;
    this.world.createCollider(
      R.ColliderDesc.cuboid(c.halfBeam * 0.45, 0.12, fcHalf)
        .setTranslation(0, c.deckY(0.08) + 1.02, fcMid).setMass(m * 0.02).setCollisionGroups(GROUP_SHIP),
      this.body
    );
  }

  // ---------------- Регистрация секции разрушаемости ----------------
  addSection(mesh, opts = {}) {
    let min, max;
    if (opts.aabb) {
      min = opts.aabb.min; max = opts.aabb.max;
    } else {
      mesh.updateMatrixWorld(true);
      const bb = new THREE.Box3().setFromObject(mesh);
      min = [bb.min.x, bb.min.y, bb.min.z];
      max = [bb.max.x, bb.max.y, bb.max.z];
    }
    const s = {
      kind: opts.kind || 'panel',
      mesh,
      baseMaterial: mesh.material || null,
      aabb: { min, max },
      health: opts.health, maxHealth: opts.health,
      resistance: opts.resistance || 30000,
      belowWater: !!opts.belowWater,
      isFrame: !!opts.frame,
      wale: !!opts.wale, transom: !!opts.transom, bulkhead: !!opts.bulkhead,
      prop: opts.prop || null,
      ref: opts.ref || null,
      band: opts.band ?? -1, side: opts.side ?? 0, station: opts.station ?? -1,
      alive: true, weak: 1
    };
    if (mesh.isMesh) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.section = s;
    }
    this.sections.push(s);
    return s;
  }

  // ---------------- Уровень палубы в точке z (для ходьбы и декора) ----------------
  deckLevelLocal(z) {
    const c = this.curves;
    const t = c.tOfZ(z);
    let y = c.deckY(t);
    if (z > this.fcFrontZ) y += 1.02 * Math.min(1, (z - this.fcFrontZ) / 1.4);
    if (z < this.qdFrontZ) y += 1.5 * Math.min(1, (this.qdFrontZ - z) / 1.2);
    return y;
  }

  walkHalfWidthAt(z) {
    return this.curves.W(this.curves.tOfZ(z)) * 0.86 - 0.35;
  }

  worldPoint(local, out = new THREE.Vector3()) {
    return out.copy(local).applyQuaternion(this.group.quaternion).add(this.group.position);
  }

  aimPointWorld(out = new THREE.Vector3()) {
    return this.worldPoint(this._v3.set(0, 2.4, 0), out);
  }

  // ---------------- Физический шаг: силы и моменты ----------------
  preStep(dt, ocean, windVec) {
    const body = this.body;
    const bp = body.translation();
    const br = body.rotation();
    this._q.set(br.x, br.y, br.z, br.w);
    this._qi.copy(this._q).invert();
    this._fwd.set(0, 0, 1).applyQuaternion(this._q);
    this._right.set(1, 0, 0).applyQuaternion(this._q);
    const lin = body.linvel();
    const ang = body.angvel();
    this._v1.set(lin.x, lin.y, lin.z);
    this._v2.set(ang.x, ang.y, ang.z);
    const mass = this.config.mass;

    // --- Многоточечная гидростатическая плавучесть ---
    // 1) Оценка погружения каждой точки (запас колонны до 135% — корпус
    //    в ложбине поддерживает соседние, оказавшиеся на гребне).
    let fSum = 0;
    for (let i = 0; i < this.buoyPts.length; i++) {
      const pt = this.buoyPts[i];
      const rec = this._pts[i];
      const wp = rec.wp.copy(pt.local).applyQuaternion(this._q);
      wp.x += bp.x; wp.y += bp.y; wp.z += bp.z;
      ocean.getInfo(wp.x, wp.z, this._wi);
      const d = this._wi.height - wp.y;
      rec.f = Math.max(0, Math.min(1.35, d / 1.35));
      fSum += rec.f;
    }
    // 2) Суммарная подъёмная сила не превышает 125% веса корабля:
    //    глубоко ушедший сухой корпус активно всплывает, залитый — тонет.
    const fCap = Math.min(1, (1.25 * this.buoyPts.length) / Math.max(0.001, fSum));
    const m15 = mass / 15;
    for (let i = 0; i < this.buoyPts.length; i++) {
      const rec = this._pts[i];
      const wp = rec.wp;
      const f = rec.f * fCap;
      const Fy = m15 * G * f;
      // Скорость точки = v + ω×r; раздельное демпфирование:
      const rX = wp.x - bp.x, rY = wp.y - bp.y, rZ = wp.z - bp.z;
      const vx = this._v1.x + (this._v2.y * rZ - this._v2.z * rY);
      const vy = this._v1.y + (this._v2.z * rX - this._v2.x * rZ);
      const vz = this._v1.z + (this._v2.x * rY - this._v2.y * rX);
      const kF = m15 * 0.028 * f;  // продольное сопротивление корпуса
      const kU = m15 * 0.30 * f;   // вертикальное демпфирование (качка)
      const kL = m15 * 0.32 * f;   // поперечное сопротивление (снос)
      const lat = vx * this._right.x + vz * this._right.z;
      const jx = -vx * kF * dt - this._right.x * lat * kL * dt;
      const jy = -vy * kU * dt + Fy * dt;
      const jz = -vz * kF * dt - this._right.z * lat * kL * dt;
      body.applyImpulseAtPoint({ x: jx, y: jy, z: jz }, wp, true);
    }

    // --- Метацентрическая остойчивость: крен и дифферент + демпфирование качки ---
    const rollRate = this._v2.x * this._fwd.x + this._v2.y * this._fwd.y + this._v2.z * this._fwd.z;
    const rt = (-this._right.y * mass * G * 1.1 - rollRate * mass * 3.2) * dt;
    body.applyTorqueImpulse({ x: this._fwd.x * rt, y: this._fwd.y * rt, z: this._fwd.z * rt }, true);
    const pitchRate = this._v2.x * this._right.x + this._v2.y * this._right.y + this._v2.z * this._right.z;
    const pt = (-this._fwd.y * mass * G * 1.8 - pitchRate * mass * 4.2) * dt;
    body.applyTorqueImpulse({ x: this._right.x * pt, y: this._right.y * pt, z: this._right.z * pt }, true);

    // Опрокинутый кверху килем корпус — корабль потерян (ремонт поднимет)
    const upY = 1 - 2 * (this._q.x * this._q.x + this._q.z * this._q.z);
    if (upY < -0.15) {
      this._capsizeT += dt;
      if (this._capsizeT > 3 && !this.sunk) { this.sunk = true; this.justSunk = true; }
    } else {
      this._capsizeT = 0;
    }

    // --- Затопление: приток через пробоины + вес воды ---
    if (this.leaks.length > 0) {
      let vol = 0, cx = 0, cy = 0, cz = 0, wsum = 0;
      for (const leak of this.leaks) {
        const wp = this._v3.copy(leak.local).applyQuaternion(this._q);
        wp.x += bp.x; wp.y += bp.y; wp.z += bp.z;
        const h = ocean.getHeight(wp.x, wp.z);
        const d = h - wp.y;
        if (d > 0) {
          const q = 0.6 * leak.area * Math.sqrt(2 * G * d);
          vol += q * dt;
          cx += leak.local.x * q; cy += leak.local.y * q; cz += leak.local.z * q; wsum += q;
          // Визуализация: струя внутрь трюма + пузыри
          if (this.particles && (leak.fxT = (leak.fxT || 0) + dt) > 0.12) {
            leak.fxT = 0;
            const inX = -Math.sign(leak.local.x || 0.1);
            this.particles.smoke(
              this._v3,
              new THREE.Vector3(this._right.x * inX * 1.6, -1.4, this._right.z * inX * 1.6),
              0.3, 0.55, [0.62, 0.82, 0.9], 0.5
            );
            if (this.sunk) this.particles.bubbles(this._v3, 2);
          }
        }
      }
      if (vol > 0) {
        this.floodedVolume = Math.min(this.floodCapacity * 1.25, this.floodedVolume + vol);
        this.floodCentroidLocal.set(cx / wsum, cy / wsum, cz / wsum);
      }
      const floodedMass = this.floodedVolume * 1000;
      const cw = this._v3.copy(this.floodCentroidLocal).applyQuaternion(this._q);
      cw.x += bp.x; cw.y += bp.y; cw.z += bp.z;
      body.applyImpulseAtPoint({ x: 0, y: -floodedMass * G * dt, z: 0 }, cw, true);
      if (!this.sunk && this.floodedVolume > this.floodCapacity * 0.5) {
        this.sunk = true;
        this.justSunk = true;
      }
    }

    // --- Аэродинамика парусов ---
    const wlen = windVec.length();
    if (wlen > 0.15 && !this.sunk) {
      this._windLocal.copy(windVec).applyQuaternion(this._qi);
      const zc = Math.max(-1, Math.min(1, this._windLocal.z / wlen));
      const eff = zc > 0 ? 0.30 + 0.70 * Math.pow(zc, 1.4) : 0.05;
      const area = this.sailArea();
      const thrust = 0.5 * RHO_AIR * 1.15 * area * wlen * wlen * eff * this.sailSet;
      const fwdH = this._v3.set(this._fwd.x, 0, this._fwd.z);
      const fl = fwdH.length();
      if (fl > 0.001) {
        fwdH.multiplyScalar(1 / fl);
        const at = this._v1.set(0, 5, 0).applyQuaternion(this._q);
        at.x += bp.x; at.y += bp.y; at.z += bp.z;
        body.applyImpulseAtPoint(
          { x: fwdH.x * thrust * dt, y: fwdH.y * thrust * dt, z: fwdH.z * thrust * dt }, at, true);
        // Боковой дрейф и крен от ветра в паруса
        const xc = Math.max(-1, Math.min(1, this._windLocal.x / wlen));
        const latF = 0.5 * RHO_AIR * 0.9 * area * wlen * wlen * Math.abs(xc) * 0.5 * Math.sign(xc);
        const at2 = this._v1.set(0, 13, 0).applyQuaternion(this._q);
        at2.x += bp.x; at2.y += bp.y; at2.z += bp.z;
        body.applyImpulseAtPoint(
          { x: this._right.x * latF * dt, y: this._right.y * latF * dt, z: this._right.z * latF * dt },
          at2, true);
      }
    }

    // --- Руль и управляемость ---
    const target = this.rudderInput * 0.5;
    const turn = 0.7 * dt;
    if (this.rudderAngle < target) this.rudderAngle = Math.min(target, this.rudderAngle + turn);
    else this.rudderAngle = Math.max(target, this.rudderAngle - turn);
    const vFwd = this._v1.x * this._fwd.x + this._v1.z * this._fwd.z;
    const yawT = this.rudderAngle * Math.abs(vFwd) * 4.2e5 * this.rudderFactor;
    body.applyTorqueImpulse({ x: 0, y: yawT * dt, z: 0 }, true);
  }

  sailArea() {
    let a = 0;
    for (const s of this.sails) {
      if (!s.alive || !s.mast.alive) continue;
      a += s.area * (1 - Math.min(0.75, s.holes * 0.012));
    }
    return a;
  }

  // ---------------- Визуальный шаг ----------------
  postStep(dt, ocean, windVec) {
    this.time += dt;
    const bp = this.body.translation();
    const br = this.body.rotation();
    this.group.position.set(bp.x, bp.y, bp.z);
    this.group.quaternion.set(br.x, br.y, br.z, br.w);
    this.group.updateMatrixWorld(true);

    this._updateGuns(dt);
    this._animateSails(dt, windVec);
    this._animateFlag(dt, windVec);

    if (this.wheel) this.wheel.rotation.z = this.rudderAngle * 2.6;
    if (this.rudder) this.rudder.rotation.y = -this.rudderAngle * 1.6;

    // Уровень воды в трюме
    if (this.innerWater) {
      const level = this.floodedVolume / this.innerFloorArea;
      this.innerWater.visible = level > 0.035;
      this.innerWater.position.y = -1.5 + Math.min(3.4, level);
    }
  }

  _updateGuns(dt) {
    for (const g of this.guns) {
      if (!g.alive) continue;
      switch (g.state) {
        case 'triggered':
          if ((g.delay -= dt) <= 0) g.state = 'opening';
          break;
        case 'opening':
          g.open = Math.min(1, g.open + dt / 0.7);
          if (g.open >= 1) g.state = 'runout';
          break;
        case 'runout':
          g.runout = Math.min(1, g.runout + dt / 0.45);
          if (g.runout >= 1) { this._fireGun(g); g.state = 'recoil'; }
          break;
        case 'recoil':
          g.runout = Math.max(0, g.runout - dt / 0.55);
          if (g.runout <= 0) {
            g.state = 'cooldown';
            g.cooldown = g.reload * (0.9 + Math.random() * 0.25);
          }
          break;
        case 'cooldown':
          g.cooldown -= dt;
          if (g.cooldown < 2.2) g.open = Math.max(0, g.open - dt / 0.7);
          if (g.cooldown <= 0) g.state = 'ready';
          break;
        default: break;
      }
      g.lid.rotation.z = g.side * 1.72 * g.open;
      g.barrel.position.x = g.side * (0.45 + g.runout * 0.75);
    }
  }

  _fireGun(g) {
    if (!this.ballistics || this.sunk) return;
    const local = this._v1.set(g.side * (0.45 + g.runout * 0.75 + 1.18), 0.44, 0);
    const muzzle = g.group.localToWorld(local.clone());
    const ammo = g.ammoOverride ? (AMMO[g.ammoOverride] || AMMO.round) : currentAmmo();

    let dir;
    if (g.aimPoint) {
      const to = this._v2.copy(g.aimPoint).sub(muzzle);
      const R = Math.hypot(to.x, to.z);
      const v0 = ammo.speed * Math.sqrt(SETTINGS.gunPower) * 0.84;
      const arg = Math.min(1, R * G / (v0 * v0));
      const theta = 0.5 * Math.asin(arg);
      dir = this._v3.set(to.x, 0, to.z).normalize().multiplyScalar(Math.cos(theta));
      dir.y = Math.sin(theta);
    } else {
      dir = this._v3.set(g.side, 0.05, 0).applyQuaternion(this.group.quaternion).normalize();
    }

    const speed = ammo.speed * Math.sqrt(SETTINGS.gunPower);
    const pellets = ammo.pellets || 1;
    for (let p = 0; p < pellets; p++) {
      const pdir = dir.clone();
      if (pellets > 1) {
        // Картечь: веер с разбросом ~7° вокруг прицельного направления
        pdir.x += (Math.random() - 0.5) * 0.12;
        pdir.y += (Math.random() - 0.5) * 0.10 + 0.02;
        pdir.z += (Math.random() - 0.5) * 0.12;
        pdir.normalize();
      } else if (ammo.id === 'chain') {
        // Цепной: лёгкое рыскание из-за вращения связки
        pdir.x += (Math.random() - 0.5) * 0.05;
        pdir.y += (Math.random() - 0.5) * 0.03;
        pdir.normalize();
      }
      this.ballistics.spawnBall({
        position: muzzle, dir: pdir,
        speed: speed * (0.94 + Math.random() * 0.12) * (pellets > 1 ? (0.85 + Math.random() * 0.3) : 1),
        owner: this, mass: ammo.mass, radius: ammo.radius, ammo: ammo.id
      });
    }

    if (this.particles) {
      this.particles.flash(muzzle, pellets > 1 ? 1.4 : 2.4);
      const smokeN = pellets > 1 ? 4 : 9;
      for (let i = 0; i < smokeN; i++) {
        const spread = new THREE.Vector3(
          dir.x * (2 + Math.random() * 3) + (Math.random() - 0.5) * 1.5,
          dir.y * 2 + 0.6 + Math.random() * 1.2,
          dir.z * (2 + Math.random() * 3) + (Math.random() - 0.5) * 1.5
        );
        this.particles.smoke(muzzle, spread, 0.9 + Math.random() * 0.9, 1.5 + Math.random() * 1.6);
      }
    }
    // Отдача орудия на корпус (картечь — слабее)
    const recoil = (ammo.id === 'grape' ? 500 : 1900) / Math.max(1, pellets * 0.4);
    this.body.applyImpulseAtPoint(
      { x: -dir.x * recoil, y: -dir.y * recoil, z: -dir.z * recoil }, muzzle, true);
  }

  // Залп батареей борта. ammoOverride — принудительный тип снаряда
  // (ИИ стреляет ядрами, игрок — выбранным в GUI боеприпасом).
  // Возвращает число задействованных орудий.
  fireBroadside(side, aimPoint, ammoOverride) {
    const ammoId = ammoOverride || SETTINGS.ammo;
    if (ammoId === 'grape' && aimPoint) {
      // Картечь — оружие ближней дистанции: по дальней цели не стреляем
      const bp = this.body.translation();
      if (Math.hypot(aimPoint.x - bp.x, aimPoint.z - bp.z) > 320) return 0;
    }
    const bp = this.body.translation();
    const br = this.body.rotation();
    this._q.set(br.x, br.y, br.z, br.w);
    this._right.set(1, 0, 0).applyQuaternion(this._q);
    let fired = 0;
    for (const g of this.guns) {
      if (!g.alive || g.side !== side || g.state !== 'ready') continue;
      if (aimPoint) {
        const dx = aimPoint.x - bp.x, dz = aimPoint.z - bp.z;
        const len = Math.hypot(dx, dz);
        if (len < 1) continue;
        const sideW = this._right;
        const dot = (dx * sideW.x + dz * sideW.z) / len * side;
        if (dot < 0.25) continue;
      }
      g.aimPoint = aimPoint ? aimPoint.clone() : null;
      g.ammoOverride = ammoId;
      g.delay = fired * 0.13 + Math.random() * 0.06;
      g.state = 'triggered';
      fired++;
    }
    return fired;
  }

  _animateSails(dt, windVec) {
    const wlen = windVec.length();
    this._windLocal.copy(windVec).applyQuaternion(this._qi);
    const zdir = Math.sign(this._windLocal.z) || 1;
    const billow = 0.55 + Math.min(1.4, wlen / 9) * 0.55;
    const flutter = Math.min(1.6, wlen / 8);

    for (const s of this.sails) {
      if (!s.mast.alive) continue;
      if (s.flat) continue;
      const pos = s.mesh.geometry.attributes.position;
      const base = s.base;
      for (let i = 0; i < pos.count; i++) {
        const x = base[i * 3], y = base[i * 3 + 1];
        const u = x / s.w + 0.5;
        const v = 1 - (y / s.h + 0.5); // 0 у нижней шкаторины
        const belly = Math.sin(Math.PI * Math.max(0, Math.min(1, u))) *
          (0.25 + 0.75 * Math.sin(Math.PI * Math.min(1, 0.12 + v * 0.88)));
        const fl = Math.sin(this.time * 9 + u * 16 + s.flutter) * 0.06 * flutter;
        pos.array[i * 3 + 2] = zdir * belly * billow + fl;
      }
      pos.needsUpdate = true;
      s.mesh.geometry.computeVertexNormals();
    }
  }

  _animateFlag(dt, windVec) {
    if (!this.flag) return;
    const wlen = windVec.length();
    const wnorm = Math.min(1.5, Math.max(0.15, wlen / 9));
    this.flag.group.rotation.y = Math.atan2(-windVec.z, windVec.x);
    const pos = this.flag.mesh.geometry.attributes.position;
    const base = this.flag.base;
    for (let i = 0; i < pos.count; i++) {
      const x = base[i * 3], y = base[i * 3 + 1];
      const k = Math.max(0, x) / this.flag.width;
      pos.array[i * 3 + 2] = Math.sin(this.time * 7 - x * 2.4 + y) * 0.2 * k * wnorm;
      pos.array[i * 3 + 1] = base[i * 3 + 1] + Math.sin(this.time * 5.4 - x * 1.7) * 0.07 * k;
    }
    pos.needsUpdate = true;
  }

  setFlag(nation) {
    this.flagNation = nation;
    if (this.flag) {
      const old = this.flag.mat.map;
      this.flag.mat.map = makeFlagTexture(nation);
      this.flag.mat.needsUpdate = true;
      if (old) old.dispose();
    }
  }

  // ---------------- Ремонт и сброс ----------------
  repair() {
    const wasSunk = this.sunk;
    this.leaks.length = 0;
    this.floodedVolume = 0;
    this.sunk = false;
    this.justSunk = false;
    this.rudderFactor = 1;
    for (const s of this.sections) {
      s.alive = true;
      s.health = s.maxHealth;
      s.weak = 1;
      if (s.mesh && s.kind !== 'mast' && s.kind !== 'gun') {
        s.mesh.visible = true;
        if (s.baseMaterial) s.mesh.material = s.baseMaterial;
      }
    }
    for (const g of this.guns) {
      g.alive = true;
      g.state = 'ready';
      g.open = 0; g.runout = 0; g.delay = 0; g.cooldown = 0;
      g.aimPoint = null;
      g.group.visible = true;
      g.lid.visible = true;
    }
    for (const m of this.masts) {
      if (m.fallenBody) {
        this.world.removeRigidBody(m.fallenBody);
        m.fallenBody = null;
      }
      if (m.group.parent !== this.group) this.group.add(m.group);
      m.group.position.copy(m.basePos);
      m.group.quaternion.copy(m.baseQuat);
      m.group.visible = true;
      m.alive = true;
      m.rigsSevered = 0;
      for (const s of m.sails) { s.alive = true; s.holes = 0; }
    }
    // Такелаж: линьи восстанавливаются вместе с мачтами
    for (const rig of this.rigging) {
      rig.alive = true;
      if (rig.mesh) rig.mesh.visible = true;
    }
    for (const s of this.sails) {
      if (!s.alive) s.alive = true;
      s.holes = 0;
      s.canvasObj.redraw();
      s.canvasObj.texture.needsUpdate = true;
    }
    for (const s of this.sections) {
      if (s.kind === 'sail') s.alive = true;
    }
    // Затонувший корабль поднимается со дна к поверхности — и выравнивается:
    // иначе поднимался бы кверху килем и снова проходил тест на опрокидывание.
    if (wasSunk) {
      const t = this.body.translation();
      this.body.setTranslation({ x: t.x, y: 0.15, z: t.z }, true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      const yaw = this.initial ? this.initial.yaw : 0;
      const q = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
      this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    }
  }

  reset(pos, yaw) {
    this.repair();
    const q = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
    this.body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
    this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.rudderInput = 0;
    this.rudderAngle = 0;
    this.sailSet = 1;
  }

  // ---------------- Данные для HUD ----------------
  hullIntegrity() {
    let h = 0, n = 0;
    for (const s of this.sections) {
      if (s.kind === 'sail' || s.kind === 'mast' || s.kind === 'gun') continue;
      h += Math.max(0, s.health) / s.maxHealth;
      n++;
    }
    return n ? h / n : 1;
  }

  waterPercent() {
    return Math.min(100, (this.floodedVolume / this.floodCapacity) * 100);
  }

  gunsReady(side) {
    let total = 0, ready = 0;
    for (const g of this.guns) {
      if (g.side !== side) continue;
      total++;
      if (g.alive && g.state === 'ready') ready++;
    }
    return total ? ready / total : 0;
  }

  speedKnots() {
    const lin = this.body.linvel();
    this._fwd.set(0, 0, 1).applyQuaternion(this.group.quaternion);
    const v = lin.x * this._fwd.x + lin.z * this._fwd.z;
    return v * 1.94384;
  }
}
