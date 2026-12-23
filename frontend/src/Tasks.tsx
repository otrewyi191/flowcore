import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  CalendarDays,
  ChevronRight,
  CopyPlus,
  Repeat2,
  X,
  CheckSquare,
  Square,
  LayoutTemplate,
} from 'lucide-react'
import { bulk, dayKey, metadata, patch, useStore, type Item, type Parent } from './store'
import { StyleButtons } from './Formatting'
import { useNavigation } from './Navigation'
import './tasks.css'
type Panel = { kind: 'date' | 'style'; id: string } | { kind: 'template'; parent: Parent }
const context = createContext<(p: Panel) => void>(() => {})
export const useTasks = () => useContext(context)
const recurrences: Record<string, string> = {
  '': '不重复',
  daily: '每天',
  weekday: '每个工作日',
  weekly: '每周',
  monthly: '每月',
  yearly: '每年',
}
export function TaskHost({ children }: { children: ReactNode }) {
  const [panel, open] = useState<Panel>()
  const nodes = useStore((s) => s.nodes)
  const n = panel && panel.kind !== 'template' ? nodes.get(panel.id) : undefined
  const close = () => open(undefined)
  return (
    <context.Provider value={open}>
      {children}
      {panel?.kind === 'template' ? (
        <Templates parent={panel.parent} close={close} />
      ) : panel && n ? (
        <Settings node={n} mode={panel.kind} close={close} />
      ) : null}
    </context.Provider>
  )
}
function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog className="task-modal" ref={ref} aria-label={title} onCancel={close}>
      <div className="flex justify-between items-center">
        <h2>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
function Settings({ node, mode, close }: { node: Item; mode: 'date' | 'style'; close: () => void }) {
  const [date, change] = useState(node.meta.date || dayKey())
  const [repeat, set] = useState(node.meta.repeat)
  if (mode === 'style')
    return (
      <Modal title="文字样式" close={close}>
        <p>调整整个节点，或在正文中选中文字单独设置。</p>
        <StyleButtons node={node} />
      </Modal>
    )
  return (
    <Modal title="日期与重复" close={close}>
      <p className="truncate">{node.content || '未命名节点'}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          metadata(node.id, { date, repeat, ...(repeat ? { kind: 'todo' as const } : {}) })
          close()
        }}
      >
        <label>
          日期
          <input
            type="date"
            aria-label="任务日期"
            min="0001-01-01"
            max="9999-12-31"
            required
            value={date}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        <div className="relative-days">
          {['今天', '明天', '一周后'].map((s, i) => (
            <button type="button" key={s} onClick={() => change(dayKey([0, 1, 7][i]))}>
              {s}
            </button>
          ))}
        </div>
        <label>
          重复
          <select value={repeat} aria-label="重复频率" onChange={(e) => set(e.target.value)}>
            {Object.entries(recurrences).map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
        {!!repeat && <p>完成后自动推进至下一个日期，保留同一节点和所有引用。</p>}
        <div className="flex gap-2 mt-5">
          {node.meta.date && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                metadata(node.id, { date: '', repeat: '' })
                close()
              }}
            >
              清除日期
            </button>
          )}
          <button className="primary flex-1">保存日期</button>
        </div>
      </form>
    </Modal>
  )
}
function Templates({ parent, close }: { parent: Parent; close: () => void }) {
  const { nodes } = useStore()
  const { access, zoom } = useNavigation()
  const [query, set] = useState('')
  const choices = [...nodes.values()].filter(
    (n) =>
      n.meta.template &&
      n.id !== access.root_node_id &&
      n.content.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <Modal title="使用模板" close={close}>
      <p>
        在{parent ? '“' + (nodes.get(parent)?.content || '未命名节点') + '”下' : '顶层'}
        创建独立副本，所有完成状态重置。
      </p>
      <input
        aria-label="搜索模板"
        placeholder="搜索模板"
        value={query}
        onChange={(e) => set(e.target.value)}
      />
      <div className="choices">
        {choices.map((n) => (
          <button
            key={n.id}
            onClick={() => {
              void bulk([{ kind: 'template', id: n.id, parent_id: parent }], () => {
                close()
                zoom(parent)
              })
            }}
          >
            <CopyPlus />
            {n.content || '未命名模板'}
          </button>
        ))}
        {!choices.length && <p>在节点命令中选择“设为模板”，即可复用整组子项。</p>}
      </div>
    </Modal>
  )
}
export function Badges({ node }: { node: Item }) {
  const open = useTasks()
  const { access, calendar } = useNavigation()
  const { date, repeat, template } = node.meta
  const showDate = date && (calendar?.day !== date || repeat)
  if (!showDate && !template) return null
  const label = date === dayKey() ? '今天' : date === dayKey(1) ? '明天' : date
  return (
    <div className="task-labels">
      {template && (
        <span>
          <LayoutTemplate />
          模板
        </span>
      )}
      {showDate && (
        <button
          disabled={!access.editable}
          aria-label={'日期 ' + date}
          className={date < dayKey() && !node.is_completed ? 'past' : ''}
          title={date}
          onClick={() => open({ kind: 'date', id: node.id })}
        >
          <CalendarDays />
          {label}
          {repeat && (
            <>
              <Repeat2 />
              {recurrences[repeat]}
            </>
          )}
        </button>
      )}
    </div>
  )
}
export function Todo({ node }: { node: Item }) {
  const { access } = useNavigation()
  return (
    <button
      className="todo-toggle"
      role="checkbox"
      aria-label="待办"
      aria-checked={node.is_completed}
      disabled={!access.editable}
      onClick={() => patch(node.id, { is_completed: !node.is_completed })}
    >
      {node.is_completed ? <CheckSquare /> : <Square />}
    </button>
  )
}
export function Dates() {
  const { search, query, zoom, calendar } = useNavigation()
  const nodes = useStore((s) => s.nodes)
  const counts = [0, 0, 0],
    today = dayKey(),
    tomorrow = dayKey(1)
  let dated = false
  for (const n of nodes.values()) {
    const d = n.meta.date
    if (!d) continue
    dated = true
    if (d === today) counts[0]++
    if (d === tomorrow) counts[1]++
    if (d < today && !n.is_completed) counts[2]++
  }
  return (
    <div className="sidebar-calendar">
      <button
        className={calendar?.mode === 'month' ? 'active' : ''}
        onClick={() => zoom(null, { mode: 'month', day: calendar?.day ?? today })}
      >
        <CalendarDays />
        Calendar
      </button>
      {dated && (
        <details open>
          <summary>
            <ChevronRight />
            <CalendarDays />
            日期
          </summary>
          {['今天', '明天', '逾期'].map((s, i) => {
            const key = ['date:today', 'date:tomorrow', 'date:overdue'][i]
            return (
              <button key={key} className={query === key ? 'active' : ''} onClick={() => search(key)}>
                <span>{i === 0 ? '今日任务' : s}</span>
                <small>{counts[i]}</small>
              </button>
            )
          })}
        </details>
      )}
    </div>
  )
}
export function TemplateButton() {
  const open = useTasks()
  const { root, access } = useNavigation()
  return (
    <button onClick={() => open({ kind: 'template', parent: root ?? access.root_node_id ?? null })}>
      <LayoutTemplate />
      使用模板
    </button>
  )
}
