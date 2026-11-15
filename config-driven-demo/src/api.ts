import type { Layout } from './types'

export async function fetchLayout(): Promise<Layout | null> {
  try {
    const r = await fetch('/api/layout')
    if (!r.ok) return null
    return (await r.json()) as Layout
  } catch {
    return null
  }
}

export async function saveLayout(layout: Layout): Promise<void> {
  await fetch('/api/layout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(layout),
  })
}

// 订阅后端 SSE：后台保存新 schema 后，前端无刷新热更新。
export function subscribeLayout(cb: (l: Layout) => void): () => void {
  const es = new EventSource('/api/layout/stream')
  es.onmessage = (e) => {
    try {
      cb(JSON.parse(e.data) as Layout)
    } catch {
      /* ignore */
    }
  }
  return () => es.close()
}
