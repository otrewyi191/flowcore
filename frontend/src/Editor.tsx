import { inlineMatches, tagClass } from './tags'
import { useNavigation } from './Navigation'
import { useLinkShortcut } from './WebLinks'
import { offsetMarks, readClipboard, writeClipboard } from './linkClipboard'
import { clipboardImages, uploadPastedImages } from './ImageAttachments'
import { insertedSpace, webLinkAttrs, replaceWebLink } from './webAddress'
import { shortcut, linkShortcut } from './shortcuts'
import { pastedOutline } from './outlineClipboard'
import { markCSS } from './markStyles'
import { mutate, metadata, linkOnBoundary, pasteMarks, removeNodeLink, type Line } from './store'
import { useTagSuggestions } from './TagSuggestions'
import { useLayoutEffect, useRef } from 'react'
import { SelectionTools, format } from './Formatting'
import { EditorContent, Extension, useEditor } from '@tiptap/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { undoDepth, redoDepth } from '@tiptap/pm/history'
import { travel } from './store'
import { TextSelection, Plugin } from '@tiptap/pm/state'
import { useCommands, type Target } from './Commands'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { beginComposition, difference } from './realtime'
import { fixedLink, useStore, finishComposition, edit, flush, type Item } from './store'

export interface Selection {
  id: string
  key?: string
  offset?: number
  end?: number
  editLink?: boolean
  trigger?: '/' | '\\'
}
export type Command =
  | 'indent'
  | 'outdent'
  | 'merge'
  | 'split'
  | 'complete'
  | 'up'
  | 'down'
  | 'prev'
  | 'next'
  | 'parent'
  | 'search'
  | 'note'
interface Props extends Target {
  node: Item
  selection: Selection
  label?: string
  navigateRows?: boolean
  command: (action: Command, offset: number, right?: string, left?: string, expected?: string) => void
  day?: string
  pasted?: (id: string) => void
  blur: () => void
  filter: (tag: string) => void
}

const targets = new WeakMap<HTMLElement, Props & {
  composing: () => boolean
  linkPosition: () => { offset: number; expected: string }
}>()
export function editorTarget(el: HTMLElement) {
  return targets.get(el)
}

export function activeLinkPosition(line: Line) {
  const el = document.activeElement
  const target = el instanceof HTMLElement && editorTarget(el)
  if (target && target.line.key === line.key && target.node.id === line.id && !target.composing())
    return target.linkPosition()
}

function selectedRange(view: EditorView) {
  // Home/End can run before ProseMirror receives selectionchange.
  const native = view.dom.ownerDocument.getSelection()
  let { from, to } = view.state.selection
  if (native?.rangeCount) {
    const range = native.getRangeAt(0)
    if (view.dom.contains(range.commonAncestorContainer)) {
      from = view.posAtDOM(range.startContainer, range.startOffset)
      to = view.posAtDOM(range.endContainer, range.endOffset)
    }
  }
  // Select-all may include the outer paragraph bounds, unlike a text selection.
  const end = view.state.doc.content.size - 1
  return { from: Math.max(1, Math.min(from, end)), to: Math.max(1, Math.min(to, end)) }
}

const Tags = (id: string, activeTags: { current: ReadonlySet<string> }) =>
  Extension.create({
    name: 'tags',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            decorations(state) {
              const { outgoing, nodes } = useStore.getState()
              const styles = nodes.get(id)?.meta.marks ?? []
              const marks = inlineMatches(state.doc.textContent, styles).map((match) =>
                Decoration.inline(1 + match.index, 1 + match.index + match[0].length, {
                  class: tagClass(match[0], activeTags.current),
                  'data-tag': match[0],
                }),
              )
              for (const m of styles) {
                const attrs = m.style === 'link' ? webLinkAttrs(id, m) : undefined
                const style = markCSS(m)
                const max = state.doc.textContent.length
                if (m.from < max)
                  marks.push(
                    Decoration.inline(m.from + 1, Math.min(max, m.to) + 1, {
                      class: 'fmt-' + m.style,
                      ...(style && { style }),
                      ...(attrs && { nodeName: 'a', draggable: 'false', ...attrs }),
                    }),
                  )
              }
              for (const l of outgoing.get(id) ?? []) {
                const target = nodes.get(l.target)
                if (!target) continue
                marks.push(
                  Decoration.widget(
                    1 + Math.min(l.offset, state.doc.textContent.length),
                    () => {
                      const a = document.createElement('a')
                      a.className = 'node-link'
                      a.dataset.nodeLink = l.id
                      a.draggable = false
                      a.textContent = '↗ ' + (target.content || '未命名节点')
                      a.href = fixedLink(target.id)
                      return a
                    },
                    { key: l.id + target.content, side: -1, stopEvent: () => true },
                  ),
                )
              }
              return DecorationSet.create(state.doc, marks)
            },
          },
        }),
      ]
    },
  })
export const extensions = [Document.extend({ content: 'paragraph' }), Paragraph, Text, UndoRedo]

export default function Editor(props: Props) {
  const ref = useRef(props)
  ref.current = props
  const { node, selection } = props
  const { activeTags } = useNavigation()
  const active = useRef(activeTags)
  active.current = activeTags
  const openLink = useLinkShortcut()
  function editLink(view: EditorView, from: number, to: number) {
    commitBracket(view)
    void openLink(
      node.id,
      'content',
      view.state.doc.textContent,
      from - 1,
      to - 1,
      view.coordsAtPos(from),
      () => !view.isDestroyed && view.hasFocus(),
      (active) => {
        held.current = active
        if (!active && !view.isDestroyed) view.focus()
      },
    )
  }
  const tags = useTagSuggestions()
  const commands = useCommands()
  const actions = useRef(commands)
  actions.current = commands
  const held = useRef(false)
  // A lone opening bracket is local until we know whether it's "((".
  // Never put the command trigger or search input into the collaboration doc.
  const pending = useRef<number | undefined>(undefined)
  function commitBracket(view: EditorView) {
    if (pending.current === undefined) return
    pending.current = undefined
    edit(node.id, { content: view.state.doc.textContent })
  }
  function trigger(view: EditorView, text: string, from: number, to: number) {
    if (held.current || view.composing || from !== to) return false
    const left = view.state.doc.textContent.slice(0, from - 1)
    const pair = (text === '(' || text === '[') && pending.current === from && left.endsWith(text)
    if (!pair) commitBracket(view)
    if (pair) {
      pending.current = undefined
      const tr = view.state.tr.delete(from - 1, from)
      from--
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from))
        .setMeta('preventUpdate', true)
        .setMeta('addToHistory', false))
      text += text
    } else if (text === '[' || (text === '(' && !ref.current.line.projected)) {
      const after = from + text.length
      const tr = view.state.tr.insertText(text, from)
      pending.current = after
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after))
        .setMeta('preventUpdate', true)
        .setMeta('addToHistory', false))
      return true
    } else if (
      !((text === '/' || text === '\\') && (!left || /\s$/.test(left))) &&
      text !== '[[' &&
      !(text === '((' && !ref.current.line.projected)
    )
      return false
    const box = view.coordsAtPos(from)
    held.current = true
    actions.current.show({
      line: ref.current.line,
      note: ref.current.note,
      x: box.left,
      y: box.bottom,
      trigger: text,
      offset: from - 1,
      expected: view.state.doc.textContent,
      initial: text === '[[' ? 'link' : text === '((' ? 'here' : undefined,
      restore(literal) {
        held.current = false
        if (view.isDestroyed) return
        if (literal === null) {
          ref.current.blur()
          return
        }
        view.focus()
        if (literal) view.dispatch(view.state.tr.insertText(literal))
      },
    })
    return true
  }
  function copyLinks(view: EditorView, event: ClipboardEvent) {
    if (view.composing) return false
    const { from, to } = selectedRange(view)
    const text = view.state.doc.textContent
    const current = ref.current.node
    if (!writeClipboard(event, text, current.meta.marks, from - 1, to - 1, current.content)) return false
    if (event.type === 'cut')
      view.dispatch(view.state.tr.delete(from, to).scrollIntoView().setMeta('uiEvent', 'cut'))
    return true
  }
  const editor = useEditor(
    {
      extensions: [...extensions, Tags(node.id, active)],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: node.content ? [{ type: 'text', text: node.content }] : [],
          },
        ],
      },
      injectCSS: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: { 'aria-label': ref.current.label ?? '编辑节点', role: 'textbox', spellcheck: 'false' },
        handleDOMEvents: {
          copy: copyLinks,
          cut: copyLinks,
          beforeinput(view, event) {
            if (
              event.isComposing ||
              view.composing ||
              event.inputType !== 'insertText' ||
              !event.data ||
              !event.cancelable
            )
              return false
            const { from, to } = selectedRange(view)
            if (!trigger(view, event.data, from, to)) return false
            event.preventDefault()
            return true
          },
          compositionstart(view) {
            tags.close()
            commitBracket(view)
            beginComposition(ref.current.node)
            return false
          },
          compositionend(view) {
            window.requestAnimationFrame(() => {
              finishComposition(node.id)
              tags.update(view)
            })
            return false
          },
          keydown(view, event) {
            // Hand composition events back to the IME before any ProseMirror keymap.
            if (event.isComposing || event.keyCode === 229 || view.composing) return true
            if (tags.key(event)) return true
            if ((event.metaKey || event.ctrlKey) && ['y', 'z'].includes(event.key.toLowerCase())) {
              const redo = event.shiftKey || event.key.toLowerCase() === 'y'
              if (!(redo ? redoDepth : undoDepth)(view.state)) {
                event.preventDefault()
                travel(redo)
                return true
              }
            }
            // On short rows keep the DOM caret and the editor selection in
            // sync before any immediate slash command or incoming Yjs update.
            if (
              (event.key === 'Home' || event.key === 'End') &&
              !event.shiftKey &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey
            ) {
              const end = view.state.doc.content.size - 1
              if (Math.abs(view.coordsAtPos(1).top - view.coordsAtPos(end).top) < 6) {
                event.preventDefault()
                commitBracket(view)
                view.dispatch(
                  view.state.tr.setSelection(
                    TextSelection.create(view.state.doc, event.key === 'Home' ? 1 : end),
                  ),
                )
                return true
              }
            }
            const { from, to } = selectedRange(view)
            const key = shortcut(event)
            if (linkShortcut(event)) {
              event.preventDefault()
              if (!event.repeat) editLink(view, from, to)
              return true
            }
            if (
              key === 'bold' ||
              key === 'italic' ||
              key === 'highlight' ||
              key === 'underline' ||
              key === 'strike' ||
              key === 'code'
            ) {
              event.preventDefault()
              if (event.repeat) return true
              if (from !== to) format(node.id, key, from - 1, to - 1)
              else if (view.state.doc.textContent) format(node.id, key)
              return true
            }
            const empty = from === to
            if (empty && event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey &&
                !event.shiftKey && !pending.current) {
              const { nodes, outgoing } = useStore.getState()
              const link = outgoing.get(node.id)?.findLast((item) =>
                item.offset === from - 1 && nodes.has(item.target),
              )
              if (link) {
                event.preventDefault()
                if (!event.repeat) void removeNodeLink(link.id).catch(() => {})
                return true
              }
            }
            if (
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey &&
              ['/', '\\', '(', '['].includes(event.key) &&
              trigger(view, event.key, from, to)
            ) {
              event.preventDefault()
              return true
            }
            if (!['Shift', 'Control', 'Meta', 'Alt'].includes(event.key)) commitBracket(view)
            const plainArrow = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
            let action: Command | undefined
            switch (event.key) {
              case 'Escape':
                action = 'search'
                break
              case 'Enter':
                action = event.ctrlKey || event.metaKey ? 'complete' : event.shiftKey ? 'note' : 'split'
                break
              case 'Backspace':
                if (empty && from === 1) action = 'merge'
                break
              case 'Tab':
                action = event.shiftKey ? 'outdent' : 'indent'
                break
              case 'ArrowUp':
                if (key === 'moveUp') action = 'up'
                else if (plainArrow && (ref.current.navigateRows || (empty && from === 1)))
                  action = 'prev'
                break
              case 'ArrowDown':
                if (key === 'moveDown') action = 'down'
                else if (plainArrow && (ref.current.navigateRows || (empty && to === view.state.doc.content.size - 1)))
                  action = 'next'
                break
              case 'ArrowLeft':
                if (plainArrow && ref.current.navigateRows && empty && from === 1)
                  action = 'parent'
                break
            }
            if (!action) return false
            event.preventDefault()
            if (action === 'complete' && event.repeat) return true
            const text = view.state.doc.textContent
            if (action === 'split' && empty) linkOnBoundary(node.id, text, from - 1)
            ref.current.command(action, from - 1, text.slice(to - 1), text.slice(0, from - 1), text)
            return true
          },
          click(view, event) {
            const link = (event.target as Element).closest<HTMLAnchorElement>('a[data-link-from]')
            if (link) {
              event.preventDefault()
              if (view.state.selection.empty) window.open(link.href, '_blank', 'noopener,noreferrer')
              return true
            }
            const tag = (event.target as HTMLElement).closest<HTMLElement>('[data-tag]')?.dataset.tag
            if (!tag) return false
            ref.current.filter(tag)
            return true
          },
        },
        handleTextInput(view, from, to, text) {
          return trigger(view, text, from, to)
        },
        handlePaste(view, event) {
          commitBracket(view)
          const images = clipboardImages(event.clipboardData)
          if (images.length) {
            event.preventDefault()
            void uploadPastedImages(ref.current.node.id, images)
            return true
          }
          if (actions.current.paste(ref.current.line, event.clipboardData)) return true
          const clipboard = readClipboard(event.clipboardData)
          const { text, marks, url } = clipboard
          const { line, node, pasted, day } = ref.current
          const { from, to } = selectedRange(view)
          if (from !== to && url && !view.composing) {
            const content = view.state.doc.textContent
            const label = content.slice(from - 1, to - 1)
            metadata(node.id, (current) => {
              if (current.content !== content) throw new Error('笔记已变化，请重新选择文字。')
              return replaceWebLink(current, from - 1, to - 1, label, url).meta
            })
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, to)))
            return true
          }
          if (pasted && !line.mirror && !line.projected) {
            const rows = pastedOutline(event.clipboardData, clipboard, day)
            if (rows.length) {
              const reuse_empty = !view.state.doc.textContent
              void mutate(
                '/import',
                { rows, parent_id: node.parent_id, after_id: node.id, reuse_empty },
                (id) => {
                  if (id) pasted(id)
                },
              )
              return true
            }
          }
          if (text) {
            const fragment = text.replace(/\n/g, ' ')
            view.dispatch(view.state.tr.insertText(fragment, from, to).setMeta('paste', true))
            if (!view.composing)
              pasteMarks(node.id, view.state.doc.textContent, offsetMarks(marks, from - 1))
          }
          return true
        },
        handleDrop: () => true,
      },
      onSelectionUpdate: () => tags.close(),
      onUpdate: ({ editor, transaction }) => {
        tags.update(editor.view)
        pending.current = undefined
        const text = editor.state.doc.textContent
        edit(node.id, { content: text })
        if (
          !editor.view.composing &&
          !transaction.getMeta('paste') &&
          !transaction.getMeta('preventUpdate')
        ) {
          const end = insertedSpace(
            transaction.before.textContent,
            text,
            editor.state.selection.from - 1,
          )
          if (end !== undefined) linkOnBoundary(node.id, text, end)
        }
      },
      onBlur: ({ editor }) => {
        tags.close()
        commitBracket(editor.view)
        flush()
        // A DOM move can briefly blur the same editor before layout restores focus.
        queueMicrotask(() => {
          if (!held.current && !editor.isDestroyed && !editor.view.hasFocus()) ref.current.blur()
        })
      },
    },
    [node.id],
  )
  useLayoutEffect(() => {
    if (!editor) return
    const end = editor.state.doc.content.size - 1
    const from = Math.min(end, (selection.offset ?? end - 1) + 1)
    editor.commands.setTextSelection(
      selection.end === undefined ? from : { from, to: Math.min(end, selection.end + 1) },
    )
    editor.view.focus()
    if (selection.editLink) editLink(editor.view, from, editor.state.selection.to)
    if (selection.trigger) trigger(editor.view, selection.trigger, from, from)
  }, [editor, selection])
  useLayoutEffect(() => {
    if (!editor) return
    const view = editor.view
    if (view.isDestroyed || view.composing) return
    const old = view.state.doc.textContent
    let next = node.content
    const { selection } = view.state
    const afterBracket = selection.empty && selection.from === pending.current
    if (pending.current !== undefined) {
      // The opening bracket is visible only in ProseMirror. Map its position
      // through the shared edit before reconciling, including late save acks.
      const offset = pending.current - 2
      const base = old.slice(0, offset) + old.slice(offset + 1)
      if (base === next) return
      const change = difference(base, next)
      const at =
        offset <= change.start
          ? offset
          : Math.max(change.start, offset - change.remove) + change.insert.length
      next = next.slice(0, at) + old[offset] + next.slice(at)
      pending.current = at + 2
    }
    if (old === next) return
    const { start, remove, insert } = difference(old, next)
    // ProseMirror maps the selection through this one remote replace.
    const tr = view.state.tr
      .insertText(insert, start + 1, start + 1 + remove)
      .setMeta('preventUpdate', true)
      .setMeta('addToHistory', false)
    if (afterBracket && pending.current !== undefined)
      tr.setSelection(TextSelection.create(tr.doc, pending.current))
    view.dispatch(tr)
  }, [editor, node.content])
  useLayoutEffect(
    () => () => {
      finishComposition(node.id)
      flush()
    },
    [node.id],
  )
  useLayoutEffect(() => {
    if (!editor) return
    const element = editor.view.dom
    targets.set(element, {
      ...props,
      composing: () => editor.view.composing,
      linkPosition: () => {
        commitBracket(editor.view)
        return { offset: selectedRange(editor.view).to - 1, expected: editor.state.doc.textContent }
      },
    })
    return () => {
      targets.delete(element)
    }
  })
  const links = useStore((s) => s.outgoing.get(node.id))
  const decorationKey = JSON.stringify([
    [...activeTags],
    node.meta.marks,
    links?.map((l) => [l.id, l.offset, useStore.getState().nodes.get(l.target)?.content]),
  ])
  const oldKey = useRef(decorationKey)
  useLayoutEffect(() => {
    if (oldKey.current === decorationKey) return
    if (editor && !editor.isDestroyed && !editor.view.composing) {
      oldKey.current = decorationKey
      editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
    }
  }, [editor, decorationKey])
  return (
    <>
      {tags.popup}
      <EditorContent editor={editor} className="editor" />
      {editor && <SelectionTools editor={editor} node={node} />}
    </>
  )
}
