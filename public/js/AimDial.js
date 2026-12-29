/**
 * AimDial.js — 瞄准圆盘：长按拖转 + 八方向锁定
 */
import { normalizeAngle } from './constants.js';

export const AIM_SNAP_DIRS = [0, 45, 90, 135, 180, 225, 270, 315];

/** 指示针默认朝上；游戏 0°=东，CSS 旋转 = 游戏角 + 90° */
export const AIM_DIAL_INDICATOR_OFFSET = 90;

/** 八向锁定角速度（度/秒） */
export const AIM_SNAP_DEG_PER_SEC = 360;

export function aimSnapCssPos(gameDeg) {
  return normalizeAngle(gameDeg);
}

export function shortestAngleDiff(from, to) {
  let d = normalizeAngle(to) - normalizeAngle(from);
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

export function lerpAngle(from, to, maxStep) {
  const diff = shortestAngleDiff(from, to);
  if (Math.abs(diff) <= maxStep) return normalizeAngle(to);
  return normalizeAngle(from + Math.sign(diff) * maxStep);
}

export function setSnapButtonActive(arrowsBox, deg) {
  if (!arrowsBox) return;
  arrowsBox.querySelectorAll('.aim-snap-btn').forEach((btn) => {
    btn.classList.toggle('active', deg != null && Number(btn.dataset.deg) === deg);
  });
}

export function layoutSnapButtons(dialRoot, arrowsBox) {
  if (!dialRoot || !arrowsBox) return;
  const w = dialRoot.offsetWidth;
  const h = dialRoot.offsetHeight;
  if (w < 40 || h < 40) return;

  const style = getComputedStyle(dialRoot);
  const inset = parseFloat(style.getPropertyValue('--dial-inset')) || 22;
  const btnSize = 22;
  const half = btnSize / 2;
  const radius = w / 2 - inset + 2;
  const cx = w / 2;
  const cy = h / 2;

  arrowsBox.querySelectorAll('.aim-snap-btn').forEach((btn) => {
    const gameDeg = Number(btn.dataset.deg);
    if (!Number.isFinite(gameDeg)) return;
    const cssDeg = aimSnapCssPos(gameDeg);
    const rad = cssDeg * (Math.PI / 180);
    btn.style.left = `${cx + Math.cos(rad) * radius - half}px`;
    btn.style.top = `${cy + Math.sin(rad) * radius - half}px`;
    btn.style.margin = '0';
    btn.style.transform = 'none';
  });
}

/** 创建或绑定八向锁定按钮（只执行一次，与旧版固定八向一致） */
export function ensureSnapButtons(arrowsBox, onSnapClick, dialRoot) {
  if (!arrowsBox) return;
  const bind = (btn) => {
    const deg = Number(btn.dataset.deg);
    if (!Number.isFinite(deg)) return;
    if (btn.dataset.snapBound === '1') return;
    btn.dataset.snapBound = '1';
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
    });
    let lastSnapAt = 0;
    const fire = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - lastSnapAt < 120) return;
      lastSnapAt = now;
      onSnapClick?.(deg);
    };
    btn.addEventListener('pointerup', fire);
    btn.addEventListener('click', (e) => {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      fire(e);
    });
  };
  const existing = arrowsBox.querySelectorAll('.aim-snap-btn');
  if (existing.length >= AIM_SNAP_DIRS.length) {
    existing.forEach(bind);
  } else {
    arrowsBox.innerHTML = '';
    AIM_SNAP_DIRS.forEach((deg) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'aim-snap-btn';
      btn.dataset.deg = String(deg);
      btn.style.setProperty('--game-deg', String(deg));
      btn.setAttribute('aria-label', `${deg}°`);
      btn.innerHTML = '<span>▲</span>';
      bind(btn);
      arrowsBox.appendChild(btn);
    });
  }
  if (dialRoot) layoutSnapButtons(dialRoot, arrowsBox);
  arrowsBox.dataset.snapReady = '1';
}

export function watchSnapButtonLayout(dialRoot, arrowsBox) {
  if (!dialRoot || !arrowsBox || dialRoot.dataset.snapLayoutWatch === '1') return;
  dialRoot.dataset.snapLayoutWatch = '1';
  const relayout = () => layoutSnapButtons(dialRoot, arrowsBox);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(relayout);
    ro.observe(dialRoot);
  }
  window.addEventListener('resize', relayout);
  requestAnimationFrame(relayout);
}

export class AimDial {
  constructor(rootEl, { onAngleChange, getAngle, bindSnap = false }) {
    this.root = rootEl;
    this.ring = rootEl?.querySelector('.aim-dial-ring');
    this.indicator = rootEl?.querySelector('.aim-dial-indicator-center')
      || rootEl?.querySelector('.aim-dial-indicator');
    this.arrowsBox = rootEl?.querySelector('.aim-dial-arrows');
    this.onAngleChange = onAngleChange;
    this.getAngle = getAngle;
    this.snapTarget = null;
    this.activeSnap = null;
    this._dragging = false;
    this._pointerId = null;
    this._longPressTimer = null;
    this._lastUpload = 0;
    if (bindSnap && this.arrowsBox) {
      ensureSnapButtons(this.arrowsBox, (deg) => this.setSnapTarget(deg), this.root);
      watchSnapButtonLayout(this.root, this.arrowsBox);
    }
    this._bind();
  }

  setSnapTarget(deg) {
    this.snapTarget = deg;
    setSnapButtonActive(this.arrowsBox, deg);
  }

  _buildArrows() {
    if (!this.arrowsBox) return;
    ensureSnapButtons(this.arrowsBox, (deg) => this.setSnapTarget(deg), this.root);
    layoutSnapButtons(this.root, this.arrowsBox);
  }

  _bind() {
    if (!this.ring) return;
    this.ring.addEventListener('pointerdown', (e) => this._onDown(e));
    this.ring.addEventListener('pointermove', (e) => this._onMove(e));
    this.ring.addEventListener('pointerup', (e) => this._onUp(e));
    this.ring.addEventListener('pointercancel', (e) => this._onUp(e));
    this.ring.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _onDown(e) {
    if (this.root?.classList.contains('beam-dial-mode')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    this._pointerId = e.pointerId;
    try { this.ring.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    clearTimeout(this._longPressTimer);
    this._longPressTimer = setTimeout(() => {
      this._dragging = true;
      this.snapTarget = null;
      this.activeSnap = null;
      setSnapButtonActive(this.arrowsBox, null);
      this.root?.classList.add('is-aiming');
      this._applyPointerAngle(e);
    }, 280);
  }

  _onMove(e) {
    if (e.pointerId !== this._pointerId) return;
    if (!this._dragging) return;
    e.preventDefault();
    this._applyPointerAngle(e);
  }

  _onUp(e) {
    if (e.pointerId !== this._pointerId) return;
    clearTimeout(this._longPressTimer);
    this._pointerId = null;
    this._dragging = false;
    this.root?.classList.remove('is-aiming');
    try { this.ring.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  }

  _applyPointerAngle(e) {
    const angle = this._pointerToAngle(e);
    this._emitAngle(angle, true);
    this.updateIndicator(angle);
  }

  _pointerToAngle(e) {
    const rect = this.ring.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return normalizeAngle(Math.atan2(e.clientY - cy, e.clientX - cx) * (180 / Math.PI));
  }

  _emitAngle(angle, force) {
    const now = Date.now();
    if (!force && now - this._lastUpload < 40) return;
    this._lastUpload = now;
    this.onAngleChange?.(normalizeAngle(angle));
  }

  updateIndicator(angle) {
    if (!this.indicator) return;
    this.indicator.style.transform = `rotate(${normalizeAngle(angle + AIM_DIAL_INDICATOR_OFFSET)}deg)`;
  }

  syncFromGame() {
    const a = this.getAngle?.();
    if (a == null) return;
    this.updateIndicator(a);
    if (this.snapTarget == null) {
      const near = AIM_SNAP_DIRS.find((d) => Math.abs(shortestAngleDiff(a, d)) < 0.6);
      if (near != null && this.activeSnap === near) setSnapButtonActive(this.arrowsBox, near);
    }
  }

  tickSnap(dtSec = 1 / 60) {
    if (this.snapTarget == null) return false;
    const cur = this.getAngle?.() ?? 0;
    const step = AIM_SNAP_DEG_PER_SEC * Math.max(0, dtSec);
    const next = lerpAngle(cur, this.snapTarget, step);
    this._emitAngle(next, Math.abs(shortestAngleDiff(next, this.snapTarget)) < 1);
    this.updateIndicator(next);
    if (Math.abs(shortestAngleDiff(next, this.snapTarget)) < 0.6) {
      this._emitAngle(this.snapTarget, true);
      this.updateIndicator(this.snapTarget);
      this.activeSnap = this.snapTarget;
      setSnapButtonActive(this.arrowsBox, this.snapTarget);
      this.snapTarget = null;
    }
    return true;
  }

  _updateSnapHighlight() {
    setSnapButtonActive(this.arrowsBox, this.activeSnap);
  }

  reset() {
    this.snapTarget = null;
    this.activeSnap = null;
    setSnapButtonActive(this.arrowsBox, null);
  }

  rebuildSnapArrows() {
    this._buildArrows();
  }
}
