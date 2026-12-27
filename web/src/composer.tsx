import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Address } from './api'
import { Avatar, Menu, MenuButton } from './common'
import { accountOf, closeDraft, compose, discardDraft, scheduleSave, send, signatureHTML } from './compose'
import type { Draft } from './compose'
import { searchContacts, useMe } from './data'
import { sanitizeFragment, showAddress } from './html'
import { fileSize, t } from './i18n'
import { Icon, IconButton } from './icons'
import { ui } from './ui'

const validEmail = (s: string) => /^[^\s@<>,;"]+@[^\s@<>,;"]+$/.test(s)

function parseAddresses(text: string): Address[] {
  return text.split(/[,;\n]+(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^(.*?)<([^<>]+)>$/.exec(s)
    return m ? { name: m[1].trim().replace(/^"|"$/g, ''), email: m[2].trim() } : { name: '', email: s }
  })
}

function AddressField({ label, list, onChange, autoFocus, children }: { label: string; list: Address[]; onChange: (l: Address[]) => void; autoFocus?: boolean; children?: React.ReactNode }) {
  const [text, setText] = useState('')
  const [found, setFound] = useState<Address[]>([])
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (autoFocus) input.current?.focus() }, [])
  useEffect(() => {
    if (!text.trim()) return setFound([])
    let live = true
    const timer = setTimeout(() => {
      searchContacts(text.trim()).then((l) => {
        if (!live) return
        setFound(l.filter((a) => !list.some((x) => x.email.toLowerCase() === a.email.toLowerCase())))
        setIndex(0)
      }, () => {})
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [text])
  const add = (items: Address[]) => {
    if (items.length) onChange([...list, ...items.filter((a) => !list.some((x) => x.email.toLowerCase() === a.email.toLowerCase()))])
    setText('')
    setFound([])
  }
  return (
    <div className="address-field" onClick={() => input.current?.focus()}>
      <span className="field-label">{label}</span>
      <div className="address-list">
        {list.map((a, i) => (
          <span key={a.email + i} className={`address ${validEmail(a.email) ? '' : 'invalid'}`} title={showAddress(a)}>
            {validEmail(a.email) ? <Avatar who={a} size={20} /> : <Icon name="warning" size={16} />}<span>{a.name || a.email}</span>
            <button type="button" aria-label={t(`${a.email} を削除`, `Remove ${a.email}`)} onClick={() => onChange(list.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button>
          </span>
        ))}
        <input ref={input} value={text} aria-label={label} autoComplete="off" onChange={(e) => (/[,;]$/.test(e.target.value) ? add(parseAddresses(e.target.value)) : setText(e.target.value))}
          onPaste={(e) => {
            const s = e.clipboardData.getData('text')
            if (/@.*[,;\n]/.test(s)) { e.preventDefault(); add(parseAddresses(s)) }
          }}
          onBlur={() => setTimeout(() => { if (document.activeElement !== input.current && input.current?.value.trim()) add(parseAddresses(input.current.value)) }, 150)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' && found.length) { e.preventDefault(); setIndex((index + 1) % found.length) }
            else if (e.key === 'ArrowUp' && found.length) { e.preventDefault(); setIndex((index - 1 + found.length) % found.length) }
            else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || (e.key === 'Tab' && text.trim())) {
              if (text.trim()) { e.preventDefault(); add(found[index] ? [found[index]] : parseAddresses(text)) }
            } else if (e.key === 'Backspace' && !text && list.length) onChange(list.slice(0, -1))
            else if (e.key === 'Escape' && found.length) { e.stopPropagation(); setFound([]) }
          }} />
      </div>
      {children}
      {found.length > 0 && (
        <div className="suggest" role="listbox">
          {found.map((a, i) => (
            <button key={a.email} type="button" role="option" aria-selected={i === index} className={i === index ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); add([a]) }}>
              <Avatar who={a} size={32} /><span><b>{a.name || a.email}</b><small>{a.email}</small></span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const palette = ['#000000', '#5f6368', '#d93025', '#e8710a', '#f9ab00', '#188038', '#1a73e8', '#9334e6']

function Format({ run }: { run: (cmd: string, value?: string) => void }) {
  const [colors, setColors] = useState(false)
  const b = (icon: Parameters<typeof IconButton>[0]['icon'], label: string, cmd: string, value?: string) => (
    <span onMouseDown={(e) => e.preventDefault()}><IconButton icon={icon} label={label} onClick={() => run(cmd, value)} /></span>
  )
  return (
    <div className="format" role="toolbar" aria-label={t('書式', 'Formatting')}>
      {b('bold', t('太字 (Ctrl+B)', 'Bold (Ctrl+B)'), 'bold')}
      {b('italic', t('斜体 (Ctrl+I)', 'Italic (Ctrl+I)'), 'italic')}
      {b('underline', t('下線 (Ctrl+U)', 'Underline (Ctrl+U)'), 'underline')}
      {b('strike', t('取り消し線', 'Strikethrough'), 'strikeThrough')}
      <span className="menu-anchor" onMouseDown={(e) => e.preventDefault()}>
        <IconButton icon="text" label={t('文字の色', 'Text color')} onClick={() => setColors(true)} />
        {colors && <Menu onClose={() => setColors(false)}><div className="palette">{palette.map((c) => <button key={c} type="button" aria-label={c} style={{ background: c }} onClick={() => { run('foreColor', c); setColors(false) }} />)}</div></Menu>}
      </span>
      {b('list_numbered', t('番号付きリスト', 'Numbered list'), 'insertOrderedList')}
      {b('list_bulleted', t('箇条書き', 'Bulleted list'), 'insertUnorderedList')}
      {b('quote', t('引用', 'Quote'), 'formatBlock', 'blockquote')}
      {b('clear', t('書式をクリア', 'Remove formatting'), 'removeFormat')}
    </div>
  )
}

export function Composer({ draft: d }: { draft: Draft }) {
  const me = useMe().data!
  const { update } = compose()
  const editor = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const range = useRef<Range>(null)
  const [cc, setCc] = useState(d.cc.length > 0)
  const [bcc, setBcc] = useState(d.bcc.length > 0)
  const [format, setFormat] = useState(true)
  const [over, setOver] = useState(false)
  const inline = d.mode === 'inline'
  const small = d.mode === 'min'

  const change = (patch: Partial<Draft>) => { update(d.key, patch); scheduleSave(d.key) }

  // The editor keeps its own content; React only fills it when it appears.
  useLayoutEffect(() => {
    if (small) return
    editor.current!.innerHTML = d.html
    if (d.focus === 'body') {
      editor.current!.focus()
      getSelection()?.collapse(editor.current, 0)
    }
    if (inline) box.current?.scrollIntoView({ block: 'nearest' })
  }, [small])

  const sync = () => change({ html: editor.current!.innerHTML })
  const keepRange = () => {
    const s = getSelection()
    if (s?.rangeCount && editor.current?.contains(s.anchorNode)) range.current = s.getRangeAt(0).cloneRange()
  }
  const run = (cmd: string, value?: string) => {
    editor.current!.focus()
    // Browsers still have no replacement for execCommand that keeps the undo history.
    document.execCommand('styleWithCSS', false, 'true')
    document.execCommand(cmd, false, value)
    sync()
  }
  const addFiles = (list: Iterable<File>) => {
    const files = [...d.files, ...list]
    const total = files.reduce((n, f) => n + f.size, 0)
    if (total > me.maxMessageBytes) {
      ui.getState().notify(t(`添付ファイルの合計は ${fileSize(me.maxMessageBytes)} までです。`, `Attachments can be up to ${fileSize(me.maxMessageBytes)} in total.`))
      return
    }
    change({ files })
  }
  const insertImage = (file: File) => {
    const r = new FileReader()
    r.onload = () => run('insertHTML', `<img src="${r.result as string}" alt="" style="max-width:100%">`)
    r.readAsDataURL(file)
  }
  const changeAccount = (id: number) => {
    const el = editor.current!
    const signature = signatureHTML(accountOf(id))
    const old = el.querySelector('.wm-signature')
    if (old) old.outerHTML = signature
    else if (signature) el.insertAdjacentHTML('beforeend', `<div><br></div>${signature}`)
    change({ account: id, html: el.innerHTML })
  }
  const addLink = () => {
    keepRange()
    const text = getSelection()?.toString() ?? ''
    ui.getState().open({
      kind: 'prompt', title: t('リンクを挿入', 'Insert link'), label: 'URL', value: 'https://', ok: t('挿入', 'Insert'),
      run: (url) => {
        if (!/^(https?:\/\/|mailto:)/i.test(url)) url = `https://${url}`
        editor.current!.focus()
        if (range.current) {
          getSelection()?.removeAllRanges()
          getSelection()?.addRange(range.current)
        }
        if (text) run('createLink', url)
        else {
          const a = document.createElement('a')
          a.href = a.textContent = url
          run('insertHTML', a.outerHTML)
        }
      },
    })
  }

  const trySend = () => {
    const latest = compose.getState().drafts.find((x) => x.key === d.key)
    if (!latest) return // sent by the first of two clicks
    const all = [...latest.to, ...latest.cc, ...latest.bcc]
    const bad = all.find((a) => !validEmail(a.email))
    const { open, notify } = ui.getState()
    if (!all.length) return notify(t('宛先を 1 つ以上指定してください。', 'Specify at least one recipient.'))
    if (bad) return notify(t(`アドレス「${bad.email}」が正しくありません。`, `The address “${bad.email}” is not valid.`))
    const body = editor.current?.textContent ?? ''
    const mentions = /添付|attach/i.test(body) && !latest.files.length
    if (!latest.subject.trim() || mentions) {
      open({
        kind: 'confirm', title: t('このまま送信しますか？', 'Send anyway?'), ok: t('送信', 'Send'),
        text: mentions ? t('本文に「添付」とありますが、ファイルが添付されていません。', 'The message mentions an attachment, but there is none.') : t('件名が入力されていません。', 'The message has no subject.'),
        run: () => send(d.key),
      })
      return
    }
    send(d.key)
  }
  // Clicking Send may commit an address that is still being typed.
  const sendSoon = () => { (document.activeElement as HTMLElement | null)?.blur(); setTimeout(trySend, 200) }

  const title = d.mode !== 'inline' && d.subject ? d.subject : d.title
  const status = { '': '', saving: t('保存しています…', 'Saving…'), saved: t('下書きに保存しました', 'Draft saved'), failed: t('下書きを保存できませんでした', 'Could not save the draft') }[d.status]
  return (
    <section ref={box} className={`composer ${d.mode} ${over ? 'over' : ''}`} aria-label={title}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendSoon() }
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) closeDraft(d.key)
      }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files) } }}>
      {inline ? <Avatar who={{ name: accountOf(d.account)?.name ?? '', email: accountOf(d.account)?.address ?? '' }} /> : (
        <header onClick={(e) => { if (!(e.target as Element).closest('button')) update(d.key, { mode: small ? 'window' : 'min' }) }}>
          <span className="grow">{title}</span>
          <small>{!small && status}</small>
          <IconButton icon={small ? 'expand_less' : 'minimize'} size={18} label={small ? t('最大化', 'Restore') : t('最小化', 'Minimize')} onClick={() => update(d.key, { mode: small ? 'window' : 'min' })} />
          <IconButton className="wide-only" icon={d.mode === 'full' ? 'close_fullscreen' : 'open_in_full'} size={16} label={d.mode === 'full' ? t('全画面表示を終了', 'Exit full screen') : t('全画面表示', 'Full screen')} onClick={() => update(d.key, { mode: d.mode === 'full' ? 'window' : 'full' })} />
          <IconButton icon="close" size={18} label={t('保存して閉じる', 'Save and close')} onClick={() => closeDraft(d.key)} />
        </header>
      )}
      {!small && (
        <div className="composer-body">
          {me.accounts.length > 1 && (
            <label className="address-field from"><span className="field-label">From</span>
              <select value={d.account} onChange={(e) => changeAccount(Number(e.target.value))}>
                {me.accounts.map((a) => <option key={a.id} value={a.id}>{showAddress({ name: a.name, email: a.address })}</option>)}
              </select>
              {inline && <IconButton icon="open_in_new" size={18} label={t('別ウィンドウで開く', 'Pop out')} onClick={() => update(d.key, { mode: 'window' })} />}
            </label>
          )}
          <AddressField label={t('宛先', 'To')} list={d.to} onChange={(to) => change({ to })} autoFocus={d.focus === 'to'}>
            <span className="cc-links">
              {!cc && <button type="button" onClick={() => setCc(true)}>Cc</button>}
              {!bcc && <button type="button" onClick={() => setBcc(true)}>Bcc</button>}
              {inline && me.accounts.length < 2 && <IconButton icon="open_in_new" size={18} label={t('別ウィンドウで開く', 'Pop out')} onClick={() => update(d.key, { mode: 'window' })} />}
            </span>
          </AddressField>
          {cc && <AddressField label="Cc" list={d.cc} onChange={(v) => change({ cc: v })} autoFocus={!d.cc.length} />}
          {bcc && <AddressField label="Bcc" list={d.bcc} onChange={(v) => change({ bcc: v })} autoFocus={!d.bcc.length} />}
          {!inline && <input className="subject-input" placeholder={t('件名', 'Subject')} aria-label={t('件名', 'Subject')} value={d.subject} onChange={(e) => change({ subject: e.target.value })} />}
          <div className="editor-scroll">
            <div ref={editor} className="editor" contentEditable role="textbox" aria-multiline="true" aria-label={t('メッセージ本文', 'Message body')} suppressContentEditableWarning
              onInput={sync} onBlur={keepRange}
              onPaste={(e) => {
                const image = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'))
                const html = e.clipboardData.getData('text/html')
                if (image && !html) { e.preventDefault(); insertImage(image) }
                else if (html) { e.preventDefault(); run('insertHTML', sanitizeFragment(html)) }
              }} />
            {d.quote && (
              <button type="button" className="ellipsis" aria-label={t('引用を表示', 'Show quoted text')} data-tip={t('引用を表示', 'Show quoted text')}
                onClick={() => { editor.current!.insertAdjacentHTML('beforeend', `<br>${d.quote}`); change({ quote: '', html: editor.current!.innerHTML }) }}><Icon name="more_horiz" size={16} /></button>
            )}
            {d.files.length > 0 && (
              <div className="files">
                {d.files.map((f, i) => (
                  <div key={i}><b>{f.name}</b><small>({fileSize(f.size)})</small><IconButton icon="close" size={16} label={t('添付ファイルを削除', 'Remove attachment')} onClick={() => change({ files: d.files.filter((_, j) => j !== i) })} /></div>
                ))}
              </div>
            )}
          </div>
          {format && <Format run={run} />}
          <footer>
            <button type="button" className="primary send" onClick={sendSoon} data-tip={t('送信 (Ctrl+Enter)', 'Send (Ctrl+Enter)')}>{t('送信', 'Send')}</button>
            <span onMouseDown={(e) => e.preventDefault()}><IconButton icon="text" active={format} label={t('書式設定オプション', 'Formatting options')} onClick={() => setFormat(!format)} /></span>
            <IconButton icon="attach_file" label={t('ファイルを添付', 'Attach files')} onClick={() => picker.current!.click()} />
            <span onMouseDown={(e) => e.preventDefault()}><IconButton icon="link" label={t('リンクを挿入', 'Insert link')} onClick={addLink} /></span>
            <span className="grow" />
            {inline && <small>{status}</small>}
            {inline && <MenuButton icon="more_vert" label={t('その他', 'More')} align="right" items={() => [{ label: t('下書きを保存して閉じる', 'Save draft and close'), run: () => closeDraft(d.key) }]} />}
            <IconButton icon="delete" label={t('下書きを破棄', 'Discard draft')} onClick={() => discardDraft(d.key)} />
            <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files ?? []); e.target.value = '' }} />
          </footer>
        </div>
      )}
    </section>
  )
}

export function ComposeWindows() {
  const drafts = compose((s) => s.drafts).filter((d) => d.mode !== 'inline')
  const full = drafts.some((d) => d.mode === 'full')
  return (
    <>
      {full && <div className="full-scrim" onClick={() => drafts.forEach((d) => d.mode === 'full' && compose.getState().update(d.key, { mode: 'window' }))} />}
      <div className="compose-dock">{[...drafts].reverse().map((d) => <Composer key={d.key} draft={d} />)}</div>
    </>
  )
}
