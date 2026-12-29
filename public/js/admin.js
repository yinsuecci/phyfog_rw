import { Auth } from './Auth.js';

const AUTH_KEY = 'phyfog_auth';
const $ = (id) => document.getElementById(id);

function loadAuth() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveAuth(data) {
  if (!data) localStorage.removeItem(AUTH_KEY);
  else localStorage.setItem(AUTH_KEY, JSON.stringify(data));
}

function getToken() {
  return loadAuth()?.token || null;
}

function showDash(user) {
  $('loginCard').classList.add('hidden');
  $('dashCard').classList.remove('hidden');
  $('adminWelcome').textContent = `管理员：${user.username}`;
}

function showLogin() {
  $('loginCard').classList.remove('hidden');
  $('dashCard').classList.add('hidden');
}

function apiUrl(path) {
  const desktop = typeof window !== 'undefined' ? window.phyfogDesktop : null;
  if (desktop?.serverUrl) return `${String(desktop.serverUrl).replace(/\/$/, '')}${path}`;
  const origin = typeof window !== 'undefined' ? window.location?.origin : '';
  if (origin && !origin.startsWith('file:')) return `${origin.replace(/\/$/, '')}${path}`;
  return path;
}

async function fetchUsers() {
  const token = getToken();
  if (!token) return { ok: false, error: '未登录' };
  const res = await fetch(apiUrl('/api/auth/admin/users'), {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.json();
}

function renderUsers(users) {
  const body = $('userTableBody');
  body.innerHTML = '';
  $('userCount').textContent = `共 ${users.length} 个账户`;
  users.forEach((u) => {
    const tr = document.createElement('tr');
    const created = u.createdAt ? new Date(u.createdAt).toLocaleString('zh-CN') : '—';
    const fields = [u.id, u.username, u.role === 'admin' ? '管理员' : '玩家',
      u.rating ?? 1000, u.coins ?? 0, u.online ? '在线' : '离线', created];
    for (const value of fields) tr.insertCell().textContent = value;
    tr.cells[5].className = u.online ? 'online' : 'offline';
    body.appendChild(tr);
  });
}

async function refreshTable() {
  const res = await fetchUsers();
  if (!res.ok) {
    if (res.error?.includes('管理员') || res.error?.includes('未登录')) {
      showLogin();
    }
    return;
  }
  renderUsers(res.users || []);
}

$('btnAdminLogin').addEventListener('click', async () => {
  $('loginErr').textContent = '';
  const username = $('adminUser').value.trim();
  const password = $('adminPass').value;
  const res = await Auth.login(username, password);
  if (!res.ok) {
    $('loginErr').textContent = res.error || '登录失败';
    return;
  }
  if (res.user.role !== 'admin') {
    Auth.clear();
    $('loginErr').textContent = '该账户不是管理员';
    return;
  }
  Auth.setSession(res.token, res.user);
  showDash(res.user);
  refreshTable();
});

$('btnAdminLogout').addEventListener('click', () => {
  Auth.clear();
  showLogin();
});

$('btnRefresh').addEventListener('click', () => refreshTable());

const saved = loadAuth();
if (saved?.token && saved.user?.role === 'admin') {
  showDash(saved.user);
  refreshTable();
  setInterval(refreshTable, 8000);
}
