/**
 * Copy game frontend into mobile/www for Capacitor.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const dest = path.join(__dirname, '..', 'www');
const publicDir = path.join(root, 'public');
const DEFAULT_SERVER = 'https://rw.udclass.top';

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
  console.warn('WARNING: socket.io.min.js not found');
}

const inject = `window.phyfogDesktop = Object.freeze({
  isDesktop: false,
  isMobile: true,
  serverUrl: ${JSON.stringify(process.env.PHYFOG_SERVER_URL || DEFAULT_SERVER)}
});
`;
fs.writeFileSync(path.join(dest, 'phyfog-native.js'), inject, 'utf8');

let indexPath = path.join(dest, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
if (!html.includes('phyfog-native.js')) {
  html = html.replace(
    '<head>',
    '<head>\n  <script src="phyfog-native.js"></script>'
  );
  fs.writeFileSync(indexPath, html, 'utf8');
}

console.log('Synced public/ → mobile/www/ (server:', process.env.PHYFOG_SERVER_URL || DEFAULT_SERVER, ')');
