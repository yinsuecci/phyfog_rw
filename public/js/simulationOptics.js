/**
 * simulationOptics.js — 仿真光学版：交点光学元件、光束扇、衰减与比例伤害
 */
import { BANDS, cellKey, degToRad, normalizeAngle, roundStat } from './constants.js';
import { reflectAtMirror, findNearestMirrorHit, cellAt, nudgeOffGridLine } from './mirrorUtils.js';
import {
  bandRefractsInMedium, findNextCellMediumCrossing, mediumDistributionActive,
  refractAtCellInterface,
} from './mediumOptics.js';

const MIRROR_EPS = 0.06;
const MAX_BOUNCES = 64;
const STEP = 0.05;
const MAX_TRACE = 2000;
const DEFAULT_RAY_COUNT = 9;
const POLYGON_MAX_PTS = 96;

export const SIM_OPTIC_TYPES = new Set([
  'sim_mirror', 'sim_lens_convex', 'sim_lens_concave',
]);

export function isSimulationMode(gameOrSettings) {
  const s = gameOrSettings?.settings ?? gameOrSettings?.mapData?.settings ?? gameOrSettings;
  return (s?.physicsMode ?? 'classic') === 'simulation';
}

export function snapIntersection(wx, wy, gridSize) {
  const ix = Math.round(wx);
  const iy = Math.round(wy);
  return {
    x: Math.max(0, Math.min(gridSize, ix)),
    y: Math.max(0, Math.min(gridSize, iy)),
  };
}

export function lineLengthCells(x1, y1, x2, y2) {
  return Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1)));
}

export function simOpticSegment(el) {
  return { x1: el.x1, y1: el.y1, x2: el.x2, y2: el.y2 };
}

function segIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
  const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
  if (Math.abs(d) < 1e-12) return null;
  const t = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
  const u = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
  if (t < 1e-8 || t > 1 + 1e-8 || u < -1e-8 || u > 1 + 1e-8) return null;
  const tc = Math.max(0, Math.min(1, t));
  return { t: tc, px: x1 + tc * (x2 - x1), py: y1 + tc * (y2 - y1), u };
}

export function reflectDir(dx, dy, x1, y1, x2, y2) {
  const ax = x2 - x1;
  const ay = y2 - y1;
  const len = Math.hypot(ax, ay) || 1;
  let nx = -ay / len;
  let ny = ax / len;
  if (dx * nx + dy * ny > 0) { nx = -nx; ny = -ny; }
  const dot = dx * nx + dy * ny;
  let rdx = dx - 2 * dot * nx;
  let rdy = dy - 2 * dot * ny;
  const rl = Math.hypot(rdx, rdy) || 1;
  return { dx: rdx / rl, dy: rdy / rl, nx, ny };
}

/** 透镜坐标系：光轴沿元件线段 t，法向 n 为 t 左手法向（固定，不随入射翻转） */
function lensAxes(el) {
  const ax = el.x2 - el.x1;
  const ay = el.y2 - el.y1;
  const al = Math.hypot(ax, ay) || 1;
  return {
    mx: (el.x1 + el.x2) / 2,
    my: (el.y1 + el.y2) / 2,
    tx: ax / al,
    ty: ay / al,
    nx: -ay / al,
    ny: ax / al,
    f: Math.max(1, el.focal ?? 5),
    convex: el.type === 'sim_lens_convex',
  };
}

/**
 * 薄透镜折射（几何焦点法，仅折射不反射）：
 * n 指向射出侧；凸透镜折射光过 M + n·f；凹透镜反向延长线过入射侧虚焦点 M − n·f。
 */
function refractThinLens(px, py, dx, dy, el) {
  const { mx, my, tx, ty, f, convex } = lensAxes(el);
  let nx = -ty;
  let ny = tx;
  // n 指向射出侧（折射后光线沿 +d 进入 −n 半空间 → d·n < 0；令 n 朝射出侧则 d·n > 0）
  if (dx * nx + dy * ny < 0) { nx = -nx; ny = -ny; }

  let Fx;
  let Fy;
  if (convex) {
    Fx = mx + nx * f;
    Fy = my + ny * f;
  } else {
    Fx = mx - nx * f;
    Fy = my - ny * f;
  }

  let ndx;
  let ndy;
  if (convex) {
    ndx = Fx - px;
    ndy = Fy - py;
  } else {
    ndx = px - Fx;
    ndy = py - Fy;
  }

  let nl = Math.hypot(ndx, ndy);
  if (nl < 1e-8) {
    const incNx = -nx;
    const incNy = -ny;
    const h = (px - mx) * incNx + (py - my) * incNy;
    const crossD = dx * ty - dy * tx;
    const dotD = dx * tx + dy * ty;
    const alphaIn = Math.atan2(crossD, dotD);
    const fSigned = convex ? f : -f;
    const alphaOut = alphaIn - h / fSigned;
    ndx = tx * Math.cos(alphaOut) - ty * Math.sin(alphaOut);
    ndy = tx * Math.sin(alphaOut) + ty * Math.cos(alphaOut);
    nl = Math.hypot(ndx, ndy) || 1;
  }

  ndx /= nl;
  ndy /= nl;
  if (ndx * dx + ndy * dy < 0) { ndx = -ndx; ndy = -ndy; }
  return { dx: ndx, dy: ndy, nx, ny };
}

function bandBaseDamage(band, energy) {
  if (band.fixedDamage != null) return band.fixedDamage;
  return energy;
}

function appliesAttenuation(bandId) {
  return bandId !== 'gamma' && bandId !== 'radio';
}

function wallBlocksBefore(ctx, ox, oy, dx, dy, maxT, gs, skipKey, bandId) {
  let t = 0;
  while (t + 1e-6 < maxT) {
    t += 0.05;
    const { gx, gy } = cellAt(ox + dx * t, oy + dy * t, dx, dy);
    if (gx < 0 || gy < 0 || gx >= gs || gy >= gs) return false;
    const key = cellKey(gx, gy);
    if (skipKey && key === skipKey) continue;
    const el = ctx.cells?.[key];
    if (el?.type === 'wall' || el?.type === 'lead') return true;
    if (bandId === 'ultraviolet' && el?.type === 'mirror' && !el.uvGrade) return true;
  }
  return false;
}

function traceSingleRay(ctx, origin, angleDeg, bandId, energy, shooterIdx, options) {
  const band = BANDS[bandId];
  const gs = ctx.gridSize;
  let x = origin.x;
  let y = origin.y;
  let dx = Math.cos(degToRad(angleDeg));
  let dy = Math.sin(degToRad(angleDeg));
  const path = [{ x, y }];
  const hits = [];
  const visionReveals = [];
  const allyContacts = [];
  const beaconUpdates = [];
  const solarClaims = [];
  let attenuation = 1;
  let bounces = 0;
  let skipOpticId = null;
  let skipClassicMirrorKey = null;
  const passedLenses = new Set();
  let lastGx = Math.floor(x);
  let lastGy = Math.floor(y);
  const useMedium = bandRefractsInMedium(bandId) && mediumDistributionActive(ctx.mediumDistribution);

  const pushHit = (hit) => {
    const key = hitKey(hit);
    const existing = hits.find((h) => hitKey(h) === key && h.type === hit.type);
    if (existing) {
      existing.weight = (existing.weight ?? 1) + (hit.weight ?? 1);
    } else {
      hits.push({ ...hit, weight: hit.weight ?? 1 });
    }
  };

  const pushPoint = (px, py) => {
    const last = path[path.length - 1];
    if (!last || Math.hypot(last.x - px, last.y - py) > 0.008) {
      path.push({ x: px, y: py });
    }
  };

  for (let step = 0; step < MAX_TRACE; step++) {
    if (useMedium && bounces < MAX_BOUNCES) {
      const mb = findNextCellMediumCrossing(x, y, dx, dy, ctx.mediumDistribution, gs);
      if (mb && mb.hit.t <= STEP + 1e-6) {
        pushPoint(mb.hit.px, mb.hit.py);
        const refr = refractAtCellInterface(
          mb.hit.px, mb.hit.py, dx, dy, mb.nx, mb.ny, ctx.mediumDistribution,
          mb.regionBefore, mb.regionAfter,
        );
        if (refr) {
          dx = refr.dx;
          dy = refr.dy;
          x = refr.px;
          y = refr.py;
          lastGx = -1;
          lastGy = -1;
          skipOpticId = null;
          skipClassicMirrorKey = null;
          bounces++;
          continue;
        }
      }
    }

    if (bandId !== 'gamma') {
      const cm = findNearestMirrorHit(x, y, dx, dy, ctx.cells, skipClassicMirrorKey, bandId, MIRROR_EPS);
      if (cm && bounces < MAX_BOUNCES
          && !wallBlocksBefore(ctx, x, y, dx, dy, cm.hit.t, gs, options.shootOriginKey, bandId)) {
        pushPoint(cm.hit.px, cm.hit.py);
        if (cm.absorb) break;
        const r = reflectAtMirror(dx, dy, cm.el);
        dx = r.dx;
        dy = r.dy;
        ({ x, y } = nudgeOffGridLine(cm.hit.px + dx * MIRROR_EPS, cm.hit.py + dy * MIRROR_EPS, dx, dy));
        skipClassicMirrorKey = cm.key;
        skipOpticId = null;
        bounces++;
        continue;
      }
    }

    const nx = x + dx * STEP;
    const ny = y + dy * STEP;
    const segLen = Math.hypot(nx - x, ny - y);
    let bestOptic = null;

    for (const el of ctx.simOptics || []) {
      if (el.id === skipOpticId) continue;
      if (el.type !== 'sim_mirror' && passedLenses.has(el.id)) continue;
      const seg = simOpticSegment(el);
      const hit = segIntersect(x, y, nx, ny, seg.x1, seg.y1, seg.x2, seg.y2);
      if (!hit) continue;
      const dist = hit.t * segLen;
      if (bandId === 'ultraviolet' && !el.uvGrade) {
        if (!bestOptic || dist < bestOptic.dist) {
          bestOptic = { el, hit, dist, absorb: true };
        }
        continue;
      }
      if (!bestOptic || dist < bestOptic.dist) {
        bestOptic = { el, hit, dist };
      }
    }

    if (bestOptic && bounces < MAX_BOUNCES && bestOptic.dist <= STEP + 1e-6) {
      const { hit } = bestOptic;
      pushPoint(hit.px, hit.py);
      if (bestOptic.absorb) break;
      let ndx = dx;
      let ndy = dy;
      const el = bestOptic.el;
      if (el.type === 'sim_mirror') {
        const r = reflectDir(dx, dy, el.x1, el.y1, el.x2, el.y2);
        ndx = r.dx;
        ndy = r.dy;
      } else {
        const r = refractThinLens(hit.px, hit.py, dx, dy, el);
        ndx = r.dx;
        ndy = r.dy;
        passedLenses.add(el.id);
      }
      dx = ndx;
      dy = ndy;
      x = hit.px + dx * MIRROR_EPS;
      y = hit.py + dy * MIRROR_EPS;
      skipOpticId = el.id;
      bounces++;
      continue;
    }

    skipOpticId = null;
    x = nx;
    y = ny;
    const gx = cellAt(x, y, dx, dy).gx;
    const gy = cellAt(x, y, dx, dy).gy;
    if (gx < 0 || gy < 0 || gx >= gs || gy >= gs) {
      pushPoint(x, y);
      break;
    }

    if (gx !== lastGx || gy !== lastGy) {
      pushPoint(x, y);
      if (appliesAttenuation(bandId)) attenuation = roundStat(attenuation * 0.99);
      lastGx = gx;
      lastGy = gy;
      if (band.revealsVision) visionReveals.push(cellKey(gx, gy));
      const stop = processSimulationCell(ctx, gx, gy, x, y, band, bandId, energy, shooterIdx, attenuation, {
        hits, allyContacts, beaconUpdates, solarClaims, pushHit,
      }, options);
      if (stop) break;
    }
  }

  pushPoint(x, y);

  return { path, hits, visionReveals, allyContacts, beaconUpdates, solarClaims, attenuation };
}

function hitKey(h) {
  if (h.playerIdx != null) return `p:${h.playerIdx}`;
  return `c:${h.key}:${h.type}`;
}


function findPlayerAt(ctx, x, y, gx, gy) {
  return ctx.players.findIndex((p) => p.alive && p.towerX === gx && p.towerY === gy);
}

function gammaDamage(el) {
  const hp = el?.hp ?? 100;
  const maxHp = el?.maxHp ?? hp;
  if (hp <= maxHp / 2) return { execute: true, damage: roundStat(hp) };
  return { execute: false, damage: roundStat(maxHp / 2) };
}

/** @returns {boolean} stop ray */
function processSimulationCell(ctx, gx, gy, x, y, band, bandId, energy, shooterIdx, attenuation, bags, options) {
  const key = cellKey(gx, gy);
  const { hits, allyContacts, beaconUpdates, solarClaims, pushHit } = bags;
  const fullDmg = bandBaseDamage(band, energy);
  const shootOriginKey = options.shootOriginKey;

  const playerIdx = findPlayerAt(ctx, x, y, gx, gy);

  if (band.allyInteract && playerIdx >= 0 && playerIdx !== shooterIdx
      && ctx.isAlly?.(shooterIdx, playerIdx)) {
    const radio = options.getRadio?.() ?? {};
    allyContacts.push({ allyIdx: playerIdx, message: radio.message, energy: radio.energy });
  }

  if (playerIdx >= 0 && playerIdx !== shooterIdx && bandId !== 'radio') {
    if (band.gammaRule) {
      pushHit({ key, type: 'player_tower', playerIdx, gamma: true, ...gammaDamage(ctx.players[playerIdx]), weight: 1, attenuation });
      return false;
    }
    if (band.damagesHp) {
      pushHit({ key, type: 'player_tower', playerIdx, damage: fullDmg, weight: 1, attenuation });
      return true;
    }
  }

  const el = ctx.cells[key];
  if (!el) return false;

  if (el.type === 'beacon') {
    const threshold = el.activationThreshold || 10;
    if (energy >= threshold
        && (bandId === 'visible' || bandId === 'ultraviolet' || bandId === 'gamma')) {
      beaconUpdates.push({ key, owner: shooterIdx, energy });
    }
    return false;
  }

  if (el.type === 'mirror' || el.type === 'lens') {
    if (band.gammaRule) {
      pushHit({ key, type: el.type, gamma: true, shatter: true, weight: 1, attenuation });
      return false;
    }
    if (bandId === 'ultraviolet' && !el.uvGrade) return true;
    return false;
  }

  if (el.type === 'lead') {
    if (band.gammaRule) return false;
    return true;
  }

  if (el.type === 'wall' && band.gammaRule) {
    pushHit({ key, type: 'wall', gamma: true, ...gammaDamage(el), weight: 1, attenuation });
    return false;
  }
  if (el.type === 'wall') {
    pushHit({ key, type: 'wall', damage: fullDmg, weight: 1, attenuation });
    return true;
  }

  if (el.type === 'attack_tower') {
    if (key === shootOriginKey) return false;
    if (bandId === 'visible' && el.owner !== shooterIdx) {
      pushHit({ key, type: 'attack_tower', capture: true, weight: 1, attenuation });
      return true;
    }
    if (band.damagesHp && bandId !== 'gamma') {
      pushHit({ key, type: el.type, damage: fullDmg, weight: 1, attenuation });
      return true;
    }
    return false;
  }

  if (el.type === 'solar') {
    if (el.owner == null && !solarClaims.some((c) => c.key === key)) {
      solarClaims.push({ key, owner: shooterIdx });
    }
    if (el.playerBuilt && energy < 3 && bandId !== 'gamma') {
      pushHit({ key, type: 'solar', convert: true, noDamage: true, weight: 1, attenuation });
      return true;
    }
    if (band.damagesHp && bandId !== 'gamma') {
      pushHit({ key, type: 'solar', damage: fullDmg, weight: 1, attenuation });
      return true;
    }
    return false;
  }

  if (band.gammaRule) {
    pushHit({ key, type: el.type, gamma: true, ...gammaDamage(el), weight: 1, attenuation });
    return false;
  }

  if (band.damagesHp && bandId !== 'radio') {
    pushHit({ key, type: el.type, damage: fullDmg, weight: 1, attenuation });
    return true;
  }
  return false;
}

/**
 * 扇形光束追踪：多光线并行，合并为比例伤害 + 可视化多边形
 */
export function computeFocalFromDrag(x1, y1, x2, y2, fx, fy) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const ax = x2 - x1;
  const ay = y2 - y1;
  const al = Math.hypot(ax, ay) || 1;
  const nx = -ay / al;
  const ny = ax / al;
  const dist = Math.abs((fx - mx) * nx + (fy - my) * ny);
  return Math.max(1, Math.min(20, Math.round(dist)));
}

function compressAimPath(path) {
  if (!path || path.length <= 2) return path || [];
  const out = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const prev = out[out.length - 1];
    const cur = path[i];
    const next = path[i + 1];
    const v1x = cur.x - prev.x;
    const v1y = cur.y - prev.y;
    const v2x = next.x - cur.x;
    const v2y = next.y - cur.y;
    if (Math.abs(v1x * v2y - v1y * v2x) > 1e-5) out.push(cur);
  }
  out.push(path[path.length - 1]);
  return out;
}

/** 仿真模式瞄准预览（含 sim 镜面 + 格内平面镜反射） */
export function traceSimAimPreview(ctx, origin, angleDeg, bandId, energy, shooterIdx, options = {}) {
  const p = ctx.players?.[shooterIdx];
  const shootOriginKey = p?.activeTower?.type === 'attack' && p.activeTower.key
    ? p.activeTower.key
    : (p ? cellKey(p.towerX, p.towerY) : null);
  const result = traceSingleRay(ctx, origin, angleDeg, bandId, energy, shooterIdx, {
    ...options,
    shootOriginKey,
  });
  return compressAimPath(result.path || []);
}

export function traceSimulationFan(ctx, origin, aimAngleDeg, spreadDeg, bandId, bandEnergy, shooterIdx, options = {}) {
  const rayCount = options.rayCount ?? DEFAULT_RAY_COUNT;
  const half = spreadDeg / 2;
  const start = normalizeAngle(aimAngleDeg - half);
  const step = rayCount > 1 ? spreadDeg / (rayCount - 1) : 0;
  const rays = [];
  const merged = {
    hits: [],
    visionReveals: [],
    allyContacts: [],
    beaconUpdates: [],
    solarClaims: [],
    mirrorHits: [],
    bandId,
    energy: bandEnergy,
    passedLenses: [],
    beamSpreadDeg: spreadDeg,
    simulation: true,
  };

  const hitMap = new Map();

  for (let i = 0; i < rayCount; i++) {
    const ang = normalizeAngle(start + step * i);
    const ray = traceSingleRay(ctx, origin, ang, bandId, bandEnergy, shooterIdx, options);
    rays.push({ angle: ang, ...ray });
    ray.visionReveals?.forEach((k) => { if (!merged.visionReveals.includes(k)) merged.visionReveals.push(k); });
    ray.allyContacts?.forEach((c) => merged.allyContacts.push(c));
    ray.beaconUpdates?.forEach((b) => merged.beaconUpdates.push(b));
    ray.solarClaims?.forEach((s) => merged.solarClaims.push(s));

    ray.hits.forEach((h) => {
      const k = hitKey(h);
      const prev = hitMap.get(k);
      const w = h.weight ?? 1;
      if (prev) {
        prev.weight += w;
        prev.attenSum += h.attenuation ?? 1;
        prev.attenCount += 1;
      } else {
        hitMap.set(k, {
          ...h,
          weight: w,
          attenSum: h.attenuation ?? 1,
          attenCount: 1,
        });
      }
    });
  }

  const fullDamage = bandBaseDamage(BANDS[bandId], bandEnergy);

  hitMap.forEach((h) => {
    const coverage = h.weight / rayCount;
    const avgAtt = h.attenSum / h.attenCount;
    const copy = { ...h, coverage, attenuation: avgAtt };
    if (copy.capture || copy.convert || copy.noDamage) {
      merged.hits.push(copy);
      return;
    }
    if (copy.gamma && copy.damage != null) {
      copy.damage = roundStat(copy.damage * coverage * avgAtt);
    } else if (copy.damage != null) {
      copy.damage = roundStat(fullDamage * coverage * avgAtt);
    }
    merged.hits.push(copy);
  });

  const [leftRay, rightRay] = pickFanBoundaryRays(rays);
  const leftPath = trimPath(leftRay?.path ?? []);
  const rightPath = trimPath(rightRay?.path ?? []);
  merged.path = leftPath;
  merged.beamPolygon = buildBeamPolygon(leftPath, rightPath);
  merged.rays = rays;
  merged.avgAttenuation = rays.reduce((s, r) => s + (r.attenuation ?? 1), 0) / Math.max(1, rays.length);
  return merged;
}

/** 取扇形轮廓：按末端传播方向的法向比较横向位置（镜面/透镜折射后仍正确） */
function pickFanBoundaryRays(rays) {
  if (!rays?.length) return [null, null];
  if (rays.length === 1) return [rays[0], rays[0]];

  let avgDx = 0;
  let avgDy = 0;
  let n = 0;
  rays.forEach((ray) => {
    const p = ray.path;
    if (!p || p.length < 2) return;
    const i = p.length - 1;
    avgDx += p[i].x - p[i - 1].x;
    avgDy += p[i].y - p[i - 1].y;
    n++;
  });
  if (n === 0) return [rays[0], rays[rays.length - 1]];

  avgDx /= n;
  avgDy /= n;
  const al = Math.hypot(avgDx, avgDy) || 1;
  const ax = avgDx / al;
  const ay = avgDy / al;

  let leftRay = rays[0];
  let rightRay = rays[rays.length - 1];
  let minCross = Infinity;
  let maxCross = -Infinity;
  rays.forEach((ray) => {
    const end = ray.path?.[ray.path.length - 1];
    if (!end) return;
    const cross = end.x * ay - end.y * ax;
    if (cross < minCross) { minCross = cross; leftRay = ray; }
    if (cross > maxCross) { maxCross = cross; rightRay = ray; }
  });
  return [leftRay, rightRay];
}

function trimPath(path, maxPts = POLYGON_MAX_PTS) {
  if (!path?.length) return [];
  if (path.length <= maxPts) return path;

  const keep = new Set([0, path.length - 1]);
  for (let i = 1; i < path.length - 1; i++) {
    const ax = path[i].x - path[i - 1].x;
    const ay = path[i].y - path[i - 1].y;
    const bx = path[i + 1].x - path[i].x;
    const by = path[i + 1].y - path[i].y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-9 || lb < 1e-9) {
      keep.add(i);
      continue;
    }
    const dot = (ax * bx + ay * by) / (la * lb);
    if (dot < 0.9995) keep.add(i);
  }

  const indices = [...keep].sort((a, b) => a - b);
  if (indices.length <= maxPts) {
    return indices.map((i) => path[i]);
  }

  const out = [];
  const step = (indices.length - 1) / (maxPts - 1);
  for (let k = 0; k < maxPts; k++) {
    out.push(path[indices[Math.round(k * step)]]);
  }
  const last = path[path.length - 1];
  const tail = out[out.length - 1];
  if (!tail || tail.x !== last.x || tail.y !== last.y) out.push(last);
  return out;
}

function buildBeamPolygon(left, right) {
  if (!left.length || !right.length) return null;
  const poly = [];
  left.forEach((p) => poly.push({ x: p.x, y: p.y }));
  for (let i = right.length - 1; i >= 0; i--) poly.push({ x: right[i].x, y: right[i].y });
  return poly;
}

export function getFocalPoints(el) {
  if (!el?.focal) return [];
  const { mx, my, nx, ny, f, convex } = lensAxes(el);
  if (convex) {
    return [
      { x: mx + nx * f, y: my + ny * f, label: 'F', role: 'real' },
      { x: mx - nx * f, y: my - ny * f, label: "F'", role: 'virtual' },
    ];
  }
  return [
    { x: mx - nx * f, y: my - ny * f, label: 'F', role: 'virtual' },
    { x: mx + nx * f, y: my + ny * f, label: "F'", role: 'real' },
  ];
}
