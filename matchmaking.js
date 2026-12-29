/**
 * matchmaking.js — 随机匹配队列、排位结算
 */
const fs = require('fs');
const path = require('path');
const db = require('./db');

const COINS_PER_WIN = 50;
const RANKED_MAP_PATH = path.join(__dirname, 'maps', 'rankedMap.json');

let rankedMapCache = null;

function getRankedMap() {
  if (!rankedMapCache) {
    rankedMapCache = JSON.parse(fs.readFileSync(RANKED_MAP_PATH, 'utf8'));
  }
  return rankedMapCache;
}

function createMatchmaking(getIo, getRooms, deps) {
  const {
    generateRoomCode,
    getRoomList,
    getSlotTeamId,
    broadcastLobby,
    gameApiPromise,
  } = deps;

  /** @type {Map<number, { socketId: string, userId: number, username: string, rating: number }>} */
  const queueByUser = new Map();

  function removeFromQueue(userId) {
    if (userId != null) queueByUser.delete(Number(userId));
  }

  function removeSocketFromQueue(socketId) {
    for (const [uid, entry] of queueByUser) {
      if (entry.socketId === socketId) queueByUser.delete(uid);
    }
  }

  function getQueueSize() {
    return queueByUser.size;
  }

  async function autoStartRankedRoom(roomCode, room) {
    room.players.forEach((p) => { p.ready = true; });
    const gameApi = await gameApiPromise;
    room.gameStarted = true;
    room.paused = false;
    await gameApi.startRoomGame(room);
    gameApi.broadcastFullState(getIo(), roomCode, room);
    getIo().to(roomCode).emit('game:start', {
      mapData: room.mapData,
      players: getRoomList(room),
      state: room.lastGameState,
      isRanked: true,
    });
  }

  async function createRankedMatch(entry1, entry2, setCurrentRoom) {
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
      creatorNickname: entry1.nickname,
      creatorUserId: entry1.userId ?? null,
      mapData,
      players: [],
      gameStarted: false,
      paused: false,
      lastGameState: null,
      gameLogic: null,
      isRanked: true,
      rankedRewardsApplied: false,
      _returnLobbyScheduled: false,
    };

    const slots = [0, 1];
    [entry1, entry2].forEach((entry, i) => {
      const slot = slots[i];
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
    setCurrentRoom(s1, roomCode);
    setCurrentRoom(s2, roomCode);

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
    await autoStartRankedRoom(roomCode, room);
    return true;
  }

  function tryMatchmake(setCurrentRoom) {
    const entries = [...queueByUser.values()];
    while (entries.length >= 2) {
      const a = entries.shift();
      const b = entries.shift();
      queueByUser.delete(a.userId);
      queueByUser.delete(b.userId);
      createRankedMatch(a, b, setCurrentRoom).catch((err) => {
        console.error('[matchmaking]', err);
      });
    }
  }

  function enqueue(socket, ack) {
    if (!socket.userId) return ack?.({ ok: false, error: '请先登录后再随机匹配' });
    if (socket.currentRoom) return ack?.({ ok: false, error: '已在房间中' });

    const user = db.findUserById(socket.userId);
    if (!user) return ack?.({ ok: false, error: '用户不存在' });

    removeFromQueue(socket.userId);
    queueByUser.set(socket.userId, {
      socketId: socket.id,
      userId: socket.userId,
      username: socket.username || user.username,
      rating: user.rating ?? db.INITIAL_RATING,
    });

    ack?.({ ok: true, status: 'waiting', queueSize: getQueueSize() });
    tryMatchmake((sock, code) => { sock.currentRoom = code; });
  }

  function cancel(socket, ack) {
    removeFromQueue(socket.userId);
    ack?.({ ok: true });
  }

  function applyRankedRewards(room, io) {
    if (!room.isRanked || room.rankedRewardsApplied || room.gameLogic?.winner == null) return;
    room.rankedRewardsApplied = true;

    const winnerIdx = room.gameLogic.winner;
    const rankedPlayers = room.players.filter((p) => p.userId != null && !p.disconnected);
    if (rankedPlayers.length < 2) return;

    const winnerEntry = rankedPlayers.find((p) => p.playerIndex === winnerIdx)
      || rankedPlayers.find((p) => {
        const gp = room.gameLogic.players[p.playerIndex];
        return gp?.alive;
      });
    const loserEntry = rankedPlayers.find((p) => p.playerIndex !== winnerEntry?.playerIndex);
    if (!winnerEntry || !loserEntry) return;

    const winnerUser = db.findUserById(winnerEntry.userId);
    const loserUser = db.findUserById(loserEntry.userId);
    if (!winnerUser || !loserUser) return;

    const delta = db.computeRankDelta(winnerUser.rating, loserUser.rating);
    const newWinner = db.updateUser(winnerUser.id, {
      rating: winnerUser.rating + delta,
      coins: (winnerUser.coins ?? 0) + COINS_PER_WIN,
    });
    const newLoser = db.updateUser(loserUser.id, {
      rating: Math.max(0, loserUser.rating - delta),
    });

    const payloadFor = (player, result, isWinner) => {
      if (!player.id) return;
      io.to(player.id).emit('match:result', {
        isRanked: true,
        win: isWinner,
        ratingDelta: isWinner ? delta : -delta,
        coinsDelta: isWinner ? COINS_PER_WIN : 0,
        user: result,
      });
    };

    payloadFor(winnerEntry, newWinner, true);
    payloadFor(loserEntry, newLoser, false);
  }

  function processRankedRewards(rooms, io) {
    for (const room of rooms.values()) {
      if (!room.isRanked || room.rankedRewardsApplied) continue;
      if (!room.gameLogic || room.gameLogic.winner == null) continue;
      applyRankedRewards(room, io);
    }
  }

  return {
    enqueue,
    cancel,
    removeFromQueue,
    removeSocketFromQueue,
    processRankedRewards,
    getQueueSize,
  };
}

module.exports = { createMatchmaking, COINS_PER_WIN };
