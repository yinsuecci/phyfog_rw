/**
 * Zip electron-builder win-unpacked folder for TapTap PC upload.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const desktopRoot = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'));
const version = pkg.version;
const unpacked = path.join(desktopRoot, 'dist', 'win-unpacked');
const outZip = path.join(desktopRoot, 'dist', `PhyFog-Windows-v${version}.zip`);

if (!fs.existsSync(unpacked)) {
  console.error('Missing dist/win-unpacked — run electron-builder first');
  process.exit(1);
}

const metaSrc = path.join(desktopRoot, 'taptap', 'meta.json');
const metaDstDir = path.join(unpacked, '.taptap');
fs.mkdirSync(metaDstDir, { recursive: true });
fs.copyFileSync(metaSrc, path.join(metaDstDir, 'meta.json'));

if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

const powershell = `
Compress-Archive -Path '${unpacked.replace(/'/g, "''")}\\*' -DestinationPath '${outZip.replace(/'/g, "''")}' -Force
`;

try {
  execFileSync('powershell.exe', ['-NoProfile', '-Command', powershell], { stdio: 'inherit' });
} catch {
  console.error('Compress-Archive failed');
  process.exit(1);
}

console.log('TapTap zip ready:', outZip);
console.log('Launch entry (relative): PhyFog Radiant War.exe');
console.log('Remember to set app_id in taptap/meta.json before upload.');
