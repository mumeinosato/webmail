import '@fontsource-variable/roboto'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import type { Message, ThreadPage } from './api'
import { ApiError, api } from './api'
import { Snackbar, Spinner } from './common'
import { openDraft } from './compose'
import { ComposeWindows } from './composer'
import { actions, client, toggleStar, unreadCount, useFolders, useMe, useSettings } from './data'
import { t } from './i18n'
import { Icon } from './icons'
import { MailList, isTrashLike, openThread, confirmDestroy } from './list'
import { getRoute, go, useRoute } from './route'
import { AccountForm, Dialogs, SettingsView } from './settings'
import { Sidebar, TopBar, logout, viewNames } from './shell'
import './styles.css'
import { ThreadView, replyToOpen } from './thread'
import { ui } from './ui'

const loginErrors: Record<string, string> = {
  expired: t('ログインの有効期限が切れました。もう一度お試しください。', 'The login expired. Please try again.'),
  denied: t('ログインが拒否されました。', 'The login was refused.'),
  notallowed: t('このユーザーは利用を許可されていません。', 'This user is not allowed to use this site.'),
  provider: t('ログインサーバーに接続できませんでした。', 'The login server could not be reached.'),
}

function Login() {
  const { data } = useQuery({ queryKey: ['info'], queryFn: () => api<{ app: string; provider: string }>('GET', '/api/info') })
  const error = new URLSearchParams(location.search).get('login_error')
  return (
    <main className="center">
      <div className="panel">
        <img src="/favicon.svg" alt="" width="48" height="48" />
        <h1>{data?.app}</h1>
        {error && <p className="error" role="alert">{loginErrors[error] ?? loginErrors.provider}</p>}
        <a className="primary" href={`/auth/login?return=${encodeURIComponent('/' + location.hash)}`}>{t(`${data?.provider ?? ''} でログイン`, `Sign in with ${data?.provider ?? ''}`)}</a>
      </div>
    </main>
  )
}

function Welcome() {
  return (
    <main className="center">
      <div className="panel left">
        <h1>{t('メールアドレスを登録', 'Add your mail address')}</h1>
        <p>{t('アドレスはあとからいくつでも追加できます。受信トレイにはすべてのアドレスのメールがまとめて表示されます。', 'You can add more later. The inbox shows the mail of all your addresses together.')}</p>
        <AccountForm onDone={() => {}} />
        <button type="button" className="text" onClick={() => logout()}>{t('ログアウト', 'Sign out')}</button>
      </div>
    </main>
  )
}

let prefix = 0

function onKey(e: KeyboardEvent) {
  const el = e.target as HTMLElement
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || el.closest?.('input, textarea, select, [contenteditable], dialog, .menu')) return
  const route = getRoute()
  const s = ui.getState()
  const page = client.getQueriesData<ThreadPage>({ queryKey: ['threads', route.view, route.account ?? 0, route.label ?? '', route.q ?? '', route.page] })[0]?.[1]
  const list = page?.threads ?? []
  const current = route.thread ?? s.cursor
  const index = list.findIndex((x) => x.id === current)
  const chosen = route.thread ? list.filter((x) => x.id === route.thread) : s.selected.size ? list.filter((x) => s.selected.has(x.id)) : index >= 0 ? [list[index]] : []
  const done = () => { if (route.thread) go({ ...route, thread: undefined }); else s.select([]) }
  const act = (fn: (l: typeof chosen) => unknown) => {
    if (!chosen.length) return
    if (!route.thread) s.setCursor((list[index + 1] ?? list[index - 1])?.id ?? '')
    fn(chosen)
    done()
  }
  const step = (d: number) => {
    const next = list[index < 0 ? 0 : index + d]
    if (!next) return
    s.setCursor(next.id)
    if (route.thread) go({ ...route, thread: next.id }, true)
  }
  const jump = (view: 'inbox' | 'starred' | 'sent' | 'drafts' | 'all') => go({ view, account: route.account })
  const conversation = () => client.getQueryData<Message[]>(['conversation', route.thread])

  if (Date.now() - prefix < 1500) {
    prefix = 0
    const views = { i: 'inbox', s: 'starred', t: 'sent', d: 'drafts', a: 'all' } as const
    if (e.key in views) jump(views[e.key as keyof typeof views])
    return
  }
  const keys: Record<string, () => void> = {
    g: () => { prefix = Date.now() },
    c: () => openDraft({ account: route.account }),
    '/': () => document.getElementById('search')?.focus(),
    '?': () => s.open({ kind: 'shortcuts' }),
    j: () => step(1),
    k: () => step(-1),
    o: () => { if (!route.thread && index >= 0) openThread(list[index], route) },
    u: () => { if (route.thread) go({ ...route, thread: undefined }) },
    x: () => { if (!route.thread && index >= 0) s.toggle(list[index].id) },
    s: () => chosen.forEach((x) => toggleStar(x)),
    e: () => { if (['inbox', 'starred', 'label', 'all', 'search'].includes(route.view)) act(actions.archive) },
    '#': () => { if (isTrashLike(route)) { if (chosen.length) confirmDestroy(chosen, done) } else act(actions.trash) },
    '!': () => { if (!isTrashLike(route) && route.view !== 'sent' && route.view !== 'drafts') act(actions.spam) },
    I: () => actions.read(chosen, true),
    U: () => act((l) => actions.read(l, false)),
    r: () => { if (route.thread) replyToOpen(conversation(), route.thread, 'reply') },
    a: () => { if (route.thread) replyToOpen(conversation(), route.thread, 'all') },
    f: () => { if (route.thread) replyToOpen(conversation(), route.thread, 'forward') },
  }
  if (e.key === 'Enter' && el === document.body) keys.Enter = keys.o
  const run = keys[e.key]
  if (run) {
    e.preventDefault()
    run()
  }
}

function Mail() {
  const me = useMe().data!
  const route = useRoute()
  const folders = useFolders().data
  const drawer = ui((s) => s.drawer)
  useEffect(() => {
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])
  const unread = unreadCount(folders, 'inbox')
  useEffect(() => {
    const name = viewNames[route.view] ?? (route.view === 'settings' ? t('設定', 'Settings') : route.view === 'search' ? t('検索結果', 'Search results') : (route.label ?? ''))
    document.title = `${unread ? `(${unread}) ` : ''}${name} - ${me.app}`
  }, [unread, route, me.app])
  return (
    <div className={`app ${drawer ? 'drawer-open' : ''} ${route.thread ? 'reading' : ''}`}>
      <TopBar />
      <Sidebar />
      <main className="main">{route.view === 'settings' ? <SettingsView /> : route.thread ? <ThreadView key={route.thread} id={route.thread} /> : <MailList />}</main>
      <button type="button" className="fab" aria-label={t('作成', 'Compose')} onClick={() => openDraft({ account: route.account })}><Icon name="edit" size={24} /></button>
      <ComposeWindows />
    </div>
  )
}

function App() {
  const { data: me, error, refetch } = useMe()
  const { theme, density } = useSettings()
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.dataset.density = density
  }, [theme, density])
  if (error instanceof ApiError && error.status === 401) return <Login />
  if (error && !me) return <main className="center"><div className="panel"><p>{error.message}</p><button type="button" className="primary" onClick={() => refetch()}>{t('再試行', 'Retry')}</button></div></main>
  if (!me) return <Spinner />
  return (
    <>
      {me.accounts.length ? <Mail /> : <Welcome />}
      <Dialogs />
      <Snackbar />
    </>
  )
}

createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><App /></QueryClientProvider>)
