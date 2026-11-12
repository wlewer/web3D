/**
 * 任务管理 —— 本项目真实的定时任务（不是示例）
 * ------------------------------------------------------------------
 * 与「平台健康」的关系：这里负责任务的"排程 + 执行 + 留痕"，
 * health_plugins/ops_jobs 负责监督"跑没跑成"（24h 失败 / 调度器卡住 / 打包失败）。
 * 安全：处理器只能选内置白名单（日志清理 / 雷达抓取 / 临时产物清理 / 健康巡检）；
 *       自定义 Python 代码只存档、不执行（除非后端显式 OPS_ALLOW_CUSTOM_CODE=1）。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App as AntApp, Badge, Button, Card, Col, Drawer, Empty, Form, Input, Modal, Popconfirm,
  Row, Select, Space, Switch, Table, Tag, Tooltip, Typography,
} from 'antd';
import {
  CaretRightOutlined, DeleteOutlined, EditOutlined, HistoryOutlined, PlusOutlined,
  ReloadOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { tf } from '@/i18n/dict';
import { opsApi, type OpsTask, type TaskRun } from './api';

const { Text } = Typography;

const STATUS_UI: Record<string, { color: string; text: string }> = {
  success: { color: 'green', text: '成功' },
  failed: { color: 'red', text: '失败' },
  running: { color: 'blue', text: '执行中' },
  skipped: { color: 'default', text: '已跳过' },
};

const CRON_PRESETS = [
  { value: '*/30 * * * *', label: '每 30 分钟' },
  { value: '0 * * * *', label: '每小时' },
  { value: '0 3 * * *', label: '每天 03:00' },
  { value: '0 4 * * *', label: '每天 04:00' },
  { value: '0 9 * * 1', label: '每周一 09:00' },
];

export const TaskCenterPage: React.FC = () => {
  const { message, modal } = AntApp.useApp();
  const [loading, setLoading] = useState(false);
  const [tasks, setTasks] = useState<OpsTask[]>([]);
  const [handlers, setHandlers] = useState<{ code: string; title: string }[]>([]);
  const [sched, setSched] = useState<{ running: boolean; last_tick?: string | null; last_error?: string | null }>({ running: false });
  const [kw, setKw] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');

  // 新增/编辑
  const [editing, setEditing] = useState<OpsTask | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  // 执行记录
  const [runsOpen, setRunsOpen] = useState(false);
  const [runs, setRuns] = useState<TaskRun[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsTaskId, setRunsTaskId] = useState('');
  const [runStatus, setRunStatus] = useState('');
  const [runningId, setRunningId] = useState('');
  // 单次执行日志（每次触发都有日志文件）
  const [runLogOpen, setRunLogOpen] = useState(false);
  const [runLogLines, setRunLogLines] = useState<string[]>([]);
  const [runLogBusy, setRunLogBusy] = useState(false);
  const [runLogId, setRunLogId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, s] = await Promise.all([opsApi.tasks(), opsApi.summary()]);
      setTasks(t.items || []);
      setHandlers(t.handlers || []);
      setSched(s.scheduler || { running: false });
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const openRuns = async (taskId = '') => {
    setRunsTaskId(taskId);
    setRunStatus('');
    setRunsOpen(true);
    setRunsLoading(true);
    try { setRuns(await opsApi.runs({ task_id: taskId, limit: 100 })); } finally { setRunsLoading(false); }
  };

  const reloadRuns = async (taskId = runsTaskId, status = runStatus) => {
    setRunsLoading(true);
    try { setRuns(await opsApi.runs({ task_id: taskId, status, limit: 100 })); } finally { setRunsLoading(false); }
  };

  const openRunLog = async (runId: string) => {
    setRunLogId(runId); setRunLogOpen(true); setRunLogBusy(true);
    try { const r = await opsApi.runLog(runId, 400); setRunLogLines(r?.lines || []); }
    catch { setRunLogLines([]); } finally { setRunLogBusy(false); }
  };

  const openForm = (t?: OpsTask) => {
    setEditing(t || null);
    setFormOpen(true);
  };

  // ★ 表单实例只有在 Modal 挂载后才"连接"到 Form；在 openForm 里直接 setFieldsValue 会报
  //   "Instance created by useForm is not connected"，且 destroyOnClose 下值还可能丢。
  //   统一在弹窗打开后再灌值（编辑=回填，新增=默认值）。
  useEffect(() => {
    if (!formOpen) return;
    form.setFieldsValue(editing ? {
      name: editing.name, code: editing.code, cron: editing.cron, handler: editing.handler,
      params: editing.params || '{}', enabled: !!editing.enabled, skip_if_running: !!editing.skip_if_running,
    } : {
      name: '', code: '', cron: '0 3 * * *', handler: handlers[0]?.code || 'log_cleanup',
      params: '{}', enabled: true, skip_if_running: true,
    });
  }, [formOpen, editing, handlers, form]);

  const submitForm = async () => {
    const v = await form.validateFields();
    let params: Record<string, unknown> = {};
    try { params = JSON.parse(v.params || '{}'); } catch { message.error(tf('参数必须是合法 JSON')); return; }
    setSaving(true);
    try {
      const r = await opsApi.saveTask({ ...v, params });
      if (!r?.ok) { message.error(r?.error || tf('保存失败')); return; }
      message.success(tf('已保存'));
      setFormOpen(false);
      await load();
    } catch { /* 拦截器已提示 */ } finally { setSaving(false); }
  };

  const runNow = async (t: OpsTask) => {
    setRunningId(t.id);
    try {
      const r = await opsApi.runTask(t.id);
      if (r?.ok) message.success(`${t.name} ${r.skipped ? tf('上一轮还在跑，已跳过') : tf('执行完成')}` + (r.duration_ms ? ` · ${r.duration_ms}ms` : ''));
      else message.error(r?.error || r?.result?.note || tf('执行失败'));
      await load();
    } catch { /* 拦截器已提示 */ } finally { setRunningId(''); }
  };

  const toggle = async (t: OpsTask, enabled: boolean) => {
    try {
      const r = await opsApi.enableTask(t.id, enabled);
      if (!r?.ok) { message.error(r?.error || tf('操作失败')); return; }
      message.success(enabled ? tf('已启用') : tf('已暂停'));
      await load();
    } catch { /* 拦截器已提示 */ }
  };

  const remove = (t: OpsTask) => {
    modal.confirm({
      title: `${tf('移除任务')}「${t.name}」？`,
      content: tf('只删除排程定义与之后的触发；历史执行记录保留可查。'),
      okButtonProps: { danger: true }, okText: tf('移除'), cancelText: tf('取消'),
      onOk: async () => {
        const r = await opsApi.deleteTask(t.id);
        if (r?.ok) { message.success(tf('已移除')); await load(); } else message.error(tf('移除失败'));
      },
    });
  };

  const schedulerToggle = async (start: boolean) => {
    try {
      const data = start ? await opsApi.schedulerStart() : await opsApi.schedulerStop();
      setSched(data?.state || { running: start });
      message.success(start ? tf('调度器已启动') : tf('调度器已停止（手动执行仍可用）'));
    } catch { /* 拦截器已提示 */ }
  };

  const filtered = useMemo(() => tasks.filter((t) => {
    if (kw && !`${t.name}${t.code}`.toLowerCase().includes(kw.toLowerCase())) return false;
    if (statusFilter === 'enabled' && !t.enabled) return false;
    if (statusFilter === 'disabled' && t.enabled) return false;
    if (statusFilter === 'failed' && t.last_status !== 'failed') return false;
    return true;
  }), [tasks, kw, statusFilter]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <Typography.Title level={4} style={{ margin: 0 }}>{tf('任务管理')}</Typography.Title>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {tf('本项目真实的周期任务：日志清理 / 技术雷达 / 临时产物清理 / 平台健康巡检；执行结果由「平台健康」监督')}
        </Text>
      </div>

      <Card size="small" styles={{ body: { padding: '10px 12px' } }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Space size={6}>
            <Badge status={sched.running ? 'processing' : 'default'} />
            <Text strong>{tf('调度器')}</Text>
            <Tag color={sched.running ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
              {sched.running ? tf('运行中') : tf('已停止')}
            </Tag>
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {tf('任务')} {tasks.length} · {tf('启用')} {tasks.filter((t) => t.enabled).length}
            {sched.last_tick ? ` · ${tf('上次检查')} ${sched.last_tick.slice(11, 19)}` : ''}
          </Text>
          <div style={{ flex: 1 }} />
          <Button size="small" icon={<ThunderboltOutlined />} disabled={!sched.running} onClick={() => void schedulerToggle(true)}>
            {tf('启动调度')}
          </Button>
          <Button size="small" disabled={sched.running} onClick={() => void schedulerToggle(false)}>
            {tf('停止调度')}
          </Button>
          <Button size="small" icon={<HistoryOutlined />} onClick={() => void openRuns('')}>{tf('执行记录')}</Button>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => openForm()}>{tf('新增任务')}</Button>
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{tf('刷新')}</Button>
        </div>
      </Card>

      <Card size="small" styles={{ body: { padding: '10px 12px' } }}>
        <Space wrap size={8}>
          <Input allowClear placeholder={tf('任务名称 / 编码')} style={{ width: 200 }} value={kw} onChange={(e) => setKw(e.target.value)} />
          <Select
            style={{ width: 150 }} placeholder={tf('状态')} allowClear value={statusFilter || undefined}
            onChange={(v) => setStatusFilter(v || '')}
            options={[
              { value: 'enabled', label: tf('启用中') },
              { value: 'disabled', label: tf('已暂停') },
              { value: 'failed', label: tf('上次失败') },
            ]}
          />
          <Button onClick={() => { setKw(''); setStatusFilter(''); }}>{tf('重置')}</Button>
        </Space>
      </Card>

      {!sched.running && (
        <Alert type="warning" showIcon message={tf('调度器未运行：任务不会按计划自动触发（手动「立即执行」仍可用，重启后端会自动拉起）')} />
      )}

      <Row gutter={[12, 12]}>
        {filtered.length === 0 && <Col span={24}><Card size="small"><Empty description={tf('没有匹配的任务')} /></Card></Col>}
        {filtered.map((t) => {
          const st = STATUS_UI[t.last_status || ''] || null;
          return (
            <Col xs={24} sm={12} lg={8} xxl={6} key={t.id}>
              <Card
                size="small"
                title={(
                  <Space size={6}>
                    <Badge status={t.enabled ? 'success' : 'default'} />
                    <Text strong ellipsis style={{ maxWidth: 150 }}>{t.name}</Text>
                    <Tag color={t.enabled ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
                      {t.enabled ? tf('启用') : tf('已暂停')}
                    </Tag>
                  </Space>
                )}
                extra={<Text type="secondary" style={{ fontSize: 11 }}>{t.code}</Text>}
              >
                <div style={{ fontSize: 12, color: '#595959', lineHeight: 2 }}>
                  <div>{tf('执行计划')}：<Text code style={{ fontSize: 11 }}>{t.cron || tf('仅手动')}</Text></div>
                  <div>{tf('下次运行')}：{t.next_run_at || '—'}</div>
                  <div>
                    {tf('上次')}：{t.last_run_at || '—'} {st && <Tag color={st.color} style={{ marginInlineEnd: 0 }}>{tf(st.text)}</Tag>}
                  </div>
                  {t.last_error && (
                    <Tooltip title={t.last_error}>
                      <div style={{ color: '#cf1322', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {t.last_error}
                      </div>
                    </Tooltip>
                  )}
                </div>
                <Space size={4} style={{ marginTop: 8 }} wrap>
                  <Button size="small" type="link" style={{ padding: 0 }} loading={runningId === t.id}
                    icon={<CaretRightOutlined />} onClick={() => void runNow(t)}>{tf('执行')}</Button>
                  <Button size="small" type="link" style={{ padding: 0 }} icon={<HistoryOutlined />}
                    onClick={() => void openRuns(t.id)}>{tf('记录')}</Button>
                  <Button size="small" type="link" style={{ padding: 0 }} icon={<EditOutlined />}
                    onClick={() => openForm(t)}>{tf('编辑')}</Button>
                  <Button size="small" type="link" style={{ padding: 0 }}
                    onClick={() => void toggle(t, !t.enabled)}>{t.enabled ? tf('暂停') : tf('恢复')}</Button>
                  <Popconfirm title={tf('移除该任务？')} onConfirm={() => remove(t)} okText={tf('移除')} cancelText={tf('取消')}>
                    <Button size="small" type="link" danger style={{ padding: 0 }} icon={<DeleteOutlined />}>{tf('移除')}</Button>
                  </Popconfirm>
                </Space>
              </Card>
            </Col>
          );
        })}
      </Row>

      {/* 新增 / 编辑 */}
      <Modal
        open={formOpen} title={editing ? tf('编辑任务') : tf('新增任务')} width={720}
        onCancel={() => setFormOpen(false)} onOk={() => void submitForm()} confirmLoading={saving}
        okText={tf('保存')} cancelText={tf('取消')} destroyOnHidden
      >
        <Form form={form} layout="vertical" size="small">
          <Row gutter={12}>
            <Col span={12}><Form.Item name="name" label={tf('节点名称')} rules={[{ required: true, message: tf('必填') }]}><Input placeholder={tf('如：日志保留清理')} /></Form.Item></Col>
            <Col span={12}><Form.Item name="code" label={tf('节点编码')} rules={[{ required: true, message: tf('必填') }]}
              tooltip={tf('执行记录按编码归档，建议英文小写下划线')}><Input disabled={!!editing} placeholder="log_cleanup" /></Form.Item></Col>
            <Col span={12}>
              <Form.Item name="cron" label={tf('执行计划')} tooltip={tf('5 段 cron（分 时 日 月 周）；留空=仅手动执行')}>
                <Select showSearch allowClear options={CRON_PRESETS.map((c) => ({ value: c.value, label: `${c.label}  ${c.value}` }))}
                  placeholder={tf('选择或输入 cron')} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="handler" label={tf('处理器（内置白名单）')} tooltip={tf('自定义代码默认只存档不执行，避免后台变成远程执行入口')}>
                <Select options={handlers.map((h) => ({ value: h.code, label: `${h.title}（${h.code}）` }))} />
              </Form.Item>
            </Col>
            <Col span={24}>
              <Form.Item name="params" label={tf('参数（JSON）')} tooltip={tf('例如 {"days": 9}')}>
                <Input.TextArea rows={2} style={{ fontFamily: 'monospace' }} />
              </Form.Item>
            </Col>
            <Col span={8}><Form.Item name="enabled" label={tf('启用')} valuePropName="checked"><Switch /></Form.Item></Col>
            <Col span={8}><Form.Item name="skip_if_running" label={tf('上一轮未结束时跳过')} valuePropName="checked"><Switch /></Form.Item></Col>
          </Row>
        </Form>
      </Modal>

      {/* 执行记录 */}
      <Drawer
        open={runsOpen} onClose={() => setRunsOpen(false)} width={980}
        title={tf('执行记录')}
        extra={(
          <Space size={8}>
            <Select style={{ width: 150 }} allowClear placeholder={tf('执行状态')} value={runStatus || undefined}
              onChange={(v) => { setRunStatus(v || ''); void reloadRuns(runsTaskId, v || ''); }}
              options={Object.entries(STATUS_UI).map(([k, v]) => ({ value: k, label: tf(v.text) }))} />
            <Button size="small" icon={<ReloadOutlined />} loading={runsLoading} onClick={() => void reloadRuns()}>{tf('刷新')}</Button>
          </Space>
        )}
      >
        <Table
          size="small" rowKey="id" loading={runsLoading} dataSource={runs} pagination={{ pageSize: 10 }}
          columns={[
            { title: tf('任务'), dataIndex: 'name', width: 150, ellipsis: true },
            { title: tf('编码'), dataIndex: 'code', width: 120, ellipsis: true },
            { title: tf('触发'), dataIndex: 'mode', width: 70, render: (v: string) => <Tag>{v === 'cron' ? tf('定时') : tf('手动')}</Tag> },
            {
              title: tf('状态'), dataIndex: 'status', width: 90,
              render: (v: string) => <Tag color={STATUS_UI[v]?.color || 'default'}>{tf(STATUS_UI[v]?.text || v)}</Tag>,
            },
            { title: tf('开始时间'), dataIndex: 'started_at', width: 160 },
            { title: tf('耗时'), dataIndex: 'duration_ms', width: 80, render: (v: number | null) => (v == null ? '—' : `${v}ms`) },
            {
              title: tf('结果'), dataIndex: 'result', ellipsis: true,
              render: (v: unknown) => <Text type="secondary" style={{ fontSize: 11 }}>{v ? JSON.stringify(v).slice(0, 120) : '—'}</Text>,
            },
            {
              title: tf('错误'), dataIndex: 'error', width: 200, ellipsis: true,
              render: (v: string | null) => (v ? <Tooltip title={v}><Text type="danger" style={{ fontSize: 11 }}>{v}</Text></Tooltip> : '—'),
            },
            {
              title: tf('日志'), width: 70,
              render: (_: unknown, r: TaskRun) => (
                <Button size="small" type="link" style={{ padding: 0 }} onClick={() => void openRunLog(r.id)}>{tf('查看')}</Button>
              ),
            },
          ]}
        />
      </Drawer>

      {/* 单次执行日志 */}
      <Drawer open={runLogOpen} onClose={() => setRunLogOpen(false)} width={860} title={`${tf('执行日志')} · ${runLogId}`}
        extra={<Button size="small" icon={<ReloadOutlined />} loading={runLogBusy} onClick={() => void openRunLog(runLogId)}>{tf('刷新')}</Button>}
      >
        <pre style={{
          background: '#0f172a', color: '#e2e8f0', padding: 12, borderRadius: 8, fontSize: 12,
          lineHeight: 1.6, maxHeight: 'calc(100vh - 220px)', overflow: 'auto', whiteSpace: 'pre-wrap',
        }}>
          {runLogLines.length ? runLogLines.join('\n') : (runLogBusy ? tf('读取中…') : tf('暂无日志（旧记录可能没有）'))}
        </pre>
      </Drawer>
    </div>
  );
};

export default TaskCenterPage;
