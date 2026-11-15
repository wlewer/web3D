/**
 * ExecLogPage —— 执行日志页（AI管理 → 执行日志 子菜单，UI-2 全量审计）
 * ------------------------------------------------------------------
 * 数据源：后端 AuditLog 表（resource 网关每次执行自动落库 + 系统其它审计）
 *   GET /api/v1/audit-logs/recent?limit=100
 * 能力：全量列表（时间/用户/动作/类型/目标/状态/详情）+ 手动刷新 + 状态筛选
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Input, Select, Space, Switch, Table, Tabs, Tag, Tooltip, Typography, message } from 'antd';
import { ApartmentOutlined, BugOutlined, ClearOutlined, ReloadOutlined } from '@ant-design/icons';
import axiosInstance from '../../../core/providers/axios';
import { tf } from '@/i18n/dict';

const { Title, Text } = Typography;

interface AuditRow {
  id: number;
  username?: string;
  action: string;
  targetType?: string;
  targetName?: string;
  status?: string;
  detail?: string;
  createdAt?: string;
}

const STATUS_COLOR: Record<string, string> = {
  success: 'green',
  denied: 'red',
  blocked: 'orange',
  failed: 'red',
  pending: 'blue',
};

export const ExecLogPage: React.FC = () => {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(false);

  // ==================== Debug 日志（全局统一入口，按功能域 scope 开关）====================
  // ★ 2026-10-30 设计：任何功能（如碰撞体生成）只调用后端 dbg('scope', ...)，
  //   日志统一在这里查看/开关，不在各自的界面里再做局部日志面板。
  const [cfg, setCfg] = useState<{
    global: boolean;
    scopes: Record<string, { name: string; enabled: boolean }>;
    pushRate?: { windowSec: number; limit: number; inWindow: number; dropped: number };
  }>(
    { global: true, scopes: {} },
  );
  const [scope, setScope] = useState<string>('collision');
  const [keyword, setKeyword] = useState('');
  const [lines, setLines] = useState<number>(300);
  const [logLevel, setLogLevel] = useState<string>('');
  const [counts, setCounts] = useState<{ warn?: number; error?: number }>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [activeTab, setActiveTab] = useState<'exec' | 'debug'>('exec');
  const [scopeNames, setScopeNames] = useState<Record<string, string>>({});
  const timerRef = useRef<number | null>(null);

  const loadFlags = useCallback(async () => {
    try {
      const { data } = await axiosInstance.get('/settings/debug/flags');
      setCfg({ global: !!data?.global, scopes: data?.scopes || {}, pushRate: data?.pushRate });
    } catch { /* 拦截器已提示 */ }
  }, []);

  const loadLogs = useCallback(async () => {
    setLogLoading(true);
    try {
      const { data } = await axiosInstance.get('/settings/debug/logs', {
        params: { scope, q: keyword, level: logLevel, lines },
      });
      setLogs(data?.lines || []);
      setCounts(data?.counts || {});
      if (data?.scopes) setScopeNames(data.scopes);
      if (data?.flags) setCfg({ global: !!data.flags.global, scopes: data.flags.scopes || {}, pushRate: data.flags.pushRate });
    } catch { /* 拦截器已提示 */ } finally {
      setLogLoading(false);
    }
  }, [scope, keyword, logLevel, lines]);
  const toggleFlag = useCallback(async (sc: string, enabled: boolean) => {
    try {
      await axiosInstance.post('/settings/debug/flags', { scope: sc, enabled });
      message.success(sc ? `已${enabled ? '开启' : '关闭'}「${sc}」调试日志` : `已${enabled ? '开启' : '关闭'}全部调试日志`);
      await loadFlags();
      await loadLogs();
    } catch { /* 拦截器已提示 */ }
  }, [loadFlags, loadLogs]);

  useEffect(() => {
    loadFlags();
    loadLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 自动刷新（3s）：仅在 Debug 页签激活时轮询，避免无谓请求
  useEffect(() => {
    if (!autoRefresh || activeTab !== 'debug') return undefined;
    timerRef.current = window.setInterval(() => { void loadLogs(); }, 3000);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [autoRefresh, activeTab, loadLogs]);

  const scopeOptions = useMemo(
    () => Object.entries(scopeNames || {}).map(([k, v]) => ({ value: k, label: `${v}（${k}）` })),
    [scopeNames],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await axiosInstance.get<AuditRow[]>('/audit-logs/recent', {
        params: { limit: 100 },
      });
      setRows(data);
    } catch {
      /* 拦截器已提示 */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const columns = [
    { title: tf('时间'), dataIndex: 'createdAt', key: 'createdAt', width: 170, render: (v?: string) => (v ? new Date(v).toLocaleString() : '—') },
    { title: tf('用户'), dataIndex: 'username', key: 'username', width: 110, render: (v?: string) => v || '—' },
    { title: tf('动作'), dataIndex: 'action', key: 'action', width: 140 },
    { title: tf('类型'), dataIndex: 'targetType', key: 'targetType', width: 100 },
    { title: tf('目标'), dataIndex: 'targetName', key: 'targetName', ellipsis: true, render: (v?: string) => v || '—' },
    {
      title: tf('状态'), dataIndex: 'status', key: 'status', width: 90,
      render: (v?: string) => (v ? <Tag color={STATUS_COLOR[v] || 'default'}>{v}</Tag> : '—'),
    },
    { title: tf('详情'), dataIndex: 'detail', key: 'detail', ellipsis: true, render: (v?: string) => v || '—' },
  ];

  return (
    <div style={{ padding: 24, maxWidth: 1200, margin: '0 auto' }}>
      <div style={{ marginBottom: 12 }}>
        <Title level={4} style={{ margin: 0 }}>{tf('日志中心')}</Title>
        <Text type="secondary">
          执行日志（服务端全量行为审计）＋ Debug 日志（按功能域统一收集调试输出，可开关/查询；默认不产出噪音）
        </Text>
      </div>

      <Card styles={{ body: { paddingTop: 4 } }}>
        <Tabs
          activeKey={activeTab}
          onChange={(k) => {
            const key = k as 'exec' | 'debug';
            setActiveTab(key);
            if (key === 'debug') void loadLogs();
          }}
          items={[
            {
              key: 'exec',
              label: (<span><ApartmentOutlined /> {tf('执行日志')}</span>),
              children: (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <Text type="secondary">
                      资源网关每次执行自动落库（含 denied/blocked 拦截记录），可追溯、可复核
                    </Text>
                    <Button size="small" icon={<ReloadOutlined />} onClick={load} loading={loading}>{tf('刷新')}</Button>
                  </div>

                  <Alert
                    type="info" showIcon style={{ marginBottom: 12 }}
                    message="主界面「AI 智能助手」右上角提供最近 100 条实时日志抽屉；本页为服务端全量审计（跨会话/跨页面，与资源网关联动）。"
                  />

                  <Table
                    rowKey="id"
                    size="small"
                    loading={loading}
                    dataSource={rows}
                    columns={columns}
                    pagination={{ pageSize: 20, showSizeChanger: false }}
                    locale={{ emptyText: '暂无审计记录，先在「AI 智能助手」发送指令触发资源执行' }}
                  />
                </div>
              ),
            },
            {
              key: 'debug',
              label: (
                <span>
                  <BugOutlined style={{ color: '#d4380d' }} /> Debug 日志
                  {logs.length ? `（${logs.length}）` : ''}
                </span>
              ),
              children: (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                    <Text type="secondary">
                      按功能域收集调试输出（如「碰撞调试」＝碰撞体生成全过程）。默认关闭，开启后只输出被触发的功能，没测到就没有日志。
                    </Text>
                    <Space wrap>
                      <Tooltip title={tf('总闸：关闭后所有功能域的调试日志都停止输出')}>
                        <Space size={6}>
                          <Switch
                            size="small"
                            checked={cfg.global}
                            onChange={(v) => void toggleFlag('', v)}
                          />
                          <Text style={{ fontSize: 12 }}>{tf('全局开关')}</Text>
                        </Space>
                      </Tooltip>
                      <Button size="small" icon={<ReloadOutlined />} loading={logLoading} onClick={() => void loadLogs()}>{tf('刷新')}</Button>
                      <Button
                        size="small" danger icon={<ClearOutlined />}
                        onClick={async () => {
                          try {
                            await axiosInstance.post('/settings/debug/clear', { scope });
                            message.success(`已清空${scope ? `「${scope}」` : '全部'}调试日志`);
                            setLogs([]);
                          } catch { /* 拦截器已提示 */ }
                        }}
                      >
                        清空
                      </Button>
                      <Space size={6}>
                        <Switch size="small" checked={autoRefresh} onChange={setAutoRefresh} />
                        <Text style={{ fontSize: 12 }}>{tf('自动刷新')}</Text>
                      </Space>
                    </Space>
                  </div>

                  <Space wrap style={{ marginBottom: 10 }}>
                    <span style={{ fontSize: 12, color: '#666' }}>{tf('功能域')}</span>
                    <Select
                      size="small" style={{ width: 220 }} value={scope} onChange={setScope}
                      options={[{ value: '', label: tf('全部功能域') }, ...scopeOptions]}
                    />
                    <Switch
                      size="small"
                      checked={!!cfg.scopes?.[scope]?.enabled}
                      disabled={!scope}
                      onChange={(v) => void toggleFlag(scope, v)}
                    />
                    <span style={{ fontSize: 12, color: '#999' }}>
                      {scope ? `启用「${scopeNames[scope] || scope}」日志` : '（选择具体功能域后可单独开关）'}
                    </span>
                    <Input.Search
                      size="small" allowClear placeholder={tf('关键字（如 auto-col- / 失败 / 密度）')}
                      style={{ width: 260 }} value={keyword}
                      onChange={(e) => setKeyword(e.target.value)}
                      onSearch={() => void loadLogs()}
                    />
                    <Select
                      size="small" style={{ width: 110 }} value={lines} onChange={setLines}
                      options={[100, 300, 600, 1200].map((n) => ({ value: n, label: `${n} 行` }))}
                    />
                    <Select
                      size="small" style={{ width: 130 }} value={logLevel} onChange={setLogLevel}
                      options={[
                        { value: '', label: tf('全部级别') },
                        { value: 'warn', label: tf('仅告警+') },
                        { value: 'error', label: tf('仅错误') },
                      ]}
                    />
                    {(counts.warn || counts.error) ? (
                      <span style={{ fontSize: 12 }}>
                        <Tag color="orange" style={{ marginRight: 4 }}>告警 {counts.warn || 0}</Tag>
                        <Tag color="red">错误 {counts.error || 0}</Tag>
                      </span>
                    ) : null}
                    {cfg.pushRate ? (
                      // 对外打点（/debug/push）免登录可达 ⇒ 有 60s 限流。窗口内的条数与被丢弃的
                      // 条数必须显示出来，否则"日志变少"永远只能猜是客户端没发还是服务端在丢。
                      <span style={{ fontSize: 12 }}>
                        <Tag color={cfg.pushRate.dropped ? 'volcano' : 'default'}>
                          打点 {cfg.pushRate.inWindow}/{cfg.pushRate.limit}·{Math.round(cfg.pushRate.windowSec)}s
                          {cfg.pushRate.dropped ? `·丢弃 ${cfg.pushRate.dropped}` : ''}
                        </Tag>
                      </span>
                    ) : null}
                    <Button
                      size="small"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(logs.join('\n'));
                          message.success(tf('已复制当前日志'));
                        } catch {
                          message.warning(tf('复制失败，可手动选中复制'));
                        }
                      }}
                    >
                      复制
                    </Button>
                  </Space>

                  <pre style={{
                    maxHeight: 520, overflow: 'auto', margin: 0, padding: 10, background: '#0f1419', color: '#d8dee9',
                    borderRadius: 6, fontSize: 12, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
                  }}>
                    {logs.length
                      ? logs.join('\n')
                      : (cfg.global && (!scope || cfg.scopes?.[scope]?.enabled)
                        ? '暂无日志：先打开对应功能界面并触发一次操作（例如在模型编辑里点「重建碰撞体」）'
                        : '调试日志当前已关闭：打开上方开关后，再去触发对应功能即可看到输出')}
                  </pre>
                </div>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
};

export default ExecLogPage;
