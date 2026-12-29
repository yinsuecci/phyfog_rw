/**
 * RayCaster.js — 光线投射（镜面边线段相交反射、透镜暴击圈）
 */
import { BANDS, cellKey, degToRad, normalizeAngle, roundStat } from './constants.js';
import { reflectAtMirror, findNearestMirrorHit, listMirrors, cellAt, nudgeOffGridLine, rayMirrorHit } from './mirrorUtils.js';
import {
  bandRefractsInMedium, mediumDistributionActive,
  tryRefractOnCellCrossing,
} from './mediumOptics.js';

const MAX_STEPS = 4096;
const STEP = 0.05;
const MIRROR_EPS = 0.06;
const MAX_MIRROR_REFLECTIONS = 64;
const MAX_MEDIUM_REFRACTIONS = 32;
const FOCUS_TOL = 0.55;

function pushVisionCell(bags, gx, gy, gs) {
  if (gx < 0 || gy < 0 || gx >= gs || gy >= gs) return;
  bags.visionReveals.push(cellKey(gx, gy));
}

export class RayCaster {
  constructor(ctx) {
    this.ctx = ctx;
    this._mirrorList = null;
  }

  _getMirrors() {
    return listMirrors(this.ctx.cells);
  }

  invalidateMirrors() {
    /* listMirrors 每次读取 ctx.cells，无需缓存 */
  }

  traceFullPath(origin, angleDeg, bandId, bandEnergy, shooterIdx, options = {}) {
    const band = BANDS[bandId];
    const energy = bandEnergy ?? band.cost ?? 1;
    const gs = this.ctx.gridSize;

    let x = origin.x + 0.5;
    let y = origin.y + 0.5;
    let dx = Math.cos(degToRad(normalizeAngle(angleDeg)));
    let dy = Math.sin(degToRad(normalizeAngle(angleDeg)));
    const dirLen = Math.hypot(dx, dy) || 1;
    dx /= dirLen;
    dy /= dirLen;

    const path = [{ x, y, crit: false }];
    const hits = [];
    const mirrorHits = [];
    const visionReveals = [];
    const allyContacts = [];
    const beaconUpdates = [];
    const passedLenses = [];
    const solarClaims = [];
    let skipMirrorKey = null;
    let mirrorBounces = 0;
    const shootOriginKey = options.shootOriginKey ?? null;
    let messages = options.radioMessage;
    let radioEnergy = options.radioEnergy || 0;
    const aimPreview = !!options.aimPreview;

    const pushPoint = (px, py) => {
      const gx = Math.floor(px);
      const gy = Math.floor(py);
      const crit = this._isCritAt(px, py, passedLenses)
        || this._isCritAtCell(gx, gy, passedLenses);
      const last = path[path.length - 1];
      if (!last || Math.hypot(last.x - px, last.y - py) > 0.012) {
        path.push({ x: px, y: py, crit });
      }
    };

    let lastGx = -1;
    let lastGy = -1;
    const mediumDist = this.ctx.mediumDistribution;
    const useMedium = bandRefractsInMedium(bandId) && mediumDistributionActive(mediumDist);
    let mediumBounces = 0;

    for (let step = 0; step < MAX_STEPS; step++) {
      const wallT = this._rayToObstacle(x, y, dx, dy, gs, shootOriginKey, bandId);
      let mirrorHit = null;
      if (bandId !== 'gamma' && mirrorBounces < MAX_MIRROR_REFLECTIONS) {
        mirrorHit = this._findMirrorHitRay(x, y, dx, dy, skipMirrorKey, bandId, MIRROR_EPS, shooterIdx, aimPreview);
      }
      let segmentLimit = wallT;
      const mirrorT = mirrorHit?.hit?.t;
      if (mirrorHit && Number.isFinite(mirrorT) && mirrorT <= wallT + STEP * 0.51) {
        segmentLimit = mirrorT;
      }
      if (aimPreview && this.ctx.canSee) {
        const fogT = this._rayToFogBoundary(x, y, dx, dy, gs, shooterIdx);
        if (Number.isFinite(fogT)) segmentLimit = Math.min(segmentLimit, fogT);
      }

      let segmentMirrorHit = mirrorHit;

      let traveled = 0;
      let stopped = false;
      let mediumRefracted = false;
      const segStartX = x;
      const segStartY = y;

      while (traveled + 1e-8 < segmentLimit) {
        const dt = Math.min(STEP, segmentLimit - traveled);
        traveled += dt;
        x = segStartX + dx * traveled;
        y = segStartY + dy * traveled;

        const { gx, gy } = cellAt(x, y, dx, dy);
        if (gx < 0 || gy < 0 || gx >= gs || gy >= gs) {
          stopped = true;
          break;
        }
        if (gx !== lastGx || gy !== lastGy) {
          if (aimPreview && this.ctx.canSee && !this.ctx.canSee(shooterIdx, gx, gy)) {
            stopped = true;
            x = segStartX + dx * Math.max(0, traveled - STEP * 0.25);
            y = segStartY + dy * Math.max(0, traveled - STEP * 0.25);
            break;
          }
          const el = this.ctx.cells[cellKey(gx, gy)];
          if (el?.type === 'mirror' && bandId !== 'gamma' && mirrorBounces < MAX_MIRROR_REFLECTIONS
              && (!aimPreview || !this.ctx.canSee || this.ctx.canSee(shooterIdx, gx, gy))) {
            const mh = rayMirrorHit(segStartX, segStartY, dx, dy, el, MIRROR_EPS);
            if (mh && mh.t <= traveled + STEP + 1e-5 && mh.t <= segmentLimit + 1e-5) {
              if (!segmentMirrorHit || mh.t < segmentMirrorHit.hit.t) {
                segmentMirrorHit = { el, hit: mh, key: cellKey(gx, gy) };
                segmentLimit = Math.min(segmentLimit, mh.t);
              }
            }
          }

          const segMirrorT = segmentMirrorHit?.hit?.t;
          const mirrorBeforeMedium = Number.isFinite(segMirrorT) && segMirrorT <= traveled + 1e-5;
          const enteringMirrorCell = el?.type === 'mirror' && bandId !== 'gamma'
            && mirrorBounces < MAX_MIRROR_REFLECTIONS;
          if (!mirrorBeforeMedium && !enteringMirrorCell && useMedium && lastGx >= 0 && lastGy >= 0
              && mediumBounces < MAX_MEDIUM_REFRACTIONS) {
            const mc = tryRefractOnCellCrossing(x, y, dx, dy, lastGx, lastGy, gx, gy, mediumDist);
            if (mc) {
              const tCross = (mc.bendX - segStartX) * dx + (mc.bendY - segStartY) * dy;
              if (!Number.isFinite(segMirrorT) || segMirrorT >= tCross - 1e-5) {
                pushPoint(mc.bendX, mc.bendY);
                dx = mc.dx;
                dy = mc.dy;
                ({ x, y } = nudgeOffGridLine(mc.px, mc.py, dx, dy));
                lastGx = -1;
                lastGy = -1;
                skipMirrorKey = null;
                mediumBounces++;
                mediumRefracted = true;
                break;
              }
            }
          }

          lastGx = gx;
          lastGy = gy;
          const stop = this._processCell(gx, gy, x, y, band, bandId, energy, shooterIdx, shootOriginKey, {
            hits, visionReveals, allyContacts, beaconUpdates, passedLenses, solarClaims,
          }, (contact) => {
            allyContacts.push(contact);
            messages = null;
            radioEnergy = 0;
          }, () => ({ message: messages, energy: radioEnergy }));
          if (stop) {
            stopped = true;
            break;
          }
        }
      }
      if (mediumRefracted) continue;
      if (stopped) {
        pushPoint(x, y);
        break;
      }

      const segMirrorT = segmentMirrorHit?.hit?.t;
      const atMirror = segmentMirrorHit && Number.isFinite(segMirrorT) && segMirrorT <= segmentLimit + 1e-6;
      if (atMirror) {
        const { px: mpx, py: mpy } = segmentMirrorHit.hit;
        pushPoint(mpx, mpy);
        if (segmentMirrorHit.absorb) break;
        mirrorHits.push({
          x: segmentMirrorHit.el.x,
          y: segmentMirrorHit.el.y,
          angle: segmentMirrorHit.el.angle,
          px: mpx,
          py: mpy,
        });
        skipMirrorKey = segmentMirrorHit.key;
        mirrorBounces++;
        const refl = reflectAtMirror(dx, dy, segmentMirrorHit.el);
        dx = refl.dx;
        dy = refl.dy;
        ({ x, y } = nudgeOffGridLine(mpx + dx * MIRROR_EPS, mpy + dy * MIRROR_EPS, dx, dy));
        lastGx = -1;
        lastGy = -1;
        continue;
      }

      x = segStartX + dx * segmentLimit;
      y = segStartY + dy * segmentLimit;
      if (segmentLimit <= wallT + STEP * 0.51 && bandId !== 'gamma') {
        const px = x + dx * STEP * 0.3;
        const py = y + dy * STEP * 0.3;
        const { gx, gy } = cellAt(px, py, dx, dy);
        if (gx >= 0 && gy >= 0 && gx < gs && gy < gs) {
          this._processCell(gx, gy, px, py, band, bandId, energy, shooterIdx, shootOriginKey, {
            hits, visionReveals, allyContacts, beaconUpdates, passedLenses, solarClaims,
          }, (contact) => {
            allyContacts.push(contact);
            messages = null;
            radioEnergy = 0;
          }, () => ({ message: messages, energy: radioEnergy }));
        }
      }
      pushPoint(x, y);
      break;
    }

    return {
      path, hits, mirrorHits, visionReveals, allyContacts, beaconUpdates, solarClaims,
      bandId, energy, passedLenses,
    };
  }

  _findMirrorHitRay(ox, oy, dx, dy, skipMirrorKey, bandId, minT = MIRROR_EPS, shooterIdx = -1, aimPreview = false) {
    const hit = findNearestMirrorHit(ox, oy, dx, dy, this.ctx.cells, skipMirrorKey, bandId, minT);
    if (!hit || !aimPreview || !this.ctx.canSee) return hit;
    if (!this.ctx.canSee(shooterIdx, hit.el.x, hit.el.y)) return null;
    return hit;
  }

  /** 瞄准预览：射线进入战争迷雾前的距离（实弹不走此限制） */
  _rayToFogBoundary(ox, oy, dx, dy, gs, viewerIdx) {
    if (!this.ctx.canSee) return gs * 3;
    let t = 0;
    const maxT = gs * 3;
    while (t < maxT) {
      t += STEP;
      const px = ox + dx * t;
      const py = oy + dy * t;
      const { gx, gy } = cellAt(px, py, dx, dy);
      if (gx < 0 || gy < 0 || gx >= gs || gy >= gs) return t;
      if (!this.ctx.canSee(viewerIdx, gx, gy)) {
        return Math.max(MIRROR_EPS, t - STEP * 0.25);
      }
    }
    return maxT;
  }

  /** 射线到障碍（墙/铅板/边界）；忽略平面镜/透镜格子 */
  _rayToObstacle(ox, oy, dx, dy, gs, skipOriginKey, bandId) {
    let t = 0;
    const maxT = gs * 3;
    while (t < maxT) {
      t += STEP;
      const px = ox + dx * t;
      const py = oy + dy * t;
      const { gx, gy } = cellAt(px, py, dx, dy);
      if (gx < 0 || gy < 0 || gx >= gs || gy >= gs) return t;
      const key = cellKey(gx, gy);
      if (skipOriginKey && key === skipOriginKey) continue;
      const el = this.ctx.cells[key];
      if (!el) continue;
      if (el.type === 'wall' || el.type === 'lead') {
        if (bandId === 'gamma') continue;
        return Math.max(MIRROR_EPS, t - STEP * 0.25);
      }
      if (bandId === 'ultraviolet' && el.type === 'mirror' && !el.uvGrade) return t;
    }
    return maxT;
  }

  _processCell(gx, gy, x, y, band, bandId, energy, shooterIdx, shootOriginKey, bags, onAlly, getRadio) {
    const key = cellKey(gx, gy);
    const gs = this.ctx.gridSize;
    if (band.revealsVision) {
      pushVisionCell(bags, gx, gy, gs);
      pushVisionCell(bags, gx, gy - 1, gs);
      pushVisionCell(bags, gx, gy + 1, gs);
    }

    const playerIdx = this.ctx.players.findIndex((p) =>
      p.alive && p.towerX === gx && p.towerY === gy
    );

    if (band.allyInteract && playerIdx >= 0 && playerIdx !== shooterIdx &&
        this.ctx.isAlly(shooterIdx, playerIdx)) {
      const radio = getRadio();
      onAlly({ allyIdx: playerIdx, message: radio.message, energy: radio.energy });
    }

    const el = this.ctx.cells[key];

    if (el?.type === 'lens' && bandId !== 'gamma') {
      if (bandId === 'ultraviolet' && !el.uvGrade) return true;
      if (!bags.passedLenses.some((l) => l.x === gx && l.y === gy)) {
        bags.passedLenses.push({ x: gx, y: gy, focal: el.focal ?? 5 });
      }
    }

    const rayDamage = (crit) => this._rayDamage(band, bandId, energy, crit);

    if (playerIdx >= 0 && playerIdx !== shooterIdx && bandId !== 'radio') {
      if (band.gammaRule) {
        bags.hits.push({ key, type: 'player_tower', playerIdx, gamma: true, ...this._gammaDamage(this.ctx.players[playerIdx]) });
        return false;
      }
      if (band.damagesHp) {
        const crit = this._isCritAtCell(gx, gy, bags.passedLenses);
        bags.hits.push({ key, type: 'player_tower', playerIdx, damage: rayDamage(crit), crit });
        return true;
      }
    }

    if (!el) return false;

    if (el.type === 'beacon') {
      const threshold = el.activationThreshold || 10;
      if (energy >= threshold
          && (bandId === 'visible' || bandId === 'ultraviolet' || bandId === 'gamma')) {
        bags.beaconUpdates.push({ key, owner: shooterIdx, energy });
      }
      return false;
    }

    if (el.type === 'lead') {
      if (band.gammaRule) return false;
      bags.hits.push({ key, type: 'lead', blocked: true });
      return true;
    }

    if (el.type === 'mirror' || el.type === 'lens') {
      if (band.gammaRule) {
        bags.hits.push({ key, type: el.type, gamma: true, shatter: true });
        return false;
      }
      if (bandId === 'ultraviolet' && !el.uvGrade) return true;
      return false;
    }

    if (el.type === 'wall' && bandId === 'gamma') {
      bags.hits.push({ key, type: 'wall', gamma: true, ...this._gammaDamage(el) });
      return false;
    }
    if (el.type === 'wall') {
      const crit = this._isCritAtCell(gx, gy, bags.passedLenses);
      bags.hits.push({ key, type: 'wall', damage: rayDamage(crit), crit });
      return true;
    }
    if (el.type === 'attack_tower') {
      if (key === shootOriginKey) return false;
      if (band.gammaRule) {
        bags.hits.push({ key, type: 'attack_tower', gamma: true, ...this._gammaDamage(el) });
        return false;
      }
      const isNeutral = el.owner == null && !el.playerBuilt;
      if (bandId === 'visible' && isNeutral) {
        bags.hits.push({ key, type: 'attack_tower', capture: true });
        return true;
      }
      if (band.damagesHp) {
        const crit = this._isCritAtCell(gx, gy, bags.passedLenses);
        bags.hits.push({ key, type: el.type, damage: rayDamage(crit), crit });
        return true;
      }
      return false;
    }
    if (el.type === 'solar') {
      if (el.owner == null && !bags.solarClaims.some((c) => c.key === key)) {
        bags.solarClaims.push({ key, owner: shooterIdx });
      }
      if (band.gammaRule) {
        bags.hits.push({ key, type: 'solar', gamma: true, ...this._gammaDamage(el) });
        return false;
      }
      if (el.playerBuilt && energy < 3 && bandId !== 'gamma') {
        bags.hits.push({ key, type: 'solar', convert: true, noDamage: true });
        return true;
      }
      if (band.damagesHp && bandId !== 'gamma') {
        const crit = this._isCritAtCell(gx, gy, bags.passedLenses);
        bags.hits.push({ key, type: 'solar', damage: rayDamage(crit), crit });
        return true;
      }
      return false;
    }
    if (band.gammaRule) {
      bags.hits.push({ key, type: el.type, gamma: true, ...this._gammaDamage(el) });
      return false;
    }
    if (band.damagesHp) {
      const crit = this._isCritAtCell(gx, gy, bags.passedLenses);
      bags.hits.push({ key, type: el.type, damage: rayDamage(crit), crit });
      return true;
    }
    return false;
  }

  _rayDamage(band, bandId, energy, crit) {
    const base = band.fixedDamage != null ? band.fixedDamage : energy;
    return crit ? roundStat(base * 2) : roundStat(base);
  }

  /** 以格子中心判定是否在透镜聚焦圈上（与编辑器聚焦圈一致） */
  _isCritAtCell(gx, gy, passedLenses) {
    return this._isCritAt(gx + 0.5, gy + 0.5, passedLenses);
  }

  _isCritAt(px, py, passedLenses) {
    for (const l of passedLenses) {
      const dist = Math.hypot(px - (l.x + 0.5), py - (l.y + 0.5));
      if (Math.abs(dist - l.focal) < FOCUS_TOL) return true;
    }
    return false;
  }

  _gammaDamage(el) {
    const hp = el.hp ?? 100;
    const maxHp = el.maxHp ?? hp;
    if (hp <= maxHp / 2) return { execute: true, damage: roundStat(hp) };
    return { execute: false, damage: roundStat(maxHp / 2) };
  }
}
