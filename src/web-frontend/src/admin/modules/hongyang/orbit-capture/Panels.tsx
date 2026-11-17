// 右面板：点左侧哪个按钮，显示对应布局框（模型 / 轨迹 / 画质 / 输出）。
import { useEffect, useState, type ChangeEvent } from 'react';
import {
  Button, Divider, Input, InputNumber, Segmented, Select, Slider, Switch, ColorPicker, Tooltip, message,
} from 'antd';
import {
  LinkOutlined, UploadOutlined, LoadingOutlined, DownloadOutlined,
  ReloadOutlined, DragOutlined, UndoOutlined, SwapOutlined, PlayCircleOutlined,
  DoubleLeftOutlined, DoubleRightOutlined, QuestionCircleOutlined, ExpandOutlined,
  CloudUploadOutlined,
} from '@ant-design/icons';
import type { CaptureOptions, ModelKind, TrajectoryConfig } from './core/types';
import type { MotionClip } from './core/motion';
import { estimateFrameCount, aspectNum, ringOverlap, TRAJ_WAYS, applyWay, wayOfTraj, effectiveBandGap, effectiveTiers } from './core/trajectory';
import { wayFromLayout } from './core/rig';
import { ModelLibraryPicker, type LibModel } from './ModelLibraryPicker';
import { aspectDims } from './core/extractor';
import type { TabKey } from './Chrome';
import { DEFAULT_VIZ_SETTINGS, type OcVizSettings } from './core/vizSettings';

interface PanelProps {
  t: (k: string, vars?: Record<string, string | number>) => string;
  // 模型
  modelKind: ModelKind;
  setModelKind: (k: ModelKind) => void;
  modelUrl: string;
  setModelUrl: (u: string) => void;
  modelLoading: boolean;
  /** 模型是否已成功加载（true → 模型面板切换到「调整态」） */
  modelLoaded: boolean;
  currentModelLabel: string;
  /** 当前模型解析出的 glTF 动画片段（0 段 = 没有骨骼动画，只能走程序化或 3DGS） */
  motions: MotionClip[];
  onLoadUrl: () => void;
  onUpload: (file: File) => void;
  /** 从模型库点选一个模型直接加载 */
  onPickModel: (m: LibModel) => void;
  /** ★ §40 打开模型中心弹窗（上传/模型库/批量导入/工作区档案） */
  onOpenModelHub: () => void;
  // 变换工具（旋转/移动/复位）
  transformMode: 'none' | 'rotate' | 'translate' | 'scale';
  onTransformMode: (m: 'none' | 'rotate' | 'translate' | 'scale') => void;
  onResetTransform: () => void;
  // 轨迹
  traj: TrajectoryConfig;
  setTraj: (c: TrajectoryConfig) => void;
  /** ★ §48 质检自修复开关：录制自校后自动写回取景参数，下次同类模型不再重调 */
  autoFixParams: boolean;
  setAutoFixParams: (v: boolean) => void;
  /** ★ §50 训练采集灯光：去镜面材质+柔光，颜色视角稳定（3DGS训练友好） */
  trainingLighting: boolean;
  setTrainingLighting: (v: boolean) => void;
  /** 当前录制模式：4D 时轨迹面板必须明确提示「此面板只管 3DGS 环绕，画布显示的是 4D 阵列」 */
  recMode: '3dgs' | '4dgs';
  /** 4D 阵列摘要（recMode='4dgs' 时在轨迹面板显示，避免用户把两套体系搞混） */
  rigBrief: { layout: 'ring' | 'dome'; cams: number; frames: number };
  /** 从轨迹面板直达 4D 阵列配置（录制设置 → 4DGS 页签） */
  onOpenSettings: () => void;
  /**
   * ★ 4D 模式下「平面/球面」与阵列形状的双向映射：切换采集方式时同步改 4D 阵列
   * （平面 → 环形单圈；球面 → 半球多层），画布立即跟随。3DGS 模式不传（走轨迹语义）。
   */
  onStyleChange?: (style: 'plane' | 'sphere') => void;
  // 画质/输出
  options: CaptureOptions;
  setOptions: (o: Partial<CaptureOptions>) => void;
  onDownloadZip: () => void;
  packaging: boolean;
  /** 已抽取帧数 / 内存估算 / 视频能力（输出面板展示） */
  framesCount: number;
  memoryEstimate: string;
  videoSupport: { supported: boolean; label: string };
  videoing: boolean;
  onDownloadVideo: () => void;
  // 显示（画布可视化设置）
  viz: OcVizSettings;
  onChangeViz: (v: Partial<OcVizSettings>) => void;
}

const BG_PRESETS: { key: string; color: string }[] = [
  { key: 'white', color: '#ffffff' },
  { key: 'black', color: '#000000' },
  { key: 'gray', color: '#9aa7b5' },
];

/**
 * 一行参数格：label + 控件。
 * ★ 说明文字一律收进 label 旁的 "?" 图标（悬停显示全文）——
 *   之前每条 hint 占一整行小字，轨迹面板被撑得拥挤（用户实测反馈：提示直接用图标）。
 */
function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="oc-field">
      <div className="oc-field-label">
        <span>{label}</span>
        {hint && (
          <Tooltip title={hint} placement="right">
            <QuestionCircleOutlined className="oc-field-q" />
          </Tooltip>
        )}
      </div>
      <div className="oc-field-ctrl">{children}</div>
    </div>
  );
}

/** §45：上传格式校验（与页面 OC_MODEL_FILE_RE / 弹窗 FILE_RE 一致；accept 非强制校验） */
const MODEL_FILE_RE = /\.(glb|gltf|obj|ply|spz|splat)$/i;

function ModelPanel(p: PanelProps) {
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!MODEL_FILE_RE.test(f.name)) { message.warning(p.t('hub.badFormat')); return; }
    void p.onUpload(f);
  };
  // 两态切换：选择态（模型库 + 手动加载）⇄ 调整态（模型调整）。
  // 加载中跟随选择态；「更换模型」回到选择态；新模型加载完成自动回到调整态。
  const [choosing, setChoosing] = useState(false);
  /** 选择态内三个互斥页签：模型库 / 动态模型（glTF）/ 手动添加。一次只渲染一块，面板不再双滚动条 */
  const [sourceTab, setSourceTab] = useState<'library' | 'animated' | 'manual'>('library');
  useEffect(() => {
    if (p.modelLoaded) setChoosing(false);
  }, [p.modelLoaded, p.currentModelLabel]);
  const picking = !p.modelLoaded || p.modelLoading || choosing;
  return (
    <div className="oc-panel-body">
      {/* ★ §40 模型中心统一入口：上传/模型库/批量导入/工作区档案，一处搞定「先有模型」 */}
      <button type="button" className="oc-hub-entry" onClick={p.onOpenModelHub}>
        <CloudUploadOutlined /> {p.t('hub.open')}
      </button>
      {/* ① 当前模型状态：纯文本一行，无边框/划线（用户定调：面板空间别浪费） */}
      <div className="oc-current-row">
        <span className="oc-current-label">{p.t('model.current')}</span>
        <span className="oc-current-value">
          {p.modelLoading ? <><LoadingOutlined /> {p.t('model.loading')}</> : (p.currentModelLabel || p.t('model.none'))}
        </span>
        {/* ② 骨骼动画状态收进「?」图标（悬停显示全文）；保留 has-clip 类供回归识别 */}
        {!picking && (
          <Tooltip
            title={p.motions.length ? p.t('model.clipsFound', { n: p.motions.length }) : p.t('model.clipsNone')}
            placement="left"
          >
            <span className={'oc-motion-badge is-icon' + (p.motions.length ? ' has-clip' : '')}>
              <QuestionCircleOutlined />
              {/* 视觉隐藏但保留文本：无障碍语义 + 回归探针识别「已识别 N 段 clip」 */}
              <span className="oc-sr-only">
                {p.motions.length ? p.t('model.clipsFound', { n: p.motions.length }) : p.t('model.clipsNone')}
              </span>
            </span>
          </Tooltip>
        )}
      </div>
      {/* 旧的整行状态条 / 加载说明条已移除：带划线的提示不必常驻（用户实测定调） */}

      {picking ? (
        <>
          <Segmented
            block
            className="oc-source-tabs"
            value={sourceTab}
            onChange={(v) => setSourceTab(v as 'library' | 'animated' | 'manual')}
            options={[
              { label: p.t('model.tabLibrary'), value: 'library' },
              { label: p.t('model.tabAnimated'), value: 'animated' },
              { label: p.t('model.tabManual'), value: 'manual' },
            ]}
          />
          {sourceTab === 'library' && (
            /* ── 页签 A：模型库（两列海报网格，最高操作频率） ── */
            <ModelLibraryPicker onPick={p.onPickModel} activeName={p.currentModelLabel} t={p.t} />
          )}
          {sourceTab === 'animated' && (
            /* ── 页签 B：动态模型（glTF 骨骼动画 + 开源示例 + 导入） ── */
            <ModelLibraryPicker mode="animated" onPick={p.onPickModel} onImport={p.onUpload}
              activeName={p.currentModelLabel} t={p.t} />
          )}
          {sourceTab === 'manual' && (
            /* ── 页签 C：手动添加（URL / 本机文件 / 类型） ── */
            <div className="oc-manual-form">
              <Field label={p.t('model.url')}>
                <Input
                  placeholder="https://…/model.glb"
                  value={p.modelUrl}
                  onChange={(e) => p.setModelUrl(e.target.value)}
                  onPressEnter={p.onLoadUrl}
                />
              </Field>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button icon={<LinkOutlined />} onClick={p.onLoadUrl} loading={p.modelLoading}>
                  {p.t('model.load')}
                </Button>
                <label className="oc-upload-btn">
                  <UploadOutlined /> {p.t('model.upload')}
                  <input type="file" accept=".glb,.gltf,.obj,.ply,.spz,.splat" style={{ display: 'none' }} onChange={onFile} />
                </label>
              </div>
              <Field label={p.t('model.mesh') + ' / ' + p.t('model.gaussian')} hint={p.t('model.hint')}>
                <Segmented
                  block
                  value={p.modelKind}
                  onChange={(v) => p.setModelKind(v as ModelKind)}
                  options={[{ label: p.t('model.mesh'), value: 'mesh' }, { label: p.t('model.gaussian'), value: 'gaussian' }]}
                />
              </Field>
            </div>
          )}
        </>
      ) : (
        <>
          {/* ── 调整态：只放模型调整工具，干净不混杂 ── */}
          <Field label={p.t('model.transform')} hint={p.t('model.transformHint')}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button
                type={p.transformMode === 'rotate' ? 'primary' : 'default'}
                icon={<ReloadOutlined />}
                onClick={() => p.onTransformMode('rotate')}
              >
                {p.t('model.rotate')}
              </Button>
              <Button
                type={p.transformMode === 'translate' ? 'primary' : 'default'}
                icon={<DragOutlined />}
                onClick={() => p.onTransformMode('translate')}
              >
                {p.t('model.move')}
              </Button>
              <Button
                type={p.transformMode === 'scale' ? 'primary' : 'default'}
                icon={<ExpandOutlined />}
                onClick={() => p.onTransformMode('scale')}
              >
                {p.t('model.scale')}
              </Button>
              <Button icon={<UndoOutlined />} onClick={p.onResetTransform}>
                {p.t('model.reset')}
              </Button>
            </div>
          </Field>
          <Divider style={{ margin: '4px 0' }} />
          <Button block icon={<SwapOutlined />} onClick={() => setChoosing(true)}>
            {p.t('model.change')}
          </Button>
        </>
      )}
    </div>
  );
}

function TrajectoryPanel(p: PanelProps) {
  const { traj, setTraj, t } = p;
  const est = estimateFrameCount(traj);
  const way = wayOfTraj(traj); // 当前归入哪种方式（三按钮高亮）
  // 行业口径：每圈相邻画面的重叠率（≥70% 才算合格采集）
  const overlap = Math.round(ringOverlap(traj.samplesPerRing, p.options.fovDeg ?? 50, aspectNum(p.options.aspect)) * 100);
  const is4D = p.recMode === '4dgs';
  return (
    <div className="oc-panel-body">
      {/*
       * ★ 环绕方式（§35 重构）：原「采集预设(3) + 采集方式(2) + 分布方式(2)」本质是三种采集方式，
       *   合并为一行三个按钮：平面环绕 / 多层环绕 / 全包裹。点击 = 切换方式 + 套用推荐参数，
       *   帧数角标即该方式默认规模。下方只保留当前方式需要的参数，杜绝混淆。
       *   ★ 4D 模式：只有 平面环绕(环形单圈) / 全包裹(半球多层) 两种，直接映射阵列形状。
       */}
      <Field label={t('traj.way')} hint={t('traj.wayHint')}>
        <div className="oc-preset-row">
          {TRAJ_WAYS.filter((w) => !is4D || w.key !== 'layered').map((w) => {
            const on = is4D ? wayFromLayout(p.rigBrief.layout) === w.key : way === w.key;
            const frames = is4D ? null : estimateFrameCount(applyWay(traj, w.key));
            return (
              <button
                key={w.key}
                type="button"
                className={'oc-preset' + (on ? ' is-active' : '')}
                title={t(w.descKey)}
                onClick={() => {
                  if (is4D) {
                    p.onStyleChange?.(w.key === 'plane' ? 'plane' : 'sphere');
                    return;
                  }
                  setTraj(applyWay(traj, w.key));
                }}
              >
                <span className="oc-preset-name">{t(w.labelKey)}</span>
                {frames !== null && <span className="oc-preset-frames">{frames}</span>}
              </button>
            );
          })}
        </div>
      </Field>

      <Field label={t('traj.azimuth')} hint={t('traj.azimuthHint')}>
        <Segmented
          value={traj.azimuthSpanDeg >= 360 ? 360 : 180}
          onChange={(v) => setTraj({ ...traj, azimuthSpanDeg: Number(v) })}
          options={[{ label: t('traj.full'), value: 360 }, { label: t('traj.half'), value: 180 }]}
        />
      </Field>

      {traj.mode === 'spherical' && (
        <>
          {/* ★ 球体层数：一等参数（自动 / 2~12 层）。显式层数时层俯仰均分，
                层距变成派生量 → 只留一个可编辑真源，避免与俯仰范围互相打架。 */}
          <Field label={t('traj.tierCount')} hint={t('traj.tierHint')}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Select
                value={traj.tierCount}
                style={{ flex: 1 }}
                onChange={(v) => setTraj({ ...traj, tierCount: Number(v) })}
                options={[0, 2, 3, 4, 5, 6, 8].map((n) => ({
                  label: n === 0 ? t('traj.tierAuto') : `${n} ${t('traj.tierUnit')}`, value: n,
                }))}
              />
              <InputNumber min={0} max={12} step={1} value={traj.tierCount} title={t('traj.tierCustom')}
                style={{ width: 78 }} onChange={(v) => setTraj({ ...traj, tierCount: Number(v ?? 0) })} />
            </div>
          </Field>
          {traj.tierCount > 0 ? (
            <Field label={t('traj.bandGap')} hint={t('traj.bandGapDerived')}>
              <div className="oc-field-readonly">
                {effectiveBandGap(traj).toFixed(1)}° · {effectiveTiers(traj)} {t('traj.tierUnit')} · {t('traj.bandGapDerived')}
              </div>
            </Field>
          ) : (
            <Field label={t('traj.bandGap')} hint={t('traj.bandHint')}>
              <div style={{ display: 'flex', gap: 8 }}>
                <Select
                  value={traj.bandGapDeg}
                  style={{ flex: 1 }}
                  onChange={(v) => setTraj({ ...traj, bandGapDeg: v })}
                  options={[5, 10, 15, 20, 30, 45, 60].map((d) => ({ label: `${d}°`, value: d }))}
                />
                <InputNumber min={5} max={90} step={1} value={traj.bandGapDeg} title={t('traj.custom')}
                  style={{ width: 78 }} onChange={(v) => setTraj({ ...traj, bandGapDeg: v ?? 30 })} />
              </div>
            </Field>
          )}
          <Field label={t('traj.samples')}>
            <InputNumber min={6} max={120} value={traj.samplesPerRing} style={{ width: '100%' }}
              onChange={(v) => setTraj({ ...traj, samplesPerRing: v ?? 36 })} />
          </Field>
          {/* 俯仰范围只给「多层环绕」调（全包裹固定 ±75° 全球面，顶部必须有线，不开放改小） */}
          {way === 'layered' && (
            <Field label={t('traj.elevation')}>
              <div style={{ display: 'flex', gap: 8 }}>
                <InputNumber min={-90} max={90} value={traj.elevationMinDeg} style={{ width: '50%' }}
                  onChange={(v) => setTraj({ ...traj, elevationMinDeg: v ?? -75 })} />
                <InputNumber min={-90} max={90} value={traj.elevationMaxDeg} style={{ width: '50%' }}
                  onChange={(v) => setTraj({ ...traj, elevationMaxDeg: v ?? 75 })} />
              </div>
            </Field>
          )}
        </>
      )}

      {/* 平面环绕：只有每圈采样一个专属参数（水平单圈没有层概念） */}
      {traj.mode === 'horizontal' && (
        <Field label={t('traj.samples')}>
          <InputNumber min={6} max={120} value={traj.samplesPerRing} style={{ width: '100%' }}
            onChange={(v) => setTraj({ ...traj, samplesPerRing: v ?? 36 })} />
        </Field>
      )}

      <Field label={t('traj.radius')} hint={t('traj.radiusHint', { v: traj.radiusScale.toFixed(2) })}>
        {/* ★ 下限放到 0.3：高斯/数字人模型的包围球常被外围稀疏点撑大，
            用户需要能把相机明显拉近（<1 拉近），否则只能拍出"小黑点"素材 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Slider min={0.3} max={2} step={0.05} value={traj.radiusScale} style={{ flex: 1 }}
            onChange={(v) => setTraj({ ...traj, radiusScale: v })} />
          <b className="oc-radius-val">{traj.radiusScale.toFixed(2)}×</b>
        </div>
      </Field>

      {/* ★ §48 自修复开关：录制自校算出最优取景后自动写回上面的距离系数/4D阵列半径 */}
      <div className="oc-autofix-row">
        <div className="oc-autofix-label">
          <span>{p.t('traj.autoFix')}</span>
          <Tooltip title={p.t('traj.autoFixHint')}><QuestionCircleOutlined /></Tooltip>
        </div>
        <Switch size="small" checked={p.autoFixParams} onChange={p.setAutoFixParams} />
      </div>

      <Divider style={{ margin: '12px 0' }} />
      <div className="oc-est-frames">
        {t('traj.estFrames')}：<b>{est}</b> {t('traj.framesUnit')} · {t('traj.overlap')} <b>{overlap}%</b>
      </div>
      <div className="oc-field-hint">{t('qa.hint')}</div>
    </div>
  );
}

function QualityPanel(p: PanelProps) {
  const { options, setOptions, t } = p;
  // 灯光：环境光/主光各 0~2 + 轮廓光（三点布光）。
  // 预设「暗=0.5/0.6 · 标准=1/1 · 明亮=1.5/1.8 · 三点布光=0.5/1.4 + 轮廓 1.2」。
  // 三点布光 = 主光强 + 补光弱 + 背后轮廓光勾边：深色模型在黑底上轮廓立现。
  const l = options.lighting ?? { ambient: 1, key: 1 };
  const presets: { label: string; hint: string; ambient: number; key: number; rim?: number }[] = [
    { label: t('light.dim'), hint: t('light.dimHint'), ambient: 0.5, key: 0.6 },
    { label: t('light.std'), hint: t('light.stdHint'), ambient: 1, key: 1 },
    { label: t('light.bright'), hint: t('light.brightHint'), ambient: 1.5, key: 1.8 },
    { label: t('light.three'), hint: t('light.threeHint'), ambient: 0.5, key: 1.4, rim: 1.2 },
  ];
  const nearPreset = presets.find((x) => Math.abs(x.ambient - l.ambient) < 0.05
    && Math.abs(x.key - l.key) < 0.05 && Math.abs((x.rim ?? 0) - (l.rim ?? 0)) < 0.05);
  return (
    <div className="oc-panel-body">
      <Field label={t('quality.background')} hint={t('quality.clean')}>
        <div className="oc-bg-row">
          {BG_PRESETS.map((b) => (
            <button key={b.key} type="button"
              className="oc-bg-swatch"
              onClick={() => setOptions({ background: b.color })}
              style={{
                background: b.color,
                borderColor: options.background.toLowerCase() === b.color.toLowerCase() ? '#4da3ff' : '#3a4655',
              }} />
          ))}
          <ColorPicker
            size="small"
            value={options.background}
            onChange={(c) => setOptions({ background: c.toHexString() })}
            className="oc-bg-picker"
          />
        </div>
      </Field>

      {/* ★ §50 训练采集灯光：默认开，金属去镜面+柔光，颜色不随视角漂移，3DGS训练稳定 */}
      <div className="oc-trainlight-row">
        <div className="oc-trainlight-label">
          <span>{p.t('light.training')}</span>
          <Tooltip title={p.t('light.trainingHint')}><QuestionCircleOutlined /></Tooltip>
        </div>
        <Switch size="small" checked={p.trainingLighting} onChange={p.setTrainingLighting} />
      </div>

      <Field label={t('light.title')} hint={t('light.hint')}>
        <div className="oc-light-presets">
          {presets.map((x) => (
            <button
              key={x.label}
              type="button"
              className={'oc-light-preset' + (nearPreset === x ? ' is-active' : '')}
              title={x.hint}
              disabled={p.trainingLighting}
              onClick={() => setOptions({ lighting: { ambient: x.ambient, key: x.key, rim: x.rim ?? 0 } })}
            >
              {x.label}
            </button>
          ))}
        </div>
        <div className="oc-light-slider">
          <span className="oc-light-name">{t('light.ambient')}</span>
          <Slider min={0} max={2} step={0.1} value={l.ambient} disabled={p.trainingLighting}
            onChange={(v) => setOptions({ lighting: { ...l, ambient: v } })} />
          <b className="oc-light-val">{l.ambient.toFixed(1)}</b>
        </div>
        <div className="oc-light-slider">
          <span className="oc-light-name">{t('light.key')}</span>
          <Slider min={0} max={2} step={0.1} value={l.key} disabled={p.trainingLighting}
            onChange={(v) => setOptions({ lighting: { ...l, key: v } })} />
          <b className="oc-light-val">{l.key.toFixed(1)}</b>
        </div>
      </Field>

      <Field label={t('quality.hideGrid')}>
        <Switch checked={options.hideGridOnCapture} onChange={(v) => setOptions({ hideGridOnCapture: v })} />
      </Field>
      <Field label={t('quality.alpha')} hint={t('quality.alphaHint')}>
        <Switch checked={!!options.transparent} disabled={options.format === 'jpeg'}
          onChange={(v) => setOptions({ transparent: v })} />
      </Field>
      <Divider style={{ margin: '12px 0' }} />
      <div className="oc-field-hint">{t('quality.help')}</div>
    </div>
  );
}

function OutputPanel(p: PanelProps) {
  const {
    options, setOptions, t, onDownloadZip, packaging,
    framesCount, memoryEstimate, videoSupport, videoing, onDownloadVideo,
  } = p;
  const res = aspectDims(options.aspect, options.captureHeight);
  return (
    <div className="oc-panel-body">
      <div className="oc-current-row">
        <span className="oc-current-label">{t('output.framesReady')}</span>
        <span className="oc-current-value">{framesCount} {t('traj.framesUnit')} · {t('rec.memory', { v: memoryEstimate })}</span>
      </div>
      <Field label={t('output.resolution')} hint={t('output.resHint')}>
        <div className="oc-res-badge">{res.w} × {res.h} px</div>
      </Field>
      {/* 画幅入口：顶胶囊快捷切换 + 录制弹框 pills，双写同一真源（§33）；此处显示联动结果 */}
      <Field label={t('output.height')}>
        <InputNumber min={256} max={4096} step={64} value={options.captureHeight} style={{ width: '100%' }}
          onChange={(v) => setOptions({ captureHeight: v ?? 1080 })} />
      </Field>
      <Divider style={{ margin: '12px 0' }} />
      <Button type="primary" block icon={<DownloadOutlined />} loading={packaging} onClick={onDownloadZip}>
        {t('output.zip')}
      </Button>
      <Button block icon={<PlayCircleOutlined />} loading={videoing} disabled={!videoSupport.supported}
        onClick={onDownloadVideo} style={{ marginTop: 8 }}>
        {t('output.videoBtn')}
      </Button>
      <div className="oc-field-hint" style={{ marginTop: 8 }}>
        {videoSupport.supported
          ? t('output.videoHint', { fmt: videoSupport.label, fps: options.fps ?? 30 })
          : t('msg.videoUnsupported')}
      </div>
      <div className="oc-field-hint">{t('output.colmapHint')}</div>
    </div>
  );
}

/**
 * 显示面板：画布可视化物理参数统一控制（用户定调：机位标记太小看不出轮廓、
 * 红外不知道点哪——大小/颜色/动作集中在一个面板，所见即所得）。
 * 改动即时生效（页面把 viz 注入视口并重建可视化），localStorage 持久化。
 * ★ 布局铁律（用户实测反馈）：标签居左、控件居右，每项一行不跨行——
 *   旧版 Field 上下结构把面板撑出一屏，信息密度太低。
 */
function DisplayPanel(p: PanelProps) {
  const v = p.viz;
  /** 紧凑行：label(左) + "?"提示 + 控件(右)，同一行 */
  const Row = (label: string, hint: string, ctrl: React.ReactNode) => (
    <div className="oc-disp-row">
      <span className="oc-disp-label">
        {label}
        {hint && (
          <Tooltip title={hint} placement="right">
            <QuestionCircleOutlined className="oc-field-q" />
          </Tooltip>
        )}
      </span>
      <span className="oc-disp-ctrl">{ctrl}</span>
    </div>
  );
  const slider = (min: number, max: number, step: number, key: 'markerScale' | 'pointSize' | 'lineWidth', fmt: (n: number) => string) => (
    <>
      <Slider
        min={min} max={max} step={step} style={{ width: 128, margin: '0 8px 0 0' }}
        value={v[key]}
        onChange={(n) => p.onChangeViz({ [key]: n } as Partial<OcVizSettings>)}
      />
      <span className="oc-disp-val">{fmt(v[key])}</span>
    </>
  );
  const colorRow = (label: string, key: 'colorIdle' | 'colorDone' | 'colorIr', hint: string) =>
    Row(
      label,
      hint,
      <ColorPicker
        value={v[key]}
        showText
        size="small"
        arrow={false}
        onChange={(c) => p.onChangeViz({ [key]: c.toHexString() } as Partial<OcVizSettings>)}
      />,
    );
  return (
    <div>
      {Row(p.t('display.markerSize'), p.t('display.markerSizeHint'), slider(0.5, 6, 0.1, 'markerScale', (n) => `${n.toFixed(1)}×`))}
      {Row(p.t('display.lineWidth'), p.t('display.lineWidthHint'), slider(0.5, 8, 0.5, 'lineWidth', (n) => `${n}px`))}
      {Row(p.t('display.pointSize'), p.t('display.pointSizeHint'), slider(0.02, 0.4, 0.01, 'pointSize', (n) => n.toFixed(2)))}
      {Row(p.t('display.blink'), p.t('display.blinkHint'), <Switch size="small" checked={v.blinkOn} onChange={(on) => p.onChangeViz({ blinkOn: on })} />)}
      {colorRow(p.t('display.colorIdle'), 'colorIdle', p.t('display.colorIdleHint'))}
      {colorRow(p.t('display.colorDone'), 'colorDone', p.t('display.colorDoneHint'))}
      {colorRow(p.t('display.colorIr'), 'colorIr', p.t('display.colorIrHint'))}
      <div className="oc-field-hint">{p.t('display.hint')}</div>
      <Button
        icon={<UndoOutlined />}
        onClick={() => p.onChangeViz({ ...DEFAULT_VIZ_SETTINGS })}
        style={{ marginTop: 10 }}
      >
        {p.t('display.reset')}
      </Button>
    </div>
  );
}

export function RightPanel(props: PanelProps & {
  tab: TabKey;
  locked?: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
}) {
  const { tab, t, locked, collapsed, onToggleCollapse } = props;
  const titleMap: Record<TabKey, string> = {
    model: t('model.title'), trajectory: t('traj.title'), quality: t('quality.title'),
    output: t('output.title'), display: t('display.title'),
  };

  // ★ 收缩态：右侧窄胶囊，只占 36px，露出更多视口；录制中也可用（不改任何参数）
  if (collapsed) {
    return (
      <button type="button" className="oc-panel-toggle is-collapsed"
        onClick={onToggleCollapse} title={t('panel.expand')}>
        <DoubleLeftOutlined />
        <span>{titleMap[tab]}</span>
      </button>
    );
  }
  return (
    <div className="oc-rightpanel">
      <div className="oc-panel-head">
        <div className="oc-panel-title">
          {titleMap[tab]}
          {locked && <span className="oc-panel-lock-badge">{t('panel.locked')}</span>}
        </div>
        <button type="button" className="oc-panel-toggle"
          onClick={onToggleCollapse} title={t('panel.collapse')}>
          <DoubleRightOutlined />
        </button>
      </div>
      {tab === 'model' && <ModelPanel {...props} />}
      {tab === 'trajectory' && <TrajectoryPanel {...props} />}
      {tab === 'quality' && <QualityPanel {...props} />}
      {tab === 'output' && <OutputPanel {...props} />}
      {tab === 'display' && <DisplayPanel {...props} />}
    </div>
  );
}
