const ja = navigator.language.toLowerCase().startsWith('ja')

/** Picks the text for the browser language. */
export const t = (japanese: string, english: string) => (ja ? japanese : english)

export const locale = ja ? 'ja-JP' : navigator.language
document.documentElement.lang = ja ? 'ja' : 'en'

const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
const numeric = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' })
const full = new Intl.DateTimeFormat(locale, {
  year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit',
})

export function listDate(value: string) {
  const d = new Date(value)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return time.format(d)
  return d.getFullYear() === now.getFullYear() ? monthDay.format(d) : numeric.format(d)
}

export const fullDate = (value: string) => full.format(new Date(value))

export function relativeDate(value: string) {
  const minutes = (Date.now() - new Date(value).getTime()) / 60000
  if (minutes < 1 || minutes > 60 * 24 * 14) return ''
  const f = new Intl.RelativeTimeFormat(locale)
  if (minutes < 60) return f.format(-Math.floor(minutes), 'minute')
  if (minutes < 60 * 24) return f.format(-Math.floor(minutes / 60), 'hour')
  return f.format(-Math.floor(minutes / 60 / 24), 'day')
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
