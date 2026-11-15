# 机位获取的正确方法：必须用模型的 `camera_params`（含坐标系）

> 用户指正：**"调用模型必须把坐标系也获取，不然探针拿不到正确镜头的坐标；都是模型最正确的镜头位置。"**
> 本条已被实测验证，并推翻了我之前的做法。

---

## 一、之前的错误做法

我用资产的 `tree.bound`（**原始资产坐标系**）反推机位：

```
eye = center + (sin(yaw)·d, 0.45d, cos(yaw)·d),  d = radius × 1.6
```

结果：
- **baoxiang**：相机落进墙里 → 截图是"贴着墙/柱子的特写"（我截到的就是这种）；
- **euro-d25**：默认视角在房间外 → 截图是"方块状外壳 + 飞絮边缘"，看着像"渲染残缺"，其实是**机位错**；
- 对有 `modelTransform.rotation=[π,0,0]` 的模型（大佛寺、Branzino），**原始坐标与显示坐标差 180°**，
  按 bound 推的机位必然错得更多。

---

## 二、正确做法：直接用后台记录的 `camera_params`

模型库记录（`GET /api/v1/models/public?show_in_mobile=true`）里每个模型都带：

```json
// 核桃
"camera_params": {"position":[-0.0675,0.0199,0.9082],"angles":[-0.8745,-6.0297,0],"distance":0.938,"fov":75,"mode":"orbit"}

// 大佛寺（带坐标翻转）
"camera_params": {"position":[7.087,19.224,-89.775],"angles":[-13.628,176.040,0],"distance":82.399,"fov":75}
"metadata_json": {"renderConfig":{"modelTransform":{"rotation":[3.141592653589793,0,0], ...}}}
```

关键点：**`camera_params` 是"显示空间"的位姿**（前端在用户实际看到的画面里保存的），
所以它已经包含了坐标系/of 模型变换的影响 —— **直接使用，不要再叠加 modelTransform**。

两种 schema 都要兼容：

| schema | 换算 |
| --- | --- |
| `{position, angles[3], distance, fov}` | `forward = (-sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch))`，`target = position + forward × distance` |
| `{position, target, fov}` | 直接用 |

生成器：`scripts/gen-settings-from-model.mjs`（`--all` 批量，产物在 `public/viewer-settings/<名称>-model.json`）。

---

## 三、实测验证（视觉 + 数值）

| 模型 | 机位来源 | 覆盖 | 梯度 | 我看到的效果 |
| --- | --- | --- | --- | --- |
| 核桃（914 万高斯） | **camera_params** | 20.9% | 0.00685 | **完整核桃居中、壳纹与果仁细节清晰** ✅ |
| 大佛寺（含 `rotation=[π,0,0]`） | **camera_params** | 22.7% | 0.00814 | **宝塔竖直居中、檐角/台阶/树木清晰** ✅ |
| baoxiang（1.22M 全分辨率） | 我用 bound 推（dist=0.5） | 74.1% | 0.00788 | ❌ 相机穿进墙里，只见柱边与白布 |
| euro-d25 | 引擎默认（无 settings） | 20.2–26.4% | 0.0039–0.0043 | ❌ 从房间外看"方块外壳" |

> 这正是用户说的"**探针拿不到正确镜头坐标**"——不是渲染问题，是机位来源错了。

---

## 四、已固化的规范（后续所有对比都遵守）

1. **优先用 `camera_params`** 生成 settings（`gen-settings-from-model.mjs`）；
2. 只有当模型**没有** `camera_params` 时，才退回"按 bound 估算"，并在报告里标注"机位为估算"；
3. 报告任何覆盖率/画质数字时，**必须同时写明机位来源**（模型自带 / 估算 / 引擎默认），否则不可比；
4. 涉及 `modelTransform.rotation` 非零的模型，**禁止**用 bound 推机位。

---

## 五、影响到的历史结论

| 之前的结论 | 是否受影响 |
| --- | --- |
| 格式对比（LOD vs SOG vs PLY）的首帧/载荷 | **不受影响**（字节与时间不依赖机位） |
| 各案例"覆盖率"数字 | **受影响**：部分案例覆盖率偏低是机位问题，不代表渲染缺失 |
| "墙体飞絮/方块状"的视觉观感 | **是机位问题**，不是渲染缺陷 |
| 预算↔清晰度的画面差异（PSNR 36 dB） | 需用模型机位复测（远景/近景结论可能变化） |

下一步：用 `camera_params` 重跑全库基线与预算权衡，替换掉旧表中"估算机位"的数字。
