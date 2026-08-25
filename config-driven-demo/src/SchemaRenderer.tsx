import type { Block } from './types'
import { Hero, Card, Grid } from './components'

// 组件注册表：type -> 渲染组件。新增区块只需在此登记一个组件。
const registry: Record<string, (p: { block: Block; primary: string }) => JSX.Element> = {
  hero: Hero,
  card: Card,
  grid: Grid,
}

export function SchemaRenderer({ block, primary }: { block: Block; primary: string }) {
  const Cmp = registry[block.type]
  if (!Cmp) return <div className="unknown">未知组件: {block.type}</div>
  return <Cmp block={block} primary={primary} />
}
