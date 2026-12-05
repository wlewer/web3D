import { useEffect, useState } from 'react';
import { Button, Descriptions, Modal, Tag, Tooltip, message, Tabs, Spin } from 'antd';
import {
  SafetyCertificateOutlined, CheckCircleFilled, CloseCircleFilled,
  WarningFilled, LinkOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';

type ToolLink = { label: string; url: string; note?: string };
type ImageState = { present: boolean; size?: string; error?: string };

type Audit = {
  cpu?: { name?: string; cores?: number; logical?: number };
  memory_gb?: number;
  gpus?: Array<{ name?: string; vram_mb?: number; driver?: string; vendor?: string }>;
  wsl?: {
    distro?: string; version?: string; kernel?: string; nproc?: number;
    memory_mb?: number; swap_mb?: number; gpu_visible?: boolean;
    gpu?: string; cuda_toolkit?: boolean; probe_ok?: boolean;
  };
  vhdx?: { ubuntu_path?: string; ubuntu_gb?: number; docker_data_path?: string; docker_data_gb?: number };
  disks?: { C?: number; D?: number };
  recommended?: {
    threads?: number; res?: number; iters_24v?: number; iters_48v?: number;
    max_iters?: number; densify_until?: number; gpu_training?: boolean;
    gpu_hd_reason?: string; notes?: string[];
  };
  toolchain?: {
    docker: { available: boolean; server: boolean; version: string; runtimes: string[]; error?: string };
    images: Record<string, ImageState>;
    native_cpu: { present: boolean; path: string };
    native_wsl?: { available?: boolean; distro?: string; reason?: string; scope?: string };
    cpu_docker: { ready: boolean; missing: string[] };
    gpu: {
      ready: boolean; high_res: boolean; nvidia: boolean; runtime: boolean;
      vram_mb: number; reasons: string[];
    };
    cpu_ready: boolean;
    links: Record<string, ToolLink>;
    build_files: string[];
  };
};

const gb = (v?: number) => (v === undefined || v === null ? '—' : `${v} GB`);

function AuditContent({ data }: { data: Audit }) {
  const w = data.wsl || {};
  const r = data.recommended || {};
  const cpu = data.cpu || {};
  return (
    <Descriptions column={1} size="small" bordered styles={{ label: { whiteSpace: 'nowrap' } }}>
      <Descriptions.Item label="CPU">
        {cpu.name || '—'} · {cpu.cores ?? '?'} 核 / {cpu.logical ?? '?'} 线程
      </Descriptions.Item>
      <Descriptions.Item label="内存">{gb(data.memory_gb)}</Descriptions.Item>
      <Descriptions.Item label="GPU">
        {(data.gpus || []).length === 0 ? '—' : (data.gpus || []).map((g, i) => (
          <div key={i}>
            {g.name} · {g.vram_mb ?? '?'}MB · driver {g.driver || '—'}
            {g.vendor === 'nvidia' && w.gpu_visible ? <Tag color="green" style={{ marginLeft: 6 }}>WSL 直通</Tag> : null}
          </div>
        ))}
      </Descriptions.Item>
      <Descriptions.Item label="WSL">
        {w.distro || '—'} · {w.version || '—'} · kernel {w.kernel || '—'}
        <div>{w.nproc ?? '?'} vCPU · 内存 {w.memory_mb ? `${Math.round(w.memory_mb / 1024)}GB` : '—'} · swap {w.swap_mb ? `${Math.round(w.swap_mb / 1024)}GB` : '—'}</div>
        <div>GPU：{w.gpu_visible ? (w.gpu || '可见') : '不可见'} · CUDA toolkit：{w.cuda_toolkit ? '已装' : '未装'}</div>
        {w.probe_ok === false ? <Tag color="orange">WSL 探针未完成，再点一次（首次启动约 20–30s）</Tag> : null}
      </Descriptions.Item>
      <Descriptions.Item label="WSL 落盘">
        <div>{data.vhdx?.ubuntu_path || '—'}（{gb(data.vhdx?.ubuntu_gb)}）</div>
        {data.vhdx?.docker_data_path ? <div>Docker 数据：{data.vhdx.docker_data_path}（{gb(data.vhdx.docker_data_gb)}）</div> : null}
      </Descriptions.Item>
      <Descriptions.Item label="磁盘剩余">
        C: {gb(data.disks?.C)} · D: {gb(data.disks?.D)}
      </Descriptions.Item>
      <Descriptions.Item label="推荐训练">
        <div>
          线程 <Tag color="blue">{r.threads ?? '—'}</Tag>
          分辨率 <Tag>{r.res ?? 960}p</Tag>
          24v <Tag>{r.iters_24v ?? 1000} 步</Tag>
          48v <Tag color="green">{r.iters_48v ?? 1500} 步</Tag>
          densify <Tag>{r.densify_until ?? 800}</Tag>
        </div>
        <div style={{ marginTop: 6 }}>
          本机最大档：<Tag color={r.max_iters && r.max_iters >= 2000 ? 'green' : 'orange'}>{r.max_iters ?? 1500} 步</Tag>
          GPU 训练：<Tag color={r.gpu_training ? 'green' : 'default'}>{r.gpu_training ? '可用' : '不适用'}</Tag>
          {r.gpu_hd_reason ? <span style={{ marginLeft: 6, opacity: 0.75 }}>{r.gpu_hd_reason}</span> : null}
        </div>
        <ul style={{ margin: '6px 0 0 16px', padding: 0 }}>
          {(r.notes || []).map((n, i) => <li key={i}>{n}</li>)}
        </ul>
      </Descriptions.Item>
    </Descriptions>
  );
}

const IMAGE_META: Record<string, { label: string; hint: string; linkKeys: string[] }> = {
  'colmap:cpu': {
    label: 'COLMAP CPU 镜像', hint: 'CPU 档 SfM / 位姿前置；无 GPU 也能训练',
    linkKeys: ['colmap', 'colmap_releases', 'docker'],
  },
  'opensplat:cpu': {
    label: 'OpenSplat CPU 镜像', hint: 'CPU 档 3DGS 训练；colmap:cpu 之后使用',
    linkKeys: ['opensplat', 'opensplat_docker', 'libtorch'],
  },
  'colmap:cuda': {
    label: 'COLMAP GPU 镜像', hint: 'GPU 档 SfM；容器需要 --gpus all',
    linkKeys: ['colmap', 'cuda_wsl', 'nvidia_toolkit'],
  },
  'opensplat:cuda': {
    label: 'OpenSplat GPU 镜像', hint: 'GPU 档 3DGS；CUDA 12.1 + LibTorch cu121',
    linkKeys: ['opensplat', 'opensplat_docker', 'cuda_archive', 'libtorch'],
  },
};

function LinkList({ keys, links }: { keys: string[]; links: Record<string, ToolLink> }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
      {keys.filter((k) => links[k]).map((k) => (
        <a key={k} href={links[k].url} target="_blank" rel="noreferrer" title={links[k].note}>
          <LinkOutlined /> {links[k].label}
        </a>
      ))}
    </div>
  );
}

function ImageRow({ name, item, links }: { name: string; item?: ImageState; links: Record<string, ToolLink> }) {
  const meta = IMAGE_META[name] || { label: name, hint: '', linkKeys: [] };
  const ok = !!item?.present;
  return (
    <div style={{
      padding: '10px 12px', border: '1px solid rgba(120,160,220,.16)', borderRadius: 8,
      background: ok ? 'rgba(82,196,26,.06)' : 'rgba(255,77,79,.06)', marginBottom: 8,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {ok ? <CheckCircleFilled style={{ color: '#52c41a' }} /> : <CloseCircleFilled style={{ color: '#ff4d4f' }} />}
        <b>{meta.label}</b>
        <code style={{ opacity: 0.8 }}>{name}</code>
        {ok
          ? <Tag color="green">已安装 {item?.size || ''}</Tag>
          : <Tag color="red">未安装</Tag>}
      </div>
      <div style={{ marginTop: 3, fontSize: 12, color: '#8fa3b8' }}>
        {meta.hint}
        {item?.error ? <span style={{ color: '#ff7875' }}> · {item.error}</span> : null}
      </div>
      {!ok ? <LinkList keys={meta.linkKeys} links={links} /> : null}
    </div>
  );
}

function ToolchainContent({ data }: { data: Audit }) {
  const tc = data.toolchain;
  if (!tc) {
    return <div style={{ padding: 24, color: '#8fa3b8' }}>审计接口没有返回镜像信息，请重启后端后重新探测。</div>;
  }
  const gpu = tc.gpu;
  const cpuIcon = tc.cpu_ready
    ? <CheckCircleFilled style={{ color: '#52c41a' }} />
    : <CloseCircleFilled style={{ color: '#ff4d4f' }} />;
  const gpuIcon = gpu.ready
    ? (gpu.high_res ? <CheckCircleFilled style={{ color: '#52c41a' }} /> : <WarningFilled style={{ color: '#faad14' }} />)
    : <CloseCircleFilled style={{ color: '#ff4d4f' }} />;
  const dockerIcon = tc.docker.server
    ? <CheckCircleFilled style={{ color: '#52c41a' }} />
    : <CloseCircleFilled style={{ color: '#ff4d4f' }} />;
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, marginBottom: 12 }}>
        <div style={{ padding: 10, border: '1px solid rgba(120,160,220,.16)', borderRadius: 8 }}>
          {cpuIcon} <b>CPU 训练</b>
          <div style={{ fontSize: 12, marginTop: 3, color: tc.cpu_ready ? '#69c78a' : '#ff7875' }}>
            {tc.native_cpu.present ? '原生训练器已内置' : (tc.native_wsl?.available ? 'WSL 原生可用' : (tc.cpu_docker.ready ? 'Docker 镜像已就绪' : '不可用'))}
          </div>
        </div>
        <div style={{ padding: 10, border: '1px solid rgba(120,160,220,.16)', borderRadius: 8 }}>
          {gpuIcon} <b>GPU 训练</b>
          <div style={{ fontSize: 12, marginTop: 3, color: gpu.ready ? (gpu.high_res ? '#69c78a' : '#faad14') : '#ff7875' }}>
            {gpu.ready
              ? (gpu.high_res ? '可运行（≥12GB）' : `可运行，但显存 ${gpu.vram_mb}MB < 12GB`)
              : '未就绪'}
          </div>
        </div>
        <div style={{ padding: 10, border: '1px solid rgba(120,160,220,.16)', borderRadius: 8 }}>
          {dockerIcon} <b>Docker</b>
          <div style={{ fontSize: 12, marginTop: 3, color: tc.docker.server ? '#69c78a' : '#ff7875' }}>
            {tc.docker.server ? `服务运行中 ${tc.docker.version || ''}` : (tc.docker.error || '未运行')}
          </div>
        </div>
      </div>

      <div style={{ fontSize: 12, color: '#8fa3b8', marginBottom: 10 }}>
        训练入口：后台「模型管理 → 3D高斯生成」；首批 4D 逐帧交付可用仓库的
        {' '}<code>scripts/train_sequence_gated.py</code> / <code>scripts/train_cpu_from_import.py</code>。
        CPU 原生训练无需镜像；Docker 路径才需要下列镜像。
        <div style={{ marginTop: 4, color: '#7f93a8' }}>
          镜像标签 <code>colmap:cpu</code> / <code>opensplat:cpu</code> / <code>colmap:cuda</code> / <code>opensplat:cuda</code> 需要按仓库 <code>vendors/openSplat/Dockerfile*</code> 本地构建，不是 Docker Hub 现成镜像；官方源码与依赖下载见下方链接。
        </div>
      </div>

      <h4 style={{ margin: '10px 0 6px' }}>CPU 训练程序与镜像</h4>
      <div style={{ padding: '10px 12px', border: '1px solid rgba(120,160,220,.16)', borderRadius: 8, marginBottom: 8, background: tc.native_cpu.present ? 'rgba(82,196,26,.06)' : 'rgba(255,77,79,.06)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {tc.native_cpu.present ? <CheckCircleFilled style={{ color: '#52c41a' }} /> : <CloseCircleFilled style={{ color: '#ff4d4f' }} />}
          <b>本机 CPU 原生训练器</b>
          <Tag color={tc.native_cpu.present ? 'green' : 'red'}>{tc.native_cpu.present ? '可用' : '缺失'}</Tag>
        </div>
        <div style={{ marginTop: 3, fontSize: 12, color: '#8fa3b8' }}>
          <code>{tc.native_cpu.path}</code> · 逐帧 4D 序列使用，无需 Docker 镜像
        </div>
      </div>
      <div style={{ padding: '8px 12px', border: '1px solid rgba(120,160,220,.16)', borderRadius: 8, marginBottom: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {tc.native_wsl?.available ? <CheckCircleFilled style={{ color: '#52c41a' }} /> : <CloseCircleFilled style={{ color: '#ff4d4f' }} />}
          <b>WSL 原生 CPU</b>
          <Tag color={tc.native_wsl?.available ? 'green' : 'red'}>{tc.native_wsl?.available ? '可用' : '不可用'}</Tag>
          <span style={{ fontSize: 12, color: '#8fa3b8' }}>{tc.native_wsl?.scope || 'known_poses_import_only'} · {tc.native_wsl?.distro || 'Ubuntu-24.04'}</span>
        </div>
        {tc.native_wsl?.reason ? <div style={{ marginTop: 3, fontSize: 12, color: '#ff7875' }}>{tc.native_wsl.reason}</div> : null}
      </div>
      <ImageRow name="colmap:cpu" item={tc.images['colmap:cpu']} links={tc.links} />
      <ImageRow name="opensplat:cpu" item={tc.images['opensplat:cpu']} links={tc.links} />

      <h4 style={{ margin: '14px 0 6px' }}>GPU 训练条件与镜像</h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
        <Tag color={gpu.nvidia ? 'green' : 'red'}>{gpu.nvidia ? 'NVIDIA 驱动已检测' : '未检测到 NVIDIA 驱动'}</Tag>
        <Tag color={tc.docker.server ? 'green' : 'red'}>{tc.docker.server ? 'Docker 服务可用' : 'Docker 不可用'}</Tag>
        <Tag color={gpu.runtime ? 'green' : 'red'}>{gpu.runtime ? 'NVIDIA runtime 已配置' : 'NVIDIA runtime 未配置'}</Tag>
        <Tag color={gpu.vram_mb >= 12000 ? 'green' : 'orange'}>显存 {gpu.vram_mb || 0}MB</Tag>
      </div>
      {gpu.reasons.length ? (
        <div style={{ color: '#ff7875', fontSize: 12, marginBottom: 8 }}>
          未就绪：{gpu.reasons.join('；')}
        </div>
      ) : null}
      <div style={{ marginBottom: 8 }}>
        <LinkList keys={['nvidia_driver', 'cuda_wsl', 'nvidia_toolkit']} links={tc.links} />
      </div>
      <ImageRow name="colmap:cuda" item={tc.images['colmap:cuda']} links={tc.links} />
      <ImageRow name="opensplat:cuda" item={tc.images['opensplat:cuda']} links={tc.links} />

      <h4 style={{ margin: '14px 0 6px' }}>官方下载 / 构建说明</h4>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
        {Object.entries(tc.links).map(([key, link]) => (
          <div key={key}>
            <a href={link.url} target="_blank" rel="noreferrer"><LinkOutlined /> {link.label}</a>
            {link.note ? <span style={{ color: '#7f93a8', marginLeft: 6 }}>{link.note}</span> : null}
          </div>
        ))}
      </div>
      <div style={{ marginTop: 10, fontSize: 11, color: '#6b7a8a' }}>
        本仓库镜像构建文件：{tc.build_files.map((f) => <code key={f} style={{ marginRight: 8 }}>{f}</code>)}
      </div>
    </div>
  );
}

export function HardwareAuditButton({ size = 'small', compact = false }: { size?: 'small' | 'middle' | 'large'; compact?: boolean }) {
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Audit | null>(null);
  const [tab, setTab] = useState('hardware');
  const run = async (force = false) => {
    setOpen(true);
    setLoading(true);
    try {
      const res = await axiosInstance.get('/generation/opensplat/hardware-audit', {
        timeout: 90000,
        params: force ? { force: 'true' } : undefined,
      });
      setData(res.data as Audit);
    } catch (e) {
      message.error(`配置审计失败：${String((e as Error)?.message || e).slice(0, 120)}`);
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      {compact ? (
        <Tooltip title="配置审计：真实检测 CPU/内存/GPU/WSL 与训练镜像（首次约 20–30 秒）" placement="right">
          <button type="button" className="oc-iconbtn" aria-label="配置审计" disabled={loading} onClick={() => void run()}>
            <SafetyCertificateOutlined spin={loading} />
          </button>
        </Tooltip>
      ) : (
        <Button size={size} loading={loading} icon={<SafetyCertificateOutlined />} title="首次约 20–30 秒（探测 WSL/GPU/镜像），之后缓存 5 分钟" onClick={() => void run()}>
          配置审计
        </Button>
      )}
      <Modal
        open={open}
        onCancel={() => setOpen(false)}
        title="训练环境与镜像审计"
        width={840}
        zIndex={3000}
        getContainer={() => document.body}
        destroyOnHidden
        footer={[
          <Button key="refresh" loading={loading} onClick={() => void run(true)}>重新探测</Button>,
          <Button key="ok" type="primary" onClick={() => setOpen(false)}>知道了</Button>,
        ]}
      >
        {loading && !data ? (
          <div style={{ padding: 48, textAlign: 'center' }}><Spin /> <div style={{ marginTop: 8, color: '#8fa3b8' }}>正在探测硬件与训练镜像…</div></div>
        ) : data ? (
          <Tabs
            activeKey={tab}
            onChange={setTab}
            items={[
              { key: 'hardware', label: '硬件配置', children: <AuditContent data={data} /> },
              { key: 'images', label: 'CPU / GPU 镜像', children: <ToolchainContent data={data} /> },
            ]}
          />
        ) : null}
      </Modal>
    </>
  );
}

/** 训练设置 Drawer 内嵌版：不弹模态，直接显示硬件与镜像两页签 */
export function HardwareAuditInline() {
  const [data, setData] = useState<Audit | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('hardware');
  const load = async (force = false) => {
    setLoading(true);
    try {
      const res = await axiosInstance.get('/generation/opensplat/hardware-audit', {
        timeout: 90000,
        params: force ? { force: 'true' } : undefined,
      });
      setData(res.data as Audit);
    } catch (e) {
      message.error(`配置审计失败：${String((e as Error)?.message || e).slice(0, 120)}`);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);
  return (
    <div className="os-settings" style={{ paddingBottom: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <span style={{ fontSize: 12, color: '#64748b' }}>本机硬件与训练镜像；不修改训练参数</span>
        <Button size="small" loading={loading} onClick={() => void load(true)}>重新探测</Button>
      </div>
      {loading && !data ? (
        <div style={{ padding: 32, textAlign: 'center' }}><Spin /><div style={{ marginTop: 8, color: '#8fa3b8' }}>正在探测硬件与镜像…</div></div>
      ) : data ? (
        <Tabs
          activeKey={tab}
          onChange={setTab}
          items={[
            { key: 'hardware', label: '硬件配置', children: <AuditContent data={data} /> },
            { key: 'images', label: 'CPU / GPU 镜像', children: <ToolchainContent data={data} /> },
          ]}
        />
      ) : null}
    </div>
  );
}
