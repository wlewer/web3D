// 抽帧列表抽屉：两个页签（帧列表 / 按机位导出）+ 右侧固定悬浮导出条（两个纯图标）。
// ★ 导出条放 Drawer 的 footer（在滚动容器之外），再由 CSS 绝对定位到抽屉右侧边——
//   列表再长也不需要滚到底部才能下载；图标化后不再占用内容宽度（用户定调）。
// ★ 页签解决「机位清单 + 帧网格上下堆叠不协调」：各自独立一页，互不挤压。
import { useMemo, useState } from 'react';
import { Drawer, Empty, Tooltip } from 'antd';
import { FileZipOutlined, VideoCameraOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import type { CapturedFrame } from './core/types';
import { buildQualityReport, frameVerdict, reportSummary } from './core/quality';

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
  t: (k: string, vars?: Record<string, string | number>) => string;
}

export function FramesDrawer({
  open, onClose, frames, packaging, videoing, videoSupport,
  onDownloadZip, onDownloadVideo, onExportCamZip, onExportCamVideo, t,
}: Props) {
  // ★ hook 顺序铁律：所有 hook 必须在任何提前 return 之前调用完毕。
  //   否则 open false→true 时 hook 数量变化 → React「Rendered more hooks」→ 抽屉整个不渲染。
  const [tab, setTab] = useState<'frames' | 'cams'>('frames');
  const hasFrames = frames.length > 0;
  // ★ 取景质检：每帧的覆盖/触边/清晰度在出帧时已算好，这里只做汇总展示（不再重算像素）
  const report = hasFrames ? buildQualityReport(frames) : null;
  const qs = report && report.analyzed > 0 ? reportSummary(report) : null;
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
        <button type="button" className="oc-frames-rail-icon" disabled={!hasFrames || packaging}
          onClick={onDownloadZip}>
          <FileZipOutlined />
        </button>
      </Tooltip>
      <Tooltip title={videoTip} placement="left">
        <button type="button" className="oc-frames-rail-icon is-video" disabled={!hasFrames || videoing || !videoSupport.supported}
          onClick={onDownloadVideo}>
          <VideoCameraOutlined />
        </button>
      </Tooltip>
    </div>
  );

  return (
    <Drawer
      title={`${t('drawer.title')}（${t('drawer.count', { n: frames.length })})`}
      placement="right"
      width={420}
      open
      onClose={onClose}
      rootClassName="oc-frames-drawer"
      className="oc-frames-drawer"
      footer={rail}
    >
      {!hasFrames ? (
        <Empty description={t('drawer.empty')} />
      ) : (
        <>
          {/* ★ 两页签：帧列表（质检 + 缩略图网格）/ 按机位导出（仅 4D 多机位出现） */}
          {showCamTab && (
            <div className="oc-drawer-tabs">
              <button type="button" className={'oc-drawer-tab' + (tab === 'frames' ? ' is-active' : '')}
                onClick={() => setTab('frames')}>
                {t('drawer.tabFrames')}
              </button>
              <button type="button" className={'oc-drawer-tab' + (tab === 'cams' ? ' is-active' : '')}
                onClick={() => setTab('cams')}>
                {t('drawer.byCam')} · {camGroups.length}
              </button>
            </div>
          )}

          {(!showCamTab || tab === 'frames') && (
            <>
              {/* ★ 取景质检条：直接把「够不够训练」摊开说，不用去翻 ZIP */}
              {qs && report && (
                <div className={'oc-qa-bar' + (report.passRate >= 0.98 ? ' is-ok' : ' is-warn')}>
                  <span className="oc-qa-title"><SafetyCertificateOutlined /> {t('qa.title')}</span>
                  <span>{t('qa.cover')} {qs.cover}</span>
                  <span>{t('qa.edge')} {qs.edge}</span>
                  <span>{t('qa.blur')} {qs.blur}</span>
                  {/* 4D 专用：同机位各时刻是否真的有变化（假 4D 必须显式标红） */}
                  {report.temporal && (
                    <span className={report.temporal.staticScene ? 'oc-qa-bad' : 'oc-qa-ok'}>
                      {t('qa.temporal')} {report.temporal.staticScene ? t('qa.temporalBad') : t('qa.temporalOk')}
                      {report.temporal.staticScene ? '' : ` (${report.temporal.camsMoving}/${report.temporal.camsChecked})`}
                    </span>
                  )}
                  <span className="oc-qa-pass">{t('qa.pass', { v: Math.round(qs.pass * 100) })}</span>
                </div>
              )}
              <div className="oc-frames-grid">
                {frames.map((f) => {
                  const v = f.quality ? frameVerdict(f.quality) : { ok: true, reasons: [] as string[] };
                  return (
                    <div key={f.name} className={'oc-frame-cell' + (v.ok ? '' : ' is-bad')}
                      title={v.ok ? '' : `${t('qa.reasons')}: ${v.reasons.join(', ')}`}>
                      <img src={f.thumb} alt={f.name} />
                      <span>{f.name}</span>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {showCamTab && tab === 'cams' && (
            /* ★ 4D 按机位导出：每台相机 = 一个独立素材（ZIP 数据集包 / MP4 时序视频） */
            <div className="oc-cam-export">
              <div className="oc-cam-export-hint">{t('drawer.byCamHint')}</div>
              <div className="oc-cam-export-list">
                {camGroups.map((c) => (
                  <div className="oc-cam-export-row" key={c.camId}>
                    <span className="oc-cam-export-id">{c.camId}</span>
                    <span className="oc-cam-export-n">{c.count} 帧</span>
                    <div className="oc-cam-export-btns">
                      {onExportCamZip && (
                        <button type="button" className="oc-cam-export-btn" disabled={packaging}
                          onClick={() => onExportCamZip(c.camId)}>
                          {t('drawer.camZip')}
                        </button>
                      )}
                      {onExportCamVideo && (
                        <button type="button" className="oc-cam-export-btn is-video"
                          disabled={videoing || !videoSupport.supported}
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
        </>
      )}
    </Drawer>
  );
}
