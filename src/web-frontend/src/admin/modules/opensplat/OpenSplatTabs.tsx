/**
 * OpenSplat 高斯生成 - 三页签容器
 *
 * 页签：
 *  1. 3D 高斯生成  - 当前生成界面（上传图片/视频 → 训练 → 预览）
 *  2. 模型列表    - 查看已生成的模型，预览、查看开始/结束时间、编辑入口
 *  3. 版本履历    - 按模型家族回溯参数、质量、缺陷、修正和下一轮方向
 *  4. 模型日志    - 查看每个训练任务的详细日志，便于复盘改进
 *
 * 跨页签联动：
 *  - 模型列表「导入精修」→ 自动切到「生成」页签 + 注入模型数据进入精修模式
 *  - 模型列表「版本履历」→ 自动切到「版本履历」页签并聚焦对应模型
 */
import React, { useState, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Tabs, Tooltip } from 'antd';
import {
  ExperimentOutlined, AppstoreOutlined, FileTextOutlined, HistoryOutlined,
  ReadOutlined, VideoCameraOutlined,
} from '@ant-design/icons';
import { OpenSplatGeneration } from './OpenSplatPage';
import { OpenSplatModels } from './OpenSplatModels';
import { OpenSplatLogs } from './OpenSplatLogs';
import { ModelHistoryPanel } from '../dev-knowledge/ModelHistoryPanel';
import { tf } from '@/i18n/dict';

/** 从模型列表导入精修的模型数据（轻量，只传必要字段） */
export interface ImportedRefineModel {
  name: string;
  uid: string;
  result_url?: string;
  size_mb?: number;
  /** v1.3：原图/COLMAP 可用性（后端 can_refine 字段） */
  can_refine?: boolean;
  refine_reason?: string;
  /** 来自 meta.json 的训练元数据 */
  meta?: {
    source_step?: number;
    final_step?: number;
    [key: string]: any;
  };
  /** 源步数 */
  source_step?: number;
  /** 最终步数 */
  final_step?: number;
}

const OS_TABS = new Set(['generation', 'models', 'history', 'logs']);

export const OpenSplatTabs: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab') || 'generation';
  // URL 是唯一真源，避免 state/URL 双写导致页签偶发回跳
  const activeTab = OS_TABS.has(requestedTab) ? requestedTab : 'generation';
  /** 跨页签传递：模型列表点击「导入精修」时设置，生成页读取后清空 */
  const [importedModel, setImportedModel] = useState<ImportedRefineModel | null>(null);
  const [historyUid, setHistoryUid] = useState<string | undefined>(undefined);
  /** ★ v2.22 训练启动信号：生成页进入训练任务时 +1，模型日志监听后启动 1s 自动刷新 */
  const [trainingStartedTick, setTrainingStartedTick] = useState<number>(0);
  /** ★ v2.26 切换到日志页签时的刷新信号 */
  const [logTabActivatedTick, setLogTabActivatedTick] = useState<number>(0);
  const [archiveRefreshTick, setArchiveRefreshTick] = useState<number>(0);

  const switchTab = useCallback((key: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', key);
      return next;
    }, { replace: true });
    if (key === 'logs') setLogTabActivatedTick((tick) => tick + 1);
  }, [setSearchParams]);

  /** 模型列表点击「导入精修」→ 切到生成页 + 传入模型 */
  const handleImportRefine = useCallback((model: any) => {
    setImportedModel({
      name: model.name,
      uid: model.uid,
      result_url: model.result_url,
      size_mb: model.size_mb,
      // v1.3：把原图/COLMAP 可用性透传给生成页，未通过则禁用并提示
      can_refine: model.can_refine,
      refine_reason: model.refine_reason,
      // ★ 关键：把训练 meta 一起带过去，否则精修页拿不到源步数，会把 600 步模型当“未知”抬到 6000
      meta: model.meta,
      source_step: model.source_step ?? model.meta?.source_step,
      final_step: model.final_step ?? model.meta?.final_step,
    });
    // 立即切换到「生成」页签，用户看到精修模式已就绪
    switchTab('generation');
  }, [switchTab]);

  /** 生成页消费完 importedModel 后回调清空（避免重复触发） */
  const handleImportConsumed = useCallback(() => {
    setImportedModel(null);
  }, []);

  /** 训练完成后留在生成页，右侧预览立即展示结果；同时刷新隐藏中的模型/履历页 */
  const handleTrainingComplete = useCallback((_url: string | null, _isRefine: boolean) => {
    setArchiveRefreshTick((tick) => tick + 1);
  }, []);

  const handleOpenHistory = useCallback((uid?: string) => {
    setHistoryUid(uid);
    switchTab('history');
  }, [switchTab]);

  const items = [
    {
      key: 'generation',
      label: <span><ExperimentOutlined /> 3D 高斯生成</span>,
      children: (
        <OpenSplatGeneration
          active={activeTab === 'generation'}
          importedModel={importedModel}
          onImportConsumed={handleImportConsumed}
          onTrainingComplete={handleTrainingComplete}
          onTrainingStart={() => setTrainingStartedTick((v) => v + 1)}
        />
      ),
    },
    {
      key: 'models',
      label: <span><AppstoreOutlined /> {tf('模型列表')}</span>,
      children: <OpenSplatModels active={activeTab === 'models'} onImportRefine={handleImportRefine} onOpenHistory={handleOpenHistory} refreshTick={archiveRefreshTick} />,
    },
    {
      key: 'history',
      label: <span className="os-history-tab"><HistoryOutlined /> {tf('版本履历')}</span>,
      children: <ModelHistoryPanel initialUid={historyUid} embedded refreshTick={archiveRefreshTick} />,
    },
    {
      key: 'logs',
      label: <span><FileTextOutlined /> {tf('模型日志')}</span>,
      children: <OpenSplatLogs active={activeTab === 'logs'} trainingStartedTick={trainingStartedTick} logTabActivatedTick={logTabActivatedTick} />,
    },
  ];

  return (
    <div className="os-tabs-page">
      <style>{`
        .os-tabs-page { padding: 0; min-width: 0; }
        .os-tabs-page .ant-tabs-nav { margin-bottom: 8px !important; }
        .os-tabs-page .ant-tabs-nav::before { border-bottom: 1px solid #e5e7eb !important; }
        .os-tabs-page .ant-tabs-tab { padding: 7px 0 !important; font-size: 13px; }
        .os-tabs-page .ant-tabs-tab + .ant-tabs-tab { margin-left: 24px !important; }
        .os-tabs-page .ant-tabs-content-holder { min-width: 0; }
        .os-history-tab .anticon { color: #6366f1; }
        .os-tab-extra { display: flex; align-items: center; gap: 2px; }
        .os-tab-extra .ant-btn { height: 26px; padding: 0 8px; color: #64748b; font-size: 12px; }
        @media (max-width: 900px) {
          .os-tab-extra .ant-btn > span:last-child { display: none; }
        }
        @media (max-width: 700px) {
          .os-tabs-page .ant-tabs-tab + .ant-tabs-tab { margin-left: 14px !important; }
          .os-tabs-page .ant-tabs-tab { font-size: 12px; }
          .os-tab-extra { display: none; }
        }
      `}</style>
      <Tabs
        activeKey={activeTab}
        onChange={(key) => {
          if (key === 'history') setHistoryUid(undefined);
          switchTab(key);
        }}
        items={items}
        size="large"
        animated={false}
        destroyOnHidden={false}
        tabBarExtraContent={
          <div className="os-tab-extra">
            <Tooltip title="进入 4D 轨道录制，采集环绕素材">
              <Button type="text" size="small" icon={<VideoCameraOutlined />} onClick={() => navigate('/admin/media/orbit-capture')}>
                录制素材
              </Button>
            </Tooltip>
            <Tooltip title="打开开发知识库，检索训练经验与版本结论">
              <Button type="text" size="small" icon={<ReadOutlined />} onClick={() => navigate('/admin/dev-knowledge?models=1')}>
                开发知识
              </Button>
            </Tooltip>
          </div>
        }
      />
    </div>
  );
};

export default OpenSplatTabs;
