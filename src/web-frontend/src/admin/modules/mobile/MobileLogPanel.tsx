import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Button, Card, Col, Row, Space, Statistic, Tabs, Tag, Tooltip, Typography, message,
} from 'antd';
import {
  ReloadOutlined, PauseCircleOutlined, PlayCircleOutlined, DownloadOutlined, ClearOutlined, LineChartOutlined, InfoCircleOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import UnifiedTable from '@/admin/components/UnifiedTable';
import { tf } from '@/i18n/dict';

/**
 * 手机端调用日志（可追溯）—— 后台 /admin/mobile →「手机端日志」页签
 * -------------------------------------------------------------------------
 * 数据源：vite dev 中间件 GET /api/devlog/recent（真机遥测 + 访问记录）
 * 落盘：<repo>/.devlog/telemetry.jsonl · access.jsonl
 *
 * 三个页签（全部使用统一表格 UnifiedTable，禁止裸 antd Table）：
 *   1. 真机日志：谁在什么设备上打开哪个模型 → 首帧 / fps / 错误
 *   2. 模型汇总：按模型聚合最新一次指标（横向比较）
 *   3. 访问记录：手机对开发服务器的关键请求（页面 / 模型 / 接口）
 *
 * 交互：自动刷新（5s）/ 暂停 / 手动刷新 / 导出 JSON / 清空视图
 */
type Telemetry = {
  t?: string; at?: string; ip?: string; kind?: string; content?: string;
  ua?: string; dpr?: number; vw?: number; vh?: number;
  webgpu?: boolean; webgl2?: boolean; mem?: number | null; net?: string | null;
  firstFrameMs?: number | null; fps?: number | null; errors?: string[]; route?: unknown;
};
type AccessRow = { t?: string; method?: string; url?: string; ua?: string; ip?: string };
type SummaryRow = {
  key: string; model: string; device: string; viewport: string;
  firstFrameMs: number | null; fps: number | null; webgpu?: boolean; errors: number; at: string;
};

const REFRESH_MS = 5000;

const modelName = (content?: string) => {
  if (!content) return '（未标注）';
  try {
    const parts = decodeURIComponent(content).split('/').filter(Boolean);
    return parts[parts.length - 2] || parts[parts.length - 1] || '（未标注）';
  } catch { return content; }
};
const deviceLabel = (ua?: string) => {
  const s = ua || '';
  if (/Android/i.test(s)) {
    const m = s.match(/;\s*([A-Za-z0-9\- ]+)\s+Build\//);
    return 'Android' + (m ? ' / ' + m[1].trim() : '');
  }
  if (/iPhone|iPad|iPod/i.test(s)) return 'iOS';
  return '桌面浏览器';
};
const timeOf = (r: { t?: string; at?: string }) => {
  const raw = r.at || r.t || '';
  const d = new Date(raw);
  return isNaN(d.getTime()) ? raw.slice(11, 19) : d.toLocaleTimeString('zh-CN', { hour12: false });
};

export default function MobileLogPanel() {
  const [telemetry, setTelemetry] = useState<Telemetry[]>([]);
  const [access, setAccess] = useState<AccessRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [auto, setAuto] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [net, setNet] = useState<{ host?: string; port?: number; urls?: string[]; ips?: { iface: string; ip: string }[] } | null>(null);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [tRes, aRes] = await Promise.all([
        fetch('/api/devlog/recent?type=telemetry&limit=400', { cache: 'no-store' }),
        fetch('/api/devlog/recent?type=access&limit=400', { cache: 'no-store' }),
      ]);
      if (!tRes.ok) throw new Error(`遥测接口 HTTP ${tRes.status}`);
      const tJson = await tRes.json();
      const aJson = aRes.ok ? await aRes.json() : { items: [] };
      setTelemetry(Array.isArray(tJson.items) ? tJson.items : []);
      setAccess(Array.isArray(aJson.items) ? aJson.items : []);
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    // 局域网地址随 DHCP 变化 ⇒ 从服务端现取，页面显示"当前手机访问地址"
    fetch('/api/devlog/net', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setNet(j))
      .catch(() => setNet(null));
  }, []);
  useEffect(() => {
    if (timer.current) window.clearInterval(timer.current);
    if (auto) timer.current = window.setInterval(() => { void load(); }, REFRESH_MS);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, [auto, load]);

  const stats = useMemo(() => {
    const frames = telemetry.filter((r) => r.kind === 'first-frame' && typeof r.firstFrameMs === 'number');
    const fpss = telemetry.filter((r) => r.kind === 'fps' && typeof r.fps === 'number');
    const models = new Set(telemetry.map((r) => modelName(r.content)));
    const devices = new Set(telemetry.map((r) => deviceLabel(r.ua)));
    const avg = (arr: number[]) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
    return {
      reports: telemetry.length,
      models: models.size,
      devices: devices.size,
      avgFirst: avg(frames.map((r) => Number(r.firstFrameMs))),
      avgFps: avg(fpss.map((r) => Number(r.fps))),
      errorCount: telemetry.filter((r) => (r.errors || []).length > 0).length,
    };
  }, [telemetry]);

  const summary: SummaryRow[] = useMemo(() => {
    const map = new Map<string, SummaryRow>();
    for (const r of telemetry) {
      const key = modelName(r.content);
      const prev = map.get(key) || {
        key, model: key, device: deviceLabel(r.ua),
        viewport: `${r.vw ?? '?'}×${r.vh ?? '?'}@${r.dpr ?? '?'}`,
        firstFrameMs: null, fps: null, webgpu: r.webgpu, errors: 0, at: '',
      };
      if (typeof r.firstFrameMs === 'number') prev.firstFrameMs = r.firstFrameMs;
      if (typeof r.fps === 'number') prev.fps = r.fps;
      prev.errors = Math.max(prev.errors, (r.errors || []).length);
      prev.at = r.at || r.t || prev.at;
      map.set(key, prev);
    }
    return [...map.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [telemetry]);

  const telCols: ColumnsType<Telemetry> = [
    { key: 'time', title: tf('时间'), dataIndex: 'at', width: 96, render: (_, r) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{timeOf(r)}</span> },
    { key: 'kind',
      title: tf('事件'), dataIndex: 'kind', width: 104,
      render: (v: string) => {
        const map: Record<string, { c: string; t: string }> = {
          'first-frame': { c: 'blue', t: '首帧' }, fps: { c: 'green', t: '帧率' },
          leave: { c: 'default', t: '离开' }, hidden: { c: 'default', t: '切后台' },
        };
        const it = map[v] || { c: 'default', t: v || '-' };
        return <Tag color={it.c}>{it.t}</Tag>;
      },
    },
    { key: 'device', title: tf('设备'), width: 156, render: (_, r) => <Tooltip title={r.ua}><span>{deviceLabel(r.ua)}</span></Tooltip> },
    { key: 'viewport', title: tf('视口/DPR'), width: 116, render: (_, r) => `${r.vw ?? '?'}×${r.vh ?? '?'}@${r.dpr ?? '?'}` },
    { key: 'model', title: tf('模型'), ellipsis: true, render: (_, r) => <Tooltip title={r.content}><span>{modelName(r.content)}</span></Tooltip> },
    { key: 'first', title: <Tooltip title={tf('首帧=画布就绪（下界）；真实首帧以 fps 稳定与画面出现为准')}>{tf('首帧(画布)')}</Tooltip>, dataIndex: 'firstFrameMs', width: 104, render: (v: number | null) => (typeof v === 'number' ? `${v} ms` : '-') },
    { key: 'fps', title: 'fps', dataIndex: 'fps', width: 72, render: (v: number | null) => (typeof v === 'number' ? v : '-') },
    { key: 'webgpu', title: 'WebGPU', width: 92, render: (_, r) => (r.webgpu ? <Tag color="green">可用</Tag> : <Tag color="orange">不可用</Tag>) },
    { key: 'errors',
      title: tf('错误'), width: 86,
      render: (_, r) => ((r.errors || []).length
        ? <Tooltip title={(r.errors || []).join(' | ')}><Tag color="red">{(r.errors || []).length}</Tag></Tooltip>
        : <Tag>0</Tag>),
    },
  ];

  const sumCols: ColumnsType<SummaryRow> = [
    { key: 'model', title: tf('模型'), dataIndex: 'model', ellipsis: true },
    { key: 'device', title: tf('设备'), dataIndex: 'device', width: 156 },
    { key: 'viewport', title: tf('视口'), dataIndex: 'viewport', width: 120 },
    { key: 'first', title: <Tooltip title={tf('首帧=画布就绪（下界）')}>{tf('首帧(画布)')}</Tooltip>, dataIndex: 'firstFrameMs', width: 104, render: (v: number | null) => (v != null ? `${v} ms` : '-') },
    { key: 'fps', title: 'fps', dataIndex: 'fps', width: 80, render: (v: number | null) => (v ?? '-') },
    { key: 'webgpu', title: 'WebGPU', width: 92, render: (_, r) => (r.webgpu ? <Tag color="green">可用</Tag> : <Tag color="orange">不可用</Tag>) },
    { key: 'errors', title: tf('错误'), dataIndex: 'errors', width: 80, render: (v: number) => (v ? <Tag color="red">{v}</Tag> : <Tag>0</Tag>) },
    { key: 'recent', title: tf('最近'), width: 96, render: (_, r) => timeOf({ at: r.at }) },
  ];

  const accCols: ColumnsType<AccessRow> = [
    { key: 'time', title: tf('时间'), width: 96, render: (_, r) => timeOf(r) },
    { key: 'method', title: tf('方法'), dataIndex: 'method', width: 72 },
    { key: 'path', title: tf('路径'), ellipsis: true, render: (_, r) => <Tooltip title={r.url}><span>{r.url}</span></Tooltip> },
    { key: 'ip', title: 'IP', dataIndex: 'ip', width: 132 },
    { key: 'src', title: tf('来源'), width: 158, ellipsis: true, render: (_, r) => deviceLabel(r.ua) },
  ];

  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ telemetry, access, summary }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mobile-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    message.success(tf('已导出 JSON'));
  };

  const toolbar = (
    <Space size={6}>
      <Tooltip title={tf('手机打开 mobile-test.html 并点开模型 → 浏览器自动上报 设备/首帧/帧率/错误（落盘 .devlog/telemetry.jsonl，每 5 秒刷新）')}>
        <InfoCircleOutlined style={{ color: '#1677ff', cursor: 'help' }} />
      </Tooltip>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {tf('手机端调用日志')} · {auto ? tf('自动刷新 5s') : tf('已暂停')}
      </Typography.Text>
    </Space>
  );
  const actions = (
    <Space wrap>
      <Button icon={<ReloadOutlined />} onClick={() => { void load(); }} loading={loading}>{tf('刷新')}</Button>
      <Button icon={auto ? <PauseCircleOutlined /> : <PlayCircleOutlined />} onClick={() => setAuto((v) => !v)}>
        {auto ? tf('暂停刷新') : tf('自动刷新')}
      </Button>
      <Button icon={<DownloadOutlined />} onClick={exportJson}>{tf('导出 JSON')}</Button>
      <Button icon={<ClearOutlined />} onClick={() => { setTelemetry([]); setAccess([]); }}>{tf('清空视图')}</Button>
    </Space>
  );

  return (
    <div>
      {/* ① 统计卡片 */}
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} sm={8} md={4}><Card size="small"><Statistic title={tf('上报条数')} value={stats.reports} /></Card></Col>
        <Col xs={12} sm={8} md={4}><Card size="small"><Statistic title={tf('覆盖模型')} value={stats.models} valueStyle={{ color: '#1677ff' }} /></Card></Col>
        <Col xs={12} sm={8} md={4}><Card size="small"><Statistic title={tf('设备数')} value={stats.devices} valueStyle={{ color: '#722ed1' }} /></Card></Col>
        <Col xs={12} sm={8} md={4}><Card size="small"><Statistic title={tf('平均首帧')} value={stats.avgFirst} suffix="ms" valueStyle={{ color: '#52c41a' }} /></Card></Col>
        <Col xs={12} sm={8} md={4}><Card size="small"><Statistic title={tf('平均 fps')} value={stats.avgFps} valueStyle={{ color: '#13c2c2' }} /></Card></Col>
        <Col xs={12} sm={8} md={4}><Card size="small"><Statistic title={tf('含错误')} value={stats.errorCount} valueStyle={{ color: stats.errorCount ? '#cf1322' : '#52c41a' }} /></Card></Col>
      </Row>

      {err && (
        <Alert
          type="warning" showIcon style={{ marginBottom: 12 }}
          message={tf('读取日志失败')}
          description={`${err} — ${tf('请确认已重启 dev 服务器（devlog 插件需重启才生效）')}`}
        />
      )}

      {/* ② 当前手机访问地址（IP 可能随 DHCP 变化，故动态获取） */}
      <Space size={8} style={{ marginBottom: 10 }} wrap>
        <Tag color="blue">{tf('手机访问')}</Tag>
        <Typography.Text code style={{ fontSize: 12 }}>
          {net?.host ? `http://${net.host}:${net.port}/mobile-test.html` : (net?.urls?.[0] || '—')}
        </Typography.Text>
        <Typography.Link
          style={{ fontSize: 12 }}
          onClick={() => {
            const u = net?.host ? `http://${net.host}:${net.port}/mobile-test.html` : (net?.urls?.[0] || '');
            if (u && navigator.clipboard) { void navigator.clipboard.writeText(u); message.success(tf('已复制地址')); }
          }}
        >
          {tf('复制')}
        </Typography.Link>
        <Tooltip title={tf('主机名地址不受 DHCP 换 IP 影响（手机需能解析局域网主机名）；若无效应改用 DHCP 保留或静态 IP')}>
          <Tag color="green">{tf('推荐用主机名')}</Tag>
        </Tooltip>
        {net?.urls?.slice(0, 2).map((u) => (
          <Tag key={u} style={{ fontSize: 11 }}>{u.replace('/mobile-test.html', '')}</Tag>
        ))}
      </Space>

      {/* ③ 三个页签，全部用统一表格 */}
      <Card size="small" bodyStyle={{ paddingTop: 8 }}>
        <Tabs
          size="small"
          items={[
            {
              key: 'tel',
              label: `${tf('真机日志')}（${telemetry.length}）`,
              children: (
                <UnifiedTable<Telemetry>
                  storageKey="admin_mobile_log_telemetry"
                  rowKey={(r, i) => `${r.at || r.t}-${i}`}
                  columns={telCols}
                  dataSource={[...telemetry].reverse()}
                  toolbar={toolbar}
                  actions={actions}
                  emptyText={tf('还没有真机上报：手机打开 mobile-test.html 并点开任意模型')}
                  scroll={{ x: 1040 }}
                />
              ),
            },
            {
              key: 'sum',
              label: `${tf('模型汇总')}（${summary.length}）`,
              children: (
                <UnifiedTable<SummaryRow>
                  storageKey="admin_mobile_log_summary"
                  rowKey="key"
                  columns={sumCols}
                  dataSource={summary}
                  emptyText={tf('暂无汇总数据')}
                  scroll={{ x: 920 }}
                />
              ),
            },
            {
              key: 'acc',
              label: `${tf('访问记录')}（${access.length}）`,
              children: (
                <UnifiedTable<AccessRow>
                  storageKey="admin_mobile_log_access"
                  rowKey={(r, i) => `${r.t}-${i}`}
                  columns={accCols}
                  dataSource={[...access].reverse()}
                  emptyText={tf('暂无访问记录')}
                  scroll={{ x: 900 }}
                />
              ),
            },
          ]}
        />
      </Card>

      <Typography.Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
        <LineChartOutlined /> {tf('数据来源')} <code>/api/devlog/recent</code> · {auto ? tf('自动刷新：每 5 秒') : tf('已暂停自动刷新')}
      </Typography.Text>
    </div>
  );
}
