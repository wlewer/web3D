/**
 * SuperSplat 编辑器
 * 内嵌 backend/static/supersplat/index.html
 *
 * ★ 2026-11-03 姿态校正工作台：
 *   从「模型列表 → 姿态校正」进来时 URL 带 `?model=<id>&load=<源文件URL>`：
 *     - `load` 透传给编辑器（官方 ?load= 能力；必须给**源文件** .sog/.ply，
 *       给 converted/meta.json 会因 webp 相对路径解析失败报 "WebP decode failed"）
 *     - `model` 只我们自己用，**绝不透传**（编辑器 getURLArgs 会把所有 URL 参数当
 *       sceneConfig 覆盖项塞进配置，src/supersplat/src/main.ts:59-83）
 *   管理员用官方 gizmo 摆正后，本页同源直读 entity 姿态，一键回填 modelTransform。
 *   读取实现与 v3 实测坑位见 ../poseBridge.ts。
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Spin, Alert, Button, Tooltip } from 'antd';
import { message } from '@/shared/message';
import { modelApi } from '@/admin/modules/model/api';
import {
  ENGINE_BASELINE, applyModelTransform, readStoredPose, type PoseDeg,
} from '@/admin/modules/model/api/modelTransform';
import {
  detectPoseSource, readPose, subscribePoseChanges, poseEquals,
  type PoseRead, type PoseSource,
} from '../poseBridge';
import { tf } from '@/i18n/dict';

// 语言文字
function getLocaleText() {
  const locale = localStorage.getItem('editor_locale') || 'zh-CN';
  const isZH = locale !== 'en-US';
  return {
    loading: isZH ? '正在加载 SuperSplat 编辑器...' : 'Loading SuperSplat Editor...',
    loadErrorTitle: isZH ? '加载错误' : 'Load Error',
    loadError: isZH
      ? '编辑器加载失败，请确保后端服务已启动且网络可达'
      : 'Editor failed to load, please ensure the backend service is running and reachable',
  };
}

/** 编辑器就绪轮询：官方启动要建 WebGPU 设备 + 解码模型，给 60s 上限 */
const BRIDGE_POLL_MS = 600;
const BRIDGE_POLL_MAX = 100;

const deg = (v: number): string => (Math.round(v * 100) / 100).toString();

export const SuperSplatPage: React.FC = () => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const T = getLocaleText();

  // 校正上下文（URL 决定；不带 model 时页面就是纯编辑器，不渲染操控条）
  const [urlParams] = useState(() => new URLSearchParams(window.location.search));
  const modelId = urlParams.get('model') || '';
  const loadUrl = urlParams.get('load') || '';

  const [bridge, setBridge] = useState<{ ready: boolean; reason: string }>({ ready: false, reason: '' });
  const [read, setRead] = useState<PoseRead | null>(null);
  const [readErr, setReadErr] = useState('');
  const [stored, setStored] = useState<PoseDeg | null>(null);
  const [savedPose, setSavedPose] = useState<PoseDeg | null>(null);
  // 用户是否真的动过 gizmo：必须与「和库里值不同」同时成立才允许保存，
  // 否则对已校正过的模型，一进页面（实体仍是原始姿态）点保存就会把好姿态覆盖回基线。
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  // 编辑器内部未处理异常（同源可监听）：读不到姿态时把真实原因显示出来，免去"盲猜"
  const [runtimeErr, setRuntimeErr] = useState('');
  const sourceRef = useRef<PoseSource | null>(null);
  // 错误探针的释放把手：同一个 iframe window 上重复 attach 会叠出多份监听
  const errProbeAbortRef = useRef<AbortController | null>(null);

  const attachErrorProbe = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      errProbeAbortRef.current?.abort();
      const probeAbort = new AbortController();
      errProbeAbortRef.current = probeAbort;
      win.addEventListener('error', (ev: ErrorEvent) => {
        setRuntimeErr(String(ev?.message || '编辑器脚本错误').slice(0, 160));
      }, { signal: probeAbort.signal });
      win.addEventListener('unhandledrejection', (ev: Event) => {
        const reason = (ev as PromiseRejectionEvent).reason as { message?: string } | string | undefined;
        const text = typeof reason === 'object' ? reason?.message : reason;
        setRuntimeErr(String(text || '编辑器异步错误').slice(0, 160));
      }, { signal: probeAbort.signal });
    } catch { /* 跨源则忽略 */ }
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('access_token');
    const params = new URLSearchParams();
    if (token) params.set('token', token);
    if (loadUrl) {
      // 与官方文档一致的形态：?load=<单文件URL>[&filename=<名字>]
      //   src/supersplat/main.ts:306-317 → getAll('load'/'filename') → events.invoke('import')
      //   file-handler.ts:300-320：容器格式（.sog/.ply/.zip）用 filename 判扩展名，
      //   非容器则退回用 URL 本身，并按其目录推导 baseUrl（这就是 meta.json 也能加载的原因）。
      // 不要给文件 URL 加自定义 query（?v= 之类）：会参与扩展名判定，属于未验证路径。
      params.set('load', loadUrl);
      params.set('filename', loadUrl.split('/').pop() || 'model.sog');
    }
    const qs = params.toString();
    if (iframeRef.current) {
      iframeRef.current.src = `/app/supersplat/index.html${qs ? `?${qs}` : ''}`;
    }
  }, [loadUrl]);

  // 库里已存姿态（仅用于比较，不占界面）
  useEffect(() => {
    if (!modelId) return;
    let cancelled = false;
    modelApi.getById(modelId)
      .then((res) => { if (!cancelled) setStored(readStoredPose(res.data)); })
      .catch(() => { if (!cancelled) setStored(null); });
    return () => { cancelled = true; };
  }, [modelId]);

  const refreshPose = useCallback(() => {
    const source = sourceRef.current;
    if (!source) return;
    const r = readPose(source);
    if ('error' in r) { setReadErr(r.error); setRead(null); return; }
    setReadErr('');
    setRead(r);
  }, []);

  // 连接编辑器 → 挂姿态事件 → 读数
  useEffect(() => {
    if (!modelId) return;
    let timer: number | null = null;
    let unsub: (() => void) | null = null;
    let tries = 0;
    let stopped = false;
    // 拖动 gizmo 时 pivot.moved 每帧派发：节流到 10Hz + 末尾补一次，避免每帧重渲染
    let lastAt = 0;
    let trail: number | null = null;
    const onPose = () => {
      setTouched(true);
      const now = Date.now();
      if (now - lastAt >= 100) { lastAt = now; refreshPose(); return; }
      if (trail === null) {
        trail = window.setTimeout(() => { trail = null; lastAt = Date.now(); refreshPose(); }, 120);
      }
    };

    const tick = () => {
      if (stopped) return;
      tries += 1;
      const det = detectPoseSource(iframeRef.current?.contentWindow);
      if (!det.ok) {
        if (tries >= BRIDGE_POLL_MAX) {
          setBridge({ ready: false, reason: det.reason });
          if (timer) window.clearInterval(timer);
        }
        return;
      }
      sourceRef.current = det.source;
      setBridge({ ready: true, reason: '' });
      unsub?.();
      unsub = subscribePoseChanges(det.source, onPose);
      refreshPose();
      if (timer) window.clearInterval(timer);
    };

    timer = window.setInterval(tick, BRIDGE_POLL_MS);
    return () => {
      stopped = true;
      if (timer) window.clearInterval(timer);
      if (trail !== null) window.clearTimeout(trail);
      unsub?.();
    };
  }, [modelId, refreshPose]);

  const differs = !!read && !poseEquals(read.pose, savedPose ?? stored ?? ENGINE_BASELINE);
  const blocked = !read || read.subSelection || read.layerCount > 1;
  const canSave = !!read && touched && differs && !blocked;

  const handleSave = async () => {
    if (!modelId || !read || !canSave) return;
    setSaving(true);
    try {
      // 写 renderConfig.modelTransform ⇒ 模型编辑里的「启用自定义变换」自动变为开启并回显同值
      await applyModelTransform(modelId, read.pose);
      setSavedPose(read.pose);
      setStored(read.pose);
      setTouched(false);
      message.success(`已同步：X ${deg(read.pose.rotation[0])}° · Y ${deg(read.pose.rotation[1])}° · Z ${deg(read.pose.rotation[2])}°`);
    } catch (e) {
      const err = e as { response?: { data?: { detail?: string } }; message?: string };
      message.error(`保存失败：${err.response?.data?.detail || err.message || '未知错误'}`);
    } finally {
      setSaving(false);
    }
  };

  // 提示只在"有异常/待处理"时出现：正常可保存、已同步都不显示黄色文字（用户反馈：保存后别残留提示）
  const hint = !bridge.ready
    ? (runtimeErr ? `编辑器报错：${runtimeErr}` : (bridge.reason || '正在连接编辑器…'))
    : (!read ? (readErr || '等待模型加载…')
      : read.subSelection ? '有高斯点被选中，请取消选择后再整体旋转'
        : read.layerCount > 1 ? '场景里有多个模型，请只保留一个'
          : '');

  return (
    <div style={{ height: '100%', width: '100%', position: 'relative' }}>
      {loading && (
        <div
          style={{
            position: 'absolute', inset: 0, display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            background: 'rgba(255,255,255,0.9)', zIndex: 10,
          }}
        >
          <Spin size="large" tip={T.loading} />
        </div>
      )}

      {error && (
        <Alert
          message={T.loadErrorTitle}
          description={error}
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
        />
      )}

      <iframe
        ref={iframeRef}
        onLoad={() => { setLoading(false); attachErrorProbe(); }}
        onError={() => { setLoading(false); setError(T.loadError); }}
        style={{ width: '100%', height: '100%', border: 'none', display: error ? 'none' : 'block' }}
        title="SuperSplat Editor"
        sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
      />

      {/* ===== 姿态校正操控条（仅带 ?model= 进入时出现）。
               位置：顶部居中空位（避开左上场景管理器 / 右上视图坐标系 / 底部工具条）。
               版式：左侧**两行**数据（旋转 / 位移+缩放），右侧「保存」垂直居中；
                     不用单行长条，避免横向过长压住官方左侧面板。 ===== */}
      {modelId && (
        <div
          style={{
            position: 'absolute', left: '50%', top: 20, transform: 'translateX(-50%)',
            zIndex: 20, display: 'flex', alignItems: 'center', gap: 14,
            background: 'rgba(18,18,22,0.9)', color: '#eaeaea',
            border: '1px solid rgba(255,255,255,0.16)', borderRadius: 8,
            padding: '8px 12px', fontSize: 12, lineHeight: 1.6, backdropFilter: 'blur(6px)',
            pointerEvents: 'auto', whiteSpace: 'nowrap',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ color: '#9a9a9a' }}>{tf('旋转')}</span>
              <span style={{ fontFamily: 'monospace', fontSize: 13 }}>
                {read
                  ? `X ${deg(read.pose.rotation[0])}°  Y ${deg(read.pose.rotation[1])}°  Z ${deg(read.pose.rotation[2])}°`
                  : '—'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ color: '#9a9a9a' }}>{tf('位移')}</span>
              <span style={{ fontFamily: 'monospace', fontSize: 13 }}>
                {read ? read.pose.position.map((v) => deg(v)).join(', ') : '—'}
              </span>
              <span style={{ color: '#9a9a9a' }}>｜缩放</span>
              <span style={{ fontFamily: 'monospace', fontSize: 13 }}>{read ? deg(read.pose.scale) : '—'}</span>
            </div>
            {hint && <div style={{ color: '#ffb26b', fontSize: 11 }}>{hint}</div>}
          </div>
          <Tooltip title={canSave ? '写入该模型的自定义变换并自动启用' : (hint || undefined)}>
            <Button
              type={canSave ? 'primary' : 'default'}
              size="small"
              loading={saving}
              disabled={!canSave}
              onClick={handleSave}
              // 面板是深色底：禁用态若用 antd 默认（浅底黑字）会变成一块"黑字白框"，
              // 这里显式给深色玻璃样式，保证两种状态都可读
              style={canSave ? undefined : {
                background: 'rgba(255,255,255,0.10)',
                borderColor: 'rgba(255,255,255,0.22)',
                color: 'rgba(255,255,255,0.55)',
              }}
            >
              保存
            </Button>
          </Tooltip>
        </div>
      )}
    </div>
  );
};

export default SuperSplatPage;
