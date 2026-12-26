import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { bulk, removeNodeLink, report, saved, useStore, type Item, type Mark } from './store'
import { replaceWebLink, webAddress } from './webAddress'
import { textOffset, writeClipboard } from './linkClipboard'
import { useNavigation } from './Navigation'
import './webLinks.css'

type Box = { left: number; top: number; bottom: number }
interface LinkEdit {
  node: Item
  field?: 'content' | 'note'
  from: number
  to: number
  href?: string
  box: Box
  arrow?: { left: number; top: number }
  restore?: () => void
}
const LinkContext = createContext<(edit: LinkEdit) => void>(() => {})
export const useEditLink = () => useContext(LinkContext)

// Resolve the exact label after pending text edits have shifted its range.
// At an adjacent pair prefer the link starting at the caret over the previous one.
export function useLinkShortcut() {
  const open = useEditLink()
  const nav = useNavigation()
  return async (
    id: string,
    field: 'content' | 'note',
    text: string,
    from: number,
    to: number,
    box: Box,
    focused: () => boolean,
    hold: (active: boolean) => void,
  ) => {
    await saved()
    if (!focused() || document.querySelector('dialog[open]')) return
    const node = useStore.getState().nodes.get(id)
    if (!node || node[field] !== text) return report('笔记已变化，请重新选择文字。')
    const marks = field === 'content' ? node.meta.marks : node.meta.note_links
    const link =
      marks?.find((m) => m.style === 'link' && m.from <= from && m.to > from && m.to >= to) ??
      (from === to ? marks?.find((m) => m.style === 'link' && m.to === from) : undefined)
    if (from === to && !link) return nav.open()
    hold(true)
    open({
      node,
      field,
      from: link?.from ?? from,
      to: link?.to ?? to,
      href: link?.href,
      box,
      restore: () => hold(false),
    })
  }
}

// WebSocket frames and HTTP snapshots can serialize identical marks with
// different object key orders. Only a real range/style change is a conflict.
function sameMarks(a: Mark[] = [], b: Mark[] = []) {
  return (
    a.length === b.length &&
    a.every(({ from, to, style, href }, i) => {
      const other = b[i]
      return from === other.from && to === other.to && style === other.style && href === other.href
    })
  )
}

function LinkForm({ edit, close }: { edit: LinkEdit; close: () => void }) {
  const { node, from, to, box, href, field = 'content' } = edit
  const key = field === 'content' ? 'marks' : 'note_links'
  const original = node[field].slice(from, to)
  const [label, setLabel] = useState(original)
  const [url, setUrl] = useState(href ?? '')
  const [error, setError] = useState('')
  const [busy, wait] = useState(false)
  const panel = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = panel.current!
    // Give the editor its caret back after React removes the dialog. Implicit
    // dialog focus restoration can leave a focused textarea with no caret.
    if (edit.restore && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>(href ? 'input[name=text]' : 'input[name=url]')?.select()
    function place() {
      const { width, height } = dialog.getBoundingClientRect()
      const below = box.bottom + 5
      const y = below + height <= innerHeight - 10 ? below : box.top - height - 5
      dialog.style.top = Math.max(10, Math.min(y, innerHeight - height - 10)) + 'px'
      dialog.style.left = Math.max(10, Math.min(box.left, innerWidth - width - 10)) + 'px'
    }
    const observer = new ResizeObserver(place)
    observer.observe(dialog)
    place()
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('resize', place)
      observer.disconnect()
      dialog.close()
    }
  }, [box, href, edit.restore])
  async function save(unlink: boolean) {
    if (busy) return
    const text = unlink ? original : label
    const address = unlink ? undefined : webAddress(url)
    if (!text.trim()) return setError('请填写显示文字')
    if (!unlink && !address) return setError('请输入有效的 HTTP 或 HTTPS 网址')
    wait(true)
    try {
      await saved()
      const current = useStore.getState().nodes.get(node.id)
      if (!current || current[field] !== node[field] || !sameMarks(current.meta[key], node.meta[key]))
        throw new Error('这段笔记已发生变化，请关闭后重新选择链接。')
      const fields = replaceWebLink(current, from, to, text, address, field)
      await bulk([
        {
          kind: 'set',
          id: current.id,
          fields,
          expected: { [field]: current[field], meta: current.meta },
        },
      ])
      close()
    } catch (e) {
      wait(false)
      setError(e instanceof Error ? e.message : '链接保存失败')
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    void save(!!href && !url.trim())
  }
  return (
    <dialog
      className="web-link-form"
      ref={panel}
      aria-label={href ? '编辑链接' : '添加链接'}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      {edit.arrow && (
        <span aria-hidden="true" className="web-link-arrow" style={edit.arrow}>
          <ChevronDown />
        </span>
      )}
      <form onSubmit={submit}>
        <label>
          显示文字
          <input name="text" value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label>
          链接地址
          <input
            name="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            inputMode="url"
            placeholder="https://"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        {error && <p aria-live="polite">{error}</p>}
        <div>
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          {href && (
            <button type="button" disabled={busy} onClick={() => void save(true)}>
              取消链接
            </button>
          )}
          <button type="submit" disabled={busy}>
            应用
          </button>
        </div>
      </form>
    </dialog>
  )
}

function locate(link: HTMLElement) {
  const root = link.closest('.preview,.tiptap,.board-title,.note,.card-note')
  const id = link.dataset.linkId
  const from = Number(link.dataset.linkFrom)
  const node = id && useStore.getState().nodes.get(id)
  if (!root || !node) return
  const field = root.matches('.note,.card-note') ? ('note' as const) : ('content' as const)
  const marks = field === 'content' ? node.meta.marks : node.meta.note_links
  const mark = marks?.find((m) => m.style === 'link' && m.from === from)
  if (!mark?.href) return
  // Overlapping text styles and inline widgets can split one link into
  // several DOM runs. Use the end of the last line, within this occurrence.
  const runs = root.querySelectorAll('[data-link-from="' + from + '"]')
  const first = runs[0]?.getClientRects()[0]
  const last = Array.from(runs[runs.length - 1]?.getClientRects() ?? []).at(-1)
  if (!first || !last) return
  return {
    edit: {
      node,
      field,
      from,
      to: mark.to,
      href: mark.href,
      box: { left: first.left, top: first.top, bottom: last.bottom },
    },
    x: Math.min(last.right, innerWidth - 22),
    y: (last.top + last.bottom) / 2,
  }
}

type InternalLink = { id: string; label: string }
type HoverTarget = NonNullable<ReturnType<typeof locate>> | (InternalLink & { x: number; y: number })

function internalLink(el: HTMLElement): InternalLink {
  return { id: el.dataset.nodeLink!, label: el.textContent?.trim() || '未命名节点' }
}

function HoverArrow({ open, openInternal }: {
  open: (edit: LinkEdit) => void
  openInternal: (link: InternalLink) => void
}) {
  const [target, setTarget] = useState<HoverTarget>()
  const timer = useRef<number>(undefined)
  function keep() {
    window.clearTimeout(timer.current)
  }
  function leave() {
    keep()
    timer.current = window.setTimeout(() => setTarget(undefined), 180)
  }
  useLayoutEffect(() => {
    function over(e: PointerEvent) {
      if (e.pointerType === 'touch' || e.buttons || !(e.target instanceof Element)) return
      if (e.target.closest('button.web-link-arrow')) return keep()
      const anchor = e.target.closest<HTMLElement>('[data-node-link]')
      if (anchor) {
        const rect = Array.from(anchor.getClientRects()).at(-1)
        if (rect) {
          keep()
          setTarget({ ...internalLink(anchor), x: Math.min(rect.right, innerWidth - 22),
            y: (rect.top + rect.bottom) / 2 })
        }
        return
      }
      const link = e.target.closest<HTMLElement>('[data-link-from]')
      if (link) {
        keep()
        setTarget(locate(link))
      }
    }
    function out(e: PointerEvent) {
      // The arrow is a portal. Handle both ends of the transition here so
      // React's pointerenter cannot be followed by a stale leave timer.
      const area = '[data-link-from],[data-node-link],button.web-link-arrow'
      if (!(e.target instanceof Element && e.target.closest(area))) return
      if (e.relatedTarget instanceof Element && e.relatedTarget.closest(area)) return keep()
      leave()
    }
    function context(e: MouseEvent) {
      const anchor = e.target instanceof Element && e.target.closest<HTMLElement>('[data-node-link]')
      if (!anchor) return
      e.preventDefault()
      e.stopPropagation()
      dismiss()
      openInternal(internalLink(anchor))
    }
    function dismiss() {
      keep()
      setTarget(undefined)
    }
    document.addEventListener('pointerover', over)
    document.addEventListener('pointerout', out)
    document.addEventListener('contextmenu', context, true)
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    window.addEventListener('keydown', dismiss)
    return () => {
      keep()
      document.removeEventListener('pointerover', over)
      document.removeEventListener('pointerout', out)
      document.removeEventListener('contextmenu', context, true)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('keydown', dismiss)
    }
  }, [openInternal])
  if (!target) return null
  function activate() {
    if (!target) return
    keep()
    if ('id' in target) {
      openInternal(target)
      return
    }
    const { edit, x, y } = target
    // Switching between TipTap and preview replaces the anchor. Validate
    // the exact range instead of relying on that DOM node still existing.
    const node = useStore.getState().nodes.get(edit.node.id)
    if (
      !node ||
      node[edit.field] !== edit.node[edit.field] ||
      !node.meta[edit.field === 'content' ? 'marks' : 'note_links']?.some(
        (m) => m.style === 'link' && m.from === edit.from && m.to === edit.to && m.href === edit.href,
      )
    ) {
      setTarget(undefined)
      report('链接已变化，请重新选择。')
      return
    }
    open({ ...edit, node, arrow: { left: x, top: y } })
  }
  const label = 'id' in target ? '管理内部链接' : '编辑链接'
  return (
    <button
      className="web-link-arrow"
      title={label}
      aria-label={label}
      style={{ left: target.x, top: target.y }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        activate()
      }}
      onClick={activate}
    >
      <ChevronDown />
    </button>
  )
}

function InternalLinkOptions({ link, close }: { link: InternalLink; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    ref.current?.showModal()
  }, [])
  async function remove() {
    setBusy(true)
    try {
      await removeNodeLink(link.id)
      close()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
    }
  }
  return (
    <dialog className="links-dialog" ref={ref} aria-label="管理内部链接" onCancel={close}>
      <h2>管理内部链接</h2>
      <p>{link.label}</p>
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="secondary" onClick={close}>关闭</button>
        <button type="button" className="secondary danger" disabled={busy} onClick={() => void remove()}>移除链接</button>
      </div>
    </dialog>
  )
}

// Selection in a read-only preview has no TipTap editor to handle copy.
function copyPreview(event: ClipboardEvent) {
  if (event.defaultPrevented || document.activeElement?.matches('input,textarea')) return
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const container = range.commonAncestorContainer
  const element = container instanceof Element ? container : container.parentElement
  const root = element?.closest<HTMLElement>('.preview,.board-title,.note,.card-note')
  const item = root?.closest<HTMLElement>('[data-id],[data-card],[data-column]')?.dataset
  const id = item?.id ?? item?.card ?? item?.column ?? root?.querySelector<HTMLElement>('a[data-link-id]')?.dataset.linkId
  const node = id && useStore.getState().nodes.get(id)
  if (!root || !node) return
  const note = root.matches('.note,.card-note')
  writeClipboard(
    event,
    note ? node.note : node.content,
    note ? node.meta.note_links : node.meta.marks,
    textOffset(root, range.startContainer, range.startOffset),
    textOffset(root, range.endContainer, range.endOffset),
  )
}

export function WebLinks({ editable, children }: { editable: boolean; children: ReactNode }) {
  const [edit, open] = useState<LinkEdit>()
  const [internal, openInternal] = useState<InternalLink>()
  useLayoutEffect(() => {
    document.addEventListener('copy', copyPreview)
    return () => document.removeEventListener('copy', copyPreview)
  }, [])
  function close() {
    open(undefined)
    if (edit?.restore) requestAnimationFrame(edit.restore)
  }
  return (
    <LinkContext.Provider value={open}>
      {children}
      {editable &&
        createPortal(
          edit ? <LinkForm edit={edit} close={close} /> : internal
            ? <InternalLinkOptions link={internal} close={() => openInternal(undefined)} />
            : <HoverArrow open={open} openInternal={openInternal} />,
          document.body,
        )}
    </LinkContext.Provider>
  )
}
