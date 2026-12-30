import assert from 'node:assert/strict';
import test from 'node:test';
import { GameLogic } from '../public/js/GameLogic.js';

function duel({ energy = 200, objectives = false } = {}) {
  const players = [
    { teamId: 1, x: 2, y: 7, angle: 0 },
    { teamId: 2, x: 13, y: 7, angle: 180 },
  ];
  if (objectives) players.push({ teamId: 1, x: 2, y: 12, angle: 0 });
  return new GameLogic({
    settings: {
      gridSize: 16, cellSize: 28, visibilityRange: 4, fireCooldown: 4,
      initialEnergy: energy, playerCount: players.length,
      winConditions: { captureAllBeacons: objectives, destroyEnemyMainTower: !objectives },
    },
    players,
    beacons: objectives ? [{ x: 8, y: 7 }, { x: 8, y: 12 }] : [],
  });
}

const gamma = { type: 'shoot', bandId: 'gamma' };

test('same-tick lethal gamma shots resolve in request order, independent of seats', () => {
  for (const first of [1, 0]) {
    const game = duel();
    const second = 1 - first;
    for (const player of [second, first]) assert.ok(game.handleAction(player, gamma).ok);
    game.tick(2);
    assert.deepEqual(game.players.map(p => p.hp), [50, 50]);
    game.tick(20);
    for (const player of [first, second]) assert.ok(game.handleAction(player, gamma).ok);
    game.tick(2);
    assert.equal(game.winner, first);
    assert.equal(game.players[first].hp, 50);
    assert.equal(game.players[second].hp, 0);
    assert.equal(game.players[second].gammaCharge, null);
  }
});

test('gamma locks the submitted aim against relative, absolute and remote rotation', () => {
  const game = duel();
  assert.ok(game.handleAction(0, { ...gamma, aimAngle: 45 }).ok);
  assert.equal(game.handleAction(0, { type: 'rotate', delta: 5 }).ok, false);
  assert.equal(game.handleAction(0, { type: 'rotateSync', angle: 90 }).ok, false);
  game.applyRemoteRotation(0, { angle: 120 });
  assert.equal(game.getAimRotation(0).angle, 45);
  game.tick(2);
  assert.equal(game.players[1].hp, 100);
  assert.ok(game.handleAction(0, { type: 'rotate', delta: 5 }).ok);
  assert.equal(game.getAimRotation(0).angle, 50);
});

test('gamma commits energy and aim for two seconds; a last-moment lead plate blocks the shot', () => {
  const game = duel();
  const [shooter, target] = game.players;
  assert.ok(game.handleAction(0, gamma).ok);
  assert.equal(shooter.energy, 150);
  assert.equal(shooter.gammaCharge.until, 2);
  assert.equal(game.handleAction(0, { type: 'shoot', bandId: 'infrared' }).ok, false);
  game.tick(1.99);
  assert.equal(game.activeRays.length, 0);
  assert.equal(target.hp, 100);
  assert.ok(game.handleAction(1, { type: 'build', buildType: 'lead', x: 12, y: 7 }).ok);
  game.tick(0.01);
  assert.equal(shooter.gammaCharge, null);
  assert.equal(shooter.energy, 150);
  assert.equal(shooter.fireCooldownUntil, 22);
  assert.equal(target.hp, 100);
  const [impact] = game.serialize().activeRays[0].impacts;
  assert.ok(impact.blocked);
  assert.deepEqual([impact.x, impact.y], [12, 7]);
});

test('forward tower cannot extend vision until deployed; selling it leaves only terrain memory', () => {
  const game = duel();
  const { key } = game.handleAction(0, {
    type: 'build', buildType: 'attack_tower', x: 6, y: 7, energyInput: 20,
  });
  const select = { type: 'switchTower', towerType: 'attack', key };
  assert.equal(game.cells[key].readyAt, 2.5);
  game.tick(2.49);
  assert.equal(game.handleAction(0, select).ok, false);
  assert.equal(game.canSee(0, 10, 7), false);
  assert.equal(game.isExplored(0, 10, 7), false);
  game.tick(0.01);
  assert.ok(game.canSee(0, 10, 7));
  assert.ok(game.handleAction(0, select).ok);
  assert.ok(game.handleAction(0, { type: 'sellBuilding', x: 6, y: 7 }).ok);
  assert.equal(game.players[0].activeTower.type, 'main');
  assert.ok(game.isExplored(0, 10, 7));
  assert.equal(game.canSee(0, 10, 7), false);
  assert.equal(game.handleAction(0, { type: 'build', buildType: 'mirror', x: 10, y: 7 }).ok, false);
});

test('empty reserves recover at 0.2 J/s up to the price of the first solar panel', () => {
  const game = duel({ energy: 0 });
  const [player] = game.players;
  for (let i = 0; i < 30; i++) game.tick(1 / 30);
  assert.equal(player.energy, 0.2);
  game.tick(60);
  assert.equal(player.energy, 10);
  assert.ok(game.handleAction(0, { type: 'build', buildType: 'solar', x: 2, y: 8 }).ok);
  assert.equal(player.energy, 0);
});

for (const removal of ['sale', 'destruction']) {
  test(`fog tower has a ten-second rebuild delay after ${removal}`, () => {
    const game = duel();
    const build = { type: 'build', buildType: 'fog_tower', x: 12, y: 7 };
    assert.ok(game.handleAction(1, build).ok);
    if (removal === 'sale') {
      assert.ok(game.handleAction(1, { type: 'sellBuilding', x: 12, y: 7 }).ok);
    } else {
      const uv = { type: 'shoot', bandId: 'ultraviolet' };
      assert.ok(game.handleAction(0, uv).ok);
      assert.equal(game.cells['12,7'].hp, 10);
      game.tick(4);
      assert.ok(game.handleAction(0, uv).ok);
    }
    assert.equal(game.cells['12,7'], undefined);
    game.tick(9.99);
    assert.equal(game.handleAction(1, build).ok, false);
    game.tick(0.01);
    assert.ok(game.handleAction(1, build).ok);
    assert.equal(game.players[1].energy, 200);
  });
}

test('equal gamma charges can recapture a beacon and split ownership counts as a team win', () => {
  const game = duel({ objectives: true });
  const shoot = (player) => {
    assert.ok(game.handleAction(player, gamma).ok);
    game.tick(2);
  };
  shoot(1);
  assert.equal(game.beacons[0].charge, 50);
  assert.equal(game.beacons[0].owner, 1);
  shoot(2);
  assert.equal(game.winner, null);
  shoot(0);
  assert.deepEqual(game.beacons.map(b => b.owner), [0, 2]);
  assert.equal(game.players[game.winner].teamId, 1);
});

test('radio relays share the original scan deadline rather than extending it', () => {
  const game = duel({ objectives: true });
  assert.ok(game.handleAction(0, { type: 'shoot', bandId: 'infrared' }).ok);
  assert.ok(game.canSee(0, 13, 7));
  game.tick(4);
  assert.ok(game.handleAction(0, { type: 'shoot', bandId: 'radio', aimAngle: 90 }).radioSent);
  assert.ok(game.canSee(2, 13, 7));
  game.tick(4);
  assert.ok(game.handleAction(2, { type: 'shoot', bandId: 'radio', aimAngle: 270 }).radioSent);
  game.tick(4);
  for (const player of [0, 2]) {
    assert.ok(game.isExplored(player, 13, 7));
    assert.equal(game.canSee(player, 13, 7), false);
  }
});

test('new and expanded fog zones shorten only covered enemy scans to three seconds', () => {
  const game = duel();
  assert.ok(game.handleAction(0, { type: 'shoot', bandId: 'infrared' }).ok);
  game.tick(1);
  assert.ok(game.handleAction(1, { type: 'build', buildType: 'fog_tower', x: 12, y: 7 }).ok);
  game.tick(2);
  assert.ok(game.canSee(0, 13, 7));
  assert.ok(game.handleAction(1, { type: 'upgradeFogTower', x: 12, y: 7 }).ok);
  game.tick(1);
  assert.equal(game.canSee(0, 13, 7), false);
  assert.ok(game.canSee(0, 8, 7));
  game.tick(2);
  assert.equal(game.canSee(0, 8, 7), false);
  assert.ok(game.canSee(0, 7, 7));
});
