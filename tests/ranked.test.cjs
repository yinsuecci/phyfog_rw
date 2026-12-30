const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { computeRankDelta } = require('../db');

test('Elo rewards are positive, bounded and smaller for a stronger winner', () => {
  assert.equal(computeRankDelta(1000, 1000), 10);
  assert.equal(computeRankDelta(1100, 1000), 7);
  assert.equal(computeRankDelta(1000, 1100), 13);
  assert.equal(computeRankDelta(4000, 0), 1);
  assert.equal(computeRankDelta(0, 4000), 20);
});

test('ranked queue widens, keeps symmetrical spawns and settles an offline player once', async t => {
  const project = path.resolve(__dirname, '..');
  const temp = path.join(project, '.temp');
  fs.mkdirSync(temp, { recursive: true });
  const dir = fs.mkdtempSync(path.join(temp, 'ranked-test-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(dir)), fs.realpathSync(temp));
    fs.rmSync(dir, { recursive: true });
  });
  // Load the real store against an isolated directory, never against player data.
  for (const f of ['db.js', 'matchmaking.js', 'maps/rankedMap.json']) {
    fs.cpSync(path.join(project, f), path.join(dir, f));
  }
  const db = require(path.join(dir, 'db.js'));
  const { createMatchmaking, RECONNECT_MS } = require(path.join(dir, 'matchmaking.js'));
  const gameApi = await import('../serverGame.mjs');
  const rooms = new Map();
  const sockets = new Map();
  const results = [];
  let gamesReady;
  const started = new Promise(resolve => { gamesReady = resolve; });
  let gameCount = 0;
  const io = { sockets: { sockets }, to: id => ({
    emit(name, data) {
      if (name === 'game:start' && ++gameCount === 2) gamesReady();
      if (name === 'match:result') results.push({ id, ...data });
    },
  }) };
  const queue = createMatchmaking(() => io, () => rooms, {
    generateRoomCode: () => String(rooms.size + 1),
    getRoomList: room => room.players,
    getSlotTeamId: (room, i) => room.mapData.players[i].teamId,
    broadcastLobby() {},
    gameApiPromise: Promise.resolve(gameApi),
  });

  function enter(username, rating) {
    const { user } = db.createUser(username, 'fixture');
    db.updateUser(user.id, { rating });
    const socket = { id: username, userId: user.id, connected: true, join() {}, leave() {}, emit() {} };
    sockets.set(username, socket);
    queue.enqueue(socket, ack => assert.equal(ack.ok, true));
    return socket;
  }
  const a = enter('first', 1000);
  const b = enter('far', 2200);
  assert.equal(rooms.size, 0);
  const c = enter('near', 1100);
  const d = enter('last', 0);
  assert.equal(a.currentRoom, c.currentRoom);
  assert.equal(queue.getQueueSize(), 2);
  const now = Date.now();
  queue.tick(gameApi, now + 15_000);
  assert.equal(rooms.size, 1);
  queue.tick(gameApi, now + 20_000);
  assert.equal(rooms.size, 2);
  assert.equal(b.currentRoom, d.currentRoom);
  await started;
  const first = rooms.get(a.currentRoom);
  const second = rooms.get(b.currentRoom);
  assert.notEqual(first.mapData.players, second.mapData.players);
  const [p, q] = first.mapData.players;
  assert.equal(p.y + q.y, 39);
  assert.notEqual(p.y, q.y);

  const lost = first.players[0];
  const newTab = { id: 'new-tab', userId: a.userId };
  const lookup = () => queue.enqueue(newTab, response => response);
  assert.equal(lookup().retryable, true);
  assert.equal(lost.id, a.id);
  Object.assign(lost, { disconnected: true, id: null, reconnectUntil: Date.now() - 1 });
  assert.equal(lookup().ok, false);
  assert.equal(lookup().retryable, undefined);
  const deadline = Date.now() + RECONNECT_MS;
  lost.reconnectUntil = deadline;
  assert.deepEqual(lookup(), { ok: true, resume: true, roomCode: first.code, playerIndex: 0 });
  assert.equal(queue.getQueueSize(), 0);
  assert.equal(lost.id, null);
  assert.equal(lost.reconnectUntil, deadline);
  queue.tick(gameApi, deadline - 1);
  assert.equal(first.gameLogic.winner, null);
  queue.tick(gameApi, deadline);
  queue.tick(gameApi, deadline + 1);
  assert.equal(first.gameLogic.winner, 1);
  assert.equal(lookup().ok, false);
  assert.equal(lookup().retryable, undefined);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, c.id);
  assert.equal(results[0].reason, 'timeout');
  assert.equal(db.findUserById(a.userId).rating, 993);
  assert.equal(db.findUserById(c.userId).coins, 50);
  const [, loss] = db.settleRankedMatch(b.userId, d.userId, 50);
  assert.equal(loss.ratingDelta, 0);
  assert.equal(loss.user.rating, 0);
});
