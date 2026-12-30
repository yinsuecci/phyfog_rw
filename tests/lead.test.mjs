import assert from 'node:assert/strict';
import test from 'node:test';
import { GameLogic } from '../public/js/GameLogic.js';
import { computeAimLine } from '../public/js/aimLine.js';
import { traceSimulationFan } from '../public/js/simulationOptics.js';

const lead = { type: 'lead', x: 5, y: 5, hp: 9999 };

function duel(physicsMode, elements = [lead]) {
  return new GameLogic({
    settings: { physicsMode, gridSize: 11, visibilityRange: 11 },
    players: [{ x: 1, y: 5, angle: 0 }, { x: 9, y: 5, angle: 180 }],
    elements,
  });
}

for (const mode of ['classic', 'simulation']) {
  test(`${mode}: gamma penetrates walls but stops at lead from either side`, () => {
    const wall = { type: 'wall', x: 3, y: 5, hp: 60 };
    const game = duel(mode, [wall, lead, { ...wall, x: 7 }]);
    for (const i of [0, 1]) {
      const origin = game.getActiveTowerPos(i);
      const preview = computeAimLine(game.rayCaster, origin, origin.angle, 'gamma', { viewerIdx: i });
      const shot = game.shoot(i, 'gamma');
      const endpoint = shot.path.at(-1);
      assert.ok(Math.abs(endpoint.x - (i ? 6 : 5)) < 1e-8);
      assert.equal(preview.at(-1).x, endpoint.x);
      assert.equal(game.cells['5,5'].hp, 9999);
      assert.equal(game.players[1 - i].hp, 100);
      assert.equal(game.cells['3,5'].hp, 30);
      assert.equal(game.cells['7,5'].hp, i ? 30 : 60);
    }
    const clear = duel(mode, [wall]);
    clear.shoot(0, 'gamma');
    assert.equal(clear.players[1].hp, 50);
  });
}

test('all optical bands stop at lead in the single-ray and fan tracers', () => {
  const game = duel('simulation');
  for (const band of ['radio', 'infrared', 'visible', 'ultraviolet', 'gamma']) {
    const single = game.rayCaster.traceFullPath({ x: 1, y: 5 }, 0, band, 5, 0);
    const fan = traceSimulationFan(game._simTraceCtx(), { x: 1.5, y: 5.5 }, 0, 5, band, 5, 0);
    for (const result of [single, fan]) {
      assert.equal(result.hits.length, 1, band);
      assert.equal(result.hits[0].key, '5,5', band);
      assert.equal(result.hits[0].blocked, true, band);
    }
    assert.equal(fan.hits[0].coverage, 1, band);
  }
});

test('a ray grazing a corner for less than one sampling step cannot skip lead', () => {
  const game = new GameLogic({
    settings: { gridSize: 40 },
    players: [{ x: 0, y: 0 }, { x: 35, y: 4 }],
    elements: [{ ...lead, x: 29, y: 3 }],
  });
  const ray = game.shoot(0, 'gamma', 50, null, 7);
  assert.ok(Math.abs(ray.path.at(-1).x - 29) < 1e-8);
  assert.equal(game.players[1].hp, 100);
  const fan = traceSimulationFan(game._simTraceCtx(), { x: 0.5, y: 0.5 }, 7, 0, 'visible', 5, 0, { rayCount: 1 });
  assert.equal(fan.hits[0].key, '29,3');
});

test('reflection rechecks obstacles in the new direction', () => {
  const game = duel('simulation', [
    { type: 'mirror', x: 3, y: 5, angle: 135 },
    { ...lead, x: 3, y: 8 },
  ]);
  const ray = game.rayCaster.traceFullPath({ x: 1, y: 5 }, 0, 'visible', 5, 0);
  const fan = traceSimulationFan(game._simTraceCtx(), { x: 1.5, y: 5.5 }, 0, 0, 'visible', 5, 0, { rayCount: 1 });
  for (const result of [ray, fan]) assert.equal(result.hits[0].key, '3,8');
});
