# 模型渲染参数"画内浮窗控制"技术方案 v1.0

> **目标**：把 `/admin/templates/official` 里那个独立的「渲染配置 - Butterfly」5-Tab 弹窗，搬到 3D 模型画面的右上角，做成一个**常驻的画内浮窗（In-Viewer Overlay Control）**—— 一个透明按钮触发下拉/抽屉，参数调整实时同步到模型渲染。
>
> **参考图**：左/右上角的透明浮窗里堆叠了「拍摄过场 / 镜头大小 / 缩放比例 / 环绕点 / 添加物件」5 个透明按钮 + 滑杆/开关，点开能直接调，对应 5 组 Tab。

---

## 1. 背景与现状

### 1.1 痛点

| 维度 | 现状 | 改造后 |
|---|---|---|
| **触发位置** | 后台模板管理页 → 列表 → 编辑按钮 → 弹出独立 Modal | 直接在模型预览/详情页右上角 |
| **视觉关联** | Modal 遮挡主视图，调参时看不到 3D 实时反馈 | 浮窗与 3D 共存，所见即所得 |
| **操作路径** | 5+ 步：进后台 → 找模型 → 编辑 → 切 Tab → 改 → 保存 | 1 步：点右上浮窗 → 改 → 实时生效（可选落库） |
| **复用面** | 仅管理员能用 | 模板编辑、模型预览、官网后台、生成结果页 4 处通用 |

### 1.2 现有资产盘点

```
RenderConfig (types/render-config.ts)
├── camera      → fov, autoRotate, autoRotateSpeed, margin, autoCenter, position/target/zoom
├── orbit       → enabled, presetId, duration, speed, centerYOffset, modeParams
├── decorations → showParticles, particleSize, showPlatform, showLabels, labelCount, language
├── visual      → backgroundColor, showTitle, showStats
└── modelTransform → rotation, position, scale

RenderConfigEditor.tsx
├── 5 Tab: 相机/环绕/装饰/视觉/变换 (Tabs)
├── 每 Tab 内: Slider/Switch/Select/InputNumber + 高级 Collpase
├── 模式: 'global' | 'model' (继承/自定义状态)
└── 完全独立，与 viewer 解耦

toViewerProps(config)  ← 把 RenderConfig 映射到 Base3DViewerProps
UniversalGaussianCardV3 接收 props 实时渲染

ModelPreviewModal.tsx   ← 后台弹窗式预览（基于 V2）
```

> **结论**：RenderConfig 数据契约已完整；`RenderConfigEditor` 与 viewer 已经通过 `toViewerProps` 解耦，只需把 `Editor` 重新组织为「画内浮窗」形态即可，无需改 viewer 层。

---

## 2. 设计目标

### 2.1 必须达到（Must）

1. **画内浮窗**：3D 画面右上角常驻一个透明折叠按钮组，点击/悬停展开对应的参数面板。
2. **5 组对应**：浮窗内面板与现有 5 个 Tab 一一对应（相机/环绕/装饰/视觉/变换），参数命名/取值范围不变。
3. **实时生效**：参数调整 → `onChange` → 透传到 `UniversalGaussianCardV3` → 实时重渲染，无需保存。
4. **数据兼容**：调整后的配置仍能存回 `Model3D.metadata_json.renderConfig`，旧数据零迁移。
5. **可关闭**：浮窗可整体隐藏（不破坏 viewer 自带的 close 等交互）。

### 2.2 应该做到（Should）

1. **三种使用形态**：
   - `view-only`：仅显示当前生效值，不可改（用于公开预览）
   - `edit-live`：实时调整，不落库（用于详情页快速试调）
   - `edit-persist`：实时调整 + 「保存到模型」按钮触发落库（用于后台编辑）
2. **磨砂玻璃视觉**：与现有 Modal 的 `backdrop-filter: blur(14px)` 同款质感。
3. **响应式**：宽度 < 900px 时浮窗自动转底部抽屉，避免遮挡模型。
4. **键盘可达**：Esc 收起浮窗；每个 Tab 按钮可 Tab 聚焦；Enter 触发主按钮。

### 2.3 不做（Non-Goals）

- 不引入新的状态管理库（沿用现有 React state + useReducer）
- 不改 viewer 渲染管线（R3F / PlayCanvas / Three.js 内核不动）
- 不重写 RenderConfig 数据契约
- 不做协作光标/多人编辑

---

## 3. UI 设计

### 3.1 布局示意

```
┌──────────────────────────────────────────────────┐
│                                       ┌─────┐     │  ← 折叠态：右下角固定按钮
│                                       │ ⚙️  │     │     tooltip:「渲染参数」
│                                       └─────┘     │
│                                                   │
│              [ 3D 模型画面铺满 ]                   │
│                                                   │
│  ┌────────────────────────┐                      │
│  │ 📷 相机 (active)       │                      │  ← 展开态：从右上角向下滑出抽屉
│  │ FOV        ─●──── 50°  │                      │     width: 320px
│  │ 自动旋转    ●━━━ ON     │                      │     顶部 5 个 Tab 横向
│  │ 旋转速度    ──●── 1.0× │                      │
│  │ 相机距离    ─●─── 4.0× │                      │
│  │ 智能居中    ●━━━ ON     │                      │
│  │ ▸ 高级：精确镜头        │                      │
│  └────────────────────────┘                      │
│                                                   │
└──────────────────────────────────────────────────┘
```

### 3.2 折叠态 vs 展开态

| 状态 | 触发 | 视觉 |
|---|---|---|
| **折叠** | 默认 / 点击折叠按钮 | 右下 56×56 圆形按钮，半透明白底磨砂，单个 ⚙️ Setting 图标；hover 上浮 + 阴影加深 |
| **展开** | 点击 ⚙️ / 拖拽 / 双击 viewer | 右上抽屉，宽 320px × 高自适应(上限 70vh)，从顶部滑入，200ms ease-out |
| **Tab 切换** | 点击顶部 Tab | 内容区切换，160ms 横向滑动动画 |
| **关闭** | 点击右上 ✕ / Esc | 抽屉滑出回到折叠按钮 |

### 3.3 视觉 Token（与现有 Modal 一致）

```css
--overlay-bg: rgba(10, 12, 20, 0.55);
--overlay-border: rgba(255, 255, 255, 0.08);
--overlay-blur: blur(14px);
--overlay-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
--accent: #1677ff;            /* 与 Gallery / StreamModelCard 同款 */
--accent-glow: 0 0 0 1px rgba(22, 119, 255, 0.3), 0 4px 12px rgba(22, 119, 255, 0.25);
--tab-active: linear-gradient(135deg, rgba(22, 119, 255, 0.25), rgba(139, 92, 246, 0.2));
--radius-card: 14px;
--radius-btn: 10px;
--transition: 200ms ease-out;
```

---

## 4. 技术方案

### 4.1 组件层次

```
┌─────────────────────────────────────────────────────────┐
│ <RenderOverlay>  ← 新增顶层容器（画内浮窗根）            │
│  ├ props: value, onChange, mode, defaultExpanded, ...   │
│  │                                                     │
│  ├ <OverlayToggleButton>     ← 折叠态按钮              │
│  │   └ 仅 mode=='edit-*' 显示                            │
│  │                                                     │
│  ├ <OverlayDrawer>           ← 展开态抽屉                │
│  │   ├ <OverlayTabs>          ← 5 Tab 头部              │
│  │   │   items: ['相机','环绕','装饰','视觉','变换']     │
│  │   └ <OverlayPanel>         ← 各 Tab 内容（复用！)     │
│  │       ├ <CameraPanel>                                │
│  │       ├ <OrbitPanel>                                 │
│  │       ├ <DecorationPanel>                            │
│  │       ├ <VisualPanel>                                │
│  │       └ <TransformPanel>                             │
│  │                                                     │
│  └ <OverlayActions>          ← 底部操作栏（仅持久化模式）│
│      ├ "保存到此模型"                                    │
│      ├ "恢复全局"                                       │
│      └ "取消"                                           │
└─────────────────────────────────────────────────────────┘
```

> **关键决策**：**不重写 `RenderConfigEditor`**，而是把 `RenderConfigEditor` 改造成同时支持两种宿主（独立 Modal / 画内浮窗）。  
> 这样改动最小、风险最低，且原来后台编辑 Modal 行为不变（向下兼容）。

### 4.2 状态管理

```typescript
// === 组件本地状态（不进入全局 store） ===
interface OverlayState {
  expanded: boolean;             // 抽屉展开/折叠
  activeTab: 'camera'|'orbit'|'decoration'|'visual'|'transform';
  draftValue: RenderConfig;     // 编辑中草稿（与持久化解耦）
  isDirty: boolean;             // 草稿与持久值差异
}

// === useReducer 建议结构 ===
type OverlayAction =
  | { type: 'EXPAND' }
  | { type: 'COLLAPSE' }
  | { type: 'TOGGLE' }
  | { type: 'SET_TAB'; tab: OverlayState['activeTab'] }
  | { type: 'PATCH'; path: string[]; value: any }  // lodash.get/set 风格
  | { type: 'RESET'; value: RenderConfig }
  | { type: 'COMMIT' }                                // 草稿 → 持久化
  ;
```

**为什么独立草稿态**：实时调整是高频操作（拖滑杆），每帧写库开销大且会触发 `metadata_json` 整体 re-serialize；只在用户主动「保存」时才落库。

### 4.3 关键 Props 接口

```typescript
export interface RenderOverlayProps {
  /** 当前 RenderConfig（持久化值） */
  value: RenderConfig;

  /** 草稿变化回调（实时调参，节流 60fps 可选） */
  onLiveChange?: (config: RenderConfig) => void;

  /** 「保存」按钮回调（仅 edit-persist 模式使用） */
  onPersist?: (config: RenderConfig) => Promise<void> | void;

  /** 模式：'view-only' | 'edit-live' | 'edit-persist' */
  mode: 'view-only' | 'edit-live' | 'edit-persist';

  /** 是否默认展开（默认折叠，避免遮挡模型） */
  defaultExpanded?: boolean;

  /** 模型名称（用于面板标题：「Butterfly 的渲染参数」） */
  modelName?: string;

  /** 全局默认值（用于「恢复全局」按钮 + 继承状态显示） */
  globalDefaults?: RenderConfig | null;

  /** 编辑器初始 Tab */
  defaultTab?: OverlayState['activeTab'];

  /** 容器类名（用于嵌套在 Modal/卡片/全屏中） */
  className?: string;

  /** 容器样式（用于覆盖定位） */
  style?: React.CSSProperties;

  /** 屏幕宽度 < 900px 时自动转底部抽屉 */
  responsive?: boolean;
}
```

### 4.4 数据流向

```
┌──────────────┐  滑杆拖动   ┌──────────────┐  实时回调    ┌──────────────────┐
│ 用户拖动滑杆 │ ──────────→ │ OverlayState │ ───────────→ │ UniversalCardV3  │
└──────────────┘             │ (草稿)       │              │ (React props)    │
                             └──────────────┘              └──────────────────┘
                                    │                              │
                                    │ 「保存」按钮                   │
                                    ↓                              │
                             ┌──────────────┐  PATCH metadata_json │
                             │ onPersist    │ ──────────────→ 后端 API │
                             └──────────────┘                     │
                                                                   │
                                    ↑                              │
                                    │                              │
                             视图实时刷新 ←───── 3D 引擎重渲染 ←─────┘
```

### 4.5 集成点（4 个使用场景）

| 场景 | 宿主容器 | 模式 | 备注 |
|---|---|---|---|
| **A. 模板管理后台** `/admin/templates/official` | 替换 `RenderConfigEditor` 的 Modal 入口，浮窗挂在 V2/V3 viewer 容器内 | `edit-persist` | 完整保留「保存」按钮 |
| **B. 模型预览弹窗** `/admin/models` 点击「预览」 | 浮窗叠加在 `ModelPreviewModal` 的 viewer 容器内 | `edit-live` | 实时试调但不保存 |
| **C. 画廊详情** `/gallery` 点击模型详情 | 浮窗叠加在 `GalleryPage` 的弹框 viewer 内 | `view-only` | 用户可看不可改 |
| **D. 生成结果预览** `/admin/professional/generation` | 浮窗叠加在 `ModelPreview` 内 | `edit-persist` | 调好后落库 |

---

## 5. 实施步骤（分 4 阶段，每阶段独立可验收）

### Phase 1 — 浮窗容器与折叠态（1 天）

**目标**：基础浮窗外壳 + 折叠/展开动画。

```bash
src/web-frontend/src/admin/modules/template/components/
├── RenderConfigEditor.tsx        # 保留兼容
└── RenderOverlay/                # 新增目录
    ├── index.tsx                  # 顶层 RenderOverlay
    ├── OverlayToggleButton.tsx    # 折叠按钮
    ├── OverlayDrawer.tsx          # 抽屉壳
    ├── OverlayTabs.tsx            # 5 Tab 头
    ├── OverlayPanel.tsx           # 内容容器
    ├── OverlayActions.tsx         # 底部按钮组
    ├── types.ts                   # OverlayState, OverlayAction
    ├── reducer.ts                 # useReducer 逻辑
    ├── useOverlayDraft.ts         # 草稿/持久化分离 hook
    ├── utils.ts                   # patchByPath / diffConfig
    ├── constants.ts               # 5 Tab 配置 + 图标
    └── RenderOverlay.css
```

**验收**：
- 在空白页搭一个 viewer + `<RenderOverlay value={...} />`，折叠态/展开态/关闭按钮正常
- 抽屉滑入动画流畅（≤ 250ms）
- Esc 收起
- 宽度 < 900px 自动转底部抽屉

### Phase 2 — 5 Tab 内容组件（2 天）

**目标**：把 `RenderConfigEditor` 的 5 个 Tab 拆成独立 `<*Panel>` 组件，可被抽屉复用。

| Panel | 字段 | 控件 |
|---|---|---|
| `CameraPanel` | fov / autoRotate / autoRotateSpeed / margin / autoCenter / 精确 position/target/zoom | Slider / Switch / 高级 Collapse |
| `OrbitPanel` | enabled / presetId / duration / speed / centerYOffset / modeParams | Switch / Select / Slider |
| `DecorationPanel` | showParticles / particleSize / showPlatform / showLabels / labelCount / language | Switch / Slider / Select |
| `VisualPanel` | backgroundColor / showTitle / showStats | ColorPicker / Switch |
| `TransformPanel` | rotation / position / scale | 3×3 InputNumber 矩阵 |

**实施细节**：
- 直接从 `RenderConfigEditor.tsx` 的 `render*Tab` 函数中抽出，不重写逻辑
- 抽出后的 Panel 接受 `value: SubConfig` / `onChange: (patch: SubConfig) => void`
- 原 `RenderConfigEditor` 重构为「Modal 宿主 + 5 个 Panel」，确保兼容

**验收**：
- 5 个 Panel 各自独立单元测试（vitest）
- 拖滑杆时面板顶部实时显示当前值（如「FOV: 50°」）
- 「高级」Collapse 切换不影响其他字段

### Phase 3 — 实时联动 viewer（1 天）

**目标**：草稿变化 → 实时更新 viewer。

**关键实现**：
```tsx
function RenderOverlay({ value, onLiveChange, mode, ...rest }: RenderOverlayProps) {
  const [draft, dispatch] = useReducer(overlayReducer, value);
  
  // 草稿变更 → 实时回调
  useEffect(() => {
    onLiveChange?.(draft);
  }, [draft]); // 不节流：React 18 自动 batching，滑动滑杆 < 60fps 时合并 commit

  // 父组件 value 变化时（外部保存后）→ 同步草稿
  useEffect(() => {
    dispatch({ type: 'RESET', value });
  }, [value]);

  return (
    <OverlayDrawer activeTab={activeTab} onTabChange={...}>
      <CameraPanel
        value={draft.camera ?? {}}
        onChange={(patch) => dispatch({ type: 'PATCH', path: ['camera'], value: patch })}
      />
      ...
    </OverlayDrawer>
  );
}
```

**外部使用**：
```tsx
function ModelPreviewWithOverlay() {
  const [config, setConfig] = useState<RenderConfig>(mergeRenderConfig(model.renderConfig));
  const viewerProps = toViewerProps(config);  // 已存在的工具函数

  return (
    <div className="viewer-container" style={{ position: 'relative' }}>
      <UniversalGaussianCardV3 {...viewerProps} modelUrl={...} />
      <RenderOverlay
        value={config}
        mode="edit-live"
        onLiveChange={setConfig}  // 实时联动
        onPersist={async (cfg) => { await modelApi.updateRenderConfig(model.id, cfg); }}
      />
    </div>
  );
}
```

**验收**：
- 拖 FOV 滑杆，viewer 实时改变视角
- 切换「自动旋转」，viewer 立即开始/停止旋转
- 关闭抽屉后，viewer 仍保持最终调整值

### Phase 4 — 集成 4 个使用场景 + 落库（2 天）

| 场景 | 工作量 | 关键改动 |
|---|---|---|
| A. 模板管理 | 0.5 天 | 把 `OfficialTemplateManagement.tsx` 的「渲染配置 Modal」入口改成 viewer + RenderOverlay 双栏布局 |
| B. 模型预览 | 0.5 天 | `ModelPreviewModal.tsx` 加 RenderOverlay（edit-live） |
| C. 画廊详情 | 0.5 天 | `GalleryPage.tsx` 的 modal 内加 RenderOverlay（view-only） |
| D. 生成结果 | 0.5 天 | `ModelPreview.tsx`（生成页）加 RenderOverlay（edit-persist） |

**后端接口**（如已存在则复用）：
- `PATCH /api/v1/models/{id}` body: `{ metadata_json: { ...model, renderConfig: cfg } }`
- 或新建 `PUT /api/v1/models/{id}/render-config` body: `{ render_config: cfg }`（更专业，推荐）

---

## 6. 关键设计细节

### 6.1 浮窗与 viewer 的 z-index 隔离

```css
.viewer-container { position: relative; isolation: isolate; }
.viewer-container .three-canvas { z-index: 1; }   /* viewer */
.viewer-container .render-overlay { z-index: 10; } /* 浮窗永远在 viewer 之上 */
.viewer-container .close-btn { z-index: 20; }      /* 关闭按钮永远在最上 */
```

**重要**：浮窗**不能**拦截 viewer 的鼠标拖拽/滚轮事件。除非点击在浮窗自身，否则事件穿透到 viewer。

```css
.render-overlay-toggle { pointer-events: auto; }    /* 按钮可点 */
.render-overlay-drawer { pointer-events: auto; }    /* 抽屉内容可点 */
.render-overlay-drawer.is-collapsed { pointer-events: none; }
```

### 6.2 草稿 vs 持久化

- **拖动滑杆**：只更新本地 `draft`，不触发 `onPersist`
- **「保存到此模型」按钮**：触发 `onPersist(draft)`，成功后 `dispatch({type: 'RESET', value: draft})` 让草稿与持久值重新对齐
- **外部 reset**：父组件传新 `value`（如切换模型）时 `dispatch({type: 'RESET'})` 同步草稿
- **关闭抽屉未保存**：保留草稿在内存，下次打开仍展示；提供「放弃修改」按钮恢复到 `value`

### 6.3 实时回调节流

拖滑杆会触发高频 onChange（每像素）。三种策略：

| 策略 | 实现 | 适用 |
|---|---|---|
| **默认（不节流）** | React 18 自动 batching | 浏览器侧 60fps 完全无压力 |
| **可选节流** | `useThrottle(onLiveChange, 16)` | 担心 onChange 内做重操作 |
| **可选防抖** | `useDebounce(onLiveChange, 200)` | onChange 内做 HTTP 请求 |

**建议**：onLiveChange 默认不节流，交给 React 自动 batching；如需落库再单独接防抖。

### 6.4 5 Tab 图标 + 标签

```typescript
const OVERLAY_TABS = [
  { key: 'camera',     label: '相机', icon: 'CameraOutlined',      accent: '#1677ff' },
  { key: 'orbit',      label: '环绕', icon: 'RotateRightOutlined', accent: '#722ed1' },
  { key: 'decoration', label: '装饰', icon: 'BgColorsOutlined',    accent: '#13c2c2' },
  { key: 'visual',     label: '视觉', icon: 'EyeOutlined',         accent: '#52c41a' },
  { key: 'transform',  label: '变换', icon: 'ExpandOutlined',      accent: '#fa8c16' },
];
```

### 6.5 继承/自定义状态显示（仅 edit-persist 模式）

参考现有 `RenderConfigEditor` 的 `isInherited(global, local, key)` 逻辑：
- 字段值 === 全局默认值 → 灰色「继承」标签
- 字段值 !== 全局默认值 → 蓝色「自定义」标签
- 鼠标悬停显示「点击恢复全局」按钮

---

## 7. 风险评估与对策

| 风险 | 等级 | 对策 |
|---|---|---|
| viewer 重渲染性能（拖滑杆 60fps） | 中 | React 18 自动 batching + `useMemo` 包装 `toViewerProps` 输出；必要时给 viewer 套 `React.memo` |
| 浮窗遮挡模型 | 中 | 默认折叠态按钮（56×56 圆形）；展开态仅占右上 320×70vh；宽度 < 900px 转底部 |
| 5 Tab 字段名/默认值不一致 | 低 | 直接复用 `RenderConfig` 数据契约，不重新定义 |
| 旧数据迁移 | 低 | `mergeRenderConfig()` 已存在，未配置字段自动取 `DEFAULT_RENDER_CONFIG` |
| 关闭抽屉导致误改 | 低 | 草稿与持久化解耦，未保存前不写入；状态保留供下次打开 |
| 多浮窗叠加冲突 | 低 | 同一 viewer 只允许 1 个 RenderOverlay；用 React Context 防嵌套 |
| 后端接口缺失 | 中 | Phase 4 前确认 `PUT /api/v1/models/{id}/render-config` 接口存在或可复用 `PATCH` |

---

## 8. 验收清单

### 8.1 功能

- [ ] 折叠按钮 hover/active/disabled 三态视觉正确
- [ ] 抽屉展开 ≤ 250ms 完成，关闭 ≤ 200ms 完成
- [ ] 5 Tab 切换流畅，每 Tab 内容组件正确加载
- [ ] 拖 FOV 滑杆，viewer 实时变视角（60fps 无掉帧）
- [ ] 切换「自动旋转」，viewer 立即开始/停止
- [ ] 「保存到此模型」按钮触发 PATCH 接口，成功后状态清零
- [ ] 「恢复全局」按钮把当前 Tab 内所有字段还原到全局默认
- [ ] Esc 收起抽屉；点击 viewer 空白区不收起（避免误触）
- [ ] < 900px 自动转底部抽屉

### 8.2 视觉

- [ ] 与 `/admin/templates/official` 现有 Modal 风格一致（磨砂玻璃、14px 圆角、蓝紫渐变激活）
- [ ] 抽屉打开时，viewer 内模型清晰可见，未被遮挡
- [ ] 抽屉关闭后，折叠按钮不抢镜
- [ ] Tab 激活态高亮 + 阴影

### 8.3 性能

- [ ] 拖滑杆 60fps（Chrome Performance 录制）
- [ ] 抽屉展开/关闭不触发 viewer 重渲染（仅 React rerender < 16ms）
- [ ] 5 Tab 切换 < 100ms 完成

### 8.4 兼容性

- [ ] 数据格式向前兼容：旧 metadata_json 无 renderConfig 字段时正常显示默认
- [ ] `RenderConfigEditor.tsx` Modal 入口仍可用（向后兼容）
- [ ] 不引入新依赖

---

## 9. 后续迭代建议

1. **快捷键面板**：Cmd/Ctrl + K 唤起命令面板，直接搜字段（如「FOV」）
2. **预设方案**：管理员可保存「产品级/艺术级/建筑级」3 套预设，一键套用
3. **A/B 对比**：抽屉支持「对比模式」，左右滑杆同时拖拽对比渲染效果
4. **录制回放**：录制一段参数变化序列，自动循环播放（适用于展厅大屏）
5. **AI 辅助调参**：上传模型后，AI 自动推荐最优 FOV / 距离 / 旋转速度（已有 model_versions 配置可参考）

---

## 10. 文档落地

完成后请同步更新：

| 文件 | 改动 |
|---|---|
| `docs/04-开发文档/RenderOverlay技术方案-v1.0.md` | 本文档归档 |
| `src/web-frontend/src/admin/modules/template/components/RenderOverlay/README.md` | 组件使用说明 |
| `.codebuddy/rules/300-quality-assurance.mdc` | 新增「画内浮窗规则」条目 |
| `docs/04-开发文档/项目文件命名规范.md` | 新增 `RenderOverlay/` 子目录规范 |

---

**版本**: v1.0  
**日期**: 2026-07-30  
**预估工时**: 6 工作日（1+2+1+2）  
**优先级**: P1（增强体验类，可与 P0-8 并行）  
**依赖**: RenderConfig 数据契约、toViewerProps、UniversalGaussianCardV3 props 实时更新（均已存在）