/**
 * 探针技术库 · 页面（probe-tech）
 * 可视化真源 probeTechSpec.ts：事件真实性分级 / 开源框架 / CDP 注入 / gizmo 拖拽法 / 拟人化进阶。
 * 供 agent 随时查阅、复制代码引用，自我提升探针真实度。
 */
import { useMemo, useState } from 'react';
import { Card, Tabs, Tag, Typography, message, Space, Empty } from 'antd';
import { CopyOutlined, ExperimentOutlined } from '@ant-design/icons';
import {
  PROBE_TECH_SECTIONS,
  PROBE_TECH_LEVEL_LABEL,
  PROBE_TECH_STATUS_LABEL,
  type ProbeLevel,
  type ProbeStatus,
  type ProbeTechCard,
} from './probeTechSpec';
import './probeTech.css';

const { Title, Paragraph, Text } = Typography;

const LEVEL_COLOR: Record<ProbeLevel, string> = { L3: 'green', L2: 'blue', L1: 'orange' };
const STATUS_COLOR: Record<ProbeStatus, string> = { proven: 'geekblue', reference: 'purple', caution: 'volcano' };

function CardBody({ card }: { card: ProbeTechCard }) {
  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).then(
      () => message.success('已复制'),
      () => message.warning('复制失败'),
    );
  };
  return (
    <Card
      size="small"
      className="pt-card"
      title={
        <Space size={6} wrap>
          <span>{card.title}</span>
          {card.level && <Tag color={LEVEL_COLOR[card.level]}>{PROBE_TECH_LEVEL_LABEL[card.level]}</Tag>}
          {card.status && <Tag color={STATUS_COLOR[card.status]}>{PROBE_TECH_STATUS_LABEL[card.status]}</Tag>}
        </Space>
      }
    >
      <Paragraph className="pt-summary" type="secondary">{card.summary}</Paragraph>
      {card.points && card.points.length > 0 && (
        <ul className="pt-points">
          {card.points.map((pt, i) => <li key={i}>{pt}</li>)}
        </ul>
      )}
      {card.code && (
        <div className="pt-code">
          <div className="pt-code__bar">
            <Text type="secondary" className="pt-code__lang">{card.code.lang}</Text>
            <button className="pt-code__copy" type="button" onClick={() => copy(card.code!.snippet)}>
              <CopyOutlined /> 复制
            </button>
          </div>
          <pre><code>{card.code.snippet}</code></pre>
        </div>
      )}
      {card.source && <div className="pt-source">出处：{card.source}</div>}
    </Card>
  );
}

export default function ProbeTechPage() {
  const [tab, setTab] = useState(PROBE_TECH_SECTIONS[0].id);
  const sections = PROBE_TECH_SECTIONS;
  const active = useMemo(() => sections.find((s) => s.id === tab) ?? sections[0], [sections, tab]);

  return (
    <div className="pt-page">
      <div className="pt-head">
        <Space align="center" size={10}>
          <ExperimentOutlined className="pt-head__icon" />
          <div>
            <Title level={4} style={{ margin: 0 }}>探针技术库</Title>
            <Paragraph type="secondary" style={{ margin: '4px 0 0' }}>
              让 agent 拿到最真实探针结果的输入注入真源 —— 事件真实性分级 / 开源框架 / CDP 命令族 / gizmo 拖拽法 / 拟人化进阶
            </Paragraph>
          </div>
        </Space>
      </div>

      <Tabs
        activeKey={tab}
        onChange={setTab}
        className="pt-tabs"
        items={sections.map((s) => ({ key: s.id, label: s.title }))}
      />

      <div className="pt-body">
        <Paragraph type="secondary" className="pt-subtitle">{active.subtitle}</Paragraph>
        {active.cards.length === 0 ? (
          <Empty description="暂无内容" />
        ) : (
          <div className="pt-grid">
            {active.cards.map((card, i) => <CardBody key={i} card={card} />)}
          </div>
        )}
      </div>
    </div>
  );
}
