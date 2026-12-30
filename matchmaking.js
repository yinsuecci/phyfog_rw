/**
 * matchmaking.js — 随机匹配队列、排位结算
 */
const fs = require('fs');
const path = require('path');
const db = require('./db');

const COINS_PER_WIN = 50;
const RECONNECT_MS = 45_000;
const RANKED_MAP_PATH = path.join(__dirname, 'maps', 'rankedMap.json');

const rankedMap = JSON.parse(fs.readFileSync(RANKED_MAP_PATH, 'utf8'));
const SPAWN_ROWS = [13, 16, 23, 26];

function getRankedMap() {
  const map = structuredClone(rankedMap);
  const row = SPAWN_ROWS[Math.floor(Math.random() * SPAWN_ROWS.length)];
  map.players[0].y = row;
  map.players[1].y = map.settings.gridSize - 1 - row;
  return map;
}

function ratingWindow(waitMs) {
  return waitMs >= 20_000 ? Infinity : 100 * (1 + Math.floor(waitMs / 5_000));
}

// Discovery never claims the seat. Recheck the same conditions on room:rejoin.
function rankedResume(room, player) {
  if (room.gameLogic?.winner != null || room.rankedRewardsApplied) {
    return { ok: false, isRanked: true, error: '排位已结束，请稍后重新匹配' };
  }
  if (!player.disconnected) {
    return { ok: false, isRanked: true, retryable: true, error: '原连接仍在线，请稍后重连' };
  }
  if (player.reconnectUntil > Date.now()) {
    return { ok: true, resume: true, roomCode: room.code, playerIndex: player.playerIndex };
  }
  return { ok: false, isRanked: true, error: '排位重连已超时' };
}

function createMatchmaking(getIo, getRooms, deps) {
  const {
    generateRoomCode,
    getRoomList,
    getSlotTeamId,
    broadcastLobby,
    gameApiPromise,
  } = deps;

  const queueByUser = new Map();
  let nextQueueCheck = 0;

  function removeSocketFromQueue(socketId) {
    for (const [uid, entry] of queueByUser) {
      if (entry.socketId === socketId) queueByUser.delete(uid);
    }
  }

  function getQueueSize() {
    return queueByUser.size;
  }

  async function autoStartRankedRoom(roomCode, room) {
    const gameApi = await gameApiPromise;
    await gameApi.startRoomGame(room);
    gameApi.broadcastFullState(getIo(), roomCode, room);
    getIo().to(roomCode).emit('game:start', {
      mapData: room.mapData,
      players: getRoomList(room),
      state: room.lastGameState,
      isRanked: true,
    });
  }

  async function createRankedMatch(entry1, entry2) {
    const io = getIo();
    const rooms = getRooms();
    const s1 = io.sockets.sockets.get(entry1.socketId);
    const s2 = io.sockets.sockets.get(entry2.socketId);
    if (!s1?.connected || !s2?.connected) return false;

    const mapData = getRankedMap();
    const roomCode = generateRoomCode();
    const room = {
      code: roomCode,
      hostId: entry1.socketId,
      hostPlayerIndex: 0,
      creatorNickname: entry1.username,
      creatorUserId: entry1.userId ?? null,
      mapData,
      players: [],
      gameStarted: true,
      paused: false,
      lastGameState: null,
      gameLogic: null,
      isRanked: true,
      rankedRewardsApplied: false,
      _returnLobbyScheduled: false,
    };

    [entry1, entry2].forEach((entry, slot) => {
      room.players.push({
        id: entry.socketId,
        nickname: entry.username,
        ready: true,
        playerIndex: slot,
        isLobbyObserver: false,
        teamId: getSlotTeamId(room, slot),
        disconnected: false,
        userId: entry.userId,
      });
    });

    rooms.set(roomCode, room);
    s1.join(roomCode);
    s2.join(roomCode);
    s1.currentRoom = roomCode;
    s2.currentRoom = roomCode;

    s1.emit('match:found', {
      roomCode,
      playerIndex: 0,
      isHost: true,
      isRanked: true,
    });
    s2.emit('match:found', {
      roomCode,
      playerIndex: 1,
      isHost: false,
      isRanked: true,
    });

    broadcastLobby(roomCode);
    try {
      await autoStartRankedRoom(roomCode, room);
    } catch (err) {
      closeRankedRoom(room, '排位启动失败，请重新匹配');
      throw err;
    }
    return true;
  }

  function tryMatchmake(now) {
    nextQueueCheck = now + 1000;
    const sockets = getIo().sockets.sockets;
    for (const entry of queueByUser.values()) {
      const socket = sockets.get(entry.socketId);
      if (!socket?.connected || socket.currentRoom) queueByUser.delete(entry.userId);
    }
    // Oldest player has priority. Only compare later entries, whose wait is shorter.
    const entries = [...queueByUser.values()];
    for (let i = 0; i < entries.length - 1; i++) {
      const a = entries[i];
      if (!queueByUser.has(a.userId)) continue;
      let b = null;
      let best = Infinity;
      const limit = ratingWindow(now - a.queuedAt);
      for (let j = i + 1; j < entries.length; j++) {
        const candidate = entries[j];
        if (!queueByUser.has(candidate.userId)) continue;
        const gap = Math.abs(candidate.rating - a.rating);
        if (gap <= limit && gap < best) {
          b = candidate;
          best = gap;
          if (gap === 0) break;
        }
      }
      if (!b) continue;
      queueByUser.delete(a.userId);
      queueByUser.delete(b.userId);
      createRankedMatch(a, b).catch((err) => {
        console.error('[matchmaking]', err);
      });
    }
  }

  function enqueue(socket, ack) {
    if (!socket.userId) return ack?.({ ok: false, error: '请先登录后再随机匹配' });
    if (socket.currentRoom) return ack?.({ ok: false, error: '已在房间中' });

    const user = db.findUserById(socket.userId);
    if (!user) return ack?.({ ok: false, error: '用户不存在' });
    for (const room of getRooms().values()) {
      if (!room.isRanked) continue;
      const player = room.players.find(p => p.userId === user.id);
      if (player) return ack?.(rankedResume(room, player));
    }
    const existing = queueByUser.get(user.id);
    if (existing && existing.socketId !== socket.id) {
      return ack?.({ ok: false, error: '此账号已在匹配中' });
    }
    if (existing) return ack?.({ ok: true, status: 'waiting', queueSize: getQueueSize() });

    const now = Date.now();
    queueByUser.set(socket.userId, {
      socketId: socket.id,
      userId: socket.userId,
      username: socket.username || user.username,
      rating: user.rating ?? db.INITIAL_RATING,
      queuedAt: now,
    });

    ack?.({ ok: true, status: 'waiting', queueSize: getQueueSize() });
    if (queueByUser.size > 1) tryMatchmake(now);
  }

  function cancel(socket, ack) {
    if (queueByUser.get(socket.userId)?.socketId === socket.id) queueByUser.delete(socket.userId);
    ack?.({ ok: true });
  }

  function closeRankedRoom(room, message = '排位已结束，可重新匹配') {
    const io = getIo();
    io.to(room.code).emit('room:dissolved', { isRanked: true, message });
    for (const player of room.players) {
      const socket = io.sockets.sockets.get(player.id);
      if (socket?.currentRoom !== room.code) continue;
      socket.leave(room.code);
      socket.currentRoom = null;
    }
    getRooms().delete(room.code);
  }

  function settle(room, now) {
    const winner = room.players.find(p => p.playerIndex === room.gameLogic.winner);
    const loser = room.players.find(p => p !== winner);
    let results;
    try {
      results = db.settleRankedMatch(winner.userId, loser.userId, COINS_PER_WIN);
    } catch (err) {
      room.retryAt = now + 5000;
      console.error('[ranked:settle]', room.code, err.code || err.name);
      return;
    }
    room.rankedRewardsApplied = true;
    room.closeAt = now + 6000;
    [winner, loser].forEach((player, i) => {
      if (!player.id) return;
      getIo().to(player.id).emit('match:result', {
        isRanked: true, reason: room.resultReason || 'win', ...results[i],
      });
    });
  }

  function forfeit(room, player, reason) {
    if (room.gameLogic.winner != null) return;
    room.resultReason = reason;
    room.gameLogic.winner = room.players.find(p => p !== player).playerIndex;
  }

  function tick(gameApi, now = Date.now()) {
    if (queueByUser.size > 1 && now >= nextQueueCheck) tryMatchmake(now);
    for (const room of getRooms().values()) {
      if (!room.isRanked || !room.gameLogic) continue;
      if (room.rankedRewardsApplied) {
        if (room.closeAt <= now) closeRankedRoom(room);
        continue;
      }
      if (room.gameLogic.winner == null) {
        const offline = room.players.find(p => p.disconnected && p.reconnectUntil <= now);
        if (!offline) continue;
        if (room.players.every(p => p.disconnected)) {
          if (room.players.every(p => p.reconnectUntil <= now)) closeRankedRoom(room);
          continue;
        }
        forfeit(room, offline, 'timeout');
      }
      if (room.retryAt > now) continue;
      if (room.resultReason && !room.retryAt) gameApi.broadcastFullState(getIo(), room.code, room);
      settle(room, now);
    }
  }

  return {
    enqueue,
    cancel,
    removeSocketFromQueue,
    forfeit,
    tick,
    getQueueSize,
  };
}

module.exports = { createMatchmaking, rankedResume, COINS_PER_WIN, RECONNECT_MS };
