// ============================================================
// Sea of Freedom — Этап 1
// src/ai.js — ИИ корабля-мишени на полигоне: держит игрока на
// траверзе, поддерживает дистанцию боя и даёт бортовые залпы
// с упреждением. Управляется флагом enemyReturnFire в GUI.
// ============================================================
import * as THREE from 'three';

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class EnemyBrain {
  constructor(enemy, target, settings, ui) {
    this.enemy = enemy;
    this.target = target;
    this.settings = settings;
    this.ui = ui;
    this.fireTimer = 4;
    this._q = new THREE.Quaternion();
    this._fwd = new THREE.Vector3();
    this._aim = new THREE.Vector3();
  }

  reset() {
    this.fireTimer = 4;
  }

  update(dt) {
    const e = this.enemy;
    const t = this.target;
    if (e.sunk || t.sunk || !this.settings.enemyReturnFire) return;

    const bp = e.body.translation();
    const tp = t.body.translation();
    const dx = tp.x - bp.x, dz = tp.z - bp.z;
    const dist = Math.hypot(dx, dz);

    // Курс и пеленг цели
    const br = e.body.rotation();
    this._q.set(br.x, br.y, br.z, br.w);
    this._fwd.set(0, 0, 1).applyQuaternion(this._q);
    const heading = Math.atan2(this._fwd.x, this._fwd.z);
    const bearing = Math.atan2(dx, dz);
    const diff = wrapAngle(bearing - heading); // + = цель справа

    // Держать цель на траверзе (±80..95°)
    const ab = Math.abs(diff);
    if (ab < 1.22) e.rudderInput = -Math.sign(diff || 1) * 0.85;
    else if (ab > 1.75) e.rudderInput = Math.sign(diff || 1) * 0.7;
    else e.rudderInput = 0;

    // Дистанция боя
    e.sailSet = dist > 170 ? 1 : (dist < 75 ? 0.15 : 0.55);

    // Залпы (ИИ стреляет ядрами — им не нужны изыски против такелажа игрока)
    this.fireTimer -= dt;
    if (this.fireTimer <= 0 && dist < 380) {
      const aim = t.aimPointWorld(this._aim);
      const side = Math.sign(diff || 1);
      const n = e.fireBroadside(side, aim, 'round');
      this.fireTimer = n > 0 ? 2.6 + Math.random() * 2.4 : 1.1;
      if (n > 0 && this.ui) this.ui.notify('Вражеский борт дал залп!', 'warn');
    }
  }
}
