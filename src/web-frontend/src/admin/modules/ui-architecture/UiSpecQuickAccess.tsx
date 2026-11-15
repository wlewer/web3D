/**
 * UI 规范快捷面板（全局）
 * ==========================================================================
 * 后台**任意页面**按 Ctrl / ⌘ + Shift + U 唤起抽屉，不用离开当前工作、不用先找菜单。
 * 抽屉内可直接复制当前终端视角的组件样板 / 完整 AI 规范上下文，或跳转完整架构库。
 *
 * ★ 零入侵设计：
 *   - 只在 AdminLayout 新增一行挂载（与已有 AiDock 同模式），不改任何现有逻辑；
 *   - 快捷键是明确的组合键，不与编辑操作冲突；Escape 关闭；
 *   - 全屏 / 撑满型编辑器由 showFloat 隐藏浮动按钮（快捷键仍可用，不遮挡画面）。
 * ★ 规范数据全部来自 uiArchitectureSpec.ts（单一真源），不另存文案。
 */
import React, { useEffect, useState } from 'react';
import {
  Button, Drawer, Space, Segmented, Tooltip, Typography, Card, message, theme, Tag, Empty,
} from 'antd';
import {
  BulbOutlined, CopyOutlined, ExportOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  COMPONENT_SPECS, TERMINALS, QUICK_ACTIONS, UI_ARCH_META,
  parseTerminal, terminalProfile, buildAiContext, type Terminal,
} from './uiArchitectureSpec';
// 架构库页面是懒加载，抽屉却要在后台任意页面可用 ⇒ 此处显式引入样式，
// 保证 uia-* class 与 CSS 变量兜底在「未进过架构库」时也生效（CSS 幂等，无副作用）。
import './uiArchitecture.css';

const { Text } = Typography;

interface Props {
  /** 是否显示浮动触发按钮（全屏编辑器传 false，快捷键仍然生效） */
  showFloat?: boolean;
}

export const UiSpecQuickAccess: React.FC<Props> = ({ showFloat = true }) => {
  const [open, setOpen] = useState(false);
  const [terminal, setTerminal] = useState<Terminal>(() => parseTerminal(
    typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('terminal'),
  ));
  const [msg, ctxHolder] = message.useMessage();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const location = useLocation();
  const profile = terminalProfile(terminal);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'u') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 进入架构库页面时，抽屉里的终端视角跟随 URL
  useEffect(() => {
    if (location.pathname === UI_ARCH_META.route) {
      setTerminal(parseTerminal(new URLSearchParams(location.search).get('terminal')));
    }
  }, [location.pathname, location.search]);

  const copy = async (text: string, ok: string) => {
    try {
      await navigator.clipboard.writeText(text);
      msg.success(ok);
    } catch {
      msg.warning('浏览器拒绝剪贴板访问，请到完整架构库页面手动复制');
    }
  };

  const specs = COMPONENT_SPECS.filter((s) => profile.specKeys.includes(s.key));

  return (
    <>
      {ctxHolder}
      {showFloat && (
        <Tooltip title="UI 规范快捷面板（Ctrl / ⌘ + Shift + U）">
          <Button
            type="primary"
            shape="circle"
            size="large"
            icon={<BulbOutlined />}
            aria-label="打开 UI 规范快捷面板"
            onClick={() => setOpen(true)}
            style={{
              position: 'fixed', right: 24, bottom: 88, zIndex: 1199,
              boxShadow: token.boxShadowSecondary,
            }}
          />
        </Tooltip>
      )}
      <Drawer
        title={<Space><ThunderboltOutlined /><span>UI 规范快捷面板</span><Tag color="blue">{profile.label}</Tag></Space>}
        placement="right"
        width={420}
        open={open}
        onClose={() => setOpen(false)}
        styles={{ body: { padding: 16 } }}
      >
        <Segmented
          block
          className="uia-drawer-seg"
          value={terminal}
          onChange={(v) => setTerminal(v as Terminal)}
          options={TERMINALS.map((t) => ({ label: t.label, value: t.key }))}
        />
        <div style={{
          margin: '12px 0 16px', padding: 12, borderRadius: 8,
          background: token.colorFillAlter, border: `1px solid ${token.colorBorderSecondary}`,
          fontSize: 12, lineHeight: 1.7,
        }}>
          {profile.highlight}
        </div>

        <div style={{ fontWeight: 600, marginBottom: 10, fontSize: 13 }}>
          常用样板（点击即复制代码）
        </div>
        {specs.length === 0 ? (
          <Empty description="当前终端视角无需 UI 组件样板，请用「复制给 AI」获取接口契约" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            {specs.map((s) => (
              <Card key={s.key} size="small" styles={{ body: { padding: 12 } }} hoverable
                onClick={() => void copy(s.code.join('\n'), `已复制「${s.name}」样板代码`)}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <b style={{ fontSize: 13 }}>{s.name}</b>
                  <Button size="small" type="text" icon={<CopyOutlined />} />
                </div>
                <div style={{ fontSize: 12, color: token.colorTextSecondary, marginTop: 6, lineHeight: 1.6 }}>
                  {s.summary}
                </div>
              </Card>
            ))}
          </Space>
        )}

        <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Button type="primary" icon={<CopyOutlined />} block
            onClick={() => void copy(buildAiContext(terminal), `已复制「${profile.label}」规范给 AI`)}>
            复制给 AI（当前视角完整规范）
          </Button>
          <Button icon={<ExportOutlined />} block onClick={() => {
            setOpen(false);
            navigate(`${UI_ARCH_META.route}?terminal=${terminal}&tab=components`);
          }}>
            打开完整 UI 架构库
          </Button>
        </div>

        <div style={{ marginTop: 18, borderTop: `1px solid ${token.colorBorderSecondary}`, paddingTop: 12 }}>
          <Text type="secondary" style={{ fontSize: 11, lineHeight: 1.8 }}>
            {QUICK_ACTIONS.slice(0, 4).map((a) => `${a.label}：${a.trigger}`).join('　·　')}
            <br />
            按 Esc 关闭面板。规范真源：uiArchitectureSpec.ts（{UI_ARCH_META.version}）。
          </Text>
        </div>
      </Drawer>
    </>
  );
};

export default UiSpecQuickAccess;
