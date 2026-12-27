import { create } from 'zustand'
import type { Account, Address, Message, Ref } from './api'
import { ApiError, api, partURL } from './api'
import { getMe, getSettings, reload, showError, client } from './data'
import { editableBody, escapeHTML, htmlToText, sanitizeFragment, showAddress } from './html'
import { fullDate, t } from './i18n'
import { ui } from './ui'

export type Draft = {
  key: number
  account: number
  to: Address[]; cc: Address[]; bcc: Address[]
  subject: string
  html: string
  quote: string // the quoted message, hidden behind a button until it is opened
  files: File[]
  inReplyTo: string
  references: string[]
  replyTo?: Ref
  saved?: Ref
  thread?: string // shown inside this conversation instead of a window
  mode: 'window' | 'min' | 'full' | 'inline'
  title: string
  status: '' | 'saving' | 'saved' | 'failed'
  focus: 'to' | 'body'
}

type Compose = {
  drafts: Draft[]
  update: (key: number, patch: Partial<Draft>) => void
  remove: (key: number) => void
}

export const compose = create<Compose>((set) => ({
  drafts: [],
  update: (key, patch) => set((s) => ({ drafts: s.drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)) })),
  remove: (key) => set((s) => ({ drafts: s.drafts.filter((d) => d.key !== key) })),
}))

let nextKey = 1

export const signatureHTML = (a?: Account) =>
  a?.signature.trim() ? `<div class="wm-signature">${sanitizeFragment(a.signature.replace(/\n/g, '<br>'))}</div>` : ''

const accountOf = (id: number) => getMe()?.accounts.find((a) => a.id === id)

export function openDraft(patch: Partial<Draft>) {
  const accounts = getMe()?.accounts ?? []
  if (!accounts.length) return
  const account = patch.account ?? accounts[0].id
  const signature = signatureHTML(accountOf(account))
  const draft: Draft = {
    key: nextKey++, to: [], cc: [], bcc: [], subject: '', quote: '', files: [], inReplyTo: '', references: [],
    mode: 'window', title: t('新規メッセージ', 'New Message'), status: '', focus: 'to', ...patch, account,
    html: patch.html ?? (signature ? `<div><br></div><div><br></div>${signature}` : ''),
  }
  // On a small screen only one window fits.
  const small = innerWidth < 700
  compose.setState((s) => ({
    drafts: [
      ...s.drafts
        .filter((d) => !(draft.mode === 'inline' && d.mode === 'inline' && isEmpty(d)))
        .map((d) => ((small || s.drafts.length >= 2) && draft.mode === 'window' && d.mode === 'window' ? { ...d, mode: 'min' as const } : d)),
      draft,
    ],
  }))
}

const isEmpty = (d: Draft) => !d.saved && !timers.has(d.key)

const own = (email: string) => getMe()?.accounts.some((a) => a.address.toLowerCase() === email.toLowerCase()) ?? false

export function replyTargets(account: number, m: Message, all: boolean) {
  const me = accountOf(account)?.address.toLowerCase()
  const mine = m.from.some((a) => a.email.toLowerCase() === me)
  const to = mine ? m.to : m.replyTo.length ? m.replyTo : m.from
  if (!all) return { to, cc: [] as Address[] }
  const seen = new Set([...to.map((a) => a.email.toLowerCase()), me])
  const cc = [...(mine ? [] : m.to), ...m.cc].filter((a) => {
    const k = a.email.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  return { to, cc }
}

const prefix = (p: string, s: string) => (new RegExp(`^${p}:`, 'i').test(s) ? s : `${p}: ${s}`)

async function fetchFiles(account: number, m: Message) {
  return Promise.all(
    m.attachments.filter((a) => !a.inline).map(async (a) => {
      const res = await fetch(partURL(account, a, true))
      if (!res.ok) throw new ApiError(res.status, 'not_found', a.name)
      return new File([await res.blob()], a.name, { type: a.type })
    }),
  )
}

export async function reply(account: number, m: Message, kind: 'reply' | 'all' | 'forward', thread?: string) {
  try {
    const body = await editableBody(account, m)
    const from = m.from[0] ? showAddress(m.from[0]) : ''
    const references = [...new Set([...m.references, m.messageId])].filter(Boolean)
    const base = { account, mode: thread ? ('inline' as const) : ('window' as const), thread, references, focus: 'body' as const }
    if (kind === 'forward') {
      const line = (k: string, v: string) => (v ? `${k}: ${escapeHTML(v)}<br>` : '')
      const quote = `<div class="gmail_quote">---------- Forwarded message ---------<br>${line('From', from)}${line('Date', fullDate(m.date))}${line('Subject', m.subject)}${line('To', m.to.map(showAddress).join(', '))}${line('Cc', m.cc.map(showAddress).join(', '))}<br>${body}</div>`
      const files = await fetchFiles(account, m)
      openDraft({ ...base, subject: prefix('Fwd', m.subject), title: prefix('Fwd', m.subject), quote, files, focus: 'to' })
      return
    }
    const quote = `<div class="gmail_quote"><div>${t(`${escapeHTML(fullDate(m.date))} ${escapeHTML(from)}:`, `On ${escapeHTML(fullDate(m.date))} ${escapeHTML(from)} wrote:`)}</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${body}</blockquote></div>`
    openDraft({
      ...base, ...replyTargets(account, m, kind === 'all'), subject: prefix('Re', m.subject), title: prefix('Re', m.subject), quote,
      inReplyTo: m.messageId, replyTo: { account, folder: m.folder, uid: m.uid },
    })
  } catch (e) {
    showError(e)
  }
}

/** Opens a message from the drafts folder for editing. */
export async function editDraft(ref: Ref) {
  const open = compose.getState().drafts.find((d) => d.saved?.account === ref.account && d.saved.uid === ref.uid && d.saved.folder === ref.folder)
  if (open) {
    if (open.mode === 'min') compose.getState().update(open.key, { mode: 'window' })
    return
  }
  try {
    const list = await api<Message[]>('GET', `/api/a/${ref.account}/conversation?${new URLSearchParams({ folder: ref.folder, uid: String(ref.uid) })}`)
    const m = list.find((x) => x.folder === ref.folder && x.uid === ref.uid)
    if (!m) throw new ApiError(404, 'not_found', '')
    openDraft({
      account: ref.account, to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject, title: m.subject || t('新規メッセージ', 'New Message'),
      html: await editableBody(ref.account, m), files: await fetchFiles(ref.account, m),
      references: m.references, inReplyTo: m.references.at(-1) ?? '', saved: ref, focus: 'body',
    })
  } catch (e) {
    showError(e)
  }
}

export function composeTo(link: string) {
  const [to, query = ''] = link.replace(/^mailto:/i, '').split('?')
  const p = new URLSearchParams(query)
  const list = (s: string | null) => (s ?? '').split(',').map((e) => ({ name: '', email: decodeURIComponent(e).trim() })).filter((a) => a.email)
  openDraft({
    to: list(to), cc: list(p.get('cc')), subject: p.get('subject') ?? '', focus: 'body',
    ...(p.get('body') ? { html: escapeHTML(p.get('body')!).replace(/\n/g, '<br>') } : {}),
  })
}

const fullHTML = (d: Draft) => d.html + (d.quote ? `<br>${d.quote}` : '')

function form(d: Draft) {
  const html = `<div dir="auto">${fullHTML(d)}</div>`
  const data = new FormData()
  data.set('message', JSON.stringify({
    to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html, text: htmlToText(html),
    inReplyTo: d.inReplyTo, references: d.references, draft: d.saved, replyTo: d.replyTo,
  }))
  for (const f of d.files) data.append('file', f, f.name)
  return data
}

const get = (key: number) => compose.getState().drafts.find((d) => d.key === key)
const timers = new Map<number, ReturnType<typeof setTimeout>>()
// Saves of one draft run one after the other, so each replaces the version before it.
const chains = new Map<number, Promise<void>>()

/** Saves a while after the last change. Large attachments are uploaded less often. */
export function scheduleSave(key: number) {
  const d = get(key)
  if (!d) return
  clearTimeout(timers.get(key))
  const size = d.files.reduce((n, f) => n + f.size, 0)
  timers.set(key, setTimeout(() => saveDraft(key), size > 2 << 20 ? 30_000 : 2500))
}

function cancelSave(key: number) {
  const pending = timers.has(key)
  clearTimeout(timers.get(key))
  timers.delete(key)
  return pending
}

export function saveDraft(key: number, draft?: Draft): Promise<void> {
  cancelSave(key)
  const run = async () => {
    const d = draft ? { ...draft, saved: savedRefs.get(key) ?? draft.saved } : get(key)
    if (!d) return
    const { update } = compose.getState()
    update(key, { status: 'saving' })
    try {
      const { draft: saved } = await api<{ draft: Ref }>('POST', `/api/a/${d.account}/draft`, form(d))
      savedRefs.set(key, saved)
      update(key, { saved, status: 'saved' })
      reload()
    } catch (e) {
      update(key, { status: 'failed' })
      if (draft) throw e
    }
  }
  const next = (chains.get(key) ?? Promise.resolve()).then(run)
  chains.set(key, next.catch(() => {}))
  return next
}
const savedRefs = new Map<number, Ref>()

const forget = (key: number) => {
  chains.delete(key)
  savedRefs.delete(key)
}

export async function closeDraft(key: number) {
  const d = get(key)
  if (!d) return
  const dirty = cancelSave(key)
  if (!dirty && (d.status === '' || d.status === 'saved')) {
    compose.getState().remove(key)
    return
  }
  compose.getState().remove(key)
  try {
    await saveDraft(key, d)
    ui.getState().notify(t('下書きを保存しました。', 'Draft saved.'))
    forget(key)
  } catch (e) {
    compose.setState((s) => ({ drafts: [...s.drafts, d] }))
    showError(e)
  }
}

export async function discardDraft(key: number) {
  const d = get(key)
  if (!d) return
  cancelSave(key)
  compose.getState().remove(key)
  await chains.get(key)
  const saved = savedRefs.get(key) ?? d.saved
  forget(key)
  if (saved) {
    try {
      await api('POST', '/api/delete', { refs: [saved] })
    } catch (e) {
      showError(e)
    }
    client.invalidateQueries({ queryKey: ['conversation'] })
    reload()
  }
  ui.getState().notify(t('下書きを破棄しました。', 'Draft discarded.'))
}

let outbox = 0
addEventListener('beforeunload', (e) => {
  if (outbox || timers.size) e.preventDefault()
})

/** Sends after the undo period. Until then the message has not left the browser. */
export function send(key: number) {
  const d = get(key)
  if (!d) return
  cancelSave(key)
  compose.getState().remove(key)
  outbox++
  const back = () => {
    outbox--
    compose.setState((s) => ({ drafts: [...s.drafts, { ...d, saved: savedRefs.get(key) ?? d.saved, mode: d.mode === 'inline' ? 'inline' : 'window' }] }))
    scheduleSave(key)
  }
  const { notify } = ui.getState()
  let undone = false
  const seconds = getSettings().undoSeconds
  const deliver = async () => {
    if (undone) return
    notify(t('送信しています…', 'Sending…'), undefined, true)
    await chains.get(key)
    try {
      const r = await api<{ saved: boolean }>('POST', `/api/a/${d.account}/send`, form({ ...d, saved: savedRefs.get(key) ?? d.saved }))
      outbox--
      forget(key)
      notify(r.saved ? t('メッセージを送信しました。', 'Message sent.') : t('送信しましたが、送信済みフォルダに保存できませんでした。', 'Sent, but it could not be saved in the Sent folder.'))
      client.invalidateQueries({ queryKey: ['conversation'] })
      reload()
    } catch (e) {
      back()
      showError(e)
    }
  }
  if (!seconds) {
    deliver()
    return
  }
  notify(t('メッセージを送信します。', 'Sending message.'), {
    label: t('送信を取り消す', 'Undo'),
    run: () => {
      undone = true
      back()
    },
  }, true)
  setTimeout(deliver, seconds * 1000)
}

export { own, accountOf }
