/**
 * Web3D Admin - 主布局组件
 * 
 * 包含侧边栏、顶部导航、面包屑等
 */

import React, { useState } from 'react';
import { Layout, Menu, theme as antdTheme, Avatar, Dropdown, Space, Badge } from 'antd';
import {
  UserOutlined,
  SettingOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  BellOutlined,
  GlobalOutlined,
} from '@ant-design/icons';
import { useNavigate, useLocation } from 'react-router-dom';
import { useGetIdentity } from '@refinedev/core';
import type { IUser } from '@/admin/core/types';
import { useAdminMenu, type AdminMenuNode } from '@/admin/core/menu/useAdminMenu';

const { Header, Sider, Content } = Layout;

// 兜底菜单（API 加载失败/未就绪时显示，保证后台可用）
const FALLBACK_MENU = [
  { key: '/admin', icon: <SettingOutlined />, label: '仪表盘' },
  {
    key: 'model-group',
    icon: <SettingOutlined />,
    label: '模型管理',
    children: [
      { key: '/admin/models', label: '模型列表' },
      { key: '/admin/models/review', label: '模型审核' },
    ],
  },
  {
    key: 'template-group',
    icon: <SettingOutlined />,
    label: '模板管理',
    children: [
      { key: '/admin/templates/nav-menus', label: '导航菜单' },
      { key: '/admin/templates', label: '资产中心' },
      { key: '/admin/templates/official', label: '官网模板' },
    ],
  },
  { key: '/admin/settings/api-keys', icon: <SettingOutlined />, label: '系统设置' },
];

export const AdminLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [collapsed, setCollapsed] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { token } = antdTheme.useToken();
  const { data: user } = useGetIdentity<IUser>();

  // 动态菜单（替代硬编码 menuItems）
  const { menuTree, menuItems } = useAdminMenu();
  const activeMenuItems = (menuItems.length > 0 ? menuItems : FALLBACK_MENU) as any;

  // 默认展开的组（目录类型或有子菜单的一级项）
  const defaultOpenKeys = menuTree
    .filter((n: AdminMenuNode) => (n.menuType === 0 || (n.children && n.children.length > 0)))
    .map((n: AdminMenuNode) => n.route);

  // 高亮 key：精确匹配，否则取路径前缀最长的菜单项
  const computeSelectedKey = (pathname: string): string => {
    const allRoutes = menuTree.map((n: AdminMenuNode) => n.route);
    if (allRoutes.includes(pathname)) return pathname;
    const matched = allRoutes
      .filter((r: string) => pathname.startsWith(r) && r !== '/admin')
      .sort((a: string, b: string) => b.length - a.length)[0];
    return matched || pathname;
  };
  const selectedKey = computeSelectedKey(location.pathname);

  // ★ 2026-08-06 修复：iframe 嵌入的编辑器页面（supersplat / threepipe-editor 等）需要全屏布局
  //   此前 Content 有 margin:24 / padding:24 / borderRadius，导致编辑器被白色卡片框遮住
  //   （顶部黑条 + 左右两侧黑边 = iframe 区域被压缩，超出可视区显示为黑色背景）
  const FULLSCREEN_IFRAME_ROUTES = [
    '/admin/experimental/supersplat',
    '/admin/experimental/threepipe-editor',
  ];
  const isFullscreenIframe = FULLSCREEN_IFRAME_ROUTES.some(
    (r) => location.pathname === r || location.pathname.startsWith(r + '/')
  );

  // 用户下拉菜单
  const userMenuItems = [
    {
      key: 'profile',
      icon: <UserOutlined />,
      label: '个人中心',
    },
    {
      key: 'settings',
      icon: <SettingOutlined />,
      label: '账号设置',
    },
    {
      type: 'divider' as const,
    },
    {
      key: 'logout',
      icon: <LogoutOutlined />,
      label: '退出登录',
      danger: true,
      onClick: () => {
        localStorage.removeItem('access_token');
        localStorage.removeItem('user_info');
        navigate('/admin/login');
      },
    },
  ];

  // 语言切换
  const localeMenuItems = [
    {
      key: 'zh-CN',
      label: '中文',
    },
    {
      key: 'en-US',
      label: 'English',
    },
  ];

  return (
    <Layout style={{ minHeight: '100vh', height: '100vh' }}>
      {/* 侧边栏 */}
      <Sider
        trigger={null}
        collapsible
        collapsed={collapsed}
        width={240}
        style={{
          background: token.colorBgContainer,
          boxShadow: '2px 0 8px rgba(0, 0, 0, 0.06)',
          zIndex: 10,
        }}
      >
        {/* Logo */}
        <div
          style={{
            height: 64,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <h2
            style={{
              margin: 0,
              color: token.colorPrimary,
              fontSize: collapsed ? 18 : 20,
              fontWeight: 600,
            }}
          >
            {collapsed ? 'W3D' : 'Web3D Admin'}
          </h2>
        </div>

        {/* 菜单 */}
        <Menu
          mode="inline"
          selectedKeys={[selectedKey]}
          defaultOpenKeys={defaultOpenKeys.length > 0 ? defaultOpenKeys : undefined}
          items={activeMenuItems}
          onClick={({ key }) => {
            // 仅叶子菜单跳转，父级目录仅展开/折叠
            const isParent = activeMenuItems.some((item: any) =>
              item.key === key && item.children && item.children.length > 0
            );
            if (!isParent) navigate(key);
          }}
          style={{
            borderRight: 0,
            marginTop: 8,
          }}
        />
      </Sider>

      <Layout style={{ height: '100%' }}>
        {/* 顶部导航 */}
        <Header
          style={{
            padding: '0 24px',
            background: token.colorBgContainer,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            height: 64,
          }}
        >
          {/* 左侧：折叠按钮 + 面包屑 */}
          <Space size="large">
            {React.createElement(collapsed ? MenuUnfoldOutlined : MenuFoldOutlined, {
              onClick: () => setCollapsed(!collapsed),
              style: {
                fontSize: 18,
                cursor: 'pointer',
                color: token.colorTextSecondary,
              },
            })}
          </Space>

          {/* 右侧：通知 + 语言 + 用户 */}
          <Space size="middle">
            {/* 通知 */}
            <Badge count={5} size="small">
              <BellOutlined
                style={{
                  fontSize: 18,
                  cursor: 'pointer',
                  color: token.colorTextSecondary,
                }}
              />
            </Badge>

            {/* 语言切换 */}
            <Dropdown menu={{ items: localeMenuItems }} placement="bottomRight">
              <GlobalOutlined
                style={{
                  fontSize: 18,
                  cursor: 'pointer',
                  color: token.colorTextSecondary,
                }}
              />
            </Dropdown>

            {/* 用户信息 */}
            <Dropdown menu={{ items: userMenuItems }} placement="bottomRight">
              <Space style={{ cursor: 'pointer' }}>
                <Avatar src={user?.avatar} icon={<UserOutlined />} />
                <span style={{ color: token.colorText }}>{user?.username || 'Admin'}</span>
              </Space>
            </Dropdown>
          </Space>
        </Header>

        {/* 内容区域 */}
        <Content
          style={{
            margin: isFullscreenIframe ? 0 : 24,
            padding: isFullscreenIframe ? 0 : 24,
            background: isFullscreenIframe ? 'transparent' : token.colorBgContainer,
            borderRadius: isFullscreenIframe ? 0 : token.borderRadiusLG,
            minHeight: isFullscreenIframe ? 0 : 280,
            overflow: isFullscreenIframe ? 'hidden' : 'auto',
            height: isFullscreenIframe ? '100%' : 'auto',
          }}
        >
          {children}
        </Content>
      </Layout>
    </Layout>
  );
};

export default AdminLayout;
