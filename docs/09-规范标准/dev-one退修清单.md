# dev-one 合并冲突退修清单（唯一入口）

> **★ 本文档是维护者→作者的合并冲突退修唯一入口。**
> 固定路径：`docs/09-规范标准/dev-one退修清单.md`（不带日期，每次退修**就地更新本文件**并在下方版本历史登记）。
> 作者收到维护者通知后，**永远只看这一份**；历史版本（如 dev-one退修清单-2026-11-24.md）仅为存档，不再更新。
>
> | 项 | 值 |
> |:--|:--|
> | 当前版本 | v1.1（自足版） |
> | 生成时间戳 | **2026-12-09 13:14 (GMT+8)** |
> | 生成提交 | `86b3e335` |
> | 对应试合并 | dev(`a6d20a1f`) ← origin/dev-one(`265d988e`)，7 文件冲突 |
> | 冲突清单快照 | `git diff --name-only --diff-filter=U`（见 §一/§二/§三） |
> | 维护者 | web3D 官方 dev 维护线 |
> | 修复责任人 | HONGYANG（dev-one） |
>
> ## 版本历史
>
> | 版本 | 时间戳 (GMT+8) | 内容 | 提交 |
> |:--|:--|:--|:--|
> | v1.0 | 2026-12-09 11:58 | 初版：7 冲突文件、3 定案 + 4 待修（13 块） | `95d762ab` |
> | v1.1 | 2026-12-09 13:14 | 自足版：方向对照表、train_cpu 18 差异区逐区解法、收尾步骤 | `86b3e335` |
>
> ---

# dev-one 合并冲突退修清单 v1.1（2026-12-09 13:14）

> 依据：《作者全栈协作与合并规范-v1.2》§4.2 ——「出现其他冲突先退回作者在 dev-one 解决，维护者不自行覆盖」。
> 背景：官方 `dev` 于 `04e40f41`（2026-12-08，+15538 行：4D 模块接入、3D 训练治理、35 菜单截图/中英预览）与 `dev-one` 各自演进，
> 维护者试合并 `dev ← origin/dev-one` 出现 **7 个冲突文件**。本清单经维护者逐块语义分析（difflib 全量比对，共 18 个差异区），**作者只看本文档即可完成解决**。

---

## 0. 作者操作步骤（从上到下）

```bash
git fetch origin
git checkout dev-one
git merge origin/dev          # 此刻出现冲突标记，按下文逐文件解决
```

### ★ 方向对照（重要，别改反）

作者在 dev-one 上合并时，冲突标记的方向与维护者试合并时**相反**：

| 冲突标记 | 实际内容 | 本清单称谓 |
|:--|:--|:--|
| `<<<<<<< HEAD` | **dev-one（作者）** | 「作者侧」 |
| `>>>>>>> origin/dev` | **dev（维护者）** | 「dev 侧」 |

清单只使用「作者侧 / dev 侧」称谓，不使用 HEAD/theirs 术语，照称谓选即可。

### 解决完之后

```bash
git add <解决的文件>            # 全部解决后
git commit                      # 默认 merge commit message 即可
# 完成门禁（见 §5），全绿后：
git push origin dev-one
# 然后通知维护者做正式合并
```

注意：merge 会把 dev 的 5 个提交带进来（4D 接入 `04e40f41`、截图/README `a1216457`~`95d762ab`），**这些是维护者交付，不要回退**。

---

## 一、维护者已定案的 3 个文件（作者照抄即可）

### 1. `backend/app/services/hardware_audit.py` → 取作者侧（HEAD）

- dev 侧 319 行是作者 486 行的**子集**（dev 前 30 非空行 30/30 命中作者侧）。
- 解法：`git checkout --ours backend/app/services/hardware_audit.py`

### 2. `docs/09-规范标准/作者全栈协作与合并规范-v1.2.md` → 语义合并（双方保留）

- 状态段冲突：**作者历史状态在前 + 维护者最新状态在后**拼接（维护者侧记录「`dev-one@b37ac65b` 已追上官方 dev、merge-tree 0 冲突」）。
- checklist 冲突：取**维护者侧**（状态更新）。
- ⚠️ 冲突区之外维护者新增的规则行**必须保留**（16 行）：
  「`DB-CHANGES.md` 必须**语义合并**：同时保留官方新增章节（如 §12 训练治理 70 行）和作者新增章节，禁止整文件取旧版」等。

### 3. `scripts/seed_hull.py` → 取 dev 侧（含 exclude，严格超集）

- dev 128 行；作者侧 125 行 = dev 版**去掉 exclude 后的差异**（作者侧唯一独有行是不带 `exclude` 参数的函数签名）。
- `exclude` 被 `train_cpu_from_import.py` 的 holdout 链路调用（`build_hull_points(..., exclude=val_name)`），**必须保留**。
- 解法：`git checkout --theirs scripts/seed_hull.py`（作者视角下 dev 是 theirs）。

---

## 二、`scripts/train_cpu_from_import.py`（18 个差异区完整解法）

双方功能**都必须保留**：dev 侧 = 溯源契约 + 训练节奏 + holdout 验证集排除；作者侧 = `--max-frames` 内存预算子采样 + sha256 指纹 + auto_masks + L1~L5 分层记录。

| 区 | 作者侧行号 | 解法 |
|:--:|:--|:--|
| 1 | 23- | **保留 dev 侧** import：`from provenance_contract import import_meta_provenance` + `from training_schedule import effective_densify_until`（含 try/except 双路径导入；两模块文件两边都有、无冲突） |
| 2 | 42-49 | **保留作者侧** `sha256_opt()` 容错指纹函数 |
| 3 | 183-184 | **保留作者侧** `--max-frames` 参数定义 |
| 4 | 187 | **保留 dev 侧** `densify_effective = effective_densify_until(args.densify_until, args.iters)`（放在 `args = ap.parse_args()` 之后） |
| 5 | 200-212 | **保留作者侧** 帧子采样实现（裁 `spec["images"]` 注册表、保首尾均匀抽样、`_frame_subsample` 记录） |
| 6 | 235-254 | **保留作者侧** `auto_masks` 段（掩码缺失时自动生成） |
| 7 | 261-267 | **取 dev 侧**逻辑：`return 3`（勿用作者的 `return 2`）；`val_name` 选择 + `holdout_pose` 提取三行——`holdout_pose` 被区 11 引用 |
| 8 | 365-367 | **保留作者侧** `seed_sha256` / `pose_sha256` 指纹行 |
| 9 | 369 | **保留 dev 侧** `"densify_until_effective": densify_effective,`（并入 script_args） |
| 10 | 402 | **保留 dev 侧** `"densify_until"` / `"densify_until_effective"` 两行记录 |
| 11 | 406 | **保留 dev 侧** `"holdout_image"` / `"holdout_pose"` / `"holdout_pose_sha256"` 三项（约 6 行） |
| 12 | 422-423 | **取作者侧**：`except Exception as _ge: print(f"[WARN] ...")`（有日志优于 dev 的静默 pass） |
| 13 | 427 | **取作者侧**：`import_meta = {}`（下游 `.get()` 需要 dict；dev 的 `None` 配合的是 `if import_meta:` 守卫，取 `{}` 两边都安全） |
| 14 | 433-456 | **两套溯源并存**：保留 dev 侧 `prov, complete, temporal = import_meta_provenance(import_meta)` 结构化调用（写 `meta["provenance"]/provenance_complete/temporal_sequence`），同时保留作者侧手工拼的字段（source/cams/fps/moments/duration_sec/resolution…）。**若两边写同一个 meta 键，以 dev 的 `import_meta_provenance` 结果为准**（结构化真源），作者字段作为补充键保留，溯源信息一条都不能丢 |
| 15~16 | 464-466 | **取作者侧**：orbit_capture_sessions 查询升级（`row_factory = sqlite3.Row` + 多查 `profile_id` 列） |
| 17 | 469-520 | **保留作者侧** `capture_session_id` / `capture_family_key` / `capture_profile_id` + profiles snapshot 查询段 |
| 18 | 522-615 | **取作者侧**：L1~L5 分层记录（M1）大段（约 150 行，「录制→导入→训练→结果→环境」参数归档）；其 `except Exception as _de: print WARN` 也取作者侧 |

---

## 三、另外 3 个冲突文件

### `backend/app/api/v1/experimental.py`（1 块，整文件级）

- 形态：dev 侧文件头 5 行 docstring vs 作者侧主体大段；自动合并区已含双方大部分改动。
- 解法：以**作者侧主体为准**，把 dev 侧头部 docstring 的审查要点合入文件头——
  「路径层级记忆注释：`parents[4]` 才是项目根 web3D/（parents[3] 会错指 backend/models）；uid 双前缀坑：`task_id=opensplat_751a5b05` → 必须先 `removeprefix('opensplat_')` 再 glob，否则搜 `_work_opensplat_opensplat_*` 找不到」。

### `backend/app/api/v1/generation.py`（1 块，整文件级）

- 形态：dev 侧头部 352 行 vs 作者侧主体。
- 解法：以**作者侧主体为准**（含 `_detect_gpu`、`real_train_blocking(poses_json)` 等新链路）；dev 侧头部注释要点合入。
- 解决后自查两边功能签名都在：`grep -n "REFINE_\|SSIM\|step_info" backend/app/api/v1/generation.py`。

### `src/web-frontend/src/admin/modules/opensplat/OpenSplatPage.tsx`（3 小块）

| 块 | 解法 |
|:--:|:--|
| 1 | 取 **dev 侧**：`const liveCams = Number(importInfo?.meta?.trainCams) \|\| 0;` |
| 2 | **两边都是 CPU 信息 UI**（dev 43 行 `os-runtime-row` 运行时区 vs 作者 3 行 `os-config-stat` CPU 线程统计）——合并成一个 CPU 信息区：保留 dev 的运行时行结构 + 作者的 `numThreads` 线程数值 |
| 3 | 取 **dev 侧**：训练中 `os-live-params` 区块（`训练中` Tag + device 大写 + live 参数） |

---

## 四、DB-CHANGES.md 特别提醒（不冲突但必须检查）

`DB-CHANGES.md` 会自动合并，但合并后必须语义检查（维护者清单规则）：

```bash
git diff origin/dev origin/dev-one -- DB-CHANGES.md   # 确认没删官方章节
grep -n "§12\|训练治理" DB-CHANGES.md                  # 官方 §12 训练治理（70 行）还在
```

---

## 五、完成门禁（规范 §7，全绿后才推送 dev-one）

```bash
cd src/web-frontend
npm run typecheck                    # 0 红线
npx vitest run src/admin/modules/hongyang/orbit-capture src/admin/modules/opensplat src/admin/modules/dev-knowledge
npm run build
```

```bash
# 后端
python -m py_compile backend/app/api/v1/experimental.py backend/app/api/v1/generation.py scripts/train_cpu_from_import.py scripts/seed_hull.py backend/app/services/hardware_audit.py
git merge-tree --write-tree origin/dev origin/dev-one   # 0 冲突 = 合并前置
```

- **功能验收**：录制 → 训练一键闭环（含 `--max-frames` 子采样、auto_masks、L1~L5 分层记录）+ dev 侧链路（`provenance_contract` / `effective_densify_until` / `holdout_image`）**同时可用**。
- 推送 `dev-one` 后通知维护者；维护者按规范 §4 做正式 merge 到 `dev` 并复验。

---

## 附加通知（2026-12-09 13:45 · 变更闸门拆分为独立菜单，涉及 DevKnowledgePage.tsx）

按《规范 v1.2》§5「维护者需要改作者文件时提 patch，由作者合入」执行，**请作者在 dev-one 合并 dev 时按本节合并**：

1. `src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx`（作者维护文件，维护者动了它，逐项列明）：
   - 删除 `viewMode==='gate'` 提前 return 分支与 gate 视图内 Radio.Group（闸门不再借宿本页）
   - 删除主 Segmented 的 `{ value:'gate', label:'变更闸门' }` 项与 onChange 的 gate 分支
   - 删除 `switchView` 函数与 `import { ChangeGatePanel }`
   - 新增：旧 `?view=gate` 深链 useEffect 重定向到 `/admin/change-gate`
   - **经验闭环/模型履历的全部逻辑未动**
2. `ChangeGatePanel.tsx` 由维护者 `git mv` 至新模块 `src/web-frontend/src/admin/modules/change-gate/`（import 改指 `../dev-knowledge/api|types` 真源）
3. 新增 `change-gate/ChangeGatePage.tsx`（独立壳页）+ registry 路由 + 菜单 seed（`seed_change_gate_menu.py`，幂等）

**动机**：变更闸门数据真源（.change-gate/ + CLI）属维护者工作流，拆分后 `DevKnowledgePage.tsx` 归作者、
`ChangeGatePage/Panel.tsx` 归维护者，消除该文件的双向共改冲突热区；同时解决「点击页签整条页签栏变形」的体验问题。

### 附加（2026-12-09 19:35 · 变更闸门菜单数据接线说明）

菜单是**数据不入 Git**（规范 §6.1）——你合并 dev 后本地 `web3d.db` 不会自动有「变更闸门」菜单。
已把 `seed_change_gate_menu.py` 接入后端启动清单（`main.py:1012`），**合并后重启后端一次即自动落库**，无需手动跑。
若想立即看菜单不等重启：`cd backend && ../.venv312/Scripts/python.exe database/migrations/seed_change_gate_menu.py`。

### 附加（2026-12-09 19:50 · 表结构快照同步指引）

菜单之外你的库可能还缺 dev 侧新增的表/列（4D、训练治理等）。同步方式：

```bash
cd backend
python database/migrations/apply_schema_additive.py --db web3d.db   # 你的库路径
```

- 幂等加法：缺表建表（85 张）/ 缺列补列 / 执行前自动备份到 backups/ / integrity_check
- 一手表结构真源：`backend/database/migrations/schema_snapshot.sql`（随 dev 代码同步更新）
- 详细机制见《作者全栈协作与合并规范-v1.2》§6.0

### 附加（2026-12-09 21:00 · 数据库备份收编进定时任务管控）

`db_backup.py`（每日 9/21 点在线备份、保留 7 天）原跑在独立 daemon 线程，后台不可见不可控。
已收编：ops 定时任务 `db_backup`（cron `0 9,21 * * *`，后台任务管理可见可控可手动执行）；
main.py 启动改为「超 12h 补偿一次」——daemon 不再启动避免双跑。备份后自动清 7 天过期。
你合并 dev 重启后端后即生效。
