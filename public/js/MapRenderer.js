/**
 * MapRenderer.js — 相机锁定控制塔、战争迷雾、光束渲染
 */
import { BANDS, CLASSIC_RULES, visibleColor, normalizeAngle } from './constants.js';
import { fogTowerLevel, fogTowerRadius, cellInFogRadius } from './fogTowerUtils.js';
import {
  getRegionIndexAtCell, mediumDistributionActive, MEDIUM_REGION_COLORS,
} from './mediumOptics.js';
import { getMirrorSegment } from './mirrorUtils.js';
import { soundWavePolyline, SOUND_WAVE_PHASE_SPEED } from './soundWave.js';
import { computeFocalFromDrag, getFocalPoints } from './simulationOptics.js';

const PALETTES = {
  lab: {
    paper: '#ffffff', outside: '#f4f6f8', ink: '#161d26', note: '#465563', grid: '#dce5ec',
    guide: '#bfceda', border: '#778693', fog: '#c7d0d9', memory: '#e7edf2', lead: '#aeb3b9',
    wall: '#dbe0e6', ray: '#164ed0', warm: '#a23e0b', radio: '#057365', alert: '#b22423',
    shade: 'rgba(22,78,208,.09)', font: 'Consolas, monospace',
  },
  book: {
    paper: '#fbf6e8', outside: '#eae3d3', ink: '#27221e', note: '#625945', grid: '#d2cbbb',
    guide: '#bbb4a5', border: '#898275', fog: '#c9c1b1', memory: '#e9e2ce', lead: '#fbf6e8',
    wall: '#ddd2b7', ray: '#b22f22', warm: '#a05210', radio: '#1b675d', alert: '#a12e25',
    shade: 'rgba(178,47,34,.08)', font: '"Times New Roman", "SimSun", serif',
  },
  chalk: {
    paper: '#183f34', outside: '#11322a', ink: '#f4f3e8', note: '#ccdfd2', grid: '#376052',
    guide: '#49705e', border: '#91aa97', fog: '#0d291f', memory: '#14362b', lead: '#183f34',
    wall: '#3e6153', ray: '#ffe183', warm: '#ffbd7e', radio: '#a4e6df', alert: '#ffac96',
    shade: 'rgba(255,225,131,.11)', font: '"Segoe Print", "KaiTi", cursive',
  },
};

function themeName() {
  const id = globalThis.document?.documentElement?.dataset?.theme;
  return id === 'book' || id === 'chalk' ? id : 'lab';
}

export class MapRenderer {
  constructor(canvas, wrapEl, { fitBoard = false } = {}) {
    this.canvas = canvas;
    this.fitBoard = fitBoard;
    this.showAimPreview = true;
    this.showNormals = true;
    this.theme = themeName();
    this.ink = PALETTES[this.theme];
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
    this._impactLabels = new Map();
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

  fitToBoard() {
    this._resizeViewport();
    if (this._fitZoom) this.userZoom = this._fitZoom;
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
    if (this._onWindowResize) window.removeEventListener('resize', this._onWindowResize);
    this._onWindowResize = null;
  }

  _measureWrap() {
    if (!this.wrapEl) return { w: 1, h: 1 };
    const rect = this.wrapEl.getBoundingClientRect();
    let w = Math.round(rect.width);
    let h = Math.round(rect.height);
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
    if (this.fitBoard && w > 1 && h > 1) {
      const ratio = this._fitZoom ? this.userZoom / this._fitZoom : 1;
      const fit = Math.min(w, h) * 0.84 / (this.gridSize * this.cellSize);
      this._fitZoom = Math.max(this.userZoomMin, Math.min(this.userZoomMax, fit));
      this.userZoom = Math.max(this.userZoomMin, Math.min(this.userZoomMax, ratio * this._fitZoom));
    }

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
    if (this._lastGame !== game) {
      this._lastGame = game;
      this._impactLabels.clear();
      this._minimapCacheKey = '';
      this._smoothAngles = {};
    }
    const forceSeeAll = !!opts.forceSeeAll;
    this._displayTime = displayTime;
    this._resizeViewport();
    this._updateCamera(game, localPlayerIdx);

    const ctx = this.ctx;
    const cs = this.cellSize;
    const gs = game.gridSize;
    const { w: vw, h: vh } = this._viewSize();

    const compact = (globalThis.window?.innerWidth ?? vw) <= 768 || (globalThis.window?.innerHeight ?? vh) <= 500;
    const theme = themeName();
    if (theme !== this.theme) {
      this.theme = theme;
      this.ink = PALETTES[theme];
      this._minimapCacheKey = '';
    }
    const zoom = this.camera.zoom;
    const halfW = vw / zoom / 2;
    const halfH = vh / zoom / 2;
    const minGx = Math.max(0, Math.floor((this.camera.x - halfW) / cs) - 1);
    const maxGx = Math.min(gs - 1, Math.ceil((this.camera.x + halfW) / cs) + 1);
    const minGy = Math.max(0, Math.floor((this.camera.y - halfH) / cs) - 1);
    const maxGy = Math.min(gs - 1, Math.ceil((this.camera.y + halfH) / cs) + 1);
    const stride = Math.max(0, maxGx - minGx + 1);
    const viewCells = stride * Math.max(0, maxGy - minGy + 1);
    if (!this._visionCache || this._visionCache.length < viewCells) {
      this._visionCache = new Uint8Array(viewCells);
    }
    const seeCache = this._visionCache;
    seeCache.fill(0, 0, viewCells);
    const canSee = (gx, gy) => {
      if (forceSeeAll) return true;
      if (gx < minGx || gx > maxGx || gy < minGy || gy > maxGy) {
        return game.canSee(localPlayerIdx, gx, gy);
      }
      const k = (gy - minGy) * stride + gx - minGx;
      if (!seeCache[k]) seeCache[k] = game.canSee(localPlayerIdx, gx, gy) ? 2 : 1;
      return seeCache[k] === 2;
    };

    const sim = game.isSimulation?.();
    this._localAttackSlots = new Map(
      (game.getOwnedAttackTowers?.(localPlayerIdx) || []).map((t) => [t.key, t.slot]),
    );

    const size = gs * cs;
    ctx.fillStyle = this.fitBoard ? this.ink.paper : this.ink.outside;
    ctx.fillRect(0, 0, vw, vh);
    ctx.save();
    ctx.translate(vw / 2, vh / 2);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    ctx.translate(-this.camera.x, -this.camera.y);

    const local = game.players[localPlayerIdx];
    const pos = local?.alive ? game.getActiveTowerPos(localPlayerIdx) : null;
    const explored = (x, y) => game.isExplored?.(localPlayerIdx, x, y);
    const visible = this._drawVisionGrid(ctx, minGx, maxGx, minGy, maxGy, cs, canSee, explored);
    ctx.save();
    ctx.clip(visible);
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
    }
    if (this.fitBoard) {
      const shot = game.activeRays?.find((ray) => ray.path?.length > 1);
      this._diagramPath = shot?.path ?? (this.showAimPreview && local?.alive ? this.classicAimPreview : null);
      if (this._diagramPath?.length > 1) this._traceDiagram(this._diagramPath, cs, game, !!shot);
    }
    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        if (!canSee(gx, gy)) continue;
        const el = game.cells[`${gx},${gy}`];
        if (el) this._drawElement(el, cs, game, localPlayerIdx, minGy);
      }
    }

    game.beacons.forEach(b => {
      if (canSee(b.x, b.y)) this._drawBeacon(b, cs, game.players[b.owner], game);
    });

    game.players.forEach((p, i) => {
      if (!p?.alive) return;
      if (!canSee(p.towerX, p.towerY)) return;
      const isControlled = i === localPlayerIdx;
      const active = isControlled && p.activeTower?.type !== 'attack';
      const angle = isControlled ? p.angle : this._smoothAngle(`remote-main-${i}`, p.angle);
      this._drawTower(p.towerX, p.towerY, p.gammaCharge?.angle ?? angle, cs, p.color, 'P' + (i + 1), active, true);
      if (p.gammaCharge) {
        this._drawCharge(p.towerX, p.towerY, cs, p.gammaCharge.until, true);
      }
    });

    if (pos && !forceSeeAll && !this.fitBoard) {
      const cx = (pos.x + 0.5) * cs;
      const cy = (pos.y + 0.5) * cs;
      const r = game.visibilityRange * cs;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = this.ink.guide;
      ctx.lineWidth = 1 / zoom;
      ctx.setLineDash([4 / zoom, 5 / zoom]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    this.pulsePhase = displayTime * 4;

    if (!this.fitBoard) (game.activeRays || []).forEach((ray) => this._drawRay(ray, cs));
    (game.activeSoundWaves || []).forEach((wave) => {
      if (wave.active) this._drawSoundWave(wave, cs, displayTime);
    });

    if (sim && this.beamAimPreview && local?.alive && this.classicAimPreviewStyle !== 'gamma') {
      this._drawBeamAimPreview(this.beamAimPreview, cs);
    }

    if (!this.fitBoard && this.showClassicAimPreview && this.classicAimPreview?.length > 1 && local?.alive) {
      this._drawClassicAimPreview(this.classicAimPreview, cs, this.classicAimPreviewStyle);
    }

    ctx.restore();
    this._drawImpacts(game.activeRays, cs, canSee);
    this._drawBoardFrame(ctx, size, cs, 1 / zoom);
    if (sim && this.simBuildPreview) this._drawSimBuildPreview(this.simBuildPreview, cs);

    if (this.selectedOptics && !canSee(this.selectedOptics.x, this.selectedOptics.y)) {
      this.selectedOptics = null;
    }
    if (sim && this.selectedSimOptics && game.simulationSettings?.showFoci !== false) {
      getFocalPoints(this.selectedSimOptics).forEach((fp) => {
        this._drawSimFocalPoint(ctx, cs, fp);
      });
    } else if (!sim && this.selectedOptics?.type === 'lens') {
      const el = game.cells[`${this.selectedOptics.x},${this.selectedOptics.y}`];
      if (el?.type === 'lens') {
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

    if (!this.fitBoard && !sim && game.isClassic?.()) {
      this._drawMinimap(ctx, game, localPlayerIdx, vw, vh, forceSeeAll, compact);
    } else {
      this._minimapBounds = null;
    }

    if (this.theme === 'chalk' && !this.fitBoard) this._drawGrain(ctx, vw, vh);
    if (compact || this.fitBoard) return;
    ctx.fillStyle = this.ink.note;
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`缩放 ${Math.round(this.userZoom * 100)}%`, vw - 282, vh - 11);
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
    ctx.fillText(hint, 12, vh - 11, Math.max(80, vw - 282));
  }

  // One fixed tile, not a fresh random image on each frame.
  _drawGrain(ctx, w, h) {
    if (!this._grain && globalThis.document?.createElement && ctx.createPattern) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 160;
      const ink = tile.getContext('2d');
      if (!ink.createImageData) return;
      const image = ink.createImageData(160, 160);
      let seed = 144;
      for (let n = 0; n < image.data.length; n += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const value = seed & 0x1000000 ? 255 : 0;
        image.data[n] = image.data[n + 1] = image.data[n + 2] = value;
        image.data[n + 3] = seed >>> 28;
      }
      ink.putImageData(image, 0, 0);
      this._grain = ctx.createPattern(tile, 'repeat');
    }
    if (!this._grain) return;
    ctx.save();
    ctx.globalAlpha = 0.62;
    ctx.fillStyle = this._grain;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  _drawBoardFrame(ctx, size, cs, px) {
    ctx.save();
    ctx.strokeStyle = this.ink.border;
    ctx.lineWidth = px;
    ctx.strokeRect(0, 0, size, size);
    if (this.fitBoard && this.theme === 'lab' && cs / px > 12) {
      const fontSize = Math.min(16, Math.max(10, cs / px * 0.30));
      ctx.fillStyle = this.ink.ink;
      ctx.strokeStyle = this.ink.note;
      ctx.font = `${fontSize * px}px ${this.ink.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.beginPath();
      for (let i = 0; i < this.gridSize; i++) {
        const c = (i + 0.5) * cs;
        ctx.moveTo(c, 0);
        ctx.lineTo(c, -px * 5);
        ctx.fillText(String(i), c, -px * (8 + fontSize * 0.5));
        ctx.moveTo(0, c);
        ctx.lineTo(-px * 5, c);
        ctx.fillText(String(i), -px * (8 + fontSize * 0.55), c);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawVisionGrid(ctx, minGx, maxGx, minGy, maxGy, cs, canSee, explored) {
    const visible = new Path2D();
    if (maxGx < minGx || maxGy < minGy) return visible;
    const px = 1 / this.camera.zoom;
    const x0 = minGx * cs, y0 = minGy * cs;
    const x1 = (maxGx + 1) * cs, y1 = (maxGy + 1) * cs;
    const memory = new Path2D();
    let hasMemory = false;
    // Merge adjacent cells into runs so one clip masks terrain, units and live beams.
    for (let gy = minGy; gy <= maxGy; gy++) {
      let start = minGx;
      let run = null;
      for (let gx = minGx; gx <= maxGx + 1; gx++) {
        const next = gx > maxGx ? null : canSee(gx, gy) ? visible : explored(gx, gy) ? memory : null;
        if (run === next) continue;
        if (run === memory) hasMemory = true;
        if (run) run.rect(start * cs, gy * cs, (gx - start) * cs, cs);
        start = gx;
        run = next;
      }
    }

    ctx.fillStyle = this.ink.fog;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    const minor = new Path2D(), major = new Path2D();
    for (let gx = minGx; gx <= maxGx + 1; gx++) {
      const line = gx % 5 ? minor : major;
      line.moveTo(gx * cs, y0);
      line.lineTo(gx * cs, y1);
    }
    for (let gy = minGy; gy <= maxGy + 1; gy++) {
      const line = gy % 5 ? minor : major;
      line.moveTo(x0, gy * cs);
      line.lineTo(x1, gy * cs);
    }
    ctx.lineWidth = px;
    ctx.strokeStyle = this.ink.guide;
    ctx.stroke(major);
    if (hasMemory) {
      ctx.save();
      ctx.clip(memory);
      ctx.fillStyle = this.ink.memory;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeStyle = this.ink.guide;
      ctx.stroke(minor);
      ctx.stroke(major);
      ctx.restore();
    }
    ctx.save();
    ctx.clip(visible);
    ctx.fillStyle = this.ink.paper;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    if (cs > 5 * px) {
      ctx.strokeStyle = this.ink.grid;
      ctx.stroke(minor);
    }
    ctx.strokeStyle = this.fitBoard ? this.ink.grid : this.ink.guide;
    ctx.stroke(major);
    ctx.restore();
    return visible;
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
        ? this.ink.shade
        : 'rgba(142,75,52,0.18)';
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
        ctx.strokeStyle = isOwn || isAlly ? this.ink.radio : this.ink.alert;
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
    ctx.fillStyle = this.ink.shade;
    ctx.fillRect(x, y, cs, cs);
    ctx.strokeStyle = this.ink.ray;
    ctx.lineWidth = 2.2 / this.camera.zoom;
    ctx.setLineDash([6 / this.camera.zoom, 4 / this.camera.zoom]);
    ctx.strokeRect(x + 1.5, y + 1.5, cs - 3, cs - 3);
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Render challenge optics from the actual cast. Never write the extended
  // drawing endpoint (cell boundary to target centre) back to the game.
  _traceDiagram(path, cs, game, fired) {
    const ctx = this.ctx;
    const px = 1 / this.camera.zoom;
    const target = game.players[1];
    const width = Math.max(1.7 * px, Math.min(3.5 * px, cs * 0.063));
    ctx.save();
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.fillStyle = ctx.strokeStyle = this.ink.ray;
    ctx.lineWidth = fired ? width * 1.5 : width;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      if (length < 1e-6) continue;
      let bx = b.x, by = b.y;
      if (i === path.length - 1 && target && Math.floor(bx) === target.towerX && Math.floor(by) === target.towerY) {
        const tx = target.towerX + 0.5 - bx, ty = target.towerY + 0.5 - by;
        if (Math.abs(tx * dy - ty * dx) < 1e-5 * length && tx * dx + ty * dy > 0) {
          bx += tx;
          by += ty;
        }
      }
      ctx.beginPath();
      ctx.moveTo(a.x * cs, a.y * cs);
      ctx.lineTo(bx * cs, by * cs);
      ctx.stroke();
      if (length > 1 && cs > 11 * px) {
        this._drawLensEndArrow(ctx, (a.x + bx) * cs / 2, (a.y + by) * cs / 2, dx, dy, Math.min(cs * 0.25, 14 * px));
      }
    }
    ctx.restore();
  }

  _drawIncidence(ctx, cs, px, segment, a, b) {
    const { nx, ny } = segment;
    const x = b.x * cs, y = b.y * cs;
    // Orient this two-sided mirror's normal towards the incident half-plane.
    const sign = a && (a.x - b.x) * nx + (a.y - b.y) * ny < 0 ? -1 : 1;
    const normal = Math.atan2(sign * ny, sign * nx);
    const delta = a ? Math.atan2(a.y - b.y, a.x - b.x) - normal : 0;
    const angle = Math.atan2(Math.sin(delta), Math.cos(delta));
    const arm = cs * 0.68;
    ctx.save();
    ctx.strokeStyle = this.ink.note;
    ctx.lineWidth = 1.15 * px;
    ctx.setLineDash([4 * px, 4 * px]);
    ctx.beginPath();
    ctx.moveTo(x - nx * arm, y - ny * arm);
    ctx.lineTo(x + nx * arm, y + ny * arm);
    ctx.stroke();
    if (cs > 23 * px && Math.abs(angle) > 0.045) {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y, cs * 0.39, normal - angle, normal + angle, angle < 0);
      ctx.stroke();
      const font = Math.min(16 * px, Math.max(10 * px, cs * 0.30));
      ctx.font = `${font}px ${this.ink.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = this.ink.note;
      const half = Math.abs(Math.cos(normal + angle / 2)) >= Math.abs(Math.cos(normal - angle / 2))
        ? angle / 2 : -angle / 2;
      const labelAngle = normal + half;
      ctx.fillText(Math.round(Math.abs(angle) * 180 / Math.PI) + '°',
        x + cs * 0.74 * Math.cos(labelAngle), y + cs * 0.74 * Math.sin(labelAngle));
    }
    ctx.restore();
  }

  _drawClassicAimPreview(path, cs, style = 'classic') {
    if (!path || path.length < 2) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = style === 'gamma' ? this.ink.ink : style === 'infrared' ? this.ink.warm : this.ink.ray;
    ctx.lineWidth = 1.45 / this.camera.zoom;
    ctx.setLineDash([8 / this.camera.zoom, 5 / this.camera.zoom]);
    ctx.beginPath();
    ctx.moveTo(path[0].x * cs, path[0].y * cs);
    for (let i = 1; i < path.length; i++) {
      ctx.lineTo(path[i].x * cs, path[i].y * cs);
    }
    ctx.stroke();
    ctx.restore();
  }

  _beamColor(bandId, energy) {
    if (bandId === 'visible') return visibleColor(energy || 5);
    if (bandId === 'radio') return this.ink.radio;
    if (bandId === 'infrared') return this.ink.warm;
    if (bandId === 'ultraviolet') return BANDS.ultraviolet.colorLeft;
    return this.ink.ink;
  }

  _drawSimCenterAimPreview(path, cs, bandId = 'visible') {
    if (!path || path.length < 2) return;
    const ctx = this.ctx;
    const color = this._beamColor(bandId, 5);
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

  _drawMinimap(ctx, game, localPlayerIdx, vw, vh, forceSeeAll, compact) {
    const gs = game.gridSize;
    const mmSize = Math.round(compact
      ? Math.max(50, Math.min(84, vw * 0.2, vh * 0.28))
      : Math.min(138, Math.max(92, vw * 0.14)));
    const pad = 12;
    const x0 = compact ? pad : vw - mmSize - pad;
    const y0 = pad;
    const scale = mmSize / gs;
    const local = game.players[localPlayerIdx];
    const localTeam = local?.teamId;
    const cacheKey = `${mmSize}|${gs}|${localPlayerIdx}|${forceSeeAll}|${Math.floor((game.gameTime ?? 0) * 4)}`;
    if (this._minimapCacheKey !== cacheKey) {
      const off = this._minimapCache ?? document.createElement('canvas');
      if (off.width !== mmSize + 8) off.width = off.height = mmSize + 8;
      const octx = off.getContext('2d');
      const ox = 4;
      const oy = 4;
      octx.clearRect(0, 0, off.width, off.height);
      const canSee = (gx, gy) => forceSeeAll || game.canSee(localPlayerIdx, gx, gy);
      octx.fillStyle = this.ink.grid;
      for (let i = 1; i < 4; i++) {
        const xy = 4 + Math.round(mmSize * i / 4);
        octx.fillRect(xy, 4, 1, mmSize);
        octx.fillRect(4, xy, mmSize, 1);
      }

      Object.values(game.cells).forEach((el) => {
        if (!el) return;
        if (!canSee(el.x, el.y)) return;
        let color = el.type === 'beacon' ? this.ink.warm : this.ink.note;
        const ownerIdx = el.owner;
        if (ownerIdx != null && game.players[ownerIdx]) {
          const isAlly = ownerIdx === localPlayerIdx
            || game.players[ownerIdx].teamId === localTeam;
          color = isAlly ? game.players[ownerIdx].color : this.ink.alert;
        } else if (el.type === 'attack_tower') {
          color = this.ink.border;
        }
        octx.fillStyle = color;
        octx.fillRect(ox + el.x * scale, oy + el.y * scale, Math.max(1.5, scale), Math.max(1.5, scale));
      });

      game.players.forEach((p, i) => {
        if (!p?.alive || !canSee(p.towerX, p.towerY)) return;
        const isAlly = i === localPlayerIdx || p.teamId === localTeam;
        const cx = ox + (p.towerX + 0.5) * scale;
        const cy = oy + (p.towerY + 0.5) * scale;
        octx.fillStyle = isAlly ? p.color : this.ink.alert;
        octx.strokeStyle = i === localPlayerIdx ? this.ink.ink : this.ink.paper;
        octx.beginPath();
        octx.arc(cx, cy, Math.max(2.5, scale * 0.7), 0, Math.PI * 2);
        octx.fill();
        octx.stroke();
      });

      this._minimapCache = off;
      this._minimapCacheKey = cacheKey;
    }

    ctx.save();
    ctx.fillStyle = this.ink.paper;
    ctx.strokeStyle = this.ink.border;
    ctx.lineWidth = 1;
    ctx.fillRect(x0 - 4, y0 - 4, mmSize + 8, mmSize + 8);
    ctx.strokeRect(x0 - 4, y0 - 4, mmSize + 8, mmSize + 8);
    const ratio = scale / this.cellSize;
    const width = vw * ratio / this.camera.zoom;
    const height = vh * ratio / this.camera.zoom;
    const sx = x0 + this.camera.x * ratio - width / 2;
    const sy = y0 + this.camera.y * ratio - height / 2;
    ctx.beginPath();
    ctx.rect(x0, y0, mmSize, mmSize);
    ctx.clip();
    ctx.fillStyle = this.ink.shade;
    ctx.fillRect(sx, sy, width, height);
    ctx.strokeStyle = this.ink.ray;
    ctx.strokeRect(sx, sy, width, height);
    ctx.drawImage(this._minimapCache, x0 - 4, y0 - 4);
    this._minimapBounds = { x0, y0, mmSize, scale, gs };
    ctx.restore();
  }

  _drawPlate(ctx, x, y, width, height, px, lead) {
    ctx.fillStyle = lead ? this.ink.lead : this.ink.wall;
    ctx.fillRect(x, y, width, height);
    ctx.strokeStyle = lead ? this.ink.ink : this.ink.border;
    ctx.lineWidth = px;
    if (lead && this.theme !== 'lab' && width > 8 * px) {
      const step = Math.max(4 * px, Math.min(12 * px, width / 4));
      ctx.beginPath();
      for (let d = step; d < height + width; d += step) {
        const offset = this.theme === 'chalk' ? px * 0.65 * Math.sin(d * 2.3) : 0;
        ctx.moveTo(x + Math.max(0, d - height), y + Math.min(d, height));
        ctx.lineTo(x + Math.min(d + offset, width), y + Math.max(0, d + offset - width));
      }
      ctx.stroke();
    }
    if (this.theme === 'chalk' || (this.theme === 'book' && lead)) ctx.lineWidth = 1.65 * px;
    ctx.strokeRect(x, y, width, height);
  }

  _drawMirror(ctx, el, cs, px, selected) {
    const segment = getMirrorSegment(el);
    if (!segment) return;
    const { x1, y1, x2, y2, nx, ny } = segment;
    const path = this._diagramPath;
    let side = 1;
    let reflected = false;
    if (this.fitBoard && path) {
      for (let i = 1; i < path.length - 1; i++) {
        const a = path[i - 1], b = path[i];
        if (Math.floor(b.x) !== el.x || Math.floor(b.y) !== el.y) continue;
        side = (b.x - a.x) * nx + (b.y - a.y) * ny < 0 ? -1 : 1;
        if (this.showNormals) this._drawIncidence(ctx, cs, px, segment, a, b);
        reflected = true;
      }
    }
    if (this.fitBoard && this.showNormals && !reflected) {
      this._drawIncidence(ctx, cs, px, segment, null, { x: segment.cx, y: segment.cy });
    }
    const color = el.uvGrade ? this.ink.warm : this.ink.ink;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.min(4.5 * px, Math.max(1.5 * px, cs * 0.098));
    ctx.beginPath();
    ctx.moveTo(x1 * cs, y1 * cs);
    ctx.lineTo(x2 * cs, y2 * cs);
    ctx.stroke();
    if (this.theme === 'book' && cs > 18 * px) {
      // Hatch the back of a double-sided mirror, away from the incoming ray.
      const hatch = Math.min(7 * px, 0.15 * cs);
      ctx.lineWidth = 1.3 * px;
      ctx.beginPath();
      const count = Math.max(3, Math.round(cs / (8 * px)));
      for (let k = 0; k < count; k++) {
        const t = (k + 0.5) / count;
        const x = (x1 + (x2 - x1) * t) * cs, y = (y1 + (y2 - y1) * t) * cs;
        ctx.moveTo(x, y);
        ctx.lineTo(x + hatch * (side * nx - ny * 0.55), y + hatch * (side * ny + nx * 0.55));
      }
      ctx.stroke();
    }
    if (!selected || (this.fitBoard && this.theme !== 'lab')) return;
    const r = Math.min(4.5 * px, cs * 0.105);
    ctx.fillStyle = this.ink.paper;
    ctx.strokeStyle = this.ink.ray;
    ctx.lineWidth = 1.7 * px;
    for (const [x, y] of [[x1, y1], [x2, y2]]) {
      ctx.fillRect(x * cs - r, y * cs - r, 2 * r, 2 * r);
      ctx.strokeRect(x * cs - r, y * cs - r, 2 * r, 2 * r);
    }
  }

  _drawElement(el, cs, game, localPlayerIdx, minGy = 0) {
    const ctx = this.ctx;
    const x = el.x * cs, y = el.y * cs;
    const cx = x + cs / 2, cy = y + cs / 2;
    const px = 1 / this.camera.zoom;
    const detail = cs >= 16 * px;
    const pad = cs * 0.065;
    const side = cs - 2 * pad;
    const owner = el.owner != null ? game.players[el.owner] : null;
    const isSelected = (s) => s?.x === el.x && s?.y === el.y;
    let selected = false;

    switch (el.type) {
      case 'wall':
      case 'lead': {
        const lead = el.type === 'lead';
        if (this.fitBoard && lead) {
          const hasLead = (gy) => game.cells[`${el.x},${gy}`]?.type === 'lead';
          if (el.y > minGy && hasLead(el.y - 1)) break;
          let height = 1;
          while (hasLead(el.y + height)) height++;
          this._drawPlate(ctx, x, y, cs, height * cs, px, true);
        } else {
          this._drawPlate(ctx, x + pad, y + pad, side, side, px, lead);
        }
        break;
      }
      case 'mirror': {
        this._drawMirror(ctx, el, cs, px, isSelected(this.selectedOptics));
        break;
      }
      case 'lens': {
        selected = isSelected(this.selectedOptics);
        ctx.lineWidth = Math.min(2 * px, cs * 0.13);
        ctx.strokeStyle = el.uvGrade ? this.ink.warm : this.ink.radio;
        ctx.fillStyle = this.ink.shade;
        ctx.beginPath();
        ctx.moveTo(cx, cy - 0.45 * cs);
        ctx.quadraticCurveTo(cx + 0.32 * cs, cy, cx, cy + 0.45 * cs);
        ctx.quadraticCurveTo(cx - 0.32 * cs, cy, cx, cy - 0.45 * cs);
        ctx.fill();
        ctx.stroke();
        break;
      }
      case 'solar': {
        selected = isSelected(this.selectedSolar);
        ctx.fillStyle = this.ink.note;
        ctx.fillRect(x + pad, y + pad, side, side);
        if (detail) {
          ctx.fillStyle = this.ink.paper;
          ctx.fillRect(x + cs * 0.35, y + pad, px, side);
          ctx.fillRect(x + cs * 0.65, y + pad, px, side);
          ctx.fillRect(x + pad, cy, side, px);
          if (owner) {
            const tagH = Math.max(cs * 0.29, 10 * px);
            ctx.fillStyle = owner.color;
            ctx.fillRect(x + pad, y + pad, side, tagH);
            ctx.fillStyle = '#fff';
            ctx.font = `bold ${tagH * 0.85}px sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('P' + (el.owner + 1), cx, y + pad + tagH / 2);
          }
        }
        ctx.fillStyle = this.ink.guide;
        ctx.fillRect(x + pad, y + cs - pad - 2 * px, side, 2 * px);
        ctx.fillStyle = this.ink.warm;
        ctx.fillRect(x + pad, y + cs - pad - 2 * px, side * ((this._displayTime % 10) / 10), 2 * px);
        break;
      }
      case 'attack_tower': {
        const key = `${el.x},${el.y}`;
        const active = game.players[localPlayerIdx]?.activeTower?.key === key;
        const slot = this._localAttackSlots?.get(key);
        const building = el.readyAt > this._displayTime;
        const angle = active ? el.angle : this._smoothAngle('atk-' + key, el.angle ?? 0);
        if (building) ctx.globalAlpha = 0.54;
        this._drawTower(el.x, el.y, angle ?? 0, cs, owner?.color ?? this.ink.border, String(slot ?? 'T'), active, false);
        if (building) {
          ctx.globalAlpha = 1;
          this._drawCharge(el.x, el.y, cs, el.readyAt, false);
        }
        break;
      }
      case 'fog_tower': {
        selected = isSelected(this.selectedFogTower);
        ctx.fillStyle = this.ink.paper;
        ctx.strokeStyle = owner?.color ?? this.ink.note;
        ctx.lineWidth = Math.min(2 * px, cs * 0.1);
        ctx.beginPath();
        ctx.arc(cx, cy, cs * 0.34, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (detail) {
          ctx.strokeStyle = this.ink.note;
          ctx.lineWidth = 1.3 * px;
          ctx.beginPath();
          ctx.arc(cx, cy, cs * 0.45, -0.6, 0.6);
          ctx.moveTo(cx - Math.cos(0.6) * cs * 0.45, cy + Math.sin(0.6) * cs * 0.45);
          ctx.arc(cx, cy, cs * 0.45, Math.PI - 0.6, Math.PI + 0.6);
          ctx.stroke();
        }
        ctx.fillStyle = this.ink.ink;
        ctx.font = `bold ${cs * 0.43}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(fogTowerLevel(el)), cx, cy);
        break;
      }
      default:
        return;
    }

    if (selected) {
      ctx.strokeStyle = this.ink.ray;
      ctx.lineWidth = 1.75 * px;
      ctx.strokeRect(x + px, y + px, cs - 2 * px, cs - 2 * px);
    }
    if (el.hp != null && el.hp < el.maxHp && el.type !== 'mirror' && el.type !== 'lens') {
      const ratio = Math.max(0, el.hp / el.maxHp);
      const barY = y + cs - pad - (el.type === 'solar' ? 5 : 2) * px;
      ctx.fillStyle = this.ink.guide;
      ctx.fillRect(x + pad, barY, side, 2 * px);
      ctx.fillStyle = ratio > 0.5 ? this.ink.radio : this.ink.alert;
      ctx.fillRect(x + pad, barY, side * ratio, 2 * px);
    }
  }

  _drawBeacon(b, cs, owner, game) {
    const cx = b.x * cs + cs / 2;
    const cy = b.y * cs + cs / 2;
    const color = owner?.color || this.ink.warm;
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
    this.ctx.fillStyle = this.ink.ink;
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
    ctx.fillStyle = this.ink.shade;
    ctx.fill();
    ctx.strokeStyle = selected ? this.ink.radio : this.ink.note;
    ctx.lineWidth = (selected ? 2.5 : 1.5) / this.camera.zoom;
    ctx.setLineDash([6 / this.camera.zoom, 4 / this.camera.zoom]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = this.ink.radio;
    ctx.beginPath();
    ctx.arc(lx, ly, 3 / this.camera.zoom, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawSource(ctx, cs, px, label) {
    const target = label === 'P2';
    const chalk = this.theme === 'chalk';
    const book = this.theme === 'book';
    const circle = (radius) => {
      ctx.beginPath();
      ctx.arc(0, 0, radius * cs, 0, Math.PI * 2);
    };
    ctx.strokeStyle = this.ink.ink;
    ctx.lineWidth = Math.max(1.4 * px, cs * 0.048);
    if (chalk || (target && !book)) {
      ctx.fillStyle = this.ink.paper;
      circle(chalk ? 0.19 : 0.24);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = chalk ? this.ink.ray : this.ink.ink;
    circle(chalk ? 0.064 : 0.13);
    if (target && this.theme === 'lab') ctx.stroke();
    else ctx.fill();
    if (cs < 15 * px) return;
    const font = Math.max(11 * px, cs * (book ? 0.52 : chalk ? 0.45 : 0.38));
    ctx.font = `${book ? 'italic bold' : chalk ? 'normal' : 'bold'} ${font}px ${this.ink.font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = this.ink.ink;
    ctx.strokeStyle = this.ink.paper;
    ctx.lineWidth = 3 * px;
    const x = cs * (target ? 0.63 : book ? -0.59 : 0);
    const y = cs * (target || book ? -0.20 : -0.50);
    const name = target ? 'P₂' : 'P₁';
    ctx.strokeText(name, x, y);
    ctx.fillText(name, x, y);
  }

  _drawTower(gx, gy, angle, cs, color, label, active, main) {
    const ctx = this.ctx;
    const px = 1 / this.camera.zoom;
    const cx = (gx + 0.5) * cs, cy = (gy + 0.5) * cs;
    const r = cs * (main ? 0.4 : 0.33);
    ctx.save();
    ctx.translate(cx, cy);
    if (main && this.fitBoard) {
      this._drawSource(ctx, cs, px, label);
      ctx.restore();
      return;
    }
    ctx.strokeStyle = color;
    if (active) {
      ctx.lineWidth = 1.5 * px;
      ctx.beginPath();
      ctx.arc(0, 0, r + 0.14 * cs, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = this.ink.paper;
    ctx.lineWidth = Math.min(cs * 0.14, 2.5 * px);
    ctx.beginPath();
    if (main) ctx.arc(0, 0, r, 0, Math.PI * 2);
    else ctx.rect(-r, -r, r * 2, r * 2);
    ctx.fill();
    ctx.stroke();
    const rad = angle * Math.PI / 180;
    const dx = Math.cos(rad), dy = Math.sin(rad);
    ctx.fillStyle = color;
    this._drawLensEndArrow(ctx, r * dx, r * dy, dx, dy, 0.35 * cs);
    if (cs > 14 * px) {
      ctx.fillStyle = this.ink.ink;
      ctx.font = `bold ${Math.max(8 * px, cs * 0.38)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, 0, r * 1.6);
    }
    ctx.restore();
  }

  _drawCharge(gx, gy, cs, until, gamma) {
    const ctx = this.ctx;
    const px = 1 / this.camera.zoom;
    const duration = gamma ? CLASSIC_RULES.GAMMA_CHARGE_SEC : CLASSIC_RULES.ATTACK_DEPLOY_SEC;
    const progress = Math.max(0, Math.min(1, 1 - (until - this._displayTime) / duration));
    const cx = (gx + 0.5) * cs, cy = (gy + 0.5) * cs;
    const r = cs * (gamma ? 0.77 : 0.54);
    const color = gamma ? this.ink.warm : this.ink.radio;
    ctx.save();
    ctx.strokeStyle = this.ink.guide;
    ctx.lineWidth = 4 * px;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5 * px;
    if (!gamma) ctx.setLineDash([4 * px, 2 * px]);
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, Math.PI * (progress * 2 - 0.5));
    ctx.stroke();
    if (gamma) {
      ctx.textAlign = 'center';
      ctx.font = `bold ${11 * px}px sans-serif`;
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = color;
      ctx.fillText('γ 蓄力', cx, cy - r - 4 * px);
    }
    ctx.restore();
  }

  _drawImpacts(rays, cs, canSee) {
    if (!this._impactLabels.size && !rays?.length) return;
    const now = performance.now();
    for (const ray of rays || []) {
      if (!ray.impacts?.length || this._impactLabels.has(ray.id)) continue;
      const hits = ray.impacts.filter(hit => canSee(hit.x, hit.y));
      this._impactLabels.set(ray.id, { at: now, hits });
    }

    const ctx = this.ctx;
    const px = 1 / this.camera.zoom;
    ctx.save();
    ctx.font = `bold ${12 * px}px sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    for (const [id, entry] of this._impactLabels) {
      const t = (now - entry.at) / 950;
      if (t >= 1) {
        this._impactLabels.delete(id);
        continue;
      }
      ctx.globalAlpha = Math.min(1, (1 - t) * 3);
      for (const hit of entry.hits) {
        if (!canSee(hit.x, hit.y)) continue;
        const cx = (hit.x + 0.5) * cs, cy = (hit.y + 0.5) * cs;
        const color = hit.blocked ? this.ink.warm : hit.crit ? this.ink.ray : this.ink.alert;
        if (cs < 13 * px && !hit.crit && !hit.blocked) continue;
        const label = hit.blocked ? '铅板阻挡' : `${hit.crit ? '聚焦 ' : ''}-${hit.damage}`;
        const y = cy - cs * 0.45 - (9 + t * 18) * px;
        ctx.strokeStyle = this.ink.paper;
        ctx.lineWidth = 3.5 * px;
        ctx.strokeText(label, cx, y);
        ctx.fillStyle = color;
        ctx.fillText(label, cx, y);
      }
    }
    ctx.restore();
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

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const path = new Path2D();
    ray.path.forEach((pt, i) => {
      if (i === 0) path.moveTo(pt.x * cs, pt.y * cs);
      else path.lineTo(pt.x * cs, pt.y * cs);
    });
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
      // The spectrum includes yellow and cyan, so outline it on light paper.
      if (this.theme !== 'chalk') {
        ctx.strokeStyle = this.ink.note;
        ctx.lineWidth = w + 1.25 / this.camera.zoom;
        ctx.stroke(path);
      }
      for (let i = 1; i < ray.path.length; i++) {
        const a = ray.path[i - 1];
        const b = ray.path[i];
        const crit = !!(a.crit || b.crit);
        ctx.lineWidth = crit ? w * 1.5 : w;
        ctx.strokeStyle = visibleColor(ray.energy || 5, crit);
        ctx.beginPath();
        ctx.moveTo(a.x * cs, a.y * cs);
        ctx.lineTo(b.x * cs, b.y * cs);
        ctx.stroke();
      }
    } else if (ray.bandId === 'gamma') {
      ctx.lineWidth = w * pulse;
      ctx.strokeStyle = this.ink.ink;
      ctx.stroke(path);
    } else if (ray.bandId === 'sound') {
      ctx.lineWidth = w;
      ctx.strokeStyle = this.ink.note;
      ctx.globalAlpha = 0.92;
      ctx.stroke(path);
      ctx.globalAlpha = 1;
    } else if (ray.bandId === 'radio') {
      ctx.lineWidth = w * 2;
      ctx.strokeStyle = this.ink.radio;
      ctx.setLineDash([5 / this.camera.zoom, 3 / this.camera.zoom]);
      ctx.stroke(path);
      ctx.setLineDash([]);
    } else if (ray.bandId === 'infrared') {
      ctx.lineWidth = w * 2;
      ctx.strokeStyle = this.ink.warm;
      ctx.stroke(path);
    } else {
      ctx.lineWidth = w;
      ctx.strokeStyle = band?.color || this.ink.ink;
      ctx.stroke(path);
    }
    ctx.restore();
  }

  _drawSoundWave(wave, cs, gameTime = 0) {
    const pts = soundWavePolyline(wave, gameTime * SOUND_WAVE_PHASE_SPEED);
    if (pts.length < 2) return;
    const ctx = this.ctx;
    const band = BANDS.sound;
    ctx.save();
    ctx.strokeStyle = this.ink.note;
    ctx.lineWidth = (band?.width ?? 2.2) / this.camera.zoom;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.9;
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

    const fillStyle = this._beamColor(ray.bandId, ray.energy);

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
    const color = this._beamColor(bandId, energy);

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
      ctx.globalAlpha = 0.1;
      ctx.fill();
      ctx.globalAlpha = 0.38;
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
      ctx.globalAlpha = 0.1;
      ctx.fill();
      ctx.globalAlpha = 0.38;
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
    const color = el.uvGrade ? this.ink.warm : (isMirror ? this.ink.ink : this.ink.radio);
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
      ctx.strokeStyle = this.ink.warm;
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
      ctx.fillStyle = el.uvGrade ? this.ink.warm : color;
      this._drawLensEndArrow(ctx, x1, y1, outward ? -tx : tx, outward ? -ty : ty, arrowLen);
      this._drawLensEndArrow(ctx, x2, y2, outward ? tx : -tx, outward ? ty : -ty, arrowLen);
    }

    if (game.simulationSettings?.showNormals) {
      ctx.setLineDash([4 / this.camera.zoom, 3 / this.camera.zoom]);
      ctx.strokeStyle = this.ink.note;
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
    ctx.fillStyle = this.ink.radio;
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
    ctx.strokeStyle = this.ink.ray;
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
      ctx.strokeStyle = this.ink.radio;
      ctx.lineWidth = 1.5 / z;
      ctx.setLineDash([4 / z, 3 / z]);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(mx, my);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = this.ink.radio;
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
