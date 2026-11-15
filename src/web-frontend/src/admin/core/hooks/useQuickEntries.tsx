/**
 * 仪表盘「快捷入口」——按用户真实点击量动态取前 N 个
 *
 * 计数口径：用户在后台的显式导航点击（① 侧边栏菜单项点击 ② 快捷入口自身点击），
 *          两者都调 recordRouteClick(route)；不做「按页面停留/自动跳转」计数，避免脏数据。
 * 候选池：直接取后台菜单树（GET /nav-menus，与侧边栏同源），
 *        菜单里新增页面会自动进入候选，不需要在这里再维护一份清单。
 * 存储与合并策略见 quickEntryStore.ts。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  AppstoreOutlined,
  AuditOutlined,
  BarsOutlined,
  BoxPlotOutlined,
  ClusterOutlined,
  ExperimentOutlined,
  FileImageOutlined,
  MedicineBoxOutlined,
  MobileOutlined,
  RobotOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';
import { useAdminMenu, type AdminMenuNode } from '@/admin/core/menu/useAdminMenu';
import { dictLookup } from '@/i18n/dict';
import { resolveIcon } from '@/admin/core/menu/registry';
import {
  STORE_KEY,
  DEFAULT_ROUTES,
  QUICK_ENTRIES_EVENT,
  ensureCounts,
  mergeServerCounts,
  scheduleFlush,
  type Counts,
} from './quickEntryStore';

export interface QuickEntry {
  route: string;
  label: string;
  icon: React.ReactNode;
  color: string;
  /** 累计点击次数（0 = 还没点过，属于兜底填充） */
  count: number;
}

/** 菜单叶子节点多数没配 icon，这里按路由补一个默认图标（仅视觉，不影响计数） */
const FALLBACK_ICON: Record<string, React.ComponentType> = {
  '/admin': AppstoreOutlined,
  '/admin/models': BoxPlotOutlined,
  '/admin/models/review': AuditOutlined,
  '/admin/templates': ClusterOutlined,
  '/admin/templates/official': FileImageOutlined,
  '/admin/templates/nav-menus': BarsOutlined,
  '/admin/settings/api-keys': SettingOutlined,
  '/admin/settings/platform-health': MedicineBoxOutlined,
  '/admin/experimental/generation': ExperimentOutlined,
  '/admin/mobile': MobileOutlined,
  '/admin/ai/assistant': RobotOutlined,
};

const PALETTE = ['#3b82f6', '#722ed1', '#13c2c2', '#fa8c16', '#595959', '#eb2f96', '#52c41a'];

/** 路由 → 稳定配色（同一路由永远同色，不随排名变化） */
function colorOf(route: string): string {
  let h = 0;
  for (let i = 0; i < route.length; i += 1) h = (h * 31 + route.charCodeAt(i)) % 100000;
  return PALETTE[h % PALETTE.length];
}

function labelOf(node: AdminMenuNode): string {
  const { label } = node;
  const locale = localStorage.getItem('language') || 'zh-CN';
  const lang = locale.startsWith('en') ? 'en' : locale.startsWith('ja') ? 'ja' : locale.startsWith('ko') ? 'ko' : 'zh';
  if (typeof label === 'string') return dictLookup(label, locale);
  // 菜单数据通常只有 {zh,en}；非中文界面下必须查本地字典，否则会退回中文（曾导致"切外语后快捷入口还是中文"）
  const direct = label && (label as unknown as Record<string, string>)[lang];
  if (direct && !(locale !== 'zh-CN' && direct === label.zh)) return direct;
  return dictLookup((label && (label.zh || label.en)) || node.route, locale);
}

function collectLeaves(nodes: AdminMenuNode[], out: QuickEntry[] = []): QuickEntry[] {
  nodes.forEach((node) => {
    if (node.isHidden || node.isVisible === false) return;
    if (node.children && node.children.length > 0) {
      collectLeaves(node.children, out);
      return;
    }
    const route = node.route || node.redirect;
    if (!route || !route.startsWith('/admin')) return;
    if (out.some((e) => e.route === route)) return;
    const IconComp = resolveIcon(node.icon) || FALLBACK_ICON[route] || AppstoreOutlined;
    out.push({ route, label: labelOf(node), icon: <IconComp />, color: colorOf(route), count: 0 });
  });
  return out;
}

function rank(candidates: QuickEntry[], counts: Counts, limit: number, exclude?: Set<string>): QuickEntry[] {
  if (exclude && exclude.size) {
    candidates = candidates.filter((c) => !exclude.has(c.route));
  }
  const withCount = candidates.map((c) => ({ ...c, count: counts[c.route] || 0 }));
  // 1) 有真实点击量的，按次数降序（同次数保持菜单顺序）
  const used = withCount.filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
  const picked = used.slice(0, limit);
  if (picked.length >= limit) return picked;
  // 2) 不足 limit：先用默认入口补齐，再按菜单顺序补齐
  const pickedRoutes = new Set(picked.map((p) => p.route));
  const fill = [
    ...DEFAULT_ROUTES.filter((r) => !exclude || !exclude.has(r)).map((r) => withCount.find((c) => c.route === r)),
    ...withCount,
  ];
  fill.forEach((item) => {
    if (picked.length >= limit) return;
    if (!item || pickedRoutes.has(item.route)) return;
    picked.push(item);
    pickedRoutes.add(item.route);
  });
  return picked;
}

export function useQuickEntries(limit = 5, excludeRoutes: string[] = []) {
  const { menuTree } = useAdminMenu();
  const [counts, setCounts] = useState<Counts>(() => ensureCounts());

  // 与后端真源合并（逐项取大），必要时回推本地增量
  useEffect(() => {
    let alive = true;
    axiosInstance
      .get(`/users/me/column-settings/${STORE_KEY}`)
      .then((res) => {
        if (!alive) return;
        const { merged, localNewer } = mergeServerCounts((res.data?.value || {}) as Counts);
        setCounts({ ...merged });
        if (localNewer) scheduleFlush();
      })
      .catch(() => { /* 接口不可用：纯本地计数照常工作 */ });
    return () => { alive = false; };
  }, []);

  // 同页点击入口后立即重排
  useEffect(() => {
    const handler = () => setCounts({ ...ensureCounts() });
    window.addEventListener(QUICK_ENTRIES_EVENT, handler);
    return () => window.removeEventListener(QUICK_ENTRIES_EVENT, handler);
  }, []);

  const excludeKey = excludeRoutes.join('|');
  const candidates = useMemo(() => collectLeaves(menuTree), [menuTree]);
  const entries = useMemo(
    () => rank(candidates, counts, limit, new Set(excludeRoutes)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [candidates, counts, limit, excludeKey],
  );

  return { entries, counts };
}
