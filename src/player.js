// ============================================================
// Sea of Freedom — Этап 1
// src/player.js — переключение режимов камеры:
// орбитальная камера вокруг корабля и вид капитана от первого
// лица (ходьба WASD по палубе, обзор мышью с захватом курсора,
// вставание за штурвал, осмотр повреждений).
// ============================================================
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const UP = new THREE.Vector3(0, 1, 0);

export class PlayerController {
  constructor(camera, dom, ship, keys, ui) {
    this.camera = camera;
    this.dom = dom;
    this.ship = ship;
    this.keys = keys;
    this.ui = ui;
    this.mode = 'orbit';
    this.locked = false;
    this.yaw = 0;            // обзор капитана, 0 = взгляд в нос
    this.pitch = 0;
    this.eyeH = 1.62;
    this.speed = 3.2;
    this.nearWheel = false;
    this.local = new THREE.Vector3(0.5, 0, this.ship.qdFrontZ + 1.6);

    this.controls = new OrbitControls(camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 14;
    this.controls.maxDistance = 280;
    this.controls.maxPolarAngle = 1.52;
    this.controls.target.set(0, 8, 0);
    camera.position.set(48, 30, -58);

    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._q1 = new THREE.Quaternion();
    this._e = new THREE.Euler(0, 0, 0, 'YXZ');

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.dom;
      if (this.ui) this.ui.update(this.ui.lastHud || {});
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.yaw -= e.movementX * 0.0023;
      this.pitch = Math.max(-1.25, Math.min(1.25, this.pitch - e.movementY * 0.0023));
    });
    this.dom.addEventListener('click', () => {
      if (this.mode === 'captain' && !this.locked) {
        this.dom.requestPointerLock();
      }
    });
  }

  toggleMode() {
    this.mode = this.mode === 'orbit' ? 'captain' : 'orbit';
    if (this.mode === 'orbit') {
      if (document.pointerLockElement) document.exitPointerLock();
      // Продолжаем смотреть с палубы
      this.camera.position.copy(this.ship.group.localToWorld(this._v1.copy(this.local)));
      this.camera.position.add(this._v2.set(0, 18, 0));
      this.camera.lookAt(this.ship.group.position);
    } else {
      this.yaw = Math.atan2(
        this.camera.position.x - this.ship.group.position.x,
        this.camera.position.z - this.ship.group.position.z
      );
      if (this.ui) this.ui.notify('Режим капитана: клик по экрану — захват мыши, WASD — ходьба', 'info');
    }
    if (this.ui) this.ui.update(this.ui.lastHud || {});
  }

  update(dt) {
    const ship = this.ship;
    if (this.mode === 'orbit') {
      const p = ship.group.position;
      this.controls.target.lerp(this._v1.set(p.x, p.y + 8, p.z), 0.06);
      this.controls.enabled = true;
      this.controls.update();
    } else {
      this.controls.enabled = false;
      this._captain(dt);
    }
  }

  _captain(dt) {
    const ship = this.ship;
    const k = this.keys;

    // Движение в системе координат корабля
    const fwd = this._v1.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const right = this._v2.crossVectors(UP, fwd).normalize();
    let mx = 0, mz = 0;
    if (k.has('KeyW')) mz += 1;
    if (k.has('KeyS')) mz -= 1;
    if (k.has('KeyD')) mx += 1;
    if (k.has('KeyA')) mx -= 1;
    const len = Math.hypot(mx, mz);
    if (len > 0.01) {
      const sp = this.speed * (k.has('ShiftLeft') || k.has('ShiftRight') ? 1.7 : 1);
      this.local.x += (fwd.x * mz + right.x * mx) / len * sp * dt;
      this.local.z += (fwd.z * mz + right.z * mx) / len * sp * dt;
    }

    // Границы палубы (фальшборт не выпустит за борт)
    const c = ship.curves;
    const halfW = ship.walkHalfWidthAt(this.local.z);
    this.local.x = Math.max(-halfW, Math.min(halfW, this.local.x));
    this.local.z = Math.max(-c.halfL * 0.93, Math.min(c.halfL * 0.88, this.local.z));

    // Обход препятствий (мачты, штурвал, пушки, шлюпка, декор)
    for (const a of ship.avoid) {
      const dx = this.local.x - a.x, dz = this.local.z - a.z;
      const d = Math.hypot(dx, dz);
      if (d < a.r && d > 1e-4) {
        this.local.x = a.x + (dx / d) * a.r;
        this.local.z = a.z + (dz / d) * a.r;
      }
    }

    // Высота палубы в точке (бак/шканцы/трапы)
    this.local.y = ship.deckLevelLocal(this.local.z);

    // Штурвал рядом?
    this.nearWheel = false;
    if (ship.wheel) {
      const wp = ship.wheel.position;
      this.nearWheel = Math.hypot(this.local.x - wp.x, this.local.z - wp.z) < 1.6;
    }

    // Камера: глаза капитана, качает вместе с кораблём
    const eye = this._v1.copy(this.local);
    eye.y += this.eyeH;
    ship.group.localToWorld(eye);
    this.camera.position.copy(eye);

    this._e.set(this.pitch, this.yaw, 0);
    this._q1.setFromEuler(this._e);
    this.camera.quaternion.copy(ship.group.quaternion).multiply(this._q1);
  }
}
