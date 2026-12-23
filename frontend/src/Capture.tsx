import { offsetLinks, readClipboard, writeClipboard } from './linkClipboard'
import { insertedSpace, shiftLinks, typedLink } from './webAddress'
import { difference } from './realtime'
import { shortcut, hint } from './shortcuts'
import { usePane } from './Panes'
import { useImperativeHandle, type Ref, useEffect, useRef, useState } from 'react'
import { Check, Inbox, SquarePen, X } from 'lucide-react'
import { useNavigation } from './Navigation'
import { flush, mutate, type Mark } from './store'
import { parseMarkdown } from './formats'
import './capture.css'

export function Capture({ ref, onDraft }: { ref: Ref<() => void>; onDraft: (active: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState('')
  const [busy, waiting] = useState(false)
  const [error, report] = useState('')
  const [notice, saved] = useState(0)
  const { search } = useNavigation()
  const { active } = usePane()
  function open() {
    if (document.querySelector('dialog[open]')) return
    flush()
    saved(0)
    report('')
    dialog.current?.showModal()
    field.current?.focus()
  }
  useImperativeHandle(ref, () => open)
  useEffect(() => onDraft(!!draft), [draft, onDraft])
  useEffect(() => {
    if (!active) return
    function key(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        e.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return
      if (shortcut(e) === 'capture') {
        e.preventDefault()
        open()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [active])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => saved(0), 4200)
    return () => clearTimeout(id)
  }, [notice])
  const links = useRef<Mark[]>([])
  const rows = parseMarkdown(draft, true, undefined, links.current)
  async function save() {
    if (!rows.length || busy) return
    waiting(true)
    report('')
    try {
      await mutate('/import', { capture: true, rows })
      links.current = []
      setDraft('')
      dialog.current?.close()
      saved(rows.length)
    } catch (e) {
      report(e instanceof Error ? e.message : '未能保存，请重试')
    } finally {
      waiting(false)
    }
  }
  return (
    <>
      <button
        className={'icon capture-open' + (draft ? ' draft' : '')}
        title={'快速记录 · ' + hint('capture')}
        aria-label="快速记录"
        onClick={open}
      >
        <SquarePen />
      </button>
      <dialog
        ref={dialog}
        className="capture"
        aria-label="快速记录"
        onCancel={(e) => {
          if (busy) e.preventDefault()
        }}
      >
        <div>
          <strong>
            <Inbox /> 快速记录
          </strong>
          <button
            type="button"
            disabled={busy}
            className="icon"
            aria-label="收起快速记录"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        <textarea
          ref={field}
          aria-label="记录内容"
          rows={6}
          placeholder="记下想法、待办或粘贴链接…"
          value={draft}
          readOnly={busy}
          onCopy={(e) => {
            const el = e.currentTarget
            writeClipboard(e.nativeEvent, el.value, links.current, el.selectionStart, el.selectionEnd)
          }}
          onPaste={(e) => {
            const { text, links: pasted } = readClipboard(e.clipboardData)
            if (!text || busy) return
            e.preventDefault()
            const el = e.currentTarget
            const { selectionStart: from, selectionEnd: to } = el
            links.current = [
              ...shiftLinks(links.current, from, to, text.length),
              ...offsetLinks(pasted, from),
            ].sort((a, b) => a.from - b.from)
            el.setRangeText(text, from, to, 'end')
            setDraft(el.value)
          }}
          onChange={(e) => {
            const next = e.target.value
            const { start, remove, insert } = difference(draft, next)
            links.current = shiftLinks(links.current, start, start + remove, insert.length)
            if (!(e.nativeEvent as InputEvent).isComposing) {
              const end = insertedSpace(draft, next, e.target.selectionStart)
              const link = end === undefined ? undefined : typedLink(next, end, links.current)
              if (link) links.current.push(link)
            }
            setDraft(next)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault()
              void save()
            }
          }}
        />
        <p>每行一条，缩进创建子项。收起后，草稿在本页保留。</p>
        {error && <p role="alert">{error}</p>}
        <div>
          <small>{rows.length ? rows.length + ' 个节点' : 'Ctrl / ⌘ + Enter'}</small>
          <button className="primary" disabled={!rows.length || busy} onClick={() => void save()}>
            {busy ? '正在保存…' : '存入收件箱'}
          </button>
        </div>
      </dialog>
      {!!notice && (
        <div className="capture-done" role="status">
          <Check />
          已保存 {notice} 个节点
          <button
            onClick={() => {
              saved(0)
              search('is:inbox')
            }}
          >
            查看收件箱
          </button>
        </div>
      )}
    </>
  )
}
