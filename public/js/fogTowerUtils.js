/**
 * fogTowerUtils.js — 迷雾塔半径、领地与视野辅助
 */
import { CLASSIC_RULES } from './constants.js';

export function fogTowerLevel(el) {
  return Math.max(1, Math.min(5, el?.level ?? 1));
}

/** 等级 1–5 对应迷雾半径 3–7 格（欧氏圆） */
export function fogTowerRadius(level = 1) {
  const lv = Math.max(1, Math.min(5, level));
  return 2 + lv;
}

export function fogTowerUpgradeCost(nextLevel) {
  const costs = CLASSIC_RULES.FOG_TOWER_UPGRADE_COSTS;
  const idx = nextLevel - 2;
  if (idx < 0 || idx >= costs.length) return null;
  return costs[idx];
}

export function cellInFogRadius(x, y, towerX, towerY, radius) {
  const dx = x - towerX;
  const dy = y - towerY;
  return dx * dx + dy * dy <= radius * radius;
}

export function findFogTowerByOwner(cells, ownerIdx) {
  for (const key of Object.keys(cells)) {
    const el = cells[key];
    if (el?.type === 'fog_tower' && el.owner === ownerIdx) {
      return { key, el };
    }
  }
  return null;
}

/** 是否处于「他人」迷雾塔领地（禁止建造） */
export function fogTowerBlocksBuildAt(game, builderIdx, x, y) {
  for (const el of Object.values(game.cells)) {
    if (el?.type !== 'fog_tower') continue;
    const owner = el.owner;
    if (owner == null || owner === builderIdx) continue;
    if (game.isAlly(builderIdx, owner)) continue;
    const r = fogTowerRadius(fogTowerLevel(el));
    if (cellInFogRadius(x, y, el.x, el.y, r)) return true;
  }
  return false;
}

/** 若 (x,y) 在敌方迷雾内，返回该迷雾塔拥有者索引，否则 null */
export function enemyFogTowerOwnerAt(game, viewerIdx, x, y) {
  for (const el of Object.values(game.cells)) {
    if (el?.type !== 'fog_tower') continue;
    const owner = el.owner;
    if (owner == null) continue;
    if (game.isAlly(viewerIdx, owner)) continue;
    const r = fogTowerRadius(fogTowerLevel(el));
    if (cellInFogRadius(x, y, el.x, el.y, r)) return owner;
  }
  return null;
}
