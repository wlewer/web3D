/**
 * 模板库（后台）· 多页签
 * ==========================================================================
 * 页签：大屏模板（原看板模板库）/ 海报 / 视频 / 展签
 *
 * ★ 为什么要合到一个页面（2026-11-08 用户诉求）：
 *   「把海报、视频、展签模板列表都在这里加好页签维护，以后这里都编辑内容信息充实，
 *    方便编辑器动态调用」——模板库是**一个库**，四类只是 kind 不同；分成四个页面后
 *    作者要记四个入口，编辑器又要对接四套清单，必然漂移。
 *
 * ★ 数据来源：
 *   · 大屏：静态 100 套精选 10 套（`dashboardTemplates.ts`，只读，用于"连接跳转/资产化"）
 *   · 海报/视频/展签：后端 `template-packs`（JSON 存储，可增删改 + 启停），
 *     与编辑器「组件库」同源 —— 后台改完，编辑器下次打开即生效。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Card, Row, Col, Image, Tag, Tabs, Drawer, Button, Typography, Space, Empty, Segmented, Tooltip,
} from 'antd';
import {
  EyeOutlined, ApiOutlined, EditOutlined, ExportOutlined, AppstoreOutlined,
  PictureOutlined, VideoCameraOutlined, TagsOutlined, IdcardOutlined,
} from '@ant-design/icons';
import {
  DASHBOARD_TEMPLATES, templateIndexUrl, templatePosterUrl, type DashboardTemplate,
} from './dashboardTemplates';
import { TemplatePacksPanel } from './TemplatePacksPanel';
import { listPacks } from './templatePacksApi';
import './templateLibrary.css';
import { tf } from '@/i18n/dict';

const { Paragraph, Text } = Typography;

/** 生成「资产化插件清单」预览（对接 DSH-EChart 动态数据看板设计 v1.0） */
function buildPluginManifest(t: DashboardTemplate) {
  return {
    id: `template.${t.id}`,
    name: t.name,
    category: 'template',
    version: '1.0.0',
    thumbnail: templatePosterUrl(t),
    source: `dashboard-templates/${t.folder}/index.html`,
    tags: [t.category],
    layout: 'layout.json（版式树，待资产化）',
    theme: 'theme.json（皮肤变量，待资产化）',
    reusedComponents: ['layout.container', 'basic-ui.title-block', 'custom.kpi-card', 'chart.echart-*'],
  };
}

const CategoryColors: Record<string, string> = {
  指挥中心: 'magenta',
  地图可视化: 'red',
  通用监控: 'volcano',
  通用模版: 'orange',
  设备监测: 'gold',
  交通管控: 'lime',
  车联网: 'green',
  统计中心: 'cyan',
  北斗地图: 'blue',
  农业指挥: 'geekblue',
};

/** 大屏模板：网格 + 抽屉（连接跳转 / 插件清单 / 进编辑器）—— 原页面能力原样保留 */
function ScreenTemplatesPane() {
  const [active, setActive] = useState<DashboardTemplate | null>(null);
  const [filter, setFilter] = useState<string>('全部');

  const categories = useMemo(() => {
    const set = new Set(DASHBOARD_TEMPLATES.map((t) => t.category));
    return ['全部', ...Array.from(set)];
  }, []);

  const list = useMemo(
    () => (filter === '全部' ? DASHBOARD_TEMPLATES : DASHBOARD_TEMPLATES.filter((t) => t.category === filter)),
    [filter],
  );

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <Segmented options={categories} value={filter} onChange={(v) => setFilter(v as string)} />
      </div>

      {list.length === 0 ? (
        <Empty description={tf('该分类暂无模板')} style={{ marginTop: 80 }} />
      ) : (
        <Row gutter={[20, 20]}>
          {list.map((t) => (
            <Col key={t.id} xs={24} sm={12} md={8} lg={6} xl={4}>
              <Card
                hoverable
                onClick={() => setActive(t)}
                styles={{ body: { padding: 12 } }}
                cover={
                  <div style={{ height: 150, overflow: 'hidden', background: '#0b1d3a', position: 'relative' }}>
                    <Image
                      src={templatePosterUrl(t)}
                      alt={t.name}
                      height={150}
                      width="100%"
                      preview={false}
                      style={{ objectFit: 'cover' }}
                      fallback="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='80'%3E%3Crect width='100' height='80' fill='%230b1d3a'/%3E%3Ctext x='50' y='45' fill='%2388a' font-size='10' text-anchor='middle'%3E海报加载中%3C/text%3E%3C/svg%3E"
                    />
                  </div>
                }
              >
                <Card.Meta
                  title={<Tooltip title={t.name}><span style={{ fontSize: 14 }}>{t.name}</span></Tooltip>}
                  description={
                    <Space direction="vertical" size={6} style={{ width: '100%' }}>
                      <Tag color={CategoryColors[t.category] ?? 'default'}>{t.category}</Tag>
                      <Text type="secondary" ellipsis style={{ fontSize: 12 }}>{t.description}</Text>
                    </Space>
                  }
                />
              </Card>
            </Col>
          ))}
        </Row>
      )}

      <Drawer
        title={active ? active.name : ''}
        width={760}
        open={!!active}
        onClose={() => setActive(null)}
        destroyOnHidden
        extra={
          <Button type="link" icon={<ExportOutlined />} href={active ? templateIndexUrl(active) : undefined} target="_blank">
            新窗口打开
          </Button>
        }
      >
        {active && (
          <Tabs
            defaultActiveKey="jump"
            items={[
              {
                key: 'jump',
                label: <span><EyeOutlined /> {tf('连接跳转')}</span>,
                children: (
                  <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    <Paragraph type="secondary">
                      直接加载模板原生 <Text code>index.html</Text>（含内置 CSS/JS/图片），所见即买来的原始大屏效果。
                    </Paragraph>
                    <Button type="primary" icon={<EyeOutlined />} href={templateIndexUrl(active)} target="_blank">
                      在浏览器新页面打开大屏
                    </Button>
                    <div style={{ border: '1px solid #2a3b5c', borderRadius: 8, overflow: 'hidden', background: '#000', height: 420 }}>
                      <iframe
                        title={active.name}
                        src={templateIndexUrl(active)}
                        style={{ width: '100%', height: '100%', border: 'none', background: '#000' }}
                      />
                    </div>
                  </Space>
                ),
              },
              {
                key: 'plugin',
                label: <span><ApiOutlined /> {tf('插件')}</span>,
                children: (
                  <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    <Paragraph type="secondary">
                      按《DSH-EChart 动态数据看板设计 v1.0》，该静态模板资产化后会注册为一个「模板插件」，由编辑器一键套用。以下为预览清单：
                    </Paragraph>
                    <pre style={{ background: '#0f1830', color: '#9fd0ff', padding: 16, borderRadius: 8, fontSize: 12, overflowX: 'auto', maxHeight: 360 }}>
                      {JSON.stringify(buildPluginManifest(active), null, 2)}
                    </pre>
                    <Tooltip title={tf('资产化流水线（AI 反解 HTML→layout.json/theme.json）将在后续版本开放')}>
                      <Button icon={<ApiOutlined />} disabled>{tf('注册为模板插件（待开发）')}</Button>
                    </Tooltip>
                  </Space>
                ),
              },
              {
                key: 'editor',
                label: <span><EditOutlined /> {tf('编辑器')}</span>,
                children: (
                  <Space direction="vertical" size={12} style={{ width: '100%' }}>
                    <Paragraph type="secondary">
                      已接入可视化编辑器（<Text code>/admin/dashboard-templates/edit/:id</Text>）。进入后可直接拖拽改造布局、改文字、换肤、预览。
                    </Paragraph>
                    <Button
                      type="primary"
                      icon={<EditOutlined />}
                      onClick={() => { window.location.href = `/admin/dashboard-templates/edit/${active.id}`; }}
                    >
                      进入模板编辑器
                    </Button>
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Drawer>
    </>
  );
}

/** 每类模板的「规范说明」：说清这一类到底怎么用，而不是一句废话 */
const TAB_DESC: Record<string, string> = {
  screen: `已接入 ${DASHBOARD_TEMPLATES.length} 套 HTML5 大屏：可跳转查看、进模板编辑器改造；引入 3D 空间时按 iframe（可交互）或纹理（可遮挡）承载。`,
  poster: '海报 = 版式（竖/横/方）+ 主视觉 + 主副标题 + 行动按钮。版式决定长宽比与落位尺寸，图片可直接外链或站内。',
  video: '视频 = 点播 / 直播(HLS) / 本地文件 + 播放策略（声音、循环、自动）。直播由 hls.js 解码，跨域走同源代理。',
  sign: '展签 = 牌面变体（铭牌/讲解/安全）+ 参数行 + 数据槽位。配了槽位即显示实时读数，适用于传感器故障 / 报修 / 事故。',
  card: '标签卡 = 屏幕空间浮层卡（实体/文本/指标/提醒/警示），带 L 形引线，像素尺寸不随距离缩放。',
};

const DashboardTemplatesPage: React.FC = () => {
  const [tab, setTab] = useState<'screen' | 'poster' | 'video' | 'sign' | 'card'>('screen');
  const [counts, setCounts] = useState<Record<string, number | null>>({
    screen: DASHBOARD_TEMPLATES.length, poster: null, video: null, sign: null, card: null,
  });
  const setCount = (k: string) => (n: number) => setCounts((c) => (c[k] === n ? c : { ...c, [k]: n }));
  // ★ 首屏就把四类数量取齐：页签徽标不该等用户点进去才出现（Tabs 是懒挂载的）
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const k of ['poster', 'video', 'sign', 'card'] as const) {
        try {
          const list = await listPacks(k);
          if (alive) setCounts((c) => ({ ...c, [k]: list.length }));
        } catch { /* 后端未起：徽标留空，不阻塞 */ }
      }
    })();
    return () => { alive = false; };
  }, []);
  const badge = (k: string) => (counts[k] == null ? null : <span className="tpl-tab-count">{counts[k]}</span>);

  return (
    <div className="tpl-lib-page">
      {/* ★ 2026-11-10（用户：标题「模板库」与页面/菜单重复，且上方一条标题区很空）：
          去掉整块标题区；规范说明收进页签行右侧的 ⓘ，首屏直接就是页签 + 内容。 */}
      <Tabs
        size="large"
        activeKey={tab}
        onChange={(k) => setTab(k as typeof tab)}
        tabBarExtraContent={
          <Tooltip title={TAB_DESC[tab]} placement="bottomRight" mouseEnterDelay={0.2}>
            <span className="tpl-lib-page__info" role="img" aria-label={tf('当前页签说明')}>i</span>
          </Tooltip>
        }
        items={[
          { key: 'screen', label: <span><AppstoreOutlined /> 大屏模板 {badge('screen')}</span>, children: <ScreenTemplatesPane /> },
          { key: 'poster', label: <span><PictureOutlined /> 海报 {badge('poster')}</span>, children: <TemplatePacksPanel kind="poster" onCountChange={setCount('poster')} /> },
          { key: 'video', label: <span><VideoCameraOutlined /> 视频 {badge('video')}</span>, children: <TemplatePacksPanel kind="video" onCountChange={setCount('video')} /> },
          { key: 'sign', label: <span><TagsOutlined /> 展签 {badge('sign')}</span>, children: <TemplatePacksPanel kind="sign" onCountChange={setCount('sign')} /> },
          { key: 'card', label: <span><IdcardOutlined /> 标签卡 {badge('card')}</span>, children: <TemplatePacksPanel kind="card" onCountChange={setCount('card')} /> },
        ]}
      />
    </div>
  );
};

export default DashboardTemplatesPage;
