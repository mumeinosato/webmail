import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Account, Address } from './api'
import { useMe } from './data'
import { t } from './i18n'
import { Icon } from './icons'
import type { IconName } from './icons'
import { ui } from './ui'

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.codePointAt(0)!) >>> 0, 7)
const avatarColors = ['#7b1fa2', '#c2185b', '#00796b', '#0288d1', '#5d4037', '#455a64', '#689f38', '#f57c00', '#512da8', '#d32f2f', '#0097a7', '#303f9f']

export function Avatar({ who, size = 40 }: { who: Address; size?: number }) {
  const initial = [...(who.name.replace(/^["'\s(]+/, '') || who.email || '?')][0].toUpperCase()
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.5, background: avatarColors[hash(who.email.toLowerCase()) % avatarColors.length] }} aria-hidden="true">
      {initial}
    </span>
  )
}

/** Each registered address keeps one color everywhere. */
export const accountHue = (accounts: Account[], id: number) => `tag-${Math.max(0, accounts.findIndex((a) => a.id === id)) % 8}`

export function AccountTag({ id }: { id: number }) {
  const accounts = useMe().data?.accounts ?? []
  const a = accounts.find((x) => x.id === id)
  if (!a) return null
  return <span className={`tag ${accountHue(accounts, id)}`} title={a.address}>{shortAddress(accounts, a)}</span>
}

/** The part of an address that tells it apart from the user's other addresses. */
export function shortAddress(accounts: Account[], a: Account) {
  const [local, domain] = a.address.split('@')
  const others = accounts.filter((x) => x.id !== a.id)
  if (others.every((x) => x.address.split('@')[0] !== local)) return local
  return others.every((x) => x.address.split('@')[1] !== domain) ? domain : a.address
}

export function Checkbox({ state, label, onClick }: { state: boolean | 'some'; label: string; onClick: (e: React.MouseEvent) => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={state === 'some' ? 'mixed' : state} aria-label={label} data-tip={label}
      className={`icon-button checkbox ${state ? 'on' : ''}`} onClick={onClick}>
      <Icon name={state === 'some' ? 'indeterminate' : state ? 'check_box' : 'check_box_blank'} />
    </button>
  )
}

export type Item = { label: ReactNode; icon?: IconName; run?: () => void; href?: string; checked?: boolean; disabled?: boolean; key?: string } | 'line' | { heading: string }

/** A menu below its button, or at a point for context menus. */
export function Menu({ items, onClose, at, align = 'left', children }: {
  items?: Item[]; onClose: () => void; at?: { x: number; y: number }; align?: 'left' | 'right'; children?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const el = ref.current!
    const r = el.getBoundingClientRect()
    if (at) {
      el.style.left = `${Math.max(4, Math.min(at.x, innerWidth - r.width - 8))}px`
      el.style.top = `${Math.max(4, Math.min(at.y, innerHeight - r.height - 8))}px`
    } else if (r.bottom > innerHeight - 4 && r.top > r.height + 60) {
      el.classList.add('up')
    }
    if (!children) el.querySelector<HTMLElement>('[role=menuitem]:not([disabled])')?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) {
        close.current()
        // The button that opened the menu would open it again.
        if (ref.current?.parentElement?.contains(e.target as Node)) addEventListener('click', (c) => c.stopPropagation(), { capture: true, once: true })
      }
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close.current()
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !children) {
        const list = [...ref.current!.querySelectorAll<HTMLElement>('[role=menuitem]:not([disabled])')]
        const i = list.indexOf(document.activeElement as HTMLElement)
        list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const blur = () => close.current() // a click inside a message frame
    addEventListener('mousedown', down, true)
    addEventListener('keydown', key, true)
    addEventListener('blur', blur)
    return () => {
      removeEventListener('mousedown', down, true)
      removeEventListener('keydown', key, true)
      removeEventListener('blur', blur)
    }
  }, [])
  return (
    <div ref={ref} className={`menu ${at ? 'fixed' : align}`} role={children ? 'dialog' : 'menu'}>
      {children}
      {items?.map((it, i) =>
        it === 'line' ? <hr key={i} /> : 'heading' in it ? <div key={i} className="menu-heading">{it.heading}</div> : (
          <button key={i} type="button" role="menuitem" disabled={it.disabled}
            onClick={() => { onClose(); if (it.href) open(it.href, '_blank', 'noopener'); it.run?.() }}>
            <span className="menu-icon">{it.icon ? <Icon name={it.icon} /> : it.checked ? <Icon name="check" /> : null}</span>
            <span className="menu-label">{it.label}</span>
            {it.key && <kbd>{it.key}</kbd>}
          </button>
        ))}
    </div>
  )
}

export function MenuButton({ icon, label, items, align, disabled }: { icon: IconName; label: string; items: () => Item[]; align?: 'left' | 'right'; disabled?: boolean }) {
  const [show, setShow] = useState(false)
  return (
    <span className="menu-anchor">
      <button type="button" className={`icon-button ${show ? 'active' : ''}`} aria-label={label} data-tip={show ? undefined : label} aria-haspopup="menu" aria-expanded={show} disabled={disabled} onClick={() => setShow(true)}>
        <Icon name={icon} />
      </button>
      {show && <Menu items={items()} align={align} onClose={() => setShow(false)} />}
    </span>
  )
}

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} onCancel={(e) => { e.preventDefault(); onClose() }} onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.target === ref.current && onClose()}>
      <div className="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  )
}

export function Snackbar() {
  const snack = ui((s) => s.snack)
  const dismiss = ui((s) => s.dismiss)
  return (
    <div className="snack-area" role="status">
      {snack && (
        <div className="snack" key={snack.id}>
          <span>{snack.text}</span>
          {snack.action && <button type="button" onClick={() => { dismiss(snack.id); snack.action!.run() }}>{snack.action.label}</button>}
          {!snack.sticky && <button type="button" className="snack-close" aria-label={t('閉じる', 'Close')} onClick={() => dismiss(snack.id)}><Icon name="close" size={18} /></button>}
        </div>
      )}
    </div>
  )
}

export const Spinner = () => <div className="spinner" role="progressbar" aria-label={t('読み込み中', 'Loading')} />
