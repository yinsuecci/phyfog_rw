/**
 * soundWave.js — 声波：主光塔发射、3 格/s 传播、波包长度 3 格
 */
import { cellKey, degToRad, normalizeAngle } from './constants.js';

export const SOUND_WAVE_SPEED = 3;
export const SOUND_WAVE_LENGTH = 3;
export const SOUND_WAVE_AMP = 0.05;
export const SOUND_WAVE_FREQ = 14;
export const SOUND_WAVE_PHASE_SPEED = 22;
export const SOUND_WAVE_COST = 5;

const SAMPLE_STEP = 0.08;

export function createSoundWave(origin, angleDeg, shooterIdx) {
  return {
    bandId: 'sound',
    shooterIdx,
    ox: origin.x + 0.5,
    oy: origin.y + 0.5,
    angle: normalizeAngle(angleDeg),
    front: 0,
    length: SOUND_WAVE_LENGTH,
    speed: SOUND_WAVE_SPEED,
    active: true,
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  };
}

function waveDir(wave) {
  const rad = degToRad(wave.angle);
  return { dx: Math.cos(rad), dy: Math.sin(rad) };
}

/** @returns {{ destroyed: string[], stopped: boolean }} */
export function advanceSoundWave(wave, dt, ctx) {
  if (!wave?.active) return { destroyed: [], stopped: true };
  const gs = ctx.gridSize;
  const cells = ctx.cells || {};
  const { dx, dy } = waveDir(wave);
  const destroyed = [];
  let stopped = false;

  const startD = wave.front;
  wave.front += wave.speed * dt;
  const endD = wave.front;

  for (let d = startD; d <= endD + 1e-6; d += SAMPLE_STEP) {
    const px = wave.ox + dx * d;
    const py = wave.oy + dy * d;
    const gx = Math.floor(px);
    const gy = Math.floor(py);
    if (gx < 0 || gy < 0 || gx >= gs || gy >= gs) {
      stopped = true;
      break;
    }
    const key = cellKey(gx, gy);
    const el = cells[key];
    if (!el) continue;
    if (el.type === 'mirror' || el.type === 'lens') {
      if (!destroyed.includes(key)) destroyed.push(key);
      stopped = true;
      break;
    }
    if (el.type === 'wall' || el.type === 'lead') {
      stopped = true;
      break;
    }
  }

  if (stopped) wave.active = false;
  return { destroyed, stopped };
}

/** 渲染用：横波折线点（沿传播方向，法向正弦偏移） */
export function soundWavePolyline(wave, phase = 0, steps = 40) {
  if (!wave?.active && wave.front <= 0) return [];
  const tail = Math.max(0, wave.front - wave.length);
  const { dx, dy } = waveDir(wave);
  const px = -dy;
  const py = dx;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const dist = tail + (wave.front - tail) * t;
    const wobble = SOUND_WAVE_AMP * Math.sin(phase + dist * SOUND_WAVE_FREQ);
    out.push({
      x: wave.ox + dx * dist + px * wobble,
      y: wave.oy + dy * dist + py * wobble,
    });
  }
  return out;
}
