/**
 * MapRenderer.js — 相机锁定控制塔、战争迷雾、光束渲染
 */
import { BANDS, visibleColor, normalizeAngle } from './constants.js';
import { fogTowerLevel, fogTowerRadius, cellInFogRadius } from './fogTowerUtils.js';
import {
  getRegionIndexAtCell, mediumDistributionActive, MEDIUM_REGION_COLORS,
} from './mediumOptics.js';
import { getMirrorSegment } from './mirrorUtils.js';
import { soundWavePolyline, SOUND_WAVE_PHASE_SPEED } from './soundWave.js';
import { computeFocalFromDrag, getFocalPoints } from './simulationOptics.js';

export class MapRenderer {
  constructor(canvas, wrapEl) {
    this.canvas = canvas;
    this.wrapEl = wrapEl;
    this.ctx = canvas.getContext('2d');
    this.cellSize = 30;
    this.gridSize = 100;
    this.pulsePhase = 0;
    this.camera = { x: 0, y: 0, zoom: 1 };
    this.userZoom = 1;
    this.userZoomMin = 0.35;
    this.userZoomMax = 3.5;
    this.userPan = { x: 0, y: 0 };
    this._minimapBounds = null;
    this.selectedOptics = null;
    this.selectedSimOptics = null;
    this.selectedSolar = null;
    this.selectedFogTower = null;
    this.selectedEmptyCell = null;
    this.simBuildPreview = null;
    /** 本地光束瞄准预览 { center, spread } */
    this.beamAimPreview = null;
    /** 经典模式镜面光路预览 [{x,y},...] */
    this.classicAimPreview = null;
    this.classicAimPreviewStyle = 'classic';
    this.simCenterAimPreview = null;
    this.simCenterAimBandId = 'visible';
    this.showClassicAimPreview = false;
    this._minimapCache = null;
    this._minimapCacheKey = '';
    this._physicsSim = false;
    this._displayTime = 0;
    this._viewportW = 0;
    this._viewportH = 0;
    this._dpr = 1;
    /** 本地平滑显示角度（仅渲染，不改游戏状态） */
    this._smoothAngles = {};
  }

  _smoothAngle(key, targetDeg) {
    const target = normalizeAngle(targetDeg);
    let cur = this._smoothAngles[key];
    if (cur == null) {
      this._smoothAngles[key] = target;
      return target;
    }
    let diff = target - cur;
    while (diff > 180) diff -= 360;
    while (diff < -180) diff += 360;
    if (Math.abs(diff) < 0.25) cur = target;
    else cur += diff * 0.55;
    cur = normalizeAngle(cur);
    this._smoothAngles[key] = cur;
    return cur;
  }

  setUserZoom(delta) {
    this.userZoom = Math.max(this.userZoomMin, Math.min(this.userZoomMax, this.userZoom + delta));
  }

  resetUserZoom() {
    this.userZoom = 1;
    this.userPan = { x: 0, y: 0 };
  }

  resetUserPan() {
    this.userPan = { x: 0, y: 0 };
  }

  addUserPan(dx, dy) {
    this.userPan.x += dx;
    this.userPan.y += dy;
  }

  /** 点击小地图时检测格子坐标（屏幕像素） */
  hitMinimap(clientX, clientY) {
    const b = this._minimapBounds;
    if (!b) return null;
    const rect = this.canvas.getBoundingClientRect();
    const sx = (clientX - rect.left) * (this._viewportW / (rect.width || 1));
    const sy = (clientY - rect.top) * (this._viewportH / (rect.height || 1));
    const pad = 4;
    if (sx < b.x0 - pad || sy < b.y0 - pad
      || sx > b.x0 + b.mmSize + pad || sy > b.y0 + b.mmSize + pad) {
      return null;
    }
    const gx = Math.floor((sx - b.x0) / b.scale);
    const gy = Math.floor((sy - b.y0) / b.scale);
    if (gx < 0 || gy < 0 || gx >= b.gs || gy >= b.gs) return null;
    return { gx, gy };
  }

  /** 将视野中心移到指定格子 */
  panToCell(gx, gy, game, localPlayerIdx) {
    const cs = this.cellSize;
    const wx = (gx + 0.5) * cs;
    const wy = (gy + 0.5) * cs;
    const pos = game.getActiveTowerPos(localPlayerIdx);
    const baseX = (pos.x + 0.5) * cs;
    const baseY = (pos.y + 0.5) * cs;
    this.userPan.x = wx - baseX;
    this.userPan.y = wy - baseY;
  }

  selectOpticsAt(game, localPlayerIdx, gx, gy) {
    const key = `${gx},${gy}`;
    const el = game.cells[key];
    if ((el?.type === 'mirror' || el?.type === 'lens') && game.canSee(localPlayerIdx, gx, gy)) {
      this.selectedOptics = { x: gx, y: gy, type: el.type, focal: el.focal || 5 };
      return true;
    }
    this.selectedOptics = null;
    return false;
  }

  clearOpticsSelection() {
    this.selectedOptics = null;
    this.selectedSimOptics = null;
  }

  setBeamAimPreview(preview) {
    this.beamAimPreview = preview;
  }

  setClassicAimPreview(path) {
    this.classicAimPreview = path;
  }

  setClassicAimPreviewStyle(style) {
    this.classicAimPreviewStyle = style === 'gamma' ? 'gamma'
      : style === 'infrared' ? 'infrared' : 'classic';
  }

  setSimCenterAimPreview(path, bandId = 'visible') {
    this.simCenterAimPreview = path;
    this.simCenterAimBandId = bandId;
  }

  setShowClassicAimPreview(on) {
    this.showClassicAimPreview = !!on;
  }

  setSimBuildPreview(preview) {
    this.simBuildPreview = preview;
  }

  screenToIntersection(clientX, clientY, gridSize) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const scaleX = this._viewportW / (rect.width || 1);
    const scaleY = this._viewportH / (rect.height || 1);
    const w = this.screenToWorld(sx * scaleX, sy * scaleY);
    const cs = this.cellSize;
    const ix = Math.round(w.x / cs);
    const iy = Math.round(w.y / cs);
    return {
      x: Math.max(0, Math.min(gridSize, ix)),
      y: Math.max(0, Math.min(gridSize, iy)),
    };
  }

  selectSimOpticsAt(game, localPlayerIdx, ix, iy, threshold = 0.6) {
    if (!game?.isSimulation?.()) return false;
    let best = null;
    let bestDist = threshold;
    (game.simOptics || []).forEach((el) => {
      const d = this._distToSegment(ix, iy, el.x1, el.y1, el.x2, el.y2);
      if (d < bestDist) {
        bestDist = d;
        best = el;
      }
    });
    if (!best) {
      this.selectedSimOptics = null;
      return false;
    }
    const midGx = Math.max(0, Math.min(game.gridSize - 1, Math.round((best.x1 + best.x2) / 2)));
    const midGy = Math.max(0, Math.min(game.gridSize - 1, Math.round((best.y1 + best.y2) / 2)));
    if (!game.canSee(localPlayerIdx, midGx, midGy)) {
      this.selectedSimOptics = null;
      return false;
    }
    this.selectedSimOptics = best;
    this.selectedOptics = null;
    return true;
  }

  _distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy || 1;
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  /** @deprecated */
  selectLensAt(game, localPlayerIdx, gx, gy) {
    return this.selectOpticsAt(game, localPlayerIdx, gx, gy)
      && this.selectedOptics?.type === 'lens';
  }

  /** @deprecated */
  clearLensSelection() {
    this.clearOpticsSelection();
  }

  get selectedLens() {
    return this.selectedOptics?.type === 'lens' ? this.selectedOptics : null;
  }

  set selectedLens(v) {
    this.selectedOptics = v ? { ...v, type: 'lens' } : null;
  }

  selectSolarAt(game, localPlayerIdx, gx, gy) {
    const el = game.cells[`${gx},${gy}`];
    if (el?.type === 'solar' && game.canSee(localPlayerIdx, gx, gy)) {
      this.selectedSolar = { x: gx, y: gy };
      return el;
    }
    this.selectedSolar = null;
    return null;
  }

  clearSolarSelection() {
    this.selectedSolar = null;
  }

  selectFogTowerAt(game, localPlayerIdx, gx, gy) {
    const el = game.cells[`${gx},${gy}`];
    if (el?.type === 'fog_tower' && game.canSee(localPlayerIdx, gx, gy)) {
      this.selectedFogTower = { x: gx, y: gy };
      return el;
    }
    this.selectedFogTower = null;
    return null;
  }

  clearFogTowerSelection() {
    this.selectedFogTower = null;
  }

  selectEmptyCellAt(game, localPlayerIdx, gx, gy) {
    if (!game?.canSee(localPlayerIdx, gx, gy)) {
      this.selectedEmptyCell = null;
      return false;
    }
    if (game.cells?.[`${gx},${gy}`]) {
      this.selectedEmptyCell = null;
      return false;
    }
    const same = this.selectedEmptyCell?.x === gx && this.selectedEmptyCell?.y === gy;
    this.selectedEmptyCell = same ? null : { x: gx, y: gy };
    return !!this.selectedEmptyCell;
  }

  clearEmptyCellSelection() {
    this.selectedEmptyCell = null;
  }

  resize(gridSize, cellSize) {
    this.gridSize = gridSize;
    this.cellSize = cellSize;
    if (!this._resizeObserver && this.wrapEl && typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this._resizeViewport());
      this._resizeObserver.observe(this.wrapEl);
    }
    if (!this._onWindowResize) {
      this._onWindowResize = () => this._resizeViewport();
      window.addEventListener('resize', this._onWindowResize);
    }
    this._viewportW = 0;
    this._viewportH = 0;
    this._resizeViewport();
  }

  destroy() {
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
  }

  _measureWrap() {
    if (!this.wrapEl) return { w: 1, h: 1 };
    const rect = this.wrapEl.getBoundingClientRect();
    let w = Math.floor(rect.width);
    let h = Math.floor(rect.height);
    if (w < 2 || h < 2) {
      w = Math.max(w, this.wrapEl.clientWidth | 0);
      h = Math.max(h, this.wrapEl.clientHeight | 0);
    }
    return { w: Math.max(1, w), h: Math.max(1, h) };
  }

  _resizeViewport() {
    if (!this.wrapEl || !this.canvas) return;
    const { w, h } = this._measureWrap();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this._viewportW && h === this._viewportH && dpr === this._dpr) return;

    this._viewportW = w;
    this._viewportH = h;
    this._dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = true;
  }

  _viewSize() {
    return { w: this._viewportW || 1, h: this._viewportH || 1 };
  }

  _updateCamera(game, localPlayerIdx) {
    const p = game.players[localPlayerIdx];
    const pos = p
      ? game.getActiveTowerPos(localPlayerIdx)
      : { x: game.gridSize / 2, y: game.gridSize / 2, angle: 0 };
    const cs = this.cellSize;
    this.camera.x = (pos.x + 0.5) * cs + this.userPan.x;
    this.camera.y = (pos.y + 0.5) * cs + this.userPan.y;
    this.camera.zoom = Math.max(0.08, Math.min(this.userZoom, 6));
  }

  worldToScreen(wx, wy) {
    const { x, y, zoom } = this.camera;
    const { w: vw, h: vh } = this._viewSize();
    return {
      x: (wx - x) * zoom + vw / 2,
      y: (wy - y) * zoom + vh / 2,
    };
  }

  screenToWorld(sx, sy) {
    const { x, y, zoom } = this.camera;
    const { w: vw, h: vh } = this._viewSize();
    return {
      x: (sx - vw / 2) / zoom + x,
      y: (sy - vh / 2) / zoom + y,
    };
  }

  screenToGrid(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const scaleX = this._viewportW / (rect.width || 1);
    const scaleY = this._viewportH / (rect.height || 1);
    const w = this.screenToWorld(sx * scaleX, sy * scaleY);
    return {
      x: Math.floor(w.x / this.cellSize),
      y: Math.floor(w.y / this.cellSize),
    };
  }

  render(game, localPlayerIdx, displayTime = 0, opts = {}) {
    if (!game) return;
    const forceSeeAll = !!opts.forceSeeAll;
    this._displayTime = displayTime;
    this._resizeViewport();
    this._updateCamera(game, localPlayerIdx);

    const ctx = this.ctx;
    const cs = this.cellSize;
    const gs = game.gridSize;
    const { w: vw, h: vh } = this._viewSize();

    const seeCache = new Map();
    const canSee = (gx, gy) => {
      if (forceSeeAll) return true;
      const k = gx * 100000 + gy;
      if (seeCache.has(k)) return seeCache.get(k);
      const v = game.canSee(localPlayerIdx, gx, gy);
      seeCache.set(k, v);
      return v;
    };

    const sim = game.isSimulation?.();
    this._physicsSim = !!sim;
    this._localAttackSlots = new Map(
      (game.getOwnedAttackTowers?.(localPlayerIdx) || []).map((t) => [t.key, t.slot]),
    );

    ctx.fillStyle = sim ? '#ffffff' : '#000';
    ctx.fillRect(0, 0, vw, vh);

    ctx.save();
    ctx.translate(vw / 2, vh / 2);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    ctx.translate(-this.camera.x, -this.camera.y);

    const viewWorldR = Math.max(vw, vh) / this.camera.zoom / 2 + cs * 2;
    const minGx = Math.max(0, Math.floor((this.camera.x - viewWorldR) / cs));
    const maxGx = Math.min(gs - 1, Math.ceil((this.camera.x + viewWorldR) / cs));
    const minGy = Math.max(0, Math.floor((this.camera.y - viewWorldR) / cs));
    const maxGy = Math.min(gs - 1, Math.ceil((this.camera.y + viewWorldR) / cs));

    this._drawVisionGrid(ctx, minGx, maxGx, minGy, maxGy, cs, canSee, sim);
    if (mediumDistributionActive(game.mediumDistribution)) {
      this._drawMediumRegions(ctx, game, minGx, maxGx, minGy, maxGy, cs, canSee);
    }
    if (!sim) this._drawFogTowerZones(ctx, game, localPlayerIdx, minGx, maxGx, minGy, maxGy, cs, canSee);

    if (sim) {
      (game.simOptics || []).forEach((el) => {
        const midGx = Math.round((el.x1 + el.x2) / 2);
        const midGy = Math.round((el.y1 + el.y2) / 2);
        if (canSee(midGx, midGy)) this._drawSimOptic(el, cs, game);
      });
      if (this.simBuildPreview) this._drawSimBuildPreview(this.simBuildPreview, cs);
    }

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        if (!canSee(gx, gy)) continue;
        const el = game.cells[`${gx},${gy}`];
        if (el) this._drawElement(el, cs, game, localPlayerIdx);
      }
    }

    game.beacons.forEach(b => {
      if (canSee(b.x, b.y)) this._drawBeacon(b, cs, game.players[b.owner], game);
    });

    game.players.forEach((p, i) => {
      if (!p?.alive) return;
      if (!canSee(p.towerX, p.towerY)) return;
      const isControlled = i === localPlayerIdx;
      const onAttack = isControlled && p.activeTower?.type === 'attack' && p.activeTower.key;
      if (onAttack) {
        this._drawTower(p.towerX, p.towerY, 0, cs, p.color, 'P' + (i + 1), false, false);
        const atkEl = game.cells[p.activeTower.key];
        if (atkEl) {
          const atkAngle = isControlled
            ? (atkEl.angle ?? 0)
            : this._smoothAngle(`remote-atk-${i}-${p.activeTower.key}`, atkEl.angle ?? 0);
          const slot = isControlled ? this._localAttackSlots?.get(p.activeTower.key) : null;
          const label = slot != null ? String(slot) : '⚔';
          this._drawTower(atkEl.x, atkEl.y, atkAngle, cs, p.color, label, true, true);
        }
      } else {
        const angle = isControlled
          ? p.angle
          : this._smoothAngle(`remote-main-${i}`, p.angle);
        this._drawTower(p.towerX, p.towerY, angle, cs, p.color, 'P' + (i + 1), isControlled, true);
      }
    });

    const local = game.players[localPlayerIdx];
    if (local?.alive) {
      const pos = game.getActiveTowerPos(localPlayerIdx);
      const cx = (pos.x + 0.5) * cs;
      const cy = (pos.y + 0.5) * cs;
      const r = game.visibilityRange * cs;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(88,166,255,0.2)';
      ctx.lineWidth = 1.5 / this.camera.zoom;
      ctx.stroke();
    }

    this.pulsePhase += 0.08;

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        if (canSee(gx, gy)) continue;
        ctx.fillStyle = sim ? '#ffffff' : 'rgba(0,0,0,0.92)';
        ctx.fillRect(gx * cs, gy * cs, cs, cs);
      }
    }

    (game.activeRays || []).forEach((ray) => this._drawRay(ray, cs));
    (game.activeSoundWaves || []).forEach((wave) => {
      if (wave.active) this._drawSoundWave(wave, cs, displayTime);
    });

    if (sim && this.beamAimPreview && local?.alive && this.classicAimPreviewStyle !== 'gamma') {
      this._drawBeamAimPreview(this.beamAimPreview, cs);
    }

    if (this.showClassicAimPreview && this.classicAimPreview?.length > 1 && local?.alive) {
      this._drawClassicAimPreview(this.classicAimPreview, cs, this.classicAimPreviewStyle);
    }

    if (!sim) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5 / this.camera.zoom;
      ctx.strokeRect(0, 0, gs * cs, gs * cs);
    }

    if (sim && this.selectedSimOptics && game.simulationSettings?.showFoci !== false) {
      getFocalPoints(this.selectedSimOptics).forEach((fp) => {
        this._drawSimFocalPoint(ctx, cs, fp);
      });
    } else if (!sim && this.selectedOptics?.type === 'lens') {
      const el = game.cells[`${this.selectedOptics.x},${this.selectedOptics.y}`];
      if (el?.type === 'lens' && canSee(this.selectedOptics.x, this.selectedOptics.y)) {
        const focal = el.focal ?? this.selectedOptics.focal ?? 5;
        this._drawFocusCircle(ctx, cs, this.selectedOptics.x, this.selectedOptics.y, focal, true);
      } else {
        this.selectedOptics = null;
      }
    }

    if (this.selectedEmptyCell && canSee(this.selectedEmptyCell.x, this.selectedEmptyCell.y)) {
      this._drawSelectedEmptyCell(ctx, cs, this.selectedEmptyCell.x, this.selectedEmptyCell.y);
    }

    ctx.restore();

    if (!sim && game.isClassic?.()) {
      this._drawMinimap(ctx, game, localPlayerIdx, vw, vh, forceSeeAll);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`缩放 ${Math.round(this.userZoom * 100)}%`, vw - 8, vh - 8);
    ctx.textAlign = 'left';
    const sel = this.selectedSimOptics || this.selectedOptics;
    const selEl = this.selectedSimOptics
      ? this.selectedSimOptics
      : (sel ? game.cells[`${sel.x},${sel.y}`] : null);
    let hint = sim
      ? '仿真光学版 · 交点放置 · 拖曳设置长度/焦距'
      : '滚轮/双指缩放 · 单指拖屏 · 点击平面镜/透镜选中';
    if (this.selectedSimOptics) {
      const t = this.selectedSimOptics.type;
      const name = t === 'sim_mirror' ? '平面镜' : t === 'sim_lens_convex' ? '凸透镜' : '凹透镜';
      hint = `${name} · ${this.selectedSimOptics.length ?? '?'}格${this.selectedSimOptics.uvGrade ? ' · 已镀膜' : ''}`;
    } else if (selEl?.type === 'lens') {
      hint = `透镜 f=${selEl.focal ?? '?'}格${selEl.uvGrade ? ' · 已镀膜' : ' · 可升级镀膜'}`;
    } else if (selEl?.type === 'mirror') {
      hint = `平面镜 ${Math.round(selEl.angle ?? 0)}°${selEl.uvGrade ? ' · 已镀膜' : ' · 可升级镀膜'}`;
    }
    ctx.fillText(hint, 8, vh - 8);
  }

  _drawVisionGrid(ctx, minGx, maxGx, minGy, maxGy, cs, canSee, sim) {
    ctx.lineWidth = (sim ? 0.75 : 1.0) / this.camera.zoom;
    ctx.strokeStyle = sim ? '#e2e8f0' : 'rgba(255,255,255,0.45)';
    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        if (!canSee(gx, gy)) continue;
        const x = gx * cs;
        const y = gy * cs;
        ctx.strokeRect(x, y, cs, cs);
      }
    }
  }

  _drawMediumRegions(ctx, game, minGx, maxGx, minGy, maxGy, cs, canSee) {
    const md = game.mediumDistribution;
    if (!mediumDistributionActive(md)) return;
    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        if (!canSee(gx, gy)) continue;
        const ri = getRegionIndexAtCell(gx, gy, md);
        ctx.fillStyle = MEDIUM_REGION_COLORS[ri % MEDIUM_REGION_COLORS.length];
        ctx.fillRect(gx * cs, gy * cs, cs, cs);
      }
    }
  }

  _drawFogTowerZones(ctx, game, localPlayerIdx, minGx, maxGx, minGy, maxGy, cs, canSee) {
    Object.values(game.cells).forEach((el) => {
      if (el?.type !== 'fog_tower') return;
      const owner = el.owner;
      const isOwn = owner === localPlayerIdx;
      const isAlly = owner != null && game.isAlly(localPlayerIdx, owner);
      if (!isOwn && !isAlly && !canSee(el.x, el.y)) return;
      const r = fogTowerRadius(fogTowerLevel(el));
      const fill = isOwn || isAlly
        ? 'rgba(148,163,184,0.14)'
        : 'rgba(15,23,42,0.28)';
      for (let gy = Math.max(minGy, el.y - r); gy <= Math.min(maxGy, el.y + r); gy++) {
        for (let gx = Math.max(minGx, el.x - r); gx <= Math.min(maxGx, el.x + r); gx++) {
          if (!cellInFogRadius(gx, gy, el.x, el.y, r)) continue;
          if (!isOwn && !isAlly && !canSee(gx, gy)) continue;
          ctx.fillStyle = fill;
          ctx.fillRect(gx * cs, gy * cs, cs, cs);
        }
      }
      if (isOwn || isAlly || canSee(el.x, el.y)) {
        const cx = (el.x + 0.5) * cs;
        const cy = (el.y + 0.5) * cs;
        ctx.beginPath();
        ctx.arc(cx, cy, r * cs, 0, Math.PI * 2);
        ctx.strokeStyle = isOwn || isAlly ? 'rgba(148,163,184,0.35)' : 'rgba(51,65,85,0.45)';
        ctx.lineWidth = 1.2 / this.camera.zoom;
        ctx.setLineDash([5 / this.camera.zoom, 4 / this.camera.zoom]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    });
  }

  _drawSelectedEmptyCell(ctx, cs, gx, gy) {
    const x = gx * cs;
    const y = gy * cs;
    ctx.save();
    ctx.strokeStyle = 'rgba(167,139,250,0.95)';
    ctx.lineWidth = 2.2 / this.camera.zoom;
    ctx.setLineDash([6 / this.camera.zoom, 4 / this.camera.zoom]);
    ctx.strokeRect(x + 1.5, y + 1.5, cs - 3, cs - 3);
    ctx.setLineDash([]);
    ctx.restore();
  }

  _drawClassicAimPreview(path, cs, style = 'classic') {
    if (!path || path.length < 2) return;
    const ctx = this.ctx;
    ctx.save();
    if (style === 'gamma') {
      ctx.strokeStyle = 'rgba(180,180,180,0.32)';
      ctx.lineWidth = 1.0 / this.camera.zoom;
    } else if (style === 'infrared') {
      ctx.strokeStyle = 'rgba(255,130,70,0.88)';
      ctx.lineWidth = 1.35 / this.camera.zoom;
      ctx.shadowColor = 'rgba(255,130,70,0.45)';
      ctx.shadowBlur = 4 / this.camera.zoom;
    } else {
      ctx.strokeStyle = 'rgba(165,243,252,0.32)';
      ctx.lineWidth = 1.1 / this.camera.zoom;
    }
    ctx.lineJoin = 'miter';
    ctx.setLineDash([8 / this.camera.zoom, 5 / this.camera.zoom]);
    ctx.beginPath();
    ctx.moveTo(path[0].x * cs, path[0].y * cs);
    for (let i = 1; i < path.length; i++) {
      ctx.lineTo(path[i].x * cs, path[i].y * cs);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.shadowBlur = 0;
    ctx.restore();
  }

  _drawSimCenterAimPreview(path, cs, bandId = 'visible') {
    if (!path || path.length < 2) return;
    const ctx = this.ctx;
    let color = BANDS[bandId]?.color || '#94a3b8';
    if (bandId === 'visible') color = visibleColor(5);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 1.1 / this.camera.zoom;
    ctx.lineJoin = 'miter';
    ctx.setLineDash([8 / this.camera.zoom, 5 / this.camera.zoom]);
    ctx.beginPath();
    ctx.moveTo(path[0].x * cs, path[0].y * cs);
    for (let i = 1; i < path.length; i++) {
      ctx.lineTo(path[i].x * cs, path[i].y * cs);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  _drawMinimap(ctx, game, localPlayerIdx, vw, vh, forceSeeAll) {
    const gs = game.gridSize;
    const mmSize = Math.min(140, Math.max(96, vw * 0.18));
    const pad = 8;
    const x0 = vw - mmSize - pad;
    const y0 = pad;
    const scale = mmSize / gs;
    const local = game.players[localPlayerIdx];
    const localTeam = local?.teamId;
    const cacheKey = `${localPlayerIdx}|${forceSeeAll}|${Math.floor((game.gameTime ?? 0) * 4)}|${Object.keys(game.cells).length}`;

    if (!this._minimapCache || this._minimapCacheKey !== cacheKey) {
      const off = document.createElement('canvas');
      off.width = mmSize + 8;
      off.height = mmSize + 8;
      const octx = off.getContext('2d');
      const ox = 4;
      const oy = 4;

      const canSee = (gx, gy) => forceSeeAll || game.canSee(localPlayerIdx, gx, gy);

      Object.values(game.cells).forEach((el) => {
        if (!el || el.type === 'wall' || el.type === 'lead') return;
        if (!canSee(el.x, el.y)) return;
        let color = '#64748b';
        const ownerIdx = el.owner;
        if (ownerIdx != null && game.players[ownerIdx]) {
          const isAlly = ownerIdx === localPlayerIdx
            || game.players[ownerIdx].teamId === localTeam;
          color = isAlly ? game.players[ownerIdx].color : '#ef4444';
        } else if (el.type === 'attack_tower') {
          color = '#94a3b8';
        }
        octx.fillStyle = color;
        octx.fillRect(ox + el.x * scale, oy + el.y * scale, Math.max(1.5, scale), Math.max(1.5, scale));
      });

      game.players.forEach((p, i) => {
        if (!p?.alive || !canSee(p.towerX, p.towerY)) return;
        const isAlly = i === localPlayerIdx || p.teamId === localTeam;
        octx.fillStyle = isAlly ? p.color : '#ef4444';
        octx.fillRect(
          ox + p.towerX * scale - 1,
          oy + p.towerY * scale - 1,
          Math.max(3, scale * 1.2),
          Math.max(3, scale * 1.2),
        );
      });

      this._minimapCache = off;
      this._minimapCacheKey = cacheKey;
    }

    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1;
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(x0 - 4, y0 - 4, mmSize + 8, mmSize + 8, 6);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(x0 - 4, y0 - 4, mmSize + 8, mmSize + 8);
      ctx.strokeRect(x0 - 4, y0 - 4, mmSize + 8, mmSize + 8);
    }
    ctx.drawImage(this._minimapCache, x0 - 4, y0 - 4);
    this._minimapBounds = { x0, y0, mmSize, scale, gs };
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('小地图', x0, y0 - 6);
    ctx.restore();
  }

  _drawElement(el, cs, game, localPlayerIdx) {
    const x = el.x * cs;
    const y = el.y * cs;
    const cx = x + cs / 2;
    const cy = y + cs / 2;
    const pad = cs * 0.1;
    const ctx = this.ctx;
    const local = game.players[localPlayerIdx];
    const activeAttackKey = local?.activeTower?.type === 'attack' ? local.activeTower.key : null;
    const elKey = `${el.x},${el.y}`;

    switch (el.type) {
      case 'wall':
        ctx.fillStyle = '#444'; ctx.fillRect(x + pad, y + pad, cs - pad * 2, cs - pad * 2); break;
      case 'lead':
        ctx.fillStyle = '#222'; ctx.fillRect(x + pad, y + pad, cs - pad * 2, cs - pad * 2);
        ctx.strokeStyle = '#555'; ctx.lineWidth = 1 / this.camera.zoom;
        ctx.strokeRect(x + pad, y + pad, cs - pad * 2, cs - pad * 2); break;
      case 'mirror': {
        const isSel = this.selectedOptics?.type === 'mirror'
          && this.selectedOptics.x === el.x && this.selectedOptics.y === el.y;
        const seg = getMirrorSegment(el);
        ctx.strokeStyle = el.uvGrade ? '#fbbf24' : '#c0d8f0';
        ctx.lineWidth = (el.uvGrade ? 4 : 3) / this.camera.zoom;
        ctx.beginPath();
        ctx.moveTo(seg.x1 * cs, seg.y1 * cs);
        ctx.lineTo(seg.x2 * cs, seg.y2 * cs);
        ctx.stroke();
        if (isSel && !el.uvGrade) {
          ctx.strokeStyle = 'rgba(165,243,252,0.7)';
          ctx.lineWidth = 5 / this.camera.zoom;
          ctx.beginPath();
          ctx.moveTo(seg.x1 * cs, seg.y1 * cs);
          ctx.lineTo(seg.x2 * cs, seg.y2 * cs);
          ctx.stroke();
        }
        break;
      }
      case 'lens': {
        const isSel = this.selectedOptics?.type === 'lens'
          && this.selectedOptics.x === el.x && this.selectedOptics.y === el.y;
        ctx.strokeStyle = el.uvGrade ? '#fbbf24' : (isSel ? '#a5f3fc' : '#67e8f9');
        ctx.lineWidth = (el.uvGrade ? 3 : isSel ? 3 : 2) / this.camera.zoom;
        ctx.beginPath();
        ctx.arc(cx, cy, cs * 0.28, 0, Math.PI * 2);
        ctx.stroke();
        if (el.uvGrade) {
          ctx.fillStyle = 'rgba(251,191,36,0.22)';
          ctx.fill();
        } else if (isSel) {
          ctx.fillStyle = 'rgba(103,232,249,0.15)';
          ctx.fill();
        }
        break;
      }
      case 'solar': {
        const isSel = this.selectedSolar?.x === el.x && this.selectedSolar?.y === el.y;
        if (isSel) {
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2 / this.camera.zoom;
          ctx.strokeRect(x + 1, y + 1, cs - 2, cs - 2);
        }
        ctx.fillStyle = '#fbbf2444';
        ctx.fillRect(x + pad, y + pad, cs - pad * 2, cs - pad * 2);
        if (el.owner != null) {
          const owner = game.players[el.owner];
          if (owner) {
            const tag = 'P' + (el.owner + 1);
            const tagW = Math.max(cs * 0.58, cs * 0.22 * tag.length);
            const tagH = cs * 0.26;
            const tagX = cx - tagW / 2;
            const tagY = y + 1;
            ctx.fillStyle = owner.color;
            if (typeof ctx.roundRect === 'function') {
              ctx.beginPath();
              ctx.roundRect(tagX, tagY, tagW, tagH, 3 / this.camera.zoom);
              ctx.fill();
            } else {
              ctx.fillRect(tagX, tagY, tagW, tagH);
            }
            ctx.strokeStyle = 'rgba(255,255,255,0.85)';
            ctx.lineWidth = 1 / this.camera.zoom;
            ctx.stroke();
            ctx.fillStyle = '#fff';
            ctx.font = `bold ${Math.max(9, cs * 0.19)}px sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(tag, cx, tagY + tagH / 2);
          }
        }
        ctx.fillStyle = '#fbbf24';
        ctx.font = `${cs * 0.32}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('☀', cx, cy + cs * 0.06);
        break;
      }
      case 'attack_tower': {
        const owner = el.owner != null ? game.players[el.owner] : null;
        const color = owner?.color ?? '#94a3b8';
        const isActive = activeAttackKey === elKey;
        const slot = this._localAttackSlots?.get(elKey);
        const label = slot != null ? String(slot) : '⚔';
        this._drawTower(el.x, el.y, el.angle || 0, cs, color, label, isActive, true);
        break;
      }
      case 'fog_tower': {
        const owner = el.owner != null ? game.players[el.owner] : null;
        const color = owner?.color ?? '#64748b';
        const isSel = this.selectedFogTower?.x === el.x && this.selectedFogTower?.y === el.y;
        const lv = fogTowerLevel(el);
        const x = el.x * cs;
        const y = el.y * cs;
        const cx = x + cs / 2;
        const cy = y + cs / 2;
        if (isSel) {
          ctx.strokeStyle = '#cbd5e1';
          ctx.lineWidth = 2 / this.camera.zoom;
          ctx.strokeRect(x + 1, y + 1, cs - 2, cs - 2);
        }
        ctx.fillStyle = color + '55';
        ctx.beginPath();
        ctx.arc(cx, cy, cs * 0.32, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isSel ? '#e2e8f0' : color;
        ctx.lineWidth = (isSel ? 2 : 1.5) / this.camera.zoom;
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `bold ${Math.max(8, cs * 0.2)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(lv), cx, cy);
        break;
      }
      case 'beacon':
        this._drawBeacon({ x: el.x, y: el.y, ...game.beacons.find((b) => b.x === el.x && b.y === el.y) }, cs, null, game);
        break;
    }

    if (el.hp != null && el.maxHp && el.type !== 'mirror' && el.type !== 'lens' && el.type !== 'beacon') {
      const ratio = Math.max(0, el.hp / el.maxHp);
      ctx.fillStyle = ratio > 0.5 ? '#3fb950' : '#f85149';
      ctx.fillRect(x + 2, y + cs - 7, (cs - 4) * ratio, 3);
    }
    if (el.type === 'solar') {
      const prog = (this._displayTime % 10) / 10;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x + 2, y + cs - 3, cs - 4, 2);
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(x + 2, y + cs - 3, (cs - 4) * prog, 2);
    }
  }

  _drawBeacon(b, cs, owner, game) {
    const cx = b.x * cs + cs / 2;
    const cy = b.y * cs + cs / 2;
    const color = owner?.color || '#a855f7';
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = 1.5 / this.camera.zoom;
    this.ctx.beginPath();
    this.ctx.arc(cx, cy, cs * 0.35, 0, Math.PI * 2);
    this.ctx.stroke();
    this.ctx.fillStyle = color + '44';
    this.ctx.beginPath();
    this.ctx.moveTo(cx, cy - cs * 0.28);
    this.ctx.lineTo(cx + cs * 0.2, cy);
    this.ctx.lineTo(cx, cy + cs * 0.28);
    this.ctx.lineTo(cx - cs * 0.2, cy);
    this.ctx.closePath();
    this.ctx.fill();

    const threshold = b.owner == null
      ? (b.activationThreshold ?? 10)
      : (b.lastCaptureEnergy ?? b.charge ?? b.activationThreshold ?? 10);
    this.ctx.fillStyle = 'rgba(255,255,255,0.92)';
    this.ctx.font = `bold ${Math.max(9, cs * 0.22)}px sans-serif`;
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'bottom';
    this.ctx.fillText(`${Math.round(threshold)}J`, cx, cy - cs * 0.42);
  }

  _drawFocusCircle(ctx, cs, gx, gy, focal, selected) {
    const lx = (gx + 0.5) * cs;
    const ly = (gy + 0.5) * cs;
    const focusR = focal * cs;
    ctx.beginPath();
    ctx.arc(lx, ly, focusR, 0, Math.PI * 2);
    ctx.fillStyle = selected ? 'rgba(103, 232, 249, 0.12)' : 'rgba(103, 232, 249, 0.06)';
    ctx.fill();
    ctx.strokeStyle = selected ? '#67e8f9' : 'rgba(103, 232, 249, 0.5)';
    ctx.lineWidth = (selected ? 2.5 : 1.5) / this.camera.zoom;
    ctx.setLineDash([6 / this.camera.zoom, 4 / this.camera.zoom]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#67e8f9';
    ctx.beginPath();
    ctx.arc(lx, ly, 3 / this.camera.zoom, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawTower(gx, gy, angle, cs, color, label, active, showPointer = true) {
    const cx = gx * cs + cs / 2;
    const cy = gy * cs + cs / 2;
    const ctx = this.ctx;
    ctx.fillStyle = color + (active ? 'aa' : '55');
    ctx.strokeStyle = color;
    ctx.lineWidth = (active ? 3 : 2) / this.camera.zoom;
    ctx.beginPath(); ctx.arc(cx, cy, cs * 0.32, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (showPointer) {
      const rad = angle * Math.PI / 180;
      ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(rad) * cs * 0.4, cy + Math.sin(rad) * cs * 0.4);
      ctx.stroke();
    }
    ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(10, cs * 0.22)}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy);
  }

  _drawRay(ray, cs) {
    if (ray.simulation && ray.beamPolygon?.length && ray.bandId !== 'gamma') {
      this._drawSimulationBeam(ray, cs);
      return;
    }
    if (!ray.path?.length) return;
    const band = BANDS[ray.bandId];
    const ctx = this.ctx;
    const w = (band?.width ?? 2) / this.camera.zoom;
    const pulse = band?.pulse ? (1 + Math.sin(this.pulsePhase * 3) * 0.3) : 1;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawPath = () => {
      ray.path.forEach((pt, i) => {
        const px = pt.x * cs, py = pt.y * cs;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
    };

    if (ray.bandId === 'ultraviolet') {
      ctx.lineWidth = w * pulse;
      for (let i = 1; i < ray.path.length; i++) {
        const a = ray.path[i - 1], b = ray.path[i];
        const grad = ctx.createLinearGradient(a.x * cs, a.y * cs, b.x * cs, b.y * cs);
        grad.addColorStop(0, band.colorLeft);
        grad.addColorStop(1, band.colorRight);
        ctx.strokeStyle = grad;
        ctx.beginPath();
        ctx.moveTo(a.x * cs, a.y * cs);
        ctx.lineTo(b.x * cs, b.y * cs);
        ctx.stroke();
      }
    } else if (ray.bandId === 'visible') {
      for (let i = 1; i < ray.path.length; i++) {
        const a = ray.path[i - 1];
        const b = ray.path[i];
        const crit = !!(a.crit || b.crit);
        ctx.lineWidth = crit ? w * 1.5 : w;
        ctx.strokeStyle = visibleColor(ray.energy || 5, crit);
        if (crit) {
          ctx.shadowColor = visibleColor(ray.energy || 5, true);
          ctx.shadowBlur = 12 / this.camera.zoom;
        }
        ctx.beginPath();
        ctx.moveTo(a.x * cs, a.y * cs);
        ctx.lineTo(b.x * cs, b.y * cs);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    } else if (ray.bandId === 'gamma') {
      ctx.lineWidth = w * pulse;
      const stroke = this._physicsSim ? '#0f172a' : '#fff';
      ctx.strokeStyle = stroke;
      ctx.shadowColor = this._physicsSim ? 'rgba(15, 23, 42, 0.45)' : '#fff';
      ctx.shadowBlur = 10 / this.camera.zoom;
      ctx.beginPath(); drawPath(); ctx.stroke();
      ctx.shadowBlur = 0;
    } else if (ray.bandId === 'sound') {
      ctx.lineWidth = w;
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 0.92;
      ctx.beginPath(); drawPath(); ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (ray.bandId === 'radio') {
      ctx.lineWidth = w;
      ctx.strokeStyle = band.color;
      ctx.globalAlpha = 0.95;
      ctx.beginPath(); drawPath(); ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (ray.bandId === 'infrared') {
      ctx.lineWidth = w;
      ctx.strokeStyle = band.color;
      ctx.globalAlpha = 0.85;
      ctx.beginPath(); drawPath(); ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      ctx.lineWidth = w;
      ctx.strokeStyle = band?.color || '#fff';
      ctx.beginPath(); drawPath(); ctx.stroke();
    }
  }

  _drawSoundWave(wave, cs, gameTime = 0) {
    const pts = soundWavePolyline(wave, gameTime * SOUND_WAVE_PHASE_SPEED);
    if (pts.length < 2) return;
    const ctx = this.ctx;
    const band = BANDS.sound;
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = (band?.width ?? 2.2) / this.camera.zoom;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.9;
    ctx.shadowColor = 'rgba(255,255,255,0.55)';
    ctx.shadowBlur = 6 / this.camera.zoom;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const px = p.x * cs;
      const py = p.y * cs;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  }

  _drawSimulationBeam(ray, cs) {
    const band = BANDS[ray.bandId];
    const ctx = this.ctx;
    const poly = ray.beamPolygon;
    if (!poly?.length) return;

    const att = ray.avgAttenuation ?? 1;
    const fillAlpha = Math.max(0.22, Math.min(0.62, att * 0.5));
    const edgeAlpha = Math.min(0.85, fillAlpha + 0.25);

    ctx.save();
    ctx.beginPath();
    poly.forEach((p, i) => {
      const px = p.x * cs;
      const py = p.y * cs;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();

    let fillStyle = band?.color || '#64748b';
    if (ray.bandId === 'visible') fillStyle = visibleColor(ray.energy || 5);
    else if (ray.bandId === 'ultraviolet') fillStyle = band.colorLeft || '#8b5cf6';

    ctx.fillStyle = fillStyle;
    ctx.globalAlpha = fillAlpha;
    ctx.fill();
    ctx.globalAlpha = edgeAlpha;
    ctx.strokeStyle = fillStyle;
    ctx.lineWidth = 2 / this.camera.zoom;
    ctx.stroke();
    ctx.restore();
  }

  _drawBeamAimPreview(preview, cs) {
    const ctx = this.ctx;
    const bandId = preview.bandId || 'visible';
    const energy = preview.energy || 5;
    let color = BANDS[bandId]?.color || '#94a3b8';
    if (bandId === 'visible') color = visibleColor(energy);

    ctx.save();

    const poly = preview.beamPolygon;
    if (poly?.length >= 3) {
      ctx.beginPath();
      poly.forEach((p, i) => {
        const px = p.x * cs;
        const py = p.y * cs;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.05;
      ctx.fill();
      ctx.globalAlpha = 0.14;
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.75 / this.camera.zoom;
      ctx.stroke();
    } else {
      const centerDeg = preview.center ?? 0;
      const spreadDeg = preview.spread ?? 15;
      const len = Math.min(this.gridSize * 0.45, 18);
      const cx = (preview.originX ?? 0) * cs;
      const cy = (preview.originY ?? 0) * cs;
      const half = spreadDeg / 2;
      const upper = (centerDeg - half) * Math.PI / 180;
      const lower = (centerDeg + half) * Math.PI / 180;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(upper) * len * cs, cy + Math.sin(upper) * len * cs);
      ctx.arc(cx, cy, len * cs, upper, lower, false);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.05;
      ctx.fill();
      ctx.globalAlpha = 0.14;
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.75 / this.camera.zoom;
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawSimOptic(el, cs, game) {
    const ctx = this.ctx;
    const x1 = el.x1 * cs;
    const y1 = el.y1 * cs;
    const x2 = el.x2 * cs;
    const y2 = el.y2 * cs;
    const sel = this.selectedSimOptics?.id === el.id;
    const isMirror = el.type === 'sim_mirror';
    const color = el.uvGrade ? '#b45309' : (isMirror ? '#1e293b' : '#0369a1');
    ctx.strokeStyle = color;
    ctx.lineWidth = (sel ? 3 : 2) / this.camera.zoom;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const ax = x2 - x1;
    const ay = y2 - y1;
    const al = Math.hypot(ax, ay) || 1;
    const nx = -ay / al;
    const ny = ax / al;

    if (el.uvGrade) {
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = (sel ? 4 : 3) / this.camera.zoom;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    if (!isMirror) {
      const tx = ax / al;
      const ty = ay / al;
      // 凸透镜：轴线朝外；凹透镜：轴线朝内（物理符号画法）
      const outward = el.type === 'sim_lens_convex';
      const arrowLen = Math.min(cs * 0.28, al * 0.22);
      ctx.fillStyle = el.uvGrade ? '#d97706' : color;
      this._drawLensEndArrow(ctx, x1, y1, outward ? -tx : tx, outward ? -ty : ty, arrowLen);
      this._drawLensEndArrow(ctx, x2, y2, outward ? tx : -tx, outward ? ty : -ty, arrowLen);
    }

    if (game.simulationSettings?.showNormals) {
      ctx.setLineDash([4 / this.camera.zoom, 3 / this.camera.zoom]);
      ctx.strokeStyle = 'rgba(100,116,139,0.55)';
      ctx.lineWidth = 1 / this.camera.zoom;
      ctx.beginPath();
      ctx.moveTo(mx - nx * cs * 0.45, my - ny * cs * 0.45);
      ctx.lineTo(mx + nx * cs * 0.45, my + ny * cs * 0.45);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (game.simulationSettings?.showFoci !== false && el.focal && el.type !== 'sim_mirror') {
      getFocalPoints(el).forEach((fp) => this._drawSimFocalPoint(ctx, cs, fp));
    }
  }

  _drawLensEndArrow(ctx, px, py, dx, dy, size) {
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const wing = 0.42;
    ctx.beginPath();
    ctx.moveTo(px + dx * size, py + dy * size);
    ctx.lineTo(px - dx * size * 0.15 + (-dy) * size * wing, py - dy * size * 0.15 + dx * size * wing);
    ctx.lineTo(px - dx * size * 0.15 + dy * size * wing, py - dy * size * 0.15 + (-dx) * size * wing);
    ctx.closePath();
    ctx.fill();
  }

  _drawSimFocalPoint(ctx, cs, fp) {
    const fx = fp.x * cs;
    const fy = fp.y * cs;
    ctx.fillStyle = '#0891b2';
    ctx.beginPath();
    ctx.arc(fx, fy, 3 / this.camera.zoom, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `${Math.max(9, 10 / this.camera.zoom)}px sans-serif`;
    ctx.fillText(fp.label || 'F', fx + 5 / this.camera.zoom, fy - 5 / this.camera.zoom);
  }

  _drawSimBuildPreview(preview, cs) {
    if (!preview || preview.x1 == null) return;
    const ctx = this.ctx;
    const z = this.camera.zoom;
    const x1 = preview.x1 * cs;
    const y1 = preview.y1 * cs;
    const x2 = (preview.x2 ?? preview.x1) * cs;
    const y2 = (preview.y2 ?? preview.y1) * cs;
    ctx.save();
    ctx.strokeStyle = 'rgba(59,130,246,0.85)';
    ctx.lineWidth = 2 / z;
    ctx.setLineDash([5 / z, 4 / z]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (preview.focalPt && preview.x2 != null) {
      const fx = preview.focalPt.x * cs;
      const fy = preview.focalPt.y * cs;
      const mx = (preview.x1 + preview.x2) / 2 * cs;
      const my = (preview.y1 + preview.y2) / 2 * cs;
      const focal = computeFocalFromDrag(
        preview.x1, preview.y1, preview.x2, preview.y2,
        preview.focalPt.x, preview.focalPt.y,
      );
      ctx.strokeStyle = 'rgba(8,145,178,0.7)';
      ctx.lineWidth = 1.5 / z;
      ctx.setLineDash([4 / z, 3 / z]);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(mx, my);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#0891b2';
      ctx.beginPath();
      ctx.arc(fx, fy, 4 / z, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `${Math.max(9, 11 / z)}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`f=${focal}`, fx + 6 / z, fy - 4 / z);
    }
    ctx.restore();
  }
}
