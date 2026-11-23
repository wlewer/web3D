// 仪表盘「工作/验收计划」共享数据源
// 待办事项与日历共用同一份计划；红=重要/阻塞，黄=修复/进行中，绿=完成/验收通过。
import { useCallback, useEffect, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';

export type PlanStatus = 'red' | 'yellow' | 'green';
export type PlanKind = 'plan' | 'personal';

export interface PlanTask {
  id: string;
  title: string;
  phase: string;
  /** YYYY-MM-DD */
  date: string;
  status: PlanStatus;
  gate?: string;
  detail: string;
  acceptance: string;
  kind: PlanKind;
  createdAt: number;
  updatedAt: number;
}

export const STATUS_META: Record<PlanStatus, { label: string; color: string; dot: string; order: number }> = {
  red: { label: '重要', color: 'red', dot: '#ff4d4f', order: 0 },
  yellow: { label: '修复', color: 'gold', dot: '#faad14', order: 1 },
  green: { label: '完成', color: 'green', dot: '#52c41a', order: 2 },
};

const STORE_KEY = 'admin_work_plan_v1';
const STORE_VERSION_KEY = 'admin_work_plan_version';
/** 内置计划有新增任务时 +1：旧本地计划会按 id 补齐缺失项，用户改过的任务不受影响 */
const STORE_VERSION = 20;
const LEGACY_TODO_KEY = 'admin_work_todos_v1';

/** 订阅者：TodoCard 与 CalendarCard 各自实例，写入后同步刷新 */
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function subscribePlan(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function iso(d: Dayjs): string {
  return d.format('YYYY-MM-DD');
}

function addWorkdays(base: Dayjs, n: number): Dayjs {
  let d = base.startOf('day');
  let left = n;
  while (left > 0) {
    d = d.add(1, 'day');
    if (d.day() !== 0 && d.day() !== 6) left -= 1;
  }
  return d;
}

function nextWorkday(base: Dayjs): Dayjs {
  let d = base.startOf('day').add(1, 'day');
  while (d.day() === 0 || d.day() === 6) d = d.add(1, 'day');
  return d;
}

function mk(
  id: string, title: string, phase: string, date: Dayjs, status: PlanStatus,
  gate: string, detail: string, acceptance: string,
): PlanTask {
  const now = Date.now();
  return {
    id, title, phase, date: iso(date), status, gate, detail, acceptance,
    kind: 'plan', createdAt: now, updatedAt: now,
  };
}

/**
 * 数字舞台路线计划（工作日排期）。
 * 原则：任务按 G0 → P1a → P1b → P2 → P3 → P4 顺序；每个阶段末都有 Gate 任务。
 * 不承诺精确工期，只作为项目节奏与验收提醒；真实进度以状态更新为准。
 */
export function buildStagePlan(base: Dayjs): PlanTask[] {
  const start = nextWorkday(base);
  const d = (n: number) => addWorkdays(start, n);
  return [
    mk('plan-doc', '路线图 + 阶段门禁手册入册', 'G0 契约', base.startOf('day'), 'green', 'G0',
      '已提交 DIGITAL-STAGE-ROADMAP / ACCEPTANCE，作为后续开发基线。', '文档入册并推送 dev-one',),
    mk('g0-types', 'SceneDataShape.stage + SceneInstance.stageActor', 'G0 契约', d(0), 'green', 'G0',
      '扩展前端类型与归一化；演员不另建 actors[]，后端随 scene_instances.data 落库。', '旧场景回读 0 报错；类型/归一化单测通过；无新表/迁移',),
    mk('g0-import', 'createInstance 演员导入与贴地朝向', 'G0 契约', d(0), 'green', 'G0',
      'AI 生成/模型库产物通过 createInstance 入舞台，补齐 fit/hotspot/notes/info。', '生成→实例→贴地截图；保存/刷新不丢',),
    mk('g0-tests', '场景保存/回读/兼容性测试', 'G0 契约', d(1), 'green', 'G0',
      '旧场景无 stage 可打开；新 stage 保存/回读一致。', '前后端联调；旧场景回归 0 报错',),
    mk('g0-backend', 'G0 后端契约/零迁移确认', 'G0 契约', d(1), 'green', 'G0',
      '确认 scenes.data / scene_instances.data 可承载 stage 与 stageActor；不新增表/接口。', 'git diff 无新表；DB-CHANGES 标注未实施；旧接口回归',),
    mk('g0-gate', 'G0 Gate Report 签核', 'G0 契约', d(2), 'yellow', 'G0',
      '产品/前端/后端/QA 按 ACCEPTANCE 手册签核。', 'Gate Report + tsc + 单测 + 回读证据归档',),

    mk('p1a-ui', '舞台环境/演员槽 UI', 'P1a 单演员', d(3), 'green', 'G1a',
      '复用 Scene Composer：环境、灯光、演员槽；P1a 不做多演员。', '1 演员 + 训练背景保存/刷新恢复',),
    mk('p1a-ai', 'AI 图片→3D 入舞台', 'P1a 单演员', d(3), 'green', 'G1a',
      '复用现有 Generation 接口；生成成功后注册模型并添加实例。', '生成→演员→贴地；失败有可读错误',),
    mk('p1a-skeletal', '骨骼演员入舞台（T1 前置）', 'P1a 单演员', d(4), 'green', 'G1a',
      'T1 要求非程序化动态；当前场景模型库没有带 clip 的演员，本轮 T1 只能靠外部 URL 验证。', '舞台实例→交接→24 机位/480 帧/1080p/T1/QC100%',),
    mk('p1a-capture', '单演员 4D 480 帧/T1', 'P1a 单演员', d(4), 'green', 'G1a',
      '复用单模型 CaptureViewport，产出 24 机位/4 层/1080p/2s 包。', '480 帧；QC 100%；T1；耗时 ≤5 分钟',),
    mk('p1a-gate', 'G1a Gate Report 签核', 'P1a 单演员', d(5), 'yellow', 'G1a',
      '冻结单演员路径，未过门禁不得动 StageCaptureAdapter。', 'ZIP/metadata/QC/截图/探针 + 三方签核',),

    mk('p1b-adapter', 'StageCaptureAdapter 骨架', 'P1b 多演员', d(7), 'green', 'G1b',
      '读取整个 SceneDocument.instances；复用相机/时间轴/质检/ZIP，不复用 CaptureViewport 单模型逻辑。', '2 演员同场出帧；4D 包契约不变',),
    mk('p1b-perf', '多演员渲染/遮挡/性能', 'P1b 多演员', d(8), 'green', 'G1b',
      '舞台 Root 支持多实例；记录峰值内存、掉帧与遮挡。', '3 演员 480 帧；无 OOM；耗时 ≤8 分钟或明确降级',),
    mk('p1b-stage', '最小 studio 地面/灯光组', 'P1b 多演员', d(9), 'green', 'G1b',
      '新增舞台环境 preset；与训练背景/灯光一致，避免展示灯光漂移。', '地面/灯光切换不污染训练；截图归档',),
    mk('p1b-gate', 'G1b Gate Report 签核', 'P1b 多演员', d(10), 'yellow', 'G1b',
      '多演员路径稳定后才进入视频角色阶段。', '2/3 演员样例 + 回滚样本 + Gate Report',),

    mk('p2-jobs', 'avatar_jobs/任务队列/存储', 'P2 视频角色', d(12), 'yellow', 'G2',
      '新增任务表/队列/对象存储；状态机 queued→running→succeeded/failed/cancelled。', '任务可查询/取消/重试；租户隔离',),
    mk('p2-legal', '许可证/隐私评审', 'P2 视频角色', d(12), 'red', 'G2',
      'SMPL-X、avatar/TRELLIS 依赖逐项核对商用条款；真实视频按用户隔离、可删除。', '许可证结论入档；隐私/删除审计通过',),
    mk('p2-gpu', 'GPU Worker 与成本看板', 'P2 视频角色', d(13), 'red', 'G2',
      '本机 4GB 不足；接入云/专用 GPU；记录 GPU 分钟与费用。', '单任务成本可见；失败码可解释',),
    mk('p2-avatar', '单视频→可动 avatar', 'P2 视频角色', d(14), 'red', 'G2',
      '掩码/SMPL-X/avatar 训练与导出；许可证先审后接。', '10–30s 视频→可动角色；3 人评审 ≥3/5',),
    mk('p2-stage', 'avatar 入舞台 + T1 包', 'P2 视频角色', d(15), 'red', 'G2',
      '可动角色进入 P1b 舞台，产出 24 机位 2s T1。', 'T1 包 + 质量评审 + 成本记录',),
    mk('p2-gate', 'G2 Gate Report 签核', 'P2 视频角色', d(16), 'red', 'G2',
      '质量/合规/成本三项任一不达不得进入真棚。', 'Gate Report + 许可证结论 + 3 人评审',),

    mk('p3-hardware', '多机位硬件/同步方案评审', 'P3 真棚', d(17), 'red', 'G3',
      '确认 12–24 机位、同步、标定与存储方案；没有硬件不启动重建。', '硬件/同步/标定方案评审；预算与负责人明确',),
    mk('p3-ingest', '多机位导入/标定', 'P3 真棚', d(18), 'red', 'G3',
      '12–24 机位视频、COLMAP/标定、同步校验。', '同步 ≤1 帧；标定误差记录并达阈值',),
    mk('p3-recon', '4D 重建接入', 'P3 真棚', d(19), 'red', 'G3',
      'EasyVolcap/4DGS 路线先做 2–5s 短片段。', '1080p+；T1/T2 包；失败可回滚',),
    mk('p3-long', '长序列/性能/存储', 'P3 真棚', d(20), 'red', 'G3',
      '长视频存储、断点、重试与成本上限。', '长任务可取消/断点；原始素材保留策略',),
    mk('p3-gate', 'G3 Gate Report 签核', 'P3 真棚', d(21), 'red', 'G3',
      '标定/同步/成本不达标不规模化。', '标定/同步/重建报告 + Gate Report',),

    mk('p4-ops', '任务/成本/失败码可观测', 'P4 自动调优', d(22), 'red', 'G4',
      '任务表、成本账本、失败码与报警；没有可观测就不做自动建议。', '任务/成本/失败码看板可用；告警阈值明确',),
    mk('p4-taxonomy', '作品缺陷分类', 'P4 自动调优', d(23), 'red', 'G4',
      '边缘漂浮/纹理糊/空洞/重影/底部缺失等缺陷标签。', '覆盖 ≥5 类；人工复核一致率 ≥80%',),
    mk('p4-advice', '素材参数建议/回写', 'P4 自动调优', d(24), 'red', 'G4',
      '缺陷→素材参数建议；不自动覆盖用户锁定参数。', '建议可接受/拒绝；可回滚',),
    mk('p4-compare', '两轮迭代对比', 'P4 自动调优', d(25), 'red', 'G4',
      '同一模型两轮训练，比较缺陷率与素材变化。', '目标缺陷下降 ≥30% 或证明不可归因',),
    mk('p4-gate', 'G4 Gate Report 签核', 'P4 自动调优', d(26), 'red', 'G4',
      '只有闭环有效才进入持续优化。', '两轮报告 + 建议台账 + Gate Report',),

    // 独立功能：虚拟人 · 动作库 · 4D 闭环（不占 G0–G4 阶段门槛）
    mk('vh-plan', '虚拟人技术路线与候选清单', '虚拟演员 · 动作驱动', d(0), 'green', 'V0',
      'LongCat=2D 视频非骨骼；优先 rigged humanoid+动作库走现有 T1；GPU 云端另立 V2/V3。见 research/virtual-human/TECH-PLAN.md。', '方案与候选清单入册；许可风险明列'),
    mk('vh-lib', '动作库选型与许可审查', '虚拟演员 · 动作驱动', d(0), 'red', 'V1',
      'CMU-FBX/BONES-SEED/StayStill/口播手势库；先许可后引入，禁止默认使用非商用资产。', '≥3 个库许可结论；可商用清单'),
    mk('vh-rig', '统一人体骨骼与肉体规范', '虚拟演员 · 动作驱动', d(1), 'green', 'V1',
      'SOMA-X/Anny/VRM/glTF 统一骨骼命名、尺度、朝向；入舞台前显式校正。', '1 个人形 GLB 入舞台：尺度/朝向/贴地正确'),
    mk('vh-clip', '每演员动作 clip 与时间偏移', '虚拟演员 · 动作驱动', d(1), 'green', 'V1',
      '当前渲染器每演员只播第一段 clip；需支持 clip/startSec/speed。', '3 演员各播不同动作；帧差异可证'),
    mk('vh-convert', 'BVH/FBX→glTF 转换管线', '虚拟演员 · 动作驱动', d(2), 'yellow', 'V1',
      'Blender headless 批量转换，保留 clip 名/时长/帧率。', '3 个动作转换后 clip 元数据正确'),
    mk('vh-accept', '动作库驱动 4D T1 包', '虚拟演员 · 动作驱动', d(3), 'green', 'V1',
      '复用现有 24 机位 480 帧管线，验证动作差异与 T1。', '1–3 演员×2–3 动作：1080p/T1/QC100'),
    mk('vh-longcat', 'LongCat 云 Worker（2D）', '数字人视频/4D重建（研究）', d(4), 'red', 'V2',
      '照片+音频→2D 说话视频；≥24GB GPU；接 stage_jobs kind=avatar_video。', '10s 音频→可播视频；成本/失败码可见；不冒充 4D'),
    mk('vh-4d', '视频→4D 重建接入', '数字人视频/4D重建（研究）', d(6), 'red', 'V3',
      '4DAnyone/EmbodMocap/GaussianAvatar；43GB 级显存，先 2–5s。', '多视角一致；T1/T2；GPU 成本记录'),
    mk('vh-gate', '虚拟人闭环评审', '虚拟演员 · 动作驱动', d(8), 'red', 'V1',
      '方案/许可/样片/成本四项齐全才进入规模化。', '文档 + T1 样片 + 许可结论 + 三方评审',),
  ];
}

function sanitize(raw: unknown): PlanTask[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is PlanTask => !!x && typeof x === 'object'
    && typeof (x as PlanTask).id === 'string'
    && typeof (x as PlanTask).title === 'string'
    && typeof (x as PlanTask).date === 'string'
    && ['red', 'yellow', 'green'].includes((x as PlanTask).status));
}

function loadLegacyTodos(): PlanTask[] {
  try {
    const arr = JSON.parse(localStorage.getItem(LEGACY_TODO_KEY) || '[]') as Array<Record<string, unknown>>;
    const today = dayjs().format('YYYY-MM-DD');
    const now = Date.now();
    return (Array.isArray(arr) ? arr : []).filter((x) => x && typeof x.text === 'string').map((x, i) => ({
      id: `legacy-${String(x.id || i)}`,
      title: String(x.text || ''),
      phase: '日常',
      date: today,
      status: (x.done ? 'green' : 'red') as PlanStatus,
      detail: '从旧待办迁移；可在抽屉补充阶段/验收。',
      acceptance: '—',
      kind: 'personal' as PlanKind,
      createdAt: Number(x.at) || now,
      updatedAt: now,
    }));
  } catch {
    return [];
  }
}

export function mergeBuiltInTasks(stored: PlanTask[], seeds: PlanTask[]): PlanTask[] {
  const seedById = new Map(seeds.map((t) => [t.id, t]));
  const have = new Set(stored.map((t) => t.id));
  let changed = false;
  const synced = stored.map((t) => {
    const seed = seedById.get(t.id);
    // updatedAt !== createdAt 说明用户编辑/改过，必须保留；只同步从未动过的内置项
    if (!seed || t.updatedAt !== t.createdAt) return t;
    if (t.status === seed.status && t.phase === seed.phase) return t;
    changed = true;
    return { ...t, status: seed.status, phase: seed.phase };
  });
  const missing = seeds.filter((t) => !have.has(t.id));
  if (!missing.length) return changed ? synced : stored;
  return [...synced, ...missing];
}

export function loadPlanTasks(): PlanTask[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw !== null) {
      const parsed = sanitize(JSON.parse(raw));
      if (parsed.length || raw === '[]') {
        const version = Number(localStorage.getItem(STORE_VERSION_KEY) || 1);
        if (version >= STORE_VERSION || raw === '[]') return parsed;
        // 只补内置任务，不覆盖用户对已有任务的编辑/状态
        const merged = mergeBuiltInTasks(parsed, buildStagePlan(dayjs()));
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify(merged));
          localStorage.setItem(STORE_VERSION_KEY, String(STORE_VERSION));
        } catch { /* noop */ }
        return merged;
      }
    }
    const seeded = [...buildStagePlan(dayjs()), ...loadLegacyTodos()];
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(seeded));
      localStorage.setItem(STORE_VERSION_KEY, String(STORE_VERSION));
    } catch { /* noop */ }
    return seeded;
  } catch {
    return buildStagePlan(dayjs());
  }
}

export function savePlanTasks(tasks: PlanTask[]): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(tasks)); } catch { /* noop */ }
  emit();
}

export function sortPlanTasks(tasks: PlanTask[]): PlanTask[] {
  return [...tasks].sort((a, b) => (STATUS_META[a.status].order - STATUS_META[b.status].order)
    || a.date.localeCompare(b.date)
    || a.title.localeCompare(b.title));
}

export function planCounts(tasks: PlanTask[]): Record<PlanStatus, number> {
  return tasks.reduce((acc, t) => { acc[t.status] += 1; return acc; }, { red: 0, yellow: 0, green: 0 });
}

export const PHASE_ORDER = ['G0 契约', 'P1a 单演员', 'P1b 多演员', 'P2 视频角色', 'P3 真棚', 'P4 自动调优'] as const;

export interface PhaseProgress {
  phase: string;
  status: PlanStatus;
  total: number;
  done: number;
}

export function phaseProgress(tasks: PlanTask[]): PhaseProgress[] {
  const plan = tasks.filter((t) => t.kind === 'plan');
  const out: PhaseProgress[] = [];
  for (const phase of PHASE_ORDER) {
    const own = plan.filter((t) => t.phase === phase);
    if (!own.length) continue;
    const done = own.filter((t) => t.status === 'green').length;
    const status: PlanStatus = done === own.length ? 'green'
      : own.some((t) => t.status === 'green' || t.status === 'yellow') ? 'yellow' : 'red';
    out.push({ phase, status, total: own.length, done });
  }
  return out;
}

export function currentPhase(tasks: PlanTask[]): PhaseProgress | null {
  const plan = tasks.filter((t) => t.kind === 'plan');
  const phases = phaseProgress(tasks);
  // 条件通过（Owner 单签的黄色 Gate）允许进入下一阶段；红 Gate 不放行
  const cleared = (p: PhaseProgress): boolean => {
    const own = plan.filter((t) => t.phase === p.phase);
    const gate = own.find((t) => /Gate Report/.test(t.title));
    const nonGateGreen = own.filter((t) => t !== gate).every((t) => t.status === 'green');
    return nonGateGreen && (!gate || gate.status !== 'red');
  };
  return phases.find((p) => !cleared(p)) ?? phases[phases.length - 1] ?? null;
}

export function gateProgress(tasks: PlanTask[]): { done: number; total: number } {
  const gates = tasks.filter((t) => t.kind === 'plan' && /Gate Report/.test(t.title));
  return { done: gates.filter((t) => t.status === 'green').length, total: gates.length };
}

export function usePlanTasks() {
  const [tasks, setTasks] = useState<PlanTask[]>(loadPlanTasks);
  useEffect(() => subscribePlan(() => setTasks(loadPlanTasks())), []);
  const update = useCallback((id: string, patch: Partial<PlanTask>) => {
    const next = loadPlanTasks().map((t) => (t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t));
    savePlanTasks(next);
  }, []);
  const add = useCallback((task: Omit<PlanTask, 'id' | 'createdAt' | 'updatedAt'>) => {
    const now = Date.now();
    savePlanTasks([...loadPlanTasks(), { ...task, id: `pt-${now.toString(36)}`, createdAt: now, updatedAt: now }]);
  }, []);
  const remove = useCallback((id: string) => {
    savePlanTasks(loadPlanTasks().filter((t) => t.id !== id));
  }, []);
  return { tasks, update, add, remove };
}
