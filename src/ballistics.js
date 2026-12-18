// ============================================================
// Sea of Freedom — Этап 1
// src/ballistics.js — полёт трёх типов боеприпасов XVII века:
//  • ядро (round): чугунный шар, гравитация + квадратичное
//    сопротивление воздуха, пробитие корпусов по энергии;
//  • цепной снаряд (chain): связка двух ядер на цепи, вращается
//    в полёте, рвёт такелаж и вспарывает паруса;
//  • картечь (grape): веер мелких шаров — высокая скорость
//    падения энергии, эффективна только вблизи.
// Все типы дают всплески, кольца пены, пузыри и дымные трассеры.
// ============================================================
import * as THREE from 'three';
import { G, AMMO } from './config.js';

const DRAG_K = 0.00045; // базовое квадратичное сопротивление, 1/м (для ядра)
const SUBSTEPS = 2;

export class Ballistics {
  constructor(scene, ocean, particles, destruction) {
    this.scene = scene;
    this.ocean = ocean;
    this.particles = particles;
    this.destruction = destruction;
    this.balls = [];
    this.geo = new THREE.SphereGeometry(1, 12, 10);
    this.mat = new THREE.MeshStandardMaterial({ color: 0x1d2024, roughness: 0.42, metalness: 0.85 });
    this.chainLinkMat = new THREE.MeshStandardMaterial({ color: 0x2a2620, roughness: 0.8, metalness: 0.4 });
  }

  // Создание снаряда. opts: { position, dir, speed, owner, mass, radius, ammo }
  spawnBall(opts) {
    const ammoDef = AMMO[opts.ammo] || AMMO.round;
    let mesh;
    if (opts.ammo === 'chain') {
      // Связка: два ядра на соединительной цепи — крутится в полёте
      mesh = new THREE.Group();
      const ballGeo = new THREE.SphereGeometry(1, 10, 8);
      const b1 = new THREE.Mesh(ballGeo, this.mat);
      const b2 = new THREE.Mesh(ballGeo, this.mat);
      const r = opts.radius;
      b1.scale.setScalar(r);
      b2.scale.setScalar(r);
      b1.position.set(0, r * 2.4, 0);
      b2.position.set(0, -r * 2.4, 0);
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.28, r * 0.28, r * 4.8, 6), this.chainLinkMat);
      mesh.add(b1, b2, bar);
      mesh.scale.setScalar(1.0);
    } else {
      mesh = new THREE.Mesh(this.geo, this.mat);
      mesh.scale.setScalar(opts.radius);
    }
    mesh.position.copy(opts.position);
    this.scene.add(mesh);
    this.balls.push({
      mesh,
      pos: opts.position.clone(),
      vel: opts.dir.clone().normalize().multiplyScalar(opts.speed),
      owner: opts.owner, mass: opts.mass, radius: opts.radius,
      ammo: opts.ammo || 'round',
      drag: ammoDef.drag,
      ttl: ammoDef.ttl,
      spin: Math.random() * Math.PI * 2,
      age: 0, trailT: 0,
      recent: new Map() // секции, недавно задетые этим снарядом
    });
  }

  update(dt) {
    const h = dt / SUBSTEPS;
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.age += dt;
      // NaN-страховка: испорченный снаряд молча убираем
      if (!Number.isFinite(b.pos.x + b.pos.y + b.pos.z + b.vel.x + b.vel.y + b.vel.z)) {
        this._remove(i);
        continue;
      }
      if (b.age > b.ttl || b.pos.lengthSq() > 2400000) { this._remove(i); continue; }

      let removed = false;
      for (let s = 0; s < SUBSTEPS && !removed; s++) {
        b.vel.y -= G * h;
        const sp = b.vel.length();
        // Цепной и картечь быстрее теряют скорость (плохая аэродинамика)
        b.vel.multiplyScalar(1 / (1 + b.drag * sp * h));
        const p0 = b.pos.clone();
        b.pos.addScaledVector(b.vel, h);

        // Попадание в воду — всплеск
        const wh = this.ocean.getHeight(b.pos.x, b.pos.z);
        if (b.pos.y < wh) {
          this.splashFX(b.pos.x, wh, b.pos.z, b.vel.length(), b.ammo);
          this._remove(i);
          removed = true;
          break;
        }

        // Попадания в секции кораблей (корпус, такелаж, паруса, орудия)
        const hit = this.destruction.segmentHit(b, p0, b.pos, b.radius);
        if (hit) {
          const res = this.destruction.applyBallHit(b, hit);
          if (res === 'stopped') {
            this._remove(i);
            removed = true;
          }
        }
      }
      if (removed) continue;

      // Вращение цепной связки
      if (b.ammo === 'chain') {
        b.spin += dt * 13;
        b.mesh.rotation.z = b.spin;
        b.mesh.rotation.x = Math.sin(b.spin * 0.31) * 0.5;
      }

      // Дымный трассер полёта
      b.trailT += dt;
      if (b.trailT > 0.05 && this.particles) {
        b.trailT = 0;
        this.particles.smoke(b.pos, new THREE.Vector3(0, 0.4, 0), 0.22, 0.42, [0.6, 0.6, 0.6], 0.2);
      }
      b.mesh.position.copy(b.pos);
    }
  }

  splashFX(x, y, z, speed, ammo) {
    if (!this.particles) return;
    const p = new THREE.Vector3(x, y, z);
    const scale = ammo === 'grape' ? 0.35 : (ammo === 'chain' ? 1.25 : 1);
    const strength = Math.min(2.4, speed / 70) * scale;
    this.particles.spray(p, null, Math.round((10 + 16 * strength) / scale), strength);
    if (strength > 0.35) {
      this.particles.ring(p, strength);
      this.particles.flash(p, 1.2 * strength);
      this.particles.bubbles(p, 5);
    }
  }

  _remove(i) {
    this.scene.remove(this.balls[i].mesh);
    this.balls.splice(i, 1);
  }

  reset() {
    for (let i = this.balls.length - 1; i >= 0; i--) this._remove(i);
  }
}
