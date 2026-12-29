/**
 * Copy game frontend into desktop/www for Electron.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const dest = path.join(__dirname, '..', 'www');
const publicDir = path.join(root, 'public');

function rmDir(dir) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const from = path.join(src, name);
    const to = path.join(dst, name);
    if (fs.statSync(from).isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function findSocketIoClient() {
  const candidates = [
    path.join(root, 'node_modules', 'socket.io', 'client-dist', 'socket.io.min.js'),
    path.join(__dirname, '..', 'node_modules', 'socket.io', 'client-dist', 'socket.io.min.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

rmDir(dest);
copyDir(publicDir, dest);

const vendorDir = path.join(dest, 'vendor');
fs.mkdirSync(vendorDir, { recursive: true });
const sio = findSocketIoClient();
if (sio) {
  fs.copyFileSync(sio, path.join(vendorDir, 'socket.io.min.js'));
  console.log('Copied socket.io client → www/vendor/socket.io.min.js');
} else {
  console.warn('WARNING: socket.io.min.js not found; desktop may fail to load io()');
}

console.log('Synced public/ → desktop/www/');
