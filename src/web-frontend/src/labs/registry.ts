/**
 * 实验台页面注册表（后台可配置入口的"前端接线端"）
 * ---------------------------------------------------------------------------
 * 目的：**新增一个实验台 = 注册表加一条 + 后台加一条菜单**，不改路由/导航/模板系统。
 *
 * 后台配置契约（/admin → 导航菜单 → 新增）：
 *   route          = /app/vr-lab          （菜单地址，唯一）
 *   page_component = vr-lab               （★ 必须是本表里的 id，前端据此找组件）
 *   scope          = website              （挂官网导航，不能是 admin）
 *   config         = {...}                （可选：透传给页面的参数，见各页说明）
 *
 * 为什么用注册表而不是写死 if/else：
 *   本项目此前为 SOG 实验页 / supersplat 编辑器 / 空间展厅各写过一段
 *   `if (currentPage === 'xxx')` 拦截，每加一个就要改 App.tsx 两处，
 *   且后台改名/改路径就会"页面未找到"（历史踩坑）。注册表把"识别"收敛到一处。
 */

import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/** 透传给实验台的参数（来自后台 nav_menu.config，全部可选） */
export type LabPageConfig = Record<string, unknown>;

export interface LabPageProps {
  config?: LabPageConfig;
}

export interface LabPageEntry {
  /** 后台 page_component 的取值，也是内部页面 id */
  id: string;
  /** 额外可直达的 URL（注册表据此把路径解析成 id） */
  routes: string[];
  /** 后台未配 label 时的兜底标题 */
  title: string;
  /** 这个实验台验证什么（写清楚，便于后人判断能否下线） */
  purpose: string;
  component: LazyExoticComponent<ComponentType<LabPageProps>>;
}

const norm = (s: string): string => s.trim().replace(/\/+$/, '').toLowerCase();

export const LAB_PAGES: LabPageEntry[] = [
  {
    id: 'vr-lab',
    routes: ['/vr-lab', '/app/vr-lab', 'vrlab'],
    title: '可视范围渲染实验台',
    purpose:
      '验证 3DGS 的 LOD 预算 / 排序节流 / 实例级剔除各自收益（方案 §P0–P2）；仅内部验证用，可随菜单 is_visible 下线',
    component: lazy(() => import('../vrlab/VrLabPage')),
  },
  {
    id: 'gpu-lab',
    routes: ['/gpu-lab', '/app/gpu-lab', 'gpulab'],
    title: 'GPU 渲染路径（实验）',
    purpose:
      'WebGPU 渲染内核：GPU 排序（无回读）+ EWA 协方差椭圆 + 2D 滤波抗锯齿 + 按需选块选层。由 /vr-lab?gpu=1 以 iframe 嵌入，也可独立打开',
    component: lazy(() => import('../vrlab/GpuLabPage')),
  },
];

/** 按键（页面 id 或 URL）查实验台；大小写/尾斜杠不敏感 */
export function findLabPage(key?: string | null): LabPageEntry | undefined {
  if (!key) return undefined;
  const k = norm(String(key));
  return LAB_PAGES.find((p) => norm(p.id) === k || p.routes.some((r) => norm(r) === k));
}

/** 该 key 是否是已注册的实验台（后台配置校验用，前端也可回显） */
export function isLabPageKey(key?: string | null): boolean {
  return !!findLabPage(key);
}
