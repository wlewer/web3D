/**
 * 运维管理 —— 数据库 + 打包 + 作业历史（一键把"能给客户的东西"做出来）
 * ------------------------------------------------------------------
 * 三块：
 *   ① 数据库状态：当前引擎（SQLite / PostgreSQL）、体积、表数、行数；一键跳到迁移抽屉
 *      （迁移是真实能力：后端 app/database/migrate.py 会按 ORM 建表 + 类型感知全量同步）；
 *   ② 一键打包：真实调用仓库根目录的 build-backend-only.bat / build-offline.bat，
 *      产出 release-offline/ 交付包（客户只需跑 deploy.bat，不需要源码）；
 *   ③ 作业历史：每次构建的状态/耗时/失败原因 + 日志尾巴。
 * 与平台健康的关系：打包失败/任务失败由 health_plugins/ops_jobs 上报，不会"静默失败"。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App as AntApp, Button, Card, Col, Descriptions, Drawer, Empty, Input, Row, Select, Space, Table, Tag, Typography,
} from 'antd';
import {
  CloudUploadOutlined, DatabaseOutlined, FileTextOutlined, ReloadOutlined, SwapOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { tf } from '@/i18n/dict';
import { opsApi, type OpsJob, type OpsSummary } from './api';

const { Text, Title } = Typography;

const JOB_UI: Record<string, { color: string; text: string }> = {
  queued: { color: 'default', text: '排队中' },
  running: { color: 'blue', text: '构建中' },
  success: { color: 'green', text: '成功' },
  failed: { color: 'red', text: '失败' },
  canceled: { color: 'default', text: '已取消' },
};

export const OpsCenterPage: React.FC = () => {
  const { modal, message } = AntApp.useApp();
  const navigate = useNavigate();
  const [summary, setSummary] = useState<OpsSummary | null>(null);
  const [jobs, setJobs] = useState<OpsJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [building, setBuilding] = useState('');
  const [logOpen, setLogOpen] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logJob, setLogJob] = useState('');
  const [logBusy, setLogBusy] = useState(false);
  // 迁移（SQLite → PostgreSQL）
  // ★ 不预填含中文占位的假 DSN（否则用户直接点「开始迁移」会拿 '密码' 当密码去连）
  const [pgUrl, setPgUrl] = useState('');
  const [pgMode, setPgMode] = useState<'upsert' | 'overwrite'>('upsert');
  const [preview, setPreview] = useState<any>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [migrating, setMigrating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, j] = await Promise.all([opsApi.summary(), opsApi.jobs({ limit: 20 })]);
      setSummary(s);
      setJobs(j || []);
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // 有构建在跑时自动刷新（3s）
  const anyRunning = useMemo(() => jobs.some((j) => j.status === 'running' || j.status === 'queued'), [jobs]);
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => { void load(); }, 3000);
    return () => clearInterval(t);
  }, [anyRunning, load]);

  const openLog = async (jobId: string) => {
    setLogJob(jobId);
    setLogOpen(true);
    setLogBusy(true);
    try {
      const r = await opsApi.jobLog(jobId, 400);
      setLogLines(r?.lines || []);
    } catch { setLogLines([]); } finally { setLogBusy(false); }
  };

  const startPack = (kind: 'pack_backend' | 'pack_offline') => {
    const isBackend = kind === 'pack_backend';
    modal.confirm({
      title: isBackend ? tf('重新打包后端镜像？') : tf('构建全量离线交付包？'),
      content: (
        <div style={{ fontSize: 12, lineHeight: 1.9 }}>
          {isBackend
            ? <div>执行 <code>build-backend-only.bat</code>：只重建 <code>web3d-backend.offline.tar</code>，不动前端/nginx/基础镜像。</div>
            : <div>执行 <code>build-offline.bat</code>：重建整套离线包（镜像较多，耗时明显更长）。</div>}
          <div style={{ color: '#d46b08' }}>这会在本机真实执行 Docker 构建并写入 <code>release-offline/</code>，请确认本机 Docker 已启动。</div>
        </div>
      ),
      okText: tf('开始构建'), cancelText: tf('取消'),
      onOk: async () => {
        setBuilding(kind);
        try {
          const r = await opsApi.pack(kind);
          if (!r?.ok) { message.error(r?.error || tf('启动失败')); return; }
          message.success(tf('已开始构建，可在下方看日志'));
          await load();
        } catch { /* 拦截器已提示 */ } finally { setBuilding(''); }
      },
    });
  };

  const runPreview = async () => {
    setPreviewBusy(true);
    try {
      const r = await opsApi.migratePreview(pgUrl);
      setPreview(r);
      if (r?.error) message.warning(r.error);
      else message.success(`${tf('预览完成')}：${(r?.tables || []).length} 张 ORM 表`);
    } catch { /* 拦截器已提示 */ } finally { setPreviewBusy(false); }
  };

  const startMigrate = () => {
    modal.confirm({
      title: tf('确认迁移到该 PostgreSQL？'),
      content: (
        <div style={{ fontSize: 12, lineHeight: 1.9 }}>
          <div>模式：<b>{pgMode === 'overwrite' ? tf('overwrite（先清空目标表再灌）') : tf('upsert（按主键更新）')}</b></div>
          <div>目标：<code>{pgUrl.replace(/(:\/\/[^:/@]+:)[^@]+@/, '$1****@')}</code></div>
          <div style={{ color: '#d46b08' }}>{tf('会在目标库建表并写入数据；请确认连的是客户/测试库，不要连生产库试手。')}</div>
        </div>
      ),
      okText: tf('开始迁移'), cancelText: tf('取消'),
      onOk: async () => {
        setMigrating(true);
        try {
          const r = await opsApi.migrate(pgUrl, pgMode);
          if (!r?.ok) { message.error(r?.error || tf('启动失败')); return; }
          message.success(tf('迁移作业已开始，下方「作业历史」可看逐表日志'));
          await load();
        } catch { /* 拦截器已提示 */ } finally { setMigrating(false); }
      },
    });
  };

  // 迁移入口是否可用：必须是 PG 连接串且不含中文占位（防呆）
  const pgUrlOk = /^postgres(ql)?(\+asyncpg)?:\/\/[^\s一-龥]+$/.test(pgUrl.trim());
  const db = summary?.db;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <Title level={4} style={{ margin: 0 }}>{tf('运维管理')}</Title>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {tf('数据库状态与迁移 / 一键打包交付 / 作业历史；失败会进「平台健康」，不会静默')}
        </Text>
      </div>

      <Row gutter={[12, 12]}>
        <Col xs={24} xl={10}>
          <Card
            size="small"
            title={<Space><DatabaseOutlined /><Text strong>{tf('数据库')}</Text></Space>}
            extra={<Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{tf('刷新')}</Button>}
            style={{ height: '100%' }}
          >
            <Descriptions size="small" column={2} bordered
              styles={{ label: { width: 88, fontSize: 12 }, content: { fontSize: 12 } }}>
              <Descriptions.Item label={tf('引擎')}>
                <Tag color={db?.engine === 'postgresql' ? 'blue' : 'gold'} style={{ marginInlineEnd: 0 }}>
                  {db?.engine === 'postgresql' ? 'PostgreSQL' : 'SQLite'}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={tf('体积')}>{db?.size_mb != null ? `${db.size_mb} MB` : '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('表数')}>{db?.tables ?? '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('数据行')}>{db?.rows ?? '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('连接')} span={2}>
                <Text code style={{ fontSize: 11 }}>{db?.url_masked || '—'}</Text>
              </Descriptions.Item>
            </Descriptions>
            <Space size={8} style={{ marginTop: 10 }} wrap>
              <Button size="small" type="primary" icon={<SwapOutlined />} onClick={() => navigate('/admin/settings/schema-dict')}>
                {tf('迁移 → PostgreSQL')}
              </Button>
              <Button size="small" icon={<FileTextOutlined />} onClick={() => navigate('/admin/settings/schema-dict')}>
                {tf('查看表结构')}
              </Button>
            </Space>
            <Alert
              style={{ marginTop: 10 }} type="info" showIcon
              message={tf('迁移动机：SQLite 只适合本地开发；服务器/客户云上用 PostgreSQL（并发、索引、备份都更可靠）')}
              description={(
                <span style={{ fontSize: 11 }}>
                  {tf('迁移会按 ORM 元数据在目标库建表，并做类型感知的全量同步（可 upsert / overwrite）；迁移前可先预览各表行数。')}
                </span>
              )}
            />

            <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed #f0f0f0' }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{tf('迁移到 PostgreSQL')}</div>
              <Input size="small" value={pgUrl} onChange={(e) => setPgUrl(e.target.value)}
                placeholder="postgresql+asyncpg://用户:密码@主机:5432/库名" style={{ fontSize: 11 }} />
              <Space size={6} style={{ marginTop: 6 }} wrap>
                <Select size="small" value={pgMode} onChange={(v) => setPgMode(v)} style={{ width: 150 }}
                  options={[
                    { value: 'upsert', label: tf('upsert（保留目标数据）') },
                    { value: 'overwrite', label: tf('overwrite（全量覆盖）') },
                  ]} />
                <Button size="small" loading={previewBusy} disabled={!pgUrlOk} onClick={() => void runPreview()}>{tf('预检')}</Button>
                <Button size="small" type="primary" loading={migrating} disabled={!pgUrlOk} onClick={startMigrate}>{tf('开始迁移')}</Button>
              </Space>
              {preview && (
                <div style={{ marginTop: 8, fontSize: 11, color: preview.error ? '#cf1322' : '#595959' }}>
                  {preview.error
                    ? preview.error
                    : `${tf('ORM 表')} ${(preview.tables || []).length} · ${tf('源中有数据')} ${(preview.tables || []).filter((t: any) => (t.source_rows || 0) > 0).length} · ${tf('合计行')} ${(preview.tables || []).reduce((a: number, t: any) => a + Math.max(0, t.source_rows || 0), 0)}`}
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col xs={24} xl={14}>
          <Card
            size="small"
            title={<Space><CloudUploadOutlined /><Text strong>{tf('一键打包（交付给客户）')}</Text></Space>}
            style={{ height: '100%' }}
          >
            <div style={{ fontSize: 12, color: '#595959', lineHeight: 1.9 }}>
              {tf('产物在 ')}<Text code>release-offline/</Text>
              {tf('：镜像 tar + compose + database + nginx + deploy.bat。客户机上解压后跑 deploy.bat 即可，不需要发源码。')}
            </div>
            <Space size={8} style={{ marginTop: 10 }} wrap>
              <Button type="primary" loading={building === 'pack_backend'} onClick={() => startPack('pack_backend')}>
                {tf('打包后端（快）')}
              </Button>
              <Button danger loading={building === 'pack_offline'} onClick={() => startPack('pack_offline')}>
                {tf('全量离线包（慢）')}
              </Button>
              <Button icon={<FileTextOutlined />} onClick={() => navigate('/admin/settings/schema-dict')}>
                {tf('数据库迁移')}
              </Button>
            </Space>
            {anyRunning && <Alert style={{ marginTop: 10 }} type="info" showIcon message={tf('构建进行中，页面每 3 秒自动刷新；可点下方「日志」看实时输出')} />}
          </Card>
        </Col>
      </Row>

      <Card
        size="small"
        title={<Space><Text strong>{tf('作业历史')}</Text><Text type="secondary" style={{ fontSize: 11 }}>{tf('最近 20 次构建/迁移')}</Text></Space>}
        extra={<Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{tf('刷新')}</Button>}
      >
        {jobs.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{tf('还没有构建记录：点上方按钮第一次打包')}</span>} /> : (
          <Table
            size="small" rowKey="id" dataSource={jobs} pagination={{ pageSize: 10 }}
            columns={[
              { title: tf('类型'), dataIndex: 'title', width: 260, ellipsis: true },
              {
                title: tf('状态'), dataIndex: 'status', width: 100,
                render: (v: string) => <Tag color={JOB_UI[v]?.color || 'default'}>{tf(JOB_UI[v]?.text || v)}</Tag>,
              },
              { title: tf('创建时间'), dataIndex: 'created_at', width: 160 },
              { title: tf('结束时间'), dataIndex: 'finished_at', width: 160, render: (v: string | null) => v || '—' },
              { title: tf('结果'), dataIndex: 'message', ellipsis: true, render: (v: string | null) => v || '—' },
              {
                title: tf('操作'), width: 90,
                render: (_: unknown, r: OpsJob) => <Button size="small" type="link" onClick={() => void openLog(r.id)}>{tf('日志')}</Button>,
              },
            ]}
          />
        )}
      </Card>

      <Drawer open={logOpen} onClose={() => setLogOpen(false)} width={900} title={`${tf('构建日志')} · ${logJob}`}
        extra={<Button size="small" icon={<ReloadOutlined />} loading={logBusy} onClick={() => void openLog(logJob)}>{tf('刷新')}</Button>}
      >
        <pre style={{
          background: '#0f172a', color: '#e2e8f0', padding: 12, borderRadius: 8, fontSize: 12,
          lineHeight: 1.6, maxHeight: 'calc(100vh - 220px)', overflow: 'auto', whiteSpace: 'pre-wrap',
        }}>
          {logLines.length ? logLines.join('\n') : (logBusy ? tf('读取中…') : tf('暂无日志'))}
        </pre>
      </Drawer>
    </div>
  );
};

export default OpsCenterPage;
