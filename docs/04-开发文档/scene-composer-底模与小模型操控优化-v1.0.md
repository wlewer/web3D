# Scene Composer 底模与小模型操控优化 v1.0

> 日期：2026-10-28
> 范围：只改 Scene Composer 编辑器操控层；不改 Spark/Three 渲染内核、前台展厅、模型库。
> 用户反馈：底模操控、小模型操控“不灵活”；并询问世界坐标系、环绕/飞行是否是 SuperSplat 原生技术。

---

## 1. 先澄清：哪些是 SuperSplat 原生，哪些不是

**世界/局部坐标系不是 SuperSplat 专属技术。**

当前实现：

| 能力 | 本项目实际技术 | SuperSplat 同类能力 |
|---|---|---|
| 变换 Gizmo | three.js `TransformControls` | PlayCanvas 自研 `TransformGizmo` |
| 世界/局部轴空间 | `TransformControls.space = 'world' \| 'local'` | Transform 面板里的 space 切换 |
| 环绕相机 | three.js `OrbitControls` | PlayCanvas orbit camera |
| 飞行相机 | three.js `FlyControls` + 编辑器自管 WASD | SuperSplat fly camera |
| 旋转中心 | `OrbitControls.target` | orbit pivot |

所以：

- **“世界/局部”是 Gizmo 的坐标轴空间**，不是相机模式；
- **“环绕/飞行”是相机模式**，不是坐标系；
- 当前编辑器两套相机模式都启用；
- 我们不是把 SuperSplat 代码搬过来，而是在现有 three.js 技术栈里实现等价的编辑语义。要获得 SuperSplat 的手感，需要补的是**交互策略**（pivot、环绕中心、平面手柄、精度反馈），不是换渲染内核。

---

## 2. 根因定位

### 2.1 底模为什么“不灵活”

1. 底模默认 `roomAsWorldAnchor = true`（世界基准锁定），这是防“误拖底模导致所有商品脱锚”的正确保护；
2. 但旧 UI 的解锁入口只在**选中底模后的 HUD**里，而选中底模本身又需要先进左栏；
3. 左栏底模卡没有锁状态，也没有“解锁调整”入口 → 用户实际感受是“底模根本不能动”；
4. 底模没有任何“选中即进入编辑”的快捷键或显性动作。

### 2.2 小模型为什么“不灵活”

1. `OrbitControls.target` 默认停在场景/默认机位目标；小模型远离场景中心时，用户一拖左键，镜头围着大厅转，模型从视野里甩走；
2. Gizmo 只保留了 XY/XZ 平面，**YZ 竖直平面被移除**；贴墙/竖向调整少一个直接手柄；
3. “聚焦”只有 `F` 快捷键和双击，HUD 没有可见按钮；
4. 列表选中商品虽然有自动飞行，但画布直接点选/点编号 pin 不会把环绕中心贴到商品；
5. 世界/局部标签只有“坐标系”三个字，容易被误解为相机模式。

---

## 3. 本轮改动

### 3.1 底模：常驻锁/解锁入口

`InstanceList.tsx` 底模卡操作区新增：

- 🔒 锁定态：显示锁图标，aria-label “解锁底模调整”；
- 🔓 解锁态：显示解锁图标，aria-label “锁定底模为世界基准”；
- 点击解锁：立即 `select(ROOM_SELECTION_ID, 'canvas')`，Gizmo 挂到地模，无需再绕一圈左栏；
- 点击锁定：立即卸载 Gizmo，防误拖漂移。

同时保留画布 HUD 的锁按钮作为第二入口。

**验收实测：**

```json
{
  "lockBefore": { "label": "解锁底模调整", "pref": true },
  "lockAfter":  { "label": "锁定底模为世界基准", "pref": false, "hud": true, "hudLock": "🔓 已解锁（点击锁定）" },
  "lockRestored": { "label": "解锁底模调整", "pref": true }
}
```

### 3.2 小模型：环绕中心贴到选中对象

新增 `editorPrefs.orbitSelected`（默认 `true`）：

- 选中商品/编号 pin 后，计算该实例世界中心；
- `OrbitControls.target` 和 camera position **同量平移**；
- 视觉上当前画面不跳，但后续左键旋转围绕该小模型，而不是围绕大厅原点；
- 设置 → 偏好可关闭“环绕选中对象”。

**关键实现：**

```ts
const delta = hit.center.clone().sub(oc.target);
oc.target.add(delta);
cam.position.add(delta);
oc.update();
```

同时抢占上一次相机动画令牌，避免“回到机位/聚焦”动画下一帧覆盖新 target。

**验收实测：**

```json
{
  "targetShift": [1.1207, 0.0737, -8.7488],
  "cameraShift": [1.1207, 0.0737, -8.7488]
}
```

target 与 camera 位移完全相等 → 画面保持，旋转中心已迁移到商品。

### 3.3 恢复 YZ 竖直平面手柄

`GIZMO_PLANE_KILL` 从 `['YZ','XYZE']` 改为 `['XYZE']`：

- 保留 XY（地面）/ XZ（正立面）/ **YZ（侧立面）** 三个平面；
- 移除万能旋转球 XYZE（与轴/平面命中区重叠、误触成本高）；
- 实例/面板/标注三套 TransformControls 同口径。

### 3.4 HUD 增加“聚焦”按钮

选中商品时 HUD 新增：

- `聚焦`：与 `F` 键同源，`focusInstance`；
- `贴地`：保留原贴面吸附；
- 两个按钮只在小模型时出现，底模下不显示。

### 3.5 标签语义修正

- “坐标系”改为 **“Gizmo 坐标系”**；
- 悬停解释：世界=场景全局轴 / 局部=物体自身轴；**环绕/飞行是相机模式，和这个坐标系无关**；
- 设置帮助补“环绕选中对象”说明。

---

## 4. 验证

| 项目 | 结果 |
|---|---|
| `tsc -b` | 0 错误 |
| scene-composer 单测 | 254 用例通过（操控改动未新增可单测纯函数，沿用现有回归） |
| 浏览器 | 底模锁定/解锁、HUD、飞行进/出、聚焦按钮、环绕中心位移全部验证 |
| 运行时异常 | 无；仅既有 AntD static `message` context 警告 |

**操控专项浏览器数据：**
`tests/data/composer-audit/manipulation-result.json`

关键结果：
- 底模锁定 → 解锁：`roomAsWorldAnchor` true → false，HUD 出现；
- 解锁 → 锁定：恢复 true；
- 飞行：`飞行` active → Esc → `环绕` active；
- 小模型 pin 选择：target/camera 同量平移；
- 聚焦按钮：存在。

---

## 5. 还剩的操控层工作

1. **多选/框选 + 批量变换**：需要独立 `selectedIds` + group pivot，不建议硬塞进单实例 Gizmo。
2. **屏幕空间 pivot 手柄**：drei PivotControls 思路，恒定像素大小，适合小模型。
3. **表面吸附拖动**：拖商品时贴桌面/墙面并法线对齐。
4. **轴心居中/设置原点**：已有双击表面设原点，可再加显式“居中轴心”按钮。
5. **右键对象菜单**：对准/复制/隐藏/删除/加标注。
6. **性能**：8M 高斯全量加载与帧率仍是独立议题。

---

## 6. 结论

本轮不是“换 SuperSplat 技术”，而是把现有 three.js 技术栈里**最影响操控体感的三件事**补齐：

- 底模从“隐藏的锁定”变成“左栏可见的锁/解锁”；
- 小模型从“围着大厅转”变成“围着所选对象转”；
- Gizmo 从两个平面恢复为三个平面，并给 HUD 增加可见“聚焦”。

这属于“当前代码设计基础上的操控层优化”，没有替换 TransformControls / OrbitControls / FlyControls，也没有引入 react-three-fiber。
