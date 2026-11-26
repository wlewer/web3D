# 动作库选型与许可决策（V1）

> 目标：给舞台演员提供可商用的动作 clip；**未确认许可的一律只做研究，不进训练素材交付**。
> 当前本机无 Blender、无外部动作资产；本文与转换脚本先落契约，实跑需 Blender + 合法资产。

## 1. 优先级（从低风险到高风险）

| 优先级 | 来源 | 格式 | 许可结论 | 用法 |
|:--:|:--|:--|:--|:--|
| P0 | 模型自带动画（Xbot/Fox 等 glTF） | glTF | 以资产 LICENSE 为准（Xbot/Fox 为 three.js 示例，CC0/相应许可） | 已用于 Dance/Walking/Wave/Idle 验证 |
| P1 | VRM Animation（.vrma）/ glTF 动作包 | glTF/VRMA | 逐包核对 | 优先，无需转换 |
| P2 | CMU-FBX | FBX | 数据集公开，**署名/再分发条款待核对原文** | 研究/内部验证 |
| P2 | Mixamo | FBX | Adobe 条款；账号与再分发受限 | 内部验证，不转售资产 |
| P3 | BONES-SEED / StayStill / action3D / RGB MoCap / expression-gesture-db | 多格式 | **未核实** | 只做研究，不交付 |
| 禁止默认 | SMPL / SMPL-X / AMASS | 参数/动捕 | 非商用许可 | 未经商业授权不得用于交付 |

## 1.1 glTF-native 验收（P0，已落地）

- 工具：`scripts/inspect-rigged-glb.py <model.glb>`（纯 Python，校验 skins≥1、animations≥1，列出 clip 名/时长）。
- 正例：three.js `RobotExpressive.glb` → meshes=14 skins=2 animations=14，Dance 3.333s / Walking 0.958s …，OK。
- 负例：`hunyuan-01.glb`（无 skin/animation）→ FAIL，退出码 1。
- 结论：**外部动作优先用带 clip 的 GLB/VRMA，不依赖 Blender**；FBX/BVH 才需要转换旁路。

## 2. 工程决策

1. **优先 glTF/VRMA**：现有渲染器直接吃 glTF clip，避免转换风险。
2. FBX/BVH 仅在拿到明确许可后，用 Blender headless 转 glTF：
   - 脚本：`scripts/blender-motion-to-glb.py`；
   - 一次一个源文件 → 一个 GLB（保留全部 Action/clip 名与时长）；
   - 转换后必须记录：源文件、许可、转换命令、clip 名/时长。
3. 演员侧：clip 名必须与 glTF 内 `animations[].name` 一致；找不到时回退第一段（现有行为）。
4. 交付包必须写 `metadata.actors[]`（已实现），训练侧可复现每个演员的动作。

## 3. 验收（vh-lib / vh-convert）

- vh-lib：至少 3 个动作来源有“许可结论 + 来源 URL + 是否可商用”记录；无结论的标红。
- vh-convert：3 个 FBX/BVH 转出 GLB，clip 名/时长/帧率与源一致；转换日志入库。
- 未满足前，`vh-lib` / `vh-convert` 不标绿。

## 4. 当前限制

- 本机未安装 Blender，转换脚本未实跑；
- GitHub TLS 握手失败，外部资产/许可原文暂无法自动拉取；
- 因此 V1 目前只完成“自带 clip + 逐演员动作 + T1 样片”，外部动作库仍为待办。
