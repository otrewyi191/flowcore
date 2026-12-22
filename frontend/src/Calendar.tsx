import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus, Repeat2 } from 'lucide-react'
import { ancestors, bulk, dayKey, useStore, type Item } from './store'
import { useNavigation } from './Navigation'
import { Todo, useTasks } from './Tasks'

export function Calendar() {
  const tree = useStore()
  const { root, hide, zoom, access } = useNavigation()
  const parent = root ?? access.root_node_id ?? null
  const [day, pick] = useState(dayKey())
  const [title, set] = useState('')
  const open = useTasks()
  const active = new Date(day + 'T12:00:00')
  const year = active.getFullYear(),
    month = active.getMonth()
  const first = new Date(year, month, 1, 12)
  const offset = (first.getDay() + 6) % 7
  const count = Math.ceil((offset + new Date(year, month + 1, 0).getDate()) / 7) * 7
  const groups = useMemo(() => {
    const byDate = new Map<string, Item[]>()
    const stack = parent ? [parent] : [...(tree.childrenByParent.get(null) ?? [])]
    while (stack.length) {
      const id = stack.pop()!
      const n = tree.nodes.get(id)
      if (!n) continue
      if (n.meta.date && (!hide || !n.is_completed)) {
        const group = byDate.get(n.meta.date) ?? []
        group.push(n)
        byDate.set(n.meta.date, group)
      }
      for (const child of tree.childrenByParent.get(id) ?? []) stack.push(child)
    }
    return byDate
  }, [tree.nodes, tree.childrenByParent, hide, parent])
  function move(d: number) {
    pick(dayKey(0, new Date(year, month + d, 1, 12)))
  }
  const items = groups.get(day) ?? []
  return (
    <div className="calendar-wrap">
      <div className="calendar-layout">
        <section className="month">
          <div className="month-head">
            <h2>
              {year} 年 {month + 1} 月
            </h2>
            <button onClick={() => pick(dayKey())}>今天</button>
            <button aria-label="上个月" onClick={() => move(-1)}>
              <ChevronLeft />
            </button>
            <button aria-label="下个月" onClick={() => move(1)}>
              <ChevronRight />
            </button>
          </div>
          <div className="month-days">
            {Array.from('一二三四五六日', (d) => (
              <b key={d}>{d}</b>
            ))}
            {Array.from({ length: count }, (_, i) => {
              const d = dayKey(i - offset, first)
              const notes = groups.get(d) ?? []
              return (
                <button
                  key={d}
                  aria-label={d + ' · ' + notes.length + ' 项'}
                  aria-pressed={day === d}
                  className={
                    (d.slice(0, 7) === day.slice(0, 7) ? '' : 'muted ') +
                    (d === dayKey() ? 'today' : '')
                  }
                  onClick={() => pick(d)}
                >
                  <span>{Number(d.slice(-2))}</span>
                  {notes.slice(0, 2).map((n) => (
                    <small key={n.id} className={n.is_completed ? 'finished' : ''}>
                      {n.content || '未命名'}
                    </small>
                  ))}
                  {notes.length > 2 && <em>+{notes.length - 2}</em>}
                </button>
              )
            })}
          </div>
        </section>
        <section className="agenda">
          <h2>
            {day}
            <small>{items.length} 项</small>
          </h2>
          {access.editable && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (title.trim())
                  void bulk(
                    [{ kind: 'task', content: title.trim(), parent_id: parent, date: day }],
                    () => set(''),
                  )
              }}
            >
              <input
                aria-label="新建日历任务"
                placeholder="添加当日待办"
                value={title}
                onChange={(e) => set(e.target.value)}
              />
              <button disabled={!title.trim()} aria-label="添加当日待办">
                <Plus />
              </button>
            </form>
          )}
          {items.map((n) => (
            <div key={n.id} className="agenda-item">
              {n.meta.kind === 'todo' && <Todo node={n} />}
              <button className="agenda-name" onClick={() => zoom(n.id)}>
                <span className={n.is_completed ? 'finished' : ''}>{n.content || '未命名节点'}</span>
                <small>
                  {ancestors(tree, n.parent_id)
                    .map((x) => x.content || '未命名')
                    .join(' › ') || '顶层大纲'}
                </small>
              </button>
              {n.meta.repeat && <Repeat2 />}
              {access.editable && (
                <button title="修改日期" onClick={() => open({ kind: 'date', id: n.id })}>
                  改期
                </button>
              )}
            </div>
          ))}
          {!items.length && <p>这一天暂无安排</p>}
        </section>
      </div>
    </div>
  )
}
