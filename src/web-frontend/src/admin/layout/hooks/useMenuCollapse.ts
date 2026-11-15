import { useState, useCallback, useEffect } from 'react';

const STORAGE_KEY = 'admin:sider-collapsed';

function readInitialState(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * 管理左侧菜单折叠状态
 * - 支持本地持久化
 * - 提供 toggle / set 两种操作
 */
export function useMenuCollapse() {
  const [collapsed, setCollapsedState] = useState<boolean>(readInitialState);

  const setCollapsed = useCallback((value: boolean) => {
    setCollapsedState(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(value));
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleCollapsed = useCallback(() => {
    const next = !collapsed;
    setCollapsed(next);
  }, [collapsed, setCollapsed]);

  // ★ 窄屏（手机/小屏）自动收起侧栏：不写 localStorage（避免把桌面端也记住折叠）。
  //   实测 iPhone 390px：展开态 240px 侧栏会把内容挤到 150px，基本不可用。
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 992px)');
    const apply = () => {
      if (mq.matches) setCollapsedState(true);
      else setCollapsedState(readInitialState());
    };
    apply();
    const onChange = () => apply();
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else mq.removeListener(onChange);
    };
  }, []);

  // 监听键盘快捷键 Cmd/Ctrl + B 快速折叠/展开
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleCollapsed();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [toggleCollapsed]);

  return { collapsed, setCollapsed, toggleCollapsed };
}
