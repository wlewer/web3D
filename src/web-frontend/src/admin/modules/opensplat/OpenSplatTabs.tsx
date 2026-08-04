/**
 * OpenSplat 高斯生成 - 三页签容器
 *
 * 页签：
 *  1. 3D 高斯生成  - 当前生成界面（上传图片/视频 → 训练 → 预览）
 *  2. 模型列表    - 查看已生成的模型，预览、查看开始/结束时间、编辑入口
 *  3. 模型日志    - 查看每个训练任务的详细日志，便于复盘改进
 */
import React, { useState } from 'react';
import { Tabs } from 'antd';
import {
  ExperimentOutlined, AppstoreOutlined, FileTextOutlined,
} from '@ant-design/icons';
import { OpenSplatGeneration } from './OpenSplatPage';
import { OpenSplatModels } from './OpenSplatModels';
import { OpenSplatLogs } from './OpenSplatLogs';

export const OpenSplatTabs: React.FC = () => {
  const [activeTab, setActiveTab] = useState('generation');

  const items = [
    {
      key: 'generation',
      label: <span><ExperimentOutlined /> 3D 高斯生成</span>,
      children: <OpenSplatGeneration />,
    },
    {
      key: 'models',
      label: <span><AppstoreOutlined /> 模型列表</span>,
      children: <OpenSplatModels />,
    },
    {
      key: 'logs',
      label: <span><FileTextOutlined /> 模型日志</span>,
      children: <OpenSplatLogs />,
    },
  ];

  return (
    <div className="os-tabs-page">
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={items}
        size="large"
        destroyInactiveTabPane={false}
        style={{ padding: '8px 4px' }}
      />
    </div>
  );
};

export default OpenSplatTabs;
