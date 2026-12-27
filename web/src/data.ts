import { QueryClient, keepPreviousData, useQuery } from '@tanstack/react-query'
import { ApiError, api } from './api'
import type { Address, Folder, FolderList, Me, Message, Moved, Ref, Role, Settings, Thread, ThreadPage } from './api'
import { t } from './i18n'
import { parseThreadID } from './route'
import type { Route } from './route'
import { ui } from './ui'

export const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
      staleTime: 5000,
    },
  },
})

export const defaults: Settings = { theme: 'system', density: 'default', images: 'ask', pageSize: 50, undoSeconds: 5, replyAll: false }

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/api/me'), staleTime: Infinity })
export const getMe = () => client.getQueryData<Me>(['me'])
export const useSettings = (): Settings => ({ ...defaults, ...useMe().data?.settings })
export const getSettings = (): Settings => ({ ...defaults, ...getMe()?.settings })

export function saveSettings(patch: Partial<Settings>) {
  const settings = { ...getSettings(), ...patch }
  client.setQueryData<Me>(['me'], (me) => me && { ...me, settings })
  api('PUT', '/api/settings', settings).catch(showError)
}

export const useFolders = () =>
  useQuery({ queryKey: ['folders'], queryFn: () => api<FolderList>('GET', '/api/folders'), refetchInterval: 60_000 })

export function folderRole(ref: { account: number; folder: string }): Role {
  const list = client.getQueryData<FolderList>(['folders'])?.folders[ref.account]
  return list?.find((f) => f.name === ref.folder)?.role ?? (ref.folder === 'INBOX' ? 'inbox' : '')
}

export function unreadCount(data: FolderList | undefined, role: Role, account?: number) {
  let n = 0
  for (const [id, list] of Object.entries(data?.folders ?? {})) {
    if (account && Number(id) !== account) continue
    for (const f of list) if (f.role === role) n += role === 'drafts' ? f.total : f.unread
  }
  return n
}

export const labelsOf = (list: Folder[] | undefined) => (list ?? []).filter((f) => !f.role)

function listURL(r: Route, pageSize: number, refresh: boolean) {
  const p = new URLSearchParams({ offset: String((r.page - 1) * pageSize), limit: String(pageSize) })
  if (r.account) p.set('account', String(r.account))
  if (r.view === 'search') p.set('q', r.q ?? '')
  else if (r.view === 'starred') p.set('q', 'is:starred')
  else if (r.view === 'all') p.set('q', '')
  else p.set('folder', r.view === 'label' ? (r.label ?? '') : r.view)
  if (refresh) p.set('refresh', '1')
  return `/api/threads?${p}`
}

const listKey = (r: Route, size: number) => ['threads', r.view, r.account ?? 0, r.label ?? '', r.q ?? '', r.page, size]

export function useThreads(r: Route) {
  const size = useSettings().pageSize
  return useQuery({
    queryKey: listKey(r, size),
    queryFn: () => api<ThreadPage>('GET', listURL(r, size, false)),
    enabled: r.view !== 'settings',
    placeholderData: (prev, q) => (q && q.queryKey[1] === r.view && q.queryKey[3] === (r.label ?? '') && q.queryKey[4] === (r.q ?? '') ? keepPreviousData(prev) : undefined),
    refetchInterval: (q) => (q.state.data?.loading ? 3000 : 30_000),
  })
}

export async function refresh(r: Route) {
  const size = getSettings().pageSize
  await Promise.all([
    client.fetchQuery({ queryKey: listKey(r, size), queryFn: () => api<ThreadPage>('GET', listURL(r, size, true)), staleTime: 0 }).catch(showError),
    client.invalidateQueries({ queryKey: ['folders'] }),
  ])
}

export const useConversation = (id: string) =>
  useQuery({
    queryKey: ['conversation', id],
    queryFn: () => {
      const r = parseThreadID(id)
      return api<Message[]>('GET', `/api/a/${r.account}/conversation?${new URLSearchParams({ folder: r.folder, uid: String(r.uid) })}`)
    },
    refetchInterval: 60_000,
  })

export const searchContacts = (q: string) => api<Address[]>('GET', `/api/contacts?${new URLSearchParams({ q })}`)

export function showError(e: unknown) {
  if (e instanceof ApiError && e.status === 401) {
    client.invalidateQueries({ queryKey: ['me'] })
    return
  }
  ui.getState().notify(e instanceof Error ? e.message : String(e))
}

export const reload = () => {
  client.invalidateQueries({ queryKey: ['threads'] })
  client.invalidateQueries({ queryKey: ['folders'] })
}

const same = (a: Ref, b: Ref) => a.account === b.account && a.folder === b.folder && a.uid === b.uid

function patchLists(fn: (list: Thread[]) => Thread[]) {
  client.setQueriesData<ThreadPage>({ queryKey: ['threads'] }, (p) => {
    if (!p) return p
    const threads = fn(p.threads)
    return { ...p, threads, total: p.total - (p.threads.length - threads.length) }
  })
}

function patchMessages(refs: Ref[], patch: Partial<Message>) {
  for (const [key, list] of client.getQueriesData<Message[]>({ queryKey: ['conversation'] })) {
    const { account } = parseThreadID(key[1] as string)
    if (list) client.setQueryData(key, list.map((m) => (refs.some((r) => same(r, { account, folder: m.folder, uid: m.uid })) ? { ...m, ...patch } : m)))
  }
}

/** Marks messages. whole says the refs cover the complete conversation. */
export async function setFlag(refs: Ref[], flag: 'seen' | 'flagged', on: boolean, whole = true) {
  if (!refs.length) return
  await client.cancelQueries({ queryKey: ['threads'] })
  const patch = flag === 'seen' ? { unread: !on } : { starred: on }
  if (whole || on !== (flag === 'seen'))
    patchLists((list) => list.map((th) => (th.refs.some((r) => refs.some((x) => same(r, x))) ? { ...th, ...patch } : th)))
  patchMessages(refs, patch)
  try {
    await api('POST', '/api/flag', { refs, flag, on })
    client.invalidateQueries({ queryKey: ['folders'] })
    if (!whole) client.invalidateQueries({ queryKey: ['threads'] })
  } catch (e) {
    showError(e)
    reload()
  }
}

export const toggleStar = (th: Thread) =>
  setFlag(th.starred ? th.refs : th.refs.slice(-1), 'flagged', !th.starred)

/** Moves messages and offers to undo it. */
export async function move(refs: Ref[], to: string, message: string) {
  if (!refs.length) return
  await client.cancelQueries({ queryKey: ['threads'] })
  patchLists((list) => list.filter((th) => !th.refs.some((r) => refs.some((x) => same(r, x)))))
  try {
    const moved = await api<Moved[]>('POST', '/api/move', { refs, to })
    const complete = moved.length > 0 && moved.every((m) => m.refs.length)
    ui.getState().notify(message, complete ? {
      label: t('元に戻す', 'Undo'),
      run: async () => {
        try {
          for (const m of moved) await api('POST', '/api/move', { refs: m.refs, to: m.from })
          ui.getState().notify(t('操作を元に戻しました。', 'Action undone.'))
        } catch (e) {
          showError(e)
        }
        reload()
      },
    } : undefined)
  } catch (e) {
    showError(e)
  }
  client.removeQueries({ queryKey: ['conversation'], type: 'inactive' })
  reload()
}

const countText = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('#', String(n)))
const refsIn = (list: Thread[], keep: (role: Role) => boolean) => list.flatMap((th) => th.refs.filter((r) => keep(folderRole(r))))

export const actions = {
  archive: (list: Thread[]) =>
    move(refsIn(list, (r) => r === 'inbox'), 'archive', countText(list.length, t('スレッドをアーカイブしました。', 'Conversation archived.'), t('# 件のスレッドをアーカイブしました。', '# conversations archived.'))),
  trash: (list: Thread[]) =>
    move(refsIn(list, (r) => r !== 'trash'), 'trash', countText(list.length, t('スレッドをゴミ箱に移動しました。', 'Conversation moved to Trash.'), t('# 件のスレッドをゴミ箱に移動しました。', '# conversations moved to Trash.'))),
  spam: (list: Thread[]) =>
    move(refsIn(list, (r) => r !== 'sent' && r !== 'drafts' && r !== 'spam'), 'spam', t('迷惑メールに移動しました。', 'Moved to Spam.')),
  inbox: (list: Thread[]) =>
    move(refsIn(list, (r) => r !== 'sent' && r !== 'drafts' && r !== 'inbox'), 'inbox', t('受信トレイに移動しました。', 'Moved to Inbox.')),
  label: (list: Thread[], f: Folder) =>
    move(refsIn(list, (r) => r !== 'sent' && r !== 'drafts'), f.name, t(`「${f.label}」に移動しました。`, `Moved to “${f.label}”.`)),
  async destroy(list: Thread[]) {
    const refs = refsIn(list, (r) => r === 'trash' || r === 'spam' || r === 'drafts')
    if (!refs.length) return
    patchLists((l) => l.filter((th) => !list.some((x) => x.id === th.id)))
    try {
      await api('POST', '/api/delete', { refs })
      ui.getState().notify(t('完全に削除しました。', 'Deleted forever.'))
    } catch (e) {
      showError(e)
    }
    reload()
  },
  read: (list: Thread[], on: boolean) => setFlag(on ? list.flatMap((th) => th.refs) : list.flatMap((th) => th.refs.slice(-1)), 'seen', on),
}
