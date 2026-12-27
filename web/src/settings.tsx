import { useState } from 'react'
import type { Account, Settings } from './api'
import { api } from './api'
import { Modal, accountHue } from './common'
import { client, labelsOf, saveSettings, showError, unreadCount, useFolders, useMe, useSettings } from './data'
import { t } from './i18n'
import { Icon, IconButton } from './icons'
import { go, href, useRoute } from './route'
import { confirmDeleteFolder, promptFolder } from './shell'
import { ui } from './ui'

const reloadAll = () => client.invalidateQueries()

export function AccountForm({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const me = useMe().data!
  const [f, setF] = useState({ address: '', password: '', name: me.user.name, login: '', serverId: me.servers[0]?.id ?? '', imap: '', smtp: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    const endpoint = (s: string) => {
      const [host, port] = s.trim().split(':')
      return { host, port: Number(port) || 0, tls: '' }
    }
    try {
      await api('POST', '/api/accounts', {
        address: f.address, password: f.password, name: f.name, login: f.login, serverId: f.serverId,
        ...(f.serverId ? {} : { server: { imap: endpoint(f.imap), smtp: endpoint(f.smtp || f.imap.split(':')[0]) } }),
      })
      await reloadAll()
      onDone()
    } catch (x) {
      setError((x as Error).message)
      setBusy(false)
    }
  }
  return (
    <form className="form" onSubmit={submit}>
      <label><span>{t('メールアドレス', 'Mail address')}</span><input type="email" required autoFocus autoComplete="off" value={f.address} onChange={set('address')} /></label>
      <label><span>{t('メールのパスワード', 'Mail password')}</span><input type="password" required autoComplete="new-password" value={f.password} onChange={set('password')} /></label>
      <label><span>{t('差出人として表示する名前', 'Name shown to recipients')}</span><input value={f.name} onChange={set('name')} /></label>
      {(me.servers.length > 1 || me.allowCustomServers) && (
        <label><span>{t('メールサーバー', 'Mail server')}</span>
          <select value={f.serverId} onChange={set('serverId')}>
            {me.servers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            {me.allowCustomServers && <option value="">{t('その他（ホスト名を入力）', 'Other (enter the host names)')}</option>}
          </select>
        </label>
      )}
      {!f.serverId && (
        <>
          <label><span>{t('受信サーバー (IMAP)', 'Incoming server (IMAP)')}</span><input required placeholder="mail.example.com:993" value={f.imap} onChange={set('imap')} /></label>
          <label><span>{t('送信サーバー (SMTP)', 'Outgoing server (SMTP)')}</span><input placeholder="mail.example.com:465" value={f.smtp} onChange={set('smtp')} /></label>
          <label><span>{t('ユーザー名（アドレスと違う場合）', 'User name (if not the address)')}</span><input autoComplete="off" value={f.login} onChange={set('login')} /></label>
        </>
      )}
      <p className="hint">{t('パスワードは暗号化してサーバーに保存します。追加する前に、受信と送信の両方に接続できるか確認します。', 'The password is stored encrypted on the server. Both servers are checked before the address is added.')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="buttons">
        {onCancel && <button type="button" className="text" onClick={onCancel}>{t('キャンセル', 'Cancel')}</button>}
        <button type="submit" className="primary" disabled={busy}>{busy ? t('確認しています…', 'Checking…') : t('追加', 'Add')}</button>
      </div>
    </form>
  )
}

function AccountCard({ a }: { a: Account }) {
  const me = useMe().data!
  const [f, setF] = useState({ name: a.name, signature: a.signature, password: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dirty = f.name !== a.name || f.signature !== a.signature || !!f.password
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('PATCH', `/api/accounts/${a.id}`, f)
      setF({ ...f, password: '' })
      await reloadAll()
      ui.getState().notify(t('設定を保存しました。', 'Settings saved.'))
    } catch (x) {
      setError((x as Error).message)
    }
    setBusy(false)
  }
  const remove = () =>
    ui.getState().open({
      kind: 'confirm', title: t('アドレスの登録を解除', 'Remove address'), ok: t('登録を解除', 'Remove'),
      text: t(`${a.address} の登録を解除しますか？ メールサーバー上のメールは消えません。`, `Remove ${a.address}? Mail on the server is not deleted.`),
      run: async () => {
        try {
          await api('DELETE', `/api/accounts/${a.id}`)
        } catch (x) {
          showError(x)
        }
        reloadAll()
      },
    })
  return (
    <form className="card" onSubmit={save}>
      <h3><span className={`dot ${accountHue(me.accounts, a.id)}`} />{a.address}<span className="grow" /><IconButton icon="delete" label={t('登録を解除', 'Remove')} onClick={remove} /></h3>
      <label><span>{t('名前', 'Name')}</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label><span>{t('署名', 'Signature')}</span><textarea rows={3} value={f.signature} onChange={(e) => setF({ ...f, signature: e.target.value })} /></label>
      <label><span>{t('新しいパスワード', 'New password')}</span><input type="password" autoComplete="new-password" placeholder={t('変更するときだけ入力', 'Only to change it')} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
      <p className="hint">IMAP {a.server.imap.host}:{a.server.imap.port} / SMTP {a.server.smtp.host}:{a.server.smtp.port}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {dirty && <div className="buttons"><button type="submit" className="primary" disabled={busy}>{t('保存', 'Save')}</button></div>}
    </form>
  )
}

function Choice<K extends keyof Settings>({ name, title, options, hint }: { name: K; title: string; options: [Settings[K], string][]; hint?: string }) {
  const settings = useSettings()
  return (
    <fieldset>
      <legend>{title}{hint && <small>{hint}</small>}</legend>
      <div>{options.map(([v, label]) => <label key={String(v)}><input type="radio" name={name} checked={settings[name] === v} onChange={() => saveSettings({ [name]: v })} />{label}</label>)}</div>
    </fieldset>
  )
}

function General() {
  return (
    <>
      <Choice name="theme" title={t('テーマ', 'Theme')} options={[['system', t('端末の設定に合わせる', 'Match the device')], ['light', t('ライト', 'Light')], ['dark', t('ダーク', 'Dark')]]} />
      <Choice name="density" title={t('表示密度', 'Density')} options={[['default', t('デフォルト（添付ファイルを表示）', 'Default (shows attachments)')], ['comfortable', t('標準', 'Comfortable')], ['compact', t('最小', 'Compact')]]} />
      <Choice name="pageSize" title={t('1 ページの表示件数', 'Conversations per page')} options={[[25, '25'], [50, '50'], [100, '100']]} />
      <Choice name="images" title={t('外部画像', 'Remote images')} options={[['ask', t('表示する前に確認する', 'Ask before displaying')], ['always', t('常に表示する', 'Always display')]]} hint={t('外部画像を表示すると、メールを開いたことが送信者に伝わる場合があります。', 'Displaying remote images can tell the sender that you opened the mail.')} />
      <Choice name="undoSeconds" title={t('送信取り消し', 'Undo send')} options={[[0, t('使わない', 'Off')], [5, t('5 秒', '5 seconds')], [10, t('10 秒', '10 seconds')], [30, t('30 秒', '30 seconds')]]} />
      <Choice name="replyAll" title={t('既定の返信', 'Default reply')} options={[[false, t('返信', 'Reply')], [true, t('全員に返信', 'Reply all')]]} />
    </>
  )
}

function Accounts() {
  const me = useMe().data!
  return (
    <div className="cards">
      {me.accounts.map((a) => <AccountCard key={a.id} a={a} />)}
      <button type="button" className="outline" onClick={() => ui.getState().open({ kind: 'account' })}><Icon name="add" />{t('メールアドレスを追加', 'Add a mail address')}</button>
    </div>
  )
}

function Labels() {
  const me = useMe().data!
  const folders = useFolders().data
  return (
    <div className="cards">
      {me.accounts.map((a) => (
        <section key={a.id} className="card">
          <h3><span className={`dot ${accountHue(me.accounts, a.id)}`} />{a.address}<span className="grow" /><small>{t(`受信トレイの未読 ${unreadCount(folders, 'inbox', a.id)} 件`, `${unreadCount(folders, 'inbox', a.id)} unread in Inbox`)}</small></h3>
          {labelsOf(folders?.folders[a.id]).map((f) => (
            <div key={f.name} className="label-row"><Icon name="label" /><span className="grow">{f.label}</span><small>{t(`${f.total} 件`, `${f.total} messages`)}</small>
              <IconButton icon="edit" label={t('名前を変更', 'Rename')} onClick={() => promptFolder(a.id, f)} /><IconButton icon="delete" label={t('削除', 'Delete')} onClick={() => confirmDeleteFolder(a.id, f)} /></div>
          ))}
          <button type="button" className="text" onClick={() => promptFolder(a.id)}>{t('新しいラベルを作成', 'Create new label')}</button>
        </section>
      ))}
    </div>
  )
}

const tabs = { general: t('全般', 'General'), accounts: t('メールアドレス', 'Mail addresses'), labels: t('ラベル', 'Labels') }

export function SettingsView() {
  const route = useRoute()
  const tab = route.label && route.label in tabs ? (route.label as keyof typeof tabs) : 'general'
  return (
    <>
      <div className="toolbar"><IconButton icon="arrow_back" label={t('受信トレイに戻る', 'Back to Inbox')} onClick={() => go({ view: 'inbox' })} /><h1>{t('設定', 'Settings')}</h1></div>
      <div className="tabs plain" role="tablist">
        {Object.entries(tabs).map(([k, label]) => <a key={k} role="tab" aria-selected={k === tab} className={`tab ${k === tab ? 'active' : ''}`} href={href({ view: 'settings', label: k })}><span>{label}</span></a>)}
      </div>
      <div className="settings">{tab === 'general' ? <General /> : tab === 'accounts' ? <Accounts /> : <Labels />}</div>
    </>
  )
}

const shortcuts: [string, string][] = [
  ['c', t('新規作成', 'Compose')], ['/', t('検索', 'Search')], ['j / k', t('次 / 前のスレッド', 'Next / previous conversation')], ['o, Enter', t('開く', 'Open')], ['u', t('一覧に戻る', 'Back to list')],
  ['x', t('選択', 'Select')], ['s', t('スターを付ける / 外す', 'Star / unstar')], ['e', t('アーカイブ', 'Archive')], ['#', t('削除', 'Delete')], ['!', t('迷惑メールを報告', 'Report spam')],
  ['r', t('返信', 'Reply')], ['a', t('全員に返信', 'Reply all')], ['f', t('転送', 'Forward')], ['Shift + I', t('既読にする', 'Mark as read')], ['Shift + U', t('未読にする', 'Mark as unread')],
  ['g → i', t('受信トレイ', 'Inbox')], ['g → s', t('スター付き', 'Starred')], ['g → t', t('送信済み', 'Sent')], ['g → d', t('下書き', 'Drafts')], ['g → a', t('すべてのメール', 'All mail')], ['Ctrl + Enter', t('送信', 'Send')], ['?', t('この一覧', 'This list')],
]

export function Dialogs() {
  const { dialog, open } = ui()
  const close = () => open(undefined)
  if (!dialog) return null
  if (dialog.kind === 'account') return <Modal title={t('メールアドレスを追加', 'Add a mail address')} onClose={close}><AccountForm onDone={close} onCancel={close} /></Modal>
  if (dialog.kind === 'shortcuts')
    return <Modal title={t('キーボード ショートカット', 'Keyboard shortcuts')} onClose={close} wide><dl className="shortcuts">{shortcuts.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl><div className="buttons"><button type="button" className="text" onClick={close}>{t('閉じる', 'Close')}</button></div></Modal>
  if (dialog.kind === 'confirm')
    return <Modal title={dialog.title} onClose={close}><p>{dialog.text}</p><div className="buttons"><button type="button" className="text" onClick={close}>{t('キャンセル', 'Cancel')}</button><button type="button" className="primary" autoFocus onClick={() => { close(); dialog.run() }}>{dialog.ok}</button></div></Modal>
  return (
    <Modal title={dialog.title} onClose={close}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get('value')).trim(); if (v) { close(); dialog.run(v) } }}>
        <label><span>{dialog.label}</span><input name="value" defaultValue={dialog.value} autoFocus autoComplete="off" /></label>
        <div className="buttons"><button type="button" className="text" onClick={close}>{t('キャンセル', 'Cancel')}</button><button type="submit" className="primary">{dialog.ok}</button></div>
      </form>
    </Modal>
  )
}
