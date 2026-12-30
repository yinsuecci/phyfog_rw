import assert from 'node:assert/strict';
import test from 'node:test';
import { CHALLENGES } from '../public/js/challenges.js';
import { GameLogic } from '../public/js/GameLogic.js';

const solutions = [
  [{ x: 8, y: 8, mirrorAngle: 45 }],
  [{ x: 5, y: 6, lensFocal: 4 }],
  [{ x: 5, y: 3, mirrorAngle: 135 }, { x: 5, y: 8, mirrorAngle: 135 }],
];

function play(level, pieces) {
  const game = new GameLogic(level.map, null);
  for (const piece of pieces) {
    const result = game.handleAction(0, {
      type: 'build', buildType: level.allowedBuilds[0], ...piece,
    });
    assert.equal(result.ok, true, result.error);
  }
  const shot = game.handleAction(0, { type: 'shoot', bandId: level.band, bandEnergy: level.energy });
  assert.equal(shot.ok, true, shot.error);
  return game;
}

for (const [i, level] of CHALLENGES.entries()) {
  test(level.title + ': reference solution wins with one shot and no spare energy', () => {
    assert.equal(level.maxShots, 1);
    assert.equal(level.maxBuilds, solutions[i].length);
    const game = play(level, solutions[i]);
    assert.equal(game.winner, 0);
    assert.equal(game.players[0].energy, 0);
    assert.equal(game.players[1].hp, 0);
    assert.equal(game.activeRays[0].path.length, level.allowedBuilds[0] === 'mirror' ? level.maxBuilds + 2 : 2);
  });

  test(level.title + ': no direct shot defeats the target at any whole-degree aim', () => {
    const game = new GameLogic(level.map, null);
    const [start, target] = level.map.players;
    for (let angle = 0; angle < 360; angle++) {
      const ray = game.rayCaster.traceFullPath(start, angle, level.band, level.energy, 0);
      const hit = ray.hits.find(h => h.playerIdx === 1);
      assert.ok(!hit || hit.damage < target.hp, 'direct win at ' + angle);
    }
  });
}

test('wrong focal distance and incomplete mirror paths do not win', () => {
  assert.equal(play(CHALLENGES[0], [{ x: 8, y: 8, mirrorAngle: 135 }]).winner, null);
  assert.equal(play(CHALLENGES[1], [{ x: 5, y: 6, lensFocal: 5 }]).players[1].hp, 10);
  for (const piece of solutions[2]) assert.equal(play(CHALLENGES[2], [piece]).winner, null);
});
