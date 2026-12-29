/**
 * authRoutes.js — 注册/登录 REST + JWT
 */
const express = require('express');
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');

// Local games work without configuration; a stable key keeps sessions across restarts.
const JWT_SECRET = process.env.JWT_SECRET || randomBytes(32);
const JWT_EXPIRES = '30d';

function signToken(user) {
  return jwt.sign(
    { userId: user.id, username: user.username, role: user.role || 'user' },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES },
  );
}

function verifyToken(token) {
  if (!token) return null;
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ ok: false, error: '未登录或令牌无效' });
  const user = db.findUserById(payload.userId);
  if (!user) return res.status(401).json({ ok: false, error: '用户不存在' });
  req.user = db.sanitizeUser(user);
  next();
}

function adminMiddleware(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ ok: false, error: '需要管理员权限' });
  }
  next();
}

function createAuthRouter(getOnlineUserIds) {
  const router = express.Router();

  router.post('/register', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (username.length < 3 || username.length > 16) {
      return res.json({ ok: false, error: '用户名需 3–16 个字符' });
    }
    if (password.length < 6) {
      return res.json({ ok: false, error: '密码至少 6 位' });
    }
    if (db.findUserByUsername(username)) {
      return res.json({ ok: false, error: '用户名已存在' });
    }
    const hash = bcrypt.hashSync(password, 10);
    const created = db.createUser(username, hash);
    if (!created.ok) return res.json(created);
    const token = signToken(created.user);
    res.json({ ok: true, token, user: created.user });
  });

  router.post('/login', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const user = db.findUserByUsername(username);
    if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
      return res.json({ ok: false, error: '用户名或密码错误' });
    }
    const safe = db.sanitizeUser(user);
    res.json({ ok: true, token: signToken(safe), user: safe });
  });

  router.get('/me', authMiddleware, (req, res) => {
    res.json({ ok: true, user: req.user });
  });

  router.get('/admin/users', authMiddleware, adminMiddleware, (_req, res) => {
    const online = getOnlineUserIds();
    const users = db.listUsers().map((u) => ({
      ...u,
      online: online.has(u.id),
    }));
    res.json({ ok: true, users });
  });

  return router;
}

module.exports = {
  createAuthRouter,
  verifyToken,
  signToken,
  authMiddleware,
  adminMiddleware,
};
