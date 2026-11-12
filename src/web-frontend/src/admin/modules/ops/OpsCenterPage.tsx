/**
 * 运维管理 —— 交付准备：数据转换（SQLite → PostgreSQL）+ 前端/后端打包 + 产物清单
 * ------------------------------------------------------------------
 * 叫法（2026-11-12 用户纠正）：这里不是"数据迁移"（迁移像是把线上库搬走），
 * 而是**数据转换**——把咱们开发用的 SQLite 整份转成一份 PostgreSQL 数据，
 * 跟打包好的前后端一起交给客户部署使用；开发库本身不动、线上也不会被"切库"。
 *
 * 三块：
 *   ① 当前数据库：引擎/体积/表数/行数（切到 PG 后自动显示 PostgreSQL）
 *   ② 数据转换：导出 PG 可执行 .sql（推荐，无需本机装 PG）+ 可选同时写入目标 PG；
 *      转换是作业，逐表日志、结果进「作业历史」，失败会进「平台健康」
 *   ③ 一键打包：前端 dist / 后端镜像 / 全量离线包（客户只需解压跑 deploy.bat，不发源码）
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App as AntApp, Badge, Button, Card, Checkbox, Col, Descriptions, Drawer, Empty,
  Input, Row, Select, Space, Switch, Table, Tag, Typography,
} from 'antd';
import {
  CheckCircleFilled, CloudDownloadOutlined, CodeOutlined, DatabaseOutlined, FileTextOutlined,
  FolderOpenOutlined, ReloadOutlined, SaveOutlined, SyncOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { tf } from '@/i18n/dict';
import { opsApi, type OpsJob, type OpsSummary } from './api';

const { Text, Title } = Typography;

const JOB_UI: Record<string, { color: string; text: string }> = {
  queued: { color: 'default', text: '排队中' },
  running: { color: 'blue', text: '进行中' },
  success: { color: 'green', text: '成功' },
  failed: { color: 'red', text: '失败' },
  canceled: { color: 'default', text: '已取消' },
};

const KIND_CN: Record<string, string> = {
  pack_frontend: '前端打包',
  pack_backend: '后端打包',
  pack_offline: '全量交付包',
  pg_convert: '数据转换',
  pg_migrate: '数据转换（旧名）',
  selfcheck: '闭环自检',
  pack_source: '源码备份包',
};

interface Preview { ok?: boolean; error?: string; total_rows?: number; tables?: { table: string; rows: number; in_source: boolean }[] }
interface Artifacts {
  release?: { path: string; size_gb: number; images: number; has_dist: boolean; dist_mb: number } | null;
  dist?: { path: string; size_mb: number; mtime: string } | null;
  convert_sql?: { name: string; size_mb: number; at: string }[];
  source_zip?: { name: string; size_mb: number; at: string }[];
}

const fmtMB = (n = 0) => (n >= 1024 ? `${(n / 1024).toFixed(2)} GB` : `${n.toFixed(1)} MB`);

export const OpsCenterPage: React.FC = () => {
  const { modal, message } = AntApp.useApp();
  const navigate = useNavigate();
  const [summary, setSummary] = useState<OpsSummary | null>(null);
  const [jobs, setJobs] = useState<OpsJob[]>([]);
  const [artifacts, setArtifacts] = useState<Artifacts>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  /** 源码备份：是否把开发库（~98MB）一起打进包 */
  const [withDb, setWithDb] = useState(true);

  // 数据转换
  const [emitSql, setEmitSql] = useState(true);
  const [alsoPg, setAlsoPg] = useState(false);
  const [pgUrl, setPgUrl] = useState('');
  const [pgMode, setPgMode] = useState<'upsert' | 'overwrite'>('upsert');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  // 日志抽屉
  const [logOpen, setLogOpen] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logJob, setLogJob] = useState('');
  const [logBusy, setLogBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, j, a] = await Promise.all([opsApi.summary(), opsApi.jobs({ limit: 20 }), opsApi.artifacts()]);
      setSummary(s); setJobs(j || []); setArtifacts(a || {});
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const anyRunning = useMemo(() => jobs.some((j) => j.status === 'running' || j.status === 'queued'), [jobs]);
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => { void load(); }, 3000);
    return () => clearInterval(t);
  }, [anyRunning, load]);

  const openLog = async (jobId: string) => {
    setLogJob(jobId); setLogOpen(true); setLogBusy(true);
    try { const r = await opsApi.jobLog(jobId, 400); setLogLines(r?.lines || []); }
    catch { setLogLines([]); } finally { setLogBusy(false); }
  };

  // ── 数据转换 ────────────────────────────────────────────────
  const pgUrlOk = /^postgres(ql)?(\+asyncpg)?:\/\/[^\s一-龥]+$/.test(pgUrl.trim());
  const canConvert = emitSql || (alsoPg && pgUrlOk);

  const runPreview = async () => {
    setPreviewBusy(true);
    try {
      const r = await opsApi.convertPreview();
      setPreview(r);
      if (r?.error) message.warning(r.error);
      else message.success(`${tf('预检完成')}：${(r?.tables || []).length} ${tf('张表 /')} ${r?.total_rows ?? 0} ${tf('行')}`);
    } catch { /* 拦截器已提示 */ } finally { setPreviewBusy(false); }
  };

  const startConvert = () => {
    modal.confirm({
      title: tf('确认开始数据转换？'),
      content: (
        <div style={{ fontSize: 12, lineHeight: 1.9 }}>
          <div>{tf('输出：')}{emitSql ? tf('PG 可执行 SQL 文件（推荐）') : '—'}{alsoPg ? tf(' + 写入目标 PostgreSQL') : ''}</div>
          {alsoPg && <div>{tf('目标：')}<code>{pgUrl.replace(/(:\/\/[^:/@]+:)[^@]+@/, '$1****@')}</code>（{pgMode}）</div>}
          <div style={{ color: '#8c8c8c' }}>{tf('只读开发库；不会改动 SQLite，也不会"切换"线上数据库。')}</div>
        </div>
      ),
      okText: tf('开始转换'), cancelText: tf('取消'),
      onOk: async () => {
        setBusy('convert');
        try {
          const r = await opsApi.convert({ emit_sql: emitSql, pg_url: alsoPg ? pgUrl.trim() : '', mode: pgMode });
          if (!r?.ok) { message.error(r?.error || tf('启动失败')); return; }
          message.success(tf('转换作业已开始，可在「作业历史」看逐表日志'));
          await load();
        } catch { /* 拦截器已提示 */ } finally { setBusy(''); }
      },
    });
  };

  // ── 打包 ───────────────────────────────────────────────────
  const startPack = (kind: 'pack_frontend' | 'pack_backend' | 'pack_offline') => {
    const info: Record<string, { title: string; desc: React.ReactNode; ok: string }> = {
      pack_frontend: {
        title: tf('只打包前端？'),
        desc: <div>{tf('执行')} <code>npm run build</code>{tf('，产出')} <code>src/web-frontend/dist</code>{tf('（不需要 Docker，最快）。')}</div>,
        ok: tf('开始构建'),
      },
      pack_backend: {
        title: tf('重新打包后端镜像？'),
        desc: <div>{tf('执行')} <code>build-backend-only.bat</code>{tf('：只重建')} <code>web3d-backend.offline.tar</code>{tf('，不动前端/nginx/基础镜像。')}</div>,
        ok: tf('开始构建'),
      },
      pack_offline: {
        title: tf('构建全量离线交付包？'),
        desc: <div>{tf('执行')} <code>build-offline.bat</code>{tf('：前端 dist + 后端/nginx/convert 镜像 + 基础镜像 + compose + deploy.bat，整套交付给客户。')}</div>,
        ok: tf('开始构建'),
      },
    };
    const i = info[kind];
    modal.confirm({
      title: i.title,
      content: (
        <div style={{ fontSize: 12, lineHeight: 1.9 }}>
          {i.desc}
          <div style={{ color: '#d46b08' }}>{tf('这会在本机真实执行构建，请确认本机 Docker（后端/全量）或 Node（前端）可用。')}</div>
        </div>
      ),
      okText: i.ok, cancelText: tf('取消'),
      onOk: async () => {
        setBusy(kind);
        try {
          const r = await opsApi.pack(kind);
          if (!r?.ok) { message.error(r?.error || tf('启动失败')); return; }
          message.success(tf('已开始构建，可在下方看日志'));
          await load();
        } catch { /* 拦截器已提示 */ } finally { setBusy(''); }
      },
    });
  };

  const startSourceBackup = () => {
    modal.confirm({
      title: tf('生成源码备份包？'),
      content: (
        <div style={{ fontSize: 12, lineHeight: 1.9 }}>
          <div>{tf('内容：后端 + 前端 + 手机端源码 + 必要配置 + 文档(Markdown)')}{withDb ? tf(' + 开发数据库(98MB)') : ''}</div>
          <div style={{ color: '#8c8c8c' }}>{tf('排除：模型/素材、第三方开源工程源码、node_modules、dist/www/build、日志与测试产物。')}</div>
          <div>{tf('产物：release-source/web3d-source-<时间>.zip，拷到另一台电脑解压即可按 README 跑起来。')}</div>
        </div>
      ),
      okText: tf('开始打包'), cancelText: tf('取消'),
      onOk: async () => {
        setBusy('pack_source');
        try {
          const r = await opsApi.sourceBackup(withDb);
          if (!r?.ok) { message.error(r?.error || tf('启动失败')); return; }
          message.success(tf('源码打包已开始（约 1~2 分钟），完成后在作业历史看体积与日志'));
          await load();
        } catch { /* 拦截器已提示 */ } finally { setBusy(''); }
      },
    });
  };

  const runSelfcheck = async () => {
    setBusy('selfcheck');
    try {
      const r = await opsApi.selfcheck();
      if (!r?.ok) { message.error(r?.error || tf('启动失败')); return; }
      message.success(tf('自检已开始，结果在「作业历史 → 日志」（约 10 秒）'));
      await load();
    } catch { /* 拦截器已提示 */ } finally { setBusy(''); }
  };

  const db = summary?.db;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <Title level={4} style={{ margin: 0 }}>{tf('运维管理')}</Title>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {tf('交付准备：把开发数据转换成 PostgreSQL、把前端后端打包成客户可部署的交付包')}
        </Text>
      </div>

      <Row gutter={[12, 12]}>
        {/* ① 当前数据库 */}
        <Col xs={24} xl={9}>
          <Card
            size="small"
            title={<Space><DatabaseOutlined /><Text strong>{tf('① 当前开发数据库')}</Text></Space>}
            extra={<Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{tf('刷新')}</Button>}
            style={{ height: '100%' }}
          >
            <Descriptions size="small" column={2} bordered
              styles={{ label: { width: 76, fontSize: 12 }, content: { fontSize: 12 } }}>
              <Descriptions.Item label={tf('引擎')}>
                <Tag color={db?.engine === 'postgresql' ? 'blue' : 'gold'} style={{ marginInlineEnd: 0 }}>
                  {db?.engine === 'postgresql' ? 'PostgreSQL' : 'SQLite'}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={tf('体积')}>{db?.size_mb != null ? `${db.size_mb} MB` : '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('表数')}>{db?.tables ?? '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('数据行')}>{db?.rows ?? '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('连接')} span={2}>
                <Text code style={{ fontSize: 11 }} ellipsis={{ tooltip: db?.url_masked }}>
                  {db?.url_masked || '—'}
                </Text>
              </Descriptions.Item>
            </Descriptions>
            <Button size="small" icon={<FileTextOutlined />} style={{ marginTop: 10 }}
              onClick={() => navigate('/admin/settings/schema-dict')}>
              {tf('查看表结构（数据字典）')}
            </Button>
            <Alert
              style={{ marginTop: 10 }} type="info" showIcon
              message={tf('开发库只用于本地开发；客户/服务器统一用 PostgreSQL（并发、索引、备份更可靠）')}
            />
          </Card>
        </Col>

        {/* ② 数据转换 */}
        <Col xs={24} xl={15}>
          <Card
            size="small"
            title={<Space><SyncOutlined /><Text strong>{tf('② 数据转换（SQLite → PostgreSQL）')}</Text></Space>}
            style={{ height: '100%' }}
          >
            <div style={{ fontSize: 12, color: '#595959', lineHeight: 1.9 }}>
              {tf('把开发库整份转成 PostgreSQL 数据，跟打包好的前后端一起交给客户部署；开发库不动、线上也不会被"切库"。')}
            </div>

            <Space direction="vertical" size={8} style={{ width: '100%', marginTop: 8 }}>
              <Checkbox checked={emitSql} onChange={(e) => setEmitSql(e.target.checked)}>
                {tf('导出 PG 可执行 SQL 文件（推荐，本机无需安装 PostgreSQL）')}
              </Checkbox>
              <Checkbox checked={alsoPg} onChange={(e) => setAlsoPg(e.target.checked)}>
                {tf('同时写入一个已存在的 PostgreSQL（建表 + 灌数据）')}
              </Checkbox>
              {alsoPg && (
                <Space.Compact style={{ width: '100%' }}>
                  <Input size="small" value={pgUrl} onChange={(e) => setPgUrl(e.target.value)}
                    placeholder="postgresql+asyncpg://用户:密码@主机:5432/库名" style={{ fontSize: 11 }} />
                  <Select size="small" value={pgMode} onChange={(v) => setPgMode(v)} style={{ width: 150 }}
                    options={[
                      { value: 'upsert', label: tf('upsert（保留目标数据）') },
                      { value: 'overwrite', label: tf('overwrite（全量覆盖）') },
                    ]} />
                </Space.Compact>
              )}
            </Space>

            <Space size={8} style={{ marginTop: 10 }} wrap>
              <Button size="small" loading={previewBusy} onClick={() => void runPreview()}>{tf('预检（表与行数）')}</Button>
              <Button size="small" type="primary" disabled={!canConvert} loading={busy === 'convert'} onClick={startConvert}>
                {tf('开始转换')}
              </Button>
            </Space>

            {preview && (
              <div style={{ marginTop: 8, fontSize: 11, color: preview.error ? '#cf1322' : '#595959' }}>
                {preview.error
                  ? preview.error
                  : `${tf('将转换')} ${(preview.tables || []).length} ${tf('张表 /')} ${preview.total_rows ?? 0} ${tf('行')}`
                    + ` · ${tf('场景/实例含 base64 海报，SQL 较大属正常（会自动压一份 .sql.gz）')}`}
              </div>
            )}

            {!!artifacts.convert_sql?.length && (
              <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px dashed #f0f0f0' }}>
                <Text type="secondary" style={{ fontSize: 11 }}>{tf('已生成的转换文件（交付时随包给客户 psql -f 导入）')}</Text>
                <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {artifacts.convert_sql.map((f) => (
                    <Text key={f.name} style={{ fontSize: 11 }}>
                      <FolderOpenOutlined /> {f.name} · {fmtMB(f.size_mb)} · {f.at}
                    </Text>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </Col>
      </Row>

      {/* ③ 打包 */}
      <Card
        size="small"
        title={<Space><CloudDownloadOutlined /><Text strong>{tf('③ 一键打包（前端 + 后端）')}</Text></Space>}
      >
        <Row gutter={[12, 12]}>
          <Col xs={24} xl={14}>
            <div style={{ fontSize: 12, color: '#595959', lineHeight: 1.9 }}>
              {tf('三种粒度：只发前端 → 只发后端 → 整套离线包。全量包在')} <Text code>release-offline/</Text>
              {tf('，客户解压后跑')} <Text code>deploy.bat</Text> {tf('即可，不需要源码。')}
            </div>
            <Space size={8} style={{ marginTop: 10 }} wrap>
              <Button icon={<CodeOutlined />} loading={busy === 'pack_frontend'} onClick={() => startPack('pack_frontend')}>
                {tf('只打包前端（快）')}
              </Button>
              <Button type="primary" loading={busy === 'pack_backend'} onClick={() => startPack('pack_backend')}>
                {tf('只打包后端镜像')}
              </Button>
              <Button danger loading={busy === 'pack_offline'} onClick={() => startPack('pack_offline')}>
                {tf('全量离线交付包')}
              </Button>
              <Button type="dashed" loading={busy === 'selfcheck'} onClick={() => void runSelfcheck()}>
                {tf('闭环自检')}
              </Button>
            </Space>
            <Space size={8} style={{ marginTop: 8 }} wrap>
              <Switch size="small" checked={withDb} onChange={setWithDb} />
              <Text style={{ fontSize: 12 }}>{tf('源码包含开发数据库（98MB）')}</Text>
              <Button icon={<SaveOutlined />} loading={busy === 'pack_source'} onClick={startSourceBackup}>
                {tf('源码备份包（拷到其他电脑用）')}
              </Button>
            </Space>
          </Col>
          <Col xs={24} xl={10}>
            <div style={{ fontSize: 12, lineHeight: 1.9 }}>
              <div>
                <Text strong>{tf('全量包')}</Text>：
                {artifacts.release
                  ? <Tag color="green" style={{ marginInlineEnd: 0 }}>{artifacts.release.size_gb} GB · {artifacts.release.images} {tf('个镜像')} · {tf('含前端 dist')} {fmtMB(artifacts.release.dist_mb)}</Tag>
                  : <Text type="secondary">{tf('尚未构建')}</Text>}
              </div>
              <div style={{ marginTop: 4 }}>
                <Text strong>{tf('前端 dist')}</Text>：
                {artifacts.dist
                  ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>{fmtMB(artifacts.dist.size_mb)} · {artifacts.dist.mtime}</Tag>
                  : <Text type="secondary">{tf('尚未构建')}</Text>}
              </div>
              <div style={{ marginTop: 4 }}>
                <Text strong>{tf('源码包')}</Text>：
                {artifacts.source_zip?.length
                  ? <Tag color="purple" style={{ marginInlineEnd: 0 }}>{artifacts.source_zip[0].name} · {fmtMB(artifacts.source_zip[0].size_mb)}</Tag>
                  : <Text type="secondary">{tf('尚未打包')}</Text>}
              </div>
              {anyRunning && <Badge status="processing" text={tf('构建进行中，每 3 秒自动刷新')} style={{ marginTop: 6 }} />}
            </div>
          </Col>
        </Row>
      </Card>

      {/* ④ 作业历史 */}
      <Card
        size="small"
        title={<Space><Text strong>{tf('作业历史')}</Text><Text type="secondary" style={{ fontSize: 11 }}>{tf('最近 20 次转换/打包')}</Text></Space>}
        extra={<Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>{tf('刷新')}</Button>}
      >
        {jobs.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{tf('还没有记录：先做一次数据转换或打包')}</span>} />
        ) : (
          <Table
            size="small" rowKey="id" dataSource={jobs} pagination={{ pageSize: 10 }}
            columns={[
              {
                title: tf('类型'), dataIndex: 'kind', width: 130,
                render: (v: string) => <Tag color="purple" style={{ marginInlineEnd: 0 }}>{tf(KIND_CN[v] || v)}</Tag>,
              },
              { title: tf('说明'), dataIndex: 'title', ellipsis: true },
              {
                title: tf('状态'), dataIndex: 'status', width: 100,
                render: (v: string) => (
                  <Tag color={JOB_UI[v]?.color || 'default'} icon={v === 'success' ? <CheckCircleFilled /> : undefined}>
                    {tf(JOB_UI[v]?.text || v)}
                  </Tag>
                ),
              },
              { title: tf('创建时间'), dataIndex: 'created_at', width: 160 },
              { title: tf('结果'), dataIndex: 'message', ellipsis: true, render: (v: string | null) => v || '—' },
              {
                title: tf('操作'), width: 80,
                render: (_: unknown, r: OpsJob) => <Button size="small" type="link" onClick={() => void openLog(r.id)}>{tf('日志')}</Button>,
              },
            ]}
          />
        )}
      </Card>

      <Drawer open={logOpen} onClose={() => setLogOpen(false)} width={900} title={`${tf('作业日志')} · ${logJob}`}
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
