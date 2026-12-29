# PhyFog Windows 客户端（TapTap PC）

Electron 壳 + 本地前端，联机固定连接 `https://rw.udclass.top`。产出符合 TapTap「纯净包」的 zip。

## 环境

- Node.js 18+
- Windows（打包目标）
- 仓库根目录已 `npm install`（用于复制 `socket.io` 客户端）

国内网络建议在打包前设置镜像（`desktop/.npmrc` 已指向 npmmirror；若 electron 下载失败可再设）：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
```

若本机未开「开发人员模式」，`electron-builder.yml` 已设置 `signAndEditExecutable: false`，避免 winCodeSign 符号链接权限错误。

## 开发运行

```powershell
cd desktop
npm install
npm run dev
```

可选：连本地服

```powershell
$env:PHYFOG_SERVER_URL = "http://127.0.0.1:3000"
npm run dev
```

## 打包（TapTap 上传用）

```powershell
cd desktop
npm install
npm run pack:win
```

产出：

| 路径 | 说明 |
|------|------|
| `dist/win-unpacked/` | 可直接双击运行的目录 |
| `dist/PhyFog-Windows-v1.1.0.zip` | 上传 TapTap 的压缩包 |

启动项（开发者中心 → PC 包体管理）填写：

```text
PhyFog Radiant War.exe
```

（exe 在 zip 解压后的根目录。）

## `.taptap/meta.json`

模板在 [`taptap/meta.json`](taptap/meta.json)：

```json
{
  "version": "v1.1.0",
  "app_id": 0
}
```

上传前把 `app_id` 改成 TapTap 游戏页数字 ID（`taptap.cn/app/xxxxx`）。`version` 建议与 `package.json` 的 `version` 对应（形如 `v1.1.0`）。

## 上传与自测

1. [TapTap 开发者中心](https://developer.taptap.cn/) → 商店 → PC 包体管理 → 上传 zip
2. 配置启动项为上面的 exe
3. 版本发布 → 测试 → 内部测试（需安装 [TapTap PC](https://www.taptap.cn/)）
4. 文档：[PC 传包说明](https://developer.taptap.cn/docs/pc-store/guide/pc-bundle/)

## 正式上架注意

- 包体为纯净包：打开即进游戏，无「下载/安装游戏」启动器文案
- 正式上架可能仍需软著等资质，以运营/审核要求为准
- 用户存档在 Electron `userData`，不要往安装目录写文件（利于 TapTap 增量更新）

## 架构

- 客户端：本地 `www/`（由 `public/` 同步）
- 服务器：线上 `rw.udclass.top`（Socket.io + `/api/auth`）
- 浏览器玩法不受影响：未注入 `phyfogDesktop` 时仍用当前站点 origin
