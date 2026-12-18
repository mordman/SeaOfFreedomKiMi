// ============================================================
// Sea of Freedom — Этап 1
// src/ballistics.js — физика полёта чугунных ядер: гравитация,
// квадратичное сопротивление воздуха, коллизии с секциями
// кораблей и поверхностью воды (всплески, кольца пены, пузыри),
// дымный трассер, вспышки выстрелов (мазл-эффекты в ship.js).
// ============================================================
import * as THREE from 'three';
import { G } from './config.js';

const DRAG_K = 0.00045; // квадратичное сопротивление, 1/м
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
  }

  spawnBall({ position, dir, speed, owner, mass, radius }) {
    const mesh = new THREE.Mesh(this.geo, this.mat);
    mesh.scale.setScalar(radius);
    mesh.position.copy(position);
    this.scene.add(mesh);
    this.balls.push({
      mesh,
      pos: position.clone(),
      vel: dir.clone().normalize().multiplyScalar(speed),
      owner, mass, radius,
      age: 0, trailT: 0,
      recent: new Map() // секции, недавно пробитые этим ядром
    });
  }

  update(dt) {
    const h = dt / SUBSTEPS;
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.age += dt;
      if (b.age > 25 || b.pos.lengthSq() > 2400000) { this._remove(i); continue; }

      let removed = false;
      for (let s = 0; s < SUBSTEPS && !removed; s++) {
        b.vel.y -= G * h;
        const sp = b.vel.length();
        b.vel.multiplyScalar(1 / (1 + DRAG_K * sp * h));
        const p0 = b.pos.clone();
        b.pos.addScaledVector(b.vel, h);

        // Попадание в воду — всплеск
        const wh = this.ocean.getHeight(b.pos.x, b.pos.z);
        if (b.pos.y < wh) {
          this.splashFX(b.pos.x, wh, b.pos.z, b.vel.length());
          this._remove(i);
          removed = true;
          break;
        }

        // Попадание в секции кораблей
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

      // Дымный трассер полёта
      b.trailT += dt;
      if (b.trailT > 0.05 && this.particles) {
        b.trailT = 0;
        this.particles.smoke(b.pos, new THREE.Vector3(0, 0.4, 0), 0.22, 0.42, [0.6, 0.6, 0.6], 0.2);
      }
      b.mesh.position.copy(b.pos);
    }
  }

  splashFX(x, y, z, speed) {
    if (!this.particles) return;
    const p = new THREE.Vector3(x, y, z);
    const strength = Math.min(2.4, speed / 70);
    this.particles.spray(p, null, Math.round(10 + 16 * strength), strength);
    this.particles.ring(p, strength);
    this.particles.flash(p, 1.2 * strength);
    this.particles.bubbles(p, 5);
  }

  _remove(i) {
    this.scene.remove(this.balls[i].mesh);
    this.balls.splice(i, 1);
  }

  reset() {
    for (let i = this.balls.length - 1; i >= 0; i--) this._remove(i);
  }
}
