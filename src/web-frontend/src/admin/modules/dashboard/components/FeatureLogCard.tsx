/**
 * 最新功能 / 最近交付（仪表盘右下四块之一）
 * 口径：只列**已上线**的、对后台使用者有用的能力，不是营销文案；按日期倒序，细线滚动。
 * 维护：新功能上线时在 FEATURES 顶部加一条（日期 + 一句话 + 影响范围）。
 */
import React from 'react';
import { Card, Space, Tag, Typography } from 'antd';
import { RocketOutlined } from '@ant-design/icons';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

interface Feature { d: string; t: string; scope: string; hot?: boolean }

const FEATURES: Feature[] = [
  { d: '11-12', t: '上传向导旋转工具改为官方 PlayCanvas Gizmo', scope: '上传/摆正', hot: true },
  { d: '11-12', t: '仪表盘四块布局：日程日历、待办、最近模型、最新功能', scope: '仪表盘', hot: true },
  { d: '11-12', t: '通知中心按 紧急 / 重要 / 提示 归类', scope: '顶栏通知', hot: true },
  { d: '11-12', t: '技术雷达纳入 fork 仓库，6 格网格 + 巡检异常时间轴', scope: '仪表盘' },
  { d: '11-11', t: '上传向导：步骤置顶、队列下移、设备三图标、世界网格', scope: '上传/预览' },
  { d: '11-10', t: '中断续传上服务端 + 缺海报阻断发布（前后端同口径）', scope: '上传/发布' },
  { d: '11-10', t: '模型类型字典可维护（新增/改名/排序/停用）', scope: '模型管理' },
  { d: '11-09', t: 'Viewer30 引擎接入后台引擎管理（可绑定）', scope: '引擎管理' },
  { d: '11-08', t: '碰撞复审回写 + 只读审计脚本', scope: '碰撞/巡检' },
];

const FeatureLogCard: React.FC = () => (
  <Card
    data-block="features"
    size="small"
    style={{ height: '100%', minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', borderTop: '2px solid #722ed1' }}
    styles={{ body: { padding: '10px 12px', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 } }}
    title={(
      <Space size={6}>
        <span style={{ width: 20, height: 20, borderRadius: 6, background: '#722ed11a', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#722ed1', fontSize: 12 }}><RocketOutlined /></span>
        <b style={{ fontSize: 13 }}>{tf('最新功能')}</b>
        <Text type="secondary" style={{ fontSize: 11, fontWeight: 400 }}>{tf('已上线')}</Text>
      </Space>
    )}
  >
    <div className="slim-scroll" style={{ overflow: 'auto', maxHeight: 300, paddingRight: 2 }}>
      {FEATURES.map((f, i) => (
        <div
          key={`${f.d}-${f.t}`}
          style={{ display: 'flex', gap: 8, padding: '6px 0', borderTop: i === 0 ? 'none' : '1px solid #f5f5f5' }}
        >
          <span style={{ flex: 'none', width: 34, fontSize: 11, color: '#bfbfbf', fontVariantNumeric: 'tabular-nums', paddingTop: 1 }}>{f.d}</span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 12.5, lineHeight: '17px', color: '#262626' }}>
              {f.hot && <Tag color="purple" style={{ marginInlineEnd: 4, fontSize: 10, lineHeight: '15px' }}>{tf('新')}</Tag>}
              {f.t}
            </div>
            <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 1 }}>{tf(f.scope)}</div>
          </div>
        </div>
      ))}
    </div>
  </Card>
);

export default FeatureLogCard;
