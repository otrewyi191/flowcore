import { useLayoutEffect, useRef } from 'react'
import { EditorContent, Extension, useEditor } from '@tiptap/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { Plugin } from '@tiptap/pm/state'
import { useCommands, type Target } from './Commands'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { beginComposition, difference } from './realtime'
import { fixedLink, useStore, finishComposition, edit, flush, tagPattern, type Item } from './store'

export interface Selection {
  id: string
  key?: string
  offset?: number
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
  | 'search'
  | 'note'
interface Props extends Target {
  node: Item
  selection: Selection
  command: (action: Command, offset: number, right?: string, left?: string, expected?: string) => void
  blur: () => void
  filter: (tag: string) => void
}

const Tags = (id: string) =>
  Extension.create({
    name: 'tags',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            decorations(state) {
              const marks = Array.from(state.doc.textContent.matchAll(tagPattern), (match) =>
                Decoration.inline(1 + match.index, 1 + match.index + match[0].length, {
                  class: 'tag',
                  'data-tag': match[0],
                }),
              )
              const { outgoing, nodes } = useStore.getState()
              for (const l of outgoing.get(id) ?? []) {
                const target = nodes.get(l.target)
                if (!target) continue
                marks.push(
                  Decoration.widget(
                    1 + Math.min(l.offset, state.doc.textContent.length),
                    () => {
                      const a = document.createElement('a')
                      a.className = 'node-link'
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
const extensions = [Document.extend({ content: 'paragraph' }), Paragraph, Text, UndoRedo]

export default function Editor(props: Props) {
  const ref = useRef(props)
  ref.current = props
  const { node, selection } = props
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
      view.dispatch(
        view.state.tr
          .delete(from - 1, from)
          .setMeta('preventUpdate', true)
          .setMeta('addToHistory', false),
      )
      from--
      text += text
    } else if (text === '[' || (text === '(' && !ref.current.line.projected)) {
      pending.current = from + 1
      view.dispatch(
        view.state.tr
          .insertText(text, from)
          .setMeta('preventUpdate', true)
          .setMeta('addToHistory', false),
      )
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
  const editor = useEditor(
    {
      extensions: [...extensions, Tags(node.id)],
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: node.content ? [{ type: 'text', text: node.content }] : [] },
        ],
      },
      injectCSS: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: { 'aria-label': '编辑节点', role: 'textbox', spellcheck: 'false' },
        handleDOMEvents: {
          beforeinput(view, event) {
            if (
              event.isComposing ||
              view.composing ||
              event.inputType !== 'insertText' ||
              !event.data ||
              !event.cancelable
            )
              return false
            const { from, to } = view.state.selection
            if (!trigger(view, event.data, from, to)) return false
            event.preventDefault()
            return true
          },
          compositionstart(view) {
            commitBracket(view)
            beginComposition(ref.current.node)
            return false
          },
          compositionend() {
            window.requestAnimationFrame(() => finishComposition(node.id))
            return false
          },
          keydown(view, event) {
            // Hand composition events back to the IME before any ProseMirror keymap.
            if (event.isComposing || event.keyCode === 229 || view.composing) return true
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
            const empty = from === to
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
                if (event.altKey && event.shiftKey) action = 'up'
                else if (empty && from === 1 && !event.shiftKey) action = 'prev'
                break
              case 'ArrowDown':
                if (event.altKey && event.shiftKey) action = 'down'
                else if (empty && to === view.state.doc.content.size - 1 && !event.shiftKey)
                  action = 'next'
                break
            }
            if (!action) return false
            event.preventDefault()
            const text = view.state.doc.textContent
            ref.current.command(action, from - 1, text.slice(to - 1), text.slice(0, from - 1), text)
            return true
          },
          click(_, event) {
            const tag = (event.target as HTMLElement).dataset.tag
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
          if (actions.current.paste(ref.current.line, event.clipboardData)) return true
          const text = event.clipboardData?.getData('text/plain') ?? ''
          if (text) view.dispatch(view.state.tr.insertText(text.replace(/\r?\n/g, ' ')))
          return true
        },
        handleDrop: () => true,
      },
      onUpdate: ({ editor }) => {
        pending.current = undefined
        edit(node.id, { content: editor.state.doc.textContent })
      },
      onBlur: ({ editor }) => {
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
    editor.commands.setTextSelection(Math.min(end, (selection.offset ?? end - 1) + 1))
    editor.view.dom.focus({ preventScroll: true })
  }, [editor, selection])
  useLayoutEffect(() => {
    if (!editor) return
    const view = editor.view
    if (view.isDestroyed || view.composing) return
    const old = view.state.doc.textContent
    if (old === node.content) return
    const { start, remove, insert } = difference(old, node.content)
    // ProseMirror maps the selection through this one remote replace.
    view.dispatch(
      view.state.tr
        .insertText(insert, start + 1, start + 1 + remove)
        .setMeta('preventUpdate', true)
        .setMeta('addToHistory', false),
    )
  }, [editor, node.content])
  useLayoutEffect(
    () => () => {
      finishComposition(node.id)
      flush()
    },
    [node.id],
  )
  return <EditorContent editor={editor} className="editor" />
}
