/**
 * mediumOptics.js — 地图介质分区（按格涂色）与格边界 Snell 折射
 */
import { cellAt, nudgeOffGridLine } from './mirrorUtils.js';

export const MEDIUM_REFRACT_BANDS = new Set(['infrared', 'visible', 'ultraviolet']);

const MEDIUM_EPS = 0.05;
const DEFAULT_INDEX = 1;
const REGION_INDEX_STEP = 0.33;

/** 区域 i 的默认折射率（区域 0 = 1.0，区域 1 = 1.33 …） */
export function defaultRefractiveIndexForRegion(regionIndex) {
  if (regionIndex <= 0) return DEFAULT_INDEX;
  return DEFAULT_INDEX + regionIndex * REGION_INDEX_STEP;
}

function pairRegionIndices(mediumDist, regionBefore, regionAfter) {
  let n1 = mediumDist.refractiveIndices[regionBefore] ?? DEFAULT_INDEX;
  let n2 = mediumDist.refractiveIndices[regionAfter] ?? DEFAULT_INDEX;
  if (Math.abs(n1 - n2) < 1e-6 && regionBefore !== regionAfter) {
    n1 = defaultRefractiveIndexForRegion(regionBefore);
    n2 = defaultRefractiveIndexForRegion(regionAfter);
  }
  return { n1, n2 };
}

export function bandRefractsInMedium(bandId) {
  return MEDIUM_REFRACT_BANDS.has(bandId);
}

export function defaultMediumDistribution() {
  return {
    regionCount: 1,
    refractiveIndices: [1],
    cellRegions: {},
  };
}

function regionFromLegacyBoundaries(x, y, boundaries, regionCount) {
  let region = 0;
  for (let i = 0; i < boundaries.length; i++) {
    const b = boundaries[i];
    const ax = b.x2 - b.x1;
    const ay = b.y2 - b.y1;
    const cross = ax * (y - b.y1) - ay * (x - b.x1);
    if (cross >= -1e-9) region = i + 1;
  }
  return Math.min(region, regionCount - 1);
}

function migrateBoundariesToCells(boundaries, regionCount, gridSize) {
  const cellRegions = {};
  for (let gy = 0; gy < gridSize; gy++) {
    for (let gx = 0; gx < gridSize; gx++) {
      const region = regionFromLegacyBoundaries(gx + 0.5, gy + 0.5, boundaries, regionCount);
      if (region > 0) cellRegions[`${gx},${gy}`] = region;
    }
  }
  return cellRegions;
}

/** @param {object} raw @param {number} gridSize */
export function normalizeMediumDistribution(raw, gridSize = 100) {
  const base = defaultMediumDistribution();
  if (!raw || typeof raw !== 'object') return base;

  const regionCount = Math.max(1, Math.min(8, Number(raw.regionCount ?? 1)));
  const indices = Array.isArray(raw.refractiveIndices) ? raw.refractiveIndices : [];
  const refractiveIndices = [];
  for (let i = 0; i < regionCount; i++) {
    const n = Number(indices[i] ?? DEFAULT_INDEX);
    refractiveIndices.push(Number.isFinite(n) && n > 0 ? n : DEFAULT_INDEX);
  }

  let cellRegions = {};
  if (raw.cellRegions && typeof raw.cellRegions === 'object') {
    Object.entries(raw.cellRegions).forEach(([key, val]) => {
      const r = Number(val);
      if (!Number.isFinite(r) || r < 0 || r >= regionCount) return;
      const [x, y] = key.split(',').map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < 0 || y < 0 || x >= gridSize || y >= gridSize) return;
      if (r === 0) return;
      cellRegions[key] = r;
    });
  } else if (Array.isArray(raw.boundaries) && raw.boundaries.length > 0 && regionCount > 1) {
    cellRegions = migrateBoundariesToCells(raw.boundaries, regionCount, gridSize);
  }

  const painted = Object.keys(cellRegions).length > 0;
  if (regionCount > 1 && painted
      && refractiveIndices.every((n, i) => i === 0 || Math.abs(n - refractiveIndices[0]) < 1e-6)) {
    for (let i = 0; i < regionCount; i++) {
      refractiveIndices[i] = defaultRefractiveIndexForRegion(i);
    }
  }

  return { regionCount, refractiveIndices, cellRegions };
}

export function mediumDistributionActive(mediumDist) {
  if (!mediumDist || mediumDist.regionCount <= 1) return false;
  const indices = mediumDist.refractiveIndices || [1];
  if (indices.some((n, i) => i > 0 && Math.abs(n - indices[0]) > 1e-6)) return true;
  const cells = mediumDist.cellRegions || {};
  return Object.keys(cells).length > 0;
}

export function getRegionIndexAtCell(gx, gy, mediumDist) {
  if (!mediumDist || mediumDist.regionCount <= 1) return 0;
  const key = `${gx},${gy}`;
  const r = mediumDist.cellRegions?.[key];
  if (r != null && r >= 0 && r < mediumDist.regionCount) return r;
  return 0;
}

export function getRegionIndexAt(x, y, mediumDist) {
  return getRegionIndexAtCell(Math.floor(x), Math.floor(y), mediumDist);
}

export function tryRefractOnCellCrossing(px, py, dx, dy, lastGx, lastGy, gx, gy, mediumDist) {
  if (!mediumDistributionActive(mediumDist)) return null;
  if (lastGx < 0 || lastGy < 0) return null;
  if (gx === lastGx && gy === lastGy) return null;

  const r0 = getRegionIndexAtCell(lastGx, lastGy, mediumDist);
  const r1 = getRegionIndexAtCell(gx, gy, mediumDist);
  if (r0 === r1) return null;

  let nx;
  let ny;
  let bpx;
  let bpy;
  if (gx !== lastGx && gy !== lastGy) {
    let tVert = Infinity;
    let tHoriz = Infinity;
    if (Math.abs(dx) > 1e-12) {
      const edgeX = dx > 0 ? lastGx + 1 : lastGx;
      tVert = (edgeX - px) / dx;
    }
    if (Math.abs(dy) > 1e-12) {
      const edgeY = dy > 0 ? lastGy + 1 : lastGy;
      tHoriz = (edgeY - py) / dy;
    }
    const useVert = tVert <= tHoriz;
    if (useVert) {
      bpx = dx > 0 ? lastGx + 1 : lastGx;
      bpy = py + dy * tVert;
      nx = dx > 0 ? 1 : -1;
      ny = 0;
    } else {
      bpx = px + dx * tHoriz;
      bpy = dy > 0 ? lastGy + 1 : lastGy;
      nx = 0;
      ny = dy > 0 ? 1 : -1;
    }
  } else if (gx !== lastGx) {
    bpx = dx > 0 ? gx : gx + 1;
    bpy = py;
    nx = dx > 0 ? 1 : -1;
    ny = 0;
  } else {
    bpx = px;
    bpy = dy > 0 ? gy : gy + 1;
    nx = 0;
    ny = dy > 0 ? 1 : -1;
  }
  const refr = refractAtCellInterface(bpx, bpy, dx, dy, nx, ny, mediumDist, r0, r1);
  if (!refr) return null;
  return { ...refr, bendX: bpx, bendY: bpy };
}

export function getRefractiveIndexAt(x, y, mediumDist) {
  if (!mediumDist) return DEFAULT_INDEX;
  const idx = getRegionIndexAt(x, y, mediumDist);
  return mediumDist.refractiveIndices[idx] ?? DEFAULT_INDEX;
}

/** Snell 折射：从 n1 进入 n2，法线指向 n2 侧 */
export function snellRefract(dx, dy, nx, ny, n1, n2) {
  let cosI = -(dx * nx + dy * ny);
  if (cosI < 0) {
    nx = -nx;
    ny = -ny;
    cosI = -cosI;
  }
  if (cosI < 1e-8) return { dx, dy, nx, ny, grazing: true };
  const eta = n1 / n2;
  const sin2T = eta * eta * (1 - cosI * cosI);
  if (sin2T > 1) return null;
  const cosT = Math.sqrt(Math.max(0, 1 - sin2T));
  let rx = eta * dx + (eta * cosI - cosT) * nx;
  let ry = eta * dy + (eta * cosI - cosT) * ny;
  const L = Math.hypot(rx, ry) || 1;
  rx /= L;
  ry /= L;
  return { dx: rx, dy: ry, nx, ny };
}

/**
 * 沿射线找下一处「格介质界面」（相邻格折射率不同）
 * @returns {{ hit: { t, px, py }, nx, ny, regionBefore, regionAfter } | null}
 */
export function findNextCellMediumCrossing(ox, oy, dx, dy, mediumDist, gridSize, minT = 1e-4) {
  if (!mediumDistributionActive(mediumDist)) return null;

  let x = ox;
  let y = oy;
  let { gx, gy } = cellAt(x, y, dx, dy);
  if (gx < 0 || gy < 0 || gx >= gridSize || gy >= gridSize) return null;

  let region = getRegionIndexAtCell(gx, gy, mediumDist);

  for (let guard = 0; guard < gridSize * 4; guard++) {
    let tVert = Infinity;
    let tHoriz = Infinity;
    let vertNb = null;
    let horizNb = null;

    if (Math.abs(dx) > 1e-12) {
      const edgeX = dx > 0 ? gx + 1 : gx;
      tVert = (edgeX - x) / dx;
      vertNb = { gx: dx > 0 ? gx + 1 : gx - 1, gy, vert: true };
    }
    if (Math.abs(dy) > 1e-12) {
      const edgeY = dy > 0 ? gy + 1 : gy;
      tHoriz = (edgeY - y) / dy;
      horizNb = { gx, gy: dy > 0 ? gy + 1 : gy - 1, vert: false };
    }

    const t = Math.min(tVert, tHoriz);
    if (!Number.isFinite(t) || t <= 0) return null;
    if (t < minT) {
      x += dx * (t + 1e-5);
      y += dy * (t + 1e-5);
      ({ gx, gy } = cellAt(x, y, dx, dy));
      if (gx < 0 || gy < 0 || gx >= gridSize || gy >= gridSize) return null;
      region = getRegionIndexAtCell(gx, gy, mediumDist);
      continue;
    }

    const useVert = tVert <= tHoriz + 1e-12;
    const nb = useVert ? vertNb : horizNb;
    if (!nb || nb.gx < 0 || nb.gy < 0 || nb.gx >= gridSize || nb.gy >= gridSize) return null;

    const region2 = getRegionIndexAtCell(nb.gx, nb.gy, mediumDist);

    if (region2 !== region) {
      const px = x + dx * t;
      const py = y + dy * t;
      const nx = useVert ? (dx > 0 ? 1 : -1) : 0;
      const ny = useVert ? 0 : (dy > 0 ? 1 : -1);
      return {
        hit: { t, px, py },
        nx, ny,
        regionBefore: region,
        regionAfter: region2,
      };
    }

    x += dx * (t + 1e-5);
    y += dy * (t + 1e-5);
    gx = nb.gx;
    gy = nb.gy;
    region = region2;
    minT = 1e-4;
  }
  return null;
}

/** @deprecated 兼容旧调用名 */
export function findNearestMediumBoundaryHit(ox, oy, dx, dy, mediumDist, gridSize, minT = 1e-4) {
  return findNextCellMediumCrossing(ox, oy, dx, dy, mediumDist, gridSize, minT);
}

export function refractAtCellInterface(px, py, dx, dy, nx, ny, mediumDist, regionBefore, regionAfter) {
  const { n1, n2 } = pairRegionIndices(mediumDist, regionBefore, regionAfter);
  const refr = snellRefract(dx, dy, nx, ny, n1, n2);
  if (refr) {
    const pos = nudgeOffGridLine(px + refr.dx * MEDIUM_EPS, py + refr.dy * MEDIUM_EPS, refr.dx, refr.dy);
    return {
      dx: refr.dx,
      dy: refr.dy,
      px: pos.x,
      py: pos.y,
    };
  }
  const dot = dx * nx + dy * ny;
  let rdx = dx - 2 * dot * nx;
  let rdy = dy - 2 * dot * ny;
  const rl = Math.hypot(rdx, rdy) || 1;
  rdx /= rl;
  rdy /= rl;
  const pos = nudgeOffGridLine(px + rdx * MEDIUM_EPS, py + rdy * MEDIUM_EPS, rdx, rdy);
  return {
    dx: rdx,
    dy: rdy,
    px: pos.x,
    py: pos.y,
    totalInternalReflection: true,
  };
}

/** @deprecated 兼容旧 API */
export function refractAtMediumBoundary(px, py, dx, dy, _boundary, mediumDist, crossing) {
  if (crossing) {
    return refractAtCellInterface(
      px, py, dx, dy, crossing.nx, crossing.ny, mediumDist,
      crossing.regionBefore, crossing.regionAfter,
    );
  }
  return null;
}

/** 编辑器/渲染：区域半透明配色 */
export const MEDIUM_REGION_COLORS = [
  'rgba(59,130,246,0.14)',
  'rgba(34,197,94,0.14)',
  'rgba(234,179,8,0.14)',
  'rgba(168,85,247,0.14)',
  'rgba(236,72,153,0.14)',
  'rgba(20,184,166,0.14)',
  'rgba(249,115,22,0.14)',
  'rgba(100,116,139,0.14)',
];

export const MEDIUM_REGION_STROKES = [
  '#3b82f6', '#22c55e', '#eab308', '#a855f7',
  '#ec4899', '#14b8a6', '#f97316', '#64748b',
];
