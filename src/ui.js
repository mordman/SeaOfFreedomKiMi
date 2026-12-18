// ============================================================
// Sea of Freedom — Этап 1
// src/ui.js — панель lil-gui (ветер, волны, прочность, пушки,
// ответный огонь, флаг, кнопки ремонта и сброса полигона)
// и минималистичный HUD: паруса, заряд орудий, вода в трюме,
// скорость, ветер, целостность корпуса, лента событий, подсказки.
// ============================================================
import GUI from 'lil-gui';
import { FLAGS, SETTINGS, AMMO, AMMO_ORDER } from './config.js';

const CSS = `
  #hud { position: fixed; inset: 0; pointer-events: none; z-index: 10;
         font-family: 'Segoe UI', Arial, sans-serif; color: #d6e8f2; }
  .panel { position: absolute; background: rgba(8,17,24,0.72);
           border: 1px solid rgba(90,140,160,0.35); border-radius: 6px;
           padding: 10px 14px; font-size: 13px; line-height: 1.75; min-width: 190px;
           backdrop-filter: blur(3px); }
  .panel .title { font-weight: 600; color: #8fc7de; letter-spacing: 1px;
                  font-size: 11px; text-transform: uppercase; margin-bottom: 4px; }
  .row { display: flex; justify-content: space-between; gap: 14px; }
  .bar { height: 9px; border-radius: 4px; background: rgba(255,255,255,0.08);
         overflow: hidden; margin: 3px 0 6px 0; }
  .bar > div { height: 100%; width: 0%; border-radius: 4px; transition: width 0.15s linear; }
  .fill-ok { background: linear-gradient(90deg, #3f9d6b, #7dd87d); }
  .fill-warn { background: linear-gradient(90deg, #b7822f, #ffcc66); }
  .fill-bad { background: linear-gradient(90deg, #a33227, #ff6b5e); }
  #status { top: 12px; left: 12px; }
  #hold { bottom: 12px; left: 12px; }
  #feed { position: absolute; top: 14px; left: 50%; transform: translateX(-50%);
          display: flex; flex-direction: column; gap: 5px; align-items: center; }
  .msg { background: rgba(8,17,24,0.8); border-radius: 5px; padding: 5px 14px;
         font-size: 13px; animation: fadeIn 0.25s; border: 1px solid rgba(90,140,160,0.3); }
  @keyframes fadeIn { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; } }
  #hints { position: absolute; bottom: 10px; left: 50%; transform: translateX(-50%);
           background: rgba(8,17,24,0.6); border-radius: 5px; padding: 5px 14px;
           font-size: 12px; color: #9fc0d0; white-space: nowrap; }
  #crosshair { position: absolute; top: 50%; left: 50%; width: 5px; height: 5px;
               border-radius: 50%; background: rgba(220,240,250,0.75);
               transform: translate(-50%, -50%); display: none;
               box-shadow: 0 0 4px rgba(0,0,0,0.7); }
  #fps { position: absolute; bottom: 10px; right: 14px; font-size: 11px; color: #6d92a3; }
  .bad { color: #ff8a7d; } .good { color: #8fe39b; } .warn { color: #ffd98a; }
  .info { color: #b9d9e8; }
  #wheelind { color: #ffd98a; }
`;

export class UI {
  constructor({ settings, onRepairAll, onReset, onFlagChange }) {
    this.settings = settings;
    this.lastHud = {};
    this._buildDom();
    this._buildGui({ onRepairAll, onReset, onFlagChange });
  }

  _buildDom() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'hud';
    root.innerHTML = `
      <div class="panel" id="status">
        <div class="title">Фрегат «Свобода»</div>
        <div class="row"><span>Скорость</span><span id="speed">0.0 уз</span></div>
        <div class="row"><span>Паруса</span><span id="sails">100%</span></div>
        <div class="row"><span>Руль</span><span id="rudder">0°</span></div>
        <div class="row"><span>Снаряд</span><span id="ammo">Ядра</span></div>
        <div class="row"><span>Ветер</span><span id="wind">9 м/с</span></div>
        <div class="row"><span>Корпус</span><span id="hull">100%</span></div>
        <div class="title" style="margin-top:6px">Заряд орудий</div>
        <div class="row"><span>ЛБ</span><span id="gp">0%</span></div>
        <div class="bar"><div id="gpb" class="fill-ok"></div></div>
        <div class="row"><span>ПрБ</span><span id="gs">0%</span></div>
        <div class="bar"><div id="gsb" class="fill-ok"></div></div>
        <div id="wheelind" style="display:none">Вы за штурвалом — корабль слушается руля</div>
      </div>
      <div class="panel" id="hold">
        <div class="title">Трюм</div>
        <div class="row"><span>Вода</span><span id="water">0%</span></div>
        <div class="bar"><div id="wb" class="fill-bad"></div></div>
        <div class="row"><span>Пробоин</span><span id="leaks">0</span></div>
        <div class="row"><span>Противник</span><span id="enemy">в строю</span></div>
      </div>
      <div id="feed"></div>
      <div id="hints"></div>
      <div id="crosshair"></div>
      <div id="fps"></div>
    `;
    document.body.appendChild(root);

    this.el = {
      speed: root.querySelector('#speed'),
      sails: root.querySelector('#sails'),
      rudder: root.querySelector('#rudder'),
      ammo: root.querySelector('#ammo'),
      wind: root.querySelector('#wind'),
      hull: root.querySelector('#hull'),
      gp: root.querySelector('#gp'), gpb: root.querySelector('#gpb'),
      gs: root.querySelector('#gs'), gsb: root.querySelector('#gsb'),
      wheelind: root.querySelector('#wheelind'),
      water: root.querySelector('#water'), wb: root.querySelector('#wb'),
      leaks: root.querySelector('#leaks'),
      enemy: root.querySelector('#enemy'),
      feed: root.querySelector('#feed'),
      hints: root.querySelector('#hints'),
      crosshair: root.querySelector('#crosshair'),
      fps: root.querySelector('#fps')
    };
  }

  _buildGui({ onRepairAll, onReset, onFlagChange }) {
    const gui = new GUI({ title: 'Sea of Freedom — Этап 1' });
    const s = this.settings;

    const fWeather = gui.addFolder('Погода и океан');
    fWeather.add(s, 'windDirection', 0, 360, 1).name('Направление ветра, °');
    fWeather.add(s, 'windSpeed', 0, 25, 0.5).name('Сила ветра, м/с');
    fWeather.add(s, 'waveScale', 0, 2.5, 0.05).name('Высота волн');

    const fGuns = gui.addFolder('Артиллерия');
    const ammoLabels = {};
    for (const id of AMMO_ORDER) ammoLabels[AMMO[id].label] = id;
    fGuns.add(s, 'ammo', ammoLabels).name('Боеприпас')
      .onChange((id) => {
        this.notify(`Боеприпас: ${AMMO[id].label} — ${AMMO[id].hint}`, 'info');
      });
    fGuns.add(s, 'gunPower', 0.5, 2, 0.05).name('Пороховой заряд');

    const fStrength = gui.addFolder('Прочность');
    fStrength.add(s, 'hullStrength', 0.25, 3, 0.05).name('Прочность обшивки');
    fStrength.add(s, 'mastStrength', 0.25, 3, 0.05).name('Прочность мачт');

    const fPoly = gui.addFolder('Полигон');
    fPoly.add(s, 'enemyReturnFire').name('Ответный огонь врага');
    const flagObj = { flag: FLAGS.find((f) => f.id === s.flag)?.label || FLAGS[0].label };
    fPoly.add(flagObj, 'flag', FLAGS.map((f) => f.label)).name('Флаг').onChange((label) => {
      const f = FLAGS.find((x) => x.label === label);
      if (f) { s.flag = f.id; onFlagChange(f.id); }
    });
    fPoly.add({ repair: () => onRepairAll() }, 'repair').name('Починить все корабли');
    fPoly.add({ reset: () => onReset() }, 'reset').name('Сбросить полигон');

    const fGfx = gui.addFolder('Графика');
    fGfx.add(s, 'bloom').name('Bloom (свечение)');

    this.gui = gui;
  }

  notify(msg, cls = 'info') {
    const div = document.createElement('div');
    div.className = 'msg ' + cls;
    div.textContent = msg;
    this.el.feed.appendChild(div);
    while (this.el.feed.children.length > 5) this.el.feed.removeChild(this.el.feed.firstChild);
    setTimeout(() => {
      div.style.transition = 'opacity 0.6s';
      div.style.opacity = '0';
      setTimeout(() => div.remove(), 650);
    }, 4200);
  }

  update(hud) {
    this.lastHud = hud;
    const e = this.el;
    e.speed.textContent = `${hud.speed.toFixed(1)} уз`;
    e.sails.textContent = `${Math.round(hud.sails * 100)}%`;
    e.rudder.textContent = `${Math.round(hud.rudder)}°`;
    const ammoDef = AMMO[SETTINGS.ammo] || AMMO.round;
    e.ammo.textContent = ammoDef.label;
    e.ammo.className = ammoDef.id === 'round' ? 'info' : (ammoDef.id === 'chain' ? 'warn' : 'good');
    e.wind.textContent = `${hud.windMs.toFixed(0)} м/с, ${Math.round(hud.windDeg)}°`;
    e.hull.textContent = `${Math.round(hud.hull * 100)}%`;
    e.hull.className = hud.hull > 0.6 ? 'good' : (hud.hull > 0.3 ? 'warn' : 'bad');
    e.gp.textContent = `${Math.round(hud.gunsPort * 100)}%`;
    e.gpb.style.width = `${hud.gunsPort * 100}%`;
    e.gs.textContent = `${Math.round(hud.gunsStar * 100)}%`;
    e.gsb.style.width = `${hud.gunsStar * 100}%`;
    e.water.textContent = `${Math.round(hud.water)}%`;
    e.wb.style.width = `${Math.min(100, hud.water)}%`;
    e.wb.className = hud.water > 60 ? 'fill-bad' : 'fill-warn';
    e.leaks.textContent = `${hud.leaks}`;
    e.enemy.textContent = hud.enemySunk ? 'затонул' : 'в строю';
    e.enemy.className = hud.enemySunk ? 'good' : 'warn';
    e.wheelind.style.display = hud.nearWheel ? 'block' : 'none';
    e.crosshair.style.display = hud.mode === 'captain' && hud.locked ? 'block' : 'none';
    e.hints.textContent = hud.mode === 'orbit'
      ? 'ЛКМ — камера • Колесо — зум • C — вид капитана • Q/E — залп ЛБ/ПрБ • T — боеприпас • A/D — руль • R/F — паруса'
      : 'WASD — ходьба • Мышь — обзор (клик — захват) • C — орбита • Q/E — залп • T — боеприпас • A/D — руль • R/F — паруса';
    e.fps.textContent = hud.fps ? `${hud.fps} FPS` : '';
  }
}
