/**
 * useAdminMenu — 后台动态菜单 hook
 * 
 * 从 GET /nav-menus?scope=admin 拉取菜单树，构建 antd Menu items，
 * 并按当前用户角色过滤（有权才显示）。替代 AdminLayout 中的硬编码 menuItems。
 */
import React, { useEffect, useState, useCallback } from 'react';
import { useGetIdentity } from '@refinedev/core';
import axiosInstance from '../providers/axios';
import { resolveIcon } from './registry';
import type { IUser } from '../types';

export interface AdminMenuNode {
  id: string;
  parentId: string | null;
  label: { zh: string; en: string } | string;
  icon: string | null;
  route: string;
  pageTitle: string | null;
  scope: string;
  menuType: number;
  componentKey: string | null;
  perms: string | null;
  redirect: string | null;
  terminal: string;
  isHidden: boolean;
  alwaysShow: boolean;
  keepAlive: boolean;
  showBadge: boolean;
  routeParams: Record<string, any> | null;
  sortOrder: number;
  isVisible: boolean;
  children?: AdminMenuNode[];
}

export interface AntdMenuItem {
  key: string;
  icon?: React.ReactNode;
  label: React.ReactNode;
  children?: AntdMenuItem[];
}

function getLabelText(label: any, lang: 'zh' | 'en' = 'zh'): string {
  if (typeof label === 'string') return label;
  if (label && typeof label === 'object') return label[lang] || label.zh || label.en || '';
  return '';
}

// 轻量角色→权限判定（仅 UI 层过滤，非鉴权）
// super_admin / admin 拥有全部权限；其余角色仅显示无 perms 的菜单
function hasPermission(user: IUser | undefined, perms: string | null): boolean {
  if (!perms) return true; // 无权限要求的菜单，所有登录用户可见
  const role = (user as any)?.role;
  if (role === 'super_admin' || role === 'admin') return true;
  // editor/viewer：如需细粒度，可在此扩展 user.permissions 包含判断
  return false;
}

export function useAdminMenu() {
  const [menuTree, setMenuTree] = useState<AdminMenuNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { data: user } = useGetIdentity<IUser>();

  // 与公网前台共享同一语言偏好键（localStorage.language: 'zh-CN' | 'en-US'），
  // 避免前后台语言切换不互通。映射为 antd 菜单用的 'zh' | 'en'。
  const langRaw = localStorage.getItem('language') || 'zh-CN';
  const lang: 'zh' | 'en' = langRaw === 'en-US' ? 'en' : 'zh';

  const fetchMenus = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await axiosInstance.get('/nav-menus', {
        params: { scope: 'admin', include_hidden: true },
      });
      const data = resp.data?.data || [];
      setMenuTree(data as AdminMenuNode[]);
      setError(null);
    } catch (e: any) {
      setError(e?.message || '加载菜单失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMenus();
  }, [fetchMenus]);

  // ★ 监听菜单变更事件（AdminMenuManagement 保存/删除后触发），实时刷新侧边栏
  useEffect(() => {
    const handler = () => fetchMenus();
    window.addEventListener('navmenu:updated', handler);
    return () => window.removeEventListener('navmenu:updated', handler);
  }, [fetchMenus]);

  // 构建 antd Menu items（递归），按角色过滤
  const buildMenuItems = useCallback(
    (nodes: AdminMenuNode[]): AntdMenuItem[] => {
      const items: AntdMenuItem[] = [];
      for (const node of nodes) {
        // 隐藏菜单（isHidden）不显示在侧边栏，但路由仍可达
        if (node.isHidden) continue;
        // 被禁用的菜单（isVisible=false）也不同步到左侧边栏
        if (node.isVisible === false) continue;
        if (!hasPermission(user as IUser | undefined, node.perms)) continue;

        const IconComp = resolveIcon(node.icon);
        const iconNode = IconComp ? <IconComp /> : undefined;
        const labelText = getLabelText(node.label, lang);

        const children = node.children && node.children.length > 0
          ? buildMenuItems(node.children)
          : undefined;

        // 目录(menuType=0) 或含子菜单 → SubMenu；菜单(menuType=1) 且无子 → 普通项
        items.push({
          key: node.route,
          icon: iconNode,
          label: labelText,
          children,
        });
      }
      return items;
    },
    [user, lang],
  );

  const menuItems = buildMenuItems(menuTree);

  return { menuTree, menuItems, loading, error, refetch: fetchMenus };
}
