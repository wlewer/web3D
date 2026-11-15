import type { CSSProperties } from 'react'
import type { Block } from './types'
import { SchemaRenderer } from './SchemaRenderer'

export function Hero({ block, primary }: { block: Block; primary: string }) {
  const p = block.props || {}
  return (
    <section className="hero" style={{ background: primary }}>
      <h1>{p.title || '标题'}</h1>
      {p.subtitle ? <p>{p.subtitle}</p> : null}
      {p.btn ? <button className="hero-btn">{p.btn}</button> : null}
    </section>
  )
}

export function Card({ block }: { block: Block }) {
  const p = block.props || {}
  return (
    <div className="card">
      <div className="card-icon" />
      <h3>{p.title || '卡片'}</h3>
      {p.desc ? <p>{p.desc}</p> : null}
    </div>
  )
}

export function Grid({ block, primary }: { block: Block; primary: string }) {
  const p = block.props || {}
  const cols = p.columns || { desktop: 3, tablet: 2, mobile: 1 }
  const style = {
    '--cols-d': cols.desktop,
    '--cols-t': cols.tablet,
    '--cols-m': cols.mobile,
  } as CSSProperties
  return (
    <div className="grid" style={style}>
      {(block.children || []).map((c, i) => (
        <SchemaRenderer key={i} block={c} primary={primary} />
      ))}
    </div>
  )
}
