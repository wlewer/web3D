# 品牌图标规范（APK / 网页统一使用公司 logo）

> 用户要求：**以后打包图标统一用公司 logo**（红结徽标），且"必须做好标记设定好"。

---

## 一、源文件（唯一权威）

```
docs/mage-UI/企业公众号与个人二维码/logo.png     （312×312，红结徽标，白底）
```

> 若要换图标：**只替换这一个文件**，然后重跑生成脚本即可。

---

## 二、生成脚本（一键）

```
python scripts/gen-android-icons.py
```

用 Pillow 自动完成：
1. **去白底**（近白像素 → 透明，裁掉透明边）→ 得到 282×232 的红色徽标；
2. 按密度生成 3 类图标：

| 类型 | 文件 | 尺寸（mdpi→xxxhdpi） | 说明 |
| --- | --- | --- | --- |
| 方图标 | `ic_launcher.png` | 48 / 72 / 96 / 144 / 192 | 白底 + 8% 边距 |
| 圆图标 | `ic_launcher_round.png` | 同上 | 圆形遮罩 + 14% 边距 |
| **自适应前景** | `ic_launcher_foreground.png` | 108 / 162 / 216 / 324 / 432 | 108dp 画布，logo 占 ~62%（安全区） |

3. 写入 `android/app/src/main/res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/`；
4. 保证 `values/ic_launcher_background.xml` = **#FFFFFF**（与 logo 白底一致）。

**生成结果：15 个图标文件**（5 密度 × 3 类型）。

---

## 三、自适应图标配置（已就位）

`mipmap-anydpi-v26/ic_launcher.xml`：

```xml
<adaptive-icon>
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
```
（`ic_launcher_round.xml` 同构）
⇒ Android 8.0+ 用自适应图标（圆形/方形/泪滴形由系统裁切），低版本回退到 `ic_launcher.png`。

---

## 四、网页与 App 内图标

| 位置 | 文件 | 用法 |
| --- | --- | --- |
| 官网前端 | `src/web-frontend/public/favicon-logo.png`（256px） | `index.html` 里 `<link rel="icon" type="image/png" href="/favicon-logo.png">` + `apple-touch-icon` |
| 手机 www | `www/logo-app.png`（256px）、`www/icons/icon-192.png`、`icon-512.png` | `www/index.html` 的 icon/apple-touch-icon |

---

## 五、打包流程（每次都要走）

```bash
cd mobile-apps/capacitor-app
npx cap copy android            # www → android assets
cd android
set JAVA_HOME=...               # JDK 21
set ANDROID_HOME=C:\Android\Sdk
gradlew.bat assembleDebug       # 产物：app/build/outputs/apk/debug/app-debug.apk
```

**验证图标已打入**（PowerShell 检查 APK 内条目）：

```powershell
$zip = [System.IO.Compression.ZipFile]::OpenRead("app\build\outputs\apk\debug\app-debug.apk")
$zip.Entries | ? { $_.FullName -match 'mipmap.*ic_launcher' } | measure
# 期望 ≥ 15 条（含 anydpi-v26 两个 xml）
```

实测：**17 条图标条目**（mdpi/hdpi/xhdpi/xxhdpi/xxxhdpi × 3 + anydpi-v26 × 2）。

---

## 六、注意

- **不要**手改 `res/mipmap-*` 里的 png（会被下次生成覆盖）；
- 自适应前景留白是**故意**的：Android 会对前景做最多 33% 裁切，logo 必须落在中心 ~66% 安全区内；
- 若 logo 换成**非白底**版本，需同时改 `values/ic_launcher_background.xml` 的底色；
- 目前只做了 **Android**；iOS / 鸿蒙 图标未生成（如需要，用同一脚本扩展尺寸即可）。
