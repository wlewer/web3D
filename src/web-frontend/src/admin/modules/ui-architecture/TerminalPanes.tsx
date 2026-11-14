/**
 * UI 架构库 · 终端专属面板
 * --------------------------------------------------------------------------
 * 后端看「接口契约」、手机端看「H5 规范」、全体看「终端差异矩阵」与「快捷调用」；
 * 「本系统架构」页签由 SystemArchPane.tsx 单独承载（全系统真实技术全景，所有视角可见）。
 * 内容全部读 uiArchitectureSpec.ts，不另存文案。
 */
import React from 'react';
import { Card, Col, Row, Table, Tag, Typography, Space } from 'antd';
import {
  ApiOutlined, MobileOutlined, ThunderboltOutlined, CheckCircleOutlined, AppstoreOutlined,
} from '@ant-design/icons';
import { InlineHint } from './InlineHint';
import {
  INTERFACE_CONTRACT, MOBILE_RULES, QUICK_ACTIONS, TERMINALS, TAB_KEYS,
  terminalProfile, type Terminal,
} from './uiArchitectureSpec';

const { Text } = Typography;

/** 页签 key → 中文名（矩阵表头用） */
export const TAB_LABEL: Record<string, string> = {
  overview: '架构总览', system: '本系统架构', stack: '技术栈', layers: '分层调用链', tokens: '设计 Token',
  components: '组件样板', mobile: '手机端 H5', contract: '接口契约', rules: '反例与索引',
};

/** 终端差异矩阵：一眼看清「哪个终端需要哪些页签」 */
export const TerminalMatrix: React.FC<{ active: Terminal }> = ({ active }) => (
  <div className="uia-matrix-wrap" style={{ marginTop: 14 }}>
    <div className="uia-section-title">
      <span>多终端视角差异（同一份真源，按视角过滤）</span>
      <span className="uia-section-extra">✅ = 该终端可见页签</span>
    </div>
    <Table
      rowKey="tab"
      size="small"
      pagination={false}
      scroll={{ x: 720 }}
      dataSource={TAB_KEYS.map((tab) => ({
        tab,
        label: TAB_LABEL[tab],
        ...Object.fromEntries(TERMINALS.filter((t) => t.key !== 'all')
          .map((t) => [t.key, t.tabs.includes(tab)])),
      }))}
      columns={[
        { title: '页签', dataIndex: 'label', key: 'label', width: 130, render: (v: string) => <b>{v}</b> },
        ...TERMINALS.filter((t) => t.key !== 'all').map((t) => ({
          title: t.label,
          dataIndex: t.key,
          key: t.key,
          align: 'center' as const,
          render: (ok: boolean) => ok
            ? <CheckCircleOutlined style={{ color: 'var(--uia-success)' }} />
            : <Text type="secondary">—</Text>,
        })),
      ]}
    />
    <InlineHint
      icon={<AppstoreOutlined />}
      text="设计决策：不拆多套页面"
      detail="拆成「后台版 / 手机版 / 后端版」三套页面必然产生三份规范、三处漂移。这里用一份真源 + 终端 Profile 过滤，视角切换只改变可见页签与样板，内容永不重复维护。"
    />
    <div style={{ marginTop: 10 }}>
      <Space direction="vertical" size={4}>
        {TERMINALS.filter((t) => t.key !== 'all').map((t) => (
          <Text key={t.key} type={t.key === active ? undefined : 'secondary'} style={{ fontSize: 12 }}>
            <Tag color={t.key === active ? 'blue' : 'default'}>{t.label}</Tag> {t.highlight}
          </Text>
        ))}
      </Space>
    </div>
  </div>
);

/** 后端视角：接口契约 */
export const ContractPane: React.FC = () => (
  <div>
    <InlineHint
      icon={<ApiOutlined />}
      text="后端不需要色板与组件样板，需要的是接口契约"
      detail="以下规则实测自项目代码与项目规范，写新接口 / 让 AI 生成接口时按此对齐，可避免 snake/camel 漂移、错误提示笼统、分页参数不一致等高频返工。"
    />
    <div className="uia-section-title" style={{ marginTop: 12 }}>接口契约清单</div>
    <Card className="uia-card" styles={{ body: { padding: 0 } }}>
      <Table
        rowKey="topic"
        size="middle"
        pagination={false}
        scroll={{ x: 800 }}
        dataSource={INTERFACE_CONTRACT}
        columns={[
          { title: '主题', dataIndex: 'topic', key: 'topic', width: 110, render: (v: string) => <b>{v}</b> },
          { title: '必须遵守', dataIndex: 'rule', key: 'rule', width: '46%' },
          {
            title: '示例 / 真源', key: 'example',
            render: (_: unknown, r: typeof INTERFACE_CONTRACT[number]) => (
              <Space direction="vertical" size={2}>
                <code className="uia-bad" style={{ color: 'var(--uia-text)' }}>{r.example}</code>
                <Text type="secondary" style={{ fontSize: 11 }}>{r.source}</Text>
              </Space>
            ),
          },
        ]}
      />
    </Card>
  </div>
);

/** 手机端视角：H5 规范 */
export const MobilePane: React.FC = () => (
  <div>
    <InlineHint
      tone="warning"
      icon={<MobileOutlined />}
      text="手机端 = 共享 H5 内核 + 小程序 / Capacitor / 鸿蒙三个原生薄壳"
      detail={
        '【v1.1 事实修正】移动端不止 H5：仓库实有原生微信小程序、Capacitor 8 App、鸿蒙 ArkTS 薄壳，' +
        '但都复用同一套 viewer26 H5 与 design-tokens.css，没有第二套 UI 设计体系。' +
        '交互形态按终端变体：禁 Table、触控目标 ≥44px、<768px 单列；小程序 web-view 必带 wb=1 且配 30s 看门狗。' +
        '各端完整技术构成见「本系统架构」页签。'
      }
    />
    <div className="uia-section-title" style={{ marginTop: 12 }}>必须 / 禁止对照</div>
    <Card className="uia-card" styles={{ body: { padding: 0 } }}>
      <Table
        rowKey="topic"
        size="middle"
        pagination={false}
        scroll={{ x: 680 }}
        dataSource={MOBILE_RULES}
        columns={[
          { title: '主题', dataIndex: 'topic', key: 'topic', width: 110, render: (v: string) => <b>{v}</b> },
          { title: '✅ 必须', dataIndex: 'rule', key: 'rule', width: '48%' },
          {
            title: '❌ 禁止', dataIndex: 'bad', key: 'bad',
            render: (v: string) => <code className="uia-bad">{v}</code>,
          },
        ]}
      />
    </Card>
  </div>
);

/** 快捷调用方式（放在「反例与索引」页签底部） */
export const QuickActionsPane: React.FC<{ terminal: Terminal }> = ({ terminal }) => {
  const p = terminalProfile(terminal);
  return (
    <div style={{ marginTop: 16 }}>
      <div className="uia-section-title">
        <span><ThunderboltOutlined /> 以后怎么调用这套规范</span>
        <span className="uia-section-extra">当前视角：{p.label}</span>
      </div>
      <Row gutter={[12, 12]}>
        {QUICK_ACTIONS.map((a) => (
          <Col key={a.key} xs={24} md={12} xl={8}>
            <Card className="uia-card uia-file" size="small" styles={{ body: { padding: 12 } }}>
              <div className="uia-file-label">{a.label}</div>
              <div style={{ margin: '6px 0' }}><code className="uia-bad" style={{ color: 'var(--uia-primary)' }}>{a.trigger}</code></div>
              <Text type="secondary" style={{ fontSize: 12 }}>{a.detail}</Text>
            </Card>
          </Col>
        ))}
      </Row>
    </div>
  );
};
