/**
 * InputArea —— 底部输入区（上下文选择器 + 附件 + 输入 + 发送）
 * ------------------------------------------------------------------
 * 设计图：上下文下拉（系统默认/数据分析库/代码生成库/文档问答库）+ 快捷键提示
 * 上下文选项统一引用 CONTEXT_OPTIONS（contextPrompts.ts，避免重复定义）
 */
import React from 'react';
import { Button, Dropdown, Input, Tag, Tooltip } from 'antd';
import { CloseOutlined, FolderOpenOutlined, PaperClipOutlined, PlusOutlined, SendOutlined, PauseOutlined } from '@ant-design/icons';
import { CONTEXT_OPTIONS } from '../services/contextPrompts';
import { tf } from '@/i18n/dict';

const P = '#4F46E5';

export interface AttachmentMeta { name: string; kind: 'image' | 'file'; size?: number; preview?: string }

export interface InputAreaProps {
  /** 窄屏：减小内边距、隐藏快捷键提示、控件更紧凑 */
  narrow?: boolean;
  value: string;
  onChange: (v: string) => void;
  onSend: (attachments?: AttachmentMeta[]) => void;
  onStop: () => void;
  running: boolean;
  context: string;
  onContextChange: (key: string) => void;
}

export const InputArea: React.FC<InputAreaProps> = ({ narrow, value, onChange, onSend, onStop, running, context, onContextChange }) => {
  const [atts, setAtts] = React.useState<AttachmentMeta[]>([]);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const dirRef = React.useRef<HTMLInputElement>(null);
  const imgRef = React.useRef<HTMLInputElement>(null);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next: AttachmentMeta[] = [];
    Array.from(list).slice(0, 8).forEach((f) => {
      const isImg = f.type.startsWith('image/');
      next.push({ name: f.name, kind: isImg ? 'image' : 'file', size: f.size });
    });
    setAtts((prev) => [...prev, ...next].slice(0, 8));
  };
  const addPastedImages = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const next: AttachmentMeta[] = [];
    for (const it of Array.from(items)) {
      if (it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) next.push({ name: f.name || `粘贴图片-${Date.now()}.png`, kind: 'image', size: f.size });
      }
    }
    if (next.length) { e.preventDefault(); setAtts((prev) => [...prev, ...next].slice(0, 8)); }
  };
  const doSend = () => { onSend(atts); setAtts([]); };
  const active = CONTEXT_OPTIONS.find((c) => c.key === context)?.label ?? '默认上下文';
  const menu = {
    items: CONTEXT_OPTIONS.map((c) => ({ key: c.key, label: c.label })),
    onClick: ({ key }: { key: string }) => onContextChange(key),
  };

  return (
    <div style={{ padding: narrow ? '0 10px 10px' : '0 32px 18px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      {atts.length > 0 && (
        <div style={{ width: '100%', maxWidth: 1080, display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
          {atts.map((a, i) => (
            <Tag
              key={`${a.name}-${i}`}
              closable closeIcon={<CloseOutlined />}
              onClose={() => setAtts((prev) => prev.filter((_, idx) => idx !== i))}
              color={a.kind === 'image' ? 'blue' : 'default'}
              style={{ margin: 0, fontSize: 12 }}
            >
              {a.kind === 'image' ? '🖼 ' : '📄 '}{a.name}{a.size ? `（${Math.max(1, Math.round((a.size || 0) / 1024))}KB）` : ''}
            </Tag>
          ))}
          <span style={{ fontSize: 11, color: '#94a3b8', alignSelf: 'center' }}>{tf('正文里会附上文件名；图片仅界面预览，模型暂不解析图像')}</span>
        </div>
      )}
      <div style={{ width: '100%', maxWidth: 1080, background: '#fff', border: `1px solid ${value ? P : '#e2e8f0'}`, borderRadius: 16, padding: narrow ? '8px 10px' : '12px 16px', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)', transition: 'all .2s' }}>
        <div style={{ display: 'flex', alignItems: narrow ? 'stretch' : 'center', gap: narrow ? 2 : 12, flexDirection: narrow ? 'column' : 'row' }}>
          {/* 窄屏隐藏上下文选择器（占 96px 把输入框挤到只剩几十像素），需要时放大屏用 */}
          {!narrow && (
            <Dropdown menu={menu} trigger={['click']}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px 6px 8px', borderRadius: 6, background: '#f1f5f9', fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                ▦ {active} <span style={{ fontSize: 10 }}>▼</span>
              </span>
            </Dropdown>
          )}

          <Input.TextArea
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onPaste={addPastedImages}
            onPressEnter={(e) => {
              if (!e.shiftKey) {
                e.preventDefault();
                if (value.trim() && !running) doSend();
              }
            }}
            placeholder={tf('例如：帮我切换到大屏 2026 年报表...')}
            autoSize={{ minRows: 1, maxRows: 5 }}
            variant="borderless"
            style={{ flex: 1, minWidth: 0, width: narrow ? '100%' : undefined, fontSize: narrow ? 13 : 14, padding: narrow ? '4px 2px' : '8px 0' }}
          />

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, alignSelf: narrow ? 'flex-end' : undefined }}>
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  { key: 'file', label: tf('添加文件'), icon: <PaperClipOutlined /> },
                  { key: 'folder', label: tf('添加文件夹'), icon: <FolderOpenOutlined /> },
                ],
                onClick: ({ key }) => {
                  if (key === 'file') fileRef.current?.click();
                  else dirRef.current?.click();
                },
              }}
            >
              <Button type="text" icon={<PlusOutlined />} aria-label={tf('添加附件')} />
            </Dropdown>
            <Tooltip title={tf('添加图片（可 Ctrl+V 粘贴截图）')}>
              <Button type="text" icon={<PaperClipOutlined />} onClick={() => imgRef.current?.click()} />
            </Tooltip>
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.currentTarget.value = ''; }} />
            <input ref={dirRef} type="file" multiple hidden // @ts-expect-error 目录选择是 Chromium 扩展属性
              webkitdirectory="" onChange={(e) => { addFiles(e.target.files); e.currentTarget.value = ''; }} />
            <input ref={imgRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.currentTarget.value = ''; }} />
            {running ? (
              <Button
                type="primary"
                shape="circle"
                icon={<PauseOutlined />}
                onClick={onStop}
                style={{ background: '#ef4444', borderColor: '#ef4444' }}
              />
            ) : (
              <Button
                type="primary"
                shape="circle"
                icon={<SendOutlined />}
                disabled={!value.trim()}
                onClick={doSend}
                style={{ background: P, borderColor: P }}
              />
            )}
          </div>
        </div>
      </div>
      {!narrow && (
        <div style={{ marginTop: 8, fontSize: 12, color: '#94a3b8' }}>
          按 <b>Enter</b> {tf('发送消息，')}<b>Shift + Enter</b> 换行
        </div>
      )}
    </div>
  );
};
