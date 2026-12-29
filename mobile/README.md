# PhyFog Android APK（Capacitor）

把网页客户端打成 APK，联机固定连接 `https://rw.udclass.top`。

## 环境要求

1. **Node.js 18+**
2. **JDK 17**（推荐 Microsoft OpenJDK 17）
3. **Android Studio**（会安装 Android SDK）

```powershell
winget install Microsoft.OpenJDK.17
winget install Google.AndroidStudio
```

安装 Android Studio 后打开一次，在 SDK Manager 中安装：

- Android SDK Platform 34
- Android SDK Build-Tools
- Android SDK Platform-Tools

并确认环境变量（Studio 默认路径）：

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
```

仓库根目录需已 `npm install`（复制 socket.io 客户端）。

## 同步已有 Android 工程

```powershell
cd mobile
npm ci
npm run cap:sync
```

## 打 APK

### 方式 A：命令行（需已配置 ANDROID_HOME）

```powershell
cd mobile
npm run build:apk
```

产出：`mobile/dist/PhyFog-Android-debug.apk`

### 方式 B：Android Studio（推荐正式签名包）

```powershell
cd mobile
npm run cap:sync
npx cap open android
```

然后：

1. **Build → Generate Signed Bundle / APK**
2. 选择 APK，用自己的 keystore 签名（TapTap 不要用调试证书上架）
3. 勾选 **arm64-v8a**（TapTap 要求 64 位）
4. Release 产物在 `android/app/release/`

## TapTap 注意

- 包名：`top.udclass.phyfog`（勿用 `com.example`）
- 纯 WebView 壳可能被拒审，需补闪屏、图标、隐私政策等
- 正式上架通常还要软著 / APP 备案等资质

## 架构

- APK 内嵌 `www/`（由 `public/` 同步）
- 运行时通过 `phyfog-native.js` 注入 `serverUrl`
- 浏览器访问官网不受影响
