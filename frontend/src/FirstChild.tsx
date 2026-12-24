import { useLayoutEffect, useRef } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import type { EditorView } from '@tiptap/pm/view'
import { Plus } from 'lucide-react'
import { extensions, type Selection } from './Editor'
import { offsetMarks, readClipboard, writeClipboard } from './linkClipboard'
import { clipboardImages, uploadPastedImages } from './ImageAttachments'
import { insertedSpace, shiftLinks, typedLink } from './webAddress'
import { linkShortcut } from './shortcuts'
import { useNavigation } from './Navigation'
import { pastedOutline } from './outlineClipboard'
import { edit, mutate, patch, pasteMarks, type Mark, type Parent } from './store'
import { usePane } from './Panes'

type Intent = 'add' | 'split' | 'note' | 'complete' | 'link' | '/' | '\\'
interface Props {
  root: string
  creating: (id: Parent) => void
  select: (selection: Selection) => void
  note: (id: string) => void
  focusSearch: () => void
}

// The first bullet is local to this pane until there is something to save.
// Keep typing into the same TipTap document while the server assigns an ID.
export default function FirstChild({ root, creating, select, note, focusSearch }: Props) {
  const { active } = usePane()
  const nav = useNavigation()
  const draft = useRef<{
    pending: boolean
    content: string
    marks?: Mark[]
    paste?: Mark[]
    images?: File[]
    intent?: Intent
    split?: { from: number; to: number }
    id?: string
  }>({
    pending: false,
    content: '',
  })
  function linkBefore(view: EditorView, end: number) {
    const d = draft.current
    const mark = typedLink(view.state.doc.textContent, end, d.marks)
    if (mark) (d.marks ??= []).push(mark)
  }
  function finish(view: EditorView) {
    const d = draft.current
    const id = d.id
    if (!id || (!view.isDestroyed && view.composing)) return
    d.id = undefined
    const text = view.state.doc.textContent
    if (text !== d.content) edit(id, { content: text }, true)
    if (d.marks) pasteMarks(id, text, d.marks)
    if (d.images?.length) {
      void uploadPastedImages(id, d.images)
      d.images = undefined
    }
    const focused = !view.isDestroyed && view.hasFocus()
    const { from, to } = view.state.selection
    if (d.intent === 'complete') patch(id, { is_completed: true })
    if (d.intent === 'split' && d.split && text) {
      const cut = d.split
      void mutate(
        '/' + id + '/split',
        { expected: text, left: text.slice(0, cut.from), right: text.slice(cut.to) },
        (next) => {
          if (focused && next) select({ id: next, offset: Math.max(0, from - 1 - cut.to) })
        },
      )
    } else if (focused) {
      if (d.intent === 'note') note(id)
      else
        select({
          id,
          offset: from - 1,
          end: to - 1,
          editLink: d.intent === 'link',
          trigger: d.intent === '/' || d.intent === '\\' ? d.intent : undefined,
        })
    }
    creating(null)
  }
  function commit(view: EditorView, intent?: Intent) {
    const d = draft.current
    if (intent) d.intent = intent
    if (intent === 'split') {
      const { from, to } = view.state.selection
      if (from === to) linkBefore(view, from - 1)
      d.split = { from: from - 1, to: to - 1 }
    }
    if (d.pending) return finish(view)
    if (view.isDestroyed || view.composing) return
    d.content = view.state.doc.textContent
    if (!d.content && !intent && !d.images?.length) return
    d.pending = true
    creating(root)
    void mutate('', { parent_id: root, content: d.content }, (id) => {
      if (!id) return
      d.id = id
      finish(view)
    }).catch(() => {
      d.pending = false
      d.intent = undefined
      creating(null)
    })
  }
  const editor = useEditor({
    extensions,
    injectCSS: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { 'aria-label': '编辑节点', role: 'textbox', spellcheck: 'false' },
      handleDOMEvents: {
        copy(view, event) {
          const { from, to } = view.state.selection
          return writeClipboard(event, view.state.doc.textContent, draft.current.marks, from - 1, to - 1)
        },
        compositionend(view) {
          requestAnimationFrame(() => commit(view))
          return false
        },
        keydown(view, e) {
          if (e.isComposing || e.keyCode === 229 || view.composing) return true
          if (linkShortcut(e)) {
            if (view.state.doc.textContent) commit(view, 'link')
            else nav.open()
          } else if (e.key === 'Escape') focusSearch()
          else if (e.key === 'Enter')
            commit(view, e.ctrlKey || e.metaKey ? 'complete' : e.shiftKey ? 'note' : 'split')
          else if (
            (e.key === '/' || e.key === '\\') &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !view.state.doc.textContent
          )
            commit(view, e.key)
          else if (e.key !== 'Tab') return false
          e.preventDefault()
          return true
        },
      },
      handlePaste(view, e) {
        const images = clipboardImages(e.clipboardData)
        if (images.length) {
          e.preventDefault()
          const pending = (draft.current.images ??= [])
          pending.push(...images)
          commit(view)
          return true
        }
        const clipboard = readClipboard(e.clipboardData)
        const { text, marks } = clipboard
        if (!view.state.doc.textContent && !draft.current.pending) {
          const rows = pastedOutline(e.clipboardData, clipboard)
          if (rows.length) {
            draft.current.pending = true
            creating(root)
            void mutate('/import', { parent_id: root, rows }, (id) => {
              if (id && draft.current.images?.length)
                void uploadPastedImages(id, draft.current.images)
              if (id && !view.isDestroyed && view.hasFocus()) select({ id })
            })
              .finally(() => creating(null))
              .catch(() => {
                draft.current.pending = false
              })
            return true
          }
        }
        if (text) {
          const fragment = text.replace(/\r?\n/g, ' ')
          draft.current.paste = offsetMarks(marks, view.state.selection.from - 1)
          view.dispatch(view.state.tr.insertText(fragment))
        }
        return true
      },
      handleDrop: () => true,
    },
    onUpdate: ({ editor, transaction }) => {
      const d = draft.current
      if (d.marks?.length)
        for (const map of transaction.mapping.maps)
          map.forEach((from, to, start, end) => {
            d.marks = shiftLinks(d.marks ?? [], from - 1, to - 1, end - start)
          })
      if (d.paste) {
        d.marks = [...(d.marks ?? []), ...d.paste].sort((a, b) => a.from - b.from)
        d.paste = undefined
      } else if (!editor.view.composing) {
        const end = insertedSpace(
          transaction.before.textContent,
          editor.state.doc.textContent,
          editor.state.selection.from - 1,
        )
        if (end !== undefined) linkBefore(editor.view, end)
      }
      commit(editor.view)
    },
  })
  useLayoutEffect(() => {
    if (
      active &&
      editor &&
      !document.querySelector('dialog[open]') &&
      !document.activeElement?.closest('input,textarea')
    )
      editor.view.dom.focus({ preventScroll: true })
  }, [editor])
  return (
    <div className="scroll">
      <div className="paper">
        <div className="relative" role="tree" aria-label="大纲">
          <div
            className="row editing first-child"
            role="treeitem"
            aria-level={1}
            style={{ position: 'relative' }}
          >
            <button className="fold" disabled aria-hidden="true" />
            <button
              className="bullet"
              aria-label="输入第一条笔记"
              onClick={() => editor?.commands.focus()}
            >
              <span />
            </button>
            <div className="body min-w-0 flex-1">
              <EditorContent editor={editor} className="editor" />
            </div>
          </div>
          <button
            className="append"
            aria-label="添加节点"
            style={{ top: '100%' }}
            onClick={() => {
              if (editor && !draft.current.pending) {
                editor.view.focus()
                commit(editor.view, 'add')
              }
            }}
          >
            <Plus />
            <span>添加节点</span>
          </button>
        </div>
      </div>
    </div>
  )
}
