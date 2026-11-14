/**
 * UI 架构库（后台）· 网格化规范入口
 * ==========================================================================
 * 路由 /admin/ui-architecture，与「模板库」(/admin/dashboard-templates) 同级。
 *
 * ★ 本页不存任何规范文案：全部读 uiArchitectureSpec.ts（单一真源）。
 * ★ 本页自身即为规范活样板：容器色/边框/文字色全部取自 theme.useToken()，
 *   不写 #fff 等魔法值，light/dark 自动跟随 AdminThemeProvider。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Tabs, Row, Col, Card, Tag, Typography, Button, Segmented, message,
  theme, Tooltip, Table, Modal,
} from 'antd';
import {
  CheckCircleOutlined, CloseCircleOutlined, CopyOutlined, CodeOutlined,
  AppstoreOutlined, TableOutlined, TagOutlined, LayoutOutlined, ControlOutlined,
  IdcardOutlined, FormOutlined, ThunderboltOutlined, FileTextOutlined,
  ApiOutlined, MobileOutlined, InfoCircleOutlined, ClusterOutlined,
} from '@ant-design/icons';
import {
  UI_ARCH_META, DECISIONS, TECH_STACK, LAYERS, DESIGN_TOKENS, COMPONENT_SPECS,
  ANTI_PATTERNS, SOURCE_FILES, NEW_PAGE_CHECKLIST, QUICK_ACTIONS,
  parseTerminal, terminalProfile, buildAiContext, buildSpecJson,
  type TechGroup, type TokenEntry, type Terminal, type TabKey,
} from './uiArchitectureSpec';
import { ComponentPreview } from './ComponentPreviews';
import { UiSpecToolbar, TerminalFilter } from './UiSpecToolbar';
import { TerminalMatrix, ContractPane, MobilePane, QuickActionsPane } from './TerminalPanes';
import { InlineHint } from './InlineHint';
import { SystemArchPane } from './SystemArchPane';
import './uiArchitecture.css';

const readParams = () => new URLSearchParams(
  typeof window === 'undefined' ? '' : window.location.search,
);

const { Title, Text } = Typography;

const SPEC_ICON: Record<string, React.ReactNode> = {
  page: <LayoutOutlined />, grid: <AppstoreOutlined />, table: <TableOutlined />,
  tag: <TagOutlined />, card: <IdcardOutlined />, form: <FormOutlined />,
  button: <ControlOutlined />,
};

/** 小标题：统一每个区块的标题样式 */
const SectionTitle: React.FC<{ children: React.ReactNode; extra?: React.ReactNode }> = ({ children, extra }) => (
  <div className="uia-section-title">
    <span>{children}</span>
    {extra && <span className="uia-section-extra">{extra}</span>}
  </div>
);

/** Token 网格：色板 / 尺寸通用卡片 */
const TokenGrid: React.FC<{ items: TokenEntry[]; swatch?: boolean }> = ({ items, swatch }) => (
  <Row gutter={[12, 12]}>
    {items.map((t) => (
      <Col key={t.name} xs={12} sm={8} md={6} xl={4}>
        <div className="uia-token-card">
          {swatch && <span className="uia-swatch" style={{ background: t.value }} />}
          <div className="uia-token-name" title={t.name}>{t.name}</div>
          <div className="uia-token-value">{t.value}</div>
          {t.note && <div className="uia-token-note" title={t.note}>{t.note}</div>}
        </div>
      </Col>
    ))}
  </Row>
);

export const UIArchitecturePage: React.FC = () => {
  const { token } = theme.useToken();
  const [msg, ctxHolder] = message.useMessage();
  // URL 深链：?terminal=admin-web&tab=components&spec=table —— 可存书签，也可由 AI 直接给链接
  const [terminal, setTerminal] = useState<Terminal>(() => parseTerminal(readParams().get('terminal')));
  const [activeTab, setActiveTab] = useState<string>(() => readParams().get('tab') || 'overview');
  const [activeSpec, setActiveSpec] = useState<string>(() => readParams().get('spec') || 'table');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const profile = terminalProfile(terminal);

  // ★ 规范示范：颜色一律取自 antd Token，注入为局部 CSS 变量，light/dark 自动适配
  const rootVars = {
    '--uia-surface': token.colorBgContainer,
    '--uia-border': token.colorBorderSecondary,
    '--uia-text': token.colorText,
    '--uia-text-sub': token.colorTextSecondary,
    '--uia-primary': token.colorPrimary,
    '--uia-error': token.colorError,
    '--uia-success': token.colorSuccess,
    '--uia-warning': token.colorWarning,
    '--uia-hover': token.colorFillAlter,
    '--uia-radius': `${token.borderRadiusLG}px`,
  } as React.CSSProperties;

  const groups = useMemo<TechGroup[]>(
    () => Array.from(new Set(TECH_STACK.map((t) => t.group))), [],
  );
  const visibleSpecs = COMPONENT_SPECS.filter((s) => profile.specKeys.includes(s.key));
  const spec = visibleSpecs.find((s) => s.key === activeSpec)
    ?? visibleSpecs[0] ?? COMPONENT_SPECS[0];

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      msg.success('代码已复制，可直接粘贴到新页面');
    } catch {
      msg.warning('浏览器拒绝了剪贴板访问，请手动选中代码');
    }
  };

  /** 一键复制「当前终端视角」的完整规范给 AI —— 以后最高频的调用方式 */
  const copyAiContext = async () => {
    try {
      await navigator.clipboard.writeText(buildAiContext(terminal));
      msg.success(`已复制「${profile.label}」规范（Markdown），粘给 AI 即可按规范产出界面`);
    } catch {
      msg.warning('浏览器拒绝剪贴板访问，可改用「导出 JSON」');
    }
  };

  /** 导出结构化真源：后端 Python / 手机端 / 其它 Agent 都能读，且与页面同源不漂移 */
  const exportJson = () => {
    const blob = new Blob([buildSpecJson()], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'web3d-ui-architecture.spec.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    msg.success('结构化规范已导出（JSON）');
  };

  /** 切换终端视角：若当前页签在新视角不可见，自动落到第一个可见页签 */
  const changeTerminal = (t: Terminal) => {
    const p = terminalProfile(t);
    setTerminal(t);
    if (!p.tabs.includes(activeTab as TabKey)) setActiveTab(p.tabs[0]);
    if (p.specKeys.length && !p.specKeys.includes(activeSpec)) setActiveSpec(p.specKeys[0]);
  };

  // URL 与状态双向同步（replaceState 不触发路由跳转，不影响 AdminApp 的 pathname 解析）
  useEffect(() => {
    const p = readParams();
    p.set('terminal', terminal);
    p.set('tab', activeTab);
    p.set('spec', activeSpec);
    window.history.replaceState(null, '', `${window.location.pathname}?${p.toString()}`);
  }, [terminal, activeTab, activeSpec]);

  // 页面内快捷键：1~9 切页签（2 = 本系统架构）/ C 复制当前样板 / G 复制给 AI / ? 打开说明
  // 输入框内不拦截，避免影响正常编辑；全局 Ctrl/⌘+Shift+U 由 UiSpecQuickAccess 处理。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[1-9]$/.test(e.key)) {
        const next = profile.tabs[Number(e.key) - 1];
        if (next) { setActiveTab(next); e.preventDefault(); }
      } else if (e.key.toLowerCase() === 'c' && activeTab === 'components') {
        void navigator.clipboard.writeText(spec.code.join('\n'))
          .then(() => msg.success('当前样板代码已复制'))
          .catch(() => msg.warning('浏览器拒绝剪贴板访问'));
        e.preventDefault();
      } else if (e.key.toLowerCase() === 'g') {
        void copyAiContext();
        e.preventDefault();
      } else if (e.key === '?') {
        setShortcutsOpen(true);
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, activeTab, spec, terminal]);

  /** ① 架构总览：选型结论 */
  const overview = (
    <div>
      <InlineHint icon={<ThunderboltOutlined />} text={UI_ARCH_META.summary} detail={UI_ARCH_META.summary} />
      <SectionTitle extra={`${DECISIONS.length} 条决策`}>技术选型结论（为什么是 Ant Design，而不是 TDesign / Flutter）</SectionTitle>
      <Row gutter={[16, 16]}>
        {DECISIONS.map((d) => (
          <Col key={d.topic} xs={24} md={12} xl={8}>
            <Card className="uia-card uia-decision" styles={{ body: { padding: 16 } }}>
              <div className="uia-decision-head">
                <span className="uia-decision-topic">{d.topic}</span>
                <Tag color={d.verdict === 'adopt' ? 'success' : d.verdict === 'keep' ? 'blue' : 'default'}>
                  {d.verdict === 'adopt' ? '采纳' : d.verdict === 'keep' ? '保持' : '不引入'}
                </Tag>
              </div>
              <div className="uia-decision-conclusion">{d.conclusion}</div>
              {/* 长说明默认截 3 行，避免撑高整行卡片；全文收进 Tooltip，信息不丢 */}
              <Tooltip title={<div className="uia-hint-tip">{d.reason}</div>}>
                <Text type="secondary" className="uia-decision-reason" title={d.reason}>{d.reason}</Text>
              </Tooltip>
            </Card>
          </Col>
        ))}
      </Row>
      <TerminalMatrix active={terminal} />
    </div>
  );

  /** ② 技术栈网格 */
  const stack = (
    <div>
      <SectionTitle extra={`${TECH_STACK.length} 项 · UI 速查 · 实测自 package.json`}>UI 相关技术栈（全系统全景见「本系统架构」页签）</SectionTitle>
      {groups.map((g) => (
        <div key={g} className="uia-group">
          <div className="uia-group-label"><Tag color="geekblue">{g}</Tag></div>
          <Row gutter={[12, 12]}>
            {TECH_STACK.filter((t) => t.group === g).map((t) => (
              <Col key={t.name} xs={24} sm={12} md={8} xl={6}>
                <Card className="uia-card uia-tech" size="small" styles={{ body: { padding: 14 } }}>
                  <div className="uia-tech-head">
                    <span className="uia-tech-name">{t.name}</span>
                    <Tag>{t.version}</Tag>
                  </div>
                  <div className="uia-tech-role">{t.role}</div>
                  <Tooltip title={t.source}>
                    <Text type="secondary" className="uia-tech-source">{t.source}</Text>
                  </Tooltip>
                </Card>
              </Col>
            ))}
          </Row>
        </div>
      ))}
    </div>
  );

  /** ③ 分层与调用链 */
  const layers = (
    <div>
      <SectionTitle extra="从上到下即一次页面渲染的调用链">UI 分层架构</SectionTitle>
      <Row gutter={[12, 12]}>
        {LAYERS.map((l) => (
          <Col key={l.order} xs={24} md={12} xl={6}>
            <Card className="uia-card uia-layer" size="small" styles={{ body: { padding: 14 } }}>
              <div className="uia-layer-head">
                <span className="uia-layer-no">{String(l.order).padStart(2, '0')}</span>
                <span className="uia-layer-name">{l.layer}</span>
              </div>
              <div className="uia-layer-file" title={l.file}>{l.file}</div>
              <div className="uia-layer-duty">{l.duty}</div>
              <div className="uia-layer-calls">{l.calls}</div>
            </Card>
          </Col>
        ))}
      </Row>
    </div>
  );

  /** ④ 设计 Token */
  const tokens = (
    <div>
      <SectionTitle extra="真源：core/config/theme.ts + styles/design-tokens.css">色板（禁止硬编码，一律取 Token）</SectionTitle>
      <TokenGrid items={DESIGN_TOKENS.colors} swatch />
      <SectionTitle extra="antd fontSize / Table.fontSize">字号与行高</SectionTitle>
      <TokenGrid items={DESIGN_TOKENS.typography} />
      <SectionTitle extra="4 / 6 / 8 / 10 / 16">圆角</SectionTitle>
      <TokenGrid items={DESIGN_TOKENS.radius} />
      <SectionTitle extra="8 / 12 / 16 / 24">间距</SectionTitle>
      <TokenGrid items={DESIGN_TOKENS.spacing} />
      <SectionTitle extra="28 / 34 / 40">控件高度与表格单元格</SectionTitle>
      <TokenGrid items={DESIGN_TOKENS.control} />
      <InlineHint
        tone="warning"
        text="禁止硬编码：颜色一律取 theme.useToken()，CSS 用全局变量"
        detail="组件内用 theme.useToken() 取色（本页即示范）；CSS 里用 var(--uia-*) 或 styles/design-tokens.css 的全局变量。禁止出现 #1890ff、padding: 13px、borderRadius: 7px 这类魔法值。"
      />
    </div>
  );

  /** ⑤ 组件规范样板（Table / Tag / 卡片 …）—— 用户最常返工的部分 */
  const components = (
    <div>
      <SectionTitle extra={`${COMPONENT_SPECS.length} 套样板 · 规则 + 代码 + 真实预览`}>列表 / 标签 / 组件设计规范</SectionTitle>
      <div className="uia-segmented-wrap">
        <Segmented
          value={activeSpec}
          onChange={(v) => setActiveSpec(v as string)}
          options={visibleSpecs.map((s) => ({
            label: <span className="uia-seg-label">{SPEC_ICON[s.key]}{s.name}</span>,
            value: s.key,
          }))}
        />
      </div>
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={10}>
          <Card
            className="uia-card"
            title={<span><CheckCircleOutlined /> 必须遵守</span>}
            styles={{ body: { padding: 16 } }}
          >
            <div className="uia-spec-summary">{spec.summary}</div>
            <ol className="uia-rule-list">
              {spec.rules.map((r, i) => <li key={i}>{r}</li>)}
            </ol>
            <Tooltip title={spec.source}>
              <Text type="secondary" className="uia-tech-source">真源：{spec.source}</Text>
            </Tooltip>
          </Card>
        </Col>
        <Col xs={24} xl={14}>
          <Card
            className="uia-card"
            title={<span><AppstoreOutlined /> 真实渲染（antd 原生 + 主题 Token）</span>}
            styles={{ body: { padding: 16 } }}
          >
            <div className="uia-preview"><ComponentPreview specKey={spec.key} /></div>
          </Card>
        </Col>
        <Col span={24}>
          <Card
            className="uia-card"
            title={<span><CodeOutlined /> 可复制样板代码</span>}
            extra={
              <Button size="small" icon={<CopyOutlined />} onClick={() => copyCode(spec.code.join('\n'))}>
                复制代码
              </Button>
            }
            styles={{ body: { padding: 0 } }}
          >
            <pre className="uia-code">{spec.code.join('\n')}</pre>
          </Card>
        </Col>
      </Row>
    </div>
  );

  /** ⑥ 反例清单 / 文件索引 / 新增页面清单 —— 用 Table 呈现，本身就是规范样板 */
  const rules = (
    <div>
      <SectionTitle extra={`${ANTI_PATTERNS.length} 条禁止项`}>反例清单（设计返工高发区）</SectionTitle>
      <Card className="uia-card" styles={{ body: { padding: 0 } }}>
        <Table
          rowKey="bad"
          size="middle"
          pagination={false}
          scroll={{ x: 700 }}
          dataSource={ANTI_PATTERNS}
          columns={[
            {
              title: <span><CloseCircleOutlined /> 禁止写法</span>, dataIndex: 'bad', key: 'bad', width: '32%',
              render: (v: string) => <code className="uia-bad">{v}</code>,
            },
            {
              title: '为什么', dataIndex: 'why', key: 'why', width: '34%',
              render: (v: string) => <Text type="secondary">{v}</Text>,
            },
            { title: <span><CheckCircleOutlined /> 统一改成</span>, dataIndex: 'fix', key: 'fix' },
          ]}
        />
      </Card>

      <SectionTitle extra={`${SOURCE_FILES.length} 个文件`}>规范文件索引（改规范从这里入手）</SectionTitle>
      <Row gutter={[12, 12]}>
        {SOURCE_FILES.map((f) => (
          <Col key={f.path} xs={24} md={12} xl={8}>
            <Card className="uia-card uia-file" size="small" styles={{ body: { padding: 12 } }}>
              <div className="uia-file-label"><FileTextOutlined /> {f.label}</div>
              <div className="uia-file-path" title={f.path}>{f.path}</div>
              <Text type="secondary" style={{ fontSize: 12 }}>{f.duty}</Text>
            </Card>
          </Col>
        ))}
      </Row>

      <SectionTitle extra="新增后台页面必做">落地清单</SectionTitle>
      <Card className="uia-card" styles={{ body: { padding: 16 } }}>
        <ol className="uia-rule-list">
          {NEW_PAGE_CHECKLIST.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      </Card>
      <QuickActionsPane terminal={terminal} />
    </div>
  );

  const tabItems = [
    { key: 'overview', label: <span><ThunderboltOutlined /> 架构总览</span>, children: overview },
    { key: 'system', label: <span><ClusterOutlined /> 本系统架构</span>, children: <SystemArchPane /> },
    { key: 'stack', label: <span><AppstoreOutlined /> 技术栈</span>, children: stack },
    { key: 'layers', label: <span><LayoutOutlined /> 分层调用链</span>, children: layers },
    { key: 'tokens', label: <span><ControlOutlined /> 设计 Token</span>, children: tokens },
    { key: 'components', label: <span><TableOutlined /> 组件样板</span>, children: components },
    { key: 'mobile', label: <span><MobileOutlined /> 手机端 H5</span>, children: <MobilePane /> },
    { key: 'contract', label: <span><ApiOutlined /> 接口契约</span>, children: <ContractPane /> },
    { key: 'rules', label: <span><FileTextOutlined /> 反例与索引</span>, children: rules },
  ];

  // 终端视角只过滤「可见页签」，规范数据仍是同一份（不拆多套页面，避免漂移）
  const visibleTabs = tabItems.filter((t) => profile.tabs.includes(t.key as TabKey));
  const currentTab = visibleTabs.some((t) => t.key === activeTab) ? activeTab : visibleTabs[0]?.key;

  return (
    <div className="uia-page" style={rootVars}>
      {ctxHolder}
      {/* v1.2 单行导航：页头 = 元信息 + 筛选 + 动作；页签条 = 唯一一排主导航。
          筛选器不能放进 Tabs extra（会占 229px，把 9 个页签挤成两排）。 */}
      <div className="uia-header">
        <div className="uia-header-left">
          <Title level={4} style={{ margin: 0, fontSize: 16, lineHeight: '22px' }}>UI 架构库</Title>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {UI_ARCH_META.version} · {UI_ARCH_META.updatedAt}
          </Text>
          <Tag color="purple">React 18 + Ant Design 5</Tag>
          <Tooltip title="本系统技术架构（前后端 / 手机端 / 3D 引擎）· UI 分层 · 设计 Token · Table / 标签 / 组件统一规范。下方胶囊是唯一主导航；页头「适用终端」只是筛选，动作按钮在同一行右侧。">
            <InfoCircleOutlined className="uia-header-info" />
          </Tooltip>
        </div>
        <div className="uia-header-controls">
          <TerminalFilter terminal={terminal} onTerminalChange={changeTerminal} />
          <UiSpecToolbar
            onCopyAi={() => void copyAiContext()}
            onExportJson={exportJson}
            onShowShortcuts={() => setShortcutsOpen(true)}
          />
        </div>
      </div>
      <Tabs
        className="uia-tabs"
        activeKey={currentTab}
        onChange={setActiveTab}
        items={visibleTabs}
        destroyInactiveTabPane
        tabBarExtraContent={{
          right: (
            <Tooltip title={
              <div className="uia-hint-tip">
                <b>当前视角：{profile.label}</b> · {profile.desc}
                <br /><br />按「适用终端」筛选，只显示相关的 {visibleTabs.length} / {tabItems.length} 个页签；选「全部」查看完整规范。页签顺序固定，数字键按当前可见顺序切换。
                <br /><br />{profile.highlight}
              </div>
            }>
              <span className="uia-tab-extra">
                <InfoCircleOutlined />
                <span className="uia-tab-extra-text">已筛出 {visibleTabs.length} / {tabItems.length} 页</span>
              </span>
            </Tooltip>
          ),
        }}
      />
      <Modal
        open={shortcutsOpen}
        onCancel={() => setShortcutsOpen(false)}
        footer={null}
        width={720}
        title="快捷调用方式（以后不用翻页面）"
      >
        <Table
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={QUICK_ACTIONS}
          columns={[
            { title: '能力', dataIndex: 'label', key: 'label', width: 130, render: (v: string) => <b>{v}</b> },
            { title: '触发方式', dataIndex: 'trigger', key: 'trigger', width: 220, render: (v: string) => <code className="uia-bad" style={{ color: 'var(--uia-primary)' }}>{v}</code> },
            { title: '说明', dataIndex: 'detail', key: 'detail' },
          ]}
        />
        <div style={{ marginTop: 12 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            页头「适用终端」是筛选，下方胶囊页签是唯一主导航。页内快捷键：数字 1~9 切页签（2 = 本系统架构）· C 复制当前样板 · G 复制给 AI · ? 打开本说明。
            输入框聚焦时全部不拦截，不影响正常编辑。
          </Text>
        </div>
      </Modal>
    </div>
  );
};

export default UIArchitecturePage;
