import { useEffect, useMemo, useRef, useState } from 'react'
import type { Attachment, Folder, Thread } from './api'
import { partURL } from './api'
import { AccountTag, Checkbox, Menu, MenuButton, Spinner } from './common'
import type { Item } from './common'
import { editDraft, own } from './compose'
import { actions, labelsOf, refresh, reload, showError, toggleStar, useFolders, useMe, useSettings, useThreads } from './data'
import { api } from './api'
import { listDate, t } from './i18n'
import { Icon, IconButton } from './icons'
import type { IconName } from './icons'
import { go, useRoute } from './route'
import type { Route } from './route'
import { AccountErrors, AddressTabs, setDragged } from './shell'
import { ui } from './ui'

export const isTrashLike = (r: Route) => r.view === 'trash' || r.view === 'spam'

export function moveItems(list: Thread[], folders: Folder[], done?: () => void): Item[] {
  const labels = folders.filter((f) => f.selectable && !list.every((th) => th.folders.length === 1 && th.folders[0] === f.name))
  const run = (fn: () => void) => () => { fn(); done?.() }
  return [
    { heading: t('移動先:', 'Move to:') },
    ...labels.map((f): Item => ({ label: f.label, icon: 'label', run: run(() => actions.label(list, f)) })),
    ...(labels.length ? ['line' as const] : []),
    { label: t('受信トレイ', 'Inbox'), icon: 'inbox', run: run(() => actions.inbox(list)) },
    { label: t('アーカイブ', 'Archive'), icon: 'archive', run: run(() => actions.archive(list)) },
    { label: t('迷惑メール', 'Spam'), icon: 'report', run: run(() => actions.spam(list)) },
    { label: t('ゴミ箱', 'Trash'), icon: 'delete', run: run(() => actions.trash(list)) },
  ]
}

/** Labels belong to one address, so they are offered only when all threads share it. */
export function useMoveFolders(list: Thread[]) {
  const folders = useFolders().data
  const id = list[0]?.account
  return id && list.every((x) => x.account === id) ? labelsOf(folders?.folders[id]) : []
}

export function confirmDestroy(list: Thread[], done?: () => void) {
  ui.getState().open({
    kind: 'confirm', title: t('完全に削除', 'Delete forever'), ok: t('削除', 'Delete'),
    text: t(`${list.length} 件のスレッドを完全に削除しますか？ この操作は取り消せません。`, `Delete ${list.length} conversation(s) forever? This cannot be undone.`),
    run: () => { actions.destroy(list); done?.() },
  })
}

/** The buttons for the chosen conversations, shared by the list and the open conversation. */
export function ThreadActions({ list, done }: { list: Thread[]; done: () => void }) {
  const route = useRoute()
  const folders = useMoveFolders(list)
  const act = (fn: (l: Thread[]) => unknown) => () => { fn(list); done() }
  const unread = list.some((x) => x.unread)
  return (
    <>
      <span className="group">
        {isTrashLike(route) ? (
          <>
            {route.view === 'spam'
              ? <button type="button" className="text" onClick={act(actions.inbox)}>{t('迷惑メールではない', 'Not spam')}</button>
              : <IconButton icon="inbox" label={t('受信トレイに移動', 'Move to Inbox')} onClick={act(actions.inbox)} />}
            <IconButton icon="delete_forever" label={t('完全に削除', 'Delete forever')} onClick={() => confirmDestroy(list, done)} />
          </>
        ) : (
          <>
            {route.view === 'archive'
              ? <IconButton icon="unarchive" label={t('受信トレイに移動', 'Move to Inbox')} onClick={act(actions.inbox)} />
              : <IconButton icon="archive" label={t('アーカイブ', 'Archive')} onClick={act(actions.archive)} disabled={route.view === 'sent' || route.view === 'drafts'} />}
            <IconButton icon="report" label={t('迷惑メールを報告', 'Report spam')} onClick={act(actions.spam)} disabled={route.view === 'sent' || route.view === 'drafts'} />
            <IconButton icon="delete" label={t('削除', 'Delete')} onClick={act(actions.trash)} />
          </>
        )}
      </span>
      <span className="group">
        <IconButton icon={unread ? 'drafts' : 'unread'} label={unread ? t('既読にする', 'Mark as read') : t('未読にする', 'Mark as unread')} onClick={act((l) => actions.read(l, unread))} />
        <MenuButton icon="move" label={t('移動', 'Move to')} items={() => moveItems(list, folders, done)} />
      </span>
    </>
  )
}

const shortName = (name: string) => (/^[\x20-\x7e]+$/.test(name) ? name.split(' ')[0] : name)

function Names({ th, route }: { th: Thread; route: Route }) {
  if (route.view === 'sent' && th.recipients.length)
    return <span className="names">{t('宛先: ', 'To: ')}{th.recipients.map((a) => a.name || a.email.split('@')[0]).join(', ')}{th.count > 1 && <small> {th.count}</small>}</span>
  const people = th.participants
  const many = people.length > 1
  const label = (p: (typeof people)[number]) => (own(p.email) ? t('自分', 'me') : many ? shortName(p.name || p.email.split('@')[0]) : p.name || p.email || t('（差出人なし）', '(no sender)'))
  const shown = people.length > 3 ? [people[0], null, ...people.slice(-2)] : people
  return (
    <span className="names">
      {shown.map((p, i) => (p ? (
        <span key={i}>{i > 0 && shown[i - 1] && ', '}{p.draft ? <span className="draft">{t('下書き', 'Draft')}</span> : <span className={p.unread ? 'strong' : ''}>{label(p)}</span>}</span>
      ) : <span key={i}> .. </span>))}
      {th.count > 1 && <small> {th.count}</small>}
    </span>
  )
}

export function fileIcon(type: string): { icon: IconName; color: string } {
  if (type === 'application/pdf') return { icon: 'pdf', color: '#d93025' }
  if (type.startsWith('image/')) return { icon: 'image', color: '#d93025' }
  return { icon: 'docs', color: '#1a73e8' }
}

function Chips({ account, list }: { account: number; list: Attachment[] }) {
  return (
    <span className="chips">
      {list.slice(0, 3).map((a) => {
        const f = fileIcon(a.type)
        return (
          <a key={`${a.uid}-${a.part}`} href={partURL(account, a)} target="_blank" rel="noopener noreferrer" title={a.name} onClick={(e) => e.stopPropagation()}>
            <span style={{ color: f.color }}><Icon name={f.icon} size={16} /></span><span>{a.name}</span>
          </a>
        )
      })}
      {list.length > 3 && <span className="more">+{list.length - 3}</span>}
    </span>
  )
}

export function openThread(th: Thread, route: Route) {
  if (th.draft && (route.view === 'drafts' || th.count === 1)) editDraft(th.draft)
  else go({ ...route, thread: th.id })
}

function Row({ th, route, list, onMenu }: { th: Thread; route: Route; list: Thread[]; onMenu: (th: Thread, x: number, y: number) => void }) {
  const selected = ui((s) => s.selected.has(th.id))
  const cursor = ui((s) => s.cursor === th.id)
  const density = useSettings().density
  const ref = useRef<HTMLDivElement>(null)
  const me = useMe().data!
  useEffect(() => { if (cursor) ref.current?.scrollIntoView({ block: 'nearest' }) }, [cursor])
  const stop = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn() }
  const pick = (e: React.MouseEvent) => {
    e.stopPropagation()
    const s = ui.getState()
    if (e.shiftKey && s.cursor) {
      const a = list.findIndex((x) => x.id === s.cursor)
      const b = list.findIndex((x) => x.id === th.id)
      if (a >= 0) s.select([...s.selected, ...list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id)])
    } else s.toggle(th.id)
    s.setCursor(th.id)
  }
  const files = th.attachments
  const showChips = density === 'default' && files.length > 0
  return (
    <div ref={ref} role="row" aria-selected={selected} draggable
      className={`row ${th.unread ? 'unread' : ''} ${selected ? 'selected' : ''} ${cursor ? 'cursor' : ''} ${showChips ? 'with-chips' : ''}`}
      onClick={() => openThread(th, route)}
      onContextMenu={(e) => { e.preventDefault(); onMenu(th, e.clientX, e.clientY) }}
      onDragStart={(e) => {
        const s = ui.getState().selected
        const drag = s.has(th.id) ? list.filter((x) => s.has(x.id)) : [th]
        setDragged(drag)
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', drag.map((x) => x.subject).join('\n'))
        const el = document.createElement('div')
        el.className = 'drag-image'
        el.textContent = t(`${drag.length} 件のスレッドを移動`, `Move ${drag.length} conversation(s)`)
        document.body.append(el)
        e.dataTransfer.setDragImage(el, 0, 0)
        setTimeout(() => el.remove())
      }}
      onDragEnd={() => setDragged([])}
    >
      <Checkbox state={selected} label={t('選択', 'Select')} onClick={pick} />
      <button type="button" className={`icon-button star ${th.starred ? 'on' : ''}`} aria-pressed={th.starred} aria-label={t('スター', 'Star')} data-tip={th.starred ? t('スター付き', 'Starred') : t('スターなし', 'Not starred')} onClick={stop(() => toggleStar(th))}>
        <Icon name={th.starred ? 'star_fill' : 'star'} />
      </button>
      <Names th={th} route={route} />
      <span className="content">
        <span className="line">
          {me.accounts.length > 1 && !route.account && <AccountTag id={th.account} />}
          <a className="subject" href={`#${th.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); openThread(th, route) }}>{th.subject || t('（件名なし）', '(no subject)')}</a>
          <span className="snippet"> – {th.snippet}</span>
        </span>
        {showChips && <Chips account={th.account} list={files} />}
      </span>
      {files.length > 0 && !showChips && <span className="clip" title={files.map((f) => f.name).join('\n')}><Icon name="attach_file" size={18} /></span>}
      <span className="date">{listDate(th.date)}</span>
      <span className="hover" onClick={(e) => e.stopPropagation()}>
        {isTrashLike(route) ? <IconButton icon="delete_forever" label={t('完全に削除', 'Delete forever')} onClick={() => confirmDestroy([th])} /> : (
          <>
            {route.view !== 'archive' && route.view !== 'sent' && route.view !== 'drafts' && <IconButton icon="archive" label={t('アーカイブ', 'Archive')} onClick={() => actions.archive([th])} />}
            <IconButton icon="delete" label={t('削除', 'Delete')} onClick={() => actions.trash([th])} />
          </>
        )}
        <IconButton icon={th.unread ? 'drafts' : 'unread'} label={th.unread ? t('既読にする', 'Mark as read') : t('未読にする', 'Mark as unread')} onClick={() => actions.read([th], th.unread)} />
      </span>
    </div>
  )
}

const emptyText: Record<string, string> = {
  inbox: t('受信トレイは空です。', 'Your inbox is empty.'),
  starred: t('スター付きのメールはありません。', 'No starred messages.'),
  sent: t('送信済みのメールはありません。', 'No sent messages.'),
  drafts: t('保存した下書きはありません。', 'You have no saved drafts.'),
  spam: t('迷惑メールはありません。', 'Hooray, no spam here!'),
  trash: t('ゴミ箱にメールはありません。', 'No conversations in Trash.'),
  search: t('検索条件に一致するメールはありません。', 'No messages matched your search.'),
}

export function MailList() {
  const route = useRoute()
  const { data, isPending, error, isPlaceholderData, dataUpdatedAt } = useThreads(route)
  const pageSize = useSettings().pageSize
  const { selected, select } = ui()
  const [spin, setSpin] = useState(false)
  const [menu, setMenu] = useState<{ list: Thread[]; x: number; y: number }>()
  const list = data?.threads ?? []
  const chosen = useMemo(() => list.filter((x) => selected.has(x.id)), [list, selected])
  const menuFolders = useMoveFolders(menu?.list ?? [])
  const key = `${route.view}|${route.account}|${route.label}|${route.q}|${route.page}`
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => { select([]); ui.getState().setCursor(''); scroller.current?.scrollTo(0, 0) }, [key])
  // Emptying a page by deleting leads to the page before it.
  useEffect(() => {
    if (data && !isPlaceholderData && route.page > 1 && !data.threads.length) go({ ...route, page: Math.max(1, Math.ceil(data.total / pageSize)) }, true)
  }, [data, isPlaceholderData])

  const doRefresh = async () => {
    setSpin(true)
    await refresh(route)
    setSpin(false)
  }
  const all = list.length > 0 && chosen.length === list.length
  const pick = (fn: (x: Thread) => boolean) => select(list.filter(fn).map((x) => x.id))
  const first = (route.page - 1) * pageSize + 1
  const last = first + list.length - 1
  const pager = !!data && data.total > 0 && (
    <span className="pager">
      <span>{t(`${data.total.toLocaleString()} 件中 ${first.toLocaleString()}–${last.toLocaleString()} 件`, `${first.toLocaleString()}–${last.toLocaleString()} of ${data.total.toLocaleString()}`)}</span>
      <IconButton icon="chevron_left" label={t('新しいメール', 'Newer')} disabled={route.page <= 1} onClick={() => go({ ...route, page: route.page - 1 })} />
      <IconButton icon="chevron_right" label={t('古いメール', 'Older')} disabled={last >= data.total} onClick={() => go({ ...route, page: route.page + 1 })} />
    </span>
  )
  const emptyFolder = () =>
    ui.getState().open({
      kind: 'confirm', title: route.view === 'trash' ? t('ゴミ箱を空にする', 'Empty Trash') : t('迷惑メールをすべて削除', 'Delete all spam'), ok: t('削除', 'Delete'),
      text: t('すべてのメールを完全に削除しますか？ この操作は取り消せません。', 'Delete all messages forever? This cannot be undone.'),
      run: async () => {
        try {
          await api('POST', `/api/empty${route.account ? `?account=${route.account}` : ''}`, { role: route.view })
        } catch (e) {
          showError(e)
        }
        reload()
      },
    })

  return (
    <>
      <div className="toolbar">
        <span className="select-all">
          <Checkbox state={all ? true : chosen.length ? 'some' : false} label={t('選択', 'Select')} onClick={() => (chosen.length ? select([]) : pick(() => true))} />
          <MenuButton icon="arrow_drop_down" label={t('選択条件', 'Select by')} items={() => [
            { label: t('すべて', 'All'), run: () => pick(() => true) }, { label: t('選択解除', 'None'), run: () => select([]) },
            { label: t('既読', 'Read'), run: () => pick((x) => !x.unread) }, { label: t('未読', 'Unread'), run: () => pick((x) => x.unread) },
            { label: t('スター付き', 'Starred'), run: () => pick((x) => x.starred) }, { label: t('スターなし', 'Unstarred'), run: () => pick((x) => !x.starred) },
          ]} />
        </span>
        {chosen.length ? <ThreadActions list={chosen} done={() => select([])} /> : (
          <>
            <IconButton icon="refresh" className={spin ? 'spin' : ''} label={t('更新', 'Refresh')} onClick={doRefresh} />
            <MenuButton icon="more_vert" label={t('その他', 'More')} items={() => [{ label: t('このページをすべて既読にする', 'Mark this page as read'), icon: 'drafts', disabled: !list.some((x) => x.unread), run: () => actions.read(list.filter((x) => x.unread), true) }]} />
          </>
        )}
        <span className="grow" />
        {pager}
      </div>
      <AddressTabs />
      <div className="list-scroll" ref={scroller}>
        <AccountErrors errors={data?.errors} />
        {error && <div className="banner"><Icon name="warning" /><span className="grow">{error.message}</span><button type="button" className="text" onClick={doRefresh}>{t('再試行', 'Retry')}</button></div>}
        {data?.loading && <div className="banner info">{t('古いメールを読み込んでいます。件数は増えていきます。', 'Loading older mail. The count will keep growing.')}</div>}
        {data?.partial && <div className="banner info">{t('一部のメールは本文を検索できませんでした。', 'The body of some messages could not be searched.')}</div>}
        {isTrashLike(route) && list.length > 0 && <div className="banner info"><button type="button" className="text" onClick={emptyFolder}>{route.view === 'trash' ? t('ゴミ箱を今すぐ空にする', 'Empty Trash now') : t('迷惑メールをすべて削除', 'Delete all spam messages now')}</button></div>}
        {isPending ? <Spinner /> : (
          <div role="grid" aria-label={t('メール一覧', 'Messages')} className={`rows ${isPlaceholderData ? 'stale' : ''}`}>
            {list.map((th) => <Row key={th.id} th={th} route={route} list={list} onMenu={(x, cx, cy) => setMenu({ list: selected.has(x.id) ? chosen : [x], x: cx, y: cy })} />)}
          </div>
        )}
        {data && !list.length && !data.errors.length && !data.loading && <div className="empty">{emptyText[route.view] ?? t('メールはありません。', 'No messages.')}</div>}
        {data && <footer>{t('最終更新', 'Last updated')}: {listDate(new Date(dataUpdatedAt).toISOString())}</footer>}
      </div>
      {menu && (
        <Menu at={menu} onClose={() => setMenu(undefined)} items={[
          ...(menu.list.length === 1 ? [{ label: t('開く', 'Open'), icon: 'mail', run: () => openThread(menu.list[0], route) }, 'line'] satisfies Item[] : []),
          ...(isTrashLike(route) ? [{ label: t('受信トレイに移動', 'Move to Inbox'), icon: 'inbox', run: () => actions.inbox(menu.list) }, { label: t('完全に削除', 'Delete forever'), icon: 'delete_forever', run: () => confirmDestroy(menu.list) }] satisfies Item[] : [
            { label: t('アーカイブ', 'Archive'), icon: 'archive', run: () => actions.archive(menu.list) },
            { label: t('削除', 'Delete'), icon: 'delete', run: () => actions.trash(menu.list) },
          ] satisfies Item[]),
          menu.list.some((x) => x.unread)
            ? { label: t('既読にする', 'Mark as read'), icon: 'drafts', run: () => actions.read(menu.list, true) }
            : { label: t('未読にする', 'Mark as unread'), icon: 'unread', run: () => actions.read(menu.list, false) },
          'line',
          ...moveItems(menu.list, menuFolders),
          ...(menu.list.length === 1 && menu.list[0].participants[0]?.email ? ['line', { label: t(`${menu.list[0].participants[0].name || menu.list[0].participants[0].email} からのメールを検索`, `Find emails from ${menu.list[0].participants[0].name || menu.list[0].participants[0].email}`), icon: 'search', run: () => go({ view: 'search', q: `from:${menu.list[0].participants[0].email}` }) }] satisfies Item[] : []),
        ]} />
      )}
    </>
  )
}
