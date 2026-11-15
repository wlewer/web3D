import { create } from 'zustand'
import type { Layout } from './types'

interface State {
  layout: Layout | null
  setLayout: (l: Layout) => void
}

export const useStore = create<State>((set) => ({
  layout: null,
  setLayout: (l) => set({ layout: l }),
}))
