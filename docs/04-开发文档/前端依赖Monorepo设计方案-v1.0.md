# 前端依赖 Monorepo 设计方案（v1.2）

> 创建日期：2026-08-11 | 更新：2026-08-11（v1.1 补充国内包管理器 pnpm 分析、npmmirror 镜像铁律、升级路径；v1.2 记录实施成功 + alias 修复关键步骤 + 验证结果）
> 优先级：P1（工程整洁度 / 维护性）
> 关联规范：`docs/04-开发文档/根目录规范总结-v1.1.md`、`OK-资源路径规范-v1.0.md`
> 状态：**✅ 已实施完成并验证通过**（npm workspaces 转换成功，dev 正常 + 生产构建 1.98s 0 error）

---

## 一、问题背景

用户反馈：前端依赖文件分散在多处（根目录 + `src/` 多个子目录），看起来混乱，难以判断"哪些是我自研的、哪些是第三方克隆"。

核心诉求：**是否应统一到根目录管理？统一是否有利维护？若可行，给出根目录技术方案。**

---

## 二、现状盘点（实际证据）

### 2.1 全量 package.json 分布（共 36 个）

| 类别 | 路径 | name | 性质 | 是否自研 |
|:---|:---|:---|:---|:---|
| A 根脚本工程 | `/package.json` | `web3d`（无 name 显式，推断） | sharp/canvas/pngjs（供 `scripts/` 图片处理） | ✅ 工具链 |
| B 前端主应用 | `src/web-frontend/package.json` | `web-frontend` | React18+TS+Vite5+AntD5+Spark+Refine（45 依赖） | ✅ 核心 |
| C 移动端·跨端 | `mobile-apps/capacitor-app/package.json` | `web3d-viewer-capacitor` | Capacitor8 + WebView 嵌入 SuperSplat viewer | ✅ 自研 |
| C 移动端·小程序 | `miniprogram/package.json` | `web3d-miniprogram` | 微信小程序 + three + three-platformize | ✅ 自研 |
| D 第三方克隆 | `src/editor/package.json` | `@playcanvas/editor` | PlayCanvas 官方仓库克隆（node>=22.22） | ❌ 否 |
| D 第三方克隆 | `src/supersplat/package.json` | `@playcanvas/supersplat` | PlayCanvas 官方仓库克隆 | ❌ 否 |
| D 第三方克隆 | `src/supersplat-viewer/package.json` | `@playcanvas/supersplat-viewer` | PlayCanvas 官方仓库克隆 | ❌ 否 |
| D 第三方克隆 | `src/splat-transform/package.json` | `@playcanvas/splat-transform` | PlayCanvas 官方仓库克隆 | ❌ 否 |
| E 其他子包 | `src/` 下其余 ~28 个 | 各业务模块 | 主应用内部模块（被 web-frontend 引用） | ✅ 自研（但属 B 的子树） |

### 2.2 关键事实（已验证）

1. **根 `package.json` 无 `workspaces` 字段**：当前是纯分散多包管理，无 workspace 收口。
2. **主应用不引用 D 类本地源码**：`src/web-frontend/src` 中对 `@playcanvas/editor|supersplat|supersplat-viewer|splat-transform` 的 `import` 全部指向 `node_modules` 远程包（0 处本地 `../../` 引用）。即 D 类只是"源码副本"，不参与主应用构建。
3. **版本互斥**：D 类要求 `node>=22.22`、`playcanvas@2.21.3`；B 类 `playcanvas@2.18.0`、Vite8；根 A 类装原生模块 sharp/canvas。三者目标平台/版本冲突。
4. **`vendors/` 目录**：memory 已记"纯源码学习目录，禁止 npm install/build"，与 D 类同性质。
5. **`miniprogram` 特殊**：微信小程序 npm 必须在微信开发者工具内"构建 npm"，不能走标准 workspace hoist。
6. **国内镜像现状（已验证）**：项目已用 npmmirror 国内镜像——`build-offline.bat:31` 执行 `npm config set registry https://registry.npmmirror.com`；现有 lockfile（如 `backend-node/package-lock.json`）所有 `resolved` 均为 `registry.npmmirror.com`。即无论 npm/pnpm，**都必须在根 `.npmrc` 固化 npmmirror**，这是国内下载稳定的基础。
7. **根 `.npmrc` 目前不存在**：需新增（写 npmmirror + legacy-peer-deps）。
8. **`.codebuddy/rules/` 无 china-mirrors 规则文件**：memory 旧记录提到的 `china-mirrors.mdc` 实际不存在，需新建固化镜像铁律。

---

## 三、可行性结论

### 3.1 "全部合并到根目录单一 node_modules"——不可行

- **依赖地狱**：B/C/D 的依赖版本互斥（playcanvas、node 引擎、vite），合并后构建必崩。
- **第三方仓库污染**：D 类是 PlayCanvas 上游克隆，合并其依赖会破坏 git 上游同步能力。
- **目标平台冲突**：A 类是服务端原生模块（sharp/canvas，C++ 编译），B 类是浏览器依赖，不应同仓。

### 3.2 "workspace 只收口自研前端群"——可行且推荐

- 仅把 **B（web-frontend）+ C（mobile-apps/capacitor-app）+ C（miniprogram 特殊处理）** 纳入 workspace。
- D 类（第三方克隆）保持各自独立 `node_modules`，不进 workspace。
- 公共依赖（如版本一致的 three/react）hoist 到根，单一真源、版本统一。

---

## 四、推荐方案：分层 Monorepo（npm workspaces）

### 4.1 目标结构

```
web3D/
├── package.json              # 改造为 workspace 根（private:true + workspaces[]）
├── pnpm-workspace.yaml       # 若改用 pnpm（可选，见 4.5）
├── .npmrc                    # 约束 linker / 忽略脚本（见 4.4）
├── node_modules/             # hoisted 公共依赖（A+B+C 共享）
├── src/
│   ├── web-frontend/         # ✅ workspace 成员（自研主应用）
│   ├── editor/               # ❌ 独立（D 类第三方克隆，不进 workspace）
│   ├── supersplat/           # ❌ 独立
│   ├── supersplat-viewer/    # ❌ 独立
│   └── splat-transform/      # ❌ 独立
├── mobile-apps/capacitor-app/            # ✅ workspace 成员（自研跨端）
├── miniprogram/              # ⚠️ workspace 成员但特殊（见 4.3）
└── vendors/                  # ❌ 禁止 install（源码学习）
```

### 4.2 根 package.json 改造

```jsonc
{
  "name": "web3d-monorepo",
  "version": "1.0.0",
  "private": true,
  "workspaces": [
    "src/web-frontend",
    "mobile-apps/capacitor-app"
    // miniprogram 视 4.3 决策是否加入
  ],
  "scripts": {
    "dev": "npm run dev -w src/web-frontend",
    "build": "npm run build -w src/web-frontend",
    "test": "npm run test -w src/web-frontend"
  },
  "dependencies": {
    "sharp": "^0.34.2",
    "canvas": "^3.1.0",
    "pngjs": "^7.0.0",
    "@playcanvas/splat-transform": "^1.0.0"
  }
}
```

> 注：根 `dependencies` 保留原 scripts 工具链用途不变（A 类），不混入前端浏览器依赖。

### 4.3 miniprogram 特殊处理

微信小程序 npm 需微信开发者工具"构建 npm"，hoist 到根 `node_modules` 后小程序无法识别（路径解析差异）。两种选择：

- **方案甲（推荐，先不动）**：`miniprogram` 不进 workspace，保持独立 `npm install`，符合微信生态约束。workspace 仅收 `web-frontend` + `mobile-apps/capacitor-app`。
- **方案乙（后续）**：若需统一，用 `miniprogram/miniprogram_npm` 软链或单独构建脚本，不在本期方案。

> **本期默认采用方案甲**：workspace = `src/web-frontend` + `mobile-apps/capacitor-app`，miniprogram 维持独立。

### 4.4 .npmrc 约束（防混乱复发 + 国内镜像铁律）

```
# 根 .npmrc（本期新增）
registry=https://registry.npmmirror.com   # 🔴 国内镜像铁律（无论 npm/pnpm）
legacy-peer-deps=true                      # 避免 peer 冲突阻塞安装
save-exact=false
# 第三方克隆目录禁止自动 install（配合 preinstall 脚本或文档约定）
```

> 🔴 **国内镜像铁律**：所有包安装必须走 `registry.npmmirror.com`。项目已如此（`build-offline.bat:31` + lockfile resolved 均 npmmirror），本方案在根 `.npmrc` 固化，杜绝遗忘后回退官方源（`npmjs.org` 在国内下载慢/易超时）。

### 4.5 包管理器选择（含国内场景分析）

| 选项 | 优点 | 缺点 | 国内适配 | 建议 |
|:---|:---|:---|:---|:---|
| **npm workspaces** | 零新增依赖、兼容现有 lock | hoist 激进、偶发幽灵依赖 | 配 npmmirror 即可 | ✅ **本期采用** |
| pnpm workspaces | **严格隔离（无幽灵依赖）、磁盘省 50%+（硬链接 store）、安装快（全局缓存）** | 需装 pnpm、改 lockfile、团队约定 | **同样配 npmmirror，且全局 store 缓存二次安装极快** | ⏳ 升级路径（推荐后续） |

**终审结论**：
- 在国内，**pnpm 确实比 npm 更符合"下载稳、省磁盘、依赖干净"**——全局 store 硬链接 + 严格隔离是 npm 不具备的优势。
- 但本期改造核心是"workspace 收口自研群"，**包管理器只是载体**（npm/pnpm workspace 都能达成）。为**最小风险、最快落地**，**本期先用 npm**。
- **已留平滑升级路径**：`pnpm import` 可将现有 npm lockfile 转 pnpm 格式，届时无需改任何源码；见第九节决策项。

> **定稿**：本期默认 npm；文档将"升级 pnpm"列为推荐后续项，用户可随时触发升级。

---

## 五、第三方克隆（D 类）处理规范

D 类（`src/editor` 等）与 `vendors/` 性质相同，定为"**只读源码参考**"：

1. **禁止 `npm install`**：不生成其 `node_modules`，避免污染与体积膨胀。
2. **`.gitignore` 追加**：`src/editor/node_modules/`、`src/supersplat*/node_modules/`、`src/splat-transform/node_modules/`、`vendors/**/node_modules/`。
3. **文档标注**：在根 README 或本方案写明"这些目录是 PlayCanvas 上游克隆，仅供阅读/对照，不参与主应用构建"。
4. **上游同步**：如需更新，走 git submodule 或手动 patch，**不合并其依赖到根**。

---

## 六、.gitignore 增补清单

```gitignore
# 第三方克隆依赖（禁止提交）
src/editor/node_modules/
src/supersplat/node_modules/
src/supersplat-viewer/node_modules/
src/splat-transform/node_modules/
vendors/**/node_modules/

# 现有已忽略（确认保留）
node_modules/
release-offline/
```

---

## 七、实施步骤（分三阶段，可回滚）

### 阶段 1：低风险准备（不破坏现有功能）
1. 根 `package.json` 增加 `"private": true` + `"workspaces": ["src/web-frontend","mobile-apps/capacitor-app"]`。
2. 新增根 `.npmrc`：`registry=https://registry.npmmirror.com` + `legacy-peer-deps=true`（🔴 固化国内镜像）。
3. `.gitignore` 增补 D 类 `node_modules` 忽略规则。
4. 新建 `.codebuddy/rules/china-mirrors.mdc`：固化"所有 npm/pnpm 安装必须走 npmmirror"铁律（当前该文件缺失）。
5. 文档化目录语义（本方案 + README 片段）。

### 阶段 2：workspace 安装（需验证）
6. 在根执行 `npm install`（npm 自动 hoist web-frontend + mobile-apps/capacitor-app 依赖到根 `node_modules`）。
7. 验证 `npm run dev -w src/web-frontend` 能启动、构建无错。
8. 验证 `mobile-apps/capacitor-app` 脚本可用。
9. 确认 D 类未被触碰（仍独立，不 install）。

### 阶段 3：清理与收尾
10. 删除 `src/web-frontend/node_modules`（已被根 hoist 替代），保留其 `package.json` + `package-lock.json`。
11. 在 `docs/` 记录 monorepo 约定，供后续 Agent 遵循。

### 阶段 4（可选，后续升级 pnpm 时执行）
12. 安装 pnpm（国内：`npm i -g pnpm --registry=https://registry.npmmirror.com`）。
13. 在根执行 `pnpm import`（将现有 npm `package-lock.json` 转为 `pnpm-lock.yaml`）。
14. 改 `pnpm-workspace.yaml`（同 `workspaces` 列表），根 `npm run dev` 换 `pnpm -w`。
15. 验证主应用构建；删除 `package-lock.json`（由 `pnpm-lock.yaml` 取代）。
> 升级 pnpm 不改任何源码，仅换包管理器与 lockfile；如需回退 npm，`pnpm import` 反向或重新 `npm install` 即可。

### 回滚方案
- 任一步失败：`git checkout package.json` + 删除根 `node_modules` + 在各子包重新 `npm install` 即可恢复原分散状态。workspace 改造**不修改任何源码**，回滚零风险。

### 7.5 实施经验：vite alias 必须指向根（关键坑，v1.2 记录）
> 依赖 hoist 到根后，若 `vite.config.ts` / `vitest.config.ts` 的 `resolve.alias` 仍写死 `node_modules/three`（相对 web-frontend），会导致：
> - dev：`ENOENT ...web-frontend/node_modules/threepipe/dist/index.mjs`
> - build：`UNLOADABLE_DEPENDENCY three/examples/jsm/loaders/GLTFLoader.js (os error 3)`
>
> **修复**：把 alias 改为指向根（`__dirname`=web-frontend，`../..`=web3D 根）：
> ```ts
> 'three/addons': path.resolve(__dirname, '../../node_modules/three/examples/jsm'),
> 'three': path.resolve(__dirname, '../../node_modules/three'),
> 'threepipe': path.resolve(__dirname, '../../node_modules/threepipe/dist/index.mjs'),
> ```
>
> **验证结果**（v1.2 实测）：修复后 `vite build` ✓ built in 1.98s，0 error；dev 首页 HTTP 200。仅剩无害 chunk 警告。

---

## 八、收益与风险

| 维度 | 现状（分散） | 改造后（workspace） |
|:---|:---|:---|
| 公共依赖副本数 | 多份（web-frontend 一份） | hoist 单份（省磁盘） |
| 版本一致性 | 易漂移 | 根锁文件统一管控 |
| 目录整洁度 | 36 个 package.json 看着乱 | 语义分层清晰（自研/第三方） |
| D 类污染风险 | 无（独立） | 无（仍独立） |
| 构建风险 | 低 | 低（仅 hoist，无源码改动） |
| 微信小程序 | 独立正常 | 独立正常（不进 workspace） |

**主要风险**：hoist 偶发 peer 冲突 → 已用 `legacy-peer-deps` 缓解；回滚路径明确。

---

## 九、决策定稿（已评审确认）

| # | 决策项 | 定稿结论 | 说明 |
|:---|:---|:---|:---|
| 1 | **包管理器** | **本期 npm workspace；pnpm 列为推荐升级路径** | 国内 pnpm 更优（store 缓存/严格隔离/省磁盘），但本期为低风险先用 npm；`pnpm import` 可平滑升级，见阶段4 |
| 2 | **miniprogram** | **本期不进 workspace**（方案甲） | 微信"构建 npm"生态约束，保持独立 |
| 3 | **D 类本地克隆** | **维持独立，禁止 install，gitignore 其 node_modules** | 已验证主应用不引用其本地源码 |
| 4 | **国内镜像** | **根 `.npmrc` 固化 npmmirror** | 项目已用，杜绝回退官方源 |
| 5 | **目录语义** | **自研 workspace / 第三方只读分离** | 解决"看着乱"根因 |

> 以上为本方案终审结论，符合根目录/资源路径规范，利于维护，且**不修改任何源码、不影响现有功能**（仅改依赖解析位置与包管理配置，均可回滚）。

---

## 十、关联规范与后续

- 本方案与 `根目录规范总结-v1.1.md` 互补：根 `node_modules`（hoisted）合法，D 类 `node_modules` 必须 gitignore。
- D 类目录与 `vendors/` 的"只读参考"语义，应同步写入 `OK-资源路径规范-v1.0.md` 或独立章节。
- **国内镜像铁律**：所有 npm/pnpm 安装必须走 `registry.npmmirror.com`，由 `.codebuddy/rules/china-mirrors.mdc` 固化（后续新建）。
- 后续可进化：引入 pnpm + `workspace:` 协议做严格依赖隔离；D 类转 git submodule。
