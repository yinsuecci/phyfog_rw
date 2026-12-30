/**
 * GameLogic.js — 游戏状态（客户端仅用于渲染；权威计算在服务器 serverGame.mjs）
 */
import { BANDS, BUILD_COSTS, SIM_BUILD_COSTS, cellKey, normalizeAngle, INVULNERABLE_TYPES, DEFAULT_FIRE_COOLDOWN, roundStat, OPTICS_UV_UPGRADE_COST, formatStat, CLASSIC_RULES } from './constants.js';
import { RayCaster } from './RayCaster.js';
import { VisionGrid } from './VisionGrid.js';
import { traceSimulationFan, lineLengthCells, SIM_OPTIC_TYPES } from './simulationOptics.js';
import { packRayForSync } from './raySync.js';
import { migrateMirrorTangentToFace } from './mirrorUtils.js';
import {
  fogTowerLevel, fogTowerRadius, fogTowerUpgradeCost, cellInFogRadius,
  findFogTowerByOwner, fogTowerBlocksBuildAt, enemyFogTowerOwnerAt,
} from './fogTowerUtils.js';
import { normalizeMediumDistribution, defaultMediumDistribution, getRefractiveIndexAt } from './mediumOptics.js';
import { createSoundWave, advanceSoundWave } from './soundWave.js';

export class GameLogic {
  constructor(mapData, network) {
    this.network = network;
    this.mapData = mapData;
    this.gridSize = mapData.settings.gridSize;
    this.cellSize = mapData.settings.cellSize;
    this.visibilityRange = mapData.settings.visibilityRange || 5;
    this.winConditions = mapData.settings.winConditions || mapData.winConditions || {
      captureAllBeacons: true,
      destroyEnemyMainTower: true,
    };
    this.teams = mapData.settings?.teams || [];
    this.physicsMode = mapData.settings?.physicsMode || mapData.physicsMode || 'classic';
    this.simulationSettings = {
      ...(mapData.settings?.simulationSettings || mapData.simulationSettings || {}),
    };
    this.simOptics = [];
    this.mediumDistribution = defaultMediumDistribution();
    this.cells = {};
    this.beacons = [];
    this.players = [];
    this.gameTime = 0;
    this.paused = false;
    this.activeRays = [];
    this.activeSoundWaves = [];
    this.winner = null;
    this.messages = [];
    this._liveSight = new Map();
    this._deploying = new Set();
    this._chargeOrder = 0;
    this._lastReserveSecond = 0;
    this._initFromMap();
    this._loadSimOpticsFromMap();
    this._loadMediumFromMap();
    this.rayCaster = new RayCaster({
      gridSize: this.gridSize,
      cells: this.cells,
      players: this.players,
      beacons: this.beacons,
      isAlly: (a, b) => this.isAlly(a, b),
      getVisionGrid: (idx) => this.players[idx]?.visionGrid,
      canSee: (idx, x, y) => this.canSee(idx, x, y),
      mediumDistribution: this.mediumDistribution,
    });
  }

  /** RayCaster 持有 cells/players 引用；快照替换对象后须同步 */
  _syncRayCasterCtx() {
    if (!this.rayCaster) return;
    this.rayCaster.ctx.gridSize = this.gridSize;
    this.rayCaster.ctx.cells = this.cells;
    this.rayCaster.ctx.players = this.players;
    this.rayCaster.ctx.beacons = this.beacons;
    this.rayCaster.ctx.mediumDistribution = this.mediumDistribution;
    this.rayCaster.invalidateMirrors();
  }

  isSimulation() {
    return this.physicsMode === 'simulation';
  }

  isClassic() {
    return !this.isSimulation();
  }

  _loadSimOpticsFromMap() {
    const list = this.mapData.simOptics || [];
    this.simOptics = list.map((el, i) => ({
      ...el,
      id: el.id || `sim_${i + 1}`,
      focal: el.focal != null ? Number(el.focal) : undefined,
    }));
  }

  _loadMediumFromMap() {
    this.mediumDistribution = normalizeMediumDistribution(
      this.mapData.mediumDistribution,
      this.gridSize,
    );
  }

  _simTraceCtx() {
    return {
      gridSize: this.gridSize,
      cells: this.cells,
      players: this.players,
      simOptics: this.simOptics,
      mediumDistribution: this.mediumDistribution,
      intersectionMode: false,
      isAlly: (a, b) => this.isAlly(a, b),
    };
  }

  _initFromMap() {
    const md = this.mapData;
    (md.elements || []).forEach(el => {
      if (SIM_OPTIC_TYPES.has(el.type)) return;
      const key = cellKey(el.x, el.y);
      const copy = { ...el, maxHp: roundStat(el.hp ?? 100), hp: roundStat(el.hp ?? 100) };
      if (copy.type === 'mirror' || copy.type === 'lens') {
        copy.invulnerable = true;
        if (el.uvGrade) copy.uvGrade = true;
        if (copy.type === 'mirror') {
          let angle = normalizeAngle(copy.angle ?? 0);
          if (this.isClassic()) {
            const ver = parseFloat(String(md.version || '1.3'));
            if (ver < 1.4) angle = migrateMirrorTangentToFace(angle);
          }
          copy.angle = angle;
        }
      }
      if (copy.type === 'attack_tower' && copy.owner == null) {
        copy.owner = null;
      }
      if (copy.type === 'solar') {
        if (copy.owner == null) copy.owner = null;
        copy.playerBuilt = copy.playerBuilt ?? false;
        if (el.conversionRate != null) copy.conversionRate = Number(el.conversionRate);
        else if (el.conversionEnergy != null) copy.conversionRate = Number(el.conversionEnergy) / 100;
      }
      this.cells[key] = copy;
    });

    const beaconList = md.beacons?.length
      ? md.beacons
      : (md.elements || []).filter(e => e.type === 'beacon');
    beaconList.forEach(b => {
      const key = cellKey(b.x, b.y);
      if (!this.cells[key]) {
        this.cells[key] = {
          type: 'beacon', x: b.x, y: b.y,
          activationThreshold: b.activationThreshold || 10,
        };
      }
      const threshold = b.activationThreshold || 10;
      this.beacons.push({
        key, x: b.x, y: b.y, owner: null,
        activationThreshold: threshold,
        lastCaptureEnergy: threshold,
      });
    });

    const mapPlayers = md.players || [];
    const count = Math.max(mapPlayers.length, md.settings?.playerCount || 2);
    const teams = this.teams.length ? this.teams : [{ id: 1 }, { id: 2 }];
    const teamColor = (teamId) => teams.find((t) => t.id === teamId)?.color;

    for (let i = 0; i < count; i++) {
      const mp = mapPlayers[i] || mapPlayers[0] || { x: 10, y: 10, angle: 0, hp: 100, color: '#3b82f6' };
      const teamId = Number(mp.teamId ?? mp.team ?? teams[i % teams.length].id);
      this.players.push({
        id: mp.id ?? i + 1,
        playerIndex: i,
        teamId,
        nickname: `P${i + 1}`,
        towerX: mp.x,
        towerY: mp.y,
        angle: mp.angle ?? 0,
        hp: roundStat(mp.hp ?? 100),
        maxHp: roundStat(mp.hp ?? 100),
        energy: roundStat(md.settings?.initialEnergy ?? 100),
        alive: true,
        color: mp.color || teamColor(teamId) || ['#3b82f6', '#ef4444', '#22c55e', '#f59e0b'][i],
        activeTower: { type: 'main' },
        capturedTowers: [],
        fireCooldownSec: md.settings?.fireCooldown ?? DEFAULT_FIRE_COOLDOWN,
        fireCooldownUntil: 0,
        visionGrid: new VisionGrid(this.gridSize),
        sharedVisionFrom: new Set(),
        radioPing: null,
        radioSentPing: null,
        isObserver: false,
        surrenderVote: false,
        relocateCount: 0,
        solarBuildCount: 0,
        mainRepairCount: 0,
        mainRepairUntil: 0,
        lastFireCdSec: DEFAULT_FIRE_COOLDOWN,
        tempVision: {},
        gammaCharge: null,
        fogRebuildAt: 0,
      });
      this._initVision(i);
    }
  }

  setNicknames(lobbyPlayers) {
    lobbyPlayers.forEach((lp) => {
      if (lp.playerIndex == null || lp.isLobbyObserver) return;
      const p = this.players[lp.playerIndex];
      if (p) p.nickname = lp.nickname;
    });
  }

  /** 大厅选位：开局前将观察者标记为全盘视野（预留） */
  applyLobbyRoles(_lobbyPlayers) {
    if (!this.isClassic()) return;
  }

  /** 初始化 / 刷新玩家视野二维数组 */
  _initVision(playerIdx) {
    const p = this.players[playerIdx];
    if (!p) return;
    const vg = p.visionGrid || new VisionGrid(this.gridSize);
    vg.reset();
    const pos = this.getActiveTowerPos(playerIdx);
    vg.revealCircle(pos.x, pos.y, this.visibilityRange);
    this._ensureOwnTowersVisible(playerIdx, vg);
    p.visionGrid = vg;
  }

  /** 自己的主光塔、控制塔与已占信标视野 */
  _ensureOwnTowersVisible(playerIdx, vg) {
    const p = this.players[playerIdx];
    vg.set(p.towerX, p.towerY, true);
    const pos = this.getActiveTowerPos(playerIdx);
    vg.set(pos.x, pos.y, true);
    this._refreshBeaconVision(playerIdx, vg);
  }

  _refreshBeaconVision(playerIdx, vg = null) {
    const p = this.players[playerIdx];
    const grid = vg || p?.visionGrid;
    if (!grid) return;
    const r = CLASSIC_RULES.BEACON_VISION_RADIUS ?? 3;
    this.beacons.forEach((b) => {
      if (b.owner === playerIdx) grid.revealCircle(b.x, b.y, r);
    });
  }

  getSolarBuildCost(playerIdx) {
    const p = this.players[playerIdx];
    const built = p?.solarBuildCount ?? 0;
    return roundStat(BUILD_COSTS.solar.baseCost + built * (CLASSIC_RULES.SOLAR_COST_INCREMENT ?? 5));
  }

  _revealCell(playerIdx, x, y) {
    const p = this.players[playerIdx];
    if (!p?.visionGrid) return;
    p.visionGrid.set(x, y, true);
    this._ensureOwnTowersVisible(playerIdx, p.visionGrid);
  }

  _revealKey(playerIdx, key) {
    const [x, y] = key.split(',').map(Number);
    this._revealCell(playerIdx, x, y);
  }

  _applyVisionReveal(shooterIdx, key, bandId) {
    if (bandId !== 'infrared' || !this.isClassic()) {
      this._revealKey(shooterIdx, key);
      return;
    }
    const [x, y] = key.split(',').map(Number);
    const p = this.players[shooterIdx];
    if (!p) return;
    p.visionGrid.set(x, y, true);
    const inFog = enemyFogTowerOwnerAt(this, shooterIdx, x, y) != null;
    p.tempVision[key] = this.gameTime + (inFog ? CLASSIC_RULES.FOG_TOWER_INFRARED_VISION_SEC : CLASSIC_RULES.SCAN_SEC);
  }

  getActiveTowerPos(playerIdx) {
    const p = this.players[playerIdx];
    if (p.activeTower?.type === 'attack' && p.activeTower.key) {
      const el = this.cells[p.activeTower.key];
      if (el) return { x: el.x, y: el.y, angle: el.angle ?? 0 };
    }
    return { x: p.towerX, y: p.towerY, angle: p.angle };
  }

  isAlly(a, b) {
    if (a === b) return true;
    const pa = this.players[a];
    const pb = this.players[b];
    if (!pa || !pb) return false;
    return pa.teamId === pb.teamId;
  }

  rotate(playerIdx, delta) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused || p.gammaCharge) return { ok: false, error: '无法旋转' };
    if (p.activeTower?.type === 'attack' && p.activeTower.key) {
      const el = this.cells[p.activeTower.key];
      if (el) el.angle = normalizeAngle((el.angle || 0) + delta);
    } else {
      p.angle = normalizeAngle(p.angle + delta);
    }
    return { ok: true };
  }

  /** 读取当前瞄准角度（主塔或正在控制的进攻塔） */
  getAimRotation(playerIdx) {
    const p = this.players[playerIdx];
    if (!p) return null;
    if (p.activeTower?.type === 'attack' && p.activeTower.key) {
      const el = this.cells[p.activeTower.key];
      return { towerKey: p.activeTower.key, angle: normalizeAngle(el?.angle ?? 0) };
    }
    return { towerKey: null, angle: normalizeAngle(p.angle ?? 0) };
  }

  /** 保存本地玩家整组旋转（快照后恢复，避免被服务器覆盖） */
  captureRotationSnapshot(playerIdx) {
    const p = this.players[playerIdx];
    if (!p) return null;
    const snap = { mainAngle: normalizeAngle(p.angle ?? 0) };
    Object.entries(this.cells).forEach(([key, el]) => {
      if (el.type === 'attack_tower' && el.owner === playerIdx) {
        if (!snap.attackTowers) snap.attackTowers = {};
        snap.attackTowers[key] = normalizeAngle(el.angle ?? 0);
      }
    });
    return snap;
  }

  restoreRotationSnapshot(playerIdx, snap) {
    if (!snap) return;
    const p = this.players[playerIdx];
    if (!p) return;
    p.angle = p.gammaCharge?.angle ?? snap.mainAngle;
    if (snap.attackTowers) {
      Object.entries(snap.attackTowers).forEach(([key, angle]) => {
        if (this.cells[key]) this.cells[key].angle = angle;
      });
    }
  }

  /** 服务器：应用客户端上报的绝对角度 */
  syncRotation(playerIdx, { angle, towerKey }) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused || p.gammaCharge) return { ok: false, error: '无法旋转' };
    const a = normalizeAngle(angle);
    if (towerKey) {
      if (!this._ownsAttackTower(playerIdx, towerKey)) {
        return { ok: false, error: '无权控制该塔' };
      }
      const el = this.cells[towerKey];
      if (!el) return { ok: false, error: '塔不存在' };
      el.angle = a;
    } else {
      p.angle = a;
    }
    return { ok: true };
  }

  /** 其他玩家旋转广播（不影响本地玩家） */
  applyRemoteRotation(playerIdx, { angle, towerKey }) {
    const p = this.players[playerIdx];
    if (!p || p.gammaCharge) return;
    const a = normalizeAngle(angle);
    if (towerKey) {
      const el = this.cells[towerKey];
      if (el) el.angle = a;
    } else {
      p.angle = a;
    }
  }

  /** 主光塔易位：首次 40J，每次再 +10J */
  relocateMain(playerIdx, x, y) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused) return { ok: false, error: '无法易位' };
    if (p.activeTower?.type !== 'main') return { ok: false, error: '请先切换到主光塔' };
    if (p.gammaCharge) return { ok: false, error: '蓄力中，无法易位' };
    const cost = roundStat(
      CLASSIC_RULES.RELOCATE_BASE_COST + (p.relocateCount ?? 0) * CLASSIC_RULES.RELOCATE_COST_INCREMENT,
    );
    if (p.energy < cost) return { ok: false, error: `需要 ${formatStat(cost)}J 能量` };
    if (!this.canSee(playerIdx, x, y)) return { ok: false, error: '目标不在视野内' };
    const key = cellKey(x, y);
    if (this.cells[key]) return { ok: false, error: '格子已占用' };
    if (this.players.some((pl, i) => i !== playerIdx && pl.alive && pl.towerX === x && pl.towerY === y)) {
      return { ok: false, error: '无法移到其它光塔上' };
    }
    if (this.isClassic() && fogTowerBlocksBuildAt(this, playerIdx, x, y)) {
      return { ok: false, error: '敌方迷雾塔领地内无法易位' };
    }
    p.energy = roundStat(p.energy - cost);
    p.relocateCount = (p.relocateCount ?? 0) + 1;
    p.towerX = x;
    p.towerY = y;
    this._liveSight.clear();
    if (p.visionGrid) {
      p.visionGrid.revealCircle(x, y, this.visibilityRange);
      p.visionGrid.set(x, y, true);
      this._ensureOwnTowersVisible(playerIdx, p.visionGrid);
    }
    return { ok: true };
  }

  switchTower(playerIdx, towerType, key) {
    const p = this.players[playerIdx];
    if (!p) return { ok: false, error: '玩家不存在' };
    if (p.gammaCharge) return { ok: false, error: '蓄力中，无法切换光塔' };
    if (towerType === 'main') {
      p.activeTower = { type: 'main' };
    } else if (towerType === 'attack' && this._ownsAttackTower(playerIdx, key)) {
      if (this.cells[key].readyAt > this.gameTime) return { ok: false, error: '进攻塔部署中' };
      p.activeTower = { type: 'attack', key };
    } else {
      return { ok: false, error: '无法切换到该进攻塔' };
    }
    const pos = this.getActiveTowerPos(playerIdx);
    p.visionGrid?.revealCircle(pos.x, pos.y, this.visibilityRange);
    this._ensureOwnTowersVisible(playerIdx, p.visionGrid);
    return { ok: true };
  }

  /** 玩家拥有（建造或占领）的进攻塔 */
  _ownsAttackTower(playerIdx, key) {
    const p = this.players[playerIdx];
    if (!p) return false;
    if (p.capturedTowers.includes(key)) return true;
    const el = this.cells[key];
    return el?.type === 'attack_tower' && el.owner === playerIdx;
  }

  getOwnedAttackTowers(playerIdx) {
    const p = this.players[playerIdx];
    if (!p) return [];
    const byKey = new Map();
    const add = (key) => {
      if (!this._ownsAttackTower(playerIdx, key)) return;
      const el = this.cells[key];
      if (!el || el.type !== 'attack_tower') return;
      const built = el.owner === playerIdx && el.playerBuilt;
      byKey.set(key, {
        key,
        x: el.x,
        y: el.y,
        label: built ? '自建' : '占领',
        readyAt: el.readyAt ?? 0,
        angle: el.angle ?? 0,
      });
    };
    (p.capturedTowers || []).forEach(add);
    Object.entries(this.cells).forEach(([key, el]) => {
      if (el.type === 'attack_tower' && el.owner === playerIdx) add(key);
    });
    const ordered = [];
    const seen = new Set();
    (p.capturedTowers || []).forEach((key) => {
      const t = byKey.get(key);
      if (!t || seen.has(key)) return;
      ordered.push(t);
      seen.add(key);
    });
    [...byKey.values()]
      .filter((t) => !seen.has(t.key))
      .sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key))
      .forEach((t) => ordered.push(t));
    return ordered.map((t, i) => ({ ...t, slot: i + 1 }));
  }

  _registerAttackTower(playerIdx, key) {
    const p = this.players[playerIdx];
    if (!p || p.capturedTowers.includes(key)) return;
    p.capturedTowers.push(key);
  }

  shoot(playerIdx, bandId, bandEnergy, radioPayload, aimAngle, beamSpreadDeg) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused || p.gammaCharge || this.winner != null) return null;
    if (this.gameTime < (p.fireCooldownUntil ?? 0)) return null;
    if (bandId === 'gamma' && p.activeTower?.type === 'attack' && p.activeTower.key) return null;
    if (bandId === 'sound') {
      if (p.activeTower?.type === 'attack' && p.activeTower.key) return null;
    }
    const band = BANDS[bandId];
    if (!band || (bandId === 'visible' && !(bandEnergy >= band.costMin && bandEnergy <= band.costMax))) return null;
    let cost = band.cost ?? bandEnergy;
    if (bandId === 'visible') cost = roundStat(bandEnergy);
    else cost = roundStat(cost);

    let carriedEnergy = 0;
    if (bandId === 'radio' && radioPayload?.energy > 0) {
      carriedEnergy = roundStat(Math.max(0, Number(radioPayload.energy)));
    }
    const totalCost = roundStat(cost + carriedEnergy);
    if (p.energy < totalCost) return null;

    p.energy = roundStat(p.energy - totalCost);
    return this._emitShot(playerIdx, bandId, cost, radioPayload, aimAngle, beamSpreadDeg, carriedEnergy);
  }

  _emitShot(playerIdx, bandId, cost, radioPayload, aimAngle, beamSpreadDeg, carriedEnergy = 0) {
    const p = this.players[playerIdx];
    const pos = this.getActiveTowerPos(playerIdx);
    const shootOriginKey = p.activeTower?.type === 'attack' && p.activeTower.key
      ? p.activeTower.key
      : cellKey(p.towerX, p.towerY);
    const fireAngle = aimAngle != null
      ? normalizeAngle(aimAngle)
      : normalizeAngle(pos.angle ?? p.angle);

    if (bandId === 'sound') {
      const wave = createSoundWave({ x: pos.x, y: pos.y }, fireAngle, playerIdx);
      this.activeSoundWaves.push(wave);
      const cd = p.fireCooldownSec ?? DEFAULT_FIRE_COOLDOWN;
      p.lastFireCdSec = cd;
      p.fireCooldownUntil = this.gameTime + cd;
      return { bandId: 'sound', soundWave: true, id: wave.id, shooterIdx: playerIdx };
    }

    let result;
    if (this.isSimulation() && bandId === 'gamma') {
      result = this.rayCaster.traceFullPath(
        { x: pos.x, y: pos.y },
        fireAngle,
        bandId, cost, playerIdx,
        {
          radioMessage: radioPayload?.message,
          radioEnergy: carriedEnergy || roundStat(radioPayload?.energy || 0),
          shootOriginKey,
        }
      );
    } else if (this.isSimulation()) {
      const spread = Math.max(5, Math.min(30, Number(beamSpreadDeg ?? this.simulationSettings.beamSpreadDeg ?? 15)));
      const origin = { x: pos.x + 0.5, y: pos.y + 0.5 };
      result = traceSimulationFan(
        this._simTraceCtx(),
        origin,
        fireAngle,
        spread,
        bandId,
        cost,
        playerIdx,
        {
          shootOriginKey,
          rayCount: this.simulationSettings.rayCount ?? 17,
          getRadio: () => ({
            message: radioPayload?.message,
            energy: carriedEnergy || roundStat(radioPayload?.energy || 0),
          }),
        }
      );
    } else {
      const origin = { x: pos.x, y: pos.y };
      result = this.rayCaster.traceFullPath(
        origin,
        fireAngle,
        bandId, cost, playerIdx,
        {
          radioMessage: radioPayload?.message,
          radioEnergy: carriedEnergy || roundStat(radioPayload?.energy || 0),
          shootOriginKey,
        }
      );
    }

    this._applyRayResult(result, playerIdx);
    const cd = bandId === 'gamma'
      ? (CLASSIC_RULES.GAMMA_FIRE_COOLDOWN ?? 20)
      : (p.fireCooldownSec ?? DEFAULT_FIRE_COOLDOWN);
    p.lastFireCdSec = cd;
    p.fireCooldownUntil = this.gameTime + cd;
    const duration = BANDS[bandId]?.rayDuration ?? 600;
    const ray = packRayForSync({
      ...result,
      id: Date.now() + Math.random(),
      expireAt: Date.now() + duration,
    });
    this.activeRays.push(ray);
    return { ...ray, allyContacts: result.allyContacts };
  }

  _applyRayResult(result, shooterIdx) {
    const p = this.players[shooterIdx];
    this._liveSight.clear();

    result.visionReveals?.forEach(key => this._applyVisionReveal(shooterIdx, key, result.bandId));

    result.allyContacts?.forEach(({ allyIdx, message, energy }) => {
      const ally = this.players[allyIdx];
      if (!ally) return;
      ally.sharedVisionFrom.add(shooterIdx);
      this._mergeShooterVisionIntoAlly(allyIdx, shooterIdx);
      ally.radioPing = { fromIdx: shooterIdx, message: message || '', at: this.gameTime };
      if (message) {
        this.messages.push({ from: shooterIdx, to: allyIdx, text: message, time: this.gameTime });
      }
      if (energy > 0) ally.energy = roundStat(ally.energy + energy);
    });

    if (result.allyContacts?.length) {
      p.radioSentPing = {
        at: this.gameTime,
        allyIdx: result.allyContacts[0].allyIdx,
        message: result.allyContacts[0].message || '',
      };
    }

    result.solarClaims?.forEach(({ key, owner }) => {
      const el = this.cells[key];
      if (el?.type === 'solar' && el.owner == null) {
        el.owner = owner;
      }
    });

    result.hits?.forEach(hit => {
      if (hit.type === 'player_tower' && hit.playerIdx != null) {
        const target = this.players[hit.playerIdx];
        if (!target) return;
        if (hit.execute) target.hp = 0;
        else if (hit.damage) target.hp = roundStat(target.hp - hit.damage);
        if (target.hp <= 0) {
          target.hp = 0;
          target.alive = false;
          target.gammaCharge = null;
          if (this.isClassic()) target.isObserver = true;
        } else {
          target.hp = roundStat(target.hp);
        }
        return;
      }
      const el = this.cells[hit.key];
      if (!el) return;

      if (hit.shatter && hit.gamma && (el.type === 'mirror' || el.type === 'lens')) {
        delete this.cells[hit.key];
        this.rayCaster.invalidateMirrors();
        return;
      }

      if (INVULNERABLE_TYPES.has(el.type) || el.invulnerable) return;

      if (hit.capture && el.type === 'attack_tower') {
        if (el.owner != null && el.playerBuilt) return;
        el.owner = shooterIdx;
        el.playerBuilt = false;
        this._registerAttackTower(shooterIdx, hit.key);
        return;
      }

      if (hit.convert && el.type === 'solar') {
        p.energy = roundStat(p.energy + (result.energy || 1) * (el.conversionRate ?? 0.6));
        return;
      }
      if (hit.noDamage) return;
      if (hit.gamma) {
        if (hit.execute) el.hp = 0;
        else el.hp = roundStat((el.hp ?? 100) - (hit.damage || 0));
      } else if (hit.damage) {
        el.hp = roundStat((el.hp ?? 100) - hit.damage);
      }
      if (el.hp <= 0) {
        this._removeBuilding(hit.key);
      }
    });

    result.beaconUpdates?.forEach(({ key, owner, energy }) => {
      const beacon = this.beacons.find(b => b.key === key);
      if (!beacon) return;
      const friendly = beacon.owner != null && this.isAlly(beacon.owner, owner);
      if (beacon.owner == null || (!friendly && energy >= beacon.charge) || energy > beacon.charge) {
        beacon.owner = owner;
        beacon.charge = energy;
        beacon.lastCaptureEnergy = energy;
        this._refreshBeaconVision(owner);
      }
    });

    this._checkWin();
  }

  /** 无线电命中：友军获得发射者已探索视野（单向） */
  _mergeShooterVisionIntoAlly(allyIdx, shooterIdx) {
    const ally = this.players[allyIdx];
    const shooter = this.players[shooterIdx];
    if (!ally?.visionGrid || !shooter?.visionGrid) return;
    const live = this.isClassic() ? this._towerSight(shooterIdx) : null;
    const scanUntil = this.gameTime + CLASSIC_RULES.SCAN_SEC;
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (!shooter.visionGrid.get(x, y)) continue;
        ally.visionGrid.set(x, y, true);
        if (live) {
          // Relaying a scan must not renew it, even when two allies echo it back.
          const key = cellKey(x, y);
          const until = live.get(x, y) ? scanUntil : (shooter.tempVision[key] ?? 0);
          if (until > this.gameTime && until > (ally.tempVision[key] ?? 0)) ally.tempVision[key] = until;
        }
      }
    }
    this._ensureOwnTowersVisible(allyIdx, ally.visionGrid);
  }

  _mergeVision(aIdx, bIdx) {
    const a = this.players[aIdx];
    const b = this.players[bIdx];
    if (!a?.visionGrid || !b?.visionGrid) return;
    for (let y = 0; y < this.gridSize; y++) {
      for (let x = 0; x < this.gridSize; x++) {
        if (b.visionGrid.get(x, y)) a.visionGrid.set(x, y, true);
        if (a.visionGrid.get(x, y)) b.visionGrid.set(x, y, true);
      }
    }
    this._ensureOwnTowersVisible(aIdx, a.visionGrid);
    this._ensureOwnTowersVisible(bIdx, b.visionGrid);
  }

  build(playerIdx, type, x, y, energyInput, mirrorAngle, lensFocal) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused) return { ok: false, error: '无法建设' };
    if (p.isObserver) return { ok: false, error: '观察者无法建造' };
    if (!this.canSee(playerIdx, x, y)) return { ok: false, error: '不在视野内' };
    const key = cellKey(x, y);
    if (this.cells[key]) return { ok: false, error: '格子已占用' };
    if (this.players.some(pl => pl.towerX === x && pl.towerY === y)) {
      return { ok: false, error: '无法在光塔上建设' };
    }
    if (this.isClassic() && fogTowerBlocksBuildAt(this, playerIdx, x, y)) {
      return { ok: false, error: '敌方迷雾塔领地内无法建造' };
    }
    const cfg = BUILD_COSTS[type];
    if (!cfg) return { ok: false, error: '未知建筑' };
    if (this.isClassic() && type === 'lead') {
      const leadCount = Object.values(this.cells).filter(
        (c) => c.type === 'lead' && c.owner === playerIdx,
      ).length;
      if (leadCount >= CLASSIC_RULES.LEAD_MAX_PER_PLAYER) {
        return { ok: false, error: `每人最多 ${CLASSIC_RULES.LEAD_MAX_PER_PLAYER} 块铅板` };
      }
    }
    if (this.isClassic() && type === 'fog_tower') {
      if (p.fogRebuildAt > this.gameTime) {
        return { ok: false, error: `迷雾塔还需 ${Math.ceil(p.fogRebuildAt - this.gameTime)} 秒才能重建` };
      }
      if (findFogTowerByOwner(this.cells, playerIdx)) {
        return { ok: false, error: '每名玩家至多建造一座迷雾塔' };
      }
    }
    let cost = cfg.baseCost;
    let hp = cfg.hp ?? 20;
    if (cfg.hpFromEnergy) { cost = roundStat(energyInput); hp = cost; }
    else if (cfg.hpFromHalfEnergy) {
      cost = roundStat(energyInput);
      if (this.isClassic() && cost < (cfg.minEnergy ?? CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY)) {
        return { ok: false, error: `进攻塔至少需要 ${CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY}J` };
      }
      hp = roundStat(energyInput / 2);
    }
    else if (type === 'solar' && this.isClassic()) {
      cost = this.getSolarBuildCost(playerIdx);
      hp = roundStat(hp);
    }
    else { cost = roundStat(cost); hp = roundStat(hp); }
    if (!Number.isFinite(cost) || cost < 0 || hp <= 0) return { ok: false, error: '建设能量无效' };
    if (p.energy < cost) return { ok: false, error: '能量不足' };
    p.energy = roundStat(p.energy - cost);
    const el = { type, x, y, hp, maxHp: hp, owner: playerIdx, playerBuilt: type === 'solar' || type === 'attack_tower' || type === 'lead' };
    if (this.isClassic()) el.buildCost = cost;
    if (type === 'mirror') {
      el.angle = mirrorAngle ?? 45;
      el.invulnerable = true;
    }
    if (type === 'lens') {
      const f = Number(lensFocal);
      el.focal = Number.isFinite(f) ? Math.max(2, Math.min(10, Math.round(f))) : 5;
      el.invulnerable = true;
    }
    if (type === 'solar') {
      el.energyPer10s = 2;
      el.conversionRate = 0.6;
      el.hp = 3;
      el.maxHp = 3;
      if (this.isClassic()) p.solarBuildCount = (p.solarBuildCount ?? 0) + 1;
    }
    if (type === 'attack_tower') {
      el.angle = 0;
      el.owner = playerIdx;
      el.playerBuilt = true;
      if (this.isClassic()) {
        el.readyAt = this.gameTime + CLASSIC_RULES.ATTACK_DEPLOY_SEC;
        this._deploying.add(key);
      }
    }
    if (type === 'fog_tower') {
      el.level = 1;
      if (this.isClassic()) {
        el.buildCost = 0;
        this._capFogScans(el);
      }
    }
    this.cells[key] = el;
    this._liveSight.clear();
    if (type === 'attack_tower') this._registerAttackTower(playerIdx, key);
    this.rayCaster.invalidateMirrors();
    return { ok: true, key };
  }

  _removeBuilding(key) {
    const el = this.cells[key];
    const owner = this.players[el.owner];
    if (owner && el.type === 'attack_tower') {
      this._deploying.delete(key);
      owner.capturedTowers = owner.capturedTowers.filter(k => k !== key);
      if (owner.activeTower?.key === key) owner.activeTower = { type: 'main' };
    }
    if (owner && el.type === 'fog_tower') {
      owner.fogRebuildAt = this.gameTime + CLASSIC_RULES.FOG_REBUILD_SEC;
    }
    delete this.cells[key];
    this._liveSight.clear();
    this.rayCaster.invalidateMirrors();
  }

  /** 经典模式：变卖建筑，返还 60% 建造能量（不含主光塔） */
  sellBuilding(playerIdx, x, y) {
    if (!this.isClassic()) return { ok: false, error: '仅经典模式可变卖' };
    const p = this.players[playerIdx];
    if (!p?.alive || p.isObserver) return { ok: false, error: '无法变卖' };
    if (p.towerX === x && p.towerY === y) return { ok: false, error: '主光塔不可变卖' };
    const key = cellKey(x, y);
    const el = this.cells[key];
    if (!el) return { ok: false, error: '无建筑' };
    if (el.type === 'mirror' || el.type === 'lens' || el.type === 'beacon') {
      return { ok: false, error: '该建筑不可变卖' };
    }
    const owned = el.owner === playerIdx
      || (el.type === 'attack_tower' && this._ownsAttackTower(playerIdx, key));
    if (!owned) return { ok: false, error: '只能变卖自己的建筑' };
    const refund = roundStat((el.buildCost ?? BUILD_COSTS[el.type]?.baseCost ?? 0) * CLASSIC_RULES.SELL_REFUND_RATIO);
    this._removeBuilding(key);
    p.energy = roundStat(p.energy + refund);
    return { ok: true, refund, key };
  }

  /** 经典模式：维修单位（主塔或己方建筑），首次 20J/20HP，每次涨价 10J，CD 20s */
  repairBuilding(playerIdx, x, y) {
    if (!this.isClassic()) return { ok: false, error: '仅经典模式可维修' };
    const p = this.players[playerIdx];
    if (!p?.alive || p.isObserver) return { ok: false, error: '无法维修' };

    if (p.towerX === x && p.towerY === y) {
      if (this.gameTime < (p.mainRepairUntil ?? 0)) {
        return { ok: false, error: '维修冷却中' };
      }
      if ((p.hp ?? 0) >= (p.maxHp ?? 100)) return { ok: false, error: '已满血' };
      const count = p.mainRepairCount ?? 0;
      const cost = roundStat(
        CLASSIC_RULES.REPAIR_BASE_COST + count * CLASSIC_RULES.REPAIR_COST_INCREMENT,
      );
      if (p.energy < cost) return { ok: false, error: '能量不足' };
      p.energy = roundStat(p.energy - cost);
      p.hp = roundStat(Math.min(p.maxHp ?? 100, (p.hp ?? 0) + CLASSIC_RULES.REPAIR_HP));
      p.mainRepairCount = count + 1;
      p.mainRepairUntil = this.gameTime + CLASSIC_RULES.REPAIR_COOLDOWN;
      return { ok: true, cost, hp: p.hp };
    }

    const key = cellKey(x, y);
    const el = this.cells[key];
    if (!el) return { ok: false, error: '无建筑' };
    const owned = el.owner === playerIdx
      || (el.type === 'attack_tower' && this._ownsAttackTower(playerIdx, key));
    if (!owned) return { ok: false, error: '只能维修自己的建筑' };
    if (el.type === 'mirror' || el.type === 'lens' || el.type === 'beacon') {
      return { ok: false, error: '该建筑无法维修' };
    }
    if (el.hp == null || el.maxHp == null) return { ok: false, error: '无法维修' };
    if (this.gameTime < (el.repairUntil ?? 0)) return { ok: false, error: '维修冷却中' };
    if (el.hp >= el.maxHp) return { ok: false, error: '已满血' };
    const count = el.repairCount ?? 0;
    const cost = roundStat(
      CLASSIC_RULES.REPAIR_BASE_COST + count * CLASSIC_RULES.REPAIR_COST_INCREMENT,
    );
    if (p.energy < cost) return { ok: false, error: '能量不足' };
    p.energy = roundStat(p.energy - cost);
    el.hp = roundStat(Math.min(el.maxHp, el.hp + CLASSIC_RULES.REPAIR_HP));
    el.repairCount = count + 1;
    el.repairUntil = this.gameTime + CLASSIC_RULES.REPAIR_COOLDOWN;
    return { ok: true, cost, hp: el.hp, key };
  }

  /** 经典模式：队内投降投票，过半同意则全队失败 */
  surrenderVote(playerIdx) {
    if (!this.isClassic()) return { ok: false, error: '仅经典模式可投降' };
    const p = this.players[playerIdx];
    if (!p?.alive || p.isObserver) return { ok: false, error: '无法投降' };
    p.surrenderVote = true;
    const teamMates = this.players.filter(
      (pl) => pl.teamId === p.teamId && pl.alive && !pl.isObserver,
    );
    const votes = teamMates.filter((pl) => pl.surrenderVote).length;
    const needed = Math.floor(teamMates.length / 2) + 1;
    if (votes >= needed) {
      teamMates.forEach((pl) => {
        pl.alive = false;
        pl.gammaCharge = null;
        pl.isObserver = true;
        pl.hp = 0;
      });
      this._checkWin();
      return { ok: true, accepted: true, votes, needed };
    }
    return { ok: true, accepted: false, votes, needed };
  }

  /** 新局重置投降票（返回大厅时） */
  resetSurrenderVotes() {
    this.players.forEach((p) => { p.surrenderVote = false; });
  }
  buildSimulationOptics(playerIdx, opticType, x1, y1, x2, y2, focal) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused) return { ok: false, error: '无法建设' };
    if (!this.isSimulation()) return { ok: false, error: '当前为模拟版' };
    if (!SIM_OPTIC_TYPES.has(opticType)) return { ok: false, error: '未知光学元件' };
    if (x1 === x2 && y1 === y2) return { ok: false, error: '长度为零' };

    const clampIx = (v) => Math.max(0, Math.min(this.gridSize, Math.round(v)));
    x1 = clampIx(x1); y1 = clampIx(y1); x2 = clampIx(x2); y2 = clampIx(y2);

    const seePt = (ix, iy) => {
      const gx = Math.max(0, Math.min(this.gridSize - 1, ix));
      const gy = Math.max(0, Math.min(this.gridSize - 1, iy));
      return this.canSee(playerIdx, gx, gy);
    };
    if (!seePt(x1, y1) || !seePt(x2, y2)) return { ok: false, error: '不在视野内' };

    const len = lineLengthCells(x1, y1, x2, y2);
    const cfg = SIM_BUILD_COSTS[opticType];
    const cost = roundStat(cfg.costPerCell * len);
    if (p.energy < cost) return { ok: false, error: `需要 ${formatStat(cost)}J` };

    p.energy = roundStat(p.energy - cost);
    const el = {
      id: `sim_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: opticType,
      x1, y1, x2, y2,
      length: len,
      owner: playerIdx,
    };
    if (opticType !== 'sim_mirror') {
      el.focal = Math.max(1, Math.min(20, Math.round(focal ?? 5)));
    }
    this.simOptics.push(el);
    return { ok: true, id: el.id, cost };
  }

  upgradeSimOptics(playerIdx, opticId) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused) return { ok: false, error: '无法升级' };
    const el = this.simOptics.find((o) => o.id === opticId);
    if (!el) return { ok: false, error: '未找到光学元件' };
    const midGx = Math.max(0, Math.min(this.gridSize - 1, Math.round((el.x1 + el.x2) / 2)));
    const midGy = Math.max(0, Math.min(this.gridSize - 1, Math.round((el.y1 + el.y2) / 2)));
    if (!this.canSee(playerIdx, midGx, midGy)) return { ok: false, error: '不在视野内' };
    if (el.uvGrade) return { ok: false, error: '已具备紫外线镀膜' };
    const cost = OPTICS_UV_UPGRADE_COST;
    if (p.energy < cost) return { ok: false, error: `需要 ${formatStat(cost)}J 能量` };
    p.energy = roundStat(p.energy - cost);
    el.uvGrade = true;
    return { ok: true, id: opticId };
  }

  /** 平面镜/透镜紫外线镀膜：10J，升级后可反射/聚焦紫外光 */
  upgradeOptics(playerIdx, x, y) {
    const p = this.players[playerIdx];
    if (!p?.alive || this.paused) return { ok: false, error: '无法升级' };
    if (!this.canSee(playerIdx, x, y)) return { ok: false, error: '不在视野内' };
    const key = cellKey(x, y);
    const el = this.cells[key];
    if (!el || (el.type !== 'mirror' && el.type !== 'lens')) {
      return { ok: false, error: '仅平面镜或透镜可升级' };
    }
    if (el.uvGrade) return { ok: false, error: '已具备紫外线镀膜' };
    const cost = OPTICS_UV_UPGRADE_COST;
    if (p.energy < cost) return { ok: false, error: `需要 ${formatStat(cost)}J 能量` };
    p.energy = roundStat(p.energy - cost);
    el.uvGrade = true;
    this.rayCaster.invalidateMirrors();
    return { ok: true, key };
  }

  _capFogScans(tower) {
    const radius = fogTowerRadius(tower.level);
    const limit = this.gameTime + CLASSIC_RULES.FOG_TOWER_INFRARED_VISION_SEC;
    for (const p of this.players) {
      if (this.isAlly(tower.owner, p.playerIndex)) continue;
      for (const key of Object.keys(p.tempVision)) {
        if (p.tempVision[key] <= limit) continue;
        const [x, y] = key.split(',').map(Number);
        if (cellInFogRadius(x, y, tower.x, tower.y, radius)) p.tempVision[key] = limit;
      }
    }
  }

  /** 经典模式：迷雾塔逐级升级（2→5 级，半径 4–7） */
  upgradeFogTower(playerIdx, x, y) {
    if (!this.isClassic()) return { ok: false, error: '仅经典模式可升级迷雾塔' };
    const p = this.players[playerIdx];
    if (!p?.alive || p.isObserver) return { ok: false, error: '无法升级' };
    const key = cellKey(x, y);
    const el = this.cells[key];
    if (!el || el.type !== 'fog_tower') return { ok: false, error: '非迷雾塔' };
    if (el.owner !== playerIdx) return { ok: false, error: '只能升级自己的迷雾塔' };
    const lv = fogTowerLevel(el);
    if (lv >= (CLASSIC_RULES.FOG_TOWER_MAX_LEVEL ?? 5)) {
      return { ok: false, error: '已满级' };
    }
    const nextLv = lv + 1;
    const cost = fogTowerUpgradeCost(nextLv);
    if (cost == null) return { ok: false, error: '无法继续升级' };
    if (p.energy < cost) return { ok: false, error: `需要 ${formatStat(cost)}J 能量` };
    p.energy = roundStat(p.energy - cost);
    el.level = nextLv;
    this._capFogScans(el);
    this._liveSight.clear();
    return { ok: true, key, level: nextLv };
  }

  tick(dt) {
    if (this.paused || this.winner != null) return;
    this.gameTime += dt;
    let changed = false;
    for (const key of this._deploying) {
      const tower = this.cells[key];
      if (tower.readyAt > this.gameTime) continue;
      this._deploying.delete(key);
      this.players[tower.owner].visionGrid.revealCircle(tower.x, tower.y, this.visibilityRange);
      this._liveSight.clear();
      changed = true;
    }
    const second = Math.floor(this.gameTime + 1e-8);
    const elapsed = second - this._lastReserveSecond;
    this._lastReserveSecond = second;
    let charged;
    for (const p of this.players) {
      if (!p.alive) continue;
      if (p.gammaCharge && p.gammaCharge.until <= this.gameTime + 1e-8) {
        (charged ??= []).push(p);
      }
      if (elapsed > 0 && this.isClassic() && p.energy < CLASSIC_RULES.RESERVE_CAP) {
        p.energy = Math.min(CLASSIC_RULES.RESERVE_CAP,
          roundStat(p.energy + elapsed * CLASSIC_RULES.RESERVE_PER_SEC));
      }
    }
    if (charged) {
      // The server accepts orders between ticks. Seat order must not decide tied shots.
      charged.sort((a, b) => a.gammaCharge.until - b.gammaCharge.until || a.gammaCharge.order - b.gammaCharge.order);
      for (const p of charged) {
        if (!p.alive || !p.gammaCharge) continue;
        const { angle } = p.gammaCharge;
        p.gammaCharge = null;
        this._emitShot(p.playerIndex, 'gamma', BANDS.gamma.cost, null, angle);
        changed = true;
        if (this.winner != null) return true;
      }
    }
    this.players.forEach((p) => {
      if (!p?.tempVision) return;
      Object.keys(p.tempVision).forEach((k) => {
        if (p.tempVision[k] <= this.gameTime) delete p.tempVision[k];
      });
    });
    // 每 10 秒太阳能产出
    if (!this._lastSolarTick) this._lastSolarTick = 0;
    if (this.gameTime - this._lastSolarTick >= 10) {
      this._lastSolarTick = this.gameTime;
      Object.values(this.cells).forEach(el => {
        if (el.type === 'solar' && el.owner != null) {
          const owner = this.players[el.owner];
          if (owner?.alive) {
            const n = getRefractiveIndexAt(el.x + 0.5, el.y + 0.5, this.mediumDistribution);
            const base = el.energyPer10s ?? 2;
            owner.energy = roundStat(owner.energy + base * n);
          }
        }
      });
    }
    if (this.activeSoundWaves?.length) {
      this.activeSoundWaves = this.activeSoundWaves.filter((w) => w.active);
      this.activeSoundWaves.forEach((wave) => {
        const { destroyed } = advanceSoundWave(wave, dt, this);
        destroyed.forEach((key) => {
          if (this.cells[key]) {
            delete this.cells[key];
            this.rayCaster.invalidateMirrors();
          }
        });
      });
    }
    this.activeRays = this.activeRays.filter(r => r.expireAt > Date.now());
    return changed;
  }

  _checkWin() {
    const alive = this.players.filter(p => p.alive);
    if (this.winConditions.destroyEnemyMainTower !== false && alive.length >= 1) {
      const aliveTeams = new Set(alive.map(p => p.teamId));
      if (aliveTeams.size === 1) {
        this.winner = alive[0].playerIndex;
        return;
      }
    }
    if (this.winConditions.captureAllBeacons !== false && this.beacons.length > 0) {
      const owner = this.beacons[0].owner;
      if (owner != null && this.beacons.every(b => b.owner != null && this.isAlly(owner, b.owner))) {
        this.winner = owner;
      }
    }
  }

  isExplored(playerIdx, x, y) {
    return this.players[playerIdx]?.visionGrid?.get(x, y) ?? false;
  }

  // Live coverage changes with buildings and positions, not with each render frame.
  _towerSight(playerIdx) {
    if (this._liveSight.has(playerIdx)) return this._liveSight.get(playerIdx);
    const p = this.players[playerIdx];
    const grid = new VisionGrid(this.gridSize);
    grid.revealCircle(p.towerX, p.towerY, this.visibilityRange);
    this._refreshBeaconVision(playerIdx, grid);
    const fog = [];
    for (const el of Object.values(this.cells)) {
      if (el.type === 'attack_tower' && el.owner === playerIdx && !(el.readyAt > this.gameTime)) {
        grid.revealCircle(el.x, el.y, this.visibilityRange);
      }
      if (el.type === 'fog_tower' && el.owner != null && !this.isAlly(playerIdx, el.owner)) {
        fog.push(el);
      }
    }
    for (const el of fog) grid.revealCircle(el.x, el.y, fogTowerRadius(el.level), false);
    this._liveSight.set(playerIdx, grid);
    return grid;
  }

  canSee(playerIdx, x, y) {
    const p = this.players[playerIdx];
    if (!p?.visionGrid?.inBounds(x, y)) return false;
    if (this.isClassic() && p.isObserver) return true;
    if (p.towerX === x && p.towerY === y) return true;
    if (!this.isClassic()) return p.visionGrid.get(x, y);
    if (this._towerSight(playerIdx).get(x, y)) return true;
    const key = cellKey(x, y);
    return this.cells[key]?.owner === playerIdx || (p.tempVision?.[key] ?? 0) > this.gameTime;
  }

  getVisionRadius(playerIdx) {
    const p = this.players[playerIdx];
    if (!p?.visionGrid) return this.visibilityRange;
    const pos = this.getActiveTowerPos(playerIdx);
    const explored = p.visionGrid.boundingRadius(pos.x, pos.y);
    return Math.max(this.visibilityRange, explored + 1);
  }

  serialize() {
    return {
      gridSize: this.gridSize,
      cellSize: this.cellSize,
      visibilityRange: this.visibilityRange,
      cells: this.cells,
      beacons: this.beacons,
      physicsMode: this.physicsMode,
      simulationSettings: this.simulationSettings,
      simOptics: this.simOptics,
      mediumDistribution: this.mediumDistribution,
      players: this.players.map(p => ({
        ...p,
        visionGrid: p.visionGrid?.toArray() ?? null,
        sharedVisionFrom: [...p.sharedVisionFrom],
        capturedTowers: [...p.capturedTowers],
        tempVision: { ...(p.tempVision || {}) },
      })),
      gameTime: this.gameTime,
      paused: this.paused,
      activeRays: (this.activeRays || []).map(packRayForSync),
      activeSoundWaves: (this.activeSoundWaves || []).filter((w) => w.active).map((w) => ({
        id: w.id,
        shooterIdx: w.shooterIdx,
        ox: w.ox,
        oy: w.oy,
        angle: w.angle,
        front: w.front,
        length: w.length,
        speed: w.speed,
        active: w.active,
      })),
      winner: this.winner,
      messages: this.messages.slice(-5),
    };
  }

  /**
   * 轻量时钟同步（~30Hz）：不重建视野网格
   * @returns {boolean}
   */
  applyClock(state) {
    if (!state) return false;
    if (state.gameTime != null) {
      const drift = this.gameTime - state.gameTime;
      if (drift > 0.35) {
        this.gameTime = state.gameTime;
      } else {
        this.gameTime = Math.max(this.gameTime, state.gameTime);
      }
    }
    if (state.activeSoundWaves) {
      this.activeSoundWaves = state.activeSoundWaves.map((w) => ({ ...w, bandId: 'sound' }));
    }
    this.paused = !!state.paused;
    this.winner = state.winner ?? null;
    return true;
  }

  /** 客户端本地剔除过期光束（clock 包不再携带 rays，避免 30Hz 重传路径） */
  pruneExpiredRays(now = Date.now()) {
    if (!this.activeRays?.length) return;
    this.activeRays = this.activeRays.filter((r) => r.expireAt > now);
  }

  /**
   * 完整快照（客户端专用）。gameTime 不允许回退。
   * @returns {boolean}
   */
  applyState(state, opts = {}) {
    if (!state) return false;
    const preserveIdx = opts.preserveRotationFor;
    const rotSnap = preserveIdx != null ? this.captureRotationSnapshot(preserveIdx) : null;

    this.cells = state.cells;
    this._liveSight.clear();
    this.beacons = state.beacons;
    if (state.simOptics) this.simOptics = state.simOptics;
    if (state.mediumDistribution) {
      this.mediumDistribution = normalizeMediumDistribution(state.mediumDistribution, this.gridSize);
    }
    if (state.physicsMode) this.physicsMode = state.physicsMode;
    if (state.simulationSettings) this.simulationSettings = { ...this.simulationSettings, ...state.simulationSettings };
    if (state.gameTime != null) {
      this.gameTime = Math.max(this.gameTime, state.gameTime);
    }
    this.paused = !!state.paused;
    this.activeRays = state.activeRays || [];
    if (state.activeSoundWaves) {
      this.activeSoundWaves = state.activeSoundWaves.map((w) => ({ ...w, bandId: 'sound' }));
    }
    this.winner = state.winner ?? null;
    this.messages = state.messages || [];

    this.players = state.players.map((p, i) => {
      const prev = this.players[i];
      let visionGrid;
      if (p.visionGrid?.length) {
        visionGrid = VisionGrid.fromArray(this.gridSize, p.visionGrid);
      }
      if (!visionGrid || visionGrid.visibleCount() === 0) {
        if (prev?.visionGrid?.visibleCount() > 0) {
          visionGrid = prev.visionGrid;
        } else {
          visionGrid = new VisionGrid(this.gridSize);
          visionGrid.revealCircle(p.towerX, p.towerY, this.visibilityRange);
          visionGrid.set(p.towerX, p.towerY, true);
        }
      }
      return {
        ...p,
        visionGrid,
        sharedVisionFrom: new Set(p.sharedVisionFrom || []),
        capturedTowers: [...(p.capturedTowers || [])],
        tempVision: { ...(p.tempVision || prev?.tempVision || {}) },
      };
    });
    if (rotSnap != null) {
      this.restoreRotationSnapshot(preserveIdx, rotSnap);
    }
    this._syncRayCasterCtx();
    this.players.forEach((_, i) => this._refreshBeaconVision(i));
    return true;
  }

  handleAction(fromPlayerIndex, action) {
    if (this.winner != null) return { ok: false, error: '对局已结束' };
    switch (action.type) {
      case 'rotateSync':
        return this.syncRotation(fromPlayerIndex, action);
      case 'rotate':
        if (action.angle != null) {
          return this.syncRotation(fromPlayerIndex, action);
        }
        return this.rotate(fromPlayerIndex, action.delta);
      case 'shoot': {
        const p = this.players[fromPlayerIndex];
        if (action.bandId === 'gamma' && p?.activeTower?.type === 'attack' && p.activeTower.key) {
          return { ok: false, error: '进攻塔无法发射γ射线' };
        }
        if (action.bandId === 'sound' && p?.activeTower?.type === 'attack' && p.activeTower.key) {
          return { ok: false, error: '声波仅可由主光塔发射' };
        }
        if (action.bandId === 'gamma') {
          if (!p?.alive || this.paused || p.gammaCharge || p.fireCooldownUntil > this.gameTime || p.energy < BANDS.gamma.cost) {
            return { ok: false, error: '无法蓄力（冷却/能量/暂停）' };
          }
          const angle = action.aimAngle ?? p.angle;
          if (!Number.isFinite(angle)) return { ok: false, error: '无效角度' };
          p.energy = roundStat(p.energy - BANDS.gamma.cost);
          p.angle = normalizeAngle(angle);
          p.gammaCharge = {
            angle: p.angle, until: this.gameTime + CLASSIC_RULES.GAMMA_CHARGE_SEC,
            order: ++this._chargeOrder,
          };
          return { ok: true };
        }
        const ray = this.shoot(
          fromPlayerIndex, action.bandId, action.bandEnergy, action.radioPayload, action.aimAngle, action.beamSpreadDeg
        );
        if (!ray) return { ok: false, error: '无法发射（冷却/能量/暂停）' };
        const contact = ray.allyContacts?.[0];
        return {
          ok: true,
          radioContact: contact
            ? {
              recipientIdx: contact.allyIdx,
              fromIdx: fromPlayerIndex,
              message: contact.message || '',
            }
            : null,
          radioSent: contact
            ? {
              allyIdx: contact.allyIdx,
              fromIdx: fromPlayerIndex,
              message: contact.message || '',
            }
            : null,
        };
      }
      case 'build':
        return this.build(
          fromPlayerIndex, action.buildType, action.x, action.y,
          action.energyInput, action.mirrorAngle, action.lensFocal
        );
      case 'buildSimOptics':
        return this.buildSimulationOptics(
          fromPlayerIndex, action.opticType,
          action.x1, action.y1, action.x2, action.y2, action.focal
        );
      case 'upgradeSimOptics':
        return this.upgradeSimOptics(fromPlayerIndex, action.opticId);
      case 'switchTower':
        return this.switchTower(fromPlayerIndex, action.towerType, action.key);
      case 'relocateMain':
        return this.relocateMain(fromPlayerIndex, action.x, action.y);
      case 'upgradeOptics':
        return this.upgradeOptics(fromPlayerIndex, action.x, action.y);
      case 'upgradeFogTower':
        return this.upgradeFogTower(fromPlayerIndex, action.x, action.y);
      case 'sellBuilding':
        return this.sellBuilding(fromPlayerIndex, action.x, action.y);
      case 'repairBuilding':
        return this.repairBuilding(fromPlayerIndex, action.x, action.y);
      case 'surrenderVote':
        return this.surrenderVote(fromPlayerIndex);
      default:
        return { ok: false, error: '未知操作' };
    }
  }
}
