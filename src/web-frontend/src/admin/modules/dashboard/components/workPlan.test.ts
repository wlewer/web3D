import { describe, expect, it } from 'vitest';
import dayjs from 'dayjs';
import { buildStagePlan, currentPhase, gateProgress, mergeBuiltInTasks, phaseProgress, planCounts, sortPlanTasks, STATUS_META, type PlanTask } from './workPlan';

const base = dayjs('2026-11-23');

function task(id: string, status: PlanTask['status'], date: string): PlanTask {
  return {
    id, title: id, phase: '测试', date, status,
    detail: '', acceptance: '', kind: 'plan', createdAt: 0, updatedAt: 0,
  };
}

describe('数字舞台路线计划', () => {
  it('覆盖 G0-G4，且存在每个 Gate 任务', () => {
    const plan = buildStagePlan(base);
    expect(plan.length).toBeGreaterThanOrEqual(25);
    for (const gate of ['G0', 'G1a', 'G1b', 'G2', 'G3', 'G4']) {
      expect(plan.some((t) => t.gate === gate)).toBe(true);
    }
    expect(plan.find((t) => t.id === 'plan-doc')?.status).toBe('green');
  });

  it('任务只落在工作日', () => {
    for (const t of buildStagePlan(base)) {
      const d = dayjs(t.date).day();
      expect(d).not.toBe(0);
      expect(d).not.toBe(6);
    }
  });

  it('状态排序：重要→修复→完成，再按日期', () => {
    const sorted = sortPlanTasks([
      task('g', 'green', '2026-11-01'),
      task('r2', 'red', '2026-11-03'),
      task('y', 'yellow', '2026-11-02'),
      task('r1', 'red', '2026-11-02'),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(['r1', 'r2', 'y', 'g']);
  });

  it('红黄绿计数与标签映射', () => {
    const counts = planCounts([task('a', 'red', '2026-11-23'), task('b', 'yellow', '2026-11-23'), task('c', 'green', '2026-11-23')]);
    expect(counts).toEqual({ red: 1, yellow: 1, green: 1 });
    expect(STATUS_META.red.label).toBe('重要');
    expect(STATUS_META.yellow.label).toBe('修复');
    expect(STATUS_META.green.label).toBe('完成');
  });

  it('每条计划任务都有验收标准，每个阶段都有 Gate Report', () => {
    const plan = buildStagePlan(base);
    for (const t of plan.filter((x) => x.kind === 'plan')) {
      expect(t.acceptance.trim().length).toBeGreaterThan(0);
    }
    expect(gateProgress(plan).total).toBe(6);
    expect(phaseProgress(plan).every((p) => p.total > 0)).toBe(true);
  });

  it('阶段总览：G1b 条件签核后当前阶段为 P2，Gate 0/6（书面签核未齐）', () => {
    const plan = buildStagePlan(base);
    const phases = phaseProgress(plan);
    expect(phases.map((p) => p.phase.split(' ')[0])).toEqual(['G0', 'P1a', 'P1b', 'P2', 'P3', 'P4']);
    const g0 = phases.find((p) => p.phase.startsWith('G0'));
    expect(g0?.status).toBe('yellow');
    expect(currentPhase(plan)?.phase.startsWith('P2')).toBe(true);
    expect(gateProgress(plan)).toEqual({ done: 0, total: 6 });
  });
});

describe('旧本地计划补齐内置任务', () => {
  it('保留用户任务并补上缺失的内置项', () => {
    const seeds = buildStagePlan(base);
    const stored = [task('plan-doc', 'green', '2026-11-23'), task('mine', 'red', '2026-11-24')];
    const merged = mergeBuiltInTasks(stored, seeds);
    expect(merged.length).toBe(stored.length + seeds.length - 1);
    expect(merged.find((t) => t.id === 'mine')?.status).toBe('red');
    expect(merged.find((t) => t.id === 'g0-backend')).toBeTruthy();
  });

  it('已含全部内置项且用户改过 → 原样返回', () => {
    const seeds = buildStagePlan(base).map((t) => ({ ...t, updatedAt: t.createdAt + 1 }));
    const merged = mergeBuiltInTasks(seeds, buildStagePlan(base));
    expect(merged).toBe(seeds);
  });

  it('未被编辑过的内置项同步阶段分组，编辑过的保留', () => {
    const seeds = buildStagePlan(base);
    const target = seeds.find((t) => t.id === 'vh-longcat')!;
    const stored = seeds.map((t) => ({
      ...t,
      phase: (t.id === 'vh-longcat' || t.id === 'vh-4d') ? '旧分组' : t.phase,
      updatedAt: t.id === 'vh-4d' ? t.createdAt + 1 : t.createdAt,
    }));
    const merged = mergeBuiltInTasks(stored, seeds);
    expect(merged.find((t) => t.id === 'vh-longcat')?.phase).toBe(target.phase);
    expect(merged.find((t) => t.id === 'vh-4d')?.phase).toBe('旧分组');
  });

  it('未被编辑过的内置项跟随新版状态，用户改过的不动', () => {
    const seeds = buildStagePlan(base);
    const stored = seeds.map((t) => ({
      ...t,
      status: t.id === 'g0-types' ? ('red' as const) : t.status,
      updatedAt: t.id === 'g0-types' ? t.createdAt + 5 : t.createdAt,
    }));
    const merged = mergeBuiltInTasks(stored, seeds);
    expect(merged.find((t) => t.id === 'g0-types')?.status).toBe('red');
    expect(merged.find((t) => t.id === 'g0-import')?.status).toBe('green');
  });
});
