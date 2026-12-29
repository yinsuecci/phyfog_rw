/**

 * Network.js — Socket.io 连接（服务器权威同步）

 */

import { Auth } from './Auth.js';

export class Network {

  constructor(serverUrl) {

    this.serverUrl = serverUrl || window.location.origin;

    this.socket = null;

    /** 是否为房间创建者（仅大厅：开始游戏、返回大厅） */

    this.isHost = false;

    this.playerIndex = 0;

    this.roomCode = null;

    this.roomJoined = false;

    this.handlers = {};

    this._socketToIndex = {};

  }



  waitForConnect(timeoutMs = 15000) {

    return new Promise((resolve, reject) => {

      if (this.socket?.connected) {

        resolve();

        return;

      }

      const timer = setTimeout(() => {

        this.socket?.off('connect', onConnect);

        reject(new Error('连接服务器超时'));

      }, timeoutMs);

      const onConnect = () => {

        clearTimeout(timer);

        this.socket?.off('connect', onConnect);

        resolve();

      };

      this.socket?.on('connect', onConnect);

    });

  }



  connect(serverUrl) {

    const nextUrl = (serverUrl || this.serverUrl || window.location.origin).replace(/\/$/, '');

    if (this.socket?.connected && this.serverUrl === nextUrl) {

      return this;

    }

    this.serverUrl = nextUrl;

    if (this.socket) this.socket.disconnect();



    this.socket = io(this.serverUrl, {

      transports: ['websocket', 'polling'],

      reconnection: true,

      reconnectionAttempts: 8,

      auth: { token: Auth.getToken() || '' },

    });



    this.socket.on('connect', () => {

      this.roomJoined = false;

      this._emit('connect', { url: this.serverUrl });

    });

    this.socket.on('disconnect', (reason) => {

      this.roomJoined = false;

      this._emit('disconnect', { reason });

    });

    this.socket.on('connect_error', (err) => this._emit('connect_error', { message: err.message }));

    this.socket.on('lobby:update', (d) => this._emit('lobby:update', d));

    this.socket.on('game:start', (d) => this._emit('game:start', d));

    this.socket.on('game:paused', (d) => this._emit('game:paused', d));

    this.socket.on('game:state', (d) => this._emit('game:state', d));

    this.socket.on('game:rotation', (d) => this._emit('game:rotation', d));

    this.socket.on('game:return-lobby', () => this._emit('game:return-lobby'));

    this.socket.on('game:rejoin', (d) => this._emit('game:rejoin', d));

    this.socket.on('player:disconnected', (d) => this._emit('player:disconnected', d));

    this.socket.on('room:kicked', (d) => this._emit('room:kicked', d));

    this.socket.on('room:dissolved', (d) => this._emit('room:dissolved', d));

    this.socket.on('match:found', (d) => this._emit('match:found', d));

    this.socket.on('match:result', (d) => this._emit('match:result', d));

    return this;

  }



  on(event, fn) {

    this.handlers[event] = fn;

    return this;

  }



  _emit(event, data) {

    this.handlers[event]?.(data);

  }



  createRoom(nickname) {

    return new Promise((resolve) => {

      this.socket.emit('room:create', { nickname }, (res) => {

        if (res?.ok) {

          this.isHost = true;

          this.roomCode = res.roomCode;

          this.playerIndex = res.playerIndex;

          this.roomJoined = true;

        }

        resolve(res);

      });

    });

  }



  loadMap(mapData) {

    return new Promise((resolve) => {

      this.socket.emit('lobby:loadMap', { mapData }, (res) => resolve(res || { ok: false }));

    });

  }



  joinRoom(roomCode, nickname) {

    return new Promise((resolve) => {

      this.socket.emit('room:join', { roomCode, nickname }, (res) => {

        if (res?.ok) {

          this.isHost = res.isHost;

          this.roomCode = res.roomCode;

          this.playerIndex = res.playerIndex;

          this.roomJoined = true;

        }

        resolve(res);

      });

    });

  }



  pickSlot(slotIndex) {

    return new Promise((resolve) => {

      this.socket.emit('lobby:pickSlot', { slotIndex }, (res) => {

        if (res?.ok) {

          this.playerIndex = res.playerIndex;

        }

        resolve(res);

      });

    });

  }



  fetchRoomInfo(roomCode) {

    return new Promise((resolve) => {

      if (!this.socket?.connected) {

        resolve({ ok: false, error: '未连接' });

        return;

      }

      this.socket.emit('room:info', { roomCode }, (res) => resolve(res || { ok: false }));

    });

  }



  rejoinRoom(roomCode, nickname, playerIndex) {

    return new Promise((resolve) => {

      this.socket.emit('room:rejoin', { roomCode, nickname, playerIndex }, (res) => {

        if (res?.ok) {

          this.isHost = res.isHost;

          this.roomCode = res.roomCode;

          this.playerIndex = res.playerIndex;

          this.roomJoined = true;

        }

        resolve(res);

      });

    });

  }



  setReady(ready) {

    this.socket.emit('lobby:ready', { ready });

  }



  startGame() {

    return new Promise((resolve) => {

      this.socket.emit('game:start', (res) => resolve(res));

    });

  }



  sendAction(action, { noAck = false, timeoutMs = 5000 } = {}) {
    if (!this.socket?.connected || !this.roomJoined) {
      return Promise.resolve({ ok: false, error: '未连接到房间' });
    }

    if (noAck) {
      this.socket.emit('game:action', action);
      return Promise.resolve({ ok: true });
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: '操作超时' }), timeoutMs);
      this.socket.emit('game:action', action, (res) => {
        clearTimeout(timer);
        resolve(res ?? { ok: false, error: '无响应' });
      });
    });
  }



  pauseGame(paused) {

    this.socket.emit('game:pause', { paused });

  }



  returnToLobby() {

    this.socket.emit('game:return-lobby');

  }

  kickPlayer(targetId) {
    return new Promise((resolve) => {
      this.socket.emit('room:kick', { targetId }, (res) => resolve(res || { ok: false }));
    });
  }

  leaveRoom() {
    return new Promise((resolve) => {
      this.socket.emit('room:leave', (res) => {
        if (res?.ok) {
          this.roomJoined = false;
          this.roomCode = null;
          this.isHost = false;
        }
        resolve(res || { ok: false });
      });
    });
  }

  dissolveRoom() {
    return new Promise((resolve) => {
      this.socket.emit('room:dissolve', (res) => {
        if (res?.ok) {
          this.roomJoined = false;
          this.roomCode = null;
          this.isHost = false;
        }
        resolve(res || { ok: false });
      });
    });
  }



  enqueueMatch() {

    return new Promise((resolve) => {

      this.socket.emit('match:enqueue', (res) => resolve(res || { ok: false }));

    });

  }



  cancelMatch() {

    return new Promise((resolve) => {

      this.socket.emit('match:cancel', (res) => resolve(res || { ok: false }));

    });

  }



  reconnectWithAuth() {

    if (this.socket) {

      this.socket.disconnect();

    }

    return this.connect(this.serverUrl);

  }



  get id() {

    return this.socket?.id;

  }

}


