import { create } from 'zustand'

export type Snack = { id: number; text: string; action?: { label: string; run: () => void }; sticky?: boolean }

type Dialog =
  | { kind: 'confirm'; title: string; text: string; ok: string; run: () => void }
  | { kind: 'prompt'; title: string; label: string; value: string; ok: string; run: (value: string) => void }
  | { kind: 'account' }
  | { kind: 'shortcuts' }

type UI = {
  drawer: boolean // the navigation: collapsed on desktop, hidden on phones
  selected: Set<string>
  cursor: string
  snack?: Snack
  dialog?: Dialog
  setDrawer: (v: boolean) => void
  select: (ids: Iterable<string>) => void
  toggle: (id: string) => void
  setCursor: (id: string) => void
  notify: (text: string, action?: Snack['action'], sticky?: boolean) => void
  dismiss: (id?: number) => void
  open: (d?: Dialog) => void
}

let nextSnack = 1

export const ui = create<UI>((set, get) => ({
  drawer: innerWidth > 1000,
  selected: new Set(),
  cursor: '',
  setDrawer: (drawer) => set({ drawer }),
  select: (ids) => set({ selected: new Set(ids) }),
  toggle: (id) => {
    const selected = new Set(get().selected)
    if (!selected.delete(id)) selected.add(id)
    set({ selected })
  },
  setCursor: (cursor) => set({ cursor }),
  notify: (text, action, sticky) => {
    const id = nextSnack++
    set({ snack: { id, text, action, sticky } })
    if (!sticky) setTimeout(() => get().dismiss(id), action ? 8000 : 5000)
  },
  dismiss: (id) => {
    if (id === undefined || get().snack?.id === id) set({ snack: undefined })
  },
  open: (dialog) => set({ dialog }),
}))
