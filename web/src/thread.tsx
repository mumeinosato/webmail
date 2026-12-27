import { useEffect, useMemo, useRef, useState } from 'react'
import type { Message, Ref, Thread } from './api'
import { partURL, rawURL } from './api'
import { AccountTag, Avatar, Menu, MenuButton, Spinner } from './common'
import { Composer } from './composer'
import { accountOf, compose, composeTo, editDraft, openDraft, own, reply, replyTargets } from './compose'
import { move, setFlag, useConversation, useMe, useSettings, useThreads } from './data'
import { renderMessage, showAddress } from './html'
import { fileSize, fullDate, listDate, relativeDate, t } from './i18n'
import { Icon, IconButton } from './icons'
import { fileIcon, ThreadActions } from './list'
import { go, parseThreadID, useRoute } from './route'
import { ui } from './ui'

const dark = matchMedia('(prefers-color-scheme: dark)')

function Body({ account, m }: { account: number; m: Message }) {
  const { images, theme } = useSettings()
  const [allow, setAllow] = useState(false)
  const [quote, setQuote] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const isDark = theme === 'dark' || (theme === 'system' && dark.matches)
  const show = allow || images === 'always'
  const r = useMemo(() => renderMessage(account, m, show, isDark), [account, m.folder, m.uid, m.body, show, isDark])

  const setup = () => {
    const f = frame.current
    const doc = f?.contentDocument
    if (!f || !doc?.body) return
    const fit = () => {
      // Mail with a fixed width is made smaller instead of being cut off on narrow screens.
      doc.body.style.zoom = ''
      const width = doc.documentElement.scrollWidth
      if (width > f.clientWidth + 1) doc.body.style.zoom = String(Math.max(0.4, f.clientWidth / width))
      const { marginTop, marginBottom } = getComputedStyle(doc.body)
      f.style.height = `${Math.ceil(doc.body.getBoundingClientRect().height + parseFloat(marginTop) + parseFloat(marginBottom)) + 1}px`
    }
    doc.documentElement.classList.toggle('wm-hide', r.hasQuote && !quote)
    fit()
    let last = 0
    new ResizeObserver(() => {
      // Zooming resizes the body again, so only a new width or content height counts.
      const now = f.clientWidth * 1e5 + doc.body.scrollHeight
      if (now !== last) {
        last = now
        fit()
      }
    }).observe(doc.body)
    // Shortcuts keep working after a click inside the message.
    doc.addEventListener('keydown', (e) => {
      const copy = new KeyboardEvent('keydown', { key: e.key, code: e.code, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, bubbles: true })
      document.body.dispatchEvent(copy)
    })
    doc.addEventListener('click', (e) => {
      const a = (e.target as Element).closest?.('a[href^="mailto:"]')
      if (a) {
        e.preventDefault()
        composeTo(a.getAttribute('href')!)
      }
    })
  }
  useEffect(() => { frame.current?.contentDocument?.documentElement.classList.toggle('wm-hide', r.hasQuote && !quote) }, [quote])

  return (
    <>
      {r.hasRemote && !show && (
        <div className="images-note">{t('外部画像は表示されていません。', 'Images are not displayed.')}
          <button type="button" className="text" onClick={() => setAllow(true)}>{t('画像を表示する', 'Display images')}</button>
        </div>
      )}
      <iframe ref={frame} className={r.themed ? 'themed' : ''} title={t('メッセージ本文', 'Message body')} srcDoc={r.srcdoc} onLoad={setup}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" />
      {r.hasQuote && <button type="button" className="ellipsis" aria-label={t('省略された内容を表示', 'Show trimmed content')} data-tip={t('省略された内容', 'Trimmed content')} onClick={() => setQuote(!quote)}><Icon name="more_horiz" size={16} /></button>}
    </>
  )
}

function Attachments({ account, m }: { account: number; m: Message }) {
  const list = m.attachments.filter((a) => !a.inline)
  if (!list.length) return null
  return (
    <section className="attachments">
      <h4>{t(`${list.length} 個の添付ファイル`, `${list.length} attachment(s)`)}</h4>
      <div>
        {list.map((a) => {
          const f = fileIcon(a.type)
          const image = /^image\/(png|jpeg|gif|webp|avif)$/.test(a.type) && a.size < 8 << 20
          return (
            <div key={a.part} className="attachment">
              <a href={partURL(account, a)} target="_blank" rel="noopener noreferrer" title={a.name}>
                <span className="preview">{image ? <img loading="lazy" src={partURL(account, a)} alt="" /> : <span style={{ color: f.color }}><Icon name={f.icon} size={48} /></span>}</span>
                <span className="caption"><span style={{ color: f.color }}><Icon name={f.icon} size={18} /></span><span>{a.name}</span></span>
              </a>
              <div className="overlay">
                <b>{a.name}</b><small>{fileSize(a.size)}</small>
                <a className="icon-button" href={partURL(account, a, true)} download={a.name} aria-label={t(`${a.name} をダウンロード`, `Download ${a.name}`)}><Icon name="download" /></a>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Details({ account, m }: { account: number; m: Message }) {
  const [show, setShow] = useState(false)
  const me = accountOf(account)
  const name = (a: { name: string; email: string }) => (own(a.email) ? t('自分', 'me') : a.name || a.email.split('@')[0])
  const people = [...m.to, ...m.cc, ...m.bcc]
  const row = (label: string, value: string) => value && <tr><th>{label}:</th><td>{value}</td></tr>
  return (
    <span className="menu-anchor details">
      <button type="button" onClick={(e) => { e.stopPropagation(); setShow(true) }} aria-label={t('詳細を表示', 'Show details')}>
        To {people.map(name).join(', ') || t('（宛先なし）', '(no recipients)')}<Icon name="arrow_drop_down" size={18} />
      </button>
      {show && (
        <Menu onClose={() => setShow(false)}>
          <table onClick={(e) => e.stopPropagation()}>
            <tbody>
              {row('From', m.from.map(showAddress).join(', '))}
              {row('Reply-To', m.replyTo.map(showAddress).join(', '))}
              {row('To', m.to.map(showAddress).join(', '))}
              {row('Cc', m.cc.map(showAddress).join(', '))}
              {row('Bcc', m.bcc.map(showAddress).join(', '))}
              {row(t('日付', 'Date'), fullDate(m.date))}
              {row(t('件名', 'Subject'), m.subject)}
              {row(t('受信アドレス', 'Account'), me?.address ?? '')}
            </tbody>
          </table>
        </Menu>
      )}
    </span>
  )
}

function MessageView({ account, m, open, last, onToggle, threadID }: { account: number; m: Message; open: boolean; last: boolean; onToggle: () => void; threadID: string }) {
  const from = m.from[0] ?? { name: '', email: '' }
  const ref: Ref = { account, folder: m.folder, uid: m.uid }
  const draft = m.role === 'drafts'
  const isMine = own(from.email)
  const star = (
    <button type="button" className={`icon-button star ${m.starred ? 'on' : ''}`} aria-pressed={m.starred} aria-label={t('スター', 'Star')} data-tip={t('スター', 'Star')} onClick={(e) => { e.stopPropagation(); setFlag([ref], 'flagged', !m.starred, false) }}>
      <Icon name={m.starred ? 'star_fill' : 'star'} />
    </button>
  )
  const { cc } = replyTargets(account, m, true)
  const files = m.attachments.some((a) => !a.inline)
  return (
    <article className={`message ${open ? 'open' : ''} ${m.unread ? 'unread' : ''}`}>
      <header onClick={(e) => { if (!last || !open) { if (!(e.target as Element).closest('button, .menu')) onToggle() } }}>
        <Avatar who={from} />
        <div className="who">
          <div>
            {draft ? <span className="draft">{t('下書き', 'Draft')}</span> : <b>{isMine && !open ? t('自分', 'me') : from.name || from.email}</b>}
            {open && from.name && !draft && <small>&lt;{from.email}&gt;</small>}
            {open && m.unsubscribe && <button type="button" className="text small" onClick={() => (m.unsubscribe.startsWith('mailto:') ? composeTo(m.unsubscribe) : window.open(m.unsubscribe, '_blank', 'noopener'))}>{t('メーリングリストの登録解除', 'Unsubscribe')}</button>}
          </div>
          {open ? <Details account={account} m={m} /> : <div className="snippet">{m.snippet}</div>}
        </div>
        <div className="meta">
          {files && !open && <Icon name="attach_file" size={18} />}
          <span className="when">{open ? fullDate(m.date) : listDate(m.date)}{open && relativeDate(m.date) && ` (${relativeDate(m.date)})`}</span>
          <span className="when-short">{listDate(m.date)}</span>
          {star}
          {open && (draft ? <IconButton icon="edit" label={t('下書きを編集', 'Edit draft')} onClick={() => editDraft(ref)} /> : (
            <>
              <IconButton icon="reply" label={t('返信', 'Reply')} onClick={() => reply(account, m, 'reply', threadID)} />
              <MenuButton icon="more_vert" label={t('その他', 'More')} align="right" items={() => [
                { label: t('返信', 'Reply'), icon: 'reply', run: () => reply(account, m, 'reply', threadID) },
                ...(cc.length ? [{ label: t('全員に返信', 'Reply all'), icon: 'reply_all' as const, run: () => reply(account, m, 'all', threadID) }] : []),
                { label: t('転送', 'Forward'), icon: 'forward', run: () => reply(account, m, 'forward', threadID) },
                'line',
                { label: t('このメールを削除', 'Delete this message'), icon: 'delete', run: () => move([ref], 'trash', t('メールをゴミ箱に移動しました。', 'Message moved to Trash.')) },
                { label: t('ここから未読にする', 'Mark unread from here'), icon: 'unread', run: () => { setFlag([ref], 'seen', false, false); history.back() } },
                { label: t(`${from.name || from.email} さんにメールを作成`, `Write to ${from.name || from.email}`), icon: 'edit', run: () => openDraft({ account, to: [from], focus: 'body' }) },
                'line',
                { label: t('メッセージのソースを表示', 'Show original'), icon: 'docs', href: rawURL(ref) },
                { label: t('メッセージをダウンロード', 'Download message'), icon: 'download', href: `${rawURL(ref)}&download=1` },
              ]} />
            </>
          ))}
        </div>
      </header>
      {open && (
        <div className="message-body" onClick={draft ? () => editDraft(ref) : undefined}>
          <Body account={account} m={m} />
          <Attachments account={account} m={m} />
        </div>
      )}
    </article>
  )
}

export function ThreadView({ id }: { id: string }) {
  const route = useRoute()
  const { data, error, isPending } = useConversation(id)
  const list = useThreads(route).data
  const me = useMe().data!
  const defaultAll = useSettings().replyAll
  const { account } = parseThreadID(id)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [expanded, setExpanded] = useState(false)
  const drafts = compose((s) => s.drafts).filter((d) => d.mode === 'inline' && d.thread === id)
  const first = useRef<HTMLDivElement>(null)
  const marked = useRef('')
  const messages = data ?? []
  const key = (m: Message) => `${m.folder}:${m.uid}`

  // Opening a conversation reads it. The messages that were unread stay expanded.
  useEffect(() => {
    if (!data || marked.current === id) return
    marked.current = id
    const unread = data.filter((m) => m.unread && m.role !== 'drafts')
    const lastReal = data.findLast((m) => m.role !== 'drafts') ?? data[data.length - 1]
    setOpen(Object.fromEntries([...unread, lastReal].map((m) => [key(m), true])))
    setExpanded(false)
    if (unread.length) setFlag(unread.map((m) => ({ account, folder: m.folder, uid: m.uid })), 'seen', true)
    requestAnimationFrame(() => first.current?.scrollIntoView({ block: 'nearest' }))
  }, [data, id])

  const index = list?.threads.findIndex((x) => x.id === id) ?? -1
  const thread: Thread | undefined = useMemo(() => {
    if (index >= 0) return list!.threads[index]
    if (!messages.length) return undefined
    return {
      account, id, subject: messages[0].subject, snippet: '', participants: [], recipients: [], date: messages[0].date, count: messages.length,
      unread: false, starred: false, folders: [...new Set(messages.map((m) => m.folder))], refs: messages.map((m) => ({ account, folder: m.folder, uid: m.uid })), attachments: [],
    }
  }, [list, index, data])

  const back = () => go({ ...route, thread: undefined })
  const step = (d: number) => {
    const next = list?.threads[index + d]
    if (next) go({ ...route, thread: next.id }, true)
  }

  const visible = messages.map((m, i) => ({ m, i, isOpen: !!open[key(m)] }))
  // A long run of closed messages collapses into a counter, as the first and last stay visible.
  const closed = visible.filter(({ i, isOpen }) => !isOpen && i > 0 && i < messages.length - 1)
  const collapse = !expanded && closed.length >= 3
  const firstClosed = closed[0]?.i
  const lastMessage = messages.findLast((m) => m.role !== 'drafts')
  const others = lastMessage ? replyTargets(account, lastMessage, true).cc.length > 0 : false

  return (
    <>
      <div className="toolbar">
        <IconButton icon="arrow_back" label={t('一覧に戻る', 'Back to list')} onClick={back} />
        {thread && <ThreadActions list={[thread]} done={back} />}
        <span className="grow" />
        {index >= 0 && list && (
          <span className="pager thread-pager">
            <span>{t(`${list.total.toLocaleString()} 件中 ${(list.offset + index + 1).toLocaleString()} 件目`, `${(list.offset + index + 1).toLocaleString()} of ${list.total.toLocaleString()}`)}</span>
            <IconButton icon="chevron_left" label={t('新しいスレッド', 'Newer')} disabled={index <= 0} onClick={() => step(-1)} />
            <IconButton icon="chevron_right" label={t('古いスレッド', 'Older')} disabled={index >= list.threads.length - 1} onClick={() => step(1)} />
          </span>
        )}
      </div>
      <div className="thread-scroll">
        {isPending && <Spinner />}
        {error && <div className="empty">{error.message}</div>}
        {messages.length > 0 && (
          <>
            <div className="thread-subject" ref={first}>
              <h1>{messages[0].subject || t('（件名なし）', '(no subject)')}</h1>
              {me.accounts.length > 1 && <AccountTag id={account} />}
              {(thread?.folders ?? []).map((f) => (route.view === 'label' && f === route.label ? <span key={f} className="tag gray">{f.split(/[./]/).at(-1)}</span> : null))}
            </div>
            {visible.map(({ m, i, isOpen }) => {
              if (collapse && !isOpen && i > 0 && i < messages.length - 1)
                return i === firstClosed ? <button key="more" type="button" className="collapsed" onClick={() => setExpanded(true)}><span>{closed.length}</span></button> : null
              return <MessageView key={key(m)} account={account} m={m} open={isOpen} last={i === messages.length - 1} threadID={id} onToggle={() => setOpen({ ...open, [key(m)]: !isOpen })} />
            })}
            {drafts.map((d) => <Composer key={d.key} draft={d} />)}
            {!drafts.length && lastMessage && (
              <div className="reply-buttons">
                <button type="button" className="outline" onClick={() => reply(account, lastMessage, defaultAll && others ? 'all' : 'reply', id)}><Icon name={defaultAll && others ? 'reply_all' : 'reply'} />{defaultAll && others ? t('全員に返信', 'Reply all') : t('返信', 'Reply')}</button>
                {others && <button type="button" className="outline" onClick={() => reply(account, lastMessage, defaultAll ? 'reply' : 'all', id)}><Icon name={defaultAll ? 'reply' : 'reply_all'} />{defaultAll ? t('返信', 'Reply') : t('全員に返信', 'Reply all')}</button>}
                <button type="button" className="outline" onClick={() => reply(account, lastMessage, 'forward', id)}><Icon name="forward" />{t('転送', 'Forward')}</button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}

/** Reply shortcuts act on the newest message of the open conversation. */
export function replyToOpen(messages: Message[] | undefined, id: string, kind: 'reply' | 'all' | 'forward') {
  const m = messages?.findLast((x) => x.role !== 'drafts')
  if (m) reply(parseThreadID(id).account, m, kind, id)
  else ui.getState().notify(t('返信するメールがありません。', 'There is no message to answer.'))
}
