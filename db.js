/**
 * db.js — 轻量 JSON 用户存储
 */
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, 'data');
const STORE_PATH = path.join(DATA_DIR, 'users.json');

const INITIAL_RATING = 1000;

function loadStore() {
  if (!fs.existsSync(STORE_PATH)) return { nextUserId: 1, users: [] };
  return JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
}

function saveStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempPath = STORE_PATH + '.tmp';
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tempPath, STORE_PATH);
}

let store = null;

function getStore() {
  if (!store) store = loadStore();
  return store;
}

function persist() {
  saveStore(getStore());
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    role: user.role || 'user',
    rating: user.rating ?? INITIAL_RATING,
    coins: user.coins ?? 0,
    createdAt: user.createdAt,
  };
}

function initDb() {
  const s = getStore();
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username && !password) return s;
  if (!username || !password) {
    throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD together.');
  }
  const existing = findUserByUsername(username);
  if (existing && existing.role !== 'admin') {
    throw new Error('ADMIN_USERNAME is already registered as a player.');
  }
  if (!existing) {
    s.users.push({
      id: s.nextUserId++,
      username,
      passwordHash: bcrypt.hashSync(password, 10),
      role: 'admin',
      rating: INITIAL_RATING,
      coins: 0,
      createdAt: new Date().toISOString(),
    });
    persist();
  }
  return s;
}

function findUserByUsername(username) {
  return getStore().users.find((u) => u.username === username) || null;
}

function findUserById(id) {
  return getStore().users.find((u) => u.id === Number(id)) || null;
}

function createUser(username, passwordHash) {
  const s = getStore();
  if (s.users.some((u) => u.username === username)) {
    return { ok: false, error: '用户名已存在' };
  }
  const user = {
    id: s.nextUserId++,
    username,
    passwordHash,
    role: 'user',
    rating: INITIAL_RATING,
    coins: 0,
    createdAt: new Date().toISOString(),
  };
  s.users.push(user);
  persist();
  return { ok: true, user: sanitizeUser(user) };
}

function updateUser(id, patch) {
  const user = findUserById(id);
  if (!user) return null;
  if (patch.rating != null) user.rating = Math.max(0, Math.floor(patch.rating));
  if (patch.coins != null) user.coins = Math.max(0, Math.floor(patch.coins));
  persist();
  return sanitizeUser(user);
}

function listUsers() {
  return getStore().users.map(sanitizeUser);
}

function computeRankDelta(winnerRating, loserRating) {
  const upsetProbability = 1 / (1 + 10 ** ((winnerRating - loserRating) / 400));
  return Math.max(1, Math.round(20 * upsetProbability));
}

function settleRankedMatch(winnerId, loserId, coins) {
  const winner = findUserById(winnerId);
  const loser = findUserById(loserId);
  if (!winner || !loser || winner === loser) throw new Error('Invalid ranked participants');

  const beforeWin = winner.rating ?? INITIAL_RATING;
  const beforeLoss = loser.rating ?? INITIAL_RATING;
  const delta = computeRankDelta(beforeWin, beforeLoss);
  const won = { ...winner, rating: beforeWin + delta, coins: (winner.coins ?? 0) + coins };
  const lost = { ...loser, rating: Math.max(0, beforeLoss - delta) };
  // Persist both changes together; a failed write can be retried without awarding twice.
  const next = { ...store, users: store.users.map(u => u === winner ? won : u === loser ? lost : u) };
  saveStore(next);
  store = next;
  return [
    { user: sanitizeUser(won), win: true, ratingDelta: delta, coinsDelta: coins },
    { user: sanitizeUser(lost), win: false, ratingDelta: lost.rating - beforeLoss, coinsDelta: 0 },
  ];
}

module.exports = {
  INITIAL_RATING,
  initDb,
  findUserByUsername,
  findUserById,
  createUser,
  updateUser,
  listUsers,
  sanitizeUser,
  computeRankDelta,
  settleRankedMatch,
};
