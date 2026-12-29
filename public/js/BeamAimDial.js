/**
 * BeamAimDial.js — 仿真光学：单针瞄准 + 滑条控制张角
 */
import { normalizeAngle } from './constants.js';
import {
  AIM_SNAP_DIRS,
  AIM_DIAL_INDICATOR_OFFSET,
  ensureSnapButtons,
  setSnapButtonActive,
  shortestAngleDiff,
  lerpAngle,
} from './AimDial.js';

const MIN_SPREAD = 5;
const MAX_SPREAD = 30;

export function midpointAngle(a, b) {
  const aa = normalizeAngle(a);
  const bb = normalizeAngle(b);
  let diff = bb - aa;
  while (diff > 180) diff -= 360;
  while (diff < -180) diff += 360;
  return normalizeAngle(aa + diff / 2);
}

export function spreadBetween(a, b) {
  return Math.max(MIN_SPREAD, Math.min(MAX_SPREAD, Math.abs(shortestAngleDiff(a, b))));
}

export class BeamAimDial {
  constructor(rootEl, { getCenter, getSpread, onChange }) {
    this.root = rootEl;
    this.ring = rootEl?.querySelector('.aim-dial-ring');
    this.arrowsBox = rootEl?.querySelector('.aim-dial-arrows');
    this.centerEl = rootEl?.querySelector('.aim-dial-indicator-center')
      || rootEl?.querySelector('.aim-dial-indicator');
    this.getCenter = getCenter;
    this.getSpread = getSpread;
    this.onChange = onChange;
    this.snapTarget = null;
    this.activeSnap = null;
    this._dragging = false;
    this._pointerId = null;
    this._longPressTimer = null;
    this._lastUpload = 0;
    this._bind();
  }

  setSnapTarget(deg) {
    this.snapTarget = deg;
    this.activeSnap = deg;
    setSnapButtonActive(this.arrowsBox, deg);
  }

  _bind() {
    if (!this.ring) return;
    this.ring.addEventListener('pointerdown', (e) => this._onDown(e));
    this.ring.addEventListener('pointermove', (e) => this._onMove(e));
    this.ring.addEventListener('pointerup', (e) => this._onUp(e));
    this.ring.addEventListener('pointercancel', (e) => this._onUp(e));
    this.ring.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _bounds() {
    const center = normalizeAngle(this.getCenter?.() ?? 0);
    const spread = Math.max(MIN_SPREAD, Math.min(MAX_SPREAD, this.getSpread?.() ?? 15));
    return { center, spread };
  }

  _onDown(e) {
    if (!this.root?.classList.contains('beam-dial-mode')) return;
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
      this._applyPointer(e);
    }, 220);
  }

  _onMove(e) {
    if (e.pointerId !== this._pointerId || !this._dragging) return;
    e.preventDefault();
    this._applyPointer(e);
  }

  _onUp(e) {
    if (e.pointerId !== this._pointerId) return;
    clearTimeout(this._longPressTimer);
    this._pointerId = null;
    this._dragging = false;
    this.root?.classList.remove('is-aiming');
    try { this.ring.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  }

  _applyPointer(e) {
    const center = normalizeAngle(this._pointerToAngle(e));
    const spread = this._bounds().spread;
    this._emit(center, spread, true);
    this.updateIndicators(center, spread);
  }

  _pointerToAngle(e) {
    const rect = this.ring.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return normalizeAngle(Math.atan2(e.clientY - cy, e.clientX - cx) * (180 / Math.PI));
  }

  _emit(center, spread, force) {
    const now = Date.now();
    if (!force && now - this._lastUpload < 50) return;
    this._lastUpload = now;
    this.onChange?.({ center: normalizeAngle(center), spread });
  }

  updateIndicators(center, spread) {
    const c = normalizeAngle(center ?? this.getCenter?.() ?? 0);
    if (this.centerEl) {
      this.centerEl.style.transform = `rotate(${normalizeAngle(c + AIM_DIAL_INDICATOR_OFFSET)}deg)`;
    }
  }

  syncFromGame() {
    const b = this._bounds();
    this.updateIndicators(b.center, b.spread);
    if (this.snapTarget == null) {
      const near = AIM_SNAP_DIRS.find((d) => Math.abs(shortestAngleDiff(b.center, d)) < 0.6);
      if (near != null && this.activeSnap === near) setSnapButtonActive(this.arrowsBox, near);
    }
  }

  tickSnap() {
    if (this.snapTarget == null) return false;
    const spread = Math.max(MIN_SPREAD, Math.min(MAX_SPREAD, this.getSpread?.() ?? 15));
    const cur = this.getCenter?.() ?? 0;
    const next = lerpAngle(cur, this.snapTarget, 14);
    this._emit(next, spread, Math.abs(shortestAngleDiff(next, this.snapTarget)) < 1);
    this.updateIndicators(next, spread);
    if (Math.abs(shortestAngleDiff(next, this.snapTarget)) < 0.6) {
      this._emit(this.snapTarget, spread, true);
      this.updateIndicators(this.snapTarget, spread);
      this.activeSnap = this.snapTarget;
      setSnapButtonActive(this.arrowsBox, this.activeSnap);
      this.snapTarget = null;
    }
    return true;
  }

  reset() {
    this.snapTarget = null;
    this.activeSnap = null;
    setSnapButtonActive(this.arrowsBox, null);
  }
}
