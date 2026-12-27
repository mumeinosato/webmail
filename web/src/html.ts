import DOMPurify from 'dompurify'
import type { Address, Attachment, Message } from './api'
import { partURL } from './api'

export const escapeHTML = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const forbidden = {
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'svg', 'math', 'video', 'audio'],
  FORBID_ATTR: ['ping', 'autofocus'],
}

const absolute = /^(https?:|mailto:|tel:|cid:|data:image\/)/i

function fixNodes(root: ParentNode) {
  for (const a of root.querySelectorAll('a[href], area[href]')) {
    if (!absolute.test(a.getAttribute('href') ?? '')) a.removeAttribute('href')
    a.setAttribute('target', '_blank')
    a.setAttribute('rel', 'noopener noreferrer')
  }
}

/** Cleans a complete HTML mail. The result keeps its style sheets, so only show it in a frame. */
function sanitizeDocument(html: string) {
  const doc = DOMPurify.sanitize(html, { ...forbidden, WHOLE_DOCUMENT: true, ADD_TAGS: ['style'], RETURN_DOM: true }) as HTMLElement
  fixNodes(doc)
  const body = doc.querySelector('body')
  const styles = [...doc.querySelectorAll('style')].map((s) => s.outerHTML).join('')
  for (const s of body?.querySelectorAll('style') ?? []) s.remove()
  const attrs = ['style', 'bgcolor', 'class', 'dir'].map((n) => (body?.getAttribute(n) ? ` ${n}="${escapeHTML(body.getAttribute(n)!)}"` : '')).join('')
  return { styles, attrs, body: body?.innerHTML ?? '' }
}

/** Cleans HTML for the editor. Style sheets are dropped because they would affect the whole page. */
export function sanitizeFragment(html: string) {
  const el = DOMPurify.sanitize(html, {
    ...forbidden, FORBID_TAGS: [...forbidden.FORBID_TAGS, 'style'], FORBID_ATTR: [...forbidden.FORBID_ATTR, 'id'], RETURN_DOM: true,
  }) as HTMLElement
  fixNodes(el)
  for (const n of el.querySelectorAll<HTMLElement>('[style]')) {
    // Quoted mail must not cover the page around the editor.
    n.style.removeProperty('position')
    n.style.removeProperty('z-index')
  }
  return el.innerHTML
}

const reURL = /\bhttps?:\/\/[^\s<>"'「」『』（）、。]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g

function linkify(line: string) {
  let out = ''
  let last = 0
  for (const m of line.matchAll(reURL)) {
    const s = m[0].replace(/[.,;:!?)\]]+$/, '')
    const url = s.startsWith('http') ? s : `mailto:${s}`
    out += `${escapeHTML(line.slice(last, m.index))}<a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(s)}</a>`
    last = m.index + s.length
  }
  return out + escapeHTML(line.slice(last))
}

export function textToHTML(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').trimEnd().split('\n')
  let out = ''
  let depth = 0
  for (const raw of lines) {
    const quote = /^(?:> ?)+/.exec(raw)?.[0] ?? ''
    const d = (quote.match(/>/g) ?? []).length
    for (; depth < d; depth++) out += '<blockquote class="gmail_quote">'
    for (; depth > d; depth--) out += '</blockquote>'
    out += `<div>${linkify(raw.slice(quote.length)) || '<br>'}</div>`
  }
  return out + '</blockquote>'.repeat(depth)
}

const inlineImage = (list: Attachment[], cid: string) => {
  let id = cid
  try {
    id = decodeURIComponent(cid)
  } catch { /* keep as is */ }
  return list.find((a) => a.cid === id)
}

const cidPattern = /cid:([^"'()\s>]+)/gi

export type Rendered = { srcdoc: string; hasRemote: boolean; hasQuote: boolean; themed: boolean }

const quoteSelector = 'blockquote[type=cite], .gmail_quote, .gmail_quote_container, .moz-cite-prefix, #divRplyFwdMsg, .yahoo_quoted'

/** Builds the document for the message frame. Scripts never run there. */
export function renderMessage(account: number, m: Message, images: boolean, dark: boolean): Rendered {
  const plain = m.body.every((p) => p.type === 'text')
  let styles = ''
  let attrs = ''
  const bodies = m.body.map((p) => {
    if (p.type === 'text') return `<div class="wm-text">${textToHTML(p.body)}</div>`
    const doc = sanitizeDocument(p.body)
    styles += doc.styles
    attrs ||= doc.attrs
    return doc.body
  })
  const used = new Set<Attachment>()
  const resolve = (s: string) =>
    s.replace(cidPattern, (all, cid: string) => {
      const a = inlineImage(m.attachments, cid)
      if (!a) return all
      used.add(a)
      return location.origin + partURL(account, a).replace(/&/g, '&amp;')
    })
  let body = resolve(bodies.join('<hr>'))
  // Inline images that the text does not mention are shown at the end.
  for (const a of m.attachments)
    if (a.inline && !used.has(a)) body += `<p><img alt="${escapeHTML(a.name)}" src="${location.origin + partURL(account, a).replace(/&/g, '&amp;')}"></p>`

  const hasRemote = /(?:src|srcset|background|poster)\s*=\s*["']?\s*https?:|url\(\s*(?:&quot;|["'])?\s*https?:|@import/i.test(
    (body + styles + attrs).replaceAll(location.origin, ''),
  )
  const probe = new DOMParser().parseFromString(body, 'text/html')
  const quotes = probe.querySelector(quoteSelector)
  // Hiding is only useful when something else remains.
  const hasQuote = !!quotes && (() => {
    probe.querySelectorAll(quoteSelector).forEach((n) => n.remove())
    return !!probe.body.textContent?.trim()
  })()

  const remote = images ? ' https: http:' : ''
  const policy = `default-src 'none'; img-src ${location.origin} data:${remote}; style-src 'unsafe-inline'${images ? ' https:' : ''}; font-src data:${remote}`
  // A mail that sets its own colors is made for a white page. Others can follow the theme.
  const themed = plain || !/color|background/i.test(styles + attrs + body.replace(/>[^<]*/g, '>'))
  const colors = themed && dark ? 'body{color:#e3e3e3;background:transparent}a{color:#a8c7fa}' : 'body{color:#222}a{color:#1155cc}'
  const srcdoc = `<!doctype html><html${hasQuote ? ' class="wm-hide"' : ''}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<style>html{color-scheme:${themed && dark ? 'dark' : 'light'};overflow-y:hidden}body{margin:0;font:14px/1.5 Roboto,Arial,"Hiragino Sans","Noto Sans JP","Yu Gothic UI",Meiryo,sans-serif;overflow-wrap:anywhere}
img{max-width:100%}pre{white-space:pre-wrap}blockquote.gmail_quote{margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex}${colors}
.wm-hide :is(${quoteSelector}){display:none!important}</style>${styles}</head><body${resolve(attrs)}>${body}</body></html>`
  return { srcdoc, hasRemote, hasQuote, themed }
}

async function toDataURL(url: string) {
  const blob = await (await fetch(url)).blob()
  return new Promise<string>((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(r.result as string)
    r.onerror = () => fail(r.error)
    r.readAsDataURL(blob)
  })
}

/** Returns the body for quoting or editing, with inline images embedded. */
export async function editableBody(account: number, m: Message) {
  let html = m.body.map((p) => (p.type === 'text' ? textToHTML(p.body) : sanitizeDocument(p.body).body)).join('<br>')
  for (const [all, cid] of [...html.matchAll(cidPattern)]) {
    const a = inlineImage(m.attachments, cid)
    if (a) html = html.replaceAll(all, await toDataURL(partURL(account, a)))
  }
  return sanitizeFragment(html)
}

const blocks = new Set(['DIV', 'P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'HR'])

/** The plain text alternative of an HTML message. */
export function htmlToText(html: string) {
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/[ \t\r\n]+/g, ' ')
    if (!(node instanceof Element)) return ''
    if (node.tagName === 'BR') return '\n'
    if (node.tagName === 'IMG') return node.getAttribute('alt') ?? ''
    let s = [...node.childNodes].reduce((acc, c) => {
      const next = walk(c)
      const block = c instanceof Element && blocks.has(c.tagName)
      return acc + (block && acc && !acc.endsWith('\n') ? '\n' : '') + next
    }, '')
    if (node.tagName === 'A') {
      const url = node.getAttribute('href') ?? ''
      if (/^https?:/.test(url) && !s.includes(url) && s.trim()) s += ` <${url}>`
    }
    if (node.tagName === 'LI') s = `- ${s}`
    if (node.tagName === 'BLOCKQUOTE') s = s.trimEnd().split('\n').map((l) => `> ${l}`).join('\n')
    if (blocks.has(node.tagName) && !s.endsWith('\n')) s += '\n'
    return s
  }
  return walk(new DOMParser().parseFromString(html, 'text/html').body).replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').trimEnd() + '\n'
}

export const showAddress = (a: Address) => (a.name ? `${a.name} <${a.email}>` : a.email)
