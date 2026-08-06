/**
 * 阶段 5：统一资产中心（多页签）
 * --------------------------------------------------------------------------
 * 对应方案《OK渲染引擎插件化与后台版本控制-可行性技术方案》§3.11 资产中心。
 *
 * 页签：
 *  - 引擎版本（阶段 5-①）：EngineVersionManagement —— 引擎版本 CRUD + 状态机 + 一键全局稳定
 *  - 路由绑定（★2026-08-05 新增）：RouteEngineBinding —— 路由→菜单→引擎对应关系一目了然
 *  - 模板（复用阶段 4）：  TemplateListManagement —— 官网模板库（Gallery/Showcase/Legacy 切换）
 *  - 组件（阶段 5-③）：    ComponentRegistryManagement —— 注册组件清单 + 绑定引擎参考
 *
 * 挂载到 /admin/templates（阶段 4 的模板管理入口升级为资产中心）。
 */
import React, { useState } from 'react';
import { Tabs } from 'antd';
import EngineVersionManagement from './EngineVersionManagement';
import TemplateListManagement from './TemplateListManagement';
import ComponentRegistryManagement from './ComponentRegistryManagement';
import RouteEngineBinding from './RouteEngineBinding';
import OfficialReposManagement from './OfficialReposManagement';

type TabKey = 'engines' | 'routing' | 'templates' | 'components' | 'official';

export default function AssetCenter() {
  const [tab, setTab] = useState<TabKey>('engines');

  const items = [
    {
      key: 'engines',
      label: '引擎版本',
      children: <EngineVersionManagement />,
    },
    {
      key: 'routing',
      label: '路由绑定',
      children: <RouteEngineBinding />,
    },
    {
      key: 'templates',
      label: '模板',
      children: <TemplateListManagement />,
    },
    {
      key: 'components',
      label: '组件',
      children: <ComponentRegistryManagement />,
    },
    {
      key: 'official',
      label: '官方套件',
      children: <OfficialReposManagement />,
    },
  ];

  return (
    <div style={{ padding: 16 }}>
      <h2 style={{ marginBottom: 4 }}>统一资产中心</h2>
      <p style={{ color: '#888', marginTop: 0, fontSize: 13 }}>
        集中管理渲染引擎版本、官网模板、路由绑定与注册组件。引擎版本变更会即时同步到前台（resolveViewer 缓存失效）。
      </p>
      <Tabs activeKey={tab} onChange={(k) => setTab(k as TabKey)} items={items} />
    </div>
  );
}
