/**
 * Web3D Admin - 主入口文件
 * 
 * 注意：由于外层 App.tsx 已经定义了路由，这里直接根据路径渲染组件
 */

import React from 'react';
import { ConfigProvider, App as AntdApp } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import enUS from 'antd/locale/en_US';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Refine } from '@refinedev/core';
import { AdminApp } from './App';
import LoginPage from './modules/auth/LoginPage';
import { authProvider } from './core/providers/authProvider';
import { dataProvider } from './core/providers/dataProvider';
import { i18nProvider } from './core/providers/i18nProvider';
import { getCurrentTheme } from './core/config/theme';
import { setGlobalMessage } from '@/shared/message';

/** 内部组件：在 App 上下文内初始化全局 message 实例（消除静态 message 弃用警告） */
const AppMessageInitializer: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { message } = AntdApp.useApp();
  setGlobalMessage(message);
  return <>{children}</>;
};

// 创建 React Query 客户端
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000, // 5分钟
    },
  },
});

// 根据共享语言偏好（localStorage.language）动态选择 antd 语言包，
// 避免 DatePicker 等组件语言与当前语言不一致。
function getAntdLocale() {
  const lang = localStorage.getItem('language');
  return lang === 'en-US' ? enUS : zhCN;
}

// 受保护的路由组件
const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const token = localStorage.getItem('access_token');
  const userInfo = localStorage.getItem('user_info');
  console.log('[ProtectedRoute]', { token: token ? token.slice(0, 20) + '...' : 'null', hasUserInfo: !!userInfo });
  
  if (!token) {
    console.warn('[ProtectedRoute] No token found, redirecting to login');
    window.location.href = '/admin/login';
    return null;
  }

  return <>{children}</>;
};

export const AdminEntry: React.FC = () => {
  const theme = getCurrentTheme();
  
  // 根据当前路径判断渲染哪个组件
  const pathname = window.location.pathname;
  
  // 如果是登录页面，直接渲染 LoginPage
  if (pathname === '/admin/login' || pathname === '/admin/login/') {
    return (
      <QueryClientProvider client={queryClient}>
        <ConfigProvider
          locale={getAntdLocale()}
          theme={theme}
        >
          <AntdApp>
            <AppMessageInitializer>
              <Refine
                dataProvider={dataProvider}
                authProvider={authProvider}
                i18nProvider={i18nProvider}
                options={{
                  syncWithLocation: false,
                  warnWhenUnsavedChanges: false,
                }}
                notificationProvider={undefined}
              >
                <LoginPage />
              </Refine>
            </AppMessageInitializer>
          </AntdApp>
        </ConfigProvider>
      </QueryClientProvider>
    );
  }
  
  // 其他路径，需要认证
  return (
    <QueryClientProvider client={queryClient}>
      <ConfigProvider
        locale={getAntdLocale()}
        theme={theme}
      >
        <AntdApp>
          <AppMessageInitializer>
            <Refine
              dataProvider={dataProvider}
              authProvider={authProvider}
              i18nProvider={i18nProvider}
              options={{
                syncWithLocation: false,
                warnWhenUnsavedChanges: false,
              }}
              notificationProvider={undefined}
            >
              <ProtectedRoute>
                <AdminApp />
              </ProtectedRoute>
            </Refine>
          </AppMessageInitializer>
        </AntdApp>
      </ConfigProvider>
    </QueryClientProvider>
  );
};

export default AdminEntry;
