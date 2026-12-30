import { getMirrorSegment } from './mirrorUtils.js';
import { MEDIUM_REGION_COLORS } from './mediumOptics.js';

const TAU = Math.PI * 2;

function palette(canvas) {
  const style = getComputedStyle(canvas);
  const read = name => style.getPropertyValue('--ui-' + name).trim();
  return {
    paper: read('paper'), ink: read('ink'), sub: read('sub'), rule: read('rule'),
    accent: read('accent'), soft: read('soft'), mono: read('mono'),
    team: [read('accent'), read('good'), read('danger'), read('sub')],
  };
}

function ring(ctx, x, y, radius, color, width = 1, fill = null) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function line(ctx, x1, y1, x2, y2, color, width = 1) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

// Clients without map data only know seat occupancy, not spawn coordinates.
function lensDiagram(ctx, slots, p) {
  const f = 158;
  ctx.save();
  ctx.translate(0, slots.length ? -34 : -12);
  ctx.setLineDash([8, 6]);
  line(ctx, -304, 0, 304, 0, p.sub, 1.5);
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(0, -132);
  ctx.quadraticCurveTo(50, 0, 0, 132);
  ctx.quadraticCurveTo(-50, 0, 0, -132);
  ctx.fillStyle = p.soft;
  ctx.fill();
  ctx.strokeStyle = p.ink;
  ctx.lineWidth = 2;
  ctx.stroke();
  line(ctx, 0, -132, 0, 132, p.rule);
  for (const y of [-86, 0, 86]) {
    line(ctx, -276, y, 0, y, p.accent, 2.4);
    line(ctx, -118, y - 6, -106, y, p.accent, 2.4);
    line(ctx, -118, y + 6, -106, y, p.accent, 2.4);
    line(ctx, 0, y, 276, y * (1 - 276 / f), p.accent, 2.4);
  }
  ctx.textAlign = 'center';
  ctx.font = 'italic 24px ' + p.mono;
  for (const x of [-f, f]) {
    ring(ctx, x, 0, 4, p.ink, 1, p.ink);
    ctx.fillText(x < 0 ? 'F' : 'F\u2032', x, 32);
  }
  line(ctx, 0, 148, f, 148, p.sub, 1.5);
  for (const x of [0, f]) line(ctx, x, 140, x, 156, p.sub, 1.5);
  ctx.fillText('f', f / 2, 138);
  ctx.restore();

  ctx.font = '16px ' + p.mono;
  ctx.textAlign = 'center';
  const spacing = Math.min(52, 560 / Math.max(1, slots.length));
  slots.forEach((slot, i) => {
    const color = p.team[(slot.teamId - 1) % p.team.length] || p.accent;
    const x = (i - (slots.length - 1) / 2) * spacing;
    ring(ctx, x, 172, 8, color, 2, slot.taken ? color : p.paper);
    ctx.fillStyle = p.sub;
    ctx.fillText('P' + ((slot.index ?? i) + 1), x, 202);
  });
}

function grid(ctx, map, n, cell, p) {
  const regions = map.mediumDistribution?.cellRegions || {};
  for (const key of Object.keys(regions)) {
    const [x, y] = key.split(',').map(Number);
    ctx.fillStyle = MEDIUM_REGION_COLORS[regions[key] % MEDIUM_REGION_COLORS.length] || p.soft;
    ctx.fillRect(x * cell, y * cell, cell, cell);
  }
  // At high resolutions draw a coarser grid without moving the actual objects.
  const step = Math.max(1, Math.ceil(n / 60));
  ctx.save();
  ctx.fillStyle = p.rule;
  for (let i = step; i < n; i += step) {
    ctx.globalAlpha = i % (step * 5) ? 0.33 : 0.75;
    ctx.fillRect(Math.round(i * cell), 0, 1, 400);
    ctx.fillRect(0, Math.round(i * cell), 400, 1);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = p.sub;
  ctx.strokeRect(0, 0, 400, 400);
  ctx.fillStyle = p.sub;
  ctx.font = '16px ' + p.mono;
  ctx.textBaseline = 'middle';
  const interval = Math.ceil(n / 5);
  for (let i = 0; i <= n; i += interval) {
    const d = i * cell;
    ctx.textAlign = 'center';
    ctx.fillText(i, d, -18);
    ctx.textAlign = 'right';
    ctx.fillText(i, -12, d);
    line(ctx, d, -6, d, 0, p.sub);
    line(ctx, -6, d, 0, d, p.sub);
  }
  ctx.restore();
}

function optic(ctx, el, cell, p) {
  const seg = el.type === 'mirror' ? getMirrorSegment(el) : el;
  if (!seg) return;
  const { x1, y1, x2, y2 } = seg;
  const mirror = el.type === 'mirror' || el.type === 'sim_mirror';
  const color = el.uvGrade ? p.team[1] : mirror ? p.ink : p.accent;
  line(ctx, x1 * cell, y1 * cell, x2 * cell, y2 * cell, color, Math.min(4, cell * 0.38));
}

function structure(ctx, el, cell, p) {
  const x = (el.x + 0.5) * cell, y = (el.y + 0.5) * cell;
  const r = cell * 0.46;
  if (el.type === 'mirror') return optic(ctx, el, cell, p);
  if (el.type === 'wall' || el.type === 'lead') {
    ctx.fillStyle = el.type === 'lead' ? p.ink : p.sub;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    if (el.type === 'lead') line(ctx, x - r, y + r, x + r, y - r, p.paper, Math.min(r * 0.28, 2));
  } else if (el.type === 'solar' || el.type === 'attack_tower') {
    const solar = el.type === 'solar';
    ctx.fillStyle = p.paper;
    ctx.strokeStyle = solar ? p.accent : p.ink;
    ctx.lineWidth = Math.min(2, r * 0.45);
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.strokeRect(x - r, y - r, r * 2, r * 2);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillRect(x - r * 0.7, y - r * 0.14, r * 1.4, r * 0.28);
    if (solar) ctx.fillRect(x - r * 0.14, y - r * 0.7, r * 0.28, r * 1.4);
  } else if (el.type === 'lens' || el.type === 'fog_tower') {
    ring(ctx, x, y, r, el.type === 'lens' ? p.accent : p.sub, Math.min(2, r * 0.5), p.soft);
  }
}

function tower(ctx, player, cell, index, taken, p) {
  if (!Number.isFinite(player.x) || !Number.isFinite(player.y)) return;
  const color = player.color || p.team[index % p.team.length];
  const r = Math.max(8, Math.min(15, cell * 1.1));
  ctx.save();
  ctx.translate((player.x + 0.5) * cell, (player.y + 0.5) * cell);
  ctx.rotate((player.angle || 0) * TAU / 360);
  line(ctx, 0, 0, r * 1.9, 0, p.ink, 3);
  ring(ctx, 0, 0, r, p.ink, 1.5, p.paper);
  ring(ctx, 0, 0, r * 0.68, color, 3, taken ? color : p.paper);
  ctx.restore();
}

export function drawLobbyPreview(canvas, mapData, slots = []) {
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  const p = palette(canvas);
  ctx.save();
  ctx.setTransform(canvas.width / 720, 0, 0, canvas.height / 480, canvas.width / 2, canvas.height / 2);
  ctx.fillStyle = p.paper;
  ctx.fillRect(-360, -240, 720, 480);
  const n = Number(mapData?.settings?.gridSize);
  if (Number.isFinite(n) && n > 0) {
    const cell = 400 / n;
    ctx.translate(-200, -200);
    grid(ctx, mapData, n, cell, p);
    ctx.lineCap = 'round';
    for (const el of mapData.elements || []) structure(ctx, el, cell, p);
    for (const el of mapData.simOptics || []) optic(ctx, el, cell, p);
    for (const b of mapData.beacons || []) {
      const x = (b.x + 0.5) * cell, y = (b.y + 0.5) * cell;
      ring(ctx, x, y, 6, p.accent, 2, p.paper);
      ring(ctx, x, y, 2, p.accent, 1, p.accent);
    }
    mapData.players?.forEach((player, i) => tower(ctx, player, cell, i, slots?.find(s => s.index === i)?.taken, p));
  } else {
    lensDiagram(ctx, slots || [], p);
  }
  ctx.restore();
}
