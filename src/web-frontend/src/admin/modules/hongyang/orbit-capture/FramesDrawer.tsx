// 抽帧抽屉：三页签（帧列表 / 模型档案 / 按机位导出）+ 右侧固定悬浮导出条（两个纯图标）。
// ★ 模型档案页签让「共 0 帧」的空态也有内容：一行一模型的取景参数档案，刷新/断网后仍在。
// ★ 抽屉左边缘可拖拽调宽（antd Drawer 不自带 resize）：宽度记忆到 localStorage，
//   详情页几十个参数字段需要更宽的横向空间，不必每个抽屉都固定 420px。
// ★ 导出条放 Drawer 的 footer（在滚动容器之外），再由 CSS 绝对定位到抽屉右侧边——
//   列表再长也不需要滚到底部才能下载；图标化后不再占用内容宽度（用户定调）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { Drawer, Empty, Tooltip, Image } from 'antd';
import { FileZipOutlined, VideoCameraOutlined, SafetyCertificateOutlined, ThunderboltFilled } from '@ant-design/icons';
import type { CapturedFrame } from './core/types';
import type { OcProfile } from './core/profiles';
import { buildQualityReport, frameVerdict, reportSummary, suggestFramingFix, QUALITY, QUALITY_4D } from './core/quality';
import { AssetLibrary } from './AssetLibrary';
import { ocPopupContainer } from './core/portal';

const WIDTH_KEY = 'oc.drawer.width';
const MIN_W = 360;
const MAX_W = 760;

interface Props {
  open: boolean;
  onClose: () => void;
  frames: CapturedFrame[];
  packaging: boolean;
  videoing: boolean;
  videoSupport: { supported: boolean; label: string };
  onDownloadZip: () => void;
  onDownloadVideo: () => void;
  /** 4D：按机位导出单台数据集包（每台相机一个独立素材） */
  onExportCamZip?: (camId: string) => void;
  /** 4D：按机位导出单台视频 */
  onExportCamVideo?: (camId: string) => void;
  /** 档案库：当前画布模型 key（列表高亮） */
  activeModelKey?: string;
  /** 档案库：录制完成后递增，触发重载 */
  profileToken?: number;
  /** 档案库：一键套用该模型的完整参数快照 */
  onApplyProfile?: (p: OcProfile) => void;
  /** ★ 优质标签开关：标星档案列表置顶（素材标准 / 训练效果好） */
  onToggleStar?: (id: string, starred: boolean) => void;
  /** ★ 录制中锁定导出：打包/视频合成会与抽帧争抢 spark 串行队列（§33） */
  locked?: boolean;
  /**
   * ★ §56：从已拍帧质检反推最优距离 → 应用参数并重录。
   *   fix.factor = 乘到当前距离系数上的倍率；应用后关闭抽屉并重新采集。
   */
  onFixFramingAndRecapture?: (fix: { factor: number; coverBefore: number; coverAfter: number; kind: 'too-small' | 'too-large' }) => void;
  t: (k: string, vars?: Record<string, string | number>) => string;
}

export function FramesDrawer({
  open, onClose, frames, packaging, videoing, videoSupport,
  onDownloadZip, onDownloadVideo, onExportCamZip, onExportCamVideo,
  activeModelKey, profileToken, onApplyProfile, onToggleStar, locked, onFixFramingAndRecapture, t,
}: Props) {
  // ★ hook 顺序铁律：所有 hook 必须在任何提前 return 之前调用完毕。
  //   否则 open false→true 时 hook 数量变化 → React「Rendered more hooks」→ 抽屉整个不渲染。
  const [tab, setTab] = useState<'frames' | 'cams' | 'assets'>('frames');
  const [drawerWidth, setDrawerWidth] = useState(() => {
    try {
      const v = Number(localStorage.getItem(WIDTH_KEY));
      return Number.isFinite(v) && v >= MIN_W && v <= MAX_W ? v : 420;
    } catch { return 420; }
  });
  const widthRef = useRef(drawerWidth);
  const dragRef = useRef<{ x: number; w: number } | null>(null);
  const hasFrames = frames.length > 0;
  // 4D 是全身体取景：覆盖门禁 3%，不能沿用 3D 的 15% 把合格帧判成不合格
  const is4D = frames.some((f) => !!f.camId);
  const thresholds = is4D ? QUALITY_4D : QUALITY;
  // ★ 取景质检：每帧的覆盖/触边/清晰度在出帧时已算好，这里只做汇总展示（不再重算像素）。
  //   必须 memo：抽屉拖拽调宽以 pointermove 频率重渲染，不 memo 会全量重算指纹比对（§33 修复）
  const report = useMemo(() => (hasFrames ? buildQualityReport(frames, undefined, thresholds) : null), [frames, hasFrames, thresholds]);
  const qs = report && report.analyzed > 0 ? reportSummary(report) : null;
  // ★ §56：从已拍帧反推最优距离（覆盖∝1/d²），质检条据此给"一键修正并重录"按钮。
  //   4D 全身体不适用 3D 的 15~75% 目标，避免把合格帧误判后诱导拉近贴边。
  const framingFix = useMemo(() => (report && !is4D ? suggestFramingFix(report) : null), [report, is4D]);
  // ★ 4D 帧带 camId → 按机位分组，每台相机可以单独导出成自己的素材包/视频
  const camGroups = useMemo(() => {
    const map = new Map<string, CapturedFrame[]>();
    for (const f of frames) {
      if (!f.camId) continue;
      const arr = map.get(f.camId) ?? [];
      arr.push(f);
      map.set(f.camId, arr);
    }
    return [...map.entries()].map(([camId, own]) => ({
      camId,
      count: own.length,
      firstMoment: Math.min(...own.map((x) => x.moment ?? 0)),
    }));
  }, [frames]);
  // ★ §61：帧列表点击放大——预览用全分辨率 PNG（blob），网格缩略图只是小 JPEG。
  //   objectURL 只是指向已有 Blob 的引用（零拷贝），换帧列表/卸载时统一 revoke。
  const [fullUrls, setFullUrls] = useState<string[]>([]);
  useEffect(() => {
    const urls = frames.map((f) => URL.createObjectURL(f.blob));
    setFullUrls(urls);
    return () => { for (const u of urls) URL.revokeObjectURL(u); };
  }, [frames]);
  // ★ 同录制弹框：持续 WebGL 渲染下 antd 退场动画可能卡住、遮罩残留 → 直接卸载瞬时关闭
  if (!open) return null;

  const multiCam = camGroups.length > 1;
  const showCamTab = multiCam && (onExportCamZip || onExportCamVideo);
  const zipTip = hasFrames ? t('output.zip') : t('drawer.noFrames');
  const videoTip = !videoSupport.supported
    ? t('msg.videoUnsupported')
    : hasFrames ? `${t('output.videoBtn')} · ${videoSupport.label}` : t('drawer.noFrames');

  // ★ 导出条只留两个纯图标（用户定调：ZIP / MP4 图标即可，文案与计数都是浪费）
  const rail = (
    <div className="oc-frames-rail is-icons">
      <Tooltip title={zipTip} placement="left">
        <button type="button" className="oc-frames-rail-icon" disabled={!hasFrames || packaging || locked}
          onClick={onDownloadZip}>
          <FileZipOutlined />
        </button>
      </Tooltip>
      <Tooltip title={videoTip} placement="left">
        <button type="button" className="oc-frames-rail-icon is-video" disabled={!hasFrames || videoing || !videoSupport.supported || locked}
          onClick={onDownloadVideo}>
          <VideoCameraOutlined />
        </button>
      </Tooltip>
    </div>
  );

  /** 左边缘拖拽：往左拖 = 变宽；pointer capture 保证鼠标移出手柄也不丢事件 */
  const resizer = (
    <div
      className="oc-drawer-resizer"
      title={t('drawer.resizer')}
      onPointerDown={(e) => {
        dragRef.current = { x: e.clientX, w: widthRef.current };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!dragRef.current) return;
        const dx = dragRef.current.x - e.clientX;
        const w = Math.max(MIN_W, Math.min(MAX_W, Math.round(dragRef.current.w + dx)));
        widthRef.current = w;
        setDrawerWidth(w);
      }}
      onPointerUp={(e) => {
        dragRef.current = null;
        try { localStorage.setItem(WIDTH_KEY, String(widthRef.current)); } catch { /* 隐私模式 */ }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => { dragRef.current = null; }}
    />
  );

  return (
    <Drawer
      title={tab === 'assets'
        ? t('assets.title')
        : tab === 'cams'
          ? `${t('drawer.byCam')} · ${camGroups.length}`
          : `${t('drawer.title')}（${t('drawer.count', { n: frames.length })})`}
      placement="right"
      getContainer={ocPopupContainer}
      width={drawerWidth}
      open
      onClose={onClose}
      rootClassName={'oc-frames-drawer' + (tab === 'assets' ? ' is-assets' : '')}
      className="oc-frames-drawer"
      footer={hasFrames ? rail : undefined}
    >
      {resizer}
      {/* ★ 页签常驻：即使 0 帧也能进「模型档案」，空态不再是整块空白 */}
      <div className="oc-drawer-tabs">
        <button type="button" className={'oc-drawer-tab' + (tab === 'frames' ? ' is-active' : '')}
          onClick={() => setTab('frames')}>
          {t('drawer.tabFrames')}
        </button>
        <button type="button" className={'oc-drawer-tab' + (tab === 'assets' ? ' is-active' : '')}
          onClick={() => setTab('assets')}>
          {t('drawer.tabAssets')}
        </button>
        {showCamTab && (
          <button type="button" className={'oc-drawer-tab' + (tab === 'cams' ? ' is-active' : '')}
            onClick={() => setTab('cams')}>
            {t('drawer.byCam')} · {camGroups.length}
          </button>
        )}
      </div>

      {tab === 'assets' ? (
        <AssetLibrary t={t} activeModelKey={activeModelKey} refreshToken={profileToken}
          onApply={(p) => onApplyProfile?.(p)} onToggleStar={(id, v) => onToggleStar?.(id, v)}
          onShowFrames={() => setTab('frames')} />
      ) : !hasFrames ? (
        /* ★ 空态紧凑 + 一键跳「模型档案」：不再是一整块空白 + 悬空导出条 */
        <div className="oc-drawer-empty">
          <Empty description={t('drawer.empty')} />
          <button type="button" className="oc-drawer-empty-go" onClick={() => setTab('assets')}>
            {t('drawer.toAssets')}
          </button>
        </div>
      ) : tab === 'frames' ? (
        <>
          {/* ★ 取景质检条：直接把「够不够训练」摊开说，不用去翻 ZIP */}
          {qs && report && (
            <div className={'oc-qa-bar' + (report.passRate >= 0.98 ? ' is-ok' : ' is-warn')}>
              <span className="oc-qa-title"><SafetyCertificateOutlined /> {t('qa.title')}</span>
              <span>{t('qa.cover')} {qs.cover}</span>
              <span>{t('qa.edge')} {qs.edge}</span>
              <span>{t('qa.blur')} {qs.blur}</span>
              {/* ★ 不合格主因 + 修改建议：合格率低不再让人猜原因 */}
              {qs.top && report.passRate < 1 && (
                <span className="oc-qa-bad">{t('qa.main')}: {t(`qa.r.${qs.top.adviceKey ?? qs.top.key}`)} ×{qs.top.count}</span>
              )}
              {/* 4D 专用：同机位各时刻是否真的有变化（假 4D 必须显式标红） */}
              {report.temporal && (
                <span className={report.temporal.staticScene ? 'oc-qa-bad' : 'oc-qa-ok'}>
                  {t('qa.temporal')} {report.temporal.staticScene ? t('qa.temporalBad') : t('qa.temporalOk')}
                  {report.temporal.staticScene ? '' : ` (${report.temporal.camsMoving}/${report.temporal.camsChecked})`}
                </span>
              )}
              <span className="oc-qa-pass">{t('qa.pass', { v: Math.round(qs.pass * 100) })}</span>
              {/* ★ §56：从已拍帧覆盖率反推最优距离，一键应用并重录——不再只给静态文案让用户手调 */}
              {framingFix && onFixFramingAndRecapture && !locked && (
                <button
                  type="button"
                  className="oc-qa-fixbtn"
                  title={t('qa.fixHint', { from: Math.round(framingFix.coverBefore * 100), to: Math.round(framingFix.coverAfter * 100), v: framingFix.factor.toFixed(2) })}
                  onClick={() => onFixFramingAndRecapture(framingFix)}
                >
                  <ThunderboltFilled /> {t('qa.fixAndRerecord')}
                </button>
              )}
            </div>
          )}
          {/* ★ §61：点击任意帧 = 全屏预览（全分辨率 PNG），PreviewGroup 提供左右箭头逐帧翻看。
              rootClassName 必须挂在 Group 上（群组预览由 Group 统一渲染，子 Image 的 preview.rootClassName 不生效） */}
          <Image.PreviewGroup preview={{ rootClassName: 'oc-img-zoom' }}>
            <div className="oc-frames-grid">
              {frames.map((f, i) => {
                const v = f.quality ? frameVerdict(f.quality, thresholds) : { ok: true, reasons: [] as string[] };
                return (
                  <div key={f.name} className={'oc-frame-cell' + (v.ok ? '' : ' is-bad')}
                    title={v.ok ? '' : `${t('qa.reasons')}: ${v.reasons.join(', ')}`}>
                    <Image src={f.thumb} alt={f.name} width="100%"
                      preview={{ src: fullUrls[i] ?? f.thumb, mask: null }} />
                    <span>{f.name}</span>
                  </div>
                );
              })}
            </div>
          </Image.PreviewGroup>
        </>
      ) : (
        /* ★ 4D 按机位导出：每台相机 = 一个独立素材（ZIP 数据集包 / MP4 时序视频） */
        <div className="oc-cam-export">
          <div className="oc-cam-export-hint">{t('drawer.byCamHint')}</div>
          <div className="oc-cam-export-list">
            {camGroups.map((c) => (
              <div className="oc-cam-export-row" key={c.camId}>
                <span className="oc-cam-export-id">{c.camId}</span>
                <span className="oc-cam-export-n">{t('assets.frames', { n: c.count })}</span>
                <div className="oc-cam-export-btns">
                  {onExportCamZip && (
                    <button type="button" className="oc-cam-export-btn" disabled={packaging || locked}
                      onClick={() => onExportCamZip(c.camId)}>
                      {t('drawer.camZip')}
                    </button>
                  )}
                  {onExportCamVideo && (
                    <button type="button" className="oc-cam-export-btn is-video"
                      disabled={videoing || !videoSupport.supported || locked}
                      title={videoSupport.supported ? videoSupport.label : t('msg.videoUnsupported')}
                      onClick={() => onExportCamVideo(c.camId)}>
                      {t('drawer.camVideo')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Drawer>
  );
}
