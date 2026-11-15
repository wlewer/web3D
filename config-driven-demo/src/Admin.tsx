import { useState } from 'react'
import type { CSSProperties } from 'react'
import { useStore } from './store'
import { SchemaRenderer } from './SchemaRenderer'
import { saveLayout } from './api'
import type { Layout, Block } from './types'

export function Admin() {
  const layout = useStore((s) => s.layout)
  const setLayout = useStore((s) => s.setLayout)
  const [draft, setDraft] = useState<Layout | null>(layout)
  const [saved, setSaved] = useState(false)

  if (!draft) return <div className="loading">加载中…</div>
  const primary = draft.theme?.primary || '#185FA5'

  const setProp = (i: number, key: string, val: any) => {
    const blocks = draft.blocks.slice()
    blocks[i] = { ...blocks[i], props: { ...blocks[i].props, [key]: val } }
    setDraft({ ...draft, blocks })
  }

  const setTheme = (val: string) =>
    setDraft({ ...draft, theme: { ...draft.theme, primary: val } })

  const addBlock = (type: string) => {
    let nb: Block
    if (type === 'grid') {
      nb = {
        type,
        props: { columns: { desktop: 3, tablet: 2, mobile: 1 } },
        children: [{ type: 'card', props: { title: '新卡片', desc: '' } }],
      }
    } else if (type === 'hero') {
      nb = { type, props: { title: '新标题', subtitle: '', btn: '按钮' } }
    } else {
      nb = { type: 'card', props: { title: '新卡片', desc: '' } }
    }
    setDraft({ ...draft, blocks: [...draft.blocks, nb] })
  }

  const removeBlock = (i: number) => {
    const blocks = draft.blocks.slice()
    blocks.splice(i, 1)
    setDraft({ ...draft, blocks })
  }

  const onSave = async () => {
    await saveLayout(draft)
    setLayout(draft)
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }

  return (
    <div className="admin">
      <aside className="admin-panel">
        <h2>后台布局编辑器</h2>
        <p className="panel-sub">表单配置 · 改完保存即生效</p>

        <label>主题色</label>
        <input type="color" value={primary} onChange={(e) => setTheme(e.target.value)} />

        <div className="add-row">
          <button onClick={() => addBlock('hero')}>+ Hero</button>
          <button onClick={() => addBlock('card')}>+ 卡片</button>
          <button onClick={() => addBlock('grid')}>+ 卡片网格</button>
        </div>

        {draft.blocks.map((b, i) => (
          <div className="block-edit" key={i}>
            <div className="block-edit-head">
              <span>{b.type}</span>
              <button className="del" onClick={() => removeBlock(i)}>删除</button>
            </div>

            {b.type === 'hero' && (
              <>
                <input value={b.props?.title ?? ''} placeholder="标题" onChange={(e) => setProp(i, 'title', e.target.value)} />
                <input value={b.props?.subtitle ?? ''} placeholder="副标题" onChange={(e) => setProp(i, 'subtitle', e.target.value)} />
                <input value={b.props?.btn ?? ''} placeholder="按钮文字" onChange={(e) => setProp(i, 'btn', e.target.value)} />
              </>
            )}

            {b.type === 'card' && (
              <>
                <input value={b.props?.title ?? ''} placeholder="标题" onChange={(e) => setProp(i, 'title', e.target.value)} />
                <input value={b.props?.desc ?? ''} placeholder="描述" onChange={(e) => setProp(i, 'desc', e.target.value)} />
              </>
            )}

            {b.type === 'grid' && (
              <>
                <label>列数 桌面 / 平板 / 手机</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="number" value={b.props?.columns?.desktop ?? 3} onChange={(e) => setProp(i, 'columns', { ...b.props?.columns, desktop: +e.target.value })} />
                  <input type="number" value={b.props?.columns?.tablet ?? 2} onChange={(e) => setProp(i, 'columns', { ...b.props?.columns, tablet: +e.target.value })} />
                  <input type="number" value={b.props?.columns?.mobile ?? 1} onChange={(e) => setProp(i, 'columns', { ...b.props?.columns, mobile: +e.target.value })} />
                </div>
              </>
            )}
          </div>
        ))}

        <button className="save-btn" onClick={onSave}>{saved ? '已发布 ✓' : '保存并发布'}</button>
        <p className="hint">保存后，公开页（去掉地址栏 #admin）会通过 SSE 实时更新。</p>
      </aside>

      <section className="admin-preview">
        <p className="preview-label">实时预览（复用前端渲染器）</p>
        <main className="page" style={{ '--primary': primary } as CSSProperties}>
          {draft.blocks.map((b, i) => (
            <SchemaRenderer key={i} block={b} primary={primary} />
          ))}
        </main>
      </section>
    </div>
  )
}
