/**
 * 后台「4D 作品管理」页 —— 列表 + 上传入口。
 *
 * 定位：3D 后台里专门管 4D 资产的地方（与「模型列表」并列，但语义独立：
 * 4D 作品是逐帧序列，没有面数/材质/碰撞体这些 3D 模型属性）。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Col, Descriptions, Empty, Input, InputNumber, Modal, Popconfirm, Row, Space, Switch, Tag, Tooltip, message } from 'antd';
import { CloudUploadOutlined, ReloadOutlined, PlayCircleOutlined, DeleteOutlined, ExportOutlined, EditOutlined, ThunderboltOutlined } from '@ant-design/icons';
import UnifiedTable, { type UnifiedTableColumn } from '@/admin/components/UnifiedTable';
import { web4dApi, type Web4DAsset } from '../api';
import Web4DUploadModal from '../components/Web4DUploadModal';
import './Web4DAssetList.css';

const mb = (n: number) => (n / 1048576).toFixed(1);

/** UTC ISO → 本地 "YYYY-MM-DD HH:mm"（后端 created_at 为 UTC） */
const fmtTime = (iso?: string) => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** 字节人性化显示 */
const fmtBytes = (n?: number) => {
  if (!n || n <= 0) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${mb(n)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
};

export default function Web4DAssetList() {
  const [rows, setRows] = useState<Web4DAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [engine, setEngine] = useState<string>('-');
  /** 封面点击 → 就地 4D 引擎预览（embed 干净模式，发布前验收渲染效果） */
  const [preview, setPreview] = useState<Web4DAsset | null>(null);
  /** 编辑作品信息（对齐 3D 模型列表的编辑弹窗交互） */
  const [editing, setEditing] = useState<Web4DAsset | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDuration, setEditDuration] = useState<number>(0);
  const [editPublished, setEditPublished] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 上架开关的行级 loading（防连点） */
  const [togglingId, setTogglingId] = useState<string>('');
  /** 转流式进行中的作品（按钮转圈 + 轮询进度） */
  const [streamingId, setStreamingId] = useState<string>('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { items } = await web4dApi.list();
      setRows(items);
      const h = await web4dApi.health().catch(() => null);
      setEngine(h?.ok ? `${h.plugin}@${h.version} · ${h.mode}` : '未挂载');
    } catch (e: any) {
      message.error(`读取 4D 作品失败：${e?.response?.data?.detail || e?.message || e}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /** 删除作品：含磁盘资产（帧/sequence.json/海报）与索引记录。失败要刷新，让用户看到真实状态。 */
  const remove = useCallback(async (r: Web4DAsset) => {
    try {
      const res = await web4dApi.remove(r.id);
      message.success(`已删除「${r.title || r.id}」（清理 ${res.removed_files} 个文件）`);
    } catch (e: any) {
      message.error(`删除失败：${e?.response?.data?.detail || e?.message || e}`);
    } finally {
      load();
    }
  }, [load]);

  /** 上架开关：PATCH published。缺文件的作品拦截 —— 上架了画廊也出不来，只会误导。 */
  const togglePublish = useCallback(async (r: Web4DAsset, checked: boolean) => {
    if (r.status === 'missing') {
      message.warning('该作品缺文件，不能上架（请补齐资产或删除重传）');
      return;
    }
    setTogglingId(r.id);
    try {
      await web4dApi.update(r.id, { published: checked });
      message.success(checked ? `「${r.title || r.id}」已上架到 4D 画廊` : `「${r.title || r.id}」已下架`);
    } catch (e: any) {
      message.error(`切换失败：${e?.response?.data?.detail || e?.message || e}`);
    } finally {
      setTogglingId('');
      load();
    }
  }, [load]);

  /** 转流式：触发后轮询进度（不限大小；产物在动作源目录 streaming/ 内，与 3D 侧 auto_convert 同链路） */
  const runStreaming = useCallback(async (r: Web4DAsset) => {
    if (r.status === 'missing') {
      message.warning('该作品缺文件，无法转换流式（请补齐资产或删除重传）');
      return;
    }
    setStreamingId(r.id);
    message.loading({ content: `「${r.title || r.id}」开始转流式…`, key: r.id, duration: 0 });
    try {
      await web4dApi.convertStreaming(r.id);
      // 轮询 status：running → 继续；done/partial → 成功提示；failed → 报错
      for (;;) {
        await new Promise((res) => setTimeout(res, 2000));
        const st = await web4dApi.convertStreamingStatus(r.id);
        if (st.state === 'done' || st.state === 'partial') {
          const fail = st.failed_frames?.length || 0;
          if (fail > 0) {
            message.warning({ content: `转流式完成（部分失败）：成功 ${st.disk_done}/${st.total} 帧，失败 ${fail} 帧 —— 产物在 ${st.streaming_rel}`, key: r.id, duration: 8 });
          } else {
            message.success({ content: `转流式完成：${st.disk_done}/${st.total} 帧 → ${st.streaming_rel}`, key: r.id, duration: 8 });
          }
          break;
        }
        if (st.state === 'failed') {
          message.error({ content: `转流式失败：${st.error || '未知错误'}`, key: r.id, duration: 8 });
          break;
        }
        message.loading({ content: `转流式中… ${st.converted + st.skipped}/${st.total} 帧`, key: r.id, duration: 0 });
      }
    } catch (e: any) {
      const detail = e?.response?.status === 409
        ? '该作品已有转换在进行中'
        : e?.response?.data?.detail || e?.message || e;
      message.error({ content: `转流式失败：${detail}`, key: r.id, duration: 8 });
    } finally {
      setStreamingId('');
    }
  }, []);

  /** 打开编辑框（对齐 3D 模型列表编辑弹窗的形态） */
  const openEdit = useCallback((r: Web4DAsset) => {    setEditing(r);
    setEditTitle(r.title || r.id);
    setEditDuration(typeof r.duration === 'number' && r.duration > 0 ? r.duration : 0);
    setEditPublished(!!r.published);
  }, []);

  /** 保存编辑：PATCH 三字段（后端只改传入字段，created_at 等不受影响） */
  const saveEdit = useCallback(async () => {
    if (!editing) return;
    const title = editTitle.trim();
    if (!title) { message.warning('作品名称不能为空'); return; }
    if (!editDuration || editDuration <= 0) { message.warning('时长必须大于 0 秒'); return; }
    setSaving(true);
    try {
      await web4dApi.update(editing.id, {
        title, duration: editDuration, published: editPublished,
      });
      message.success(`已保存「${title}」`);
      setEditing(null);
    } catch (e: any) {
      message.error(`保存失败：${e?.response?.data?.detail || e?.message || e}`);
    } finally {
      setSaving(false);
      load();
    }
  }, [editing, editTitle, editDuration, editPublished, load]);

  /** 列定义：按 UnifiedTable 复用铁律 —— 每列带 key（参与列设置记忆）、操作列 fixed:right。 */
  const columns: UnifiedTableColumn<Web4DAsset>[] = [
    {
      key: 'poster', title: '封面', width: 108, resizable: false,
      render: (_, r) => {
        const cover = (r.poster
          ? <img src={r.poster} width={92} height={69} alt=""
                 style={{ objectFit: 'cover', borderRadius: 6, display: 'block' }} />
          : <div style={{ width: 92, height: 69, borderRadius: 6, background: '#12121a',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          color: '#4b5563', fontSize: 12 }}>无封面</div>);
        return (
          <Tooltip title={r.url ? '点击预览 4D 渲染效果' : '资产缺失，无法预览'}>
            <div
              className={r.url ? 'w4d-cover' : 'w4d-cover w4d-cover-disabled'}
              onClick={() => {
                if (!r.url) { message.warning('该作品缺文件，无法预览'); return; }
                setPreview(r);
              }}
            >
              {cover}
              {r.url && <div className="w4d-cover-mask"><PlayCircleOutlined /></div>}
            </div>
          </Tooltip>
        );
      },
    },
    {
      key: 'title', title: '作品', dataIndex: 'title',
      sorter: (a, b) => String(a.title || a.id).localeCompare(String(b.title || b.id)),
      render: (_, r) => (
        <Space direction="vertical" size={0}>
          <b>{r.title || r.id}</b>
          <span style={{ color: '#8c8c8c', fontSize: 12 }}>{r.id}</span>
        </Space>
      ),
    },
    {
      key: 'spec', title: '规格', width: 150, render: (_, r) => (
        <Space size={4} wrap>
          {typeof r.duration === 'number' && <Tag>{r.duration}s</Tag>}
          {r.frames ? <Tag>{r.frames} 帧</Tag> : null}
          {r.mode === 'static-3dgs-sequence' ? <Tag color="geekblue">逐帧序列</Tag> : null}
        </Space>
      ),
    },
    {
      key: 'points', title: '点数', dataIndex: 'points', width: 110,
      sorter: (a, b) => (Number(a.points) || 0) - (Number(b.points) || 0),
      render: (_, r) => (
        <span style={{ fontSize: 12, color: '#595959' }}>
          {r.points != null && r.points !== '' ? Number(r.points).toLocaleString('en-US') : '-'}
        </span>
      ),
    },
    {
      key: 'bytes', title: '大小', dataIndex: 'bytes', width: 100,
      sorter: (a, b) => (a.bytes || 0) - (b.bytes || 0),
      render: (_, r) => (
        <span style={{ fontSize: 12, color: '#595959' }}>{fmtBytes(r.bytes)}</span>
      ),
    },
    {
      key: 'status', title: '状态', dataIndex: 'status', width: 90,
      render: (_, r) => (r.status === 'missing'
        ? <Tag color="red">缺文件</Tag>
        : <Tag color="green">正常</Tag>),
    },
    {
      key: 'published', title: '启用', dataIndex: 'published', width: 90,
      render: (_, r) => (
        <Switch
          size="small"
          checked={!!r.published}
          loading={togglingId === r.id}
          checkedChildren="上架"
          unCheckedChildren="下架"
          onChange={(v) => togglePublish(r, v)}
        />
      ),
    },
    {
      key: 'created_at', title: '时间', dataIndex: 'created_at', width: 130,
      sorter: (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')),
      render: (_, r) => (
        <span style={{ fontSize: 12, color: '#595959' }}>{fmtTime(r.created_at)}</span>
      ),
    },
    {
      key: 'asset_path', title: '文件路径', dataIndex: 'asset_path', width: 200,
      ellipsis: true,
      render: (_, r) => (
        <Tooltip title={r.asset_path ? '点击在文件管理器中打开该目录' : '无资产路径'}>
          <code
            className={r.asset_path ? 'w4d-path' : undefined}
            onClick={() => {
              if (!r.asset_path) { message.warning('该作品没有资产路径'); return; }
              web4dApi.openFolder(r.id)
                .then((res) => message.success(`已打开：${res.path}`))
                .catch((e: any) => message.error(
                  `打开目录失败：${e?.response?.data?.detail || e?.message || e}`,
                ));
            }}
          >
            {r.asset_path || '-'}
          </code>
        </Tooltip>
      ),
    },
    {
      key: 'actions', title: '操作', width: 122, fixed: 'right', resizable: false,
      render: (_, r) => (
        <Space size={4}>
          <Tooltip title="编辑作品信息（名称 / 时长 / 上架）">
            <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(r)} />
          </Tooltip>
          <Tooltip title="转流式（逐帧 PLY→SOG→meta.json+webp，产物在动作目录 streaming/ 内）">
            <Button size="small" icon={<ThunderboltOutlined />}
                    loading={streamingId === r.id}
                    onClick={() => runStreaming(r)} />
          </Tooltip>
          <Popconfirm
            title={`删除「${r.title || r.id}」？`}
            description="将同时删除磁盘上的帧文件、sequence.json 与海报，不可恢复。"
            okText="删除" cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => remove(r)}
          >
            <Tooltip title="删除作品（含磁盘资产）">
              <Button size="small" danger icon={<DeleteOutlined />} />
            </Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Card styles={{ body: { paddingTop: 8 } }}>
      <UnifiedTable<Web4DAsset>
        storageKey="admin_web4d_assets"
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        scroll={{ x: 1250 }}
        pagination={{ pageSize: 10, hideOnSinglePage: true }}
        toolbar={<Tag color={engine === '未挂载' ? 'red' : 'blue'}>引擎：{engine}</Tag>}
        actions={
          <>
            <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
            <Button type="primary" icon={<CloudUploadOutlined />} onClick={() => setOpen(true)}>
              上传 4D 作品
            </Button>
          </>
        }
        emptyText={<Empty description="暂无 4D 作品，点右上角「上传 4D 作品」" />}
        columns={columns}
      />
      {/* ===== 编辑作品信息弹窗（对齐 3D 模型列表编辑框形态）===== */}
      <Modal
        title={`编辑 4D 作品 - ${editing?.title || editing?.id || ''}`}
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={saveEdit}
        width={640}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
      >
        <Row gutter={8} style={{ marginBottom: 10 }}>
          <Col span={12}>
            <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>作品名称</div>
            <Input
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="如：机器人跳舞"
              size="small"
            />
          </Col>
          <Col span={6}>
            <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>时长（秒）</div>
            <InputNumber
              value={editDuration}
              onChange={(v) => setEditDuration(Number(v) || 0)}
              min={0.1}
              max={600}
              step={0.1}
              style={{ width: '100%' }}
              size="small"
            />
          </Col>
          <Col span={6}>
            <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>上架到 4D 画廊</div>
            <Switch
              checked={editPublished}
              checkedChildren="上架"
              unCheckedChildren="下架"
              onChange={setEditPublished}
            />
          </Col>
        </Row>
        {/* 只读信息：磁盘实况，不给改（改这些要走重新上传/删除） */}
        <Descriptions
          size="small"
          bordered
          column={1}
          labelStyle={{ width: 90 }}
          contentStyle={{ fontSize: 12 }}
        >
          <Descriptions.Item label="ID">{editing?.id || '-'}</Descriptions.Item>
          <Descriptions.Item label="类型">
            {editing?.mode === 'static-3dgs-sequence' ? '逐帧 3DGS 序列' : (editing?.mode || '-')}
          </Descriptions.Item>
          <Descriptions.Item label="帧数 / 点数">
            {editing?.frames ?? '-'} 帧 · {editing?.points != null && editing.points !== ''
              ? Number(editing.points).toLocaleString('en-US') : '-'} 点
          </Descriptions.Item>
          <Descriptions.Item label="大小 / 状态">
            {fmtBytes(editing?.bytes)} · {editing?.status === 'missing'
              ? <Tag color="red">缺文件</Tag> : <Tag color="green">正常</Tag>}
          </Descriptions.Item>
          <Descriptions.Item label="创建时间">{fmtTime(editing?.created_at)}</Descriptions.Item>
          <Descriptions.Item label="文件路径">
            <code style={{ fontSize: 12 }}>{editing?.asset_path || '-'}</code>
          </Descriptions.Item>
        </Descriptions>
      </Modal>

      {/* 封面点击 → 4D 引擎就地预览：embed=1 隐藏侧栏（后台干净模式），selfplay=1 自动开播。
          与前端画廊播放页同引擎同链路，预览效果 = 发布后的真实效果。 */}
      <Modal
        open={!!preview}
        onCancel={() => setPreview(null)}
        title={preview ? `4D 预览 — ${preview.title || preview.id}` : ''}
        width="min(1100px, 94vw)"
        centered
        footer={
          <Space style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: '#8c8c8c', fontSize: 12 }}>
              此预览与发布到前端画廊后的渲染完全一致（同引擎 · 同资产链路）
            </span>
            <Button
              icon={<ExportOutlined />}
              disabled={!preview?.url}
              onClick={() => preview?.url && window.open(preview.url, '_blank')}
            >
              新窗口打开
            </Button>
          </Space>
        }
      >
        {preview?.url && (
          <iframe
            src={`${preview.url}${preview.url.includes('?') ? '&' : '?'}embed=1`}
            title="4D 引擎预览"
            style={{ width: '100%', height: '68vh', border: 0, borderRadius: 8,
                     background: '#000', display: 'block' }}
            allow="fullscreen"
          />
        )}
      </Modal>
      <Web4DUploadModal open={open} onClose={() => setOpen(false)} onDone={load} />
    </Card>
  );
}
