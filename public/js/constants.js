/**
 * constants.js — 游戏常量：波段、建设、元素规则
 */

export const DEFAULT_FIRE_COOLDOWN = 5;

export const BANDS = {
  radio: {
    id: 'radio',
    label: '无线电',
    cost: 0.2,
    width: 0.6,
    color: '#e5e7eb',
    rayDuration: 500,
    pulse: false,
    penetrates: true,
    damagesHp: false,
    revealsVision: false,
    allyInteract: true,
  },
  infrared: {
    id: 'infrared',
    label: '红外线',
    cost: 0.5,
    width: 0.85,
    color: '#6b7280',
    rayDuration: 550,
    pulse: false,
    penetrates: false,
    damagesHp: true,
    revealsVision: true,
    allyInteract: false,
  },
  visible: {
    id: 'visible',
    label: '可见光',
    costMin: 1,
    costMax: 10,
    width: 2.5,
    rayDuration: 320,
    pulse: false,
    penetrates: false,
    damagesHp: true,
    revealsVision: false,
    allyInteract: false,
    colorByEnergy: true,
  },
  ultraviolet: {
    id: 'ultraviolet',
    label: '紫外光',
    cost: 20,
    fixedDamage: 30,
    width: 4,
    rayDuration: 380,
    colorLeft: '#3b82f6',
    colorRight: '#a855f7',
    pulse: false,
    penetrates: false,
    damagesHp: true,
    revealsVision: false,
    allyInteract: false,
  },
  gamma: {
    id: 'gamma',
    label: 'γ射线',
    cost: 50,
    width: 6,
    color: '#ffffff',
    rayDuration: 800,
    pulse: true,
    penetrates: true,
    damagesHp: true,
    gammaRule: true,
    revealsVision: false,
    allyInteract: false,
  },
  sound: {
    id: 'sound',
    label: '声波',
    cost: 5,
    width: 2.2,
    color: '#ffffff',
    rayDuration: 4000,
    pulse: false,
    penetrates: false,
    damagesHp: false,
    revealsVision: false,
    allyInteract: false,
    mainTowerOnly: true,
    soundWave: true,
  },
};

/** 免疫一切伤害的元素类型 */
export const INVULNERABLE_TYPES = new Set(['mirror', 'lens']);

/** 平面镜/透镜紫外线镀膜升级消耗 */
export const OPTICS_UV_UPGRADE_COST = 10;

/** 仿真光学版建设（按格数计费） */
export const SIM_BUILD_COSTS = {
  sim_mirror: { label: '平面镜', costPerCell: 2 },
  sim_lens_convex: { label: '凸透镜', costPerCell: 1.5 },
  sim_lens_concave: { label: '凹透镜', costPerCell: 1.5 },
};

export const SIM_BUILD_ORDER = ['sim_mirror', 'sim_lens_convex', 'sim_lens_concave', 'wall', 'lead', 'attack_tower', 'solar'];

export const DEFAULT_SIMULATION_SETTINGS = {
  beamSpreadDeg: 15,
  showNormals: false,
  showFoci: true,
  rayCount: 9,
};

export const BUILD_COSTS = {
  wall: { label: '墙壁', baseCost: 0, hpFromEnergy: true, costHint: '按投入能量' },
  lead: { label: '铅板', baseCost: 40, hp: 9999, costHint: '40J · 挡 γ' },
  attack_tower: { label: '进攻塔', baseCost: 0, hpFromHalfEnergy: true, minEnergy: 20, costHint: '≥20J · 2.5s' },
  mirror: { label: '平面镜', baseCost: 10, hp: 20, costHint: '10J' },
  lens: { label: '透镜', baseCost: 5, hp: 15, costHint: '5J' },
  solar: { label: '太阳能板', baseCost: 10, hp: 3, energyPer10s: 2, conversionRate: 0.6, safeThreshold: 3, costHint: '10J' },
  fog_tower: { label: '迷雾塔', baseCost: 0, hp: 40, costHint: '免费 · 限 1' },
};

/** 经典模式专用 */
export const CLASSIC_RULES = {
  LEAD_MAX_PER_PLAYER: 3,
  ATTACK_TOWER_MIN_ENERGY: 20,
  RELOCATE_BASE_COST: 40,
  RELOCATE_COST_INCREMENT: 10,
  SELL_REFUND_RATIO: 0.6,
  GAMMA_FIRE_COOLDOWN: 20,
  GAMMA_CHARGE_SEC: 2,
  ATTACK_DEPLOY_SEC: 2.5,
  FOG_REBUILD_SEC: 10,
  SCAN_SEC: 12,
  RESERVE_CAP: 10,
  RESERVE_PER_SEC: 0.2,
  BEACON_VISION_RADIUS: 3,
  SOLAR_COST_INCREMENT: 5,
  REPAIR_BASE_COST: 20,
  REPAIR_HP: 20,
  REPAIR_COST_INCREMENT: 10,
  REPAIR_COOLDOWN: 20,
  FOG_TOWER_MAX_PER_PLAYER: 1,
  FOG_TOWER_MAX_LEVEL: 5,
  FOG_TOWER_INFRARED_VISION_SEC: 3,
  /** 升至 2/3/4/5 级消耗（J） */
  FOG_TOWER_UPGRADE_COSTS: [10, 20, 40, 80],
};

export const ELEMENT_DEFAULTS = {
  wall: { hp: 100 },
  mirror: { hp: 30, angle: 45 },
  lens: { hp: 20, focal: 5 },
  solar: { hp: 50, energyPer10s: 10, conversionEnergy: 30 },
  lead: { hp: 9999 },
  attack_tower: { hp: 80, angle: 0 },
  fog_tower: { hp: 40, level: 1 },
  beacon: { activationThreshold: 10 },
};

/** 可见光能量 1–10J → 红橙黄绿蓝靛紫（低→高） */
const VISIBLE_SPECTRUM = [
  [255, 0, 0],       // 1 红
  [255, 127, 0],     // 2 橙
  [255, 255, 0],     // 3 黄
  [0, 200, 0],       // 4 绿
  [0, 100, 255],     // 5 蓝
  [75, 0, 130],      // 6 靛
  [148, 0, 211],     // 7 紫
  [180, 50, 220],    // 8
  [200, 80, 235],    // 9
  [220, 120, 255],   // 10 高紫
];

export function visibleColor(energy, brighten = false) {
  const e = Math.max(1, Math.min(10, Math.round(energy)));
  const c = VISIBLE_SPECTRUM[e - 1];
  let [r, g, b] = c;
  if (brighten) {
    r = Math.min(255, r + 80);
    g = Math.min(255, g + 80);
    b = Math.min(255, b + 80);
  }
  return `rgb(${r},${g},${b})`;
}

export function cellKey(x, y) {
  return `${x},${y}`;
}

export function parseKey(key) {
  const [x, y] = key.split(',').map(Number);
  return { x, y };
}

export function degToRad(d) {
  return (d * Math.PI) / 180;
}

export function radToDeg(r) {
  return (r * 180) / Math.PI;
}

export function normalizeAngle(deg) {
  return ((deg % 360) + 360) % 360;
}

/** HP / 能量：保留一位小数 */
export function roundStat(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

/** 格式化为一位小数字符串 */
export function formatStat(value) {
  return roundStat(value).toFixed(1);
}
