/**
 * card 标注类型的渲染器（编辑器内 2D 规范面板）。
 *
 * ★ 关键点：内容布局不写在这里，而是来自 panelKit/panel-kit.js 的同一份模板注册表。
 *   同一份模板 JSON 既驱动这里的 DOM 渲染，也驱动运行时世界坐标面板的 Canvas 渲染，
 *   所以后台改模板/区块，编辑器与 3D 场景同时生效。
 *
 * 不依赖外部 CSS：皮肤色值直接来自 SKINS，内联成样式对象，便于移植到任意宿主（含 XR 的 DOM 层）。
 */
import { Fragment } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { buildSpec } from './panel-kit.js';

/** panel-kit 是框架无关的 .js 内核（浏览器/构建期直接可用），此处只声明 TS 侧需要的形状 */
export interface CardSpec {
  skin: { bg: string; bg2: string; fg: string; dim: string; accent: string; rule: string; frame: string;
    warn?: string; css: string; label: string };
  template: string;
  blocks: { kind: string; text?: string; src?: string; poster?: string; items?: any[]; active?: number; speaking?: boolean; statusText?: string; left?: { title?: string; text?: string }; right?: { title?: string; text?: string } }[];
}

/** 卡片在 ModelAnnotation 上携带的扩展字段（全部落在 data JSON 列，零迁移） */
export interface CardExt {
  panel?: { template?: string; skin?: string; blocks?: string[] };
  trigger?: { nearM?: number; farM?: number };
  narration?: { text?: string; audio?: string | null; lang?: string; rate?: number };
  chapters?: { label: string; body: string }[];
  links?: { label: string; href: string }[];
}

const px = (n: number) => `${n}px`;

export function renderCardBlocks(spec: CardSpec): ReactNode[] {
  const sk = spec.skin;
  const nodes: ReactNode[] = [];
  spec.blocks.forEach((b, i) => {
    const common: CSSProperties = { margin: 0 };
    switch (b.kind) {
      case 'poster':
        nodes.push(<img key={i} src={b.src} alt="" style={{ ...common, width: '100%', height: px(150), objectFit: 'cover', borderRadius: 8 }} />);
        break;
      case 'video':
        nodes.push(<video key={i} src={b.src} poster={b.poster} controls muted loop playsInline style={{ ...common, width: '100%', aspectRatio: '16 / 9', borderRadius: 8, background: '#000' }} />);
        break;
      case 'title':
        nodes.push(<div key={i} style={{ ...common, fontSize: px(17), fontWeight: 650, color: sk.fg }}>{b.text}</div>);
        break;
      case 'subtitle':
        // common 里已经是 margin 简写，这里必须继续用简写：混用 marginTop 长写会让 React 报
        // "don't mix shorthand and non-shorthand"（旧模板 doc 上一直在报，被本轮的按模板归属取证抓到）
        nodes.push(<div key={i} style={{ ...common, fontSize: px(12), color: sk.dim, margin: `${px(2)} 0 0` }}>{b.text}</div>);
        break;
      case 'divider':
        nodes.push(<div key={i} style={{ ...common, borderTop: `1px solid ${sk.rule}`, margin: `${px(9)} 0` }} />);
        break;
      // ── 本轮新增的五个版式区块（与世界坐标 renderCanvas 同一份区块注册表）
      case 'kpi':
        nodes.push(
          <div key={i} style={{ ...common, display: 'grid', gridTemplateColumns: `repeat(${Math.min(4, (b.items || []).length) || 1}, 1fr)`, gap: px(8), margin: `${px(4)} 0` }}>
            {(b.items || []).slice(0, 4).map((it: any, j: number) => (
              <div key={j} style={{ background: sk.rule, borderRadius: px(8), padding: px(8) }}>
                <div style={{ fontSize: px(11), color: sk.dim }}>{it.label}</div>
                <div style={{ fontSize: px(22), fontWeight: 650, color: sk.fg, fontVariantNumeric: 'tabular-nums', lineHeight: 1.25 }}>{it.value}</div>
                {it.delta ? <div style={{ fontSize: px(11), color: String(it.delta).trim().startsWith('-') ? sk.warn || sk.dim : sk.accent }}>{it.delta}</div> : null}
              </div>
            ))}
          </div>,
        );
        break;
      case 'steps':
        nodes.push(
          <ol key={i} style={{ ...common, listStyle: 'none', padding: 0, margin: `${px(4)} 0`, fontSize: px(12.5) }}>
            {(b.items || []).map((it: any, j: number, arr: any[]) => (
              <li key={j} style={{ display: 'flex', gap: px(8), paddingBottom: j === arr.length - 1 ? 0 : px(9) }}>
                <span style={{ flex: 'none', width: px(19), height: px(19), borderRadius: '50%', border: `1px solid ${j === 0 ? sk.accent : sk.rule}`, color: j === 0 ? sk.accent : sk.dim, fontSize: px(11), lineHeight: px(19), textAlign: 'center' }}>{j + 1}</span>
                <span style={{ borderLeft: j === arr.length - 1 ? 'none' : `1px solid ${sk.rule}`, paddingLeft: 0 }}>
                  <b style={{ color: sk.fg, fontWeight: 600 }}>{it.title}</b>
                  {it.text ? <div style={{ color: sk.dim, marginTop: px(2) }}>{it.text}</div> : null}
                </span>
              </li>
            ))}
          </ol>,
        );
        break;
      case 'kv':
        nodes.push(
          <dl key={i} style={{ ...common, margin: `${px(4)} 0`, display: 'grid', gridTemplateColumns: '38% 1fr', rowGap: px(5), columnGap: px(8), fontSize: px(12.5) }}>
            {(b.items || []).map((it: any, j: number) => (
              <Fragment key={j}>
                <dt style={{ color: sk.dim, margin: 0 }}>{it.k}</dt>
                <dd style={{ color: sk.fg, margin: 0 }}>{it.v}</dd>
              </Fragment>
            ))}
          </dl>,
        );
        break;
      case 'tags':
        nodes.push(
          <div key={i} style={{ ...common, display: 'flex', gap: px(5), flexWrap: 'wrap' }}>
            {(b.items || []).map((t: any, j: number) => (
              <span key={j} style={{ fontSize: px(11), padding: `2px 8px`, borderRadius: 6, background: sk.rule, color: sk.fg }}>
                {typeof t === 'string' ? t : t?.label}
              </span>
            ))}
          </div>,
        );
        break;
      case 'timeline':
        nodes.push(
          <ol key={i} style={{ ...common, listStyle: 'none', padding: 0, margin: `${px(4)} 0`, borderLeft: `2px solid ${sk.rule}`, fontSize: px(12) }}>
            {(b.items || []).map((it: any, j: number) => (
              <li key={j} style={{ paddingLeft: px(9), marginBottom: px(5) }}>
                <b style={{ color: sk.accent, marginRight: px(7) }}>{it.year}</b>
                <span style={{ color: sk.dim }}>{it.label}</span>
              </li>
            ))}
          </ol>,
        );
        break;
      case 'gallery':
        nodes.push(
          <div key={i} style={{ ...common, display: 'flex', gap: px(6) }}>
            {(b.items || []).slice(0, 3).map((u: any, j: number) => (
              <img key={j} src={typeof u === 'string' ? u : u?.src} alt="" style={{ flex: 1, minWidth: 0, aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 6 }} />
            ))}
          </div>,
        );
        break;
      case 'compare':
        nodes.push(
          <div key={i} style={{ ...common, display: 'grid', gridTemplateColumns: '1fr 1px 1fr', gap: px(9), fontSize: px(12.5) }}>
            <section style={{ margin: 0 }}>
              <h4 style={{ margin: `0 0 ${px(3)}`, fontSize: px(13), color: sk.accent }}>{b.left?.title}</h4>
              <p style={{ margin: 0, color: sk.fg, lineHeight: 1.6 }}>{b.left?.text}</p>
            </section>
            <div style={{ background: sk.rule }} />
            <section style={{ margin: 0 }}>
              <h4 style={{ margin: `0 0 ${px(3)}`, fontSize: px(13), color: sk.accent }}>{b.right?.title}</h4>
              <p style={{ margin: 0, color: sk.fg, lineHeight: 1.6 }}>{b.right?.text}</p>
            </section>
          </div>,
        );
        break;
      case 'text':
      case 'chapterBody':
        nodes.push(
          <div key={i} style={{ ...common, fontSize: px(13), lineHeight: 1.7, color: sk.fg, background: b.kind === 'chapterBody' ? sk.rule : 'transparent', padding: b.kind === 'chapterBody' ? px(9) : 0, borderRadius: 8 }}>
            {b.text}
          </div>,
        );
        break;
      case 'chapters':
        nodes.push(
          <div key={i} style={{ ...common, display: 'flex', gap: px(6), flexWrap: 'wrap' }}>
            {(b.items || []).map((c: any, j: number) => (
              <span key={j} style={{ fontSize: px(11.5), padding: `3px 9px`, borderRadius: 999, border: `1px solid ${sk.rule}`, color: sk.fg, opacity: j === (b.active || 0) ? 1 : 0.62 }}>
                {c.label}
              </span>
            ))}
          </div>,
        );
        break;
      case 'links':
        nodes.push(
          <div key={i} style={{ ...common, display: 'flex', gap: px(8), flexWrap: 'wrap' }}>
            {(b.items || []).map((l: any, j: number) => (
              <a key={j} href={l.href || '#'} style={{ fontSize: px(12), color: sk.accent, textDecoration: 'none' }}>
                {l.label}
              </a>
            ))}
          </div>,
        );
        break;
      case 'voicebar':
        nodes.push(
          <div key={i} style={{ ...common, display: 'flex', alignItems: 'center', gap: px(8), fontSize: px(12), padding: px(7), borderRadius: 8, background: sk.rule, color: sk.fg }}>
            <span style={{ letterSpacing: 1, opacity: b.speaking ? 1 : 0.45 }}>▮▮▮▮</span>
            <span>{b.statusText}</span>
          </div>,
        );
        break;
      case 'distance':
        nodes.push(<div key={i} className="ann-card-dist" style={{ ...common, fontSize: px(11.5), color: sk.dim }}>{b.text}</div>);
        break;
      default:
        break;
    }
  });
  return nodes;
}

export function cardShellStyle(sk: { bg: string; bg2: string; fg: string; frame: string }): CSSProperties {
  return {
    width: 300,
    padding: '12px 14px',
    borderRadius: 12,
    background: sk.bg,
    backgroundImage: `linear-gradient(180deg, ${sk.bg}, ${sk.bg2})`,
    color: sk.fg,
    border: `1px solid ${sk.frame}`,
    boxShadow: '0 12px 34px rgba(0,0,0,.45)',
    fontFamily: '"PingFang SC","Microsoft YaHei",sans-serif',
  };
}

export { buildSpec };
