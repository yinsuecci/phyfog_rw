/**
 * Build debug APK via Gradle if Android SDK is available.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const mobileRoot = path.join(__dirname, '..');
const androidDir = path.join(mobileRoot, 'android');
const gradlew = path.join(androidDir, 'gradlew.bat');

function findSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk'),
    'C:\\Android\\Sdk',
    'D:\\Android\\Sdk',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

if (!fs.existsSync(gradlew)) {
  console.error('Missing android/ project. Run: npx cap add android');
  process.exit(1);
}

const sdk = findSdk();
if (!sdk) {
  console.error('Android SDK not found.');
  console.error('Install Android Studio, then set ANDROID_HOME, or open the project:');
  console.error('  cd mobile && npx cap open android');
  console.error('In Android Studio: Build → Build Bundle(s) / APK(s) → Build APK(s)');
  process.exit(2);
}

process.env.ANDROID_HOME = sdk;
process.env.ANDROID_SDK_ROOT = sdk;

const localProps = path.join(androidDir, 'local.properties');
fs.writeFileSync(localProps, `sdk.dir=${sdk.replace(/\\/g, '/')}\n`, 'utf8');

console.log('Using Android SDK:', sdk);
// Quote path for Windows spaces (e.g. "PhyFog Radiant War")
const result = spawnSync(`"${gradlew}"`, ['assembleDebug'], {
  cwd: androidDir,
  stdio: 'inherit',
  env: process.env,
  shell: true,
});

if (result.status !== 0) {
  process.exit(result.status || 1);
}

const apk = path.join(
  androidDir,
  'app',
  'build',
  'outputs',
  'apk',
  'debug',
  'app-debug.apk'
);
if (fs.existsSync(apk)) {
  const outDir = path.join(mobileRoot, 'dist');
  fs.mkdirSync(outDir, { recursive: true });
  const dest = path.join(outDir, 'PhyFog-Android-debug.apk');
  fs.copyFileSync(apk, dest);
  console.log('APK ready:', dest);
} else {
  console.error('Gradle finished but APK not found at', apk);
  process.exit(1);
}
