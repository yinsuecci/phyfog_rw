/**

 * main.js — 大厅、渲染循环、输入；游戏计算由服务器完成，客户端只收 game:state

 */

import { Network } from './Network.js';
import { Auth } from './Auth.js';

import { GameLogic } from './GameLogic.js';

import { GameSync } from './GameSync.js';

import { MapRenderer } from './MapRenderer.js';

import { AimDial, ensureSnapButtons, watchSnapButtonLayout, layoutSnapButtons } from './AimDial.js';
import { BeamAimDial } from './BeamAimDial.js';

import { BANDS, BUILD_COSTS, SIM_BUILD_COSTS, SIM_BUILD_ORDER, DEFAULT_SIMULATION_SETTINGS, visibleColor, normalizeAngle, formatStat, roundStat, OPTICS_UV_UPGRADE_COST, CLASSIC_RULES, cellKey } from './constants.js';
import { fogTowerLevel, fogTowerRadius, fogTowerUpgradeCost } from './fogTowerUtils.js';
import { normalizeMapData } from './mapFormat.js';
import { computeFocalFromDrag, traceSimulationFan } from './simulationOptics.js';
import { computeAimLine } from './aimLine.js';
import { getRefractiveIndexAt, getRegionIndexAtCell, mediumDistributionActive } from './mediumOptics.js';
import { Tutorial, TUTORIAL_STEPS } from './Tutorial.js';
import { TUTORIAL_MAP } from './tutorialMap.js';
import { CHALLENGES } from './challenges.js';
import { drawLobbyPreview } from './lobbyPreview.js';

/** 建设按钮显示顺序（太阳能板提前，避免手机横向滚动看不到） */
const BUILD_ORDER = ['wall', 'mirror', 'lens', 'solar', 'attack_tower', 'lead', 'fog_tower'];
const BAND_KEYS = 'qwerty';
const BAND_HELP = {
  radio: '命中友军传递视野、消息或能量',
  infrared: '沿光路侦察 12 秒，敌方迷雾内 3 秒',
  visible: '能量决定伤害，命中中立进攻塔可占领',
  ultraviolet: '基础伤害 30，反射或聚焦需镀膜',
  gamma: '锁定方向蓄力 2 秒，穿普通墙，铅板可挡',
  sound: '主塔发射，击碎首个镜片，遇墙或铅板停止',
};
const BUILD_HELP = {
  wall: '投入能量即耐久。除 γ 射线外可阻挡光线。',
  mirror: '用圆盘调整镜面朝向，镀膜后可反射紫外光。',
  lens: '焦点伤害翻倍。使用滑条设置焦距。',
  attack_tower: '耐久等于投入的一半，部署完成后提供视野。',
  solar: '每 10 秒产出 2 J，后续建造成本递增。',
  lead: '所有光线在此终止，包括 γ 射线。最多 3 块。',
  fog_tower: '遮蔽敌方视野并阻止建设，移除后 10 秒可重建。',
};



const $ = (sel) => document.querySelector(sel);

const $$ = (sel) => document.querySelectorAll(sel);



const SESSION_KEY = 'phyfog_session';



const net = new Network();
const compactTools = window.matchMedia('(max-width: 768px), (max-height: 500px), (hover: none) and (pointer: coarse)');
const gameSync = new GameSync();

let game = null;

let renderer = null;

let localPlayerIdx = 0;

let mapData = null;

let selectedBand = 'visible';

let visibleEnergy = 5;

let buildMode = null;

let buildEnergyInput = 20;

let mirrorBuildAngle = 45;
let lensBuildFocal = 5;
let beamSpreadDeg = DEFAULT_SIMULATION_SETTINGS.beamSpreadDeg;
let simBuildStart = null;
let simBuildPhase = null;

let relocateMode = false;

let aimDial = null;
let beamAimDial = null;
let mirrorBuildDial = null;

let tutorialActive = false;
let challenge = null;
let tutorial = null;
let lastFrameTime = 0;

let radioMode = 'message';

let radioMessage = '';

let radioEnergyAmount = 5;

let selectedTeamId = null;
let lastRadioPingAt = -1;
let lastRadioSentAt = -1;
let radarTimer;
let joinRoomFetchTimer = null;
let lobbyTeams = [];
let lobbySlots = [];
let lobbyHasMap = false;
let lobbyMapName = '';
let localIsObserver = false;
let selectedBuilding = null;
let showAimPreview = true;
let lastActiveTowerKey = 'main';

let animId = null;

let towerListDirty = true;
let statusBarDirty = true;

let rejoinAttempted = false;
let matchSearching = false;
let isRanked = false;
let rivalReconnectAt = 0;
let lastHudSecond = -1;
let lastFogWait = -1;
let lastChargeNotice = '';

/** 大厅席位在线状态 { playerIndex, nickname, disconnected } */
let roomPlayerStatus = [];

const DISCONNECT_NOTICE_MS = 30000;
let disconnectNoticeTimer = null;
let connectionPendingSince = null;



function getServerUrl() {
  const native = window.phyfogDesktop;
  if (native?.serverUrl) return String(native.serverUrl).replace(/\/$/, '');
  // Capacitor without inject (https://localhost) still needs the game server
  if (window.Capacitor?.isNativePlatform?.()) return 'https://rw.udclass.top';
  const origin = window.location.origin.replace(/\/$/, '');
  if (origin.startsWith('file:') || origin.includes('localhost')) {
    if (native?.isMobile) return 'https://rw.udclass.top';
  }
  return origin;
}



function getNickname() {

  return $('#nicknameCreate')?.value.trim()

    || $('#nicknameJoin')?.value.trim()

    || Auth.getUser()?.username

    || loadSession()?.nickname

    || '';

}

function syncNicknameFromAuth() {
  const user = Auth.getUser();
  if (!user?.username) return;
  if ($('#nicknameCreate')) $('#nicknameCreate').value = user.username;
  if ($('#nicknameJoin')) $('#nicknameJoin').value = user.username;
}

function refreshAuthUI() {
  const loggedIn = Auth.isLoggedIn();
  $('#authToggle').classList.toggle('hidden', loggedIn);
  if (loggedIn) {
    $('#authToggle').setAttribute('aria-expanded', 'false');
    $('#authLoggedOut').classList.add('hidden');
  }
  $('#authLoggedIn')?.classList.toggle('hidden', !loggedIn);
  $('#btnQuickMatch')?.classList.toggle('hidden', !loggedIn);
  if (loggedIn) {
    const u = Auth.getUser();
    $('#authWelcome').textContent = `你好，${u?.username || ''}`;
    $('#authCoins').textContent = u?.coins ?? 0;
    $('#authRating').textContent = u?.rating ?? 1000;
    syncNicknameFromAuth();
  } else {
    matchSearching = false;
    updateMatchUI();
  }
}

function updateMatchUI() {
  for (const id of ['btnCreate', 'btnJoin', 'btnDoCreate', 'btnDoJoin', 'btnTutorial', 'btnChallenges']) {
    $('#' + id).disabled = matchSearching || rejoinAttempted;
  }
  const btn = $('#btnQuickMatch');
  const status = $('#matchStatus');
  if (!btn || !status) return;
  btn.disabled = rejoinAttempted;
  if (!Auth.isLoggedIn()) {
    btn.classList.add('hidden');
    status.classList.add('hidden');
    return;
  }
  btn.classList.remove('hidden');
  if (rejoinAttempted) {
    status.textContent = '正在恢复对局…';
    status.classList.remove('hidden');
  } else if (matchSearching) {
    btn.textContent = '取消匹配';
    btn.classList.add('is-searching');
    status.textContent = '正在寻找对手…';
    status.classList.remove('hidden');
  } else {
    btn.textContent = '随机匹配（排位）';
    btn.classList.remove('is-searching');
    status.classList.add('hidden');
  }
}

async function refreshAuthFromServer() {
  if (!Auth.isLoggedIn()) return;
  const res = await Auth.fetchMe();
  if (res.ok && res.user) {
    Auth.updateUser(res.user);
    refreshAuthUI();
  }
}



function saveSession() {

  if (!net.roomCode) return;

  sessionStorage.setItem(SESSION_KEY, JSON.stringify({

    serverUrl: getServerUrl(),

    roomCode: net.roomCode,

    nickname: getNickname(),

    playerIndex: net.playerIndex,

    isHost: !!net.isHost,

    inGame: !!game,
    isRanked,

  }));

}



function loadSession() {

  try {

    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');

  } catch {

    return null;

  }

}



function clearSession() {

  sessionStorage.removeItem(SESSION_KEY);

}



function connectNetwork() {
  const url = getServerUrl().replace(/\/$/, '') || window.location.origin;
  if (net.socket?.connected && net.serverUrl === url) {
    clearDisconnectNotice();
    $('#connStatus').textContent = '已连接';
    $('#connStatus').className = 'conn-status ok';
    return url;
  }
  clearDisconnectNoticeTimer();
  if (!connectionPendingSince) connectionPendingSince = Date.now();
  net.connect(url);
  $('#connStatus').textContent = '连接中…';
  $('#connStatus').className = 'conn-status';
  return url;
}

async function ensureConnected() {
  connectNetwork();
  await net.waitForConnect();
}



function restoreSessionFields() {

  const saved = loadSession();

  if (!saved) return;

  if (saved.nickname) {

    if ($('#nicknameCreate')) $('#nicknameCreate').value = saved.nickname;

    if ($('#nicknameJoin')) $('#nicknameJoin').value = saved.nickname;

  }

  if (saved.roomCode && $('#roomCodeInput')) $('#roomCodeInput').value = saved.roomCode;

}



restoreSessionFields();
refreshAuthUI();
if (window.phyfogDesktop?.isDesktop || window.phyfogDesktop?.isMobile || window.Capacitor?.isNativePlatform?.()) {
  const mapLink = document.getElementById('mapEditorLink');
  if (mapLink) mapLink.classList.add('hidden');
  document.title = 'PhyFog Radiant War';
}
refreshAuthFromServer();
connectionPendingSince = Date.now();
connectNetwork();
net.on('connect', onSocketConnected);
net.on('disconnect', onSocketDisconnected);
net.on('connect_error', onSocketConnectError);



function clearDisconnectNoticeTimer() {
  if (disconnectNoticeTimer) {
    clearTimeout(disconnectNoticeTimer);
    disconnectNoticeTimer = null;
  }
}

function clearDisconnectNotice() {
  clearDisconnectNoticeTimer();
  connectionPendingSince = null;
}

function scheduleDisconnectNotice(message) {
  clearDisconnectNoticeTimer();
  if (!connectionPendingSince) connectionPendingSince = Date.now();
  const elapsed = Date.now() - connectionPendingSince;
  const delay = Math.max(0, DISCONNECT_NOTICE_MS - elapsed);
  disconnectNoticeTimer = setTimeout(() => {
    if (net.socket?.connected) return;
    $('#connStatus').textContent = '已断线';
    $('#connStatus').className = 'conn-status err';
    toast(message, true);
  }, delay);
}

function onSocketConnected() {
  clearDisconnectNotice();
  $('#connStatus').textContent = '已连接';
  $('#connStatus').className = 'conn-status ok';
  tryAutoRejoin();
}

function onSocketDisconnected() {
  matchSearching = false;
  rejoinAttempted = false;
  updateMatchUI();
  net.roomJoined = false;
  if (!connectionPendingSince) connectionPendingSince = Date.now();
  $('#connStatus').textContent = '连接中…';
  $('#connStatus').className = 'conn-status';
  scheduleDisconnectNotice('与服务器断线');
}

function onSocketConnectError(d) {
  if (!connectionPendingSince) connectionPendingSince = Date.now();
  $('#connStatus').textContent = '连接中…';
  $('#connStatus').className = 'conn-status';
  scheduleDisconnectNotice('无法连接服务器: ' + (d?.message || ''));
}



function resolveLocalPlayerIdx(players) {
  const me = (players || []).find((p) => p.id === net.id);
  if (me?.isLobbyObserver) {
    localIsObserver = true;
    return me.playerIndex ?? 0;
  }
  localIsObserver = false;
  if (me && me.playerIndex != null) return me.playerIndex;
  return net.playerIndex ?? 0;
}

function isForceSeeAll() {
  return localIsObserver || !!(game?.players[localPlayerIdx]?.isObserver && !game?.players[localPlayerIdx]?.alive);
}

function updateLobbyControls() {
  const inGame = !!game;
  $('#hostControls')?.style && ($('#hostControls').style.display = inGame ? 'flex' : 'none');
  const canStart = !inGame && net.isHost && lobbyHasMap;
  $('#btnStartGame').style.display = canStart ? 'block' : 'none';
  const returnBtn = $('#btnReturnLobby');
  if (returnBtn) {
    returnBtn.style.display = inGame && !isRanked && (net.isHost || game?.winner != null) ? '' : 'none';
  }
  $('#btnPause').classList.toggle('hidden', isRanked || tutorialActive);
  $('#btnSurrender')?.classList.toggle('hidden', !inGame || !game?.isClassic?.() || localIsObserver || game?.winner != null);
  $('#btnReady')?.classList.toggle('hidden', !lobbyHasMap && !inGame);
  $('#btnDissolveRoom')?.classList.toggle('hidden', inGame || !net.isHost);
  $('#btnLeaveRoom')?.classList.toggle('hidden', inGame || net.isHost);
  updateLobbyMapUI();
}

let previewMap;
let previewSlots;
function updateLobbyMapUI() {
  const status = $('#lobbyMapStatus');
  const loadLabel = $('#lobbyMapLoadLabel');
  const fileName = $('#lobbyMapFileName');
  if (!status) return;

  if (lobbyHasMap) {
    const mode = lobbyTeams.length && mapData?.physicsMode === 'simulation' ? ' · 仿真光学版' : '';
    status.textContent = `已载入：${lobbyMapName || '自定义地图'}${mode}`;
    status.classList.add('loaded');
  } else {
    status.textContent = net.isHost ? '请载入地图后开始选位' : '等待房主载入地图…';
    status.classList.remove('loaded');
  }

  loadLabel?.classList.toggle('hidden', !net.isHost || !!game);
  $('#loadArena').classList.toggle('hidden', !net.isHost || !!game);
  if (fileName && !net.isHost) fileName.textContent = '';
  if (game) return;
  const md = net.isHost && lobbyHasMap ? mapData : null;
  const slots = lobbyHasMap ? lobbySlots : null;
  const slotCount = slots?.length || 0;
  const signature = slots?.map(s => [s.index, s.teamId, s.taken].join(':')).join('|') ?? '';
  if (previewMap !== md || previewSlots !== signature) {
    drawLobbyPreview($('#lobbyPreview'), md, slots);
    previewMap = md;
    previewSlots = signature;
  }
  const size = md?.settings?.gridSize;
  $('#chartScale').textContent = size ? `${size} × ${size}  /  战场预览`
    : slotCount ? `${slotCount} 席  /  席位示意` : '等待载入地图';
}

window.addEventListener('phyfog:theme', () => {
  previewSlots = undefined;
  if ($('#lobbyScreen').classList.contains('active')) updateLobbyMapUI();
});

function setSyncOverlay(show, text) {
  const el = $('#syncOverlay');
  const txt = $('#syncOverlayText');
  if (!el) return;
  if (txt && text) txt.textContent = text;
  el.classList.toggle('hidden', !show);
}



async function tryAutoRejoin(saved = loadSession()) {
  if (rejoinAttempted || net.roomJoined || tutorialActive) return;
  if (!saved?.roomCode || !saved?.nickname) return;
  rejoinAttempted = true;
  updateMatchUI();
  try {
    await net.waitForConnect();
  } catch {
    rejoinAttempted = false;
    updateMatchUI();
    return;
  }
  const socketId = net.socket.id;
  const deadline = Date.now() + 45000;
  let res;
  while (rejoinAttempted && net.socket?.id === socketId) {
    res = await net.rejoinRoom(saved.roomCode, saved.nickname, saved.playerIndex);
    if (!res?.retryable || Date.now() >= deadline) break;
    // A reconnect can beat the previous socket's disconnect event.
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!rejoinAttempted || net.socket?.id !== socketId) return;
  rejoinAttempted = false;
  updateMatchUI();
  if (!res?.ok) {
    if (saved.isRanked || isRanked || saved.inGame) {
      leaveFinishedRoom();
      refreshAuthFromServer();
      toast(res?.error || '对局已结束');
    } else clearSession();
    return;

  }

  updateLobbyServerHint();
  updateLobbyControls();

  $('#lobbyRoomCode').textContent = res.roomCode;

  if (res.inGame) {

    // game:rejoin 事件会恢复游戏界面

    return;

  }

  showScreen('lobbyScreen');

}



function getTutorialCtx() {
  return { selectedBand, visibleEnergy };
}

function teamName(teamId) {
  const teams = game?.teams || mapData?.settings?.teams || lobbyTeams || [];
  return teams.find((t) => t.id === teamId)?.name || `队伍${teamId}`;
}

function renderLobbySlotPick(slots, players) {
  const box = $('#lobbySlotPick');
  const section = $('#lobbySlotSection');
  if (!box) return;
  box.innerHTML = '';
  if (!lobbyHasMap) {
    section?.querySelector('.panel-guide')?.replaceChildren(
      document.createTextNode('等待房主载入地图后选择席位'),
    );
    return;
  }
  section?.querySelector('.panel-guide')?.replaceChildren(
    document.createTextNode('选择你的席位'),
  );
  const me = (players || []).find((p) => p.id === net.id);
  (slots || []).forEach((slot) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lobby-slot-btn';
    const team = teamName(slot.teamId);
    btn.textContent = slot.taken ? `P${slot.index + 1}（占用）` : `P${slot.index + 1} · ${team}`;
    btn.disabled = slot.taken && me?.playerIndex !== slot.index;
    if (me?.playerIndex === slot.index) btn.classList.add('selected');
    btn.addEventListener('click', async () => {
      const res = await net.pickSlot(slot.index);
      if (!res?.ok) toast(res?.error || '选位失败', true);
      else {
        net.playerIndex = res.playerIndex;
        localIsObserver = !!res.isLobbyObserver;
        saveSession();
      }
    });
    box.appendChild(btn);
  });
  const obsBtn = document.createElement('button');
  obsBtn.type = 'button';
  obsBtn.className = 'lobby-slot-btn lobby-slot-observer';
  obsBtn.textContent = '观察者（全盘视野）';
  if (me?.isLobbyObserver) obsBtn.classList.add('selected');
  obsBtn.addEventListener('click', async () => {
    const res = await net.pickSlot('observer');
    if (!res?.ok) toast(res?.error || '选位失败', true);
    else {
      net.playerIndex = null;
      localIsObserver = true;
      saveSession();
    }
  });
  box.appendChild(obsBtn);
}

function getRelocateCost() {
  const p = game?.players[localPlayerIdx];
  const count = p?.relocateCount ?? 0;
  return CLASSIC_RULES.RELOCATE_BASE_COST + count * CLASSIC_RULES.RELOCATE_COST_INCREMENT;
}

function updateRelocateButtonLabel() {
  const btn = $('#btnRelocateMain');
  if (!btn || !game?.isClassic?.()) return;
  btn.textContent = `↔ 主光塔易位 (${getRelocateCost()}J)`;
}

function syncAllAimPreviews() {
  if (!renderer || !game || localIsObserver) {
    renderer?.setClassicAimPreview(null);
    renderer?.setSimCenterAimPreview(null);
    renderer?.setBeamAimPreview(null);
    return;
  }
  if (!challenge && buildMode === 'mirror' && game.isClassic?.()) {
    renderer.setClassicAimPreview(null);
    renderer.setSimCenterAimPreview(null);
    renderer.setBeamAimPreview(null);
    return;
  }
  const p = game.players[localPlayerIdx];
  if (!p?.alive || !(challenge ? renderer.showAimPreview : showAimPreview)) {
    renderer.setClassicAimPreview(null);
    renderer.setSimCenterAimPreview(null);
    renderer.setBeamAimPreview(null);
    return;
  }

  const aim = game.getAimRotation(localPlayerIdx);
  if (!aim) {
    renderer.setClassicAimPreview(null);
    renderer.setSimCenterAimPreview(null);
    renderer.setBeamAimPreview(null);
    return;
  }

  const pos = game.getActiveTowerPos(localPlayerIdx);
  const sim = game.isSimulation?.();
  const bandId = selectedBand;
  const energy = bandId === 'visible' ? visibleEnergy : (BANDS[bandId]?.cost ?? 5);
  const shootOriginKey = p.activeTower?.type === 'attack' && p.activeTower.key
    ? p.activeTower.key
    : cellKey(p.towerX, p.towerY);
  const aimOpts = {
    viewerIdx: localPlayerIdx,
    energy,
    shootOriginKey,
    cells: game.cells,
    mediumDistribution: game.mediumDistribution,
    canSee: (gx, gy) => game.canSee(localPlayerIdx, gx, gy),
  };

  const buildPath = (angle, id) => computeAimLine(
    game.rayCaster,
    { x: pos.x, y: pos.y },
    angle,
    id,
    aimOpts,
  );

  renderer.setSimCenterAimPreview(null);
  renderer.setClassicAimPreviewStyle(
    bandId === 'gamma' ? 'gamma' : bandId === 'infrared' ? 'infrared' : 'classic',
  );

  if (sim && usesBeamAimDial() && bandId !== 'gamma') {
    const center = aim.angle;
    const traced = traceSimulationFan(
      game._simTraceCtx(),
      { x: pos.x + 0.5, y: pos.y + 0.5 },
      center,
      beamSpreadDeg,
      bandId,
      energy,
      localPlayerIdx,
      { rayCount: game.simulationSettings?.rayCount ?? 17 },
    );
    renderer.setBeamAimPreview({
      center,
      spread: beamSpreadDeg,
      bandId,
      energy,
      beamPolygon: traced.beamPolygon,
    });
    const path = buildPath(center, bandId);
    renderer.setClassicAimPreview(path);
    renderer.setShowClassicAimPreview(true);
    return;
  }

  renderer.setBeamAimPreview(null);
  const path = buildPath(aim.angle, bandId);
  renderer.setClassicAimPreview(path);
  renderer.setShowClassicAimPreview(true);
}

/** @deprecated alias */
function syncClassicAimPreview() {
  syncAllAimPreviews();
}

function selectBuildingAt(x, y) {
  if (!game?.isClassic?.()) return false;
  if (!game.canSee(localPlayerIdx, x, y)) return false;

  for (let i = 0; i < game.players.length; i++) {
    const pl = game.players[i];
    if (!pl?.alive || pl.towerX !== x || pl.towerY !== y) continue;
    const same = selectedBuilding?.x === x && selectedBuilding?.y === y && selectedBuilding?.isMainTower;
    selectedBuilding = same ? null : { x, y, isMainTower: true, ownerIdx: i };
    renderer?.clearOpticsSelection();
    renderer?.clearSolarSelection();
    renderer?.clearFogTowerSelection();
    renderer?.clearEmptyCellSelection();
    updateMediumInfoPanel();
    updateOpticsInfoPanel();
    updateSolarInfoPanel();
    updateFogTowerInfoPanel();
    updateUnitActionPanel();
    return true;
  }

  const cellEl = game.cells[`${x},${y}`];
  if (!cellEl) return false;
  const inspectable = ['wall', 'lead', 'solar', 'attack_tower', 'mirror', 'lens', 'beacon', 'fog_tower'];
  if (!inspectable.includes(cellEl.type)) return false;

  const same = selectedBuilding?.x === x && selectedBuilding?.y === y && !selectedBuilding?.isMainTower;
  selectedBuilding = same ? null : { x, y, ownerIdx: cellEl.owner };
  renderer?.clearEmptyCellSelection();

  if (cellEl.type === 'mirror' || cellEl.type === 'lens') {
    if (same) renderer?.clearOpticsSelection();
    else renderer?.selectOpticsAt(game, localPlayerIdx, x, y);
    updateOpticsInfoPanel();
  } else {
    renderer?.clearOpticsSelection();
    updateOpticsInfoPanel();
  }

  if (cellEl.type === 'solar') {
    if (same) renderer?.clearSolarSelection();
    else renderer?.selectSolarAt(game, localPlayerIdx, x, y);
    updateSolarInfoPanel();
  } else {
    renderer?.clearSolarSelection();
    updateSolarInfoPanel();
  }

  if (cellEl.type === 'fog_tower') {
    if (same) renderer?.clearFogTowerSelection();
    else renderer?.selectFogTowerAt(game, localPlayerIdx, x, y);
    updateFogTowerInfoPanel();
  } else {
    renderer?.clearFogTowerSelection();
    updateFogTowerInfoPanel();
  }

  updateUnitActionPanel();
  updateMediumInfoPanel();
  return true;
}

function updateMediumInfoPanel() {
  const panel = $('#mediumInfoPanel');
  const text = $('#mediumInfoText');
  if (!panel || !text || !game) return;

  const sel = renderer?.selectedEmptyCell;
  if (!sel) {
    panel.classList.add('hidden');
    return;
  }
  if (game.cells[`${sel.x},${sel.y}`]) {
    renderer?.clearEmptyCellSelection();
    panel.classList.add('hidden');
    return;
  }
  if (!game.canSee(localPlayerIdx, sel.x, sel.y)) {
    panel.classList.add('hidden');
    return;
  }

  const md = game.mediumDistribution;
  const region = getRegionIndexAtCell(sel.x, sel.y, md);
  const n = getRefractiveIndexAt(sel.x + 0.5, sel.y + 0.5, md);
  panel.classList.remove('hidden');
  let html = `<strong>(${sel.x}, ${sel.y})</strong><br>折射率 <strong>n = ${formatStat(n)}</strong>`;
  if (mediumDistributionActive(md)) {
    html += `<br>介质区域 <strong>区域 ${region + 1}</strong>`;
  }
  text.innerHTML = html;
}

/** @deprecated alias */
function selectFriendlyUnit(x, y) {
  return selectBuildingAt(x, y);
}

function updateUnitActionPanel() {
  const panel = $('#unitActionPanel');
  const text = $('#unitActionText');
  const sellBtn = $('#btnSellBuilding');
  const repairBtn = $('#btnRepairUnit');
  if (!panel || !text || !game?.isClassic?.()) {
    panel?.classList.add('hidden');
    return;
  }
  if (!selectedBuilding) {
    panel.classList.add('hidden');
    return;
  }
  const lp = game.players[localPlayerIdx];
  const ownerIdx = selectedBuilding.ownerIdx ?? localPlayerIdx;
  const isMain = !!selectedBuilding.isMainTower;
  const el = isMain ? null : game.cells[`${selectedBuilding.x},${selectedBuilding.y}`];

  if (!isMain && !el) {
    panel.classList.add('hidden');
    return;
  }

  let label = '主光塔';
  let hp = lp?.hp ?? 0;
  let maxHp = lp?.maxHp ?? 100;
  let repairCount = lp?.mainRepairCount ?? 0;
  let repairUntil = lp?.mainRepairUntil ?? 0;
  let canSell = false;
  let canRepairUnit = false;

  if (isMain) {
    const ownerPl = game.players[ownerIdx];
    label = ownerIdx === localPlayerIdx ? '主光塔' : `P${ownerIdx + 1} 主光塔`;
    hp = ownerPl?.hp ?? 0;
    maxHp = ownerPl?.maxHp ?? 100;
    repairCount = ownerPl?.mainRepairCount ?? 0;
    repairUntil = ownerPl?.mainRepairUntil ?? 0;
    canRepairUnit = ownerIdx === localPlayerIdx;
  } else if (el.type === 'beacon') {
    const beacon = game.beacons?.find(
      (b) => b.x === selectedBuilding.x && b.y === selectedBuilding.y,
    );
    label = '信标';
    panel.classList.remove('hidden');
    const owner = beacon?.owner != null ? game.players[beacon.owner] : null;
    let html = `<strong>${label}</strong> (${selectedBuilding.x}, ${selectedBuilding.y})<br>`;
    if (owner) {
      html += `占领：<strong>P${beacon.owner + 1}</strong> <span></span><br>`;
      html += `充能 ${formatStat(beacon.charge ?? 0)}J`;
    } else {
      html += '未激活';
    }
    html += `<br>信标视野半径 <strong>${CLASSIC_RULES.BEACON_VISION_RADIUS}</strong> 格`;
    text.innerHTML = html;
    if (owner) text.querySelector('span').textContent = owner.nickname || '';
    sellBtn?.classList.add('hidden');
    repairBtn?.classList.add('hidden');
    return;
  } else {
    const cfg = BUILD_COSTS[el.type];
    label = cfg?.label || el.type;
    hp = el.hp ?? 0;
    maxHp = el.maxHp ?? 0;
    repairCount = el.repairCount ?? 0;
    repairUntil = el.repairUntil ?? 0;
    const owned = el.owner === localPlayerIdx
      || (el.type === 'attack_tower' && game._ownsAttackTower?.(localPlayerIdx, `${el.x},${el.y}`));
    const sellable = ['wall', 'lead', 'solar', 'attack_tower', 'fog_tower'].includes(el.type);
    canSell = sellable && owned;
    canRepairUnit = owned && el.hp != null && !['beacon'].includes(el.type);
  }

  const repairCost = roundStat(
    CLASSIC_RULES.REPAIR_BASE_COST + repairCount * CLASSIC_RULES.REPAIR_COST_INCREMENT,
  );
  const repairCd = Math.max(0, repairUntil - getDisplayGameTime());
  const atFullHp = hp >= maxHp;
  const sellRefund = !canSell ? 0 : roundStat(
    (el?.buildCost ?? BUILD_COSTS[el?.type]?.baseCost ?? 0) * CLASSIC_RULES.SELL_REFUND_RATIO,
  );

  panel.classList.remove('hidden');
  let html = `<strong>${label}</strong> (${selectedBuilding.x}, ${selectedBuilding.y})<br>`
    + `HP ${formatStat(hp)} / ${formatStat(maxHp)}`;
  if (canSell) {
    html += `<br>变卖返还 <strong>${formatStat(sellRefund)}J</strong>（60%）`;
  }
  if (canRepairUnit) {
    html += `<br>维修 <strong>${formatStat(repairCost)}J</strong> → +${CLASSIC_RULES.REPAIR_HP}HP`;
    if (atFullHp) html += ' · 已满血';
    else if (repairCd > 0.05) html += ` · CD ${repairCd.toFixed(0)}s`;
  }
  text.innerHTML = html;

  sellBtn?.classList.toggle('hidden', !canSell);
  if (repairBtn) {
    repairBtn.classList.toggle('hidden', !canRepairUnit);
    repairBtn.disabled = !canRepairUnit || atFullHp || repairCd > 0.05 || (lp?.energy ?? 0) < repairCost;
    if (!canRepairUnit) {
      repairBtn.textContent = '维修';
    } else if (repairCd > 0.05) {
      repairBtn.textContent = `维修 (${repairCd.toFixed(0)}s)`;
    } else if (atFullHp) {
      repairBtn.textContent = '维修 (已满血)';
    } else {
      repairBtn.textContent = `维修 (${formatStat(repairCost)}J → +${CLASSIC_RULES.REPAIR_HP}HP)`;
    }
  }
}

/** @deprecated alias */
function updateSellBuildingPanel() {
  updateUnitActionPanel();
}

function buildTeamPickContent(t, slots) {
  if (!slots) {
    return `<span class="team-pick-name">${t.name}</span>`;
  }
  const teamSlots = slots.filter((s) => Number(s.teamId) === Number(t.id));
  const total = teamSlots.length;
  const joined = teamSlots.filter((s) => s.taken).length;
  return `<span class="team-pick-name">${t.name}</span>`
    + `<span class="team-pick-meta">已${joined}人 / 需${total}人</span>`;
}

function syncTeamPickSelection(box) {
  if (!box) return;
  box.querySelectorAll('.team-pick-btn').forEach((btn) => {
    const teamId = Number(btn.dataset.teamId);
    btn.classList.toggle('selected', teamId === selectedTeamId);
  });
}

function renderTeamPick(containerId, teams, slots) {
  const id = String(containerId || '').replace(/^#/, '');
  const box = document.getElementById(id);
  if (!box) return;
  if (!teams?.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = '';
  teams.forEach((t) => {
    const freeSlots = slots
      ? slots.filter((s) => s.teamId === t.id && !s.taken).length
      : null;
    const full = freeSlots === 0;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'team-pick-btn';
    btn.dataset.teamId = String(t.id);
    btn.style.setProperty('--team-color', t.color || '#3b82f6');
    btn.disabled = full;
    btn.innerHTML = full
      ? `<span class="team-pick-name">${t.name}（已满）</span>${slots ? `<span class="team-pick-meta">已${slots.filter((s) => Number(s.teamId) === Number(t.id) && s.taken).length}人 / 需${slots.filter((s) => Number(s.teamId) === Number(t.id)).length}人</span>` : ''}`
      : buildTeamPickContent(t, slots);
    if (selectedTeamId === t.id) btn.classList.add('selected');
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      selectedTeamId = t.id;
      syncTeamPickSelection(box);
    });
    box.appendChild(btn);
  });
  if (!selectedTeamId || !teams.some((t) => t.id === selectedTeamId)) {
    const first = teams.find((t) => {
      if (!slots) return true;
      return slots.some((s) => s.teamId === t.id && !s.taken);
    }) || teams[0];
    selectedTeamId = first?.id ?? teams[0].id;
  }
  syncTeamPickSelection(box);
}

function renderCreateTeamPick() {
  renderTeamPick('createTeamPick', mapData?.settings?.teams);
}

async function refreshJoinTeamPick() {
  const code = $('#roomCodeInput')?.value.trim();
  if (!code || code.length !== 6) {
    renderTeamPick('joinTeamPick', null);
    return;
  }
  try {
    await ensureConnected();
  } catch {
    return;
  }
  const info = await net.fetchRoomInfo(code);
  if (!info?.ok) {
    renderTeamPick('joinTeamPick', null);
    return;
  }
  renderTeamPick('joinTeamPick', info.teams, info.slots);
}

function showRadioRadar(contact) {
  if (!contact) return;
  const recipientIdx = contact.recipientIdx ?? localPlayerIdx;
  if (recipientIdx !== localPlayerIdx) return;

  const fromIdx = contact.fromIdx;
  const sender = fromIdx != null ? game?.players[fromIdx] : null;
  const senderLabel = sender?.nickname || (fromIdx != null ? `P${fromIdx + 1}` : '友军');
  const text = contact.message
    ? `${senderLabel}: ${contact.message}`
    : `收到 ${senderLabel} 的无线电 · 已获得其视野`;

  pulseRadioRadar(text, false);
}

/** 发射者：无线电命中友军时的成功反馈 */
function showRadioSent(contact) {
  if (!contact || contact.fromIdx !== localPlayerIdx) return;
  const ally = game?.players[contact.allyIdx];
  const allyLabel = ally?.nickname || `P${contact.allyIdx + 1}`;
  const text = contact.message
    ? `无线电已送达 ${allyLabel}：${contact.message}`
    : `无线电已送达 ${allyLabel} · 联络成功`;

  pulseRadioRadar(text, true);
}

function hideRadioRadar() {
  clearTimeout(radarTimer);
  for (const el of $$('.radio-radar')) el.classList.add('hidden');
}

function pulseRadioRadar(text, sent) {
  clearTimeout(radarTimer);
  radarTimer = setTimeout(hideRadioRadar, 8000);
  [$('#radioRadar'), $('#mobileRadioRadar')].forEach((el) => {
    if (!el) return;
    el.classList.remove('hidden');
    el.classList.toggle('is-sent', !!sent);
    el.classList.remove('is-ping');
    void el.offsetWidth;
    el.classList.add('is-ping');
  });
  const label = sent ? '无线电发送' : '无线电联络';
  [$('#radioRadar .radio-radar-label'), $('#mobileRadioRadar .radio-radar-label')].forEach((el) => {
    if (el) el.textContent = label;
  });
  const textEl = $('#radioRadarText');
  const mobileTextEl = $('#mobileRadioRadarText');
  if (textEl) textEl.textContent = text;
  if (mobileTextEl) mobileTextEl.textContent = text;
}

function checkRadioPingFromState() {
  const p = game?.players[localPlayerIdx];
  if (p?.radioPing) {
    const at = p.radioPing.at ?? 0;
    if (at !== lastRadioPingAt) {
      lastRadioPingAt = at;
      showRadioRadar({ ...p.radioPing, recipientIdx: localPlayerIdx });
    }
  }
  if (p?.radioSentPing) {
    const at = p.radioSentPing.at ?? 0;
    if (at !== lastRadioSentAt) {
      lastRadioSentAt = at;
      showRadioSent({
        fromIdx: localPlayerIdx,
        allyIdx: p.radioSentPing.allyIdx,
        message: p.radioSentPing.message || '',
      });
    }
  }
}

function selectTutorialBand(bandId) {
  if (!bandId || !BANDS[bandId]) return;
  selectedBand = bandId;
  $$('.band-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.bandId === bandId);
  });
  $('#visibleSlider')?.classList.toggle('hidden', bandId !== 'visible');
  updateBandExtraPanels();
}

function applyTutorialStepChange(step) {
  if (!step) return;
  setToolPanel(step.advance === 'build' ? 'build' : 'bands');
  const player = game.players[0];
  player.fireCooldownUntil = 0;
  if (Number.isFinite(step.aimAngle)) {
    game.switchTower(0, 'main');
    setLocalAimAbsolute(step.aimAngle, true);
    aimDial?.syncFromGame();
  }
  if (step.selectBand) selectTutorialBand(step.selectBand);
  if (step.advance === 'beacon') {
    setVisibleEnergy(Math.max(visibleEnergy, 8));
  }
  if (step.advance === 'build' && step.buildType) {
    buildMode = step.buildType;
    $$('.build-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.buildId === step.buildType);
    });
    $('#buildEnergyPanel')?.classList.toggle('hidden', !BUILD_COSTS[step.buildType]?.hpFromEnergy
      && !BUILD_COSTS[step.buildType]?.hpFromHalfEnergy);
    $('#lensBuildPanel')?.classList.toggle('hidden', step.buildType !== 'lens');
    updateDialForBuildMode();
  } else {
    buildMode = null;
    $$('.build-btn').forEach((b) => b.classList.remove('active'));
    $('#buildEnergyPanel')?.classList.add('hidden');
    $('#lensBuildPanel')?.classList.add('hidden');
    updateDialForBuildMode();
  }
  $('#buildHelp').textContent = BUILD_HELP[buildMode] || '';
}

function startTutorial(index = -1) {
  if (tutorialActive) return;
  if (matchSearching) return toast('请先取消匹配再进入教程');
  if (animId) {
    cancelAnimationFrame(animId);
    animId = null;
  }

  tutorialActive = true;
  isRanked = false;
  localIsObserver = false;
  selectedBuilding = null;
  roomPlayerStatus = [];
  const level = CHALLENGES[index];
  challenge = level ? { level, index, placements: [], shots: 0, hint: 0 } : null;
  $('#gameScreen').classList.toggle('is-challenge', !!challenge);
  mapData = level?.map || TUTORIAL_MAP;
  $('#challengePanel').classList.toggle('hidden', !challenge);
  $('#btnSurrender').classList.add('hidden');
  $('#hostControls').style.display = 'flex';
  buildMode = null;
  relocateMode = false;
  selectedBand = 'visible';
  visibleEnergy = level?.energy ?? 5;
  gameSync.reset();
  setSyncOverlay(false);

  game = new GameLogic(mapData, null);
  game.setNicknames([
    { nickname: '你', playerIndex: 0 },
    { nickname: level ? '靶塔' : '友军', playerIndex: 1 },
    { nickname: '敌军', playerIndex: 2 },
  ]);
  localPlayerIdx = 0;
  $('#physicsModeBadge').classList.add('hidden');

  renderer?.destroy();
  renderer = new MapRenderer($('#gameCanvas'), $('#canvasWrap'), { fitBoard: !!level });

  buildBandUI();
  buildBuildUI();
  updateVisibleBandPanels();
  setVisibleEnergy(visibleEnergy);

  showScreen('gameScreen');
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!renderer || !game || !tutorialActive) return;
      renderer.resize(game.gridSize, game.cellSize);
      if (challenge) {
        const center = (game.gridSize - 1) / 2;
        renderer.panToCell(center, center, game, 0);
      } else renderer.panToCell(8, 10, game, 0);
    });
  });

  $('#gameRoomCode').textContent = level ? '单人挑战' : '教程';
  $('#btnPause')?.classList.add('hidden');
  const returnBtn = $('#btnReturnLobby');
  if (returnBtn) {
    returnBtn.style.display = '';
    returnBtn.textContent = level ? '退出挑战' : '退出教程';
  }

  towerListDirty = true;
  updateHUD();
  updateTowerListUI();
  updateStatusBar();

  startGameLoop();

  initAimDial();
  initMirrorBuildDial();
  updateDialForBuildMode();
  aimDial?.syncFromGame();

  if (challenge) {
    setToolPanel('build');
    const number = String(index + 1).padStart(2, '0');
    $('#challengeNumber').textContent = `${number}　${level.title}`;
    $('#challengeStage').textContent = `${number} / ${String(CHALLENGES.length).padStart(2, '0')}`;
    $('#challengeTitle').textContent = level.title;
    $('#challengeGoal').textContent = level.objective;
    $('#challengeNext').classList.add('hidden');
    $('#challengeHint').textContent = '提示';
    $('#challengeHint').disabled = false;
    arrangeChallengeActions();
    initChallengeOptics();
    updateChallengeReadout();
    $('#buildButtons button').click();
    return;
  }
  if (!tutorial) {
    tutorial = new Tutorial({
      steps: TUTORIAL_STEPS,
      overlayEl: $('#tutorialOverlay'),
      getGame: () => game,
      getCtx: getTutorialCtx,
      onStepChange: applyTutorialStepChange,
      onExit: exitTutorial,
    });
  }
  tutorial.start();
}

function exitTutorial() {
  if (!tutorialActive) return;
  tutorialActive = false;
  $('#tutorialOverlay')?.classList.add('hidden');
  if (tutorial) tutorial._active = false;

  stopGameLoop();
  buildMode = null;
  updateDialForBuildMode();
  $('#btnPause')?.classList.remove('hidden');
  const returnBtn = $('#btnReturnLobby');
  if (returnBtn) returnBtn.textContent = '返回大厅';
  showScreen('entryScreen');
}

const wideBench = window.matchMedia('(min-width: 921px) and (min-height: 720px)');
function arrangeChallengeActions() {
  const atBottom = challenge && wideBench.matches && document.documentElement.dataset.theme !== 'lab';
  const parent = atBottom ? $('.game-sidebar') : $('#challengePanel');
  const actions = $('.challenge-actions');
  if (actions.parentElement !== parent) parent.append(actions);
}
wideBench.addEventListener('change', arrangeChallengeActions);
window.addEventListener('phyfog:theme', arrangeChallengeActions);

function syncDiagramOptions() {
  if (!challenge) return;
  renderer.showNormals = $('#challengeNormals').checked;
  renderer.showAimPreview = $('#challengePreview').checked;
}

function setOpticValue(value) {
  if (!challenge) return;
  const slider = $('#opticSlider');
  slider.value = value;
  $('#opticValue').value = slider.value;
  if (challenge.level.allowedBuilds[0] === 'mirror') {
    mirrorBuildAngle = slider.valueAsNumber;
  } else {
    lensBuildFocal = slider.valueAsNumber;
    $('#lensBuildFocal').value = slider.value;
    $('#lensBuildFocalVal').textContent = slider.value;
  }
}

function initChallengeOptics() {
  const { level, index } = challenge;
  const lens = level.allowedBuilds[0] === 'lens';
  const stops = lens ? [2, 4, 6, 8, 10] : [0, 45, 90, 135, 180];
  $('#opticLabel').textContent = lens ? '焦距' : '法线角度';
  $('#challengeLaw').textContent = lens ? '平行光会聚于焦点' : '入射角 = 反射角';
  $('#opticUnit').textContent = lens ? ' 格' : '°';
  $('#normalOption').classList.toggle('hidden', lens);
  $('#diagramCaption').textContent = `图 ${index + 1}　${lens ? '凸透镜聚焦' : '平面镜反射'}`;
  for (const input of [$('#opticValue'), $('#opticSlider')]) {
    input.min = stops[0];
    input.max = stops.at(-1);
  }
  $('#opticStops').replaceChildren(...stops.map(stop => {
    const button = document.createElement('button');
    button.textContent = lens ? String(stop) : stop + '°';
    button.addEventListener('click', () => setOpticValue(stop));
    return button;
  }));
  setOpticValue(lens ? 5 : 45);
  syncDiagramOptions();
}

function updateChallengeReadout(selected = challenge.placements.length - 1) {
  const { level, placements, shots } = challenge;
  const remaining = level.maxBuilds - placements.length;
  const locked = remaining === 0 || shots > 0;
  const lens = level.allowedBuilds[0] === 'lens';
  const placed = locked && placements[selected];
  const index = placed ? selected : placements.length;
  const ordinal = document.createElement('sub');
  ordinal.textContent = index + 1;
  $('#opticName').replaceChildren(lens ? '凸透镜 L' : '平面镜 M', ordinal);
  $('#opticPosition').textContent = placed ? `(${placed.x}, ${placed.y})` : shots ? '未放置' : '点选网格放置';
  if (placed) {
    renderer.selectOpticsAt(game, 0, placed.x, placed.y);
    setOpticValue(lens ? placed.lensFocal : placed.mirrorAngle);
  }
  for (const control of $$('.instrument input, .instrument button')) control.disabled = locked;
  $('#challengeEnergy').textContent = `${roundStat(game.players[0].energy)} J`;
  $('#challengeBuilds').textContent = `${remaining} / ${level.maxBuilds}`;
  $('#challengeShots').textContent = `${level.maxShots - shots} / ${level.maxShots}`;
}

function challengeAction(action) {
  const { level, index } = challenge;
  if (challenge.shots >= level.maxShots) return { ok: false, error: '本次已发射，请重试' };
  if (action.type === 'build') {
    if (!level.allowedBuilds.includes(action.buildType) || challenge.placements.length >= level.maxBuilds) {
      return { ok: false, error: '镜片已用完，可以发射或重试' };
    }
    const result = game.handleAction(0, action);
    if (result.ok) {
      challenge.placements.push(action);
      updateChallengeReadout();
      if (challenge.placements.length === level.maxBuilds) {
        setToolPanel('bands');
        $$('.build-btn').forEach(btn => { btn.disabled = true; });
        $('#buildHelp').textContent = '镜片已就位 · 按空格或点击发射';
      }
    }
    return result;
  }
  if (action.type !== 'shoot') return { ok: false, error: '此关光源固定向右' };
  const result = game.handleAction(0, { type: 'shoot', bandId: level.band, bandEnergy: level.energy, aimAngle: 0 });
  if (result.ok) {
    challenge.shots++;
    updateChallengeReadout();
    const passed = game.winner === 0;
    setToolPanel('bands');
    $$('.build-btn').forEach(btn => { btn.disabled = true; });
    $('#buildHelp').textContent = passed ? '已完成本关目标' : '点击重试，重新布置镜片';
    $('#challengeHint').disabled = true;
    $('#challengeGoal').textContent = passed
      ? `命中靶塔！用 ${challenge.placements.length} 枚镜片完成了「${level.title}」。`
      : '未能一击摧毁靶塔。查看提示后可以重试。';
    $('#challengeNext').textContent = index === CHALLENGES.length - 1 ? '完成挑战' : '下一关';
    $('#challengeNext').classList.toggle('hidden', !passed);
    statusBarDirty = true;
  }
  return result;
}

function applyTutorialAction(action) {
  if (!game) return { ok: false };
  if (challenge) return challengeAction(action);
  const error = tutorial?.actionError(action);
  if (error) return { ok: false, error };
  if (action.type === 'rotate') {
    game.rotate(localPlayerIdx, action.delta);
    aimDial?.syncFromGame();
    tutorial?.onRotate(getTutorialCtx());
    return { ok: true };
  }
  if (action.type === 'rotateSync') {
    setLocalAimAbsolute(action.angle, true);
    return { ok: true };
  }
  const res = game.handleAction(localPlayerIdx, action);
  if (res?.ok) {
    if (res.radioSent?.fromIdx === localPlayerIdx) showRadioSent(res.radioSent);
    if (res.radioContact?.recipientIdx === localPlayerIdx) showRadioRadar(res.radioContact);
    tutorial?.onGameAction(action, getTutorialCtx(), res);
    if (action.type === 'switchTower') onTowerSwitched();
    statusBarDirty = true;
  }
  return res;
}

// ── Screens ──

function showScreen(id) {

  $$('.screen').forEach(s => s.classList.remove('active'));

  $(`#${id}`)?.classList.add('active');

}



// ── Lobby ──

const entryPanels = ['btnCreate', 'btnJoin', 'authToggle'];
for (const id of entryPanels) {
  const button = document.getElementById(id);
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    for (const item of entryPanels) {
      const trigger = document.getElementById(item);
      const panel = document.getElementById(trigger.getAttribute('aria-controls'));
      const active = open && item === id;
      trigger.setAttribute('aria-expanded', String(active));
      panel.classList.toggle('hidden', !active);
      if (active) {
        panel.querySelector('input')?.focus({ preventScroll: true });
        panel.scrollIntoView({ block: 'nearest' });
      }
    }
    if (open && id === 'btnJoin') refreshJoinTeamPick();
  });
}

bindTap($('#btnTutorial'), () => startTutorial());
bindTap($('#btnChallenges'), () => startTutorial(0));
bindTap($('#challengeExit'), exitTutorial);
bindTap($('#diagramEnlarge'), () => renderer?.setUserZoom(0.25));
bindTap($('#diagramReduce'), () => renderer?.setUserZoom(-0.25));
bindTap($('#diagramReset'), () => {
  if (!challenge) return;
  renderer.fitToBoard();
  const center = (game.gridSize - 1) / 2;
  renderer.panToCell(center, center, game, 0);
});
$('#challengeNormals').addEventListener('change', syncDiagramOptions);
$('#challengePreview').addEventListener('change', syncDiagramOptions);
$('#opticSlider').addEventListener('input', e => setOpticValue(e.target.value));
$('#opticValue').addEventListener('change', e => setOpticValue(e.target.value || $('#opticSlider').value));
bindTap($('#challengeRetry'), () => {
  const { index } = challenge;
  stopGameLoop();
  startTutorial(index);
});
bindTap($('#challengeNext'), () => {
  const next = challenge.index + 1;
  if (next === CHALLENGES.length) return exitTutorial();
  stopGameLoop();
  startTutorial(next);
});
bindTap($('#challengeHint'), () => {
  const { level } = challenge;
  challenge.hint = (challenge.hint + 1) % 3;
  $('#challengeGoal').textContent = [level.objective, level.hint, level.solution][challenge.hint];
  $('#challengeHint').textContent = ['提示', '解法', '目标'][challenge.hint];
});

$('#authTabLogin')?.addEventListener('click', () => {
  $('#authTabLogin')?.classList.add('active');
  $('#authTabRegister')?.classList.remove('active');
  $('#authLoginForm')?.classList.remove('hidden');
  $('#authRegisterForm')?.classList.add('hidden');
});

$('#authTabRegister')?.addEventListener('click', () => {
  $('#authTabRegister')?.classList.add('active');
  $('#authTabLogin')?.classList.remove('active');
  $('#authRegisterForm')?.classList.remove('hidden');
  $('#authLoginForm')?.classList.add('hidden');
});

$('#btnAuthLogin')?.addEventListener('click', async () => {
  const username = $('#authLoginUser')?.value.trim();
  const password = $('#authLoginPass')?.value || '';
  if (!username || !password) return toast('请输入用户名和密码', true);
  const res = await Auth.login(username, password);
  if (!res.ok) return toast(res.error || '登录失败', true);
  Auth.setSession(res.token, res.user);
  refreshAuthUI();
  net.reconnectWithAuth();
  try { await net.waitForConnect(); } catch { /* ignore */ }
  toast(`欢迎回来，${res.user.username}`);
});

$('#btnAuthRegister')?.addEventListener('click', async () => {
  const username = $('#authRegUser')?.value.trim();
  const password = $('#authRegPass')?.value || '';
  if (!username || !password) return toast('请输入用户名和密码', true);
  const res = await Auth.register(username, password);
  if (!res.ok) return toast(res.error || '注册失败', true);
  Auth.setSession(res.token, res.user);
  refreshAuthUI();
  net.reconnectWithAuth();
  try { await net.waitForConnect(); } catch { /* ignore */ }
  toast(`注册成功，${res.user.username}`);
});

$('#btnLogout')?.addEventListener('click', async () => {
  if (matchSearching) await net.cancelMatch();
  matchSearching = false;
  updateMatchUI();
  Auth.clear();
  refreshAuthUI();
  net.reconnectWithAuth();
  toast('已退出登录');
});

$('#btnQuickMatch')?.addEventListener('click', async () => {
  if (!Auth.isLoggedIn()) return toast('请先登录', true);
  try {
    await ensureConnected();
  } catch {
    return toast('无法连接服务器', true);
  }
  if (matchSearching) {
    await net.cancelMatch();
    matchSearching = false;
    updateMatchUI();
    toast('已取消匹配');
    return;
  }
  const res = await net.enqueueMatch();
  if (!res.ok) return toast(res.error || '无法加入匹配', true);
  if (res.resume) {
    return tryAutoRejoin({ ...res, nickname: Auth.getUser()?.username, isRanked: true });
  }
  if (net.roomJoined) return;
  matchSearching = true;
  updateMatchUI();
});

$('#roomCodeInput')?.addEventListener('input', () => {
  clearTimeout(joinRoomFetchTimer);
  joinRoomFetchTimer = setTimeout(() => refreshJoinTeamPick(), 350);
});



async function loadLobbyMap(file) {
  if (!net.isHost || game) return;
  $('#loadArena').disabled = true;
  try {
    const source = file || await fetch(`${getServerUrl()}/maps/rankedMap.json`);
    if (!file && !source.ok) throw new Error('内置地图暂不可用');
    const md = normalizeMapData(JSON.parse(await source.text()));
    const res = await net.loadMap(md);
    if (!res?.ok) {
      toast(res?.error || '载入失败', true);
      return;
    }
    mapData = md;
    lobbyHasMap = true;
    lobbyMapName = res.mapName || md.meta?.name || file?.name;
    $('#lobbyMapFileName').textContent = file?.name || '双人地图 · 中立太阳能板与进攻塔';
    const modeLabel = md.physicsMode === 'simulation' ? '仿真光学版' : '经典模式';
    toast(`地图已载入 · ${modeLabel}`);
    updateLobbyMapUI();
    updateLobbyControls();
  } catch (err) {
    toast(file ? '地图 JSON 无效：' + (err.message || '解析失败') : '载入内置地图失败', true);
  } finally {
    $('#loadArena').disabled = false;
    $('#lobbyMapFile').value = '';
  }
}

$('#loadArena').addEventListener('click', () => loadLobbyMap());
$('#lobbyMapFile').addEventListener('change', (e) => {
  if (e.target.files?.length) loadLobbyMap(e.target.files[0]);
});



$('#btnDoCreate').addEventListener('click', async () => {

  const nickname = $('#nicknameCreate').value.trim();

  if (!nickname) return toast('请输入昵称', true);

  try {
    await ensureConnected();
  } catch {
    return toast('无法连接服务器', true);
  }

  const res = await net.createRoom(nickname);

  if (!res.ok) return toast(res.error, true);

  localPlayerIdx = res.playerIndex ?? 0;
  lobbyHasMap = false;
  lobbyMapName = '';
  mapData = null;

  saveSession();
  updateLobbyControls();

  showScreen('lobbyScreen');

  updateLobbyServerHint();
  updateLobbyMapUI();

  $('#lobbyTitle').textContent = '游戏大厅 · 请载入地图';

});



$('#btnDoJoin').addEventListener('click', async () => {

  const nickname = $('#nicknameJoin').value.trim();

  const roomCode = $('#roomCodeInput').value.trim();

  if (!nickname || roomCode.length !== 6) return toast('请输入昵称和6位房间号', true);

  try {
    await ensureConnected();
  } catch {
    return toast('无法连接服务器', true);
  }

  const res = await net.joinRoom(roomCode, nickname);

  if (!res.ok) return toast(res.error, true);

  localPlayerIdx = res.playerIndex ?? 0;

  saveSession();

  showScreen('lobbyScreen');

  updateLobbyServerHint();
  updateLobbyControls();

});



function updateLobbyServerHint() {
  /* 已自动连接当前站点，无需显示服务器地址 */
}



$('#btnReady').addEventListener('click', () => {

  const btn = $('#btnReady');

  const ready = btn.dataset.ready !== 'true';

  btn.dataset.ready = ready;

  btn.textContent = ready ? '取消准备' : '准备';

  btn.classList.toggle('ready', ready);

  net.setReady(ready);

});



$('#btnStartGame').addEventListener('click', async () => {

  const res = await net.startGame();

  if (!res?.ok) toast(res?.error || '无法开始', true);

});



// ── Network events ──

function syncRoomPlayerStatus(players) {
  roomPlayerStatus = (players || []).map(p => ({
    playerIndex: p.playerIndex,
    nickname: p.nickname,
    disconnected: !!p.disconnected,
    isHost: !!p.isHost,
  }));
}

net.on('lobby:update', (data) => {
  isRanked = !!data.isRanked;
  const rival = data.players.find(p => p.disconnected && p.reconnectUntil);
  rivalReconnectAt = isRanked && rival ? Date.now() + rival.reconnectUntil - data.serverTime : 0;

  net._socketToIndex = {};
  lobbyTeams = data.teams || lobbyTeams;
  lobbySlots = data.slots || lobbySlots;
  lobbyHasMap = !!data.hasMap;
  lobbyMapName = data.mapName || lobbyMapName;
  if (data.hasMap && data.mapName) {
    $('#lobbyTitle').textContent = `游戏大厅 · ${data.mapName}`;
  } else if (!game) {
    $('#lobbyTitle').textContent = net.isHost ? '游戏大厅 · 请载入地图' : '游戏大厅 · 等待地图';
  }

  data.players.forEach(p => {

    if (p.id) net._socketToIndex[p.id] = p.playerIndex;

  });

  const meInLobby = data.players.find((p) => p.id === net.id);
  if (meInLobby) net.isHost = !!meInLobby.isHost;

  syncRoomPlayerStatus(data.players);

  $('#lobbyRoomCode').textContent = data.roomCode;

  updateLobbyServerHint();

  const list = $('#playerList');

  list.innerHTML = '';

  data.players.forEach(p => {

    const li = document.createElement('li');

    const tag = p.disconnected ? '断线' : (p.isLobbyObserver ? '观察者' : (p.ready ? '已准备' : '未准备'));

    const cls = p.disconnected ? '' : (p.ready || p.isLobbyObserver ? 'ready-tag' : '');

    let roleLabel = '';
    if (p.isLobbyObserver) roleLabel = ' · 观察者';
    else if (p.playerIndex != null) roleLabel = ` · P${p.playerIndex + 1}`;
    const teamLabel = p.teamId != null ? teamName(p.teamId) : '';
    const teamTag = teamLabel ? ` · ${teamLabel}` : '';

    const main = document.createElement('div');
    main.className = 'player-list-main';
    const name = document.createElement('span');
    name.textContent = `${p.nickname}${roleLabel}${teamTag}${p.isHost ? ' · 房主' : ''}`;
    const badge = document.createElement('span');
    badge.className = cls;
    badge.textContent = tag;
    main.append(name, badge);
    li.appendChild(main);

    if (net.isHost && !game && p.id && p.id !== net.id && !p.disconnected) {
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'btn small danger btn-kick';
      kickBtn.textContent = '踢出';
      kickBtn.addEventListener('click', async () => {
        const res = await net.kickPlayer(p.id);
        if (!res?.ok) toast(res?.error || '踢出失败', true);
      });
      li.appendChild(kickBtn);
    }

    list.appendChild(li);

  });

  renderLobbySlotPick(data.slots || lobbySlots, data.players);
  updateLobbyControls();

  const me = data.players.find((p) => p.id === net.id);
  if (me && !game) {
    const btn = $('#btnReady');
    if (btn) {
      btn.dataset.ready = me.ready ? 'true' : 'false';
      btn.textContent = me.ready ? '取消准备' : '准备';
      btn.classList.toggle('ready', !!me.ready);
    }
  }

  if (game) {
    statusBarDirty = true;
    updateStatusBar();
  }

});



function getDisplayGameTime() {
  return gameSync.getGameTime(game);
}

function applyServerState(state) {
  const prevTowerKey = lastActiveTowerKey;
  if (!gameSync.apply(game, state, { localPlayerIdx })) return;
  const p = game.players[localPlayerIdx];
  const newTowerKey = p?.activeTower?.type === 'attack' ? p.activeTower.key : 'main';
  if (prevTowerKey != null && prevTowerKey !== newTowerKey) {
    onTowerSwitched();
  }
  lastActiveTowerKey = newTowerKey;
  setSyncOverlay(false);
  $('#pauseOverlay').classList.toggle('hidden', !game.paused);
  checkRadioPingFromState();
  if (state.kind !== 'clock') {
    towerListDirty = true;
    statusBarDirty = true;
    updateBuildCostHints();
  }
}

function onTowerSwitched() {
  renderer?.resetUserPan();
  if (usesBeamAimDial()) beamAimDial?.syncFromGame();
  else aimDial?.syncFromGame();
  syncAllAimPreviews();
  updateBandAvailability();
}

/** 将本地实时瞄准角度同步到服务器（不等待 ack） */
function uploadLocalRotation() {
  if (!game) return;
  const aim = game.getAimRotation(localPlayerIdx);
  if (!aim) return;
  net.sendAction({
    type: 'rotateSync',
    angle: aim.angle,
    towerKey: aim.towerKey,
  }, { noAck: true });
}

net.on('game:start', (data) => {
  isRanked = !!data.isRanked;

  data.players.forEach(p => {

    if (p.id) net._socketToIndex[p.id] = p.playerIndex;

  });

  net.roomJoined = true;
  localPlayerIdx = resolveLocalPlayerIdx(data.players);

  gameSync.reset();
  setSyncOverlay(false);

  syncRoomPlayerStatus(data.players);

  startGame(data.mapData, data.players);

  if (data.state) {
    applyServerState(data.state);
  }

});

net.on('match:found', (data) => {
  isRanked = true;
  matchSearching = false;
  updateMatchUI();
  net.roomCode = data.roomCode;
  net.playerIndex = data.playerIndex ?? 0;
  net.isHost = !!data.isHost;
  net.roomJoined = true;
  localPlayerIdx = data.playerIndex ?? 0;
  syncNicknameFromAuth();
  saveSession();
  $('#lobbyRoomCode').textContent = data.roomCode;
  toast('匹配成功，即将开始排位对局');
});

net.on('match:result', (data) => {
  if (data.user) {
    Auth.updateUser(data.user);
    refreshAuthUI();
  }
  const sign = (data.ratingDelta ?? 0) >= 0 ? '+' : '';
  const coinPart = data.coinsDelta ? `，金币 +${data.coinsDelta}` : '';
  const reason = data.reason === 'timeout' ? '重连超时 · ' : data.reason === 'leave' ? '主动离场 · ' : '';
  toast(`${reason}排位${data.win ? '胜利' : '失败'}：段位 ${sign}${data.ratingDelta}${coinPart}`);
});



net.on('game:rejoin', (data) => {
  isRanked = !!data.isRanked;

  data.players.forEach(p => {

    if (p.id) net._socketToIndex[p.id] = p.playerIndex;

  });

  net.roomJoined = true;
  localPlayerIdx = resolveLocalPlayerIdx(data.players);

  gameSync.reset();
  setSyncOverlay(false);

  syncRoomPlayerStatus(data.players);



  if (!game) {

    startGame(data.mapData, data.players);

  } else {

    showScreen('gameScreen');

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (renderer && game) renderer.resize(game.gridSize, game.cellSize);
      });
    });

  }

  if (data.state) {

    applyServerState(data.state);

  }

  if (data.paused) {

    $('#pauseOverlay').classList.remove('hidden');

  } else {

    $('#pauseOverlay').classList.add('hidden');

  }

  saveSession();

  toast('已重新加入对局');

});



net.on('game:state', (state) => {

  applyServerState(state);

});

net.on('game:rotation', ({ playerIndex, angle, towerKey }) => {
  if (!game || playerIndex === localPlayerIdx) return;
  game.applyRemoteRotation(playerIndex, { angle, towerKey });
});



net.on('game:paused', ({ paused }) => {

  $('#pauseOverlay').classList.toggle('hidden', !paused);

});



net.on('game:return-lobby', () => {
  stopGameLoop();
  game = null;
  renderer = null;
  selectedBuilding = null;
  $('#winOverlay')?.classList.add('hidden');
  if (mapData?.settings) {
    lobbyHasMap = true;
    lobbyMapName = mapData.meta?.name || lobbyMapName || '自定义地图';
  }
  showScreen('lobbyScreen');
  updateLobbyControls();
  toast('已返回大厅，可选择席位开始下一局');
});

function leaveFinishedRoom() {
  clearSession();
  mapData = previewMap = null;
  lobbyHasMap = false;
  previewSlots = undefined;
  isRanked = false;
  rivalReconnectAt = 0;
  rejoinAttempted = false;
  updateMatchUI();
  net.roomJoined = false;
  net.roomCode = null;
  net.isHost = false;
  net.playerIndex = null;
  stopGameLoop();
  $('#winOverlay').classList.add('hidden');
  $('#pauseOverlay').classList.add('hidden');
  setSyncOverlay(false);
  showScreen('entryScreen');
}

net.on('room:kicked', (d) => {
  leaveFinishedRoom();
  toast(d?.message || '你已被移出房间', true);
});

net.on('room:dissolved', (d) => {
  leaveFinishedRoom();
  toast(d?.message || '房间已解散', !d?.isRanked);
});



net.on('player:disconnected', (d) => toast(d.message, true));



// ── Game start ──

function startGame(md, lobbyPlayers) {
  selectedBand = 'visible';
  buildMode = null;
  selectedBuilding = null;
  setToolPanel('bands');
  mapData = md;

  game = new GameLogic(md, net);

  game.setNicknames(lobbyPlayers);

  renderer = new MapRenderer($('#gameCanvas'), $('#canvasWrap'));

  buildBandUI();

  buildBuildUI();

  applyPhysicsModeUI();
  updateRelocateButtonLabel();
  lastActiveTowerKey = 'main';
  $('#aimPreviewToggleWrap')?.classList.toggle('hidden', !game);
  showAimPreview = $('#showAimPreview')?.checked ?? true;
  renderer?.setShowClassicAimPreview(showAimPreview);

  towerListDirty = true;

  showScreen('gameScreen');

  // 等布局完成后再量 canvas（双 rAF 确保 flex 高度已计算）
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (renderer && game) renderer.resize(game.gridSize, game.cellSize);
    });
  });

  updateHUD();

  $('#gameRoomCode').textContent = net.roomCode;

  updateLobbyControls();



  updateTowerListUI();

  updateStatusBar();

  saveSession();

  startGameLoop();

  initAimDial();
  initMirrorBuildDial();
  updateDialForBuildMode();
  aimDial?.syncFromGame();

}



function startGameLoop() {

  if (animId) cancelAnimationFrame(animId);

  function frame(now) {

    if (game) {
      const frameDt = Math.min(0.05, lastFrameTime ? (now - lastFrameTime) / 1000 : 1 / 60);

      if (tutorialActive) {
        if (!challenge?.shots && game.tick(frameDt)) {
          statusBarDirty = towerListDirty = true;
          if (game.players[0].lastFireCdSec === CLASSIC_RULES.GAMMA_FIRE_COOLDOWN) {
            game.players[0].fireCooldownUntil = Math.min(game.players[0].fireCooldownUntil, game.gameTime + 1);
          }
        }
        tutorial?.tick(getTutorialCtx());
      } else {
        if (gameSync.isStale(10000)) {
          gameSync.softResync(game);
        }
        const disconnected = !net.socket?.connected || !net.roomJoined;
        setSyncOverlay(disconnected, disconnected ? '连接已断开，正在重连…' : '');
      }

      lastFrameTime = now;

      game.pruneExpiredRays();
      aimDial?.tickSnap(frameDt);
      beamAimDial?.tickSnap();
      mirrorBuildDial?.tickSnap(frameDt);
      if (buildMode === 'mirror') {
        mirrorBuildDial?.updateIndicator(mirrorBuildAngle);
      } else if (usesBeamAimDial()) {
        beamAimDial?.syncFromGame();
      } else {
        aimDial?.syncFromGame();
      }
      syncAllAimPreviews();
      renderer.render(game, localPlayerIdx, getDisplayGameTime(), { forceSeeAll: isForceSeeAll() });
      updateSolarInfoPanel();
      updateFogTowerInfoPanel();
      updateMediumInfoPanel();

      updateHUD();

      if (selectedBuilding) updateUnitActionPanel();
      updateBandAvailability();

      if (statusBarDirty) {
        statusBarDirty = false;
        updateStatusBar();
      }

      if (towerListDirty) updateTowerListUI();

      if (game.winner != null && !tutorialActive) showWinOverlay();

    }

    animId = requestAnimationFrame(frame);

  }

  animId = requestAnimationFrame(frame);

}



function stopGameLoop() {
  hideRadioRadar();
  lastRadioPingAt = lastRadioSentAt = -1;
  $('#radioMsg').value = '';
  $('#radioEnergyAmt').value = $('#radioEnergyAmt').defaultValue;
  syncRadioMode('message');
  syncRadioInputs();
  challenge = null;
  arrangeChallengeActions();
  $('#gameScreen').classList.remove('is-challenge');
  $('#challengePanel').classList.add('hidden');
  lastHudSecond = lastFogWait = -1;
  lastChargeNotice = '';
  $('#matchNotice').classList.add('hidden');
  document.body.classList.remove('physics-simulation');

  if (animId) cancelAnimationFrame(animId);

  animId = null;

  game = null;

  renderer?.destroy();
  renderer = null;

  gameSync.reset();

  aimDial?.reset();
  beamAimDial?.reset();
  mirrorBuildDial?.reset();
  relocateMode = false;
  tutorialActive = false;
  lastFrameTime = 0;
  if (tutorial) tutorial._active = false;
  $('#tutorialOverlay')?.classList.add('hidden');

}



// ── HUD ──

function updateHUD() {

  if (!game) return;

  const p = game.players[localPlayerIdx];

  if (!p) return;

  const t = getDisplayGameTime();
  const low = !challenge && game.winner == null && game.isClassic() && p.energy < CLASSIC_RULES.RESERVE_CAP && p.alive;
  setLabel($('#hudEnergy'), formatStat(p.energy) + (low ? ' J ↑' : ' J'));
  if (lastHudSecond !== Math.floor(t)) {
    lastHudSecond = Math.floor(t);
    setLabel($('#hudTime'), formatTime(t));
    if (p.capturedTowers.length) towerListDirty = true;
    statusBarDirty = true;
  }
  const fogWait = Math.max(0, Math.ceil(p.fogRebuildAt - t));
  if (fogWait !== lastFogWait) {
    const btn = $('[data-build-id="fog_tower"]');
    if (btn) {
      btn.disabled = fogWait > 0;
      setLabel(btn.querySelector('.cost'), fogWait ? `重建 ${fogWait}s` : BUILD_COSTS.fog_tower.costHint);
    }
    lastFogWait = fogWait;
  }
  let notice = '';
  if (rivalReconnectAt && isRanked) notice = `对手断线 · ${Math.max(0, Math.ceil((rivalReconnectAt - Date.now()) / 1000))}s 后判负`;
  else if (p.gammaCharge) notice = 'γ 蓄力中 · 方向已锁定';
  else if (game.players.some(enemy => enemy.gammaCharge && enemy.alive
    && !game.isAlly(localPlayerIdx, enemy.playerIndex) && game.canSee(localPlayerIdx, enemy.towerX, enemy.towerY))) {
    notice = '敌方 γ 蓄力 · 可放铅板或易位';
  } else if (low) notice = '应急回充 · 每秒 0.2 J，最多 10 J';
  if (lastChargeNotice !== notice) {
    lastChargeNotice = notice;
    setLabel($('#matchNotice'), notice);
    $('#matchNotice').classList.toggle('hidden', !notice);
  }

  updateFireCooldownUI();

}



function setLabel(el, value) {
  if (el.textContent !== value) el.textContent = value;
}

function fireCost() {
  return (BANDS[selectedBand].cost ?? visibleEnergy) +
    (selectedBand === 'radio' && radioMode === 'energy' ? radioEnergyAmount : 0);
}

function updateFireCooldownUI() {

  const btn = $('#btnFire');

  const touchBtn = $('#btnFireTouch');

  const overlay = $('#fireCdOverlay');
  const overlayTouch = $('#fireCdOverlayTouch');

  if (!game) return;

  const p = game.players[localPlayerIdx];

  if (!p) return;

  const cdSec = p.lastFireCdSec ?? p.fireCooldownSec ?? 5;

  const remaining = challenge?.shots ? 0 : Math.max(0, (p.fireCooldownUntil ?? 0) - getDisplayGameTime());

  const ratio = cdSec > 0 ? remaining / cdSec : 0;

  const charge = p.gammaCharge;
  const cost = roundStat(fireCost());
  const cd = selectedBand === 'gamma' ? CLASSIC_RULES.GAMMA_FIRE_COOLDOWN : p.fireCooldownSec;
  const disabled = !canFireNow();
  const label = localIsObserver || !p.alive ? '观战中'
    : challenge?.shots ? (game.winner === 0 ? '挑战完成' : '本轮已发射')
    : charge ? `蓄力 ${Math.max(0, charge.until - getDisplayGameTime()).toFixed(1)}s`
    : remaining > 0 ? `冷却 ${remaining.toFixed(1)}s`
    : p.energy < cost ? '能量不足'
    : `发射 · ${cost}J`;
  setLabel(btn.querySelector('.fire-btn-label'), label);
  setLabel(touchBtn.querySelector('.fire-btn-label'), label);
  const help = game.isSimulation() && selectedBand === 'infrared' ? '沿光路探索地图' : BAND_HELP[selectedBand];
  setLabel($('#bandHelp'), `${help} · 全塔冷却 ${cd}s`);

  if (overlay) overlay.style.width = `${ratio * 100}%`;
  if (overlayTouch) overlayTouch.style.width = `${ratio * 100}%`;

  if (btn.disabled !== disabled) btn.disabled = disabled;
  if (touchBtn.disabled !== disabled) touchBtn.disabled = disabled;

}



function canFireNow() {
  if (challenge && challenge.shots >= challenge.level.maxShots) return false;
  if (!game || game.paused || game.winner != null || localIsObserver) return false;
  const p = game.players[localPlayerIdx];
  if (!p?.alive || p.gammaCharge || p.energy < roundStat(fireCost())) return false;

  if (selectedBand === 'gamma' || selectedBand === 'sound') {
    const p2 = game.players[localPlayerIdx];
    if (p2?.activeTower?.type === 'attack' && p2.activeTower.key) return false;
  }

  return getDisplayGameTime() >= (p.fireCooldownUntil ?? 0);

}



function updateStatusBar() {

  if (!game) return;

  const playersBox = $('#statusPlayers');

  const beaconsBox = $('#statusBeacons');

  if (!playersBox || !beaconsBox) return;

  const lobbyByIdx = {};

  roomPlayerStatus.forEach(lp => { lobbyByIdx[lp.playerIndex] = lp; });

  playersBox.innerHTML = '';

  game.players.forEach((p, i) => {

    const lobby = lobbyByIdx[i];

    let onlineLabel = tutorialActive ? (i === 0 ? '本机' : '训练') : '空位';

    let dotClass = 'offline';

    if (lobby) {

      if (lobby.disconnected) {

        onlineLabel = '断线';

        dotClass = 'disconnected';

      } else {

        onlineLabel = '在线';

        dotClass = 'online';

      }

    }

    const maxHp = p.maxHp ?? 100;

    const known = isForceSeeAll() || !p.alive || game.isAlly(localPlayerIdx, i)
      || game.canSee(localPlayerIdx, p.towerX, p.towerY);
    const hpRatio = known ? Math.max(0, Math.min(1, (p.hp ?? 0) / maxHp)) : 0;

    const hpColor = hpRatio > 0.5 ? 'var(--success)' : (hpRatio > 0.25 ? '#f59e0b' : 'var(--danger)');

    const card = document.createElement('div');

    card.className = 'player-status-card'

      + (i === localPlayerIdx ? ' is-local' : '')

      + (!p.alive ? ' is-dead' : '');

    card.innerHTML = `

      <span class="player-status-dot ${dotClass}" title="${onlineLabel}"></span>

      <span class="player-status-color" aria-hidden="true">${i + 1}</span>

      <div class="player-status-info">

          <span class="player-status-name"></span>

        <span class="player-status-meta">

          <span>${onlineLabel}</span>

          <span>${known ? `${roundStat(p.hp ?? 0)}/${roundStat(maxHp)} HP` : '视野外'}</span>

        </span>

      </div>

      <div class="player-hp-bar" title="生命值">

        <div class="player-hp-fill" style="width:${hpRatio * 100}%;background:${hpColor}"></div>

      </div>

    `;

    card.querySelector('.player-status-name').textContent = `P${i + 1} ${p.nickname || ''}`;
    card.querySelector('.player-status-color').style.color = p.color;
    card.querySelector('.player-hp-bar').hidden = !known;
    playersBox.appendChild(card);

  });

  beaconsBox.innerHTML = '';
  beaconsBox.closest('.top-bar-beacons').classList.toggle('hidden', !game.beacons?.length);

  if (!game.beacons?.length) {

    beaconsBox.innerHTML = '<span class="beacon-status-empty">无信标</span>';

    return;

  }

  game.beacons.forEach((b, idx) => {

    const owner = b.owner != null ? game.players[b.owner] : null;

    const chip = document.createElement('span');

    chip.className = 'beacon-status-chip' + (owner ? ' captured' : ' neutral');

    const dotColor = owner?.color ?? 'var(--muted)';

    const ownerLabel = owner ? `P${b.owner + 1}` : '中立';

    chip.innerHTML = `
      <span class="beacon-dot" style="background:${dotColor}"></span>
      <span>信标${idx + 1}</span>
      <span style="color:${dotColor}"></span>
    `;
    chip.lastElementChild.textContent = owner?.nickname || ownerLabel;
    beaconsBox.appendChild(chip);

  });

}



function formatTime(t) {

  const m = Math.floor(t / 60);

  const s = Math.floor(t % 60);

  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

}



function showWinOverlay() {
  if (!$('#winOverlay').classList.contains('hidden')) return;

  const w = game.players[game.winner];

  $('#winText').textContent = w ? `${w.nickname} 获胜！` : '游戏结束';

  $('#winStats').textContent = `${isRanked ? '排位对战' : '自定义对战'} · 对局时长 ${formatTime(game.gameTime)}`;
  $('#winOverlay').classList.remove('hidden');

}



// ── Band UI ──

const TOOL_GLYPHS = {
  radio: 'M5 5a10 10 0 0 0 0 14M8 8a6 6 0 0 0 0 8M19 5a10 10 0 0 1 0 14M16 8a6 6 0 0 1 0 8M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4',
  infrared: 'M2 14q3-6 6 0t6 0 6 0M4 8q3-5 6 0t6 0 5 0M4 20q3-5 6 0t6 0 5 0',
  visible: 'M2 12Q12-2 22 12 12 26 2 12ZM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7',
  ultraviolet: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
  gamma: 'm14 2-11 12h8l-1 8 11-13h-8z',
  sound: 'M2 10v4m4-7v10m4-14v18m4-15v12m4-9v6m4-4v2',
  wall: 'M2 5h20v14H2zM2 10h20M2 14h20M9 5v5m7 0v4m-7 0v5',
  lead: 'M12 2 3 6l1 6q1 6 8 10 7-4 8-10l1-6zM12 6v11',
  mirror: 'M3 20 20 3m-14 18 2-2m3-3 2-2m3-3 2-2M2 11h9V2M7 6l4-4 4 4',
  lens: 'M12 2q-9 10 0 20 9-10 0-20ZM2 7h6m-6 10h6m8-10 6 5-6 5',
  sim_lens_concave: 'M6 2h12q-6 10 0 20H6Q12 12 6 2ZM2 9h6m-6 6h6m8-6 6-4m-6 10 6 4',
  solar: 'M5 4h14l3 12H2zM3.5 10h17M10 4 9 16m5-12 1 12m-3 0v4m-5 0h10',
  attack_tower: 'M4 21h16M7 21l2-9h6l2 9M5 12V5h3v3h2V3h4v5h2V5h3v7z',
  fog_tower: 'M3 13a4 4 0 0 1 3-7 6 6 0 0 1 11 1q6 1 4 6H6m-4 4h15m-9 4h14',
};

function toolGlyph(id) {
  const key = id === 'sim_mirror' ? 'mirror' : id === 'sim_lens_convex' ? 'lens' : id;
  return `<svg class="hud-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="${TOOL_GLYPHS[key]}"/></svg>`;
}

function buildBandUI() {

  const box = $('#bandButtons');

  box.innerHTML = '';

  Object.values(BANDS).forEach((b, index) => {

    const btn = document.createElement('button');

    btn.className = 'band-btn' + (b.id === selectedBand ? ' active' : '');
    btn.dataset.bandId = b.id;

    const cost = b.cost ?? `${b.costMin}-${b.costMax}`;
    const costLabel = typeof cost === 'number'
      ? `${formatStat(cost)}J`
      : `${formatStat(b.costMin)}-${formatStat(b.costMax)}J`;

    const shortcut = BAND_KEYS[index].toUpperCase();
    btn.title = `${shortcut} · ${BAND_HELP[b.id]}`;
    btn.innerHTML = `${toolGlyph(b.id)}<span>${b.label}</span><span class="cost">${costLabel}</span><kbd>${shortcut}</kbd>`;

    bindTap(btn, () => {
      setToolPanel('bands');
      selectedBand = b.id;

      $$('.band-btn').forEach(x => x.classList.remove('active'));

      btn.classList.add('active');

      $('#visibleSlider').classList.toggle('hidden', b.id !== 'visible');
      updateBandExtraPanels();
      tutorial?.tick(getTutorialCtx());

    });

    box.appendChild(btn);

  });

  updateVisibleBandPanels();

  updateBandAvailability();

}



function syncRadioInputs(fromDesktop = true) {
  const msgDesktop = $('#radioMsg');
  const msgMobile = $('#mobileRadioMsg');
  const energyDesktop = $('#radioEnergyAmt');
  const energyMobile = $('#mobileRadioEnergyAmt');
  if (fromDesktop) {
    if (msgMobile && msgDesktop) msgMobile.value = msgDesktop.value;
    if (energyMobile && energyDesktop) energyMobile.value = energyDesktop.value;
  } else {
    if (msgDesktop && msgMobile) msgDesktop.value = msgMobile.value;
    if (energyDesktop && energyMobile) energyDesktop.value = energyMobile.value;
  }
  radioMessage = msgDesktop?.value ?? msgMobile?.value ?? radioMessage;
  radioEnergyAmount = roundStat(parseFloat(energyDesktop?.value ?? energyMobile?.value ?? radioEnergyAmount) || 0);
}

function syncRadioMode(mode) {
  radioMode = mode;
  $$('input[name="radioMode"]').forEach((r) => { r.checked = r.value === mode; });
  $$('input[name="radioModeMobile"]').forEach((r) => { r.checked = r.value === mode; });
}

function updateBandExtraPanels() {
  const showVisible = selectedBand === 'visible';
  const showRadio = selectedBand === 'radio';
  const showBeamSpread = game?.isSimulation?.() && selectedBand !== 'gamma';
  $('#visibleSlider')?.classList.toggle('hidden', !showVisible);
  $('#mobileVisibleBar')?.classList.toggle('is-visible', showVisible);
  $('#radioPanel')?.classList.toggle('hidden', !showRadio);
  $('#mobileRadioBar')?.classList.toggle('is-visible', showRadio);
  $('#simBuildPanel .sim-panel-head')?.classList.toggle('hidden', !showBeamSpread);
  $('#simBuildPanel .sim-spread-label')?.classList.toggle('hidden', !showBeamSpread);
  $('#beamSpread')?.classList.toggle('hidden', !showBeamSpread);
  if (showRadio) syncRadioInputs(true);
  syncAimDialMode();
  syncAllAimPreviews();
}

/** @deprecated alias */
function updateVisibleBandPanels() {
  updateBandExtraPanels();
}

const VISIBLE_ENERGY_NAMES = ['红', '橙', '黄', '绿', '蓝', '靛', '紫', '紫+', '紫++', '高紫'];

function setVisibleEnergy(val) {
  visibleEnergy = Math.max(1, Math.min(10, val));
  const slider = $('#visibleEnergy');
  if (slider) slider.value = String(visibleEnergy);
  const label = `${formatStat(visibleEnergy)}J ${VISIBLE_ENERGY_NAMES[visibleEnergy - 1] || ''}`;
  const valEl = $('#visibleEnergyVal');
  const color = visibleColor(visibleEnergy);
  const pct = ((visibleEnergy - 1) / 9) * 100;
  if (valEl) {
    valEl.textContent = label;
    valEl.style.color = color;
  }
  if (slider) {
    slider.value = String(visibleEnergy);
    slider.style.accentColor = color;
  }
  const desktopFill = $('#visibleEnergyFill');
  if (desktopFill) {
    desktopFill.style.width = `${pct}%`;
    desktopFill.style.background = color;
  }
  const mobileVal = $('#mobileVisibleEnergyVal');
  if (mobileVal) {
    mobileVal.textContent = label;
    mobileVal.style.color = color;
  }
  const fill = $('#mobileVisibleFill');
  const thumb = $('#mobileVisibleThumb');
  const track = $('#mobileVisibleTrack');
  if (fill) {
    fill.style.width = `${pct}%`;
    fill.style.background = color;
  }
  if (thumb) {
    thumb.style.left = `${pct}%`;
    thumb.style.borderColor = color;
    thumb.style.boxShadow = `0 0 0 3px ${color}44`;
  }
  if (track) track.setAttribute('aria-valuenow', String(visibleEnergy));
  $$('.mobile-visible-step').forEach((btn, i) => {
    btn.classList.toggle('active', i + 1 === visibleEnergy);
    if (i + 1 === visibleEnergy) btn.style.borderColor = color;
    else btn.style.borderColor = '';
  });
  if (tutorialActive) tutorial?.tick(getTutorialCtx());
}

function initMobileVisibleBar() {
  const track = $('#mobileVisibleTrack');
  const steps = $('#mobileVisibleSteps');
  if (!track || !steps) return;

  steps.innerHTML = '';
  for (let i = 1; i <= 10; i++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mobile-visible-step';
    btn.textContent = String(i);
    btn.setAttribute('aria-label', `${i}焦耳`);
    bindTap(btn, () => setVisibleEnergy(i));
    steps.appendChild(btn);
  }

  const pickEnergy = (clientX) => {
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setVisibleEnergy(Math.round(ratio * 9) + 1);
  };

  track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    track.setPointerCapture(e.pointerId);
    pickEnergy(e.clientX);
  });
  track.addEventListener('pointermove', (e) => {
    if (!track.hasPointerCapture(e.pointerId)) return;
    e.preventDefault();
    pickEnergy(e.clientX);
  });
  track.addEventListener('pointerup', (e) => {
    try { track.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  });
  track.addEventListener('pointercancel', (e) => {
    try { track.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  });
}

function initControlSliders() {
  bindRangeSlider($('#visibleEnergy'), (e) => {
    setVisibleEnergy(parseInt(e.target.value, 10));
  });
  initMobileVisibleBar();
  setVisibleEnergy(visibleEnergy);
  updateVisibleBandPanels();
  bindRangeSlider($('#buildEnergy'), (e) => {
    buildEnergyInput = parseInt(e.target.value, 10) || CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY;
    $('#buildEnergyVal').textContent = formatStat(buildEnergyInput) + 'J';
  });
  bindRangeSlider($('#lensBuildFocal'), (e) => {
    lensBuildFocal = parseInt(e.target.value, 10) || 5;
    $('#lensBuildFocalVal').textContent = lensBuildFocal;
  });
  bindRangeSlider($('#beamSpread'), (e) => {
    setBeamSpreadOnly(parseInt(e.target.value, 10) || DEFAULT_SIMULATION_SETTINGS.beamSpreadDeg);
  });
  $('#showSimNormals')?.addEventListener('change', (e) => {
    if (game) game.simulationSettings.showNormals = e.target.checked;
  });
  $('#showSimFoci')?.addEventListener('change', (e) => {
    if (game) game.simulationSettings.showFoci = e.target.checked;
  });
  $('#radioMsg')?.addEventListener('input', (e) => {
    radioMessage = e.target.value;
    syncRadioInputs(true);
  });
  $('#radioEnergyAmt')?.addEventListener('input', (e) => {
    radioEnergyAmount = roundStat(parseFloat(e.target.value) || 0);
    syncRadioInputs(true);
  });
  $$('input[name="radioMode"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (r.checked) syncRadioMode(r.value);
    });
  });
  $('#mobileRadioMsg')?.addEventListener('input', (e) => {
    radioMessage = e.target.value;
    syncRadioInputs(false);
  });
  $('#mobileRadioEnergyAmt')?.addEventListener('input', (e) => {
    radioEnergyAmount = roundStat(parseFloat(e.target.value) || 0);
    syncRadioInputs(false);
  });
  $$('input[name="radioModeMobile"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (r.checked) syncRadioMode(r.value);
    });
  });
  syncRadioInputs(true);
  syncRadioMode(radioMode);
}



function usesBeamAimDial() {
  return !!(game?.isSimulation?.() && game && selectedBand !== 'gamma');
}

function handleAimSnapClick(deg) {
  if (usesBeamAimDial()) {
    aimDial?.reset();
    beamAimDial?.setSnapTarget(deg);
  } else {
    beamAimDial?.reset();
    aimDial?.setSnapTarget(deg);
  }
}

/** γ 射线用经典单针圆盘；其余仿真波段用张角圆盘 */
function syncAimDialMode() {
  const sim = !!(game?.isSimulation?.() && game);
  const beam = usesBeamAimDial();
  $('#aimDial')?.classList.toggle('beam-dial-mode', beam);
  const hint = $('#aimDialHint');
  if (hint) hint.textContent = sim ? '长按/八向锁定' : '长按瞄准';
  const dialEl = $('#aimDial');
  const arrowsEl = $('#aimDialArrows');
  layoutSnapButtons(dialEl, arrowsEl);
  if (beam) {
    aimDial?.reset();
    beamAimDial?.syncFromGame();
  } else {
    beamAimDial?.reset();
    aimDial?.syncFromGame();
  }
}

function syncBeamAimPreview() {
  syncAllAimPreviews();
}

function setBeamSpreadOnly(spread) {
  beamSpreadDeg = Math.max(5, Math.min(30, Math.round(spread)));
  const spreadEl = $('#beamSpread');
  if (spreadEl) spreadEl.value = beamSpreadDeg;
  $('#beamSpreadVal').textContent = beamSpreadDeg;
  beamAimDial?.updateIndicators(getLocalAimAngle(), beamSpreadDeg);
  syncAllAimPreviews();
}

function setBeamAimBounds({ center, spread }) {
  beamSpreadDeg = Math.max(5, Math.min(30, Math.round(spread)));
  $('#beamSpreadVal').textContent = beamSpreadDeg;
  const spreadEl = $('#beamSpread');
  if (spreadEl) spreadEl.value = beamSpreadDeg;
  setLocalAimAbsolute(center);
  beamAimDial?.updateIndicators(center, beamSpreadDeg);
  syncAllAimPreviews();
}

function applyPhysicsModeUI() {
  const sim = game?.isSimulation?.() || mapData?.physicsMode === 'simulation';
  document.body.classList.toggle('physics-simulation', !!sim && !!game);
  $('#physicsModeBadge')?.classList.toggle('hidden', !sim || !game);
  $('#simBuildPanel')?.classList.toggle('hidden', !sim || !game);
  $('#classicBuildHint')?.classList.toggle('hidden', sim && !!game);
  if (game?.isSimulation?.()) {
    beamSpreadDeg = game.simulationSettings?.beamSpreadDeg ?? DEFAULT_SIMULATION_SETTINGS.beamSpreadDeg;
    const spreadEl = $('#beamSpread');
    if (spreadEl) {
      spreadEl.value = beamSpreadDeg;
      $('#beamSpreadVal').textContent = beamSpreadDeg;
    }
    if ($('#showSimNormals')) $('#showSimNormals').checked = !!game.simulationSettings.showNormals;
    if ($('#showSimFoci')) $('#showSimFoci').checked = game.simulationSettings.showFoci !== false;
  } else {
    renderer?.setBeamAimPreview(null);
  }
  if (game) {
    game.simulationSettings.showNormals = $('#showSimNormals')?.checked ?? game.simulationSettings.showNormals;
    game.simulationSettings.showFoci = $('#showSimFoci')?.checked ?? game.simulationSettings.showFoci;
    syncAimDialMode();
    syncAllAimPreviews();
  }
  updateDialForBuildMode();
  $('#aimPreviewToggleWrap')?.classList.toggle('hidden', !game);
  if ($('#physicsModeBadge')) {
    $('#physicsModeBadge').textContent = sim ? '仿真光学版' : '模拟版';
  }
}

function updateBuildCostHints() {
  if (!game?.isClassic?.()) return;
  $$('.build-btn').forEach((btn) => {
    const id = btn.dataset.buildId;
    if (id === 'solar') {
      const costEl = btn.querySelector('.cost');
      if (costEl) costEl.textContent = `${formatStat(game.getSolarBuildCost(localPlayerIdx))}J`;
    }
  });
}

function updateBandAvailability() {
  if (!game) return;
  const onAttack = game.players[localPlayerIdx]?.activeTower?.type === 'attack';
  if (onAttack && (selectedBand === 'gamma' || selectedBand === 'sound')) selectTutorialBand('visible');
  $$('.band-btn').forEach((btn) => {
    const id = btn.dataset.bandId;
    const blockMainOnly = (id === 'gamma' || id === 'sound') && onAttack;
    btn.classList.toggle('disabled', blockMainOnly);
    if (btn.disabled !== blockMainOnly) btn.disabled = blockMainOnly;
  });
}

function setToolPanel(panel) {
  const sidebar = $('.game-sidebar');
  sidebar.dataset.panel = panel;
  $$('.tool-tabs button').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.panel === panel)));
  if (compactTools.matches) sidebar.scrollTop = 0;
  if (panel !== 'build' && buildMode) {
    buildMode = null;
    simBuildStart = simBuildPhase = null;
    renderer?.setSimBuildPreview(null);
    $('.build-btn.active')?.classList.remove('active');
    $('#buildEnergyPanel').classList.add('hidden');
    $('#lensBuildPanel').classList.add('hidden');
    $('#buildHelp').textContent = '';
    updateDialForBuildMode();
  }
}

$$('.tool-tabs button').forEach(btn => btn.addEventListener('click', () => setToolPanel(btn.dataset.panel)));
$('#bandHelp').after($('#mobileVisibleBar'), $('#mobileRadioBar'));

function buildBuildUI() {

  const box = $('#buildButtons');

  box.innerHTML = '';

  const order = challenge?.level.allowedBuilds ?? (game?.isSimulation?.() ? SIM_BUILD_ORDER : BUILD_ORDER);

  order.forEach((id) => {
    const cfg = game?.isSimulation?.() && SIM_BUILD_COSTS[id]
      ? { label: SIM_BUILD_COSTS[id].label, sim: true }
      : BUILD_COSTS[id];
    if (!cfg) return;

    const btn = document.createElement('button');

    btn.className = 'build-btn';
    btn.dataset.buildId = id;
    btn.title = BUILD_HELP[id] || cfg.label;

    const price = cfg.sim ? `${SIM_BUILD_COSTS[id].costPerCell}J / 格` : cfg.costHint;
    btn.innerHTML = `${toolGlyph(id)}<span>${cfg.label}</span><span class="cost">${price || ''}</span>`;

    bindTap(btn, () => {

      buildMode = buildMode === id ? null : id;
      $('#buildHelp').textContent = buildMode ? (game.isSimulation() && SIM_BUILD_COSTS[id]
        ? `每格 ${SIM_BUILD_COSTS[id].costPerCell}J · 选择两个端点` : BUILD_HELP[id]) : '';
      simBuildStart = null;
      simBuildPhase = null;
      renderer?.setSimBuildPreview(null);

      $$('.build-btn').forEach(x => x.classList.remove('active'));

      if (buildMode) {
        btn.classList.add('active');
        setRelocateMode(false);
      }

      const cfgItem = BUILD_COSTS[id] || SIM_BUILD_COSTS[id];

      $('#buildEnergyPanel').classList.toggle('hidden', !buildMode || !cfgItem?.hpFromEnergy && !cfgItem?.hpFromHalfEnergy);
      if (buildMode === 'attack_tower' && game?.isClassic?.()) {
        const slider = $('#buildEnergy');
        if (slider) {
          slider.min = String(CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY);
          if (Number(slider.value) < CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY) {
            slider.value = String(CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY);
            buildEnergyInput = CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY;
            $('#buildEnergyVal').textContent = `${CLASSIC_RULES.ATTACK_TOWER_MIN_ENERGY}J`;
          }
        }
      }

      $('#lensBuildPanel').classList.toggle('hidden', buildMode !== 'lens' || game?.isSimulation?.());
      updateDialForBuildMode();
      applyPhysicsModeUI();

      if (buildMode !== 'lens') renderer?.clearOpticsSelection();

    });

    box.appendChild(btn);

  });

  updateBuildCostHints();

}



// ── Input ──

/** 按钮点按（鼠标 + 触控） */
function bindTap(el, handler) {
  if (!el) return;
  el.addEventListener('click', e => {
    if (e.detail === 0 && !el.disabled) handler(e);
  });
  el.addEventListener('pointerup', (e) => {
    if (el.disabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    handler(e);
  });
}

/** 长按连续触发（旋转炮台） */
function bindHold(el, handler, intervalMs = 80) {
  if (!el) return;
  let timer = null;
  const tick = (e) => {
    e.preventDefault();
    handler(e);
  };
  const start = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    tick(e);
    timer = setInterval(() => handler(e), intervalMs);
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  el.addEventListener('pointerdown', start);
  el.addEventListener('pointerup', stop);
  el.addEventListener('pointerleave', stop);
  el.addEventListener('pointercancel', stop);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** 滑块在横向滚动侧栏内可正常拖动 */
function bindRangeSlider(el, onInput) {
  if (!el) return;
  const stop = (e) => e.stopPropagation();
  el.addEventListener('input', onInput);
  el.addEventListener('change', onInput);
  el.addEventListener('pointerdown', stop);
  el.addEventListener('pointermove', stop);
  el.addEventListener('touchstart', stop, { passive: false });
  el.addEventListener('touchmove', stop, { passive: false });
}

function isSimOpticBuildMode() {
  return game?.isSimulation?.() && SIM_BUILD_COSTS[buildMode];
}

function submitSimOpticsBuild(x1, y1, x2, y2, focal) {
  sendAction({
    type: 'buildSimOptics',
    opticType: buildMode,
    x1, y1, x2, y2,
    focal,
  });
  simBuildStart = null;
  simBuildPhase = null;
  renderer?.setSimBuildPreview(null);
}

function handleSimBuildClick(clientX, clientY) {
  if (!isSimOpticBuildMode() || !renderer) return false;
  const pt = renderer.screenToIntersection(clientX, clientY, game.gridSize);

  if (!simBuildPhase) {
    simBuildStart = { x1: pt.x, y1: pt.y };
    simBuildPhase = 'line_end';
    renderer.setSimBuildPreview({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
    toast(buildMode === 'sim_mirror' ? '点击第二个交点确定镜面' : '点击第二个交点确定透镜方向');
    return true;
  }

  if (simBuildPhase === 'line_end') {
    if (pt.x === simBuildStart.x1 && pt.y === simBuildStart.y1) return true;
    if (buildMode === 'sim_mirror') {
      submitSimOpticsBuild(simBuildStart.x1, simBuildStart.y1, pt.x, pt.y);
      return true;
    }
    simBuildStart = { x1: simBuildStart.x1, y1: simBuildStart.y1, x2: pt.x, y2: pt.y };
    simBuildPhase = 'focal';
    renderer.setSimBuildPreview({
      x1: simBuildStart.x1, y1: simBuildStart.y1,
      x2: simBuildStart.x2, y2: simBuildStart.y2,
      focalPt: pt,
    });
    toast('点击第三个交点确定一倍焦距');
    return true;
  }

  if (simBuildPhase === 'focal' && simBuildStart.x2 != null) {
    const focal = computeFocalFromDrag(
      simBuildStart.x1, simBuildStart.y1,
      simBuildStart.x2, simBuildStart.y2,
      pt.x, pt.y,
    );
    submitSimOpticsBuild(simBuildStart.x1, simBuildStart.y1, simBuildStart.x2, simBuildStart.y2, focal);
    return true;
  }
  return false;
}

function handleSimBuildPointerMove(clientX, clientY) {
  if (!isSimOpticBuildMode() || !simBuildStart || !renderer) return;
  const pt = renderer.screenToIntersection(clientX, clientY, game.gridSize);
  if (simBuildPhase === 'line_end') {
    renderer.setSimBuildPreview({
      x1: simBuildStart.x1, y1: simBuildStart.y1, x2: pt.x, y2: pt.y,
    });
  } else if (simBuildPhase === 'focal' && simBuildStart.x2 != null) {
    renderer.setSimBuildPreview({
      x1: simBuildStart.x1, y1: simBuildStart.y1,
      x2: simBuildStart.x2, y2: simBuildStart.y2,
      focalPt: pt,
    });
  }
}

function handleCanvasTap(clientX, clientY) {
  if (!game || !renderer) return;

  const mmHit = renderer.hitMinimap(clientX, clientY);
  if (mmHit) {
    renderer.panToCell(mmHit.gx, mmHit.gy, game, localPlayerIdx);
    return;
  }

  if (game.isSimulation?.() && SIM_BUILD_COSTS[buildMode]) {
    return;
  }

  const { x, y } = renderer.screenToGrid(clientX, clientY);

  if (relocateMode) {
    sendAction({ type: 'relocateMain', x, y });
    setRelocateMode(false);
    return;
  }

  if (buildMode) {
    const payload = { type: 'build', buildType: buildMode, x, y, energyInput: buildEnergyInput };
    if (buildMode === 'mirror') payload.mirrorAngle = challenge ? mirrorBuildAngle : mirrorBuildDial?.snapTarget ?? mirrorBuildAngle;
    if (buildMode === 'lens') payload.lensFocal = lensBuildFocal;
    sendAction(payload);
    return;
  }

  if (challenge) {
    const index = challenge.placements.findIndex(p => p.x === x && p.y === y);
    if (index >= 0) updateChallengeReadout(index);
    return;
  }
  if (game.isClassic?.() && selectBuildingAt(x, y)) {
    if (selectedBuilding) setToolPanel('units');
    return;
  }

  if (game.isSimulation?.()) {
    const pt = renderer.screenToIntersection(clientX, clientY, game.gridSize);
    if (renderer.selectSimOpticsAt(game, localPlayerIdx, pt.x, pt.y)) {
      setToolPanel('units');
      renderer.clearSolarSelection();
      renderer.clearFogTowerSelection();
      renderer.clearEmptyCellSelection();
      selectedBuilding = null;
      updateUnitActionPanel();
      updateSolarInfoPanel();
      updateFogTowerInfoPanel();
      updateOpticsInfoPanel();
      updateMediumInfoPanel();
      return;
    }
  }

  if (!game.cells[`${x},${y}`] && game.canSee(localPlayerIdx, x, y)) {
    renderer.selectEmptyCellAt(game, localPlayerIdx, x, y);
    selectedBuilding = null;
    renderer.clearOpticsSelection();
    renderer.clearSolarSelection();
    renderer.clearFogTowerSelection();
    updateUnitActionPanel();
    updateOpticsInfoPanel();
    updateSolarInfoPanel();
    updateFogTowerInfoPanel();
    updateMediumInfoPanel();
    return;
  }

  renderer.clearSolarSelection();
  renderer.clearOpticsSelection();
  renderer.clearFogTowerSelection();
  renderer.clearEmptyCellSelection();
  selectedBuilding = null;
  updateUnitActionPanel();
  updateSolarInfoPanel();
  updateOpticsInfoPanel();
  updateFogTowerInfoPanel();
  updateMediumInfoPanel();
}

function updateOpticsInfoPanel() {
  const panel = $('#opticsInfoPanel');
  const text = $('#opticsInfoText');
  const btn = $('#btnUpgradeOptics');
  if (!panel || !text || !game) return;

  const simSel = renderer?.selectedSimOptics;
  if (simSel) {
    const names = { sim_mirror: '平面镜', sim_lens_convex: '凸透镜', sim_lens_concave: '凹透镜' };
    const typeLabel = names[simSel.type] || '光学元件';
    panel.classList.remove('hidden');
    if (simSel.uvGrade) {
      text.innerHTML = `${typeLabel} · ${simSel.length ?? '?'}格<br>已镀<strong>紫外线膜</strong>`;
      btn?.classList.add('hidden');
    } else {
      text.innerHTML = `${typeLabel} · ${simSel.length ?? '?'}格<br>花费 <strong>${formatStat(OPTICS_UV_UPGRADE_COST)}J</strong> 可镀膜`;
      btn?.classList.remove('hidden');
    }
    return;
  }

  const sel = renderer?.selectedOptics;
  if (!sel) {
    panel.classList.add('hidden');
    return;
  }
  const el = game.cells[`${sel.x},${sel.y}`];
  if (!el || (el.type !== 'mirror' && el.type !== 'lens')) {
    panel.classList.add('hidden');
    return;
  }
  const typeLabel = el.type === 'mirror' ? '平面镜' : '透镜';
  panel.classList.remove('hidden');
  if (el.uvGrade) {
    text.innerHTML = `${typeLabel} (${sel.x}, ${sel.y})<br>已镀<strong>紫外线膜</strong> · 可反射/聚焦紫外光`;
    btn?.classList.add('hidden');
  } else {
    text.innerHTML = `${typeLabel} (${sel.x}, ${sel.y})<br>普通光学面 · <strong>阻挡</strong>紫外光<br>花费 <strong>${formatStat(OPTICS_UV_UPGRADE_COST)}J</strong> 镀膜后可对紫外光生效`;
    btn?.classList.remove('hidden');
  }
}

function upgradeSelectedOptics() {
  const simSel = renderer?.selectedSimOptics;
  if (simSel && game) {
    sendAction({ type: 'upgradeSimOptics', opticId: simSel.id });
    return;
  }
  const sel = renderer?.selectedOptics;
  if (!sel || !game) return;
  sendAction({ type: 'upgradeOptics', x: sel.x, y: sel.y });
}

bindTap($('#btnUpgradeOptics'), () => upgradeSelectedOptics());

function setRelocateMode(on) {
  relocateMode = !!on;
  const btn = $('#btnRelocateMain');
  if (btn) btn.classList.toggle('active', relocateMode);
  if (relocateMode) {
    buildMode = null;
    $$('.build-btn').forEach((x) => x.classList.remove('active'));
    $('#buildEnergyPanel')?.classList.add('hidden');
    $('#lensBuildPanel')?.classList.add('hidden');
    updateDialForBuildMode();
    toast('点击视野内空格移动主光塔 (40J)');
  }
}

function updateSolarInfoPanel() {
  const panel = $('#solarInfoPanel');
  const text = $('#solarInfoText');
  if (!panel || !text || !game) return;
  const sel = renderer?.selectedSolar;
  if (!sel) {
    panel.classList.add('hidden');
    return;
  }
  const el = game.cells[`${sel.x},${sel.y}`];
  if (!el || el.type !== 'solar') {
    panel.classList.add('hidden');
    return;
  }
  const per10 = el.energyPer10s ?? 2;
  const rate = el.conversionRate ?? 0.6;
  const owner = el.owner != null ? game.players[el.owner] : null;
  panel.classList.remove('hidden');
  text.innerHTML = `位置 (${sel.x}, ${sel.y})<br>`
    + `每 <strong>10 秒</strong> 产出 <strong>${formatStat(per10)}J</strong><br>`
    + `低能转化倍率 <strong>${rate}</strong>（可见光 &lt;3J 照射）<br>`
    + `归属：${owner ? (owner.nickname || `P${el.owner + 1}`) : '中立'}`;
}

function updateFogTowerInfoPanel() {
  const panel = $('#fogTowerInfoPanel');
  const text = $('#fogTowerInfoText');
  const btn = $('#btnUpgradeFogTower');
  if (!panel || !text || !game?.isClassic?.()) {
    panel?.classList.add('hidden');
    return;
  }
  const sel = renderer?.selectedFogTower;
  if (!sel) {
    panel.classList.add('hidden');
    return;
  }
  const el = game.cells[`${sel.x},${sel.y}`];
  if (!el || el.type !== 'fog_tower') {
    panel.classList.add('hidden');
    return;
  }
  const lv = fogTowerLevel(el);
  const r = fogTowerRadius(lv);
  const maxLv = CLASSIC_RULES.FOG_TOWER_MAX_LEVEL ?? 5;
  const owned = el.owner === localPlayerIdx;
  panel.classList.remove('hidden');
  let html = `位置 (${sel.x}, ${sel.y})<br>`
    + `等级 <strong>${lv}</strong> / ${maxLv} · 迷雾半径 <strong>${r}</strong> 格<br>`
    + `敌方红外线仅可探明 <strong>${CLASSIC_RULES.FOG_TOWER_INFRARED_VISION_SEC ?? 3}s</strong> 视野<br>`
    + `领地内禁止他方建造`;
  if (owned && lv < maxLv) {
    const nextLv = lv + 1;
    const cost = fogTowerUpgradeCost(nextLv);
    const nextR = fogTowerRadius(nextLv);
    html += `<br>升级至 Lv${nextLv}（半径 ${nextR}）需 <strong>${formatStat(cost)}J</strong>`;
  } else if (owned && lv >= maxLv) {
    html += '<br><strong>已满级</strong>';
  }
  text.innerHTML = html;
  if (btn) {
    const nextCost = fogTowerUpgradeCost(lv + 1);
    const lp = game.players[localPlayerIdx];
    const canUpgrade = owned && lv < maxLv && nextCost != null && (lp?.energy ?? 0) >= nextCost;
    btn.classList.toggle('hidden', !owned || lv >= maxLv);
    btn.disabled = !canUpgrade;
    if (owned && lv < maxLv && nextCost != null) {
      btn.textContent = `升级至 Lv${lv + 1} (${formatStat(nextCost)}J)`;
    }
  }
}

function upgradeSelectedFogTower() {
  const sel = renderer?.selectedFogTower;
  if (!sel || !game) return;
  sendAction({ type: 'upgradeFogTower', x: sel.x, y: sel.y });
}

bindTap($('#btnUpgradeFogTower'), () => upgradeSelectedFogTower());

function setLocalAimAbsolute(angle, fromTutorialAction = false) {
  if (challenge) return;
  if (!game || game.paused || game.players[localPlayerIdx]?.gammaCharge) return;
  const a = normalizeAngle(angle);
  const aim = game.getAimRotation(localPlayerIdx);
  if (!aim) return;
  if (aim.towerKey) {
    const el = game.cells[aim.towerKey];
    if (el) el.angle = a;
  } else {
    game.players[localPlayerIdx].angle = a;
  }
  if (tutorialActive) {
    if (!fromTutorialAction) tutorial?.onRotate(getTutorialCtx());
    return;
  }
  uploadLocalRotation();
  syncAllAimPreviews();
}

function nudgeAim(delta) {
  if (!game || game.paused) return;
  const angle = normalizeAngle(getLocalAimAngle() + delta);
  setLocalAimAbsolute(angle);
  if (usesBeamAimDial()) beamAimDial?.updateIndicators(angle, beamSpreadDeg);
  else aimDial?.updateIndicator(angle);
}

function updateDialForBuildMode() {
  const aimEl = $('#aimDial');
  const fineEl = $('#aimFineTune');
  const mirrorEl = $('#mirrorBuildDial');
  const inMirrorBuild = buildMode === 'mirror';
  const sim = game?.isSimulation?.();

  aimEl?.classList.toggle('hidden', inMirrorBuild && !sim);
  fineEl?.classList.toggle('hidden', inMirrorBuild && !sim);
  mirrorEl?.classList.toggle('hidden', !inMirrorBuild || sim);

  if (inMirrorBuild && !sim) {
    aimDial?.reset();
    beamAimDial?.reset();
    mirrorBuildDial?.reset();
    mirrorBuildDial?.updateIndicator(mirrorBuildAngle);
    renderer?.setClassicAimPreview(null);
    renderer?.setSimCenterAimPreview(null);
    renderer?.setBeamAimPreview(null);
    return;
  }

  if (usesBeamAimDial()) beamAimDial?.syncFromGame();
  else aimDial?.syncFromGame();
}

function initAimDial() {
  const el = $('#aimDial');
  if (!el) return;
  const arrows = $('#aimDialArrows');
  ensureSnapButtons(arrows, handleAimSnapClick, el);
  watchSnapButtonLayout(el, arrows);
  if (!aimDial) {
    aimDial = new AimDial(el, {
      getAngle: () => getLocalAimAngle(),
      onAngleChange: (angle) => setLocalAimAbsolute(angle),
    });
  }
  if (!beamAimDial) {
    beamAimDial = new BeamAimDial(el, {
      getCenter: () => getLocalAimAngle(),
      getSpread: () => beamSpreadDeg,
      onChange: ({ center, spread }) => setBeamAimBounds({ center, spread }),
    });
  }
}

function initMirrorBuildDial() {
  const el = $('#mirrorBuildDial');
  if (!el || mirrorBuildDial) return;
  mirrorBuildDial = new AimDial(el, {
    bindSnap: true,
    getAngle: () => mirrorBuildAngle,
    onAngleChange: (angle) => {
      mirrorBuildAngle = Math.round(normalizeAngle(angle));
      mirrorBuildDial?.updateIndicator(mirrorBuildAngle);
    },
  });
  mirrorBuildDial.updateIndicator(mirrorBuildAngle);
}

function switchAttackTowerBySlot(slot) {
  if (!game || game.paused || slot < 1 || slot > 10) return;
  const towers = game.getOwnedAttackTowers(localPlayerIdx);
  const t = towers.find((tw) => tw.slot === slot);
  if (!t) return;
  sendAction({ type: 'switchTower', towerType: 'attack', key: t.key });
}

document.addEventListener('keydown', (e) => {
  if (!game || game.paused) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (challenge && e.key !== ' ') return;
  const band = BAND_KEYS.indexOf(e.key.toLowerCase());
  if (band >= 0 && e.key.length === 1) {
    const button = $$('.band-btn')[band];
    if (button && !button.disabled) {
      button.click();
    }
    return;
  }
  if (e.key === 'ArrowLeft') sendAction({ type: 'rotate', delta: -5 });
  if (e.key === 'ArrowRight') sendAction({ type: 'rotate', delta: 5 });
  if (e.key === ' ') {
    e.preventDefault();
    fire();
    return;
  }
  let slot = null;
  if (e.key >= '1' && e.key <= '9') slot = Number(e.key);
  else if (e.key === '0') slot = 10;
  if (slot != null) {
    switchAttackTowerBySlot(slot);
    e.preventDefault();
  }
});

bindTap($('#btnFire'), fire);
bindTap($('#btnFireTouch'), fire);

bindTap($('#btnRelocateMain'), () => {
  if (!game || game.paused) return;
  setRelocateMode(!relocateMode);
});

function fire() {

  if (!canFireNow()) return;

  let bandEnergy = visibleEnergy;

  let radioPayload = null;

  if (selectedBand === 'visible') bandEnergy = visibleEnergy;

  if (selectedBand === 'radio') {

    radioPayload = radioMode === 'message'

      ? { message: radioMessage }

      : { energy: radioEnergyAmount };

  }

  sendAction({
    type: 'shoot',
    bandId: selectedBand,
    bandEnergy,
    radioPayload,
    aimAngle: getLocalAimAngle(),
    beamSpreadDeg: game?.isSimulation?.() ? beamSpreadDeg : undefined,
  });
}



function getLocalAimAngle() {
  return game?.getAimRotation(localPlayerIdx)?.angle ?? 0;
}

function sendAction(action) {

  if (!game) return;

  if (tutorialActive) {
    const res = applyTutorialAction(action);
    if (res?.ok) {
      if (action.type === 'upgradeOptics') updateOpticsInfoPanel();
      updateHUD();
    } else if (res?.error) toast(res.error, true);
    towerListDirty = true;
    return;
  }

  if (!net.socket?.connected || !net.roomJoined) {
    toast('未连接到房间，正在重连…', true);
    tryAutoRejoin();
    return;
  }

  if (action.type === 'rotate') {
    if (game.players[localPlayerIdx].gammaCharge) return;
    game.rotate(localPlayerIdx, action.delta);
    uploadLocalRotation();
    if (usesBeamAimDial()) {
      beamAimDial?.syncFromGame();
    } else {
      aimDial?.syncFromGame();
    }
    syncAllAimPreviews();
    return;
  }

  if (action.type === 'switchTower') {
    uploadLocalRotation();
    net.sendAction(action).then((res) => {
      if (res && !res.ok) toast(res.error || '切换失败', true);
      else {
        towerListDirty = true;
        renderer?.clearOpticsSelection();
        updateOpticsInfoPanel();
      }
    });
    return;
  }

  if (action.type === 'relocateMain' || action.type === 'upgradeOptics'
      || action.type === 'upgradeFogTower' || action.type === 'upgradeSimOptics'
      || action.type === 'buildSimOptics'
      || action.type === 'sellBuilding' || action.type === 'repairBuilding'
      || action.type === 'surrenderVote') {
    net.sendAction(action).then((res) => {
      if (res && !res.ok) toast(res.error || '操作失败', true);
      else {
        towerListDirty = true;
        if (action.type === 'upgradeOptics' || action.type === 'upgradeSimOptics') updateOpticsInfoPanel();
        if (action.type === 'upgradeFogTower') updateFogTowerInfoPanel();
        if (action.type === 'sellBuilding') {
          selectedBuilding = null;
          renderer?.clearFogTowerSelection();
          updateFogTowerInfoPanel();
          updateUnitActionPanel();
          if (res?.refund != null) toast(`变卖成功，返还 ${formatStat(res.refund)}J`);
        }
        if (action.type === 'repairBuilding') {
          updateUnitActionPanel();
          if (res?.cost != null) toast(`维修完成 (-${formatStat(res.cost)}J)`);
        }
        if (action.type === 'surrenderVote') {
          if (res?.accepted) toast('投降已通过，本队失败');
          else toast(`投降投票 ${res?.votes ?? 1}/${res?.needed ?? '?'}`);
        }
        if (action.type === 'relocateMain') updateRelocateButtonLabel();
        updateHUD();
      }
    });
    return;
  }

  if (action.type === 'shoot' && action.aimAngle == null) {
    action.aimAngle = getLocalAimAngle();
  }

  const ackMs = action.type === 'shoot' ? 12000 : 5000;
  net.sendAction(action, { timeoutMs: ackMs }).then((res) => {
    if (res?.radioContact?.recipientIdx === localPlayerIdx) showRadioRadar(res.radioContact);
    if (res?.radioSent?.fromIdx === localPlayerIdx) showRadioSent(res.radioSent);
    if (res && !res.ok) toast(res.error || '操作被拒绝', true);
    else if (res?.ok && action.type === 'build') updateBuildCostHints();
  });

  towerListDirty = true;

}



// 滚轮缩放 + 触控平移/捏合缩放
const canvasWrap = $('#canvasWrap');

const gameCanvas = $('#gameCanvas');

const canvasPointers = new Map();
let canvasPanActive = false;
let canvasLastPinchDist = null;

function getPinchDistance() {
  const pts = [...canvasPointers.values()];
  if (pts.length < 2) return null;
  return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
}

if (canvasWrap) {

  canvasWrap.addEventListener('wheel', (e) => {

    if (!game || !renderer || game.paused) return;

    e.preventDefault();

    if (e.ctrlKey || e.metaKey) {
      renderer.setUserZoom(e.deltaY < 0 ? 0.08 : -0.08);
      return;
    }

    const step = e.shiftKey ? 1 : 5;
    nudgeAim(e.deltaY > 0 ? -step : step);

  }, { passive: false });

  canvasWrap.addEventListener('pointerdown', (e) => {
    if (e.target.closest?.('.mobile-controls')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    canvasPointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      type: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
    });
    if (canvasPointers.size === 2) {
      canvasLastPinchDist = getPinchDistance();
      canvasPanActive = false;
    }
  });

  canvasWrap.addEventListener('pointermove', (e) => {
    if (!game || !renderer || !canvasPointers.has(e.pointerId)) return;
    const prev = canvasPointers.get(e.pointerId);
    canvasPointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      type: e.pointerType,
      startX: prev.startX ?? e.clientX,
      startY: prev.startY ?? e.clientY,
    });

    if (canvasPointers.size >= 2) {
      const dist = getPinchDistance();
      if (dist != null && canvasLastPinchDist != null) {
        renderer.setUserZoom((dist - canvasLastPinchDist) * 0.004);
      }
      canvasLastPinchDist = dist;
      canvasPanActive = false;
      return;
    }

    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;

    if (prev.type === 'mouse') {
      const dragDist = Math.hypot(e.clientX - prev.startX, e.clientY - prev.startY);
      if (dragDist > 6) canvasPanActive = true;
      if (canvasPanActive) {
        renderer.addUserPan(-dx / renderer.camera.zoom, -dy / renderer.camera.zoom);
      }
      return;
    }

    if (Math.hypot(dx, dy) > 6) canvasPanActive = true;
    if (canvasPanActive) {
      renderer.addUserPan(-dx / renderer.camera.zoom, -dy / renderer.camera.zoom);
    }
  });

  const endCanvasPointer = (e) => {
    if (canvasPointers.size <= 1 && !canvasPanActive && game && renderer) {
      const mmHit = renderer.hitMinimap(e.clientX, e.clientY);
      if (mmHit) {
        renderer.panToCell(mmHit.gx, mmHit.gy, game, localPlayerIdx);
      }
    }
    canvasPointers.delete(e.pointerId);
    if (canvasPointers.size < 2) canvasLastPinchDist = null;
    if (canvasPointers.size === 0) canvasPanActive = false;
  };

  canvasWrap.addEventListener('pointerup', endCanvasPointer);
  canvasWrap.addEventListener('pointercancel', endCanvasPointer);
}

bindTap($('#btnZoomIn'), () => { if (renderer) renderer.setUserZoom(0.12); });
bindTap($('#btnZoomOut'), () => { if (renderer) renderer.setUserZoom(-0.12); });

if (gameCanvas) {
  let canvasPointerId = null;
  let canvasDownX = 0;
  let canvasDownY = 0;
  let canvasLastMoveX = 0;
  let canvasLastMoveY = 0;

  gameCanvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    canvasPointerId = e.pointerId;
    canvasDownX = e.clientX;
    canvasDownY = e.clientY;
    canvasLastMoveX = e.clientX;
    canvasLastMoveY = e.clientY;
    try { gameCanvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  });

  gameCanvas.addEventListener('pointermove', (e) => {
    if (isSimOpticBuildMode() && simBuildPhase) {
      handleSimBuildPointerMove(e.clientX, e.clientY);
      return;
    }
    if (e.pointerType === 'mouse' && canvasPointerId === e.pointerId && game && renderer) {
      const dx = e.clientX - canvasLastMoveX;
      const dy = e.clientY - canvasLastMoveY;
      canvasLastMoveX = e.clientX;
      canvasLastMoveY = e.clientY;
      const dragDist = Math.hypot(e.clientX - canvasDownX, e.clientY - canvasDownY);
      if (dragDist > 6) canvasPanActive = true;
      if (canvasPanActive) {
        renderer.addUserPan(-dx / renderer.camera.zoom, -dy / renderer.camera.zoom);
      }
    }
  });

  gameCanvas.addEventListener('pointerup', (e) => {
    if (canvasPointerId == null || e.pointerId !== canvasPointerId) return;
    canvasPointerId = null;
    try { gameCanvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }

    if (game && renderer) {
      const mmHit = renderer.hitMinimap(e.clientX, e.clientY);
      if (mmHit) {
        renderer.panToCell(mmHit.gx, mmHit.gy, game, localPlayerIdx);
        canvasPanActive = false;
        return;
      }
    }

    const moved = Math.hypot(e.clientX - canvasDownX, e.clientY - canvasDownY);
    if (isSimOpticBuildMode()) {
      if (moved <= 14) handleSimBuildClick(e.clientX, e.clientY);
      canvasPanActive = false;
      return;
    }
    if (e.target.closest?.('.mobile-controls')) return;

    const isMouse = e.pointerType === 'mouse';
    if (isMouse) {
      if (moved <= 8 && !canvasPanActive) handleCanvasTap(e.clientX, e.clientY);
      canvasPanActive = false;
      return;
    }

    if (moved > 14 || canvasPanActive) {
      canvasPanActive = false;
      return;
    }
    handleCanvasTap(e.clientX, e.clientY);
  });

  gameCanvas.addEventListener('pointercancel', () => {
    canvasPointerId = null;
  });
}



function updateTowerListUI() {

  towerListDirty = false;

  const box = $('#attackTowerList');

  if (!box || !game) return;

  const p = game.players[localPlayerIdx];

  const towers = game.getOwnedAttackTowers(localPlayerIdx);

  const activeKey = p?.activeTower?.type === 'attack' ? p.activeTower.key : null;



  box.innerHTML = '';

  if (towers.length === 0) {

    box.innerHTML = '<p class="tower-list-empty">暂无进攻塔（建造或用可见光占领）</p>';

    return;

  }



  towers.forEach((t) => {
    const btn = document.createElement('button');
    const hotkey = t.slot === 10 ? '0' : String(t.slot);
    const wait = Math.ceil(t.readyAt - getDisplayGameTime());
    btn.disabled = wait > 0;
    if (wait > 0) t.label = `部署中 ${wait}s`;
    btn.className = 'tower-list-btn' + (activeKey === t.key ? ' active' : '');
    btn.innerHTML = `<span><strong>${t.slot}</strong> 进攻塔 <span class="coords">(${t.x},${t.y}) ${t.label}</span></span><span>[${hotkey}]</span>`;
    bindTap(btn, () => {
      switchAttackTowerBySlot(t.slot);
    });

    box.appendChild(btn);

  });

  updateBandAvailability();

}



bindTap($('#btnSwitchMain'), () => {
  sendAction({ type: 'switchTower', towerType: 'main' });
});



bindTap($('#btnPause'), () => {

  if (!game) return;

  net.pauseGame(!game.paused);

});



bindTap($('#btnReturnLobby'), () => {

  if (tutorialActive) {
    exitTutorial();
    return;
  }

  if (!net.isHost) return toast('仅房间创建者可返回大厅', true);

  net.returnToLobby();

});



bindTap($('#btnResume'), () => {

  if (!game) return;

  net.pauseGame(false);

});



function toast(msg, isError = false) {

  const el = $('#toast');

  el.textContent = msg;

  el.className = 'toast show' + (isError ? ' error' : '');

  setTimeout(() => el.classList.remove('show'), 3000);

}



initControlSliders();
initAimDial();
initMirrorBuildDial();

bindTap($('#btnSellBuilding'), () => {
  if (!selectedBuilding) return;
  sendAction({ type: 'sellBuilding', x: selectedBuilding.x, y: selectedBuilding.y });
});

bindTap($('#btnRepairUnit'), () => {
  if (!selectedBuilding) return;
  sendAction({ type: 'repairBuilding', x: selectedBuilding.x, y: selectedBuilding.y });
});

bindTap($('#btnDissolveRoom'), async () => {
  if (!net.isHost) return;
  const res = await net.dissolveRoom();
  if (res?.ok) {
    leaveFinishedRoom();
    toast('房间已解散');
  } else {
    toast(res?.error || '解散失败', true);
  }
});

bindTap($('#btnLeaveRoom'), async () => {
  if (net.isHost) return;
  const res = await net.leaveRoom();
  if (res?.ok) {
    leaveFinishedRoom();
    toast('已离开房间');
  } else {
    toast(res?.error || '离开失败', true);
  }
});

bindTap($('#btnSurrender'), () => {
  if (!game?.isClassic?.() || localIsObserver) return;
  sendAction({ type: 'surrenderVote' });
});

$('#showAimPreview')?.addEventListener('change', (e) => {
  showAimPreview = e.target.checked;
  renderer?.setShowClassicAimPreview(showAimPreview);
  syncAllAimPreviews();
});

bindTap($('#btnAimNudgeM2'), () => nudgeAim(-2));
bindTap($('#btnAimNudgeM1'), () => nudgeAim(-1));
bindTap($('#btnAimNudgeP1'), () => nudgeAim(1));
bindTap($('#btnAimNudgeP2'), () => nudgeAim(2));

showScreen('entryScreen');


