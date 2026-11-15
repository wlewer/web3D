# 双机协作 Git 规范（web 高斯机 A ↔ 手机端机 B）

> 目标：两台电脑并行开发、互不覆盖、冲突可控。
> 生效：2026-09-01。适用范围：A 机（web 端 + 后台高斯技术）与 B 机（手机端 + 手机端后台字段/数据）协同。

## 1. 唯一集成基线
- 远端：`origin` = gitee `kk357924266/web3D`；`github` 仅作镜像，不要往它直接推业务。
- 集成分支：`dev`。所有改动最终汇入 `dev`。

## 2. 分支模型
- 日常：各自开 `feature/<主题>` 分支（A：`feature/web-gaussian`，B：`feature/mobile-end`），推远端后开 PR/MR 合入 `dev`。
- `dev` 视为受保护：不建议两人直接 `push dev`，合入走 PR（review 时解冲突最清晰）。
- B 机在需要"给 A 机立底座"时，可临时直接 `push dev`；A 机**绝不**直接 `push dev`。

## 3. 提交前铁律（防覆盖）
- **先拉后推**：`git fetch origin` → `git rebase origin/dev` → 解冲突 → `git push`。
- A 机是旧快照拷贝，**绝不能直接 push**：必须先 `rebase origin/dev` 把 B 的手机端提交接进来，否则会覆盖 B 的提交、制造分叉。
- 禁止 `git push --force origin dev`；仅对自己 feature 分支可用 `--force-with-lease`。

## 4. 冲突高发区与规避
| 区域 | 风险 | 约定 |
|---|---|---|
| `backend/app/models/model.py`、`schemas/model.py`、`api/v1/models.py` | A 加高斯字段、B 加手机端/标注/媒体字段 | 各加各的列、互不重排；字段名先对一遍；DB migration 保持单一 head（后合者 merge 对方的 revision） |
| `backend/static/supersplat-viewer26/` | B 删了"副本"文件 | A 基于最新 rebase，删除优先 |
| `src/splat-transform` `src/supersplat` `src/supersplat-viewer` | 子模块指针漂移 | 双方 `git submodule update --init` 对齐；勿各自漂移 |
| `mobile-apps/capacitor-app/android/*` | `cap sync` 重写 gradle 文件 | 同步后一致，一般无冲突 |

## 5. 机器相关文件（已写入 .gitignore）
- 已忽略：`android/local.properties`、`*.iml`、`captures/`、`android/.gradle/`。
- `android/app/build/`（含 169M 的 apk）已被 `build/` 忽略，切勿提交。
- 若 `local.properties` 已误跟踪：`git rm --cached mobile-apps/capacitor-app/android/local.properties`（仅移出索引，文件保留）。
- 3D 资产目录 `models/` 会误伤 Python 模型包，已加 `!backend/app/models/` 排除，新建的模型代码文件不会被静默忽略。

## 6. A 机旧快照特例
- 确认 `git remote -v` 指向同一个 gitee 仓库；不对则 `git remote set-url origin https://gitee.com/kk357924266/web3D.git`。
- 若 A 是纯文件拷贝（不带 `.git`）：先 `git clone` 原仓库，再把改动复制进去再提交，比硬拷 `.git` 干净、历史不混乱。

## 7. 解冲突命令
- `git mergetool` 或 IDE 三向合并；`rebase` 时逐 commit `git rebase --continue`。
- `model.py` 冲突：保留双方新增列，按模块/字母整理，**勿让一方整段覆盖另一方**。
- 始终在"已领先远端"的状态下才 push；落后远端时先 fetch + rebase。
