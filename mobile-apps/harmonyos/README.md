# Web3D Viewer · 鸿蒙（HarmonyOS）薄壳

ArkTS Stage 模型薄壳：用 `<Web>` 组件加载**共享的同一份 H5**（`mobile-apps/capacitor-app/www/`），
业务层（拍摄指引 / 3DGS 预览 / 算法）零重写，Android / iOS / 鸿蒙三端共用一份 H5。

## 为什么是薄壳，而不是另写 ArkTS 业务
- Capacitor 无官方鸿蒙平台，且鸿蒙 Next（纯血）不兼容 Android APK；
- 但指引是纯 H5（getUserMedia + DeviceOrientation + Canvas），鸿蒙端只需一个 ArkTS 薄壳把 H5 跑起来；
- 薄壳职责仅：申请权限 + 起本地服务 + `<Web>` 加载 H5。

## 关键：安全上下文（getUserMedia 取流前提）
`http://localhost` 属安全上下文，`getUserMedia` 可用。本壳内置 `LocalHttpServer`（TCPSocket 静态服务器），
把 `rawfile/www` 以 `http://localhost:<port>/` 提供给 `<Web>`。**不要**直接 `resource://rawfile/...` 加载——
`resource://` 类 file:// 会被判为非安全上下文，相机取流将被禁（代码保留回退，但不推荐）。

## 构建前准备（一次）
1. 生成图标：`gen-assets.bat`（certutil 解码占位 PNG；正式包请替换为正式图标）
2. 同步 H5：`sync-www.bat`（把 capacitor-app/www → entry/.../rawfile/www）
   - 每次更新 H5 后需重跑；或接 CI 自动同步。

## 出包（需 DevEco Studio + HarmonyOS SDK）
> 当前 Windows 开发机未装 DevEco/SDK、无鸿蒙设备，AI 无法在此 `hvigor assembleHap` 出包或真机验证。
> 以下步骤在装有 DevEco Studio 的机器执行。

1. 安装 DevEco Studio + HarmonyOS SDK（API 11+），登录鸿蒙开发者账号；
2. Open `mobile-apps/harmonyos`；
3. File → Sync and Refresh；
4. 真机/模拟器：Auto Sign（调试证书 DevEco 自动生成；上架需正式签名）；
5. Build → Build HAP(s)/APP(s) → `hvigorw assembleHap`；
6. `hdc install entry\build\default\outputs\default\entry-default-unsigned.hap` 安装到设备/模拟器。

## 权限
`module.json5` 已声明：CAMERA / MICROPHONE / ACCELEROMETER / GYROSCOPE。
`EntryAbility.onCreate` 会弹窗申请；`<Web>.onPermissionRequest` 授权 H5 内的 getUserMedia 请求。

## 须知
- H5 中 `app-config.js` 的 API 地址默认指向后端（如 localhost:8000）。在鸿蒙真机测试上传/重建时，
  需保证后端在该网络可达（同网段或隧道）；仅验证"拍摄指引 UI"则离线即可。
- `LocalHttpServer` 是唯一未经真机验证的模块（TCPSocket API 随 SDK 版本略有差异）。
  若在 DevEco 报 API 不兼容，可将 `Index.ets` 的 `localUrl` 直接改为
  `'resource://rawfile/www/index.html'`（牺牲安全上下文，相机可能不可用，仅作 UI 冒烟）。
- 本壳与 `docs/07-产品文档/手机端-视频拍摄指引-核心系统技术执行方案.md` §11 路线一致。
