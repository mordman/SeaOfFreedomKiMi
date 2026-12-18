// ============================================================
// Sea of Freedom — Этап 1
// src/particles.js — пул спрайтовых частиц на THREE.Points:
// дым выстрелов, вспышки, брызги, пузыри, кольца пены на воде.
// ============================================================
import * as THREE from 'three';

const VERT = /* glsl */`
  attribute float aSize;
  attribute vec4 aColor;
  varying vec4 vColor;
  uniform float uScale;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float d = max(-mv.z, 0.6);
    gl_PointSize = aSize * uScale / d;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */`
  varying vec4 vColor;
  void main() {
    float dist = length(gl_PointCoord - vec2(0.5));
    float alpha = smoothstep(0.5, 0.14, dist) * vColor.a;
    if (alpha < 0.012) discard;
    gl_FragColor = vec4(vColor.rgb, alpha);
  }
`;

function makePointsSystem(scene, capacity, blending) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(capacity * 3);
  const size = new Float32Array(capacity);
  const color = new Float32Array(capacity * 4);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aColor', new THREE.BufferAttribute(color, 4).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: { uScale: { value: 500 } },
    transparent: true,
    depthWrite: false,
    blending
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  scene.add(points);
  return { points, geo, pos, size, color, list: [] };
}

let ringGeo = null;

export class Particles {
  constructor(scene, ocean) {
    this.scene = scene;
    this.ocean = ocean;
    this.alpha = makePointsSystem(scene, 1600, THREE.NormalBlending);  // дым, пыль, древесная труха
    this.add = makePointsSystem(scene, 900, THREE.AdditiveBlending);   // вспышки, брызги, пузыри
    this.rings = [];
    if (!ringGeo) {
      ringGeo = new THREE.RingGeometry(0.55, 1.0, 26);
      ringGeo.rotateX(-Math.PI / 2);
    }
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xeaf6f2, transparent: true, opacity: 0.75,
      depthWrite: false, side: THREE.DoubleSide
    });
    this._t = 0;
  }

  setRenderScale(scalePx) {
    this.alpha.points.material.uniforms.uScale.value = scalePx;
    this.add.points.material.uniforms.uScale.value = scalePx;
  }

  _spawn(sys, o) {
    if (sys.list.length >= 1000) sys.list.shift();
    sys.list.push({
      x: o.p.x, y: o.p.y, z: o.p.z,
      vx: o.v.x, vy: o.v.y, vz: o.v.z,
      age: 0, life: o.life,
      s0: o.s0, s1: o.s1 ?? o.s0,
      a0: o.a0, a1: o.a1 ?? 0,
      cr: o.cr, cg: o.cg, cb: o.cb,
      kind: o.kind, grav: o.grav ?? 0, drag: o.drag ?? 0
    });
  }

  // Дым: серое облако, дрейфует по ветру.
  smoke(p, v, s0, life, rgb = [0.72, 0.72, 0.72], alpha = 0.34) {
    this._spawn(this.alpha, {
      p, v, s0, s1: s0 * 2.6, life, a0: alpha,
      cr: rgb[0], cg: rgb[1], cb: rgb[2], kind: 'smoke', drag: 0.55, grav: 0.35
    });
  }

  // Вспышка выстрела: короткое аддитивное пятно.
  flash(p, size, life = 0.13) {
    this._spawn(this.add, {
      p, v: new THREE.Vector3(), s0: size, s1: size * 0.35, life, a0: 0.95,
      cr: 1.0, cg: 0.82, cb: 0.45, kind: 'flash'
    });
  }

  // Брызги: конус вверх, затем падение.
  spray(p, v, count, spread = 1) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (0.35 + Math.random() * 0.65) * spread;
      this._spawn(this.add, {
        p, v: new THREE.Vector3(Math.cos(a) * sp * 1.4, 1.6 + Math.random() * 3.4 * spread, Math.sin(a) * sp * 1.4),
        s0: 0.28 + Math.random() * 0.35, s1: 0.1, life: 0.55 + Math.random() * 0.55, a0: 0.8,
        cr: 0.88, cg: 0.95, cb: 0.97, kind: 'spray', grav: 9.81 * 0.75, drag: 0.25
      });
    }
  }

  // Пузыри поднимаются и слегка вихляют.
  bubbles(p, count) {
    for (let i = 0; i < count; i++) {
      this._spawn(this.add, {
        p, v: new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.8 + Math.random() * 1.4, (Math.random() - 0.5) * 0.4),
        s0: 0.09 + Math.random() * 0.12, s1: 0.16, life: 1.4 + Math.random() * 1.6, a0: 0.55,
        cr: 0.6, cg: 0.78, cb: 0.85, kind: 'bubble', grav: -1.2
      });
    }
  }

  // Расширяющееся кольцо пены на поверхности воды.
  ring(p, strength = 1) {
    if (this.rings.length > 30) this.rings.shift();
    const mesh = new THREE.Mesh(ringGeo, this.ringMat.clone());
    mesh.position.set(p.x, this.ocean.getHeight(p.x, p.z), p.z);
    mesh.scale.setScalar(0.6);
    mesh.renderOrder = 4;
    this.scene.add(mesh);
    this.rings.push({ mesh, age: 0, life: 1.6 + strength * 0.8, strength });
  }

  update(dt, wind) {
    this._t += dt;
    for (const sys of [this.alpha, this.add]) {
      const list = sys.list;
      let n = 0;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        p.age += dt;
        if (p.age >= p.life) continue;
        const k = p.age / p.life;
        switch (p.kind) {
          case 'smoke':
            p.vy += p.grav * dt;
            p.vx += wind.x * 0.55 * dt; p.vz += wind.z * 0.55 * dt;
            p.vx *= 1 - p.drag * dt; p.vz *= 1 - p.drag * dt;
            break;
          case 'spray':
            p.vy -= p.grav * dt;
            p.vx *= 1 - p.drag * dt; p.vz *= 1 - p.drag * dt;
            break;
          case 'bubble': {
            p.vy -= p.grav * dt;
            p.vx = Math.sin(this._t * 6 + p.x) * 0.35;
            p.vz = Math.cos(this._t * 5.2 + p.z) * 0.35;
            break;
          }
          default: break;
        }
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        list[n] = p; n++;
        const j = n - 1;
        sys.pos[j * 3] = p.x; sys.pos[j * 3 + 1] = p.y; sys.pos[j * 3 + 2] = p.z;
        sys.size[j] = p.s0 + (p.s1 - p.s0) * k;
        const a = p.a0 * (1 - k) * (p.kind === 'smoke' ? Math.min(1, (1 - k) * 3) : 1);
        sys.color[j * 4] = p.cr; sys.color[j * 4 + 1] = p.cg; sys.color[j * 4 + 2] = p.cb; sys.color[j * 4 + 3] = a;
      }
      list.length = n;
      sys.geo.setDrawRange(0, n);
      if (n > 0) {
        sys.geo.attributes.position.needsUpdate = true;
        sys.geo.attributes.aSize.needsUpdate = true;
        sys.geo.attributes.aColor.needsUpdate = true;
      }
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      const k = r.age / r.life;
      if (k >= 1) {
        this.scene.remove(r.mesh);
        r.mesh.material.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const s = 0.6 + k * 9 * r.strength;
      r.mesh.scale.set(s, 1, s);
      r.mesh.material.opacity = 0.75 * (1 - k) * (1 - k);
      r.mesh.position.y = this.ocean.getHeight(r.mesh.position.x, r.mesh.position.z);
    }
  }
}
