import { t } from './i18n'

export type Ref = { account: number; folder: string; uid: number }
export type Address = { name: string; email: string }
export type Endpoint = { host: string; port: number; tls: string }
export type Account = {
  id: number; address: string; login: string; name: string; signature: string
  server: { imap: Endpoint; smtp: Endpoint }
}
export type Settings = {
  theme: 'light' | 'dark' | 'system'
  density: 'default' | 'comfortable' | 'compact'
  images: 'ask' | 'always'
  pageSize: number
  undoSeconds: number
  replyAll: boolean
}
export type Me = {
  app: string; user: Address; accounts: Account[]; settings: Partial<Settings>
  servers: { id: string; name: string }[]; allowCustomServers: boolean; maxMessageBytes: number
}
export type Attachment = {
  folder: string; uid: number; part: string; name: string; type: string; size: number; cid?: string; inline: boolean
}
export type Role = '' | 'inbox' | 'sent' | 'drafts' | 'trash' | 'spam' | 'archive'
export type Folder = { name: string; label: string; role: Role; selectable: boolean; total: number; unread: number }
export type AccountError = { account: number; error: string }
export type FolderList = { folders: Record<string, Folder[]>; errors: AccountError[] }
export type Thread = {
  account: number; id: string; subject: string; snippet: string
  participants: (Address & { unread: boolean; draft: boolean })[]
  recipients: Address[]; date: string; count: number; unread: boolean; starred: boolean
  folders: string[]; refs: Ref[]; attachments: Attachment[]; draft?: Ref
}
export type ThreadPage = {
  threads: Thread[]; total: number; offset: number; loading: boolean; partial: boolean; errors: AccountError[]
}
export type Message = {
  folder: string; uid: number; role: Role; messageId: string; references: string[]; subject: string
  from: Address[]; to: Address[]; cc: Address[]; bcc: Address[]; replyTo: Address[]
  date: string; unread: boolean; starred: boolean; snippet: string; unsubscribe: string
  body: { type: 'html' | 'text'; body: string }[]; attachments: Attachment[]
}
export type Moved = { from: string; refs: Ref[] }

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, detail: string) {
    super(errorText(code, detail))
    this.status = status
    this.code = code
  }
}

export function errorText(code: string, detail = '') {
  const text: Record<string, string> = {
    mail_auth: t('メールサーバーがログインを拒否しました。アドレスとパスワードを確認してください。', 'The mail server rejected the login. Check the address and password.'),
    mail_unavailable: t('メールサーバーに接続できません。', 'Cannot connect to the mail server.'),
    not_found: t('見つかりませんでした。移動または削除された可能性があります。', 'Not found. It may have been moved or deleted.'),
    account_exists: t('このアドレスは登録済みです。', 'This address is already registered.'),
    account_limit: t('登録できるアドレスの上限に達しました。', 'You have reached the maximum number of addresses.'),
    too_large: t('メッセージが大きすぎます。', 'The message is too large.'),
    too_many_attempts: t('試行回数が多すぎます。数分待ってからやり直してください。', 'Too many attempts. Try again in a few minutes.'),
    login_required: t('ログインし直してください。', 'Please sign in again.'),
    bad_request: t('入力内容を確認してください。', 'Check what you entered.'),
    smtp_error: t('送信サーバーがエラーを返しました。', 'The outgoing mail server returned an error.'),
    imap_error: t('メールサーバーがエラーを返しました。', 'The mail server returned an error.'),
    network: t('サーバーに接続できません。', 'Cannot reach the server.'),
  }
  const base = text[code] ?? t('エラーが発生しました。', 'Something went wrong.')
  return detail ? `${base} (${detail})` : base
}

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    const form = body instanceof FormData
    res = await fetch(url, {
      method,
      headers: {
        // Access proxies such as Cloudflare Access answer 401 instead of redirecting to a login page.
        'X-Requested-With': 'XMLHttpRequest',
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'network', '')
  }
  if (!res.ok) {
    const e = (await res.json().catch(() => ({}))) as { error?: string; detail?: string }
    throw new ApiError(res.status, e.error ?? (res.status === 401 ? 'login_required' : ''), e.detail ?? '')
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

export const partURL = (account: number, a: Pick<Attachment, 'folder' | 'uid' | 'part'>, download = false) =>
  `/api/a/${account}/part?${new URLSearchParams({ folder: a.folder, uid: String(a.uid), part: a.part, ...(download ? { download: '1' } : {}) })}`

export const rawURL = (r: Ref) => `/api/a/${r.account}/raw?${new URLSearchParams({ folder: r.folder, uid: String(r.uid) })}`
