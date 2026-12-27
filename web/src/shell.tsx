import { useEffect, useRef, useState } from 'react'
import type { Folder, Role, Thread } from './api'
import { api, errorText } from './api'
import { AccountTag, Avatar, Menu, MenuButton, accountHue } from './common'
import { openDraft } from './compose'
import { actions, labelsOf, reload, showError, unreadCount, useFolders, useMe } from './data'
import { t } from './i18n'
import { Icon, IconButton } from './icons'
import type { IconName } from './icons'
import { getRoute, go, href, useRoute } from './route'
import type { View } from './route'
import { ui } from './ui'

export async function logout() {
  const { redirect } = await api<{ redirect: string }>('POST', '/auth/logout')
  location.href = redirect
}

function SearchBox() {
  const route = useRoute()
  const [text, setText] = useState(route.q ?? '')
  const [panel, setPanel] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => setText(route.view === 'search' ? (route.q ?? '') : ''), [route.view, route.q])
  const search = (q: string) => {
    if (q.trim()) go({ view: 'search', q: q.trim(), account: getRoute().account })
    setPanel(false)
    input.current?.blur()
  }
  return (
    <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); search(text) }}>
      <button type="submit" className="icon-button" aria-label={t('検索', 'Search')}><Icon name="search" size={24} /></button>
      <input ref={input} id="search" value={text} placeholder={t('メールを検索', 'Search mail')} aria-label={t('メールを検索', 'Search mail')} autoComplete="off"
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && input.current?.blur()} />
      {text && <IconButton icon="close" size={24} label={t('検索をクリア', 'Clear search')} onClick={() => { setText(''); if (route.view === 'search') go({ view: 'inbox', account: route.account }) }} />}
      <span className="menu-anchor static">
        <IconButton icon="tune" size={24} label={t('検索オプションを表示', 'Show search options')} onClick={() => setPanel(true)} />
        {panel && <Menu onClose={() => setPanel(false)} align="right"><SearchPanel onSearch={search} /></Menu>}
      </span>
    </form>
  )
}

function SearchPanel({ onSearch }: { onSearch: (q: string) => void }) {
  const me = useMe().data
  const [f, setF] = useState({ from: '', to: '', subject: '', words: '', not: '', after: '', before: '', scope: '', attachment: false, unread: false })
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF({ ...f, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value })
  const quote = (s: string) => (/\s/.test(s) ? `"${s.replaceAll('"', '')}"` : s)
  const submit = () => {
    const parts = [
      f.from && `from:${quote(f.from)}`, f.to && `to:${quote(f.to)}`, f.subject && `subject:${quote(f.subject)}`, f.words,
      ...f.not.split(/\s+/).filter(Boolean).map((w) => `-${w}`),
      f.after && `after:${f.after}`, f.before && `before:${f.before}`, f.attachment && 'has:attachment', f.unread && 'is:unread', f.scope && `in:${f.scope}`,
    ]
    onSearch(parts.filter(Boolean).join(' '))
  }
  const route = useRoute()
  return (
    <div className="search-panel" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit() } }}>
      {(me?.accounts.length ?? 0) > 1 && (
        <label><span>{t('アドレス', 'Address')}</span>
          <select value={route.account ?? ''} onChange={(e) => go({ ...route, thread: undefined, page: 1, account: Number(e.target.value) || undefined })}>
            <option value="">{t('すべてのアドレス', 'All addresses')}</option>
            {me!.accounts.map((a) => <option key={a.id} value={a.id}>{a.address}</option>)}
          </select>
        </label>
      )}
      <label><span>{t('差出人', 'From')}</span><input value={f.from} onChange={set('from')} /></label>
      <label><span>{t('宛先', 'To')}</span><input value={f.to} onChange={set('to')} /></label>
      <label><span>{t('件名', 'Subject')}</span><input value={f.subject} onChange={set('subject')} /></label>
      <label><span>{t('含む', 'Has the words')}</span><input value={f.words} onChange={set('words')} /></label>
      <label><span>{t('含まない', "Doesn't have")}</span><input value={f.not} onChange={set('not')} /></label>
      <label><span>{t('期間', 'Date')}</span><input type="date" aria-label={t('開始日', 'After')} value={f.after} onChange={set('after')} /><span className="dash">–</span><input type="date" aria-label={t('終了日', 'Before')} value={f.before} onChange={set('before')} /></label>
      <label><span>{t('検索対象', 'Search')}</span>
        <select value={f.scope} onChange={set('scope')}>
          <option value="">{t('すべてのメール', 'All mail')}</option>
          <option value="inbox">{t('受信トレイ', 'Inbox')}</option>
          <option value="sent">{t('送信済み', 'Sent')}</option>
          <option value="spam">{t('迷惑メール', 'Spam')}</option>
          <option value="trash">{t('ゴミ箱', 'Trash')}</option>
          <option value="anywhere">{t('すべて（迷惑メール、ゴミ箱を含む）', 'Everything, including Spam and Trash')}</option>
        </select>
      </label>
      <div className="checks">
        <label><input type="checkbox" checked={f.attachment} onChange={set('attachment')} />{t('添付ファイルあり', 'Has attachment')}</label>
        <label><input type="checkbox" checked={f.unread} onChange={set('unread')} />{t('未読', 'Unread')}</label>
      </div>
      <div className="buttons"><button type="button" className="primary" onClick={submit}>{t('検索', 'Search')}</button></div>
    </div>
  )
}

export function TopBar() {
  const me = useMe().data!
  const { drawer, setDrawer, open } = ui()
  const [menu, setMenu] = useState(false)
  const folders = useFolders().data
  const route = useRoute()
  return (
    <header className="top">
      <div className="brand">
        <IconButton icon="menu" size={24} label={t('メインメニュー', 'Main menu')} onClick={() => setDrawer(!drawer)} />
        <a href="#inbox"><img src="/favicon.svg" alt="" width="32" height="32" /><span>{me.app}</span></a>
      </div>
      <SearchBox />
      <div className="top-right">
        <IconButton className="wide-only" icon="keyboard" size={24} label={t('キーボード ショートカット', 'Keyboard shortcuts')} onClick={() => open({ kind: 'shortcuts' })} />
        <IconButton icon="settings" size={24} label={t('設定', 'Settings')} onClick={() => go({ view: 'settings' })} />
        <span className="menu-anchor">
          <button type="button" className="avatar-button" aria-label={t('アカウント', 'Account')} onClick={() => setMenu(true)}><Avatar who={me.user} size={32} /></button>
          {menu && (
            <Menu align="right" onClose={() => setMenu(false)}>
              <div className="account-menu">
                <Avatar who={me.user} size={64} />
                <b>{me.user.name}</b>
                <small>{me.user.email}</small>
                <div className="account-list">
                  {me.accounts.map((a) => {
                    const n = unreadCount(folders, 'inbox', a.id)
                    return (
                      <button key={a.id} type="button" onClick={() => { setMenu(false); go({ view: 'inbox', account: a.id }) }} className={route.account === a.id ? 'current' : ''}>
                        <span className={`dot ${accountHue(me.accounts, a.id)}`} /><span className="grow">{a.address}</span>{n > 0 && <b>{n}</b>}
                      </button>
                    )
                  })}
                  <button type="button" onClick={() => { setMenu(false); open({ kind: 'account' }) }}><Icon name="add" /><span className="grow">{t('メールアドレスを追加', 'Add a mail address')}</span></button>
                </div>
                <button type="button" className="outline" onClick={() => logout().catch(showError)}><Icon name="logout" />{t('ログアウト', 'Sign out')}</button>
              </div>
            </Menu>
          )}
        </span>
      </div>
    </header>
  )
}

const mainItems: { view: View; role?: Role; icon: IconName; label: string }[] = [
  { view: 'inbox', role: 'inbox', icon: 'inbox', label: t('受信トレイ', 'Inbox') },
  { view: 'starred', icon: 'star', label: t('スター付き', 'Starred') },
  { view: 'sent', icon: 'send', label: t('送信済み', 'Sent') },
  { view: 'drafts', role: 'drafts', icon: 'draft', label: t('下書き', 'Drafts') },
]
const moreItems: typeof mainItems = [
  { view: 'archive', icon: 'archive', label: t('アーカイブ', 'Archive') },
  { view: 'all', icon: 'stacked_email', label: t('すべてのメール', 'All mail') },
  { view: 'spam', role: 'spam', icon: 'report', label: t('迷惑メール', 'Spam') },
  { view: 'trash', icon: 'delete', label: t('ゴミ箱', 'Trash') },
]
export const viewNames = Object.fromEntries([...mainItems, ...moreItems].map((i) => [i.view, i.label])) as Record<string, string>

let dragged: Thread[] = []
export const setDragged = (list: Thread[]) => { dragged = list }

function dropTarget(run: (list: Thread[]) => void, accepts: (list: Thread[]) => boolean = () => true) {
  return {
    onDragOver: (e: React.DragEvent) => {
      if (dragged.length && accepts(dragged)) {
        e.preventDefault()
        e.currentTarget.classList.add('drop')
      }
    },
    onDragLeave: (e: React.DragEvent) => e.currentTarget.classList.remove('drop'),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      e.currentTarget.classList.remove('drop')
      run(dragged)
      ui.getState().select([])
    },
  }
}

const drops: Partial<Record<View, (l: Thread[]) => void>> = { inbox: actions.inbox, archive: actions.archive, spam: actions.spam, trash: actions.trash }

export function promptFolder(account: number, f?: Folder) {
  ui.getState().open({
    kind: 'prompt', title: f ? t('ラベル名を変更', 'Rename label') : t('新しいラベル', 'New label'), label: t('ラベル名（「/」で階層にできます）', 'Label name (use “/” to nest)'),
    value: f?.label ?? '', ok: f ? t('保存', 'Save') : t('作成', 'Create'),
    run: async (label) => {
      try {
        await api(f ? 'PATCH' : 'POST', `/api/a/${account}/folders`, { name: f?.name, label })
        const r = getRoute()
        if (f && r.view === 'label' && r.label === f.name) go({ view: 'inbox' })
      } catch (e) {
        showError(e)
      }
      reload()
    },
  })
}

export function confirmDeleteFolder(account: number, f: Folder) {
  ui.getState().open({
    kind: 'confirm', title: t('ラベルを削除', 'Delete label'), ok: t('削除', 'Delete'),
    text: t(`「${f.label}」を削除しますか？ 中のメールはゴミ箱に移動します。`, `Delete “${f.label}”? Its messages move to Trash.`),
    run: async () => {
      try {
        await api('DELETE', `/api/a/${account}/folders?${new URLSearchParams({ name: f.name })}`)
        const r = getRoute()
        if (r.view === 'label' && r.label === f.name) go({ view: 'inbox' })
      } catch (e) {
        showError(e)
      }
      reload()
    },
  })
}

export function Sidebar() {
  const me = useMe().data!
  const route = useRoute()
  const { drawer, setDrawer } = ui()
  const folders = useFolders().data
  const [more, setMore] = useState(() => moreItems.some((i) => i.view === route.view))
  const closeOnPhone = () => { if (innerWidth <= 700) setDrawer(false) }

  const item = (i: (typeof mainItems)[number]) => {
    const n = i.role ? unreadCount(folders, i.role, route.account) : 0
    const active = route.view === i.view
    const run = drops[i.view]
    return (
      <a key={i.view} href={href({ view: i.view, account: route.account })} className={`nav ${active ? 'active' : ''} ${n && i.role === 'inbox' ? 'bold' : ''}`} title={i.label} onClick={closeOnPhone} {...(run ? dropTarget(run) : {})}>
        <Icon name={active && i.view === 'inbox' ? 'inbox_fill' : i.icon} /><span>{i.label}</span>{n > 0 && <small>{n.toLocaleString()}</small>}
      </a>
    )
  }
  const shown = me.accounts.filter((a) => !route.account || a.id === route.account)
  return (
    <>
      <nav className={`side ${drawer ? 'open' : ''}`} aria-label={t('メインメニュー', 'Main menu')}>
        <button type="button" className="compose-button" onClick={() => { openDraft({ account: route.account }); closeOnPhone() }}><Icon name="edit" size={24} /><span>{t('作成', 'Compose')}</span></button>
        <div className="side-scroll">
          {mainItems.map(item)}
          <button type="button" className="nav" onClick={() => setMore(!more)} title={more ? t('一部を表示', 'Less') : t('もっと見る', 'More')}>
            <Icon name={more ? 'expand_less' : 'expand_more'} /><span>{more ? t('一部を表示', 'Less') : t('もっと見る', 'More')}</span>
          </button>
          {more && moreItems.map(item)}
          <div className="side-labels">
            {shown.map((a) => {
              const list = labelsOf(folders?.folders[a.id])
              return (
                <section key={a.id}>
                  <h3>
                    <span className="grow" title={a.address}>{me.accounts.length > 1 ? a.address : t('ラベル', 'Labels')}</span>
                    <IconButton icon="add" label={t('新しいラベルを作成', 'Create new label')} onClick={() => promptFolder(a.id)} />
                  </h3>
                  {list.map((f) => {
                    const depth = f.label.split('/').length - 1
                    return (
                      <div key={f.name} className={`nav label ${route.view === 'label' && route.label === f.name && route.account === a.id ? 'active' : ''} ${f.unread ? 'bold' : ''}`}
                        {...(f.selectable ? dropTarget((l) => actions.label(l, f), (l) => l.every((x) => x.account === a.id)) : {})}>
                        <a href={f.selectable ? href({ view: 'label', account: a.id, label: f.name }) : undefined} style={{ paddingLeft: 26 + depth * 14 }} title={f.label} onClick={closeOnPhone}>
                          <span className={accountHue(me.accounts, a.id) + ' ink'}><Icon name="label_fill" /></span><span>{f.label.split('/').at(-1)}</span>{f.unread > 0 && <small>{f.unread}</small>}
                        </a>
                        <MenuButton icon="more_vert" label={t('ラベルのメニュー', 'Label menu')} align="right" items={() => [
                          { label: t('名前を変更', 'Rename'), icon: 'edit', run: () => promptFolder(a.id, f) },
                          { label: t('削除', 'Delete'), icon: 'delete', run: () => confirmDeleteFolder(a.id, f) },
                        ]} />
                      </div>
                    )
                  })}
                </section>
              )
            })}
          </div>
        </div>
      </nav>
      <div className="scrim" onClick={() => setDrawer(false)} />
    </>
  )
}

/** The address filter above the list. */
export function AddressTabs() {
  const me = useMe().data!
  const route = useRoute()
  const folders = useFolders().data
  if (me.accounts.length < 2) return null
  const tab = (id: number | undefined, title: string) => {
    const n = route.view === 'inbox' ? unreadCount(folders, 'inbox', id) : 0
    const active = route.account === id
    // A label belongs to one address, so leaving that address leads back to the inbox.
    const target = route.view === 'label' ? { view: 'inbox' as const, account: id } : { ...route, account: id, page: 1, thread: undefined }
    return (
      <a key={id ?? 0} role="tab" aria-selected={active} className={`tab ${active ? 'active' : ''} ${id ? accountHue(me.accounts, id) : ''}`} href={href(target)} title={title}>
        <Icon name={id ? 'mail' : 'inbox'} /><span>{title}</span>{n > 0 && <small className="tag">{t(`未読 ${n}`, `${n} unread`)}</small>}
      </a>
    )
  }
  return (
    <div className="tabs" role="tablist" aria-label={t('メールアドレスで絞り込む', 'Filter by address')}>
      {tab(undefined, t('すべてのアドレス', 'All addresses'))}
      {me.accounts.map((a) => tab(a.id, a.address))}
    </div>
  )
}

export function AccountErrors({ errors }: { errors: { account: number; error: string }[] | undefined }) {
  if (!errors?.length) return null
  return (
    <>
      {errors.map((e) => (
        <div key={e.account} className="banner">
          <Icon name="warning" /><AccountTag id={e.account} /><span className="grow">{errorText(e.error)}</span>
          {e.error === 'mail_auth' && <button type="button" className="text" onClick={() => go({ view: 'settings', label: 'accounts' })}>{t('パスワードを更新', 'Update password')}</button>}
        </div>
      ))}
    </>
  )
}
