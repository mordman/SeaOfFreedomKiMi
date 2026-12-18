// ============================================================
// Sea of Freedom — Этап 1
// src/config.js — глобальные константы, настройки и конфиги кораблей
// ============================================================
import * as THREE from 'three';

export const G = 9.81;                 // гравитация, м/с^2
export const RHO_WATER = 1025;        // плотность морской воды, кг/м^3
export const RHO_AIR = 1.225;         // плотность воздуха, кг/м^3
export const FIXED_DT = 1 / 60;        // фиксированный шаг физики, с

// Группы коллизий Rapier: члены (membership) / фильтр (filter), старшие 16 бит — членство.
// ВАЖНО: обломки получают непрерывные импульсы плавучести/демпфирования; если
// при этом они соприкасаются друг с другом (куча щепок+досок после залпа),
// солвер rapier 0.14–0.17 стабильно ловит wasm-трап «unreachable». Поэтому
// обломки на Этапе 1 — бесконфликтные тела: гравитация + плавучесть без
// контактов. Упавший рангоут — отдельная группа, сохраняющая контакт с
// корпусом (мачта наваливается на корабль и притапливает его).
export const GROUP_SHIP = (0x0002 << 16) | 0x000e;   // корпус: с кораблями и рангоутом
export const GROUP_DEBRIS = (0x0004 << 16) | 0x0000; // щепки/доски: ни с чем (смотрите комментарий выше)
export const GROUP_WRECK = (0x0008 << 16) | 0x000e;  // упавшая мачта: с кораблями и рангоутом

// Текущие настройки игры (управляются через lil-gui).
export const SETTINGS = {
  windDirection: 70,      // угол, КУДА дует ветер: 0° = ось +X, 90° = ось +Z (юг на карте)
  windSpeed: 9,          // м/с
  waveScale: 1.0,        // множитель высоты волн
  hullStrength: 1.0,     // прочность обшивки
  mastStrength: 1.0,     // прочность мачт
  gunPower: 1.0,         // мощность пушек (начальная скорость ядра)
  ammo: 'round',         // тип боеприпаса бортовых орудий: round | chain | grape
  enemyReturnFire: true, // ответный огонь врага на полигоне
  flag: 'england',       // флаг корабля игрока
  bloom: true            // постобработка Bloom
};

// ------------------------------------------------------------
// Три типа боеприпасов XVII века с разной баллистикой и назначением.
//  round — чугунное ядро: пробивает обшивку (учёт энергии),
//         валим мачты, выбивает пушки, открывает пробоины ниже ватерлинии;
//  chain — цепной снаряд: два ядра на цепи, рвёт такелаж (штаги/ванты),
//         вспарывает паруса полосами, по корпусу только рикошет;
//  grape — картечь: веер мелких шаров, выкашивает палубные цели
//         (орудия, фонари, декор) на короткой дистанции.
// ------------------------------------------------------------
export const AMMO = {
  round: {
    id: 'round', label: 'Ядра', hint: 'пробитие обшивки, мачты, пробоины',
    mass: 12, radius: 0.19, speed: 155, drag: 0.00045, pellets: 1, ttl: 25
  },
  chain: {
    id: 'chain', label: 'Цепные', hint: 'рвёт такелаж и паруса',
    mass: 16, radius: 0.16, speed: 138, drag: 0.0009, pellets: 1, ttl: 18
  },
  grape: {
    id: 'grape', label: 'Картечь', hint: 'веер — палубные цели вблизи',
    mass: 0.9, radius: 0.055, speed: 132, drag: 0.004, pellets: 6, ttl: 6
  }
};

export const AMMO_ORDER = ['round', 'chain', 'grape'];

export const FLAGS = [
  { id: 'england', label: 'Англия' },
  { id: 'france', label: 'Франция' },
  { id: 'spain', label: 'Испания' },
  { id: 'holland', label: 'Голландия' },
  { id: 'pirates', label: 'Пираты' },
  { id: 'trade', label: 'Торговый флаг' }
];

// Вектор ветра (куда дует) из настроек.
export function windVecFromSettings(out = new THREE.Vector3()) {
  const a = SETTINGS.windDirection * Math.PI / 180;
  return out.set(Math.cos(a), 0, Math.sin(a)).multiplyScalar(SETTINGS.windSpeed);
}

// Параметры активного боеприпаса.
export function currentAmmo() {
  return AMMO[SETTINGS.ammo] || AMMO.round;
}

// ------------------------------------------------------------
// Конфигурации кораблей. Все линейные размеры — в метрах, массы — в кг.
// Кривые обводов нормализованы по t (0 — нос, 1 — корма) и масштабируются конфигом.
// ------------------------------------------------------------

// Площадь парусности одного паруса задаётся в yards[].sail / gaff.
export const PLAYER_CONFIG = {
  name: 'Фрегат «Свобода»',
  length: 46,
  beam: 12,
  draft: 2.6,
  mass: 700000,          // водоизмещение, кг
  gunsPerSide: 6,
  gunReload: 9,          // время перезарядки, с
  woodSeed: 11,
  woodTint: 0x8a6a44,
  fcT: [0.02, 0.17],     // бак (носовая надстройка), диапазон t
  qdT: [0.63, 0.97],     // шканцы (кормовая надстройка), диапазон t
  masts: [
    {
      name: 'Фок-мачта', z: 13.5, lower: 13.0, top: 20.5, rBottom: 0.30, rTop: 0.20,
      yards: [
        { y: 9.8, w: 12.6, sail: { top: 9.5, bot: 3.4, w: 11.4 } },
        { y: 17.9, w: 9.0, sail: { top: 17.6, bot: 10.4, w: 8.2 } }
      ]
    },
    {
      name: 'Грот-мачта', z: 2.5, lower: 15.0, top: 24.5, rBottom: 0.34, rTop: 0.22,
      yards: [
        { y: 11.8, w: 14.6, sail: { top: 11.5, bot: 3.8, w: 13.4 } },
        { y: 21.8, w: 10.6, sail: { top: 21.5, bot: 12.4, w: 9.6 } }
      ]
    },
    {
      name: 'Бизань-мачта', z: -13.5, lower: 10.5, top: 14.5, rBottom: 0.24, rTop: 0.17,
      yards: [],
      gaff: { peakY: 13.9, endZ: -8.6, endY: 10.4, sailTopY: 13.4, sailBotY: 3.9, sailEndZ: -8.0, area: 46 }
    }
  ]
};

export const ENEMY_CONFIG = {
  name: 'Пиратский фрегат «Мародёр»',
  length: 38,
  beam: 9.4,
  draft: 2.3,
  mass: 430000,
  gunsPerSide: 5,
  gunReload: 12,
  woodSeed: 27,
  woodTint: 0x6a4c32,
  fcT: [0.03, 0.18],
  qdT: [0.64, 0.97],
  masts: [
    {
      name: 'Фок-мачта', z: 10.5, lower: 10.5, top: 16.5, rBottom: 0.26, rTop: 0.18,
      yards: [
        { y: 8.0, w: 10.4, sail: { top: 7.7, bot: 2.9, w: 9.4 } },
        { y: 14.4, w: 7.6, sail: { top: 14.1, bot: 8.5, w: 7.0 } }
      ]
    },
    {
      name: 'Грот-мачта', z: 1.5, lower: 12.5, top: 20.0, rBottom: 0.30, rTop: 0.20,
      yards: [
        { y: 9.8, w: 12.2, sail: { top: 9.5, bot: 3.4, w: 11.2 } },
        { y: 17.8, w: 9.0, sail: { top: 17.5, bot: 10.1, w: 8.2 } }
      ]
    },
    {
      name: 'Бизань-мачта', z: -11.0, lower: 9.0, top: 12.5, rBottom: 0.22, rTop: 0.16,
      yards: [],
      gaff: { peakY: 11.9, endZ: -7.0, endY: 8.9, sailTopY: 11.5, sailBotY: 3.3, sailEndZ: -6.5, area: 34 }
    }
  ]
};
