import add from '@material-symbols/svg-400/outlined/add.svg?raw'
import archive from '@material-symbols/svg-400/outlined/archive.svg?raw'
import arrow_back from '@material-symbols/svg-400/outlined/arrow_back.svg?raw'
import arrow_drop_down from '@material-symbols/svg-400/outlined/arrow_drop_down.svg?raw'
import attach_file from '@material-symbols/svg-400/outlined/attach_file.svg?raw'
import check from '@material-symbols/svg-400/outlined/check.svg?raw'
import check_box from '@material-symbols/svg-400/outlined/check_box-fill.svg?raw'
import check_box_blank from '@material-symbols/svg-400/outlined/check_box_outline_blank.svg?raw'
import chevron_left from '@material-symbols/svg-400/outlined/chevron_left.svg?raw'
import chevron_right from '@material-symbols/svg-400/outlined/chevron_right.svg?raw'
import close from '@material-symbols/svg-400/outlined/close.svg?raw'
import close_fullscreen from '@material-symbols/svg-400/outlined/close_fullscreen.svg?raw'
import del from '@material-symbols/svg-400/outlined/delete.svg?raw'
import delete_forever from '@material-symbols/svg-400/outlined/delete_forever.svg?raw'
import docs from '@material-symbols/svg-400/outlined/description.svg?raw'
import download from '@material-symbols/svg-400/outlined/download.svg?raw'
import draft from '@material-symbols/svg-400/outlined/draft.svg?raw'
import drafts from '@material-symbols/svg-400/outlined/drafts.svg?raw'
import edit from '@material-symbols/svg-400/outlined/edit.svg?raw'
import expand_less from '@material-symbols/svg-400/outlined/keyboard_arrow_up.svg?raw'
import expand_more from '@material-symbols/svg-400/outlined/keyboard_arrow_down.svg?raw'
import bold from '@material-symbols/svg-400/outlined/format_bold.svg?raw'
import clear from '@material-symbols/svg-400/outlined/format_clear.svg?raw'
import text from '@material-symbols/svg-400/outlined/format_color_text.svg?raw'
import italic from '@material-symbols/svg-400/outlined/format_italic.svg?raw'
import list_bulleted from '@material-symbols/svg-400/outlined/format_list_bulleted.svg?raw'
import list_numbered from '@material-symbols/svg-400/outlined/format_list_numbered.svg?raw'
import quote from '@material-symbols/svg-400/outlined/format_quote.svg?raw'
import strike from '@material-symbols/svg-400/outlined/format_strikethrough.svg?raw'
import underline from '@material-symbols/svg-400/outlined/format_underlined.svg?raw'
import forward from '@material-symbols/svg-400/outlined/forward.svg?raw'
import image from '@material-symbols/svg-400/outlined/image.svg?raw'
import inbox from '@material-symbols/svg-400/outlined/inbox.svg?raw'
import inbox_fill from '@material-symbols/svg-400/outlined/inbox-fill.svg?raw'
import indeterminate from '@material-symbols/svg-400/outlined/indeterminate_check_box-fill.svg?raw'
import keyboard from '@material-symbols/svg-400/outlined/keyboard.svg?raw'
import label from '@material-symbols/svg-400/outlined/label.svg?raw'
import label_fill from '@material-symbols/svg-400/outlined/label-fill.svg?raw'
import link from '@material-symbols/svg-400/outlined/link.svg?raw'
import logout from '@material-symbols/svg-400/outlined/logout.svg?raw'
import mail from '@material-symbols/svg-400/outlined/mail.svg?raw'
import unread from '@material-symbols/svg-400/outlined/mark_email_unread.svg?raw'
import menu from '@material-symbols/svg-400/outlined/menu.svg?raw'
import minimize from '@material-symbols/svg-400/outlined/minimize.svg?raw'
import more_horiz from '@material-symbols/svg-400/outlined/more_horiz.svg?raw'
import more_vert from '@material-symbols/svg-400/outlined/more_vert.svg?raw'
import move from '@material-symbols/svg-400/outlined/drive_file_move.svg?raw'
import open_in_full from '@material-symbols/svg-400/outlined/open_in_full.svg?raw'
import open_in_new from '@material-symbols/svg-400/outlined/open_in_new.svg?raw'
import pdf from '@material-symbols/svg-400/outlined/picture_as_pdf.svg?raw'
import refresh from '@material-symbols/svg-400/outlined/refresh.svg?raw'
import reply from '@material-symbols/svg-400/outlined/reply.svg?raw'
import reply_all from '@material-symbols/svg-400/outlined/reply_all.svg?raw'
import report from '@material-symbols/svg-400/outlined/report.svg?raw'
import search from '@material-symbols/svg-400/outlined/search.svg?raw'
import send from '@material-symbols/svg-400/outlined/send.svg?raw'
import settings from '@material-symbols/svg-400/outlined/settings.svg?raw'
import stacked_email from '@material-symbols/svg-400/outlined/stacked_email.svg?raw'
import star from '@material-symbols/svg-400/outlined/star.svg?raw'
import star_fill from '@material-symbols/svg-400/outlined/star-fill.svg?raw'
import tune from '@material-symbols/svg-400/outlined/tune.svg?raw'
import unarchive from '@material-symbols/svg-400/outlined/unarchive.svg?raw'
import warning from '@material-symbols/svg-400/outlined/warning.svg?raw'

const icons = {
  add, archive, arrow_back, arrow_drop_down, attach_file, bold, check, check_box, check_box_blank, chevron_left, chevron_right,
  clear, close, close_fullscreen, delete: del, delete_forever, docs, download, draft, drafts, edit, expand_less, expand_more,
  forward, image, inbox, inbox_fill, indeterminate, italic, keyboard, label, label_fill, link, list_bulleted, list_numbered,
  logout, mail, menu, minimize, more_horiz, more_vert, move, open_in_full, open_in_new, pdf, quote, refresh, reply, reply_all,
  report, search, send, settings, stacked_email, star, star_fill, strike, text, tune, unarchive, underline, unread, warning,
}
export type IconName = keyof typeof icons

const paths = Object.fromEntries(Object.entries(icons).map(([k, v]) => [k, /<path d="([^"]+)"/.exec(v)?.[1] ?? '']))

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 -960 960 960" aria-hidden="true">
      <path d={paths[name]} fill="currentColor" />
    </svg>
  )
}

export function IconButton(props: {
  icon: IconName; label: string; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void
  size?: number; disabled?: boolean; className?: string; active?: boolean; tabIndex?: number
}) {
  return (
    <button
      type="button" className={`icon-button ${props.active ? 'active' : ''} ${props.className ?? ''}`} aria-label={props.label}
      data-tip={props.label} disabled={props.disabled} onClick={props.onClick} tabIndex={props.tabIndex}
    >
      <Icon name={props.icon} size={props.size} />
    </button>
  )
}
