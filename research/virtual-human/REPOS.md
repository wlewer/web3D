# 虚拟人候选仓库清单（研究用）

> 只记录代码仓库与用途；**不拉权重、不提交大文件**。
> 许可证为“待核实/声称”，商用前必须读 LICENSE 原文。

## 已给官方地址

| 项目 | 地址 | 类型 | 许可 | 用途 | 备注 |
|:--|:--|:--|:--|:--|:--|
| LongCat-Video | https://github.com/meituan-longcat/LongCat-Video | 2D 视频/数字人 | MIT（报道，待核） | 音频→说话视频 | 权重在 HF；1.5 约 2×24GB |
| LongCat-Video-Avatar（权重） | https://huggingface.co/meituan-longcat/LongCat-Video-Avatar | 权重 | 待核 | 同上 | 不放入 Git |
| ComfyUI-LongCat-Avatar | https://github.com/PedroMarinhoDev/ComfyUI-LongCat-Avatar | 社区插件 | 待核 | 节点化试用 | 非官方 |
| 基座主页 | https://meituan-longcat.github.io/LongCat-Video/ | 文档 | — | 技术介绍 | — |
| Avatar 主页 | https://meigen-ai.github.io/LongCat-Video-Avatar/ | 文档 | — | 演示/论文 | — |
| 技术报告 | https://github.com/meituan-longcat/LongCat-Video/blob/main/longcatvideo_tech_report.pdf | 论文 | — | 架构细节 | — |

## 用户提供名称、地址待补（不要猜 URL）

| 项目 | 类别 | 用途 | 许可风险 |
|:--|:--|:--|:--|
| SOMA-X | 骨骼/肉体统一 | 统一 SMPL/SMPL-X/MHR 到 SOMA 骨架 | 待核 |
| Anny | 可微人体网格 | 104 骨骼、体型/表情参数、SOMA/SMPL-X 兼容 | 待核 |
| VitruvianGodot | 实时数字人 | Godot 角色（骨骼/衣物/FACS/头发），声称 CC0 | 以仓库 LICENSE 为准；需转 glTF 才能进当前舞台 |
| CMU-FBX | 动作库 | 2500+ 全身 FBX 动作 | 免费但需核对署名/再分发 |
| BONES-SEED | 动作库 | 142,220 条动作，SOMA/Unitree G1 | 待核 |
| StayStill | idle 动作 | 约 65 万帧待机动作 | 待核 |
| digital-human-expression-gesture-db | 口播微表情/手势 | 情绪/动作预设，驱动 InfiniteTalk/Wan2.2-Animate | 待核 |
| action3D | 视频→FBX | 动作捕捉/规范化/导出 | 待核 |
| 4DAnyone | 视频→4D | 单视频重建、可环视 4D；完整版约 43GB | 待核；商用前评审 |
| EmbodMocap | 视频→4D | 野外 4D 人体-场景重建 | 待核 |
| RGB MoCap | 视频→FBX/VMD | Windows 工具、Humanoid Retargeting | 待核 |

## 拉取方式

- 脚本：`scripts/fetch-research-repos.sh`（浅克隆、无 LFS、幂等跳过）。
- 目录：`research/virtual-human/repos/`（已在 `.gitignore` 忽略）。
- 当前环境 GitHub TLS 握手失败，脚本可能需在可访问网络下执行；失败不阻塞方案。
- 权重、FBX/动作数据集一律不进 Git；下载到受控目录并登记来源/许可证。
