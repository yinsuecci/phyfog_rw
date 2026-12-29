/**
 * PhyFog Radiant War — Socket.io 房间服务器
 * 服务器权威：游戏逻辑在服务端运行，状态统一广播给所有客户端
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const db = require('./db');
const { createAuthRouter, verifyToken } = require('./authRoutes');
const { createMatchmaking } = require('./matchmaking');

const gameApiPromise = import('./serverGame.mjs');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  perMessageDeflate: { threshold: 256 },
});

db.initDb();

// Allow Electron (file://) and other clients to call /api/*
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/** @type {Set<number>} */
const onlineUserIds = new Set();

/** @type {Map<string, object>} */
const rooms = new Map();

function generateRoomCode() {
  let code;
  do {
    code = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(code));
  return code;
}

function getRoomList(room) {
  return room.players.map((p) => ({
    id: p.id,
    nickname: p.nickname,
    ready: p.ready,
    isHost: p.id === room.hostId,
    playerIndex: p.playerIndex,
    teamId: p.teamId,
    isLobbyObserver: !!p.isLobbyObserver,
    disconnected: !!p.disconnected,
  }));
}

function getSlotTeamId(room, index) {
  const slots = room.mapData?.players || [];
  const slot = slots[index];
  if (slot?.teamId != null) return Number(slot.teamId);
  const teams = room.mapData?.settings?.teams || [];
  if (teams.length) return Number(teams[index % teams.length].id);
  return (index % 2) + 1;
}

function findTeamSlot(room, teamId) {
  const maxPlayers = room.mapData?.settings?.playerCount || 8;
  const taken = new Set(
    room.players.filter((p) => !p.disconnected).map((p) => p.playerIndex)
  );
  for (let i = 0; i < maxPlayers; i++) {
    if (taken.has(i)) continue;
    if (Number(getSlotTeamId(room, i)) === Number(teamId)) return i;
  }
  return -1;
}

function getRoomSlotInfo(room) {
  if (!room.mapData) return [];
  const maxPlayers = room.mapData?.settings?.playerCount || 8;
  const taken = new Set(
    room.players
      .filter((p) => !p.disconnected && !p.isLobbyObserver && p.playerIndex != null)
      .map((p) => p.playerIndex),
  );
  const slots = [];
  for (let i = 0; i < maxPlayers; i++) {
    slots.push({
      index: i,
      teamId: getSlotTeamId(room, i),
      taken: taken.has(i),
    });
  }
  return slots;
}

function broadcastLobby(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  syncRoomHostId(room);
  io.to(roomCode).emit('lobby:update', {
    roomCode,
    players: getRoomList(room),
    slots: getRoomSlotInfo(room),
    mapName: room.mapData?.meta?.name || null,
    hasMap: !!room.mapData,
    playerCount: room.mapData?.settings?.playerCount || room.players.length,
    teams: room.mapData?.settings?.teams || [],
    gameStarted: room.gameStarted,
    isRanked: !!room.isRanked,
  });
}

function claimPlayerSlot(room, socketId, nickname, preferredIndex, userId) {
  const maxPlayers = room.mapData?.settings?.playerCount || 8;
  const nick = nickname.trim().slice(0, 16);

  const byNick = room.players.find((p) => p.nickname === nick && p.disconnected);
  if (byNick) {
    byNick.id = socketId;
    byNick.disconnected = false;
    byNick.nickname = nick;
    if (userId != null) byNick.userId = userId;
    syncRoomHostId(room);
    return byNick.playerIndex;
  }

  if (preferredIndex != null && preferredIndex >= 0 && preferredIndex < maxPlayers) {
    const occupant = room.players.find((p) => p.playerIndex === preferredIndex);
    if (!occupant) {
      room.players.push({
        id: socketId,
        nickname: nick,
        ready: true,
        playerIndex: preferredIndex,
        disconnected: false,
        userId: userId ?? null,
      });
      return preferredIndex;
    }
    if (occupant.disconnected) {
      occupant.id = socketId;
      occupant.disconnected = false;
      occupant.nickname = nick;
      if (userId != null) occupant.userId = userId;
      syncRoomHostId(room);
      return preferredIndex;
    }
  }

  const freeDisconnected = room.players.find((p) => p.disconnected);
  if (freeDisconnected) {
    freeDisconnected.id = socketId;
    freeDisconnected.disconnected = false;
    freeDisconnected.nickname = nick;
    if (userId != null) freeDisconnected.userId = userId;
    syncRoomHostId(room);
    return freeDisconnected.playerIndex;
  }

  if (!room.gameStarted && room.players.length < maxPlayers) {
    const playerIndex = room.players.length;
    room.players.push({
      id: socketId,
      nickname: nick,
      ready: false,
      playerIndex,
      disconnected: false,
      userId: userId ?? null,
    });
    return playerIndex;
  }

  return -1;
}

function getPlayerIndex(room, socketId) {
  const p = room.players.find((pl) => pl.id === socketId);
  if (!p || p.isLobbyObserver || p.playerIndex == null) return -1;
  return p.playerIndex;
}

function isRoomCreator(room, socketId) {
  syncRoomHostId(room);
  return room.hostId === socketId;
}

/** 房主断线重连后恢复 hostId（按席位 / 创建者昵称 / 账号） */
function syncRoomHostId(room) {
  if (room.players.some((p) => p.id === room.hostId && !p.disconnected)) return;

  const pick = (pred) => room.players.find((p) => !p.disconnected && p.id && pred(p));

  if (room.hostPlayerIndex != null) {
    const host = pick((p) => p.playerIndex === room.hostPlayerIndex);
    if (host) {
      room.hostId = host.id;
      return;
    }
  }
  if (room.creatorUserId != null) {
    const host = pick((p) => p.userId === room.creatorUserId);
    if (host) {
      room.hostId = host.id;
      return;
    }
  }
  if (room.creatorNickname) {
    const host = pick((p) => p.nickname === room.creatorNickname);
    if (host) {
      room.hostId = host.id;
    }
  }
}

function transferHostIfNeeded(room) {
  syncRoomHostId(room);
  if (room.players.some((p) => p.id === room.hostId && !p.disconnected)) return;

  const creatorDisconnected = room.players.some((p) => p.disconnected && (
    (room.hostPlayerIndex != null && p.playerIndex === room.hostPlayerIndex)
    || (room.creatorUserId != null && p.userId === room.creatorUserId)
    || (room.creatorNickname && p.nickname === room.creatorNickname)
  ));
  if (creatorDisconnected) return;

  const next = room.players.find((p) => !p.disconnected && p.id);
  if (next) room.hostId = next.id;
}

function removePlayerFromRoom(room, socketId) {
  const idx = room.players.findIndex((p) => p.id === socketId);
  if (idx < 0) return false;
  room.players.splice(idx, 1);
  return true;
}

function returnRoomToLobby(io, roomCode, room, gameApi) {
  if (!room) return;
  room.gameStarted = false;
  room.paused = false;
  room._returnLobbyScheduled = false;
  if (gameApi) gameApi.stopRoomGame(room);
  room.players.forEach((p) => {
    p.ready = p.isLobbyObserver ? true : false;
  });
  syncRoomHostId(room);
  io.to(roomCode).emit('game:return-lobby');
  broadcastLobby(roomCode);
}

function attachSocketUser(socket) {
  const token = socket.handshake.auth?.token;
  const payload = verifyToken(token);
  if (!payload?.userId) return;
  const user = db.findUserById(payload.userId);
  if (!user) return;
  socket.userId = user.id;
  socket.username = user.username;
  onlineUserIds.add(user.id);
}

function detachSocketUser(socket) {
  if (socket.userId != null) onlineUserIds.delete(socket.userId);
}

const matchmaking = createMatchmaking(
  () => io,
  () => rooms,
  {
    generateRoomCode,
    getRoomList,
    getSlotTeamId,
    broadcastLobby,
    gameApiPromise,
  },
);

app.use(express.json());
app.use('/api/auth', createAuthRouter(() => onlineUserIds));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/map-editor.html', (_req, res) => {
  res.sendFile(path.join(__dirname, 'map-editor.html'));
});
app.get('/admin.html', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

io.on('connection', (socket) => {
  attachSocketUser(socket);
  socket.currentRoom = null;

  socket.on('room:info', ({ roomCode }, ack) => {
    const room = rooms.get(String(roomCode || '').trim());
    if (!room) return ack?.({ ok: false, error: '房间不存在' });
    ack?.({
      ok: true,
      teams: room.mapData?.settings?.teams || [],
      slots: getRoomSlotInfo(room),
      mapName: room.mapData?.meta?.name || '自定义地图',
    });
  });

  socket.on('room:create', ({ nickname }, ack) => {
    if (!nickname?.trim()) {
      return ack?.({ ok: false, error: '需要昵称' });
    }

    const roomCode = generateRoomCode();
    const nick = nickname.trim().slice(0, 16);
    const room = {
      code: roomCode,
      hostId: socket.id,
      hostPlayerIndex: null,
      creatorNickname: nick,
      creatorUserId: socket.userId ?? null,
      mapData: null,
      players: [],
      gameStarted: false,
      paused: false,
      lastGameState: null,
      gameLogic: null,
      isRanked: false,
      _returnLobbyScheduled: false,
    };

    room.players.push({
      id: socket.id,
      nickname: nick,
      ready: false,
      playerIndex: null,
      isLobbyObserver: false,
      teamId: null,
      disconnected: false,
      userId: socket.userId ?? null,
    });

    rooms.set(roomCode, room);
    socket.currentRoom = roomCode;
    socket.join(roomCode);
    ack?.({
      ok: true,
      roomCode,
      isHost: true,
      playerIndex: null,
      isLobbyObserver: false,
    });
    broadcastLobby(roomCode);
  });

  socket.on('room:join', ({ roomCode, nickname }, ack) => {
    const room = rooms.get(roomCode);
    if (!room) return ack?.({ ok: false, error: '房间不存在' });
    if (room.gameStarted) {
      return ack?.({ ok: false, error: '游戏进行中，请刷新页面自动重连' });
    }

    room.players.push({
      id: socket.id,
      nickname: nickname.trim().slice(0, 16),
      ready: false,
      playerIndex: null,
      isLobbyObserver: false,
      teamId: null,
      disconnected: false,
      userId: socket.userId ?? null,
    });

    socket.currentRoom = roomCode;
    socket.join(roomCode);
    ack?.({
      ok: true,
      roomCode,
      isHost: room.hostId === socket.id,
      playerIndex: null,
      isLobbyObserver: false,
    });
    broadcastLobby(roomCode);
  });

  socket.on('lobby:loadMap', ({ mapData }, ack) => {
    const room = rooms.get(socket.currentRoom);
    if (!room || room.gameStarted) return ack?.({ ok: false, error: '无法载入地图' });
    if (!isRoomCreator(room, socket.id)) {
      return ack?.({ ok: false, error: '仅房主可载入地图' });
    }
    if (!mapData || !mapData.settings) {
      return ack?.({ ok: false, error: '地图数据无效' });
    }

    room.mapData = mapData;
    room.hostPlayerIndex = null;
    room.players.forEach((p) => {
      p.playerIndex = null;
      p.isLobbyObserver = false;
      p.teamId = null;
      p.ready = false;
    });
    broadcastLobby(socket.currentRoom);
    ack?.({
      ok: true,
      mapName: mapData.meta?.name || '自定义地图',
    });
  });

  socket.on('lobby:pickSlot', ({ slotIndex }, ack) => {
    const room = rooms.get(socket.currentRoom);
    if (!room || room.gameStarted) return ack?.({ ok: false, error: '无法选位' });
    if (!room.mapData) return ack?.({ ok: false, error: '请等待房主载入地图' });
    const p = room.players.find((pl) => pl.id === socket.id);
    if (!p) return ack?.({ ok: false, error: '未加入房间' });

    const maxPlayers = room.mapData?.settings?.playerCount || 8;

    if (slotIndex === 'observer') {
      p.playerIndex = null;
      p.isLobbyObserver = true;
      p.teamId = null;
      p.ready = true;
      ack?.({ ok: true, playerIndex: null, isLobbyObserver: true });
      broadcastLobby(socket.currentRoom);
      return;
    }

    const idx = Number(slotIndex);
    if (!Number.isFinite(idx) || idx < 0 || idx >= maxPlayers) {
      return ack?.({ ok: false, error: '无效席位' });
    }
    const taken = room.players.find(
      (pl) => pl.id !== socket.id && !pl.disconnected && !pl.isLobbyObserver && pl.playerIndex === idx,
    );
    if (taken) return ack?.({ ok: false, error: '该席位已被占用' });

    p.playerIndex = idx;
    p.isLobbyObserver = false;
    p.teamId = getSlotTeamId(room, idx);
    p.ready = false;
    if (room.hostPlayerIndex == null && room.hostId === socket.id) {
      room.hostPlayerIndex = idx;
    }
    ack?.({ ok: true, playerIndex: idx, isLobbyObserver: false, teamId: p.teamId });
    broadcastLobby(socket.currentRoom);
  });

  socket.on('room:rejoin', async ({ roomCode, nickname, playerIndex: preferredIndex }, ack) => {
    const room = rooms.get(roomCode);
    if (!room) return ack?.({ ok: false, error: '房间不存在' });

    const slot = claimPlayerSlot(room, socket.id, nickname, preferredIndex, socket.userId);
    if (slot < 0) return ack?.({ ok: false, error: '无可用席位' });

    socket.currentRoom = roomCode;
    socket.join(roomCode);

    syncRoomHostId(room);
    const isHost = room.hostId === socket.id;
    const gameApi = await gameApiPromise;

    if (room.gameStarted) {
      ack?.({
        ok: true,
        roomCode,
        isHost,
        playerIndex: slot,
        inGame: true,
        paused: room.paused,
      });

      socket.emit('game:rejoin', {
        mapData: room.mapData,
        players: getRoomList(room),
        state: room.gameLogic ? gameApi.getRejoinState(room, slot) : room.lastGameState,
        paused: room.paused,
        playerIndex: slot,
        isRanked: !!room.isRanked,
      });

      broadcastLobby(roomCode);
      return;
    }

    ack?.({ ok: true, roomCode, isHost, playerIndex: slot, inGame: false });
    broadcastLobby(roomCode);
  });

  socket.on('match:enqueue', (ack) => {
    matchmaking.enqueue(socket, ack);
  });

  socket.on('match:cancel', (ack) => {
    matchmaking.cancel(socket, ack);
  });

  socket.on('lobby:ready', ({ ready }) => {
    const room = rooms.get(socket.currentRoom);
    if (!room) return;
    const p = room.players.find((pl) => pl.id === socket.id);
    if (!p) return;
    if (!room.mapData && !p.isLobbyObserver) return;
    p.ready = !!ready;
    broadcastLobby(socket.currentRoom);
  });

  socket.on('room:kick', ({ targetId }, ack) => {
    const room = rooms.get(socket.currentRoom);
    if (!room || room.gameStarted) return ack?.({ ok: false, error: '无法踢人' });
    if (!isRoomCreator(room, socket.id)) return ack?.({ ok: false, error: '仅房主可踢人' });
    if (!targetId || targetId === socket.id) return ack?.({ ok: false, error: '无效目标' });
    const target = room.players.find((p) => p.id === targetId);
    if (!target) return ack?.({ ok: false, error: '玩家不在房间' });

    removePlayerFromRoom(room, targetId);
    const targetSocket = io.sockets.sockets.get(targetId);
    if (targetSocket) {
      targetSocket.emit('room:kicked', { message: '你已被房主移出房间' });
      targetSocket.leave(socket.currentRoom);
      targetSocket.currentRoom = null;
    }
    broadcastLobby(socket.currentRoom);
    ack?.({ ok: true });
  });

  socket.on('room:leave', (ack) => {
    const roomCode = socket.currentRoom;
    const room = rooms.get(roomCode);
    if (!room) return ack?.({ ok: false, error: '不在房间中' });

    removePlayerFromRoom(room, socket.id);
    socket.leave(roomCode);
    socket.currentRoom = null;

    if (room.players.filter((p) => !p.disconnected).length === 0) {
      gameApiPromise.then((gameApi) => gameApi.stopRoomGame(room));
      rooms.delete(roomCode);
    } else {
      transferHostIfNeeded(room);
      broadcastLobby(roomCode);
    }
    ack?.({ ok: true });
  });

  socket.on('room:dissolve', async (ack) => {
    const roomCode = socket.currentRoom;
    const room = rooms.get(roomCode);
    if (!room) return ack?.({ ok: false, error: '不在房间中' });
    if (!isRoomCreator(room, socket.id)) return ack?.({ ok: false, error: '仅房主可解散房间' });

    if (room.gameStarted) {
      const gameApi = await gameApiPromise;
      gameApi.stopRoomGame(room);
    }
    io.to(roomCode).emit('room:dissolved', { message: '房间已解散' });
    rooms.delete(roomCode);
    socket.leave(roomCode);
    socket.currentRoom = null;
    ack?.({ ok: true });
  });

  socket.on('game:start', async (ack) => {
    const room = rooms.get(socket.currentRoom);
    if (!room || !isRoomCreator(room, socket.id)) {
      return ack?.({ ok: false, error: '仅房间创建者可开始' });
    }
    if (room.isRanked) {
      return ack?.({ ok: false, error: '排位对局由系统自动开始' });
    }
    if (!room.mapData) {
      return ack?.({ ok: false, error: '请先载入地图' });
    }
    const fighters = room.players.filter(
      (p) => !p.disconnected && !p.isLobbyObserver && p.playerIndex != null,
    );
    if (fighters.length < 1) {
      return ack?.({ ok: false, error: '至少需要一名玩家选择 P 席位' });
    }
    if (!fighters.every((p) => p.ready)) {
      return ack?.({ ok: false, error: '尚有玩家未准备' });
    }

    try {
      const gameApi = await gameApiPromise;
      room.gameStarted = true;
      room.paused = false;
      room._returnLobbyScheduled = false;
      await gameApi.startRoomGame(room);
      gameApi.broadcastFullState(io, socket.currentRoom, room);

      io.to(socket.currentRoom).emit('game:start', {
        mapData: room.mapData,
        players: getRoomList(room),
        state: room.lastGameState,
        isRanked: false,
      });

      ack?.({ ok: true });
    } catch (err) {
      room.gameStarted = false;
      console.error('[game:start]', err);
      ack?.({ ok: false, error: '服务器启动游戏失败: ' + (err.message || err) });
    }
  });

  socket.on('game:pause', async ({ paused }) => {
    const room = rooms.get(socket.currentRoom);
    if (!room || !room.gameStarted) return;
    if (getPlayerIndex(room, socket.id) < 0) return;

    const gameApi = await gameApiPromise;
    gameApi.setRoomPaused(room, paused);
    io.to(socket.currentRoom).emit('game:paused', { paused: room.paused });
    gameApi.broadcastFullState(io, socket.currentRoom, room);
  });

  socket.on('game:action', async (action, ack) => {
    const room = rooms.get(socket.currentRoom);
    if (!room || !room.gameStarted) {
      ack?.({ ok: false, error: '未在对局中' });
      return;
    }

    const playerIndex = getPlayerIndex(room, socket.id);
    if (playerIndex < 0) {
      ack?.({ ok: false, error: '未加入房间' });
      return;
    }

    const gameApi = await gameApiPromise;
    const result = gameApi.handleRoomAction(room, playerIndex, action);
    if (result.ok) {
      if (action.type === 'rotateSync') {
        gameApi.broadcastPlayerRotation(io, socket.currentRoom, room, playerIndex);
      } else {
        gameApi.broadcastFullState(io, socket.currentRoom, room);
      }
    }
    if (action.type === 'rotateSync') {
      ack?.(result.ok ? { ok: true } : result);
    } else {
      ack?.(result);
    }
  });

  socket.on('game:return-lobby', async () => {
    const room = rooms.get(socket.currentRoom);
    if (!room) return;
    const gameApi = await gameApiPromise;
    const canReturn = isRoomCreator(room, socket.id)
      || (room.gameLogic?.winner != null);
    if (!canReturn) return;
    returnRoomToLobby(io, socket.currentRoom, room, gameApi);
  });

  socket.on('disconnect', async () => {
    matchmaking.removeSocketFromQueue(socket.id);
    detachSocketUser(socket);

    if (!socket.currentRoom) return;
    const room = rooms.get(socket.currentRoom);
    if (!room) return;

    const player = room.players.find((p) => p.id === socket.id);
    if (player) {
      player.disconnected = true;
      player.id = null;
    }

    const activeCount = room.players.filter((p) => !p.disconnected).length;
    if (activeCount === 0) {
      const gameApi = await gameApiPromise;
      gameApi.stopRoomGame(room);
      rooms.delete(socket.currentRoom);
      return;
    }

    io.to(socket.currentRoom).emit('player:disconnected', {
      message: '有玩家断线（可刷新重连）',
    });
    broadcastLobby(socket.currentRoom);
  });
});

gameApiPromise.then((gameApi) => {
  const ms = gameApi.getTickMs();
  console.log(`[PhyFog] Server game loop ${Math.round(1000 / ms)} Hz`);
  setInterval(() => {
    gameApi.tickRooms(rooms, io, broadcastLobby);
    matchmaking.processRankedRewards(rooms, io);
  }, ms);
});

server.listen(PORT, () => {
  console.log(`PhyFog server running at http://localhost:${PORT}`);
});
