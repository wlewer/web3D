/**
 * 开源插件库 · 页面（probe-tech）
 * 页签 = 分类，网格 = 插件卡（名称 / 一句话 / 开源地址 / 本项目用法 / 状态 / 可复制代码）。
 * 真源在 probeTechSpec.ts，追加插件只需在该文件对应分类加一条，页面自动渲染。
 */
import { useMemo, useState } from 'react';
import { Card, Tabs, Tag, Typography, message, Space, Empty } from 'antd';
import { CopyOutlined, AppstoreOutlined, GithubOutlined } from '@ant-design/icons';
import { PLUGIN_CATEGORIES, PLUGIN_STATUS_LABEL, type PluginStatus, type PluginCard } from './probeTechSpec';
import './probeTech.css';

const { Title, Paragraph, Text } = Typography;

const STATUS_COLOR: Record<PluginStatus, string> = { 'in-use': 'green', reference: 'blue', watched: 'default' };

function PluginCardView({ plugin }: { plugin: PluginCard }) {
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
          <span>{plugin.name}</span>
          {plugin.origin === 'self-built' && <Tag color="magenta">自研</Tag>}
          <Tag color={STATUS_COLOR[plugin.status]}>{PLUGIN_STATUS_LABEL[plugin.status]}</Tag>
        </Space>
      }
      extra={plugin.repo ? <GithubOutlined className="pt-gh" title={plugin.repo} /> : undefined}
    >
      <Paragraph className="pt-summary" type="secondary">{plugin.summary}</Paragraph>
      {plugin.usage && (
        <div className="pt-usage"><Text type="secondary">用途：</Text>{plugin.usage}</div>
      )}
      {plugin.points && plugin.points.length > 0 && (
        <ul className="pt-points">
          {plugin.points.map((pt, i) => <li key={i}>{pt}</li>)}
        </ul>
      )}
      {plugin.code && (
        <div className="pt-code">
          <div className="pt-code__bar">
            <Text type="secondary" className="pt-code__lang">{plugin.code.lang}</Text>
            <button className="pt-code__copy" type="button" onClick={() => copy(plugin.code!.snippet)}>
              <CopyOutlined /> 复制
            </button>
          </div>
          <pre><code>{plugin.code.snippet}</code></pre>
        </div>
      )}
      {plugin.repo && <div className="pt-source">开源：{plugin.repo}</div>}
    </Card>
  );
}

export default function ProbeTechPage() {
  const [tab, setTab] = useState(PLUGIN_CATEGORIES[0].id);
  const active = useMemo(() => PLUGIN_CATEGORIES.find((c) => c.id === tab) ?? PLUGIN_CATEGORIES[0], [tab]);
  const totalPlugins = useMemo(() => PLUGIN_CATEGORIES.reduce((n, c) => n + c.plugins.length, 0), []);
  const selfBuiltCount = useMemo(
    () => PLUGIN_CATEGORIES.filter((c) => c.origin === 'self-built').reduce((n, c) => n + c.plugins.length, 0),
    [],
  );

  return (
    <div className="pt-page">
      <div className="pt-head">
        <Space align="center" size={10}>
          <AppstoreOutlined className="pt-head__icon" />
          <div>
            <Title level={4} style={{ margin: 0 }}>
              开源插件库
              <Text type="secondary" style={{ fontSize: 13, fontWeight: 400, marginLeft: 10 }}>
                {PLUGIN_CATEGORIES.length} 类 · {totalPlugins} 个插件
                <Tag color="magenta" style={{ marginLeft: 8 }}>自研 {selfBuiltCount}</Tag>
                <Tag style={{ marginLeft: 4 }}>开源 {totalPlugins - selfBuiltCount}</Tag>
              </Text>
            </Title>
            <Paragraph type="secondary" style={{ margin: '4px 0 0' }}>
              本项目调用 / 参考过的开源工具，按分类收纳为插件。以后有帮助的开源工具，在真源对应分类加一条即可。
            </Paragraph>
          </div>
        </Space>
      </div>

      <Tabs
        activeKey={tab}
        onChange={setTab}
        className="pt-tabs"
        items={PLUGIN_CATEGORIES.map((c) => ({ key: c.id, label: `${c.title} (${c.plugins.length})` }))}
      />

      <div className="pt-body">
        <Paragraph type="secondary" className="pt-subtitle">{active.subtitle}</Paragraph>
        {active.plugins.length === 0 ? (
          <Empty description="该分类暂无插件" />
        ) : (
          <div className="pt-grid">
            {active.plugins.map((plugin, i) => <PluginCardView key={i} plugin={plugin} />)}
          </div>
        )}
      </div>
    </div>
  );
}
