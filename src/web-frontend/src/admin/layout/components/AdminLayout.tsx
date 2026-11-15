import React, { useEffect } from 'react';
import { Layout, theme } from 'antd';
import { useLocation } from 'react-router-dom';
import { AdminSider } from './AdminSider';
import { AdminHeader } from './AdminHeader';
import { FullscreenContent } from './FullscreenContent';
import { useMenuCollapse } from '../hooks/useMenuCollapse';
import { AiDock } from '../../modules/ai/components/AiDock';
import { UiSpecQuickAccess } from '../../modules/ui-architecture/UiSpecQuickAccess';
import { startPageHeartbeat } from '../../core/utils/pageHeartbeat';

const { Content } = Layout;

export interface AdminLayoutProps {
  children: React.ReactNode;
}

/**
 * 需要全屏铺满的路由白名单
 * 进入这些页面时：隐藏顶部 Header、Content 无 padding 且固定铺满
 * （场景编排器是全屏三栏编辑器，顶栏只会浪费纵向空间 —— 用户明确要求隐藏）
 */
const FULLSCREEN_IFRAME_ROUTES: string[] = [
  '/admin/engine-binding',
  '/admin/engine-management',
  '/admin/scene-composer',
  // ★ 3D 空间编辑**不在此列**（2026-11-09 用户要求）：它走常规 Content + iframe 内嵌，
  //   保留后台顶栏与侧栏层级；编辑器本体是独立路由 /spatial-editor
];

/**
 * 判断当前路由是否需要全屏展示
 */
function isFullscreenRoute(pathname: string): boolean {
  return FULLSCREEN_IFRAME_ROUTES.some((route) => pathname.startsWith(route));
}

/**
 * 需要「撑满内容区」的普通路由：保留后台 Header/侧栏层级，但去掉 Content 的 24px 内边距，
 * 让 iframe/编辑器贴边铺满（用户 2026-11-09：编辑器要撑满整个，别太小不好操控）。
 */
const FLUSH_ROUTES: string[] = [
  '/admin/spatial-composer',
  // [HONGYANG] 模型环绕录制：沉浸式取景页，隐藏顶栏、Content 贴边铺满（与 spatial-composer 同款诉求）
  '/admin/media/orbit-capture',
];
function isFlushRoute(pathname: string): boolean {
  return FLUSH_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

/**
 * Admin 后台统一布局
 *
 * 结构拆分：
 * - AdminSider：左侧菜单 + 显式边缘折叠按钮
 * - AdminHeader：顶部导航 + 折叠按钮
 * - FullscreenContent：全屏引擎页容器
 * - Content：常规内容容器
 */
export const AdminLayout: React.FC<AdminLayoutProps> = ({ children }) => {
  const { token } = theme.useToken();
  const location = useLocation();
  const { collapsed, setCollapsed, toggleCollapsed } = useMenuCollapse();

  // 页面心跳：渲染进程崩溃时页内 JS 无法上报，用"心跳 + 正常离开"补这条通道
  useEffect(() => startPageHeartbeat(), []);

  const fullscreen = isFullscreenRoute(location.pathname);
  const flush = isFlushRoute(location.pathname);
  const siderWidth = collapsed ? 80 : 240;

  return (
    <Layout style={{ height: '100vh', minHeight: 0, overflow: 'hidden', background: token.colorBgLayout }}>
      <AdminSider
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        toggleCollapsed={toggleCollapsed}
      />

      {fullscreen ? (
        <FullscreenContent collapsed={collapsed}>
          {children}
        </FullscreenContent>
      ) : (
        <>
          {/* ★ 撑满型页面（3D 空间编辑）：保留侧栏层级、隐藏顶栏，编辑器铺满整块区域 */}
          {!flush && (
            <AdminHeader
              collapsed={collapsed}
              toggleCollapsed={toggleCollapsed}
              setCollapsed={setCollapsed}
            />
          )}
          <Content
            className={flush ? undefined : 'admin-content-scroll'}
            style={{
              // ★ html/body 都是 overflow:hidden，页面唯一滚动容器必须是这里：
              //   固定高度 + overflow:auto，否则内容把自身撑高（高度=内容高）→ 永远不出现滚动条、下半页被裁掉。
              marginLeft: siderWidth,
              marginTop: flush ? 0 : 64,
              padding: flush ? 0 : 24,
              height: flush ? '100vh' : 'calc(100vh - 64px)',
              minHeight: 0,
              minWidth: 0,
              overflow: flush ? 'hidden' : 'auto',
              overscrollBehavior: 'contain',
              transition: 'margin-left 0.2s',
            }}
          >
            {children}
          </Content>
        </>
      )}
      {/* ★ 全局浮动 AI 助手：除"AI 助手整页"（本身已有完整聊天）外，后台任意页面（含全屏编辑器）都能就地提问 */}
      {!location.pathname.startsWith('/admin/ai/assistant') && <AiDock />}
      {/* ★ UI 规范快捷面板：Ctrl/⌘+Shift+U 全局唤起；全屏/撑满型编辑器只隐藏浮动按钮，快捷键仍可用 */}
      <UiSpecQuickAccess showFloat={!fullscreen && !flush} />
    </Layout>
  );
};
