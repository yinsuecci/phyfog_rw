/**
 * Auth.js — 客户端登录/注册与会话
 */
const AUTH_KEY = 'phyfog_auth';

function loadAuth() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveAuth(data) {
  if (!data) {
    localStorage.removeItem(AUTH_KEY);
    return;
  }
  localStorage.setItem(AUTH_KEY, JSON.stringify(data));
}

/** Electron / Capacitor load local pages — API must hit the game server. */
function getApiBase() {
  const native = typeof window !== 'undefined' ? window.phyfogDesktop : null;
  if (native?.serverUrl) return String(native.serverUrl).replace(/\/$/, '');
  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) {
    return 'https://rw.udclass.top';
  }
  const origin = typeof window !== 'undefined' ? window.location?.origin : '';
  if (origin && !origin.startsWith('file:') && !/localhost/i.test(origin)) {
    return origin.replace(/\/$/, '');
  }
  if (native?.isMobile || native?.isDesktop) return 'https://rw.udclass.top';
  return origin && !origin.startsWith('file:') ? origin.replace(/\/$/, '') : '';
}

function apiUrl(path) {
  const base = getApiBase();
  return base ? `${base}${path}` : path;
}

export const Auth = {
  getToken() {
    return loadAuth()?.token || null;
  },

  getUser() {
    return loadAuth()?.user || null;
  },

  isLoggedIn() {
    return !!this.getToken();
  },

  isAdmin() {
    return this.getUser()?.role === 'admin';
  },

  setSession(token, user) {
    saveAuth({ token, user });
  },

  updateUser(user) {
    const cur = loadAuth();
    if (!cur) return;
    saveAuth({ ...cur, user });
  },

  clear() {
    saveAuth(null);
  },

  async register(username, password) {
    const res = await fetch(apiUrl('/api/auth/register'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    return res.json();
  },

  async login(username, password) {
    const res = await fetch(apiUrl('/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    return res.json();
  },

  async fetchMe() {
    const token = this.getToken();
    if (!token) return { ok: false };
    const res = await fetch(apiUrl('/api/auth/me'), {
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.json();
  },
};
