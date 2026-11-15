# 内核适配层规范（Viewer Bridge）—— 让官方内核"可换、业务不改"

> 背景：我们过去的内核是 `viewer26`（自研增强：L1→L4 四层渐进、相机代理、快照、标注…）。
> 官方 `supersplat 1.29` 更强（WebGL2 可用、LOD 流式、性能更好），但**缺我们几个参数能力**。
> 若把产品直接改成调用官方页面，每次官方升级都要改业务代码 —— 这是我们要避免的。
>
> 方案：**加一层"适配层"**。产品永远只发同一套参数，由适配层翻译成当前内核认识的参数。

---

## 一、架构（三层，边界清晰）

```
产品层（官网 showcase / 手机 App / 画廊）
   │  只发「参数总线」：content / camera / modelTransform / poster / budget / noui / noanim
   ▼
适配层（Viewer Bridge）  ← 本规范
   │  读 bridge-config.json，按声明翻译：
   │    · native=true        → 直传
   │    · via=settings       → 生成 settings（Blob URL）后传 ?settings=
   │    · via=cameraCompensation → 把 modelTransform 预乘到相机
   │    · to=null            → 静默丢弃（内核不认也不报错）
   ▼
内核层（supersplat-viewer-next / viewer26 / 未来的 1.30+）
```

**铁律**：产品层**不允许**出现任何内核私有参数或内核路径判断；只允许出现 `engineKey`。

---

## 二、目录与文件

```
backend/static/viewer-bridge/
└── <engineKey>/                 ← 一个内核一个目录（如 supersplat-next）
    ├── index.html               ← 通用适配器（内容固定，所有内核共用同一份）
    └── bridge-config.json       ← **唯一需要改的文件**：内核路径 + 能力矩阵
```

访问方式：`/app/viewer-bridge/<engineKey>/index.html?content=...&camera=...`

---

## 三、能力矩阵（capabilities）—— 升级时只改这里

| 能力 | 官方 1.29 现状 | 适配层处理 |
| --- | --- | --- |
| `camera`（机位） | ❌ 不认 `?camera=` | ✅ 翻译成 `settings.cameras[0].initial` |
| `modelTransform` | ❌ 不应用模型变换 | ✅ 旋转/缩放/平移**预乘到相机** |
| `poster`（海报占位） | ✅ 原生支持 | 直传 |
| `posterGuard`（不撤海报防黑洞） | ❌ 无 | 注入 `posterguard=1`（我们的脚本） |
| `budget`（高斯预算） | ✅ 原生支持 | 直传 |
| L1→L4 四层渐进 | ❌ 无此概念 | 声明 `via=none`；UI 侧隐藏该按钮 |
| `.spz` 解析 | ❌ 无解析器 | 实验桥 `spz-bridge.js`；**灰度时建议排除 .spz** |
| 相机私有协议 | ❌ 不认 viewer26 的 `camera:subscribe` | 交互交给内核自身（父页不接管） |

---

## 四、验证（已实测）

| 对照 | 结果 |
| --- | --- |
| 直连内核（库机位 settings） vs 桥接（传 settings 直通） | **PSNR 66.64 dB** |
| 直连内核（库机位 settings） vs 桥接（传 `camera=` 经翻译） | **PSNR 78.07 dB** |
| 桥接渲染截图 | 核桃模型取景与库机位一致（视觉核对） |

⇒ 适配层**不损失画质、不偏移机位**。

---

## 五、官方升级流程（1.29 → 1.30 → …）—— 四步，零业务改动

| 步 | 动作 | 产物 |
| --- | --- | --- |
| ① 拷贝内核 | 官方包解压到 `backend/static/supersplat-viewer-<ver>/`，并按需注入 `telemetry.js` / `poster-guard.js` | 新内核目录 |
| ② 建适配目录 | `cp -r viewer-bridge/supersplat-next viewer-bridge/supersplat-next-130` | 新适配目录 |
| ③ 改配置 | 只改 `bridge-config.json`：`viewerPath` + `capabilities`（哪些升级后变成 native） | 一份 JSON |
| ④ 灰度切换 | 产品入口把 `engineKey` 指到新的（如手机端 `engine-core.js` 加一条、官网 `?viewer=xxx`） | 一个映射 |

**回归门禁**（每次升级必跑，全部已有脚本）：

```bash
node scripts/probe-webgl2-only.mjs          # 无 WebGPU 可用性（首帧≤2s / fps≥55 / 0 错误）
node scripts/verify-cross-path-parity.mjs   # 与产品路径一致性
node scripts/probe-library-format.mjs       # 多场景首帧/载荷
node scripts/verify-asset-health.mjs        # 资产完整性
```

判据：**PSNR ≥ 22 dB 且相关 ≥ 0.9**（相对旧内核同机位同模型），否则不切。

---

## 六、已知边界（不要越过）

1. **`.spz`**：官方无解析器 ⇒ 灰度名单里排除，或先转 SOG/LOD；
2. **L1→L4**：官方无此能力，若必须要"观赏性"，保留 viewer26 作为"观赏模式"入口（双入口并存）；
3. **相机代理**：官方自带轨道控制，父页**不要**再接管（否则"拖不动"）；
4. **海报层**：任何覆盖在 iframe 之上的占位层都必须 `pointer-events: none`，否则同样"拖不动"。

---

## 七、回滚

| 场景 | 动作 |
| --- | --- |
| 官网 | 去掉 `?viewer=next`（默认仍走 viewer26） |
| 手机 App | 引擎切换回「Viewer26」 |
| 单个内核 | 删除/停用其 `bridge-config.json`（适配层自动退化直连） |
