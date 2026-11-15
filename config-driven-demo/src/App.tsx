import { useEffect } from 'react'
import type { CSSProperties } from 'react'
import { useStore } from './store'
import { fetchLayout, subscribeLayout } from './api'
import { SchemaRenderer } from './SchemaRenderer'
import { Admin } from './Admin'

export function App() {
  const layout = useStore((s) => s.layout)
  const setLayout = useStore((s) => s.setLayout)
  const isAdmin = window.location.hash === '#admin'

  useEffect(() => {
    fetchLayout().then((l) => {
      if (l) setLayout(l)
    })
    const unsub = subscribeLayout(setLayout)
    return unsub
  }, [])

  if (isAdmin) return <Admin />
  if (!layout) return <div className="loading">加载中…</div>

  const primary = layout.theme?.primary || '#185FA5'
  return (
    <main className="page" style={{ '--primary': primary } as CSSProperties}>
      {layout.blocks.map((b, i) => (
        <SchemaRenderer key={i} block={b} primary={primary} />
      ))}
    </main>
  )
}
