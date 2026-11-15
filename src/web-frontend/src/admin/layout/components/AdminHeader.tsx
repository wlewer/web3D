import React from 'react';
import { Layout, Space, Button, theme, Typography, Avatar, Dropdown, Tooltip } from 'antd';
import {
  UserOutlined,
  LogoutOutlined,
  SettingOutlined,
  SunOutlined,
  MoonOutlined,
  GlobalOutlined,
} from '@ant-design/icons';
import { useGetIdentity, useLogout } from '@refinedev/core';
import { useNavigate } from 'react-router-dom';
import type { AdminHeaderProps } from '../types/layout.types';
import type { IUser } from '../../core/types';
import { useAdminTheme } from '../../core/theme/AdminThemeProvider';
import { useLanguage } from '../../../i18n';
import { NotificationCenter } from './NotificationCenter';
import { tf } from '@/i18n/dict';

const { Header } = Layout;
const { Text } = Typography;

/**
 * 后台顶部导航栏
 * 折叠按钮仅保留在 AdminSider，避免顶部与侧边栏出现两个折叠按钮
 * 新增主题/语言快捷切换
 */
export const AdminHeader: React.FC<AdminHeaderProps> = ({
  collapsed,
}) => {
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const { data: user } = useGetIdentity<IUser>();
  const { mutate: logout } = useLogout();
  const { mode: themeMode, toggleMode } = useAdminTheme();
  const { language, setLanguage, languages } = useLanguage();

  const displayName = user?.username || '管理员';

  return (
    <Header
      style={{
        position: 'fixed',
        top: 0,
        right: 0,
        left: collapsed ? 80 : 240,
        zIndex: 98,
        height: 64,
        padding: '0 24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        background: token.colorBgContainer,
        boxShadow: token.boxShadowTertiary,
        transition: 'left 0.2s',
      }}
    >
      <Space size="middle">
        <Tooltip title={themeMode === 'light' ? '切换深色' : '切换浅色'}>
          <Button
            type="text"
            icon={themeMode === 'light' ? <MoonOutlined /> : <SunOutlined />}
            onClick={toggleMode}
            aria-label={tf('切换主题')}
          />
        </Tooltip>

        {/* ★ 2026-11-13：Tooltip 直接包 Dropdown 时，antd 找不到可绑定 ref 的 DOM 节点，
            会走 findDOMNode（React 19 已弃用）并在控制台刷警告。外面套一层 span 即可。 */}
        <Tooltip title={tf('切换语言 / Language')}>
          <span>
            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              menu={{
                selectedKeys: [language],
                items: (Object.keys(languages) as Array<keyof typeof languages>).map((code) => ({
                  key: code,
                  label: `${languages[code]?.flag ?? ''} ${languages[code]?.nativeName ?? code}`,
                  onClick: () => setLanguage(code),
                })),
              }}
            >
              <Button type="text" icon={<GlobalOutlined />} aria-label={tf('切换语言')}>
                {languages[language]?.nativeName ?? language}
              </Button>
            </Dropdown>
          </span>
        </Tooltip>

        {/* ★ 通知：真实数据源（巡检未处理问题 + 待审核模型），点条目直达处理页 */}
        <NotificationCenter />

        <Dropdown
          menu={{
            items: [
              {
                key: 'profile',
                icon: <UserOutlined />,
                label: tf('个人中心'),
                onClick: () => navigate('/admin/profile'),
              },
              {
                key: 'settings',
                icon: <SettingOutlined />,
                label: tf('系统设置'),
                // ★ 修复：注册表 key 是 /admin/account/settings，不是 /admin/settings
                onClick: () => navigate('/admin/account/settings'),
              },
              { type: 'divider' },
              {
                key: 'logout',
                icon: <LogoutOutlined />,
                label: tf('退出登录'),
                onClick: () => logout(),
              },
            ],
          }}
          placement="bottomRight"
        >
          {/* ★ 账号区：图标在上、文字在下（上下布局），中英文通用 */}
          <Space direction="vertical" size={2} align="center" style={{ cursor: 'pointer', lineHeight: 1.1 }}>
            <Avatar size="small" icon={<UserOutlined />} />
            <Text style={{ fontSize: 12, maxWidth: 96, textAlign: 'center' }} ellipsis>
              {displayName}
            </Text>
          </Space>
        </Dropdown>
      </Space>
    </Header>
  );
};
