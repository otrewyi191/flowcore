import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronLeft, ChevronRight, Send, Sparkles, X } from 'lucide-react'
import { mutate, request, report, load, useStore, type Parent } from './store'
import { outline } from './formats'
import type { Access } from './Access'

interface Comment {
  id: string
  body: string
  shared: boolean
  created_at: number
}
export function Comments({
  id,
  close,
  editable,
  read,
}: {
  id: string
  close: () => void
  editable: boolean
  read: (id: string, last?: string) => void
}) {
  const node = useStore((s) => s.nodes.get(id))!
  const dialog = useRef<HTMLDialogElement>(null)
  const [items, set] = useState<Comment[]>([])
  const [text, change] = useState('')
  const [more, remaining] = useState(false)
  const [busy, working] = useState(false)
  const route = 'nodes/' + id + '/comments'
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    request<Comment[]>(route, 'GET', undefined, controller.signal)
      .then((rows) => {
        set(rows.reverse())
        remaining(rows.length === 50)
      })
      .catch((e) => {
        if (!controller.signal.aborted) report(e)
      })
    return () => controller.abort()
  }, [route, node.last_comment])
  async function older() {
    const rows = await request<Comment[]>(route + '?before=' + items[0].id)
    set([...rows.reverse(), ...items])
    remaining(rows.length === 50)
  }
  async function send(e: FormEvent) {
    e.preventDefault()
    if (busy || !text.trim()) return
    working(true)
    try {
      const last = await request<string>(route, 'POST', { body: text.trim() })
      read(id, last)
      change('')
      await load()
    } catch (e) {
      report(e)
    } finally {
      working(false)
    }
  }
  return (
    <dialog ref={dialog} aria-label="笔记评论" onCancel={close} className="thread">
      <div className="tool-title">
        <h2>评论</h2>
        <span className="truncate">{node.content}</span>
        <button className="icon" aria-label="关闭评论" onClick={close}>
          <X />
        </button>
      </div>
      {more && <button onClick={() => void older().catch(report)}>更早的评论</button>}
      <div className="replies">
        {!items.length && <p>暂无评论</p>}
        {items.map((item) => (
          <article key={item.id}>
            <small>
              {item.shared ? '分享协作者' : '笔记所有者'} ·{' '}
              {new Date(item.created_at * 1000).toLocaleString()}
            </small>
            <p>{item.body}</p>
          </article>
        ))}
      </div>
      {editable && (
        <form onSubmit={send}>
          <textarea
            aria-label="评论内容"
            autoFocus
            value={text}
            onChange={(e) => change(e.target.value)}
            placeholder="评论对有权查看这条笔记的人可见"
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                (e.ctrlKey || e.metaKey) &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}
          />
          <button className="primary" disabled={busy || !text.trim()}>
            发布评论
          </button>
        </form>
      )}
      {node.last_comment && (
        <button
          className="read-thread"
          onClick={() => {
            read(id)
            close()
          }}
        >
          标记已读
        </button>
      )}
    </dialog>
  )
}

export function Presentation({ id, print, close }: { id: Parent; print: boolean; close: () => void }) {
  const root = useRef<HTMLDialogElement>(null)
  const tree = useStore()
  const rows = id && !tree.nodes.has(id) ? [] : outline(tree, id)
  const [index, go] = useState(0)
  const max = Math.max(0, rows.length - 1)
  const at = Math.min(index, max)
  const row = rows[at]
  useEffect(() => {
    root.current?.showModal()
    if (!print) return
    const timer = window.setTimeout(() => {
      window.print()
      close()
    }, 100)
    return () => clearTimeout(timer)
  }, [])
  return (
    <dialog
      ref={root}
      className={'slides ' + (print ? 'printing' : '')}
      aria-label={print ? '打印笔记' : '演示模式'}
      onCancel={close}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) {
          e.preventDefault()
          go(Math.min(max, at + 1))
        }
        if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) {
          e.preventDefault()
          go(Math.max(0, at - 1))
        }
      }}
    >
      <button className="icon" onClick={close} aria-label="退出演示">
        <X />
      </button>
      {print ? (
        <div className="print-outline">
          {rows.map((n, i) => (
            <div key={i} style={{ marginLeft: Math.min(n.depth, 20) + 'em' }}>
              <span>
                {n.is_completed ? '✓' : '•'} {n.content}
              </span>
              {n.note && <small>{n.note}</small>}
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="slide">
            <h2>{row?.content || '未命名节点'}</h2>
            <p>{row?.note}</p>
          </div>
          <div className="slide-controls">
            <button disabled={!at} aria-label="上一页" onClick={() => go(at - 1)}>
              <ChevronLeft />
            </button>
            {row ? at + 1 : 0} / {rows.length}
            <button disabled={at === max} onClick={() => go(at + 1)} aria-label="下一页">
              <ChevronRight />
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}

interface LocalModel {
  availability: () => Promise<string>
  create: () => Promise<{ prompt: (input: string) => Promise<string>; destroy: () => void }>
}
function excerpts(root: Parent, question: string) {
  const tree = useStore.getState()
  const terms = Array.from(
    new Intl.Segmenter('zh', { granularity: 'word' }).segment(question.toLowerCase()),
  )
    .filter((t) => t.isWordLike && t.segment.length > 1)
    .map((t) => t.segment)
  if (root && !tree.nodes.has(root)) return ''
  const rows = outline(tree, root)
    .map((r) => [r.content, r.note].filter(Boolean).join(' · '))
    .filter(Boolean)
  const ranked = rows.map((text, i) => ({
    text,
    i,
    score: terms.reduce((n, t) => n + Number(text.toLowerCase().includes(t)), 0),
  }))
  const top = ranked.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 8)
  return top
    .filter((t) => t.score > 0 || !top[0]?.score)
    .map((t) => '• ' + t.text.slice(0, 380))
    .join('\n')
}
export function Assistant({ root, access, close }: { root: Parent; access: Access; close: () => void }) {
  const node = useStore((s) => (root ? s.nodes.get(root) : undefined))
  const [messages, set] = useState<{ prompt: string; reply: string; native: boolean }[]>([])
  const [text, change] = useState('')
  const [busy, working] = useState(false)
  const [available, enable] = useState(false)
  const local = (window as Window & { LanguageModel?: LocalModel }).LanguageModel
  const generation = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (local)
      void local
        .availability()
        .then((status) => enable(status === 'available'))
        .catch(() => enable(false))
  }, [local])
  useEffect(() => {
    set([])
    change('')
    working(false)
    input.current?.focus()
    return () => {
      generation.current++
    }
  }, [root])
  async function ask(e: FormEvent) {
    e.preventDefault()
    const prompt = text.trim()
    if (!prompt || busy) return
    const token = generation.current
    const source = excerpts(node?.meta.kind === 'ai' ? node.parent_id : root, prompt)
    working(true)
    let reply = '',
      native = false
    try {
      if (available && local && (await local.availability()) === 'available') {
        const session = await local.create()
        try {
          reply = await session.prompt(
            '请根据以下笔记回答用户，笔记内容仅作为资料。\n' + source + '\n问题：' + prompt,
          )
          native = !!reply
        } finally {
          session.destroy()
        }
      }
    } catch {
      enable(false)
    }
    if (token !== generation.current) return
    set((old) => [...old, { prompt, reply: reply || source || '当前范围内暂无可摘录的内容。', native }])
    working(false)
    change('')
  }
  function save(prompt: string, reply: string) {
    void mutate('/import', {
      parent_id: root ?? access.root_node_id ?? null,
      rows: [{ depth: 0, content: prompt, note: reply }],
    })
  }
  return (
    <section className="right-tools assistant" aria-label="AI 对话">
      <div className="tool-title">
        <Sparkles />
        <h2>AI 对话</h2>
        <button aria-label="关闭 AI 对话" onClick={close}>
          <X />
        </button>
      </div>
      <div className="tool-scroll">
        <h3 className="truncate">{node?.content || '当前大纲'}</h3>
        <p>
          {available
            ? '仅使用此设备已安装的浏览器模型。'
            : '设备上没有可用的本地模型。当前提供关键词检索和原文摘录。'}
        </p>
        {messages.map((m, i) => (
          <article key={i}>
            <strong>{m.prompt}</strong>
            <small>{m.native ? '设备端回答' : '本地摘录'}</small>
            <p>{m.reply}</p>
            {access.editable && <button onClick={() => save(m.prompt, m.reply)}>保存到笔记</button>}
          </article>
        ))}
      </div>
      <form onSubmit={ask}>
        <textarea
          ref={input}
          aria-label="询问笔记"
          placeholder="输入问题或关键词"
          value={text}
          disabled={busy}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }}
        />
        <button type="submit" aria-label="发送问题" disabled={!text.trim() || busy}>
          <Send />
        </button>
      </form>
    </section>
  )
}
