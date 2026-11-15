export interface Block {
  type: string
  props?: Record<string, any>
  style?: Record<string, any>
  children?: Block[]
}

export interface Layout {
  pageId: string
  theme?: { primary?: string }
  blocks: Block[]
}
