import { useEffect, useState } from 'react'
import { ArchiveRestore, Check, Folder, RotateCcw, Search, Trash2, X } from 'lucide-react'
import { request, restoreTrash, travel, useStore } from './store'
import './trash.css'

interface Entry {
  id: string
  content: string
  deleted_at: number
  count: number
  parent: string | null
  missing_parent: boolean
  legacy: boolean
}

const when = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

export function DeleteNotice({ attachmentOnly = false }: { attachmentOnly?: boolean }) {
  const undo = useStore((s) => attachmentOnly ? undefined : s.undo)
  const attachmentUndo = useStore((s) => s.attachmentUndo)
  const pending = useStore((s) => s.pending)
  const dismiss = () => useStore.setState(attachmentUndo ? { attachmentUndo: undefined } : { undo: undefined })
  useEffect(() => {
    if (!undo && !attachmentUndo) return
    const timer = window.setTimeout(dismiss, 9000)
    return () => window.clearTimeout(timer)
  }, [undo, attachmentUndo])
  if (!undo && !attachmentUndo) return null
  return (
    <div className="delete-notice" aria-live="polite">
      <Trash2 />
      <span>{attachmentUndo ? '已删除图片' : `已将 ${undo!.count} 个节点移入回收站`}</span>
      <button disabled={!!pending} onClick={() => {
        if (attachmentUndo) travel(false, attachmentUndo)
        else if (undo) void restoreTrash(undo.batch)
      }}>
        <RotateCcw />
        撤销
      </button>
      <button aria-label="关闭撤销提示" onClick={dismiss}>
        <X />
      </button>
    </div>
  )
}

export function Trash() {
  const [items, setItems] = useState<Entry[]>()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(30)
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  const [success, setSuccess] = useState('')
  const [top, setTop] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const hierarchy = useStore((s) => s.childrenByParent)
  useEffect(() => {
    const controller = new AbortController()
    request<Entry[]>('trash', 'GET', undefined, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setItems(rows)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setProblem(e.message)
      })
    return () => controller.abort()
  }, [hierarchy, refresh])
  async function restore(entry: Entry) {
    setBusy(entry.id)
    setProblem('')
    setSuccess('')
    try {
      await restoreTrash(entry.id, top)
      setItems((rows) => rows?.filter((item) => item.id !== entry.id))
      setSuccess('已恢复 ' + entry.count + ' 个节点')
    } catch (e) {
      setProblem((e as Error).message)
      setRefresh((n) => n + 1)
    } finally {
      setBusy('')
    }
  }
  const q = query.trim().toLowerCase()
  const found =
    items?.filter(
      (item) => !q || [item.content, item.parent].some((value) => value?.toLowerCase().includes(q)),
    ) ?? []
  return (
    <div className="trash">
      {problem && <div className="form-error">{problem}</div>}
      {success && (
        <div className="recovered" aria-live="polite">
          <Check />
          {success}
        </div>
      )}
      {!items && !problem && <p>正在读取回收站…</p>}
      {items?.length === 0 && (
        <div className="trash-empty">
          <ArchiveRestore />
          <strong>回收站是空的</strong>
          <small>删除的节点和子项会保留在这里。</small>
        </div>
      )}
      {!!items?.length && (
        <>
          <p>恢复节点时会一并找回子项、备注和附件。原有的独立分享链接仍然失效。</p>
          <div className="trash-search">
            <Search />
            <input
              type="search"
              aria-label="搜索回收站"
              placeholder="搜索标题或原上级"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setLimit(30)
              }}
            />
          </div>
          <div className="trash-options">
            <small>共 {found.length} 组</small>
            <label className="toggle">
              <input
                type="checkbox"
                checked={top}
                disabled={!!busy}
                onChange={(e) => setTop(e.target.checked)}
              />
              恢复到顶层
            </label>
          </div>
          {!top && (
            <small className="trash-hint">
              默认恢复到原位置。若上级已分享，协作者将能看到恢复的内容。
            </small>
          )}
          {found.some((item) => item.legacy) && (
            <small className="trash-hint">
              旧记录按删除时间归组，同一秒删除的父子节点可能在同一组。
            </small>
          )}
          <div className="trash-list">
            {found.slice(0, limit).map((item) => (
              <div className="record" key={item.id}>
                <div className="min-w-0 flex-1">
                  <strong>{item.content || '未命名节点'}</strong>
                  <small className="trash-location">
                    <Folder />
                    {item.missing_parent
                      ? '上级已删除，将恢复到顶层'
                      : item.parent === null
                        ? '顶层'
                        : item.parent || '未命名上级'}
                  </small>
                  <small>
                    {when.format(item.deleted_at * 1000)} · {item.count} 个节点
                    {item.legacy ? ' · 旧记录' : ''}
                  </small>
                </div>
                <button className="secondary" disabled={!!busy} onClick={() => void restore(item)}>
                  <RotateCcw />
                  {busy === item.id ? '恢复中…' : '恢复'}
                </button>
              </div>
            ))}
            {!found.length && <p className="text-center">没有匹配的删除记录</p>}
            {found.length > limit && (
              <button className="secondary w-full" onClick={() => setLimit((n) => n + 30)}>
                显示更多
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
