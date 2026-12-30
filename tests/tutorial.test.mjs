import assert from 'node:assert/strict';
import test from 'node:test';
import { GameLogic } from '../public/js/GameLogic.js';
import { Tutorial, TUTORIAL_STEPS } from '../public/js/Tutorial.js';
import { TUTORIAL_MAP } from '../public/js/tutorialMap.js';

test('tutorial requires real hits, protects the firing lane and can be completed', () => {
  const game = new GameLogic(TUTORIAL_MAP);
  const ctx = { visibleEnergy: 5 };
  const tutorial = new Tutorial({ steps: TUTORIAL_STEPS, getGame: () => game, getCtx: () => ctx });
  const current = () => tutorial.steps[tutorial.idx];
  function act(action) {
    assert.equal(tutorial.actionError(action), null);
    const result = game.handleAction(0, action);
    assert.equal(result.ok, true, result.error);
    tutorial.onGameAction(action, ctx, result);
  }
  function fire(aimAngle = current().aimAngle) {
    act({ type: 'shoot', bandId: current().selectBand, bandEnergy: ctx.visibleEnergy, aimAngle });
  }
  function wait(seconds) {
    game.tick(seconds);
    tutorial.tick(ctx);
  }

  tutorial.start();
  assert.equal(game.isExplored(0, game.beacons[0].x, game.beacons[0].y), false);
  let y = 8;
  for (const step of TUTORIAL_STEPS) {
    assert.equal(current(), step);
    if (step.advance === 'visibleEnergy') {
      ctx.visibleEnergy = 8;
      tutorial.tick(ctx);
    } else if (step.advance === 'build') {
      const build = { type: 'build', buildType: step.buildType, energyInput: 20 };
      assert.ok(tutorial.actionError({ ...build, x: 7, y: 10 }));
      act({ ...build, x: 4, y: y++ });
    } else if (step.advance !== 'manual' && step.advance !== 'finish') {
      if (step.selectBand === 'radio' || step.selectBand === 'infrared') {
        fire(90);
        wait(1);
        tutorial.tryAdvance();
        assert.equal(current(), step);
      }
      fire();
      if (step.selectBand === 'sound' || step.selectBand === 'gamma') {
        tutorial.tryAdvance();
        assert.equal(current(), step);
      }
      wait(3);
      if (step.advance === 'beacon') assert.ok(game.canSee(0, game.players[2].towerX, game.players[2].towerY));
      if (step.advance === 'enemyDead') {
        assert.equal(game.players[2].hp, 15);
        wait(20);
        fire();
        wait(3);
        assert.equal(game.players[2].alive, false);
      }
    }
    tutorial.tryAdvance();
  }
  assert.equal(tutorial.active, false);
});
