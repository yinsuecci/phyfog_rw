/**
 * aimLine.js — 瞄准线预览（与 traceFullPath 同源，再按视野裁剪）
 */
import { BANDS, normalizeAngle } from './constants.js';

const EPS = 1e-6;

/** 将路径截断在战争迷雾边界 */
function clipPathToVision(path, canSee) {
  if (!path?.length) return [];
  const out = [{ x: path[0].x, y: path[0].y }];
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1];
    const cur = path[i];
    const gx = Math.floor(cur.x);
    const gy = Math.floor(cur.y);
    if (canSee(gx, gy)) {
      out.push({ x: cur.x, y: cur.y });
      continue;
    }
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    if (Math.hypot(dx, dy) < EPS) break;
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 28; k++) {
      const mid = (lo + hi) * 0.5;
      const px = prev.x + dx * mid;
      const py = prev.y + dy * mid;
      if (canSee(Math.floor(px), Math.floor(py))) lo = mid;
      else hi = mid;
    }
    out.push({ x: prev.x + dx * lo, y: prev.y + dy * lo });
    break;
  }
  return out;
}

/**
 * 计算瞄准折线：起点 → 镜面反射点 → … → 阻挡 / 迷雾 / 边界
 * @param {import('./RayCaster.js').RayCaster} rayCaster
 */
export function computeAimLine(rayCaster, origin, angleDeg, bandId, options = {}) {
  const band = BANDS[bandId];
  if (!band || !rayCaster) return null;

  const energy = options.energy ?? band.cost ?? band.costMin ?? 1;
  const viewerIdx = options.viewerIdx ?? -1;
  const shootOriginKey = options.shootOriginKey ?? null;
  const canSee = options.canSee ?? (() => true);

  if (options.cells) {
    rayCaster.ctx.cells = options.cells;
    rayCaster.invalidateMirrors();
  }
  if (options.mediumDistribution) {
    rayCaster.ctx.mediumDistribution = options.mediumDistribution;
  }

  const traced = rayCaster.traceFullPath(
    { x: origin.x, y: origin.y },
    normalizeAngle(angleDeg),
    bandId,
    energy,
    viewerIdx,
    { shootOriginKey, aimPreview: true },
  );

  const raw = traced?.path?.map((p) => ({ x: p.x, y: p.y }));
  if (!raw || raw.length < 2) return null;

  const clipped = clipPathToVision(raw, canSee);
  return clipped.length > 1 ? clipped : null;
}
