/**
 * ShareModal - 模型分享弹窗（第 22 轮新增 · 交付必备）
 *
 * 功能（与截图案例对齐）：
 *   1. 二维码：扫码在手机浏览器打开模型展示页
 *   2. 作品链接：可一键复制到剪贴板
 *   3. 嵌入网站：生成 <iframe> 嵌入代码，可复制
 *   4. 下载二维码图片（PNG）
 *
 * 使用位置：
 *   - GalleryPage 详情弹框 footer 的「分享」按钮
 *   - 标注编辑器工具栏的「发布预览」旁（可选扩展）
 *
 * @date 2026-08-29
 */
import React, { useState, useCallback, useRef, useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { getShareBase } from '@/utils/apiConfig';
import './ShareModal.css';

export interface ShareModalProps {
  /** 模型名称（显示在标题和 iframe title 中） */
  modelName: string;
  /** 模型 ID（用于拼接 /view/:modelId 链接） */
  modelId: string;
  /** 关闭回调 */
  onClose: () => void;
  /** 是否中文 */
  isZh?: boolean;
  /**
   * ★ 第 22 轮：模型发布状态。
   *   - true：已发布标注快照，分享链接可完整复现标注
   *   - false：未发布，分享链接可打开模型但可能不含最新标注
   *   - undefined：未知（不显示提示，兼容无法判断的场景）
   */
  published?: boolean;
}

/** 生成 iframe 嵌入代码 */
function buildEmbedCode(url: string, title: string): string {
  return `<iframe src="${url}" title="${title}" loading="lazy" allowfullscreen></iframe>`;
}

/** 安全复制到剪贴板（fallback: 选中 input 文本 + execCommand） */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // ★ 降级：非 HTTPS / 权限不足时用传统方式
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); return true; } catch { return false; }
    finally { document.body.removeChild(ta); }
  }
}

/** 将 QRCodeSVG 的 canvas 导出为 PNG 下载 */
function downloadQrPng(canvasEl: HTMLCanvasElement | null, filename: string) {
  if (!canvasEl) return;
  try {
    const url = canvasEl.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (e) {
    console.warn('[ShareModal] download QR failed', e);
  }
}

export const ShareModal: React.FC<ShareModalProps> = ({
  modelName, modelId, onClose, isZh = true, published,
}) => {
  // ★ 响应式状态：监听 sharebase-changed 事件实时更新
  const [shareBase, setShareBaseState] = useState(() => getShareBase());

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      setShareBaseState(detail || getShareBase());
    };
    window.addEventListener('sharebase-changed', handler);
    return () => window.removeEventListener('sharebase-changed', handler);
  }, []);

  const shareUrl = shareBase ? `${shareBase}/view/${modelId}` : `/view/${modelId}`;
  const embedCode = buildEmbedCode(shareUrl, modelName);

  const [linkCopied, setLinkCopied] = useState(false);
  const [embedCopied, setEmbedCopied] = useState(false);
  const qrRef = useRef<HTMLDivElement>(null);

  const handleCopyLink = useCallback(async () => {
    const ok = await copyToClipboard(shareUrl);
    if (ok) { setLinkCopied(true); setTimeout(() => setLinkCopied(false), 2000); }
  }, [shareUrl]);

  const handleCopyEmbed = useCallback(async () => {
    const ok = await copyToClipboard(embedCode);
    if (ok) { setEmbedCopied(true); setTimeout(() => setEmbedCopied(false), 2000); }
  }, [embedCode]);

  const handleDownload = useCallback(() => {
    // QRCodeSVG 内部渲染了一个 canvas，通过 ref 获取
    const canvas = qrRef.current?.querySelector('canvas') ||
      // 兜底：某些版本可能直接返回 canvas 元素
      (qrRef.current as unknown as HTMLCanvasElement | null);
    downloadQrPng(canvas, `qrcode-${modelName}.png`);
  }, [modelName]);

  // ★ 键盘 ESC 关闭
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
  }, [onClose]);

  const t = {
    title: isZh ? '分享作品' : 'Share Work',
    closeHint: isZh ? '按 ESC 关闭' : 'Press ESC to close',
    qrHint: isZh ? '转到手机端查看' : 'Scan on mobile',
    downloadBtn: isZh ? '⬇ 下载二维码' : '⬇ Download QR',
    workLink: isZh ? '作品链接' : 'Work Link',
    copied: isZh ? '已复制 ✓' : 'Copied ✓',
    copyBtn: isZh ? '复制' : 'Copy',
    embedSite: isZh ? '嵌入网站' : 'Embed in Site',
    copyEmbed: isZh ? '</> 复制嵌入代码' : '</> Copy Embed Code',
  };

  // eslint-disable-next-line jsx-a11y/no-static-element-interactions
  return (
    <div
      className="share-modal-overlay"
      onClick={onClose}
      onKeyDown={handleKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label={t.title}
    >
      <div className="share-modal" onClick={e => e.stopPropagation()}>
        {/* 标题栏 */}
        <div className="share-modal-header">
          <h3>{t.title}</h3>
          <span className="share-modal-subtitle">{modelName}</span>
          <button className="share-modal-close" onClick={onClose} title={t.closeHint}>✕</button>
        </div>

        {/* ★ 第 22 轮：发布状态提示（逻辑闭环） */}
        {published === false && (
          <div className="share-modal-warn">
            ⚠️ {isZh
              ? '该模型尚未发布标注快照，分享链接可打开模型但可能不含最新标注。建议先在标注编辑器点击「发布」。'
              : 'This model has not been published. The shared link opens the model but may miss latest annotations. Publish from the editor first.'}
          </div>
        )}

        <div className="share-modal-body">
          {/* ===== 左侧：二维码 ===== */}
          <div className="share-modal-qrcode">
            <div className="share-modal-qrcode-card" ref={qrRef}>
              <QRCodeSVG
                value={shareUrl}
                size={180}
                level="M"
                includeMargin
                bgColor="#ffffff"
                fgColor="#1a1d2e"
              />
            </div>
            <p className="share-modal-qrcode-hint">{t.qrHint}</p>
            <button className="share-modal-btn share-modal-btn--secondary" onClick={handleDownload}>
              {t.downloadBtn}
            </button>
          </div>

          {/* ===== 右侧：链接 + 嵌入代码 ===== */}
          <div className="share-modal-links">
            {/* 作品链接 */}
            <label className="share-modal-label">{t.workLink}</label>
            <div className="share-modal-input-row">
              <input
                className="share-modal-input"
                value={shareUrl}
                readOnly
                onClick={e => (e.target as HTMLInputElement).select()}
              />
              <button
                className={`share-modal-copy-btn ${linkCopied ? 'copied' : ''}`}
                onClick={handleCopyLink}
                title={t.copyBtn}
              >
                {linkCopied ? t.copied : '📋'}
              </button>
            </div>

            {/* 嵌入网站 */}
            <label className="share-modal-label">{t.embedSite}</label>
            <div className="share-modal-code-block">
              <pre className="share-modal-pre">{embedCode}</pre>
              <button
                className={`share-modal-copy-btn ${embedCopied ? 'copied' : ''}`}
                onClick={handleCopyEmbed}
                title={t.copyEmbed}
              >
                {embedCopied ? t.copied : '</>'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ShareModal;
