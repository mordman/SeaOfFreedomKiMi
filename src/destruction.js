// ============================================================
// Sea of Freedom — Этап 1
// src/destruction.js — система разрушения: обработка попаданий
// по секциям и мачтам, выбивание секций (сквозные дыры),
// спавн физических обломков и щепок в Rapier3D с плавучестью,
// физическое падение сломанных мачт, учёт подводных пробоин.
// ============================================================
import * as THREE from 'three';
import { G, RHO_WATER, SETTINGS, GROUP_DEBRIS, GROUP_WRECK } from './config.js';
import { drawSailHole } from './textures.js';

const _q = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _bp = new THREE.Vector3();

// Пересечение отрезка с AABB (расширенным на радиус). Возвращает t∈[0..1] или -1.
function segAabb(p0, p1, min, max, r) {
  let tmin = 0, tmax = 1;
  for (let a = 0; a < 3; a++) {
    const lo = min[a] - r, hi = max[a] + r;
    const d = p1[a] - p0[a];
    if (Math.abs(d) < 1e-9) {
      if (p0[a] < lo || p0[a] > hi) return -1;
    } else {
      let t1 = (lo - p0[a]) / d, t2 = (hi - p0[a]) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return -1;
    }
  }
  return tmin >= 0 ? tmin : (tmax >= 0 ? 0 : -1);
}

// Кратчайшее расстояние между двумя отрезками в 3D
// (Эриксон, Real-Time Collision Detection, «Closest Point of Two Segments»).
// out — скретч-объект из makeSegScratch(). Возвращает расстояние.
function makeSegScratch() {
  return {
    d1: new THREE.Vector3(), d2: new THREE.Vector3(), r: new THREE.Vector3(),
    c1: new THREE.Vector3(), c2: new THREE.Vector3(), s: 0, t: 0
  };
}

function segSegDist(p1, q1, p2, q2, out) {
  const d1 = out.d1.subVectors(q1, p1);
  const d2 = out.d2.subVectors(q2, p2);
  const r = out.r.subVectors(p1, p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  const EPS = 1e-9;
  let s = 0, t = 0;

  if (a <= EPS && e <= EPS) {
    out.c1.copy(p1); out.c2.copy(p2);
    return out.c1.distanceTo(out.c2);
  }
  if (a <= EPS) {
    s = 0; t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1.dot(r);
    if (e <= EPS) {
      t = 0; s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > EPS ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
    }
  }
  out.c1.copy(p1).addScaledVector(d1, s);
  out.c2.copy(p2).addScaledVector(d2, t);
  out.s = s; out.t = t;
  return out.c1.distanceTo(out.c2);
}

export class Destruction {
  constructor(scene, RAPIER, world, ocean, particles, notify) {
    this.scene = scene;
    this.RAPIER = RAPIER;
    this.world = world;
    this.ocean = ocean;
    this.particles = particles;
    this.notifyFn = notify;
    this.ships = [];
    this.debris = [];
    this.debrisGeo = new THREE.BoxGeometry(1, 1, 1);
    this.debrisMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2c, roughness: 0.9 });
    this.splinterMat = new THREE.MeshStandardMaterial({ color: 0xa08a63, roughness: 0.85 });
    this._throttle = new Map();
    this._seg = makeSegScratch();
  }

  notify(msg, cls) {
    const now = performance.now();
    const last = this._throttle.get(msg) || 0;
    if (now - last < 2500) return;
    this._throttle.set(msg, now);
    this.notifyFn && this.notifyFn(msg, cls);
  }

  registerShip(ship) {
    this.ships.push(ship);
  }

  // Поиск ближайшего попадания отрезка (p0→p1) по всем кораблям.
  segmentHit(ball, p0, p1, radius) {
    let best = null;
    for (const ship of this.ships) {
      if (ship === ball.owner && ball.age < 0.35) continue;
      const bp = ship.body.translation();
      const br = ship.body.rotation();
      _q.set(br.x, br.y, br.z, br.w);
      _qi.copy(_q).invert();
      const l0 = _v1.copy(p0).sub(bp).applyQuaternion(_qi);
      const l1 = _v2.copy(p1).sub(bp).applyQuaternion(_qi);

      // Широкая фаза — габаритный AABB корпуса
      const ha = ship.hullAabb;
      if (segAabb([l0.x, l0.y, l0.z], [l1.x, l1.y, l1.z], ha.min, ha.max, radius + 0.2) < 0) continue;

      for (const s of ship.sections) {
        if (!s.alive) continue;
        const skipUntil = ball.recent.get(s);
        if (skipUntil !== undefined && skipUntil > ball.age) continue;
        const t = segAabb([l0.x, l0.y, l0.z], [l1.x, l1.y, l1.z], s.aabb.min, s.aabb.max, radius);
        if (t >= 0 && (best === null || t < best.t)) {
          best = { ship, section: s, t, local: l0.clone().lerp(l1, t), l0: l0.clone(), l1: l1.clone() };
        }
      }
    }
    if (best) {
      best.world = p0.clone().lerp(p1, best.t);
    }
    return best;
  }

  // Применение попадания снаряда к секции. Мутирует ball.vel.
  // Возвращает: 'penetrated' (снаряд летит дальше) | 'stopped' (погас)
  // Типы боеприпасов: round (пробитие), chain (такелаж/паруса), grape (картечь).
  applyBallHit(ball, hit) {
    const s = hit.section;
    const ship = hit.ship;
    const ammo = ball.ammo || 'round';
    const dir = ball.vel.lengthSq() > 1e-6 ? ball.vel.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const KE = 0.5 * ball.mass * ball.vel.lengthSq();
    const rnd = Math.random;

    // ----- Такелаж (штаги, ванты, клинкоты) -----
    if (s.kind === 'rigging') return this._hitRigging(ball, hit, s, dir, ammo);

    // ----- Парусина -----
    if (s.kind === 'sail') {
      const sail = s.ref;
      const u = Math.max(0.05, Math.min(0.95, (hit.local.x + sail.w / 2) / sail.w));
      const v = Math.max(0.05, Math.min(0.95, (hit.local.y - sail.bot) / sail.h));
      if (ammo === 'chain') {
        // Цепной вспарывает полотнище полосой из трёх пробоин
        drawSailHole(sail.canvasObj, u, v, 0.10 + rnd() * 0.03);
        for (let k = 0; k < 2; k++) {
          drawSailHole(
            sail.canvasObj,
            Math.max(0.05, Math.min(0.95, u + (rnd() - 0.5) * 0.14)),
            Math.max(0.05, Math.min(0.95, v + (rnd() - 0.5) * 0.12)),
            0.05 + rnd() * 0.04);
        }
        sail.holes += 3;
        ball.vel.multiplyScalar(0.5);
        this.notify(
          ship.isPlayer ? 'Наш парус вспорот цепным снарядом!' : 'Парус противника вспорот цепным снарядом!',
          ship.isPlayer ? 'bad' : 'good');
      } else if (ammo === 'grape') {
        drawSailHole(sail.canvasObj, u, v, 0.018 + rnd() * 0.012);
        sail.holes += 1;
        ball.vel.multiplyScalar(0.8);
      } else {
        drawSailHole(sail.canvasObj, u, v, 0.035 + rnd() * 0.03);
        sail.holes++;
        ball.vel.multiplyScalar(0.92);
      }
      ball.recent.set(s, ball.age + 0.4);
      if (this.particles) {
        this.particles.smoke(hit.world, new THREE.Vector3(0, 0.6, 0), 0.35, 0.45, [0.88, 0.84, 0.7], 0.5);
      }
      return 'penetrated';
    }

    // ----- Орудия -----
    if (s.kind === 'gun') {
      const res = s.resistance * SETTINGS.hullStrength;
      let destroyed;
      if (ammo === 'chain') {
        destroyed = KE > res * 0.6;
        if (!destroyed) {
          s.health -= (KE / res) * s.maxHealth * 0.5;
          this.tint(s, 0.9);
          destroyed = s.health <= 0;
        }
        ball.vel.multiplyScalar(0.6);
      } else if (ammo === 'grape') {
        s.health -= 14 + rnd() * 10;
        destroyed = s.health <= 0;
        ball.vel.multiplyScalar(0.7);
      } else {
        destroyed = KE > res;
        ball.vel.multiplyScalar(0.78);
      }
      if (destroyed) this.destroySection(ship, s, hit.world, dir, true);
      ball.recent.set(s, ball.age + 0.4);
      if (destroyed) this.notify(
        ship.isPlayer ? 'Наше орудие выбито!' : 'Вражеское орудие уничтожено!',
        ship.isPlayer ? 'bad' : 'good');
      return 'penetrated';
    }

    // ----- Мачты и рангоут -----
    if (s.kind === 'mast') {
      const res = s.resistance * SETTINGS.mastStrength;
      if (ammo === 'grape') {
        s.health -= 2; // картечь щербит мачту
        return 'stopped';
      }
      if (ammo === 'chain') {
        // Цепной наматывается на рангоут и рубит его волокнами
        s.health -= (KE / res) * s.maxHealth * 1.2;
        this.tint(s, 0.9);
        this.spawnSplinters(ship, hit.world, dir, 5, 0.6);
        ball.recent.set(s, ball.age + 0.4);
        if (s.health <= 0) {
          this.breakMast(ship, s.ref, dir);
        } else {
          this.notify(
            ship.isPlayer ? 'Цепной снаряд рассёк мачту — она трещит!' : 'Цепной снаряд рубит рангоут противника!',
            ship.isPlayer ? 'bad' : 'good');
        }
        return 'stopped';
      }
      // Ядро
      if (KE > res) {
        this.breakMast(ship, s.ref, dir);
        const v0 = ball.vel.length();
        ball.vel.setLength(Math.max(25, Math.sqrt(Math.max(0, v0 * v0 - 2 * res / ball.mass))));
        ball.recent.set(s, ball.age + 0.4);
        return 'penetrated';
      }
      s.health -= (KE / res) * s.maxHealth * 0.6;
      this.spawnSplinters(ship, hit.world, dir, 6, 0.8);
      if (s.health <= 0) this.breakMast(ship, s.ref, dir);
      else this.notify('Мачта трещит под ударом ядра!', ship.isPlayer ? 'bad' : 'info');
      return 'stopped';
    }

    // ----- Перо руля -----
    if (s.kind === 'rudder') {
      const res = s.resistance * SETTINGS.hullStrength;
      if (ammo === 'round' && KE > res) {
        this.destroySection(ship, s, hit.world, dir, true);
        ship.rudderFactor = 0.15;
        this.addLeak(ship, s, hit.local);
        this.notify(ship.isPlayer ? 'Перо руля разбито — корабль почти не слушается!' : 'Враг лишился руля!', ship.isPlayer ? 'bad' : 'good');
        ball.vel.multiplyScalar(0.8);
        ball.recent.set(s, ball.age + 0.4);
        return 'penetrated';
      }
      if (ammo === 'round') {
        s.health -= (KE / res) * s.maxHealth;
      } else {
        s.health -= (KE / res) * s.maxHealth * (ammo === 'chain' ? 0.4 : 0.08);
        this.tint(s, 0.9);
      }
      return 'stopped';
    }

    // ----- Палубные предметы (бочки, фонари, шлюпка, декор) -----
    if (s.kind === 'prop') {
      const res = s.resistance * SETTINGS.hullStrength;
      let destroyed;
      if (ammo === 'grape') {
        // Картечь создана именно для этого: картечь по палубе
        s.health -= 6 + (KE / 6000) * 30;
        destroyed = s.health <= 0;
        if (destroyed) this.destroySection(ship, s, hit.world, dir, true);
        else this.tint(s, 0.92);
        ball.vel.multiplyScalar(0.75);
      } else {
        destroyed = ammo === 'chain' ? KE > res * 0.3 : KE > res;
        if (destroyed) this.destroySection(ship, s, hit.world, dir, true);
        ball.vel.multiplyScalar(ammo === 'chain' ? 0.6 : 0.85);
      }
      if (destroyed && s.prop === 'lantern') {
        this.notify(ship.isPlayer ? 'Кормовой фонарь разлетелся вдребезги!' : 'Фонарь противника разбит!',
          ship.isPlayer ? 'bad' : 'info');
        if (this.particles) {
          this.particles.flash(hit.world, 1.4);
          this.particles.smoke(hit.world, new THREE.Vector3(0, 1.4, 0), 0.5, 0.8, [1.0, 0.72, 0.3], 0.6);
        }
      }
      ball.recent.set(s, ball.age + 0.4);
      return 'penetrated';
    }

    // ----- Обшивка, палуба, транец, вельсы, шпангоуты, переборки -----
    const res = s.resistance * SETTINGS.hullStrength / s.weak;

    if (ammo === 'chain') {
      // Цепной снаряд по обшивке — рикошет с валом щепы, без пробития
      s.health -= (KE / res) * s.maxHealth * 0.5;
      this.tint(s, 0.85);
      this.spawnSplinters(ship, hit.world, dir, 6, 0.7);
      ball.recent.set(s, ball.age + 0.4);
      if (s.health <= 0) {
        this.destroySection(ship, s, hit.world, dir, false);
        if (s.belowWater) {
          this.addLeak(ship, s, hit.local);
          this.notify('Обшивка выломана цепным снарядом — течь!', ship.isPlayer ? 'bad' : 'good');
        }
      } else {
        this.notify('Цепной снаряд рикошетит от обшивки!', ship.isPlayer ? 'bad' : 'info');
      }
      return 'stopped';
    }

    if (ammo === 'grape') {
      // Мелкие вмятины; вскрыть обшивку картечь не может
      s.health -= (KE / res) * s.maxHealth * 0.15;
      if (s.health <= 0) {
        this.destroySection(ship, s, hit.world, dir, false);
        if (s.belowWater) this.addLeak(ship, s, hit.local);
      }
      return 'stopped';
    }

    // Ядро: энергия против сопротивления секции
    if (KE > res) {
      const v0 = ball.vel.length();
      const v1 = Math.sqrt(Math.max(625, v0 * v0 - 2 * res / ball.mass));
      this.destroySection(ship, s, hit.world, dir, true);
      ball.vel.setLength(v1);
      ball.recent.set(s, ball.age + 0.4);
      if (s.belowWater) {
        this.addLeak(ship, s, hit.local);
        this.notify(
          ship.isPlayer ? 'Пробоина ниже ватерлинии! Вода поступает в трюм!' : 'Враг получил пробоину ниже ватерлинии!',
          ship.isPlayer ? 'bad' : 'good'
        );
      } else if (s.isFrame) {
        this.notify('Шпангоут разрушен — соседняя обшивка ослаблена!', ship.isPlayer ? 'warn' : 'info');
      }
      return 'penetrated';
    }

    // Не пробил: трещины, щепки, застревание ядра
    s.health -= (KE / res) * s.maxHealth * 0.75;
    this.tint(s, 0.85);
    this.spawnSplinters(ship, hit.world, dir, 4, 0.4);
    if (s.health <= 0) {
      this.destroySection(ship, s, hit.world, dir, false);
      if (s.belowWater) {
        this.addLeak(ship, s, hit.local);
        this.notify('Обшивка выломана — течь!', ship.isPlayer ? 'bad' : 'good');
      }
    }
    return 'stopped';
  }

  // Попадание в линь такелажа. AABB линь-секции шире троса, поэтому
  // уточняем реальное расстояние «путь снаряда — трос».
  _hitRigging(ball, hit, s, dir, ammo) {
    const rig = s.ref;
    const ship = hit.ship;
    if (!rig || !rig.alive) {
      ball.recent.set(s, ball.age + 0.3);
      return 'penetrated';
    }
    const dist = segSegDist(hit.l0, hit.l1, rig.a, rig.b, this._seg);
    const hitRadius = ammo === 'chain' ? 0.9 : 0.65;
    if (dist > hitRadius) {
      // пролетел мимо троса внутри широкой AABB-коробки
      ball.recent.set(s, ball.age + 0.25);
      return 'penetrated';
    }

    let sever;
    if (ammo === 'chain') sever = true;        // цепной рубит трос гарантированно
    else if (ammo === 'grape') sever = Math.random() < 0.30;
    else sever = Math.random() < 0.35;         // ядро перебивает снасть у талрепа

    if (sever) {
      const snapped = this.severRigging(ship, rig, dir);
      ball.vel.multiplyScalar(ammo === 'chain' ? 0.55 : 0.85);
      if (this.particles && snapped) {
        // Хлопок лопнувшего троса
        this.particles.smoke(hit.world, new THREE.Vector3(0, 1.2, 0), 0.25, 0.3, [0.5, 0.44, 0.34], 0.4);
        this.spawnSplinters(ship, hit.world, dir, 2, 0.3);
      }
    } else {
      ball.vel.multiplyScalar(0.9);
    }
    ball.recent.set(s, ball.age + 0.4);
    return 'penetrated';
  }

  // Перебивание троса такелажа: линь рвётся, мачта теряет поддержку.
  // Возвращает true, если линь был жив и перебит именно сейчас.
  severRigging(ship, rig, dirWorld) {
    if (!rig.alive) return false;
    rig.alive = false;
    if (rig.mesh) rig.mesh.visible = false;

    const m = rig.mast;
    if (m && m.alive) {
      m.rigsSevered = (m.rigsSevered || 0) + 1;
      for (const s of ship.sections) {
        if (s.kind !== 'mast' || s.ref !== m || !s.alive) continue;
        s.health -= 45 + 18 * m.rigsSevered;
        this.tint(s, 0.9);
        if (s.health <= 0) {
          const d = dirWorld && dirWorld.lengthSq() > 1e-6
            ? dirWorld.clone().setY(0).normalize()
            : new THREE.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();
          this.breakMast(ship, m, d);
        } else {
          this.notify(
            `${rig.name} перебит! ${m.name} расшаталась (${m.rigsSevered} линь(ей) потеряно)`,
            ship.isPlayer ? 'bad' : 'good');
        }
        break;
      }
    } else {
      this.notify(`${rig.name} перебит!`, ship.isPlayer ? 'bad' : 'good');
    }
    return true;
  }

  // ---------- Разрушение секции ----------
  destroySection(ship, s, pointWorld, dirWorld, penetrated) {
    if (!s.alive) return;
    s.alive = false;
    // Выбитое орудие перестаёт стрелять (раньше продолжало палить невидимым)
    if (s.kind === 'gun' && s.ref) s.ref.alive = false;
    if (s.mesh && s.kind !== 'mast') s.mesh.visible = false;

    const min = s.aabb.min, max = s.aabb.max;
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const bigEnough = size[0] > 0.12 || size[1] > 0.12 || size[2] > 0.12;

    if (bigEnough) {
      // Крупные обломки досок
      const n = 3 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        const hx = Math.max(0.07, size[0] * (0.12 + Math.random() * 0.3));
        const hy = Math.max(0.05, size[1] * (0.12 + Math.random() * 0.3));
        const hz = Math.max(0.25, size[2] * (0.15 + Math.random() * 0.35));
        const lc = _v1.set(
          (min[0] + max[0]) / 2 + (Math.random() - 0.5) * size[0] * 0.5,
          (min[1] + max[1]) / 2 + (Math.random() - 0.5) * size[1] * 0.5,
          (min[2] + max[2]) / 2 + (Math.random() - 0.5) * size[2] * 0.5
        );
        const pos = ship.worldPoint(lc, _v2);
        const vel = new THREE.Vector3(
          dirWorld.x * (3 + Math.random() * 5) + (Math.random() - 0.5) * 4,
          1.5 + Math.random() * 3,
          dirWorld.z * (3 + Math.random() * 5) + (Math.random() - 0.5) * 4
        );
        this.spawnDebris({ position: pos.clone(), halfExtents: [hx, hy, hz], velocity: vel, ttl: 18 + Math.random() * 12, mass: 90 });
      }
      // Вторичные осколки с обратной стороны борта
      if (penetrated && s.side !== 0) {
        const outLocal = _v1.set(-Math.sign(s.side) * (Math.abs(max[0]) + 0.3), (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
        const outWorld = ship.worldPoint(outLocal, _v2);
        const outDir = new THREE.Vector3(-Math.sign(s.side), 0, 0).applyQuaternion(ship.group.quaternion);
        this.spawnSplinters(ship, outWorld, outDir, 5, 0.9);
      }
      this.spawnSplinters(ship, pointWorld || ship.worldPoint(_v1.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2), _v2), dirWorld, 8, 1.0);
    }

    // Спутанные конструкции
    this.weakenNeighbors(ship, s);
    if (s.kind === 'panel' && !s.isFrame && !s.wale && (s.band === 2 || s.band === 3)) {
      for (const w of ship.sections) {
        if (!w.alive || !w.wale || w.side !== s.side) continue;
        if (Math.abs(w.station - s.station) <= 1 && Math.random() < 0.6) {
          w.alive = false;
          if (w.mesh) w.mesh.visible = false;
        }
      }
    }
    if (s.kind === 'panel' && s.band === 3) {
      const sz = (s.aabb.min[2] + s.aabb.max[2]) / 2;
      for (const g of ship.guns) {
        if (g.side === s.side && Math.abs(g.z - sz) < 1.4) g.lid.visible = false;
      }
    }
    if (this.particles && bigEnough) {
      this.particles.smoke(pointWorld || _v1, new THREE.Vector3(0, 1.2, 0), 0.8, 0.9, [0.55, 0.42, 0.28], 0.4);
    }
  }

  // ---------- Мачты: физический перелом ----------
  breakMast(ship, m, dirWorld) {
    if (!m.alive) return;
    m.alive = false;
    // Такелаж мачты отрывается вместе с ней (линь рвётся у палубы)
    for (const rig of (m.rigs || [])) {
      rig.alive = false;
      if (rig.mesh) rig.mesh.visible = false;
    }
    for (const s of ship.sections) {
      if ((s.kind === 'mast' && s.ref === m) || (s.kind === 'sail' && s.ref && s.ref.mast === m)) {
        s.alive = false;
      }
    }
    const wp = new THREE.Vector3();
    const wq = new THREE.Quaternion();
    m.group.getWorldPosition(wp);
    m.group.getWorldQuaternion(wq);
    this.scene.attach(m.group);

    const R = this.RAPIER;
    // ВАЖНО: setRotation на дескрипторе ломает конвертацию wasm-bindgen
    // («recursive use of an object») — кватернион выставляем уже созданному телу.
    m.fallenBody = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(wp.x, wp.y, wp.z)
        .setLinearDamping(0.12).setAngularDamping(0.5)
        // CCD отключён: длинный коллайдер на 60 Гц не туннелирует,
        // а CCD-контакты в rapier 0.14 стабильно ловили wasm-трап
    );
    m.fallenBody.setRotation({ x: wq.x, y: wq.y, z: wq.z, w: wq.w }, true);
    this.world.createCollider(
      R.ColliderDesc.cylinder(m.height * 0.5, Math.max(0.22, m.radius * 2.4))
        .setTranslation(0, m.height * 0.5, 0)
        .setMass(ship.config.mass * 0.018)
        .setCollisionGroups(GROUP_WRECK),
      m.fallenBody
    );
    m.fallenBody.setAngvel({
      x: (Math.random() - 0.35) * 0.8 + dirWorld.z * 0.3,
      y: (Math.random() - 0.5) * 0.8,
      z: (Math.random() - 0.35) * 0.8 - dirWorld.x * 0.3
    }, true);

    this.spawnSplinters(ship, wp.clone().add(_v3.set(0, m.height * 0.45, 0)), dirWorld, 14, 1.6);
    this.notify(`${m.name} перебита и падает за борт!`, ship.isPlayer ? 'bad' : 'good');
  }

  // ---------- Пробоина ниже ватерлинии ----------
  addLeak(ship, section, localPoint) {
    const min = section.aabb.min, max = section.aabb.max;
    const area = Math.max(0.25, (max[1] - min[1]) * (max[2] - min[2]) * 0.22);
    ship.leaks.push({
      local: new THREE.Vector3(
        Math.max(min[0], Math.min(max[0], localPoint.x)),
        Math.min(max[1], 0.3),
        Math.max(min[2], Math.min(max[2], localPoint.z))
      ),
      area
    });
  }

  weakenNeighbors(ship, s) {
    for (const n of ship.sections) {
      if (!n.alive || n === s || n.kind === 'sail' || n.kind === 'gun' || n.kind === 'mast') continue;
      const sameBand = n.band === s.band && n.side === s.side && Math.abs(n.station - s.station) <= 1;
      const sameColumn = n.station === s.station && n.side === s.side && Math.abs(n.band - s.band) === 1;
      if (sameBand || sameColumn) {
        n.weak = Math.min(2.6, n.weak + (s.isFrame ? 0.9 : 0.55));
        this.tint(n, 0.88);
      }
    }
  }

  tint(s, k) {
    if (!s.mesh || !s.baseMaterial) return;
    if (s.mesh.material === s.baseMaterial) {
      s.mesh.material = s.baseMaterial.clone();
      s.mesh.material.userData.clone = true;
    }
    if (s.mesh.material.color) s.mesh.material.color.multiplyScalar(k);
  }

  // ---------- Физические обломки ----------
  spawnDebris({ position, halfExtents, velocity, angVel, ttl, mass }) {
    if (this.debris.length >= 150) this._removeDebris(0);
    const mesh = new THREE.Mesh(this.debrisGeo, this.debrisMat);
    mesh.scale.set(halfExtents[0] * 2, halfExtents[1] * 2, halfExtents[2] * 2);
    mesh.position.copy(position);
    mesh.castShadow = true;
    this.scene.add(mesh);

    const R = this.RAPIER;
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(position.x, position.y, position.z)
      // Контакты обломкам отключены через collisionGroups (см. config.js):
      // тела обрабатывают только гравитацию и наши импульсы плавучести
    );
    this.world.createCollider(
      R.ColliderDesc.cuboid(halfExtents[0], halfExtents[1], halfExtents[2])
        .setMass(mass).setCollisionGroups(GROUP_DEBRIS),
      body
    );
    body.setLinvel({ x: velocity.x, y: velocity.y, z: velocity.z }, true);
    const av = angVel || {
      x: (Math.random() - 0.5) * 6, y: (Math.random() - 0.5) * 6, z: (Math.random() - 0.5) * 6
    };
    body.setAngvel(av, true);

    this.debris.push({ mesh, body, age: 0, ttl, mass, halfY: halfExtents[1], touched: false });
  }

  spawnSplinters(ship, posWorld, dirWorld, count, power) {
    if (!posWorld) return;
    for (let i = 0; i < count; i++) {
      const l = 0.12 + Math.random() * 0.24;
      // Разводка по направлению полёта — исключаем взаимоперекрытие щепок
      const spread = 0.14 * (i - count / 2);
      const vel = new THREE.Vector3(
        dirWorld.x * (5 + Math.random() * 12) * power + (Math.random() - 0.5) * 7,
        (2 + Math.random() * 5) * power,
        dirWorld.z * (5 + Math.random() * 12) * power + (Math.random() - 0.5) * 7
      );
      this.spawnDebris({
        position: posWorld.clone()
          .add(_v1.set((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6))
          .addScaledVector(dirWorld, spread),
        halfExtents: [0.035, 0.035, l * 0.5],
        velocity: vel,
        ttl: 6 + Math.random() * 4,
        mass: 7
      });
      const d = this.debris[this.debris.length - 1];
      if (d) d.mesh.material = this.splinterMat;
    }
  }

  _removeDebris(i) {
    const d = this.debris[i];
    this.world.removeRigidBody(d.body);
    this.scene.remove(d.mesh);
    this.debris.splice(i, 1);
  }

  clearDebris() {
    for (let i = this.debris.length - 1; i >= 0; i--) this._removeDebris(i);
  }

  repairAll() {
    for (const ship of this.ships) ship.repair();
  }

  resetAll() {
    this.repairAll();
    this.clearDebris();
  }

  // ---------- Обновление: обломки и упавшие мачты ----------
  update(dt) {
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      // NaN-страховка: испорченное тело удаляем ДО того, как оно отравит солвер
      const pre = d.body.translation();
      if (!Number.isFinite(pre.x + pre.y + pre.z)) {
        this._removeDebris(i);
        continue;
      }
      d.age += dt;
      const bp = d.body.translation();
      const h = this.ocean.getHeight(bp.x, bp.z);
      const sub = h - bp.y;
      if (sub > 0) {
        if (!d.touched && sub > d.halfY) {
          d.touched = true;
          if (this.particles) {
            this.particles.spray(_bp.set(bp.x, h, bp.z), null, 5, 0.5);
            this.particles.ring(_bp.set(bp.x, h, bp.z), 0.45);
          }
        }
        // Плавучесть лёгкого дерева
        const F = d.mass * G * Math.min(sub / (d.halfY * 2 + 0.4) + 0.18, 1.14);
        d.body.applyImpulse({ x: 0, y: F * dt, z: 0 }, true);
        const lv = d.body.linvel();
        const damp = Math.min(1, sub / 0.8);
        d.body.applyImpulse({
          x: -lv.x * d.mass * 2.4 * damp * dt,
          y: -lv.y * d.mass * 0.7 * dt,
          z: -lv.z * d.mass * 2.4 * damp * dt
        }, true);
        const av = d.body.angvel();
        d.body.applyTorqueImpulse({
          x: -av.x * d.mass * 0.6 * dt,
          y: -av.y * d.mass * 0.6 * dt,
          z: -av.z * d.mass * 0.6 * dt
        }, true);
      }
      if (d.age > d.ttl) {
        if (d.age > d.ttl + 3) { this._removeDebris(i); continue; }
        // затухание
        d.mesh.scale.multiplyScalar(Math.max(0.05, 1 - dt * 0.8));
      }
      d.mesh.position.set(bp.x, bp.y, bp.z);
      const br = d.body.rotation();
      d.mesh.quaternion.set(br.x, br.y, br.z, br.w);
    }

    // Упавшие мачты: синхронизация и плавучесть
    for (const ship of this.ships) {
      for (const m of ship.masts) {
        if (!m.fallenBody) continue;
        const fb = m.fallenBody.translation();
        if (!Number.isFinite(fb.x + fb.y + fb.z)) {
          // Испорченное тело рангоута — отстыковываем, меш останется на месте
          this.world.removeRigidBody(m.fallenBody);
          m.fallenBody = null;
          continue;
        }
        const bp = m.fallenBody.translation();
        const h = this.ocean.getHeight(bp.x, bp.z);
        const sub = h - bp.y;
        const mass = ship.config.mass * 0.018;
        if (sub > -0.5) {
          if (!m.splashed) {
            m.splashed = true;
            if (this.particles) {
              this.particles.spray(_bp.set(bp.x, h, bp.z), null, 18, 1.4);
              this.particles.ring(_bp.set(bp.x, h, bp.z), 1.6);
            }
          }
          const F = mass * G * Math.min(sub / 3.2, 0.72);
          m.fallenBody.applyImpulse({ x: 0, y: F * dt, z: 0 }, true);
          const lv = m.fallenBody.linvel();
          m.fallenBody.applyImpulse({
            x: -lv.x * mass * 0.5 * dt, y: -lv.y * mass * 0.5 * dt, z: -lv.z * mass * 0.5 * dt
          }, true);
        }
        m.group.position.set(bp.x, bp.y, bp.z);
        const br = m.fallenBody.rotation();
        m.group.quaternion.set(br.x, br.y, br.z, br.w);
      }
    }
  }
}
