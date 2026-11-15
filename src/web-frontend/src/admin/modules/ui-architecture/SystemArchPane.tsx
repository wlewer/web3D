/**
 * UI 架构库 · 「本系统架构」独立页签（v1.1）
 * ==========================================================================
 * 回答一个问题：web3D 本系统到底跑在哪几种端、用了哪些前后端 / 移动端技术？
 * 与「技术栈」页签的分工：
 *   - 技术栈  = UI 规范速查（写后台页面时看，18 项）；
 *   - 本页签  = 全系统真实架构全景（架构评审 / 新人 / 复制给 AI 时看）。
 *
 * ★ 本组件不存任何技术清单：全部读 uiArchitectureSpec.ts 的
 *   SYSTEM_ENDPOINTS / SYSTEM_TECH / SYSTEM_LAYERS / SYSTEM_FLOWS（单一真源）。
 * ★ 沿用既有 UI 规范：容器/卡片取 antd + --uia-* Token，说明只用 InlineHint
 *   一行（不放全宽 Alert，避免把网格挤出首屏），完整信息收进 Tooltip。
 */
import React from 'react';
import { Card, Col, Row, Tag, Tooltip, Typography } from 'antd';
import { AppstoreOutlined, ClusterOutlined } from '@ant-design/icons';
import {
  SYSTEM_ENDPOINTS, SYSTEM_TECH, SYSTEM_LAYERS, SYSTEM_FLOWS,
  type SystemEndpoint, type SystemTechItem,
} from './uiArchitectureSpec';
import { InlineHint } from './InlineHint';

const { Text } = Typography;

/** 局部区块标题：与 UIArchitecturePage 的 uia-section-title 同款（不跨文件反向依赖） */
const Section: React.FC<{ title: string; extra?: string }> = ({ title, extra }) => (
  <div className="uia-section-title">
    <span>{title}</span>
    {extra && <span className="uia-section-extra">{extra}</span>}
  </div>
);

/** 状态色单一映射：在用=绿，实验/探针=橙，与全局 STATUS_COLOR 口径一致 */
const statusColor = (status: '在用' | '实验/探针') => (status === '在用' ? 'success' : 'warning');

/** 运行终端卡：UI 体系 / 技术构成 / 入口证据 / 关键约束 */
const EndpointCard: React.FC<{ e: SystemEndpoint }> = ({ e }) => (
  <Col xs={24} sm={12} md={8} xl={6}>
    <Card className="uia-card uia-sys-endpoint" size="small" styles={{ body: { padding: 14 } }}>
      <div className="uia-sys-head">
        <span className="uia-sys-name" title={e.name}>{e.name}</span>
        <Tag color={statusColor(e.status)}>{e.status}</Tag>
      </div>
      <div className="uia-sys-kind">{e.kind}</div>
      <div className="uia-sys-line"><span className="uia-sys-label">UI 体系</span>{e.uiSystem}</div>
      <div className="uia-sys-line"><span className="uia-sys-label">技术构成</span>{e.stack}</div>
      <Tooltip title={`入口 / 证据：${e.entry}`}>
        <div className="uia-sys-entry" title={e.entry}>{e.entry}</div>
      </Tooltip>
      <Tooltip title={<div className="uia-hint-tip">{e.note}</div>}>
        <Text type="secondary" className="uia-sys-note" title={e.note}>{e.note}</Text>
      </Tooltip>
    </Card>
  </Col>
);

/** 技术卡：版本 / 作用 / 证据文件 / 生效端数量（完整端列表收进 Tooltip） */
const TechCard: React.FC<{ t: SystemTechItem }> = ({ t }) => (
  <Col xs={24} sm={12} md={8} xl={6}>
    <Card className="uia-card uia-sys-tech" size="small" styles={{ body: { padding: 12 } }}>
      <div className="uia-sys-head">
        <span className="uia-sys-tech-name" title={t.name}>{t.name}</span>
        <Tooltip title={t.status === '在用' ? '生产链路在用' : '有真机/构建产物，但未作为正式发布端'}>
          <Tag color={t.status === '在用' ? 'blue' : 'orange'}>{t.version}</Tag>
        </Tooltip>
      </div>
      <div className="uia-sys-role" title={t.role}>{t.role}</div>
      <Tooltip title={`证据文件：${t.source}　·　生效终端：${t.terminals.join(' / ')}`}>
        <div className="uia-sys-source" title={t.source}>{t.source}</div>
      </Tooltip>
      <div className="uia-sys-terms">
        <Text type="secondary">生效 {t.terminals.length} 端</Text>
        {t.status === '实验/探针' && <Tag color="warning">实验/探针</Tag>}
      </div>
    </Card>
  </Col>
);

export const SystemArchPane: React.FC = () => (
  <div className="uia-system-pane">
    <InlineHint
      icon={<AppstoreOutlined />}
      text={`按代码实测：${SYSTEM_ENDPOINTS.length} 类运行终端 · ${SYSTEM_TECH.length} 项技术 · ${SYSTEM_FLOWS.length} 条关键链路`}
      detail={
        '本页签是 web3D 全系统真实技术架构全景：后台 Web / 前台 Web / 手机 H5 / 微信小程序 / Capacitor App / 鸿蒙 / viewer26 / 后端，' +
        '每项技术都带真实存在的证据文件路径，状态如实区分「在用」与「实验/探针」。' +
        '与「技术栈」页签互补：那里是 UI 规范速查（18 项），这里是全系统构成。' +
        '数据真源：uiArchitectureSpec.ts → SYSTEM_ENDPOINTS / SYSTEM_TECH / SYSTEM_FLOWS。'
      }
    />

    <Section
      title="运行终端 / 运行形态全景"
      extra={`${SYSTEM_ENDPOINTS.length} 类 · 前后端 + 手机端 + 原生壳`}
    />
    <Row gutter={[12, 12]}>
      {SYSTEM_ENDPOINTS.map((e) => <EndpointCard key={e.key} e={e} />)}
    </Row>

    <Section
      title="技术分层清单"
      extra={`${SYSTEM_TECH.length} 项 · ${SYSTEM_LAYERS.length} 层 · 每条带证据文件`}
    />
    {SYSTEM_LAYERS.map((layer) => {
      const items = SYSTEM_TECH.filter((t) => t.layer === layer);
      if (items.length === 0) return null;
      return (
        <div key={layer} className="uia-group">
          <div className="uia-group-label">
            <Tag color="geekblue">{layer}</Tag>
            <span className="uia-sys-group-count">{items.length} 项</span>
          </div>
          <Row gutter={[12, 12]}>
            {items.map((t) => <TechCard key={`${layer}-${t.name}`} t={t} />)}
          </Row>
        </div>
      );
    })}

    <Section title="关键调用链" extra={`${SYSTEM_FLOWS.length} 条 · 请求与数据怎么走`} />
    <Row gutter={[12, 12]}>
      {SYSTEM_FLOWS.map((f) => (
        <Col key={f.name} xs={24} md={12}>
          <Card className="uia-card uia-sys-flow" size="small" styles={{ body: { padding: 12 } }}>
            <div className="uia-sys-flow-name"><ClusterOutlined /> {f.name}</div>
            <code className="uia-sys-flow-path">{f.path}</code>
            <Text type="secondary" className="uia-sys-note">{f.note}</Text>
            <Tooltip title={`证据：${f.source}`}>
              <div className="uia-sys-source" title={f.source}>{f.source}</div>
            </Tooltip>
          </Card>
        </Col>
      ))}
    </Row>

    <InlineHint
      tone="warning"
      text="改依赖先核对证据文件再同步 SYSTEM_*；新增终端必须如实标 status"
      detail={
        '「本系统架构」页签是权威全景，「技术栈」页签只保留 UI 侧速查（版本由 TECH_STACK 派生，不重复维护）。' +
        '引入新依赖 / 新终端时：① 先确认代码里真的有调用点；② 在 SYSTEM_TECH / SYSTEM_ENDPOINTS 补条目并写 source 证据路径；' +
        '③ 未正式发布的端标「实验/探针」；④ 同步 buildAiContext 与 buildSpecJson 会自动带上（同源，无需另改）。'
      }
    />
  </div>
);

export default SystemArchPane;
