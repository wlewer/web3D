import { useState } from 'react';
import { Button, Descriptions, Modal, Tag, Tooltip, message } from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';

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

export function HardwareAuditButton({ size = 'small', compact = false }: { size?: 'small' | 'middle' | 'large'; compact?: boolean }) {
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Audit | null>(null);
  const run = async (force = false) => {
    setLoading(true);
    try {
      const res = await axiosInstance.get('/generation/opensplat/hardware-audit', {
        timeout: 90000,
        params: force ? { force: 'true' } : undefined,
      });
      setData(res.data as Audit);
      setOpen(true);
    } catch (e) {
      message.error(`配置审计失败：${String((e as Error)?.message || e).slice(0, 120)}`);
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      {compact ? (
        <Tooltip title="配置审计：真实检测 CPU/内存/GPU/WSL（首次约 20–30 秒）" placement="right">
          <button type="button" className="oc-iconbtn" aria-label="配置审计" disabled={loading} onClick={() => void run()}>
            <SafetyCertificateOutlined spin={loading} />
          </button>
        </Tooltip>
      ) : (
        <Button size={size} loading={loading} icon={<SafetyCertificateOutlined />} title="首次约 20–30 秒（探测 WSL/GPU），之后缓存 5 分钟" onClick={() => void run()}>
          配置审计
        </Button>
      )}
      <Modal
        open={open}
        onCancel={() => setOpen(false)}
        title="本机配置审计（真实结果）"
        width={760}
        zIndex={3000}
        getContainer={() => document.body}
        destroyOnHidden
        footer={[
          <Button key="refresh" loading={loading} onClick={() => void run(true)}>重新探测</Button>,
          <Button key="ok" type="primary" onClick={() => setOpen(false)}>知道了</Button>,
        ]}
      >
        {data ? <AuditContent data={data} /> : null}
      </Modal>
    </>
  );
}
