// ============================================================
// Sea of Freedom — Этап 1
// src/textures.js — процедурная генерация PBR-текстур на Canvas 2D
// (дуб и сосна, палуба, парусина с пробиваемыми дырами, флаги наций)
// ============================================================
import * as THREE from 'three';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function toTexture(canvas, srgb = true) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// Доски корпуса: горизонтальный набор, волокна, швы, гвозди, потёртости.
export function makeWoodTexture({ base = '#6e4a2c', plank = 42, seed = 3, vertical = false, dark = 0.16 } = {}) {
  const W = 512, H = 512;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const rnd = mulberry32(seed);

  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

  const rows = Math.ceil(H / plank);
  for (let r = 0; r < rows; r++) {
    const y0 = r * plank;
    const shade = (rnd() - 0.5) * 26;
    ctx.fillStyle = `rgba(${shade > 0 ? 255 : 0},${shade > 0 ? 240 : 10},${shade > 0 ? 210 : 0},${Math.abs(shade) / 255})`;
    ctx.fillRect(0, y0, W, plank);

    // Волокна древесины — волнистые горизонтальные штрихи
    for (let i = 0; i < 34; i++) {
      const gy = y0 + rnd() * plank;
      ctx.strokeStyle = `rgba(20,12,6,${0.04 + rnd() * dark * 0.4})`;
      ctx.lineWidth = 0.6 + rnd() * 1.2;
      ctx.beginPath();
      let x = -10;
      ctx.moveTo(x, gy);
      while (x < W + 10) {
        x += 26 + rnd() * 30;
        ctx.quadraticCurveTo(x - 14, gy + (rnd() - 0.5) * 5, x, gy + (rnd() - 0.5) * 2.4);
      }
      ctx.stroke();
    }
    // Сучки
    if (rnd() < 0.45) {
      const kx = rnd() * W, ky = y0 + plank * 0.5;
      ctx.fillStyle = 'rgba(30,18,8,0.35)';
      ctx.beginPath();
      ctx.ellipse(kx, ky, 3.5 + rnd() * 3, 2 + rnd() * 1.5, rnd(), 0, Math.PI * 2);
      ctx.fill();
    }
    // Прессованный шов между досками
    ctx.strokeStyle = 'rgba(12,7,3,0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(0, y0 + 0.5); ctx.lineTo(W, y0 + 0.5); ctx.stroke();

    // Торцевые стыки + гвозди
    const butts = 1 + Math.floor(rnd() * 2);
    for (let b = 0; b < butts; b++) {
      const bx = rnd() * W;
      ctx.strokeStyle = 'rgba(12,7,3,0.45)';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(bx, y0); ctx.lineTo(bx, y0 + plank); ctx.stroke();
      ctx.fillStyle = 'rgba(15,10,6,0.8)';
      ctx.beginPath(); ctx.arc(bx - 5, y0 + 5, 1.5, 0, 6.3); ctx.fill();
      ctx.beginPath(); ctx.arc(bx + 5, y0 + plank - 5, 1.5, 0, 6.3); ctx.fill();
    }
  }

  // Общая потёртость/разводы
  for (let i = 0; i < 260; i++) {
    ctx.fillStyle = `rgba(${rnd() < 0.5 ? 0 : 255},${rnd() < 0.5 ? 0 : 240},${rnd() < 0.5 ? 0 : 200},${0.015 + rnd() * 0.03})`;
    ctx.fillRect(rnd() * W, rnd() * H, 3 + rnd() * 26, 2 + rnd() * 8);
  }

  if (vertical) {
    const c2 = makeCanvas(W, H);
    const x2 = c2.getContext('2d');
    x2.translate(W / 2, H / 2);
    x2.rotate(Math.PI / 2);
    x2.drawImage(canvas, -W / 2, -H / 2);
    return toTexture(c2);
  }
  return toTexture(canvas);
}

// Палуба: светлые продольные доски со конопаченными швами.
export function makeDeckTexture(seed = 5) {
  const t = makeWoodTexture({ base: '#a2865f', plank: 26, seed, vertical: true, dark: 0.1 });
  return t;
}

// Парусина: льняное полотно с горизонтальными швами полотнищ.
// Возвращает { canvas, ctx, texture, redraw() } — дыры рисуются в canvas (destination-out).
export function makeSailCanvas(seed = 7) {
  const W = 512, H = 512;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const rnd = mulberry32(seed);

  function redraw() {
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#e9e1c6';
    ctx.fillRect(0, 0, W, H);

    // Тканое плетение
    for (let i = 0; i < 2600; i++) {
      const g = rnd();
      ctx.fillStyle = `rgba(${g < 0.5 ? 120 : 255},${g < 0.5 ? 104 : 250},${g < 0.5 ? 78 : 226},${0.04 + rnd() * 0.05})`;
      ctx.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 4, 1 + rnd() * 2);
    }
    // Потёртости и подпалины
    for (let i = 0; i < 14; i++) {
      const x = rnd() * W, y = rnd() * H, r = 14 + rnd() * 44;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `rgba(160,140,100,${0.05 + rnd() * 0.08})`);
      grad.addColorStop(1, 'rgba(160,140,100,0)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.3); ctx.fill();
    }
    // Швы полотнищ
    const seam = H / 7;
    for (let s = 1; s < 7; s++) {
      const y = s * seam;
      ctx.strokeStyle = 'rgba(120,100,70,0.4)';
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.strokeStyle = 'rgba(80,66,44,0.5)';
      ctx.lineWidth = 1;
      for (let x = 0; x < W; x += 14) {
        ctx.beginPath(); ctx.moveTo(x, y - 3); ctx.lineTo(x + 7, y + 3); ctx.stroke();
      }
    }
    // Шкаторины (усиленные кромки)
    ctx.strokeStyle = 'rgba(96,80,52,0.75)';
    ctx.lineWidth = 7;
    ctx.strokeRect(3.5, 3.5, W - 7, H - 7);
  }

  redraw();
  const texture = toTexture(canvas);
  return { canvas, ctx, texture, redraw };
}

// Пробивает в парусе дыру с рваными краями (uv: 0..1).
export function drawSailHole(sailCanvas, u, v, r = 0.05) {
  const W = sailCanvas.canvas.width, H = sailCanvas.canvas.height;
  const x = Math.max(6, Math.min(W - 6, u * W));
  const y = H - Math.max(6, Math.min(H - 6, v * H)); // uv v снизу вверх
  const ctx = sailCanvas.ctx;
  const rnd = mulberry32((x * 31 + y * 7) | 0);

  // Рваная кромка
  ctx.globalCompositeOperation = 'source-atop';
  const n = 5 + Math.floor(rnd() * 4);
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const d = r * W * (0.35 + rnd() * 0.55);
    ctx.strokeStyle = `rgba(94,78,52,${0.5 + rnd() * 0.4})`;
    ctx.lineWidth = 1 + rnd() * 1.4;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * W * 0.22, 0, 6.3);
    ctx.stroke();
  }
  // Сама дыра (прозрачность)
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 8; i++) {
    const a = rnd() * Math.PI * 2;
    const d = rnd() * r * W * 0.75;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * W * (0.3 + rnd() * 0.42), 0, 6.3);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  sailCanvas.texture.needsUpdate = true;
}

// Флаги наций: рисуем узнаваемые полотна XVI–XVII века.
export function makeFlagTexture(nation) {
  const W = 256, H = 160;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d');

  switch (nation) {
    case 'france': {
      // Королевский «бурбонский» флаг: белое полотно с золотым солнцем Людовика XIV
      ctx.fillStyle = '#f2ede2';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#c9a02c'; ctx.lineWidth = 6;
      ctx.strokeRect(7, 7, W - 14, H - 14);
      const cx = W / 2, cy = H / 2;
      ctx.fillStyle = '#d8ac2e';
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(a);
        ctx.beginPath(); ctx.moveTo(0, -14); ctx.lineTo(4, -44); ctx.lineTo(-4, -44); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
      ctx.beginPath(); ctx.arc(cx, cy, 16, 0, 6.3); ctx.fill();
      ctx.fillStyle = '#f2ede2';
      ctx.beginPath(); ctx.arc(cx, cy, 6, 0, 6.3); ctx.fill();
      break;
    }
    case 'spain': {
      // Красно-жёлто-красные полосы
      ctx.fillStyle = '#aa151b'; ctx.fillRect(0, 0, W, H * 0.25);
      ctx.fillStyle = '#f1bf00'; ctx.fillRect(0, H * 0.25, W, H * 0.5);
      ctx.fillStyle = '#aa151b'; ctx.fillRect(0, H * 0.75, W, H * 0.25);
      // Упрощённый герб: щиток с башней
      ctx.fillStyle = '#8d1a22';
      ctx.beginPath();
      ctx.moveTo(W / 2 - 16, H / 2 - 20); ctx.lineTo(W / 2 + 16, H / 2 - 20);
      ctx.lineTo(W / 2 + 16, H / 2 + 6); ctx.lineTo(W / 2, H / 2 + 20); ctx.lineTo(W / 2 - 16, H / 2 + 6);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#f1bf00';
      ctx.fillRect(W / 2 - 3, H / 2 - 8, 6, 12);
      break;
    }
    case 'holland': {
      ctx.fillStyle = '#ae1c28'; ctx.fillRect(0, 0, W, H / 3);
      ctx.fillStyle = '#f5f2ea'; ctx.fillRect(0, H / 3, W, H / 3);
      ctx.fillStyle = '#264168'; ctx.fillRect(0, H * 2 / 3, W, H / 3);
      break;
    }
    case 'pirates': {
      // «Весёлый Роджер»: череп с костями
      ctx.fillStyle = '#101014';
      ctx.fillRect(0, 0, W, H);
      const cx = W / 2, cy = H / 2 - 6;
      ctx.fillStyle = '#e8e4da';
      // Кости
      for (const rot of [-0.72, 0.72]) {
        ctx.save(); ctx.translate(cx, cy + 14); ctx.rotate(rot);
        ctx.fillRect(-34, -4, 68, 8);
        for (const dx of [-34, 34]) {
          for (const dy of [-5, 5]) {
            ctx.beginPath(); ctx.arc(dx, dy, 5.5, 0, 6.3); ctx.fill();
          }
        }
        ctx.restore();
      }
      // Череп
      ctx.beginPath(); ctx.ellipse(cx, cy - 12, 19, 17, 0, 0, 6.3); ctx.fill();
      ctx.fillRect(cx - 9, cy - 2, 18, 10);
      ctx.fillStyle = '#101014';
      ctx.beginPath(); ctx.arc(cx - 7, cy - 15, 5, 0, 6.3); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + 7, cy - 15, 5, 0, 6.3); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx, cy - 8); ctx.lineTo(cx - 3, cy - 3); ctx.lineTo(cx + 3, cy - 3); ctx.closePath(); ctx.fill();
      for (let i = -2; i <= 2; i++) ctx.fillRect(cx + i * 4 - 1, cy - 1, 1.6, 8);
      break;
    }
    case 'trade': {
      // Нейтральный торговый вымпел: белое полотно, зелёная рамка, золотой меридиан
      ctx.fillStyle = '#f4f1e7';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#1e6b4a'; ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, W - 10, H - 10);
      ctx.strokeStyle = '#c9a02c'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(W * 0.28, 14); ctx.lineTo(W * 0.28, H - 14); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(W * 0.72, 14); ctx.lineTo(W * 0.72, H - 14); ctx.stroke();
      ctx.beginPath(); ctx.arc(W * 0.5, H * 0.5, 16, 0, 6.3); ctx.stroke();
      break;
    }
    case 'england':
    default: {
      // Крест Святого Георгия
      ctx.fillStyle = '#f4f1e7';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#ab1128';
      ctx.fillRect(0, H / 2 - 14, W, 28);
      ctx.fillRect(W / 2 - 14, 0, 28, H);
      break;
    }
  }
  return toTexture(canvas);
}
