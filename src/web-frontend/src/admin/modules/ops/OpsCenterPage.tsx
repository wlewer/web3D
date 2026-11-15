/**
 * 运维管理 —— 交付准备：数据转换（SQLite → PostgreSQL）+ 前端/后端打包 + 产物清单
 * ------------------------------------------------------------------
 * 叫法（2026-11-12 用户纠正）：这里不是"数据迁移"（迁移像是把线上库搬走），
 * 而是**数据转换**——把咱们开发用的 SQLite 整份转成一份 PostgreSQL 数据，
 * 跟打包好的前后端一起交给客户部署使用；开发库本身不动、线上也不会被"切库"。
 *
 * 版面（2026-11-12 按仪表盘的结构重排，用户要求"清晰明确"）：
 *   ① 顶部总览条：数据库 / 交付产物 / 作业 三组指标方框（产物可点 → 本机文件管理器定位）
 *   ② 两列操作区：左「数据转换」右「一键打包」，每个动作一行（说明 + 按钮）
 *   ③ 作业历史：全宽表格，「产物」列是可直接点开的文件/文件夹路径
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntApp, Alert, Badge, Button, Card, Checkbox, Col, Drawer, Empty,
  Input, Row, Select, Space, Switch, Table, Tag, Tooltip, Typography,
} from 'antd';
import {
  CheckCircleFilled, CloudDownloadOutlined, CodeOutlined, DatabaseOutlined, ExperimentOutlined,
  FileTextOutlined, FolderOpenOutlined, HistoryOutlined, InboxOutlined, ReloadOutlined,
  SaveOutlined, SyncOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { tf } from '@/i18n/dict';
import {
  opsApi, type JobFile, type OpsJob, type OpsSummary, type PackContractItem, type PackVerifyResult,
} from './api';

const { Text } = Typography;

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
interface ArtifactFile { name: string; path?: string; size_mb: number; at: string }
interface Artifacts {
  release?: { path: string; size_gb: number; images: number; has_dist: boolean; dist_mb: number } | null;
  dist?: { path: string; size_mb: number; mtime: string } | null;
  convert_sql?: ArtifactFile[];
  source_zip?: ArtifactFile[];
}

const fmtMB = (n = 0) => (n >= 1024 ? `${(n / 1024).toFixed(2)} GB` : `${n.toFixed(1)} MB`);

/** 指标方框（对齐仪表盘的 StripMetric 观感）：标签在上、数值在下，可点时悬停高亮 */
const Metric: React.FC<{
  label: string; value: React.ReactNode; color?: string; hint?: string; onClick?: () => void;
}> = ({ label, value, color, hint, onClick }) => (
  <div
    role={onClick ? 'button' : undefined}
    tabIndex={onClick ? 0 : undefined}
    onClick={onClick}
    onKeyDown={(e) => { if (onClick && (e.key === 'Enter' || e.key === ' ')) onClick(); }}
    title={hint}
    style={{
      border: '1px solid #eef0f3', borderRadius: 8, background: '#fafbfc', padding: '7px 10px',
      minWidth: 0, cursor: onClick ? 'pointer' : 'default', transition: 'all .15s',
    }}
    onMouseEnter={(e) => { if (onClick) { e.currentTarget.style.borderColor = '#c7d2fe'; e.currentTarget.style.background = '#f5f7ff'; } }}
    onMouseLeave={(e) => { if (onClick) { e.currentTarget.style.borderColor = '#eef0f3'; e.currentTarget.style.background = '#fafbfc'; } }}
  >
    <div style={{ fontSize: 11, color: '#8c8c8c', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
    <div style={{ fontSize: 15, fontWeight: 600, color: color || '#262626', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {value}
    </div>
  </div>
);

/** 产物路径标签：点击 = 在本机资源管理器定位（文件选中；已清理的退一步打开所在目录） */
const FileChip: React.FC<{ f: JobFile; onReveal: (p: string) => void }> = ({ f, onReveal }) => (
  <Tooltip
    title={f.exists
      ? <>{tf('点击打开所在文件夹（资源管理器选中该文件）')}<br />{f.path}</>
      : <>{tf('产物已清理，点击打开所在目录')}<br />{f.path}</>}
  >
    <Tag
      color={f.exists ? (f.is_dir ? 'geekblue' : 'green') : 'default'}
      icon={<FolderOpenOutlined />}
      style={{
        marginInlineEnd: 4, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'pointer',
      }}
      onClick={() => onReveal(f.path)}
    >
      {f.name}{f.size_mb != null ? ` · ${fmtMB(f.size_mb)}` : f.is_dir ? ` · ${tf('文件夹')}` : ''}
      {!f.exists && <span style={{ color: '#bfbfbf' }}> · {tf('已清理')}</span>}
    </Tag>
  </Tooltip>
);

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
  const [logPath, setLogPath] = useState('');
  const [logBusy, setLogBusy] = useState(false);

  // 打包必需项清单（记录在册）+ 最近一包核对
  const [pkgOpen, setPkgOpen] = useState(false);
  const [pkgBusy, setPkgBusy] = useState(false);
  const [pkgItems, setPkgItems] = useState<PackContractItem[]>([]);
  const [pkgVerify, setPkgVerify] = useState<PackVerifyResult | null>(null);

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

  const jobStats = useMemo(() => ({
    ok: jobs.filter((j) => j.status === 'success').length,
    fail: jobs.filter((j) => j.status === 'failed').length,
    run: jobs.filter((j) => j.status === 'running' || j.status === 'queued').length,
  }), [jobs]);

  /** 点开产物所在文件夹（后端在本机执行 explorer /select；已清理的自动退到所在目录） */
  const reveal = async (path?: string | null) => {
    if (!path) return;
    try {
      const r = await opsApi.reveal(path);
      if (!r?.ok) { message.warning(r?.error || tf('无法打开文件夹')); return; }
      if (r?.fallback === 'parent') message.warning(r?.message || tf('产物已清理，已打开所在目录'));
      else message.success(tf('已在资源管理器打开（文件已选中）'));
    } catch { /* 拦截器已提示 */ }
  };

  const openLog = async (job: OpsJob) => {
    setLogJob(job.id); setLogPath(job.log_path || ''); setLogOpen(true); setLogBusy(true);
    try { const r = await opsApi.jobLog(job.id, 400); setLogLines(r?.lines || []); }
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
          message.success(tf('转换作业已开始，可在「作业历史」看逐表日志与产物路径'));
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
          message.success(tf('已开始构建，可在下方作业历史看日志与产物'));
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
          message.success(tf('源码打包已开始（约 1~2 分钟），完成后在作业历史看体积与产物路径'));
          await load();
        } catch { /* 拦截器已提示 */ } finally { setBusy(''); }
      },
    });
  };

  /** 打包必需项清单：先取契约，再对最新包核对（缺项会标红） */
  const loadPackList = async () => {
    setPkgBusy(true);
    try {
      const [c, v] = await Promise.all([
        opsApi.packContract().catch(() => null),
        opsApi.packVerify().catch(() => null),
      ]);
      setPkgVerify(v);
      setPkgItems((v?.items?.length ? v.items : c?.items) || []);
    } finally { setPkgBusy(false); }
  };
  const openPackList = () => { setPkgOpen(true); void loadPackList(); };

  const runSelfcheck = async () => {    setBusy('selfcheck');
    try {
      const r = await opsApi.selfcheck();
      if (!r?.ok) { message.error(r?.error || tf('启动失败')); return; }
      message.success(tf('自检已开始，结果在「作业历史 → 日志」（约 10 秒）'));
      await load();
    } catch { /* 拦截器已提示 */ } finally { setBusy(''); }
  };

  const db = summary?.db;
  const srcZip = artifacts.source_zip?.[0];
  const convSql = artifacts.convert_sql?.[0];

  const PACK_ACTIONS: {
    key: string; icon: React.ReactNode; title: string; desc: string; btn: string;
    type?: 'primary' | 'default' | 'dashed'; danger?: boolean; run: () => void; extra?: React.ReactNode;
  }[] = [
    {
      key: 'pack_frontend', icon: <CodeOutlined />, title: tf('前端 dist'),
      desc: 'npm run build → src/web-frontend/dist（最快，无需 Docker）',
      btn: tf('构建前端'), run: () => startPack('pack_frontend'),
    },
    {
      key: 'pack_backend', icon: <CloudDownloadOutlined />, title: tf('后端镜像'),
      desc: 'build-backend-only.bat → release-offline/backend/images/*.tar',
      btn: tf('构建镜像'), type: 'primary', run: () => startPack('pack_backend'),
    },
    {
      key: 'pack_offline', icon: <InboxOutlined />, title: tf('全量离线交付包'),
      desc: 'build-offline.bat → release-offline/（镜像 + dist + compose + deploy.bat）',
      btn: tf('构建全量包'), danger: true, run: () => startPack('pack_offline'),
    },
    {
      key: 'pack_source', icon: <SaveOutlined />, title: tf('源码备份包'),
      desc: '前后端 + 手机端源码（排除模型/开源库/产物）→ release-source/*.zip',
      btn: tf('打包源码'), run: startSourceBackup,
      extra: (
        <Space size={6}>
          <Switch size="small" checked={withDb} onChange={setWithDb} />
          <Text type="secondary" style={{ fontSize: 11 }}>{tf('含开发数据库')}</Text>
        </Space>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* ① 总览条：数据库 / 交付产物 / 作业 三组指标（产物可点 → 本机文件管理器定位） */}
      <Card size="small" styles={{ body: { padding: '10px 14px' } }} style={{ borderLeft: '3px solid #1677ff' }}>
        <div style={{ display: 'flex', alignItems: 'stretch', gap: 14, flexWrap: 'wrap', rowGap: 10 }}>
          <div style={{ flex: '3 1 0', minWidth: 240 }}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              <DatabaseOutlined /> {tf('当前开发数据库')}
              <Button size="small" type="link" style={{ padding: 0, marginLeft: 8, fontSize: 11 }}
                onClick={() => navigate('/admin/settings/schema-dict')}>
                {tf('查看表结构')}
              </Button>
            </Text>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 8, marginTop: 6 }}>
              <Metric label={tf('引擎')} value={db?.engine === 'postgresql' ? 'PostgreSQL' : 'SQLite'}
                color={db?.engine === 'postgresql' ? '#1677ff' : '#d48806'} hint={db?.url_masked || undefined} />
              <Metric label={tf('体积')} value={db?.size_mb != null ? `${db.size_mb} MB` : '—'} />
              <Metric label={tf('表数')} value={db?.tables ?? '—'} />
              <Metric label={tf('数据行')} value={db?.rows ?? '—'} />
            </div>
          </div>

          <div style={{ flex: '3 1 0', minWidth: 240, paddingLeft: 14, borderLeft: '1px solid #f0f0f0' }}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              <FolderOpenOutlined /> {tf('交付产物（点击定位到文件）')}
            </Text>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 8, marginTop: 6 }}>
              <Metric label={tf('全量包')} value={artifacts.release ? `${artifacts.release.size_gb} GB` : tf('未构建')}
                color={artifacts.release ? '#52c41a' : '#bfbfbf'}
                hint={artifacts.release ? `${artifacts.release.path} · ${artifacts.release.images} ${tf('个镜像')}` : undefined}
                onClick={artifacts.release ? () => void reveal(artifacts.release?.path) : undefined} />
              <Metric label={tf('前端 dist')} value={artifacts.dist ? fmtMB(artifacts.dist.size_mb) : tf('未构建')}
                color={artifacts.dist ? '#1677ff' : '#bfbfbf'} hint={artifacts.dist?.path}
                onClick={artifacts.dist ? () => void reveal(artifacts.dist?.path) : undefined} />
              <Metric label={tf('源码包')} value={srcZip ? fmtMB(srcZip.size_mb) : tf('未打包')}
                color={srcZip ? '#722ed1' : '#bfbfbf'} hint={srcZip?.path}
                onClick={srcZip?.path ? () => void reveal(srcZip.path) : undefined} />
              <Metric label={tf('转换 SQL')} value={convSql ? fmtMB(convSql.size_mb) : tf('未转换')}
                color={convSql ? '#13c2c2' : '#bfbfbf'} hint={convSql?.path}
                onClick={convSql?.path ? () => void reveal(convSql.path) : undefined} />
            </div>
          </div>

          <div style={{ flex: '1.4 1 0', minWidth: 150, paddingLeft: 14, borderLeft: '1px solid #f0f0f0', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 6 }}>
            <Space size={6}>
              <HistoryOutlined style={{ color: '#8c8c8c' }} />
              <Text type="secondary" style={{ fontSize: 11 }}>{tf('作业（近 20 次）')}</Text>
              <Tooltip title={tf('刷新')}>
                <Button size="small" type="text" icon={<ReloadOutlined />} loading={loading}
                  onClick={() => void load()} style={{ width: 22, height: 22, minWidth: 22 }} />
              </Tooltip>
            </Space>
            <Space size={10} wrap>
              <Text strong style={{ color: '#52c41a' }}>{tf('成功')} {jobStats.ok}</Text>
              <Text strong style={{ color: jobStats.fail ? '#cf1322' : '#8c8c8c' }}>{tf('失败')} {jobStats.fail}</Text>
            </Space>
            {anyRunning
              ? <Badge status="processing" text={<span style={{ fontSize: 11 }}>{tf('进行中，3 秒自动刷新')}</span>} />
              : <Text type="secondary" style={{ fontSize: 11 }}>{tf('无进行中的作业')}</Text>}
          </div>
        </div>
      </Card>

      {/* ② 两列操作区 */}
      <Row gutter={[12, 12]} align="stretch">
        <Col xs={24} xl={13}>
          <Card
            size="small" style={{ height: '100%', borderTop: '2px solid #1677ff' }}
            title={<Space><SyncOutlined /><Text strong>{tf('数据转换（SQLite → PostgreSQL）')}</Text></Space>}
          >
            <div style={{ fontSize: 12, color: '#595959', lineHeight: 1.8 }}>
              {tf('把开发库整份转成 PostgreSQL 数据，跟打包好的前后端一起交给客户部署；开发库不动、线上也不会被"切库"。')}
            </div>

            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: '8px 10px' }}>
                <Text type="secondary" style={{ fontSize: 11 }}>{tf('① 选择输出方式')}</Text>
                <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <Checkbox checked={emitSql} onChange={(e) => setEmitSql(e.target.checked)}>
                    {tf('导出 PG 可执行 SQL 文件（推荐，本机无需安装 PostgreSQL）')}
                  </Checkbox>
                  <Checkbox checked={alsoPg} onChange={(e) => setAlsoPg(e.target.checked)}>
                    {tf('同时写入一个已存在的 PostgreSQL（建表 + 灌数据）')}
                  </Checkbox>
                </div>
              </div>

              {alsoPg && (
                <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: '8px 10px' }}>
                  <Text type="secondary" style={{ fontSize: 11 }}>{tf('② 目标 PostgreSQL 连接')}</Text>
                  <Space.Compact style={{ width: '100%', marginTop: 4 }}>
                    <Input size="small" value={pgUrl} onChange={(e) => setPgUrl(e.target.value)}
                      placeholder="postgresql+asyncpg://用户:密码@主机:5432/库名" style={{ fontSize: 11 }} />
                    <Select size="small" value={pgMode} onChange={(v) => setPgMode(v)} style={{ width: 150 }}
                      options={[
                        { value: 'upsert', label: tf('upsert（保留目标数据）') },
                        { value: 'overwrite', label: tf('overwrite（全量覆盖）') },
                      ]} />
                  </Space.Compact>
                </div>
              )}

              <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: '8px 10px' }}>
                <Text type="secondary" style={{ fontSize: 11 }}>{alsoPg ? tf('③ 预检并开始') : tf('② 预检并开始')}</Text>
                <Space size={8} style={{ marginTop: 6 }} wrap>
                  <Button size="small" loading={previewBusy} onClick={() => void runPreview()}>{tf('预检（表与行数）')}</Button>
                  <Button size="small" type="primary" disabled={!canConvert} loading={busy === 'convert'} onClick={startConvert}>
                    {tf('开始转换')}
                  </Button>
                </Space>
                {preview && (
                  <div style={{ marginTop: 6, fontSize: 11, color: preview.error ? '#cf1322' : '#595959' }}>
                    {preview.error
                      ? preview.error
                      : `${tf('将转换')} ${(preview.tables || []).length} ${tf('张表 /')} ${preview.total_rows ?? 0} ${tf('行')}`
                        + ` · ${tf('场景/实例含 base64 海报，SQL 较大属正常（会自动压一份 .sql.gz）')}`}
                  </div>
                )}
              </div>
            </div>

            {!!artifacts.convert_sql?.length && (
              <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px dashed #f0f0f0' }}>
                <Text type="secondary" style={{ fontSize: 11 }}>{tf('已生成的转换文件（点击定位；交付时随包给客户 psql -f 导入）')}</Text>
                <div style={{ marginTop: 6 }}>
                  {artifacts.convert_sql.map((f) => (
                    <FileChip key={f.name} f={{ path: f.path || '', name: f.name, is_dir: false, exists: !!f.path, size_mb: f.size_mb }}
                      onReveal={(p) => void reveal(p)} />
                  ))}
                </div>
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} xl={11}>
          <Card
            size="small" style={{ height: '100%', borderTop: '2px solid #52c41a' }}
            title={<Space><CloudDownloadOutlined /><Text strong>{tf('一键打包（前端 + 后端）')}</Text></Space>}
            extra={(
              <Space size={8}>
                <Button size="small" icon={<InboxOutlined />} onClick={openPackList}>{tf('必需清单')}</Button>
                <Button size="small" icon={<ExperimentOutlined />} loading={busy === 'selfcheck'} onClick={() => void runSelfcheck()}>{tf('闭环自检')}</Button>
              </Space>
            )}
          >
            <div style={{ fontSize: 12, color: '#595959', lineHeight: 1.8 }}>
              {tf('三种粒度：只发前端 → 只发后端 → 整套离线包；全量包在')} <Text code>release-offline/</Text>
              {tf('，客户解压后跑')} <Text code>deploy.bat</Text> {tf('即可，不需要源码。')}
            </div>
            <div style={{ marginTop: 6 }}>
              {PACK_ACTIONS.map((a) => (
                <div key={a.key} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderTop: '1px dashed #f0f0f0' }}>
                  <span style={{ fontSize: 16, color: '#8c8c8c', flex: 'none' }}>{a.icon}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {a.title}{a.extra}
                    </div>
                    <div style={{ fontSize: 11, color: '#8c8c8c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.desc}</div>
                  </div>
                  <Button size="small" type={a.type} danger={a.danger} loading={busy === a.key} onClick={a.run}>{a.btn}</Button>
                </div>
              ))}
            </div>
          </Card>
        </Col>
      </Row>

      {/* ③ 作业历史：产物路径可直接点开定位 */}
      <Card
        size="small"
        title={<Space><HistoryOutlined /><Text strong>{tf('作业历史')}</Text><Text type="secondary" style={{ fontSize: 11 }}>{tf('最近 20 次转换/打包；点产物标签 = 打开所在文件夹')}</Text></Space>}
      >
        {jobs.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{tf('还没有记录：先做一次数据转换或打包')}</span>} />
        ) : (
          <Table
            size="small" rowKey="id" dataSource={jobs} pagination={{ pageSize: 10 }}
            columns={[
              { title: tf('创建时间'), dataIndex: 'created_at', width: 150 },
              {
                title: tf('作业'), dataIndex: 'kind', width: 210,
                render: (v: string, r: OpsJob) => (
                  <div style={{ minWidth: 0 }}>
                    <Tag color="purple" style={{ marginInlineEnd: 4 }}>{tf(KIND_CN[v] || v)}</Tag>
                    <Text type="secondary" style={{ fontSize: 11 }}>{r.title}</Text>
                  </div>
                ),
              },
              {
                title: tf('状态'), dataIndex: 'status', width: 90,
                render: (v: string) => (
                  <Tag color={JOB_UI[v]?.color || 'default'} icon={v === 'success' ? <CheckCircleFilled /> : undefined}>
                    {tf(JOB_UI[v]?.text || v)}
                  </Tag>
                ),
              },
              { title: tf('结果'), dataIndex: 'message', ellipsis: true, render: (v: string | null) => v || '—' },
              {
                title: tf('产物（点击定位）'), dataIndex: 'files',
                render: (files: JobFile[] | undefined) => (files?.length
                  ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>{files.map((f) => <FileChip key={f.path} f={f} onReveal={(p) => void reveal(p)} />)}</div>
                  : <Text type="secondary" style={{ fontSize: 11 }}>—</Text>),
              },
              {
                title: tf('操作'), width: 70,
                render: (_: unknown, r: OpsJob) => (
                  <Button size="small" type="link" icon={<FileTextOutlined />} onClick={() => void openLog(r)}>{tf('日志')}</Button>
                ),
              },
            ]}
          />
        )}
      </Card>

      {/* 打包必需项清单（记录在册）：每次打包都按它核对，缺一项即判失败 */}
      <Drawer
        open={pkgOpen} onClose={() => setPkgOpen(false)} width={780}
        title={(
          <Space>
            <InboxOutlined />
            <span>{tf('打包必需项清单')}</span>
            <Text type="secondary" style={{ fontSize: 11 }}>{tf('每次打包都按此清单核对，缺一项即判失败')}</Text>
          </Space>
        )}
        extra={<Button size="small" icon={<ReloadOutlined />} loading={pkgBusy} onClick={() => void loadPackList()}>{tf('核对最新包')}</Button>}
      >
        {pkgVerify && (pkgVerify.ok
          ? <Alert type="success" showIcon style={{ marginBottom: 10 }}
              message={`${tf('最新包')}：${pkgVerify.zip} · ${pkgVerify.files ?? '—'} ${tf('个文件')} / ${pkgVerify.size_mb ?? '—'} MB · ${tf('必需项')} ${pkgVerify.passed}/${pkgVerify.total} ${tf('全通过')}`} />
          : <Alert type="error" showIcon style={{ marginBottom: 10 }}
              message={`${tf('最新包核对未通过')}：${pkgVerify.error || (pkgVerify.missing || []).map((m) => m.path).join('、')}`} />)}
        <Alert type="info" showIcon style={{ marginBottom: 10, fontSize: 12 }}
          message={tf('这些目录/文件是"解压即可跑"的底线：缺后端入口、前端配置、手机端 www 源码、启动脚本依赖、转换服务等任一，打包作业会直接判失败并在日志里列出缺项。')} />
        {pkgItems.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{pkgBusy ? tf('读取中…') : tf('暂无清单')}</span>} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {pkgItems.map((it) => (
              <div key={`${it.kind}:${it.path}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', borderBottom: '1px dashed #f5f5f5' }}>
                <Tag color={it.ok === false ? 'red' : it.ok ? 'green' : 'default'} style={{ marginInlineEnd: 0, minWidth: 46, textAlign: 'center' }}>
                  {it.ok === false ? tf('缺失') : it.ok ? 'OK' : '·'}
                </Tag>
                <Text code style={{ fontSize: 12 }}>{it.path}</Text>
                <Text type="secondary" style={{ fontSize: 11 }}>{it.label}{it.detail ? ` · ${it.detail}` : ''}</Text>
              </div>
            ))}
          </div>
        )}
      </Drawer>

      <Drawer open={logOpen} onClose={() => setLogOpen(false)} width={900} title={`${tf('作业日志')} · ${logJob}`}
        extra={(
          <Space size={8}>
            {logPath && (
              <Button size="small" icon={<FolderOpenOutlined />} onClick={() => void reveal(logPath)}>{tf('打开日志目录')}</Button>
            )}
            <Button size="small" icon={<ReloadOutlined />} loading={logBusy}
              onClick={() => { const j = jobs.find((x) => x.id === logJob); if (j) void openLog(j); }}>
              {tf('刷新')}
            </Button>
          </Space>
        )}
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
