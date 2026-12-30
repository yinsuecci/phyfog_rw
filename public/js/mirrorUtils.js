/**
 * mirrorUtils.js — 平面镜（格心 + 镜面朝向角度）
 * angle = 镜面法线方向（镜面朝向），0° = 东
 */
import { cellKey, degToRad, normalizeAngle } from './constants.js';

const MIRROR_HALF = 0.42;
const MIRROR_U_TOL = 2e-3;

/** 避免射线落在格线时 floor 跳到相邻格（漏检墙/镜） */
export function cellAt(x, y, dx = 1, dy = 0) {
  const ex = dx < 0 ? -1e-9 : dx > 0 ? 1e-9 : 0;
  const ey = dy < 0 ? -1e-9 : dy > 0 ? 1e-9 : 0;
  return { gx: Math.floor(x + ex), gy: Math.floor(y + ey) };
}

/** 沿格线逐格求最近障碍/地图边界，避免固定步长跳过斜穿的格角。 */
export function gridObstacleDistance(ctx, ox, oy, dx, dy, bandId, originKey) {
  let { gx, gy } = cellAt(ox, oy, dx, dy);
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  const strideX = dx ? Math.abs(1 / dx) : Infinity;
  const strideY = dy ? Math.abs(1 / dy) : Infinity;
  let nextX = dx ? (gx + (sx > 0 ? 1 : 0) - ox) / dx : Infinity;
  let nextY = dy ? (gy + (sy > 0 ? 1 : 0) - oy) / dy : Infinity;
  let t = 0;
  while (gx >= 0 && gy >= 0 && gx < ctx.gridSize && gy < ctx.gridSize) {
    const key = cellKey(gx, gy);
    const el = key === originKey ? null : ctx.cells[key];
    if (el?.type === 'lead' || (el?.type === 'wall' && bandId !== 'gamma')
        || (bandId === 'ultraviolet' && el?.type === 'mirror' && !el.uvGrade)) break;
    t = Math.min(nextX, nextY);
    if (!Number.isFinite(t)) return 0;
    if (nextX <= t + 1e-9) {
      gx += sx;
      nextX += strideX;
    }
    if (nextY <= t + 1e-9) {
      gy += sy;
      nextY += strideY;
    }
  }
  return t;
}

/** 反射/折射后挪离整数格线，减少下一步漏检 */
export function nudgeOffGridLine(x, y, dx, dy, eps = 1e-7) {
  let nx = x;
  let ny = y;
  if (Math.abs(dx) > 1e-12 && Math.abs(nx - Math.round(nx)) < 1e-8) nx += dx * eps;
  if (Math.abs(dy) > 1e-12 && Math.abs(ny - Math.round(ny)) < 1e-8) ny += dy * eps;
  return { x: nx, y: ny };
}

/** 从格子对象补全坐标（网络快照可能只有 key 无 x/y） */
export function resolveMirror(el, keyOrX, y) {
  if (el && typeof keyOrX === 'number') {
    return { ...el, x: el.x ?? keyOrX, y: el.y ?? y };
  }
  const key = typeof keyOrX === 'string' ? keyOrX : cellKey(el?.x, el?.y);
  const [gx, gy] = key.split(',').map(Number);
  return { ...el, x: el.x ?? gx, y: el.y ?? gy };
}

/** 列出所有平面镜（坐标已补全） */
export function listMirrors(cells) {
  const out = [];
  for (const [key, raw] of Object.entries(cells || {})) {
    if (raw?.type !== 'mirror') continue;
    const m = resolveMirror(raw, key);
    if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) continue;
    out.push(m);
  }
  return out;
}

/** 镜面法线（朝向） */
export function getMirrorNormal(el) {
  const rad = degToRad(el.angle ?? 0);
  return { nx: Math.cos(rad), ny: Math.sin(rad) };
}

/** 镜面反射线段：中心在格心，沿法线垂直方向展开 */
export function getMirrorSegment(el) {
  const x = el.x;
  const y = el.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const cx = x + 0.5;
  const cy = y + 0.5;
  const rad = degToRad(el.angle ?? 0);
  const nx = Math.cos(rad);
  const ny = Math.sin(rad);
  const tx = -ny;
  const ty = nx;
  return {
    x1: cx - tx * MIRROR_HALF,
    y1: cy - ty * MIRROR_HALF,
    x2: cx + tx * MIRROR_HALF,
    y2: cy + ty * MIRROR_HALF,
    cx,
    cy,
    nx,
    ny,
  };
}

/** 线段 (px,py)→(qx,qy) 与镜面求交 */
export function segmentMirrorHit(px, py, qx, qy, el) {
  const seg = getMirrorSegment(el);
  if (!seg) return null;
  const hit = _segIntersect(px, py, qx, qy, seg.x1, seg.y1, seg.x2, seg.y2);
  if (!hit) return null;
  return { ...hit, key: cellKey(el.x, el.y) };
}

/**
 * 射线 (ox,oy)+t*(dx,dy) 与镜面线段求交（仅线段内部，双面反射）
 */
export function rayMirrorHit(ox, oy, dx, dy, el, minT = 1e-4) {
  const seg = getMirrorSegment(el);
  if (!seg) return null;
  const denom = dx * (seg.y2 - seg.y1) - dy * (seg.x2 - seg.x1);
  if (Math.abs(denom) < 1e-12) return null;

  const t = ((seg.x1 - ox) * (seg.y2 - seg.y1) - (seg.y1 - oy) * (seg.x2 - seg.x1)) / denom;
  const u = ((seg.x1 - ox) * dy - (seg.y1 - oy) * dx) / denom;
  if (t < minT || u < -MIRROR_U_TOL || u > 1 + MIRROR_U_TOL) return null;

  const uClamped = Math.max(0, Math.min(1, u));
  const px = seg.x1 + (seg.x2 - seg.x1) * uClamped;
  const py = seg.y1 + (seg.y2 - seg.y1) * uClamped;
  const tAlong = (px - ox) * dx + (py - oy) * dy;
  if (tAlong < minT || !Number.isFinite(tAlong) || !Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { t: tAlong, px, py, u: uClamped, key: cellKey(el.x, el.y) };
}

function _segIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
  const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
  if (Math.abs(d) < 1e-12) return null;
  const t = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
  const u = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
  if (t < 1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  const tc = Math.max(0, Math.min(1, t));
  return {
    t: tc,
    px: x1 + tc * (x2 - x1),
    py: y1 + tc * (y2 - y1),
  };
}

/** 在交点处按镜面朝向反射方向（双面均可） */
export function reflectAtMirror(dx, dy, el) {
  const { nx, ny } = getMirrorNormal(el);
  let mx = nx;
  let my = ny;
  if (dx * mx + dy * my > 0) { mx = -mx; my = -my; }
  const dot = dx * mx + dy * my;
  let rdx = dx - 2 * dot * mx;
  let rdy = dy - 2 * dot * my;
  const len = Math.hypot(rdx, rdy) || 1;
  return { dx: rdx / len, dy: rdy / len };
}

/** 找最近平面镜交点；skipKey 仅跳过刚反射过的镜面，避免立刻二次相交 */
export function findNearestMirrorHit(ox, oy, dx, dy, cells, skipKey, bandId, minT = 1e-4) {
  let best = null;
  for (const el of listMirrors(cells)) {
    const key = cellKey(el.x, el.y);
    if (skipKey && key === skipKey) continue;
    const hit = rayMirrorHit(ox, oy, dx, dy, el, minT);
    if (!hit) continue;
    if (bandId === 'ultraviolet' && !el.uvGrade) {
      if (!best || hit.t < best.hit.t) best = { el, hit, key, absorb: true };
      continue;
    }
    if (!best || hit.t < best.hit.t) best = { el, hit, key };
  }
  return best;
}

/** 旧地图（切线角）→ 新地图（朝向角） */
export function migrateMirrorTangentToFace(angle) {
  return normalizeAngle(Number(angle ?? 45) + 90);
}
