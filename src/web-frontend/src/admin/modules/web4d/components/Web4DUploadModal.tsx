/**
 * 4D 上传弹窗 —— 对齐 4D 原生 Submit4D 的 P0 交互（独立组件，不碰 UploadWizard）。
 *
 * P0 能力面（对照 frontend/src/pages/Submit4D.tsx）：
 *  1) 选择动作文件夹（webkitdirectory）：自动识别动作名、`*_12fps` 后缀 → FPS、时长 = (N-1)/fps；
 *  2) PLY 头预检（选完即读前 16KB）：拒 4DV 私有 .c.ply（element chunk + packed_/min_motion）
 *     + 点数校验（canonical 模式要求帧点数一致，static（识别到 fps 后缀）允许不同）；
 *  3) limits 真源：GET /web4d/submissions/limits（与 adapter WEB4D_MAX_TOTAL 同源），
 *     选完即拦总体积/单帧/总帧数 —— 大包不用传到网关才吃 413；
 *  4) 帧顺序按文件名自然排序后才提交（浏览器多选顺序不可信，乱序动画乱跳）。
 *
 * 与原生的差异（刻意保留）：3D 插件后端一次只收一个动作 —— 文件夹里若有多个动作
 * 子文件夹，取第一个并明确提示（多动作 specs 属 P1 契约扩展）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Form, Input, InputNumber, Modal, Progress, Space, Tag, Upload, message } from 'antd';
import { FolderOpenOutlined, InboxOutlined } from '@ant-design/icons';
import type { UploadFile } from 'antd';
import { naturalCompare, web4dApi } from '../api';

interface Props {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}

const mb = (n: number) => (n / 1048576).toFixed(1);
const fmtSize = (n: number) => (n > 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : `${mb(n)} MB`);

const isPly = (f: File) => f.name.toLowerCase().endsWith('.ply');
/** `Flair_mixamocom_12fps` → 12（文件/文件夹名 `_Nfps` 后缀即交付 FPS，原生同款约定） */
const seqFps = (name: string) => {
  const m = name.match(/_([0-9]+(?:\.[0-9]+)?)fps$/i);
  return m ? Number(m[1]) : null;
};
/** 动作文件夹名 → 可编辑作品名：去 fps 后缀、[_-] 转空格（原生 prettyTitle 同款） */
const prettyTitle = (name: string) =>
  name.replace(/_([0-9]+(?:\.[0-9]+)?)fps$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || name;

interface PlyCheck {
  loading: boolean;
  is4dv: boolean;          // 4DV 私有帧（element chunk + packed_/min_motion）
  n: number | null;        // 点数（首帧有效值）
  mismatch: boolean;       // 帧点数不一致
  counts: number[];
}

export default function Web4DUploadModal({ open, onClose, onDone }: Props) {
  const [form] = Form.useForm();
  const dirRef = useRef<HTMLInputElement>(null);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [phase, setPhase] = useState('');
  const [result, setResult] = useState<{ id: string; frames: number; bytes?: number; poster: string } | null>(null);
  /** 选中的动作文件夹名（自动识别 fps / 生成标题的依据） */
  const [folderName, setFolderName] = useState('');
  const [check, setCheck] = useState<PlyCheck>({ loading: false, is4dv: false, n: null, mismatch: false, counts: [] });
  /** limits 真源（失败用保守兜底，后端仍会二次校验） */
  const [limits, setLimits] = useState({ max_total: 4 * 1024 ** 3, max_file: 1024 ** 3, max_files: 2000 });

  useEffect(() => {
    if (!open) return;
    web4dApi.limits().then((r) => {
      if (r && Number(r.max_total) > 0) setLimits(r);
    }).catch(() => { /* 后端未就绪：沿用保守兜底 */ });
  }, [open]);

  // webkitdirectory 不在 React 属性白名单里，挂载后手动设置（原生 Submit4D 同款）
  useEffect(() => {
    const el = dirRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  // 选完文件立刻读 PLY 头（原生 inspectAction 同款）：提前暴露 4DV 私有帧/点数不一致
  useEffect(() => {
    const files = fileList.map((f) => f.originFileObj as File).filter(Boolean) as File[];
    if (!files.length) { setCheck({ loading: false, is4dv: false, n: null, mismatch: false, counts: [] }); return; }
    let alive = true;
    setCheck((p) => ({ ...p, loading: true }));
    (async () => {
      const counts: number[] = [];
      let is4dv = false;
      for (const f of files) {
        try {
          const head = await f.slice(0, 16384).text();
          if (/element\s+chunk\s+\d+/i.test(head) && /min_motion|packed_/i.test(head)) is4dv = true;
          const m = head.match(/element\s+vertex\s+(\d+)/i);
          counts.push(m ? Number(m[1]) : -1);
        } catch { counts.push(-1); }
      }
      if (!alive) return;
      setCheck({
        loading: false, is4dv,
        n: counts.find((x) => x > 0) ?? null,
        mismatch: counts.some((x) => x <= 0 || x !== counts[0]),
        counts,
      });
    })();
    return () => { alive = false; };
  }, [fileList]);

  const stat = useMemo(() => {
    const files = fileList.map((f) => f.originFileObj as File).filter(Boolean) as File[];
    return { count: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
  }, [fileList]);

  /** 检测到的交付 FPS（文件夹名 `_Nfps` 后缀）；null = 通用模式（canonical） */
  const detectedFps = useMemo(() => (folderName ? seqFps(folderName) : null), [folderName]);
  /** 自动时长 = (N-1)/fps（static 模式）；仅展示，后端仍是时长真源 */
  const autoDuration = useMemo(() => {
    const fps = detectedFps ?? form.getFieldValue('fps');
    if (!fps || stat.count < 2) return null;
    return +((stat.count - 1) / fps).toFixed(3);
  }, [detectedFps, stat.count, form]);

  /** 阻断提交的原因（原生 valid 同款思路；空串 = 可提交） */
  const blockReason = useMemo(() => {
    const title = (form.getFieldValue('title') || '').trim();
    if (stat.count === 0) return '';
    if (stat.count < 2) return `至少 2 帧（当前 ${stat.count}）`;
    if (check.loading) return '正在校验 PLY 头…';
    if (check.is4dv) return '检测到 4DV 私有帧（.c.ply）；只收标准逐帧 3DGS PLY，请让训练方导出 time_*.ply';
    if (check.mismatch && detectedFps === null)
      return `帧点数不一致：${[...new Set(check.counts)].slice(0, 3).join(' / ')}…；通用模式同动作帧点数必须相同`;
    if (stat.count > limits.max_files) return `总帧数 ${stat.count} 超过上限 ${limits.max_files}；请分批提交`;
    if (stat.bytes > limits.max_total) return `总体积 ${fmtSize(stat.bytes)} 超过上限 ${fmtSize(limits.max_total)}；请分批提交`;
    const over = (fileList.map((f) => f.originFileObj as File).filter(Boolean) as File[]).find((f) => f.size > limits.max_file);
    if (over) return `单帧「${over.name}」${fmtSize(over.size)} 超过单文件上限 ${fmtSize(limits.max_file)}`;
    if (!title) return '请填写作品名';   // 表单校验也会拦，这里统一提示
    return '';
  }, [form, stat, check, detectedFps, limits, fileList]);

  const reset = () => {
    form.resetFields();
    setFileList([]);
    setPct(0);
    setPhase('');
    setResult(null);
    setFolderName('');
    setCheck({ loading: false, is4dv: false, n: null, mismatch: false, counts: [] });
  };

  /** 选文件夹（webkitdirectory）：按一级动作子文件夹分组；多个动作只取第一个并提示（P1 扩多动作） */
  const onDirPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files || []).filter(isPly);
    e.target.value = '';
    if (!list.length) { message.warning('所选文件夹里没有 .ply 帧'); return; }
    const map = new Map<string, File[]>();
    for (const f of list) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const parts = rel.split('/').filter(Boolean);
      const root = parts.length > 2 ? parts[1] : (parts[0] || f.name.replace(/\.ply$/i, ''));
      if (!map.has(root)) map.set(root, []);
      map.get(root)!.push(f);
    }
    const groups = [...map.entries()];
    const [root, files] = groups[0];
    if (groups.length > 1) {
      message.warning(`检测到 ${groups.length} 个动作文件夹，本次只上传第一个「${root}」；其余请分次上传（多动作属后续扩展）`);
    }
    setFolderName(root);
    const fps = seqFps(root);
    const patch: Record<string, unknown> = { action: prettyTitle(root).slice(0, 24) };
    if (!form.getFieldValue('title')) patch.title = prettyTitle(root).slice(0, 60);
    if (fps) patch.fps = fps;
    form.setFieldsValue(patch);
    setFileList(
      [...files].sort((a, b) => naturalCompare(a.name, b.name))
        .map((f, i) => ({ uid: `dir-${i}`, name: f.name, originFileObj: f, status: 'done' } as UploadFile)),
    );
  };

  const onDragFiles = ({ fileList: fl }: { fileList: UploadFile[] }) => {
    const files = fl.map((f) => f.originFileObj as File).filter(isPly);
    if (files.length !== fl.length) message.info('已过滤非 .ply 文件');
    setFileList(files.map((f, i) => ({ uid: `file-${i}`, name: f.name, originFileObj: f, status: 'done' } as UploadFile)));
  };

  const submit = async () => {
    const vals = await form.validateFields();
    const files = (fileList.map((f) => f.originFileObj as File).filter(Boolean) as File[])
      .sort((a, b) => naturalCompare(a.name, b.name));
    if (files.length < 2) { message.error('至少选择 2 帧 PLY（1 帧没有动态）'); return; }
    if (blockReason) { message.error(blockReason); return; }
    setBusy(true);
    setResult(null);
    setPct(0);
    setPhase(`上传 ${files.length} 帧（${fmtSize(stat.bytes)}）…`);
    try {
      const r = await web4dApi.upload(
        files,
        { title: vals.title, action: vals.action || 'main', fps: vals.fps ?? 12 },
        (p) => setPct(p),
      );
      setPct(100);
      setPhase('服务端生成海报并写入索引…');
      setResult({ id: r.id, frames: r.frames, bytes: r.bytes, poster: r.poster });
      setPhase('');
      message.success(`已上传并上架：${r.frames} 帧 / ${r.duration}s`);
      onDone();
    } catch (e: any) {
      setPhase('');
      setPct(0);
      const detail = e?.response?.data?.detail || e?.message || String(e);
      message.error(`上传失败：${detail}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="上传 4D 作品（逐帧 PLY）"
      width={720}
      okText={busy ? `上传中 ${pct}%` : '开始上传'}
      okButtonProps={{ loading: busy, disabled: busy || (!!blockReason && stat.count > 0) }}
      onOk={submit}
      onCancel={() => { if (!busy) { reset(); onClose(); } }}
      destroyOnClose
      maskClosable={!busy}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message="推荐选一个动作文件夹（自动识别名称 / FPS / 时长），或拖拽多帧 .ply"
        description="标准动作 1s=13 帧（或 2s=25 帧），文件夹名带 _12fps 后缀可自动识别交付帧率；上传后立即上架到「4D 展厅」。"
      />

      {/* 选文件夹入口（推荐）+ 拖拽多文件 */}
      <Space size={8} style={{ marginBottom: 12, display: 'flex' }}>
        <Button type="primary" ghost icon={<FolderOpenOutlined />} disabled={busy}
                onClick={() => dirRef.current?.click()}>
          选择动作文件夹
          <Tag color="orange" style={{ marginLeft: 6 }}>推荐</Tag>
        </Button>
        <input
          ref={dirRef} type="file" multiple accept=".ply"
          className="w4d-hidden-input" onChange={onDirPick} disabled={busy}
        />
        {folderName && (
          <Space size={4}>
            <Tag color="geekblue">{folderName}</Tag>
            {detectedFps && <Tag color="blue">{detectedFps} fps（自动识别）</Tag>}
          </Space>
        )}
      </Space>

      <Form form={form} layout="vertical" initialValues={{ fps: 12, action: 'main' }}>
        <Form.Item name="title" label="作品名" rules={[{ required: true, message: '请输入作品名' }]}>
          <Input placeholder="选文件夹会自动带出，可修改" maxLength={60} disabled={busy} />
        </Form.Item>
        <Space size={16} style={{ display: 'flex' }}>
          <Form.Item name="action" label="动作名" tooltip="一个作品可有多个动作，各自成卡" style={{ flex: 1 }}>
            <Input placeholder="main / dance / walk…" maxLength={24} disabled={busy} />
          </Form.Item>
          <Form.Item name="fps" label="帧率（fps）" style={{ width: 150 }}>
            <InputNumber min={1} max={120} style={{ width: '100%' }} disabled={busy} />
          </Form.Item>
        </Space>
        <Form.Item
          label={
            <Space size={8}>
              <span>PLY 帧</span>
              {stat.count > 0 && (
                <>
                  <Tag color="blue">{stat.count} 帧</Tag>
                  <Tag>{fmtSize(stat.bytes)}</Tag>
                  {autoDuration != null && <Tag color="cyan">时长 ≈ {autoDuration}s（自动）</Tag>}
                </>
              )}
              <span style={{ fontSize: 12, color: '#8c8c8c' }}>
                上限 {limits.max_files} 帧 · {fmtSize(limits.max_total)}
              </span>
            </Space>
          }
        >
          <Upload.Dragger
            multiple
            accept=".ply"
            fileList={fileList}
            beforeUpload={() => false}      /* 交给提交时统一上传，不做自动请求 */
            onChange={onDragFiles}
            disabled={busy}
          >
            <p className="ant-upload-drag-icon"><InboxOutlined /></p>
            <p className="ant-upload-text">点击或拖拽多帧 .ply 到这里（也可用上方「选择动作文件夹」）</p>
            <p className="ant-upload-hint">
              文件名里的数字即时间顺序（time_00000.ply …）。顺序会在提交时按文件名自动重排，拖入乱序也不影响。
            </p>
          </Upload.Dragger>
        </Form.Item>
      </Form>

      {/* PLY 头预检结果（选完即检，不等上传完才被拒） */}
      {stat.count > 0 && (
        <>
          {check.loading && <Alert type="info" showIcon style={{ marginTop: 4 }} message="正在校验 PLY 头…" />}
          {!check.loading && check.is4dv && (
            <Alert type="error" showIcon style={{ marginTop: 4 }}
              message="检测到 4DV 私有 .c.ply 帧" description="当前只收标准逐帧 3DGS PLY；请让训练方导出 time_*.ply（参考 4D 交付规范）。" />
          )}
          {!check.loading && !check.is4dv && check.mismatch && (
            detectedFps !== null
              ? <Alert type="info" showIcon style={{ marginTop: 4 }} message="逐帧静态序列：允许各帧点数不同" />
              : <Alert type="error" showIcon style={{ marginTop: 4 }}
                  message={`点数不一致：${[...new Set(check.counts)].slice(0, 3).map((x) => x.toLocaleString()).join(' / ')}…`}
                  description="通用模式同一动作所有帧点数必须相同；若确为逐帧静态序列，请把文件夹名带上 _Nfps 后缀。" />
          )}
          {!check.loading && !check.is4dv && !check.mismatch && check.n && (
            <Alert type="success" showIcon style={{ marginTop: 4 }} message={`点数一致 · ${check.n.toLocaleString()}`} />
          )}
          {blockReason && stat.count > 0 && (
            <Alert type="warning" showIcon style={{ marginTop: 4 }} message={`还差：${blockReason}`} />
          )}
        </>
      )}

      {stat.count > 1 && !blockReason && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 4 }}
          message={`将按文件名排序为：${fileList
            .map((f) => f.name)
            .sort(naturalCompare)
            .slice(0, 3)
            .join(' → ')}${stat.count > 3 ? ` → … (${stat.count} 帧)` : ''}`}
        />
      )}

      {busy && (
        <div style={{ marginTop: 12 }}>
          <Progress percent={pct} status="active" />
          {phase && <div style={{ fontSize: 12, color: '#8c8c8c', marginTop: 4 }}>{phase}</div>}
        </div>
      )}

      {result && (
        <Alert
          type="success"
          showIcon
          style={{ marginTop: 8 }}
          message={`已完成：${result.frames} 帧${result.bytes ? ` / ${fmtSize(result.bytes)}` : ''}`}
          description={
            <span>
              id: <code>{result.id}</code>
              {result.poster ? <> · 海报已生成</> : <> · 海报未生成（不影响播放）</>}
            </span>
          }
        />
      )}
    </Modal>
  );
}
