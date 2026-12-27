import { useSyncExternalStore } from 'react'

export const views = ['inbox', 'starred', 'sent', 'drafts', 'archive', 'all', 'spam', 'trash', 'label', 'search', 'settings'] as const
export type View = (typeof views)[number]

export type Route = {
  view: View
  account?: number // address filter; undefined shows every address
  label?: string // folder name for the label view, or the settings tab
  q?: string
  page: number
  thread?: string
}

function parse(hash: string): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?')
  const p = new URLSearchParams(query)
  const view = (views as readonly string[]).includes(path) ? (path as View) : 'inbox'
  return {
    view,
    account: Number(p.get('address')) || undefined,
    label: p.get('label') ?? undefined,
    q: p.get('q') ?? undefined,
    page: Math.max(1, Number(p.get('page')) || 1),
    thread: p.get('id') ?? undefined,
  }
}

export function href(r: Partial<Route> & { view: View }) {
  const p = new URLSearchParams()
  if (r.account) p.set('address', String(r.account))
  if (r.label) p.set('label', r.label)
  if (r.q !== undefined) p.set('q', r.q)
  if (r.page && r.page > 1) p.set('page', String(r.page))
  if (r.thread) p.set('id', r.thread)
  const query = p.toString()
  return `#${r.view}${query ? `?${query}` : ''}`
}

let current = parse(location.hash)
let last = location.hash
const read = () => {
  if (location.hash !== last) {
    last = location.hash
    current = parse(last)
  }
  return current
}

export const getRoute = read
export const useRoute = () =>
  useSyncExternalStore((cb) => {
    addEventListener('hashchange', cb)
    return () => removeEventListener('hashchange', cb)
  }, read)

export function go(r: Partial<Route> & { view: View }, replace = false) {
  const h = href(r)
  if (h === location.hash) return
  if (replace) location.replace(h)
  else location.hash = h
}

/** "account:folder:uid" from the server. The folder may contain colons. */
export function parseThreadID(id: string) {
  const a = id.indexOf(':')
  const b = id.lastIndexOf(':')
  return { account: Number(id.slice(0, a)), folder: id.slice(a + 1, b), uid: Number(id.slice(b + 1)) }
}
