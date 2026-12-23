import { useLayoutEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Plus, Repeat2 } from 'lucide-react'
import { ancestors, bulk, dayKey, useStore, type Item, type Tree, type Line, type Parent } from './store'
import { useNavigation } from './Navigation'
import { Todo, useTasks } from './Tasks'

export interface CalendarPage {
  mode: 'day' | 'month' | 'agenda'
  day: string
  today?: boolean
}
export function validDay(day: string) {
  const d = new Date(day + 'T12:00:00')
  return d.getFullYear() > 0 && d.getFullYear() <= 9999 && dayKey(0, d) === day
}
const monthName = new Intl.DateTimeFormat('en-US', { month: 'short' })
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short' })
const dateOf = (day: string) => new Date(day + 'T12:00:00')
export function caption(day: string) {
  const date = dateOf(day)
  return weekday.format(date) + ', ' + monthName.format(date) + ' ' + date.getDate()
}

// A dated node starts a new daily branch only when its nearest dated ancestor
// belongs to another day. Keep the real parent and ordering for edits.
export function calendarIndex(tree: Tree, scope: Parent, hide: boolean) {
  const groups = new Map<string, Item[]>()
  const roots = new Map<string, Line[]>()
  const stack = (scope ? [scope] : (tree.childrenByParent.get(null) ?? []))
    .map((id) => ({ id, inherited: '' }))
    .reverse()
  while (stack.length) {
    const { id, inherited } = stack.pop()!
    const n = tree.nodes.get(id)
    if (!n) continue
    const date = n.meta.date
    const hidden = hide && n.is_completed
    if (date && !hidden) {
      const group = groups.get(date) ?? []
      group.push(n)
      groups.set(date, group)
      if (inherited !== date) {
        const rows = roots.get(date) ?? []
        rows.push({ id, key: id, projected: false, depth: 0 })
        roots.set(date, rows)
      }
    }
    const kids = tree.childrenByParent.get(id) ?? []
    for (let i = kids.length - 1; i >= 0; i--)
      stack.push({ id: kids[i], inherited: hidden ? '' : date || inherited })
  }
  return { groups, roots }
}
type Groups = Map<string, Item[]>

export function DayHeading({ day, title }: { day: string; title?: string }) {
  const relative =
    day === dayKey() ? 'Today' : day === dayKey(1) ? 'Tomorrow' : day === dayKey(-1) ? 'Yesterday' : ''
  return (
    <time dateTime={day}>
      {relative && <strong>{relative}, </strong>}
      <span>{title || caption(day)}</span>
    </time>
  )
}

export function CalendarPath({ page }: { page: CalendarPage }) {
  const { root, zoom } = useNavigation()
  const { day, mode } = page
  const date = dateOf(day)
  const label = monthName.format(date)
  const picker = useRef<HTMLDialogElement>(null)
  const [year, changeYear] = useState(date.getFullYear())
  return (
    <>
      <div className="crumb">
        <ChevronRight />
        <button onClick={() => zoom(null, { mode: 'month', day: dayKey() })}>Calendar</button>
      </div>
      <div className="crumb">
        <ChevronRight />
        <button
          title="选择年月"
          onClick={() => {
            changeYear(date.getFullYear())
            picker.current?.showModal()
          }}
        >
          {day.slice(0, 4)}
        </button>
        <dialog
          className="year-picker"
          ref={picker}
          aria-label="选择年月"
          onClick={(e) => {
            if (e.target === e.currentTarget) picker.current?.close()
          }}
        >
          <div>
            <div className="month-head">
              <button aria-label="上一年" disabled={year <= 1} onClick={() => changeYear(year - 1)}>
                <ChevronLeft />
              </button>
              <strong>{year} 年</strong>
              <button aria-label="下一年" disabled={year >= 9999} onClick={() => changeYear(year + 1)}>
                <ChevronRight />
              </button>
            </div>
            <div className="months">
              {Array.from({ length: 12 }, (_, i) => (
                <button
                  key={i}
                  aria-pressed={year === date.getFullYear() && i === date.getMonth()}
                  onClick={() => {
                    const value = dateOf(day)
                    value.setFullYear(year, i, 1)
                    picker.current?.close()
                    zoom(root, { mode: 'month', day: dayKey(0, value) })
                  }}
                >
                  {i + 1} 月
                </button>
              ))}
            </div>
            <button onClick={() => picker.current?.close()}>取消</button>
          </div>
        </dialog>
      </div>
      <div className="crumb">
        <ChevronRight />
        <button onClick={() => zoom(root, { mode: 'month', day })}>{label}</button>
      </div>
      {mode === 'agenda' && (
        <div className="crumb">
          <ChevronRight />
          <time dateTime={day}>
            {caption(day)}, {date.getFullYear()}
          </time>
        </div>
      )}
    </>
  )
}

export function MonthGrid({
  day,
  groups,
  pick,
  browse,
  countNotes,
}: {
  day: string
  groups?: Groups
  pick: (day: string) => void
  browse: (day: string) => void
  countNotes?: (day: string) => number
}) {
  const active = dateOf(day)
  const year = active.getFullYear(),
    month = active.getMonth()
  const first = dateOf(day.slice(0, 7) + '-01')
  const offset = (first.getDay() + 6) % 7
  const last = new Date(first)
  last.setMonth(month + 1, 0)
  const count = Math.ceil((offset + last.getDate()) / 7) * 7
  function move(d: number) {
    const next = new Date(first)
    next.setMonth(month + d)
    const value = dayKey(0, next)
    if (validDay(value)) browse(value)
  }

  return (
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
          if (!validDay(d)) return <span key={d} />
          const notes = groups?.get(d) ?? []
          const total = countNotes?.(d) ?? notes.length
          return (
            <button
              key={d}
              aria-label={d + ' · ' + total + ' 项'}
              aria-pressed={day === d}
              className={
                (d.slice(0, 7) === day.slice(0, 7) ? '' : 'muted ') + (d === dayKey() ? 'today' : '')
              }
              onClick={() => pick(d)}
            >
              <span>{Number(d.slice(-2))}</span>
              {!!countNotes && !!total && <i className="day-dot" />}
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
  )
}

export function DayStrip({
  day,
  groups,
  journals,
}: {
  day: string
  groups?: Groups
  journals?: Map<string, Item>
}) {
  const { zoom, root } = useNavigation()
  const children = useStore((s) => s.childrenByParent)
  const picker = useRef<HTMLDialogElement>(null)
  const [month, browse] = useState('')
  function countNotes(key: string) {
    const note = journals?.get(key)
    return note
      ? (children.get(note.id)?.length ?? 0) + Number(!!note.note)
      : (groups?.get(key)?.length ?? 0)
  }
  function showMonth(key: string) {
    if (!journals) {
      zoom(root, { mode: 'month', day: key })
      return
    }
    browse(key)
    picker.current?.showModal()
  }
  function pick(key: string) {
    picker.current?.close()
    if (validDay(key)) zoom(journals ? null : root, { mode: journals ? 'day' : 'agenda', day: key })
  }
  const strip = useRef<HTMLDivElement>(null)
  const current = useRef<HTMLButtonElement>(null)
  const date = dateOf(day)
  const today = dayKey()
  function step(delta: number) {
    const key = dayKey(delta, date)
    if (validDay(key)) pick(key)
  }
  const jumpYear = Math.min(9999, dateOf(dayKey(30, date)).getFullYear())
  // Recenter the scroll window only on navigation, not on every keystroke.
  useLayoutEffect(() => {
    if (strip.current && current.current) strip.current.scrollLeft = current.current.offsetLeft
  }, [day])
  return (
    <div className="day-strip">
      <div className="day-controls">
        <button aria-label="前一天" onClick={() => step(-1)}>
          <ChevronLeft />
        </button>
        <button aria-label="打开月历" title="打开月历" onClick={() => showMonth(day)}>
          <CalendarDays />
        </button>
        <button aria-label="后一天" onClick={() => step(1)}>
          <ChevronRight />
        </button>
      </div>
      <div className="day-track" ref={strip} role="group" aria-label="选择日期">
        {Array.from({ length: 62 }, (_, i) => {
          const delta = i - 31
          const key = dayKey(delta, date)
          if (!validDay(key)) return null
          const d = dateOf(key)
          const count = countNotes(key)
          return (
            <button
              key={key}
              ref={delta === 0 ? current : null}
              aria-label={key + ' · ' + count + ' 项'}
              aria-pressed={delta === 0}
              aria-current={key === today ? 'date' : undefined}
              className={count ? 'scheduled' : ''}
              onClick={() => step(delta)}
            >
              <small>{delta === 0 || d.getDate() === 1 ? monthName.format(d) : ''}</small>
              <span>{weekday.format(d).slice(0, 2)}</span>
              <b>{d.getDate()}</b>
            </button>
          )
        })}
        {journals &&
          Array.from({ length: 12 }, (_, i) => {
            const value = dateOf(day)
            value.setFullYear(jumpYear, i, 1)
            const key = dayKey(0, value)
            return (
              <button
                className="month-jump"
                key={'month-' + key}
                aria-label={'选择月份 ' + key.slice(0, 7)}
                onClick={() => showMonth(key)}
              >
                {i === 0 && <small>{jumpYear}</small>}
                {monthName.format(value)}
              </button>
            )
          })}
        <div aria-hidden="true" className="strip-end" />
      </div>
      {journals && (
        <dialog
          className="journal-picker"
          ref={picker}
          aria-label="选择笔记日期"
          onClose={() => browse('')}
          onClick={(e) => {
            if (e.target === e.currentTarget) picker.current?.close()
          }}
        >
          {month && (
            <div>
              <MonthGrid day={month} pick={pick} browse={browse} countNotes={countNotes} />
              <div className="picker-actions">
                <input
                  aria-label="跳转到日期"
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                  value={month}
                  onChange={(e) => {
                    if (validDay(e.target.value)) browse(e.target.value)
                  }}
                />
                <button onClick={() => pick(month)}>打开笔记</button>
                <button onClick={() => picker.current?.close()}>取消</button>
              </div>
            </div>
          )}
        </dialog>
      )}
    </div>
  )
}

export function Calendar({ day, groups }: { day: string; groups: Groups }) {
  const tree = useStore()
  const { root, zoom, access } = useNavigation()
  const parent = root ?? access.root_node_id ?? null
  const pick = (day: string) => {
    if (validDay(day)) zoom(root, { mode: 'month', day })
  }
  const [title, set] = useState('')
  const open = useTasks()
  const items = groups.get(day) ?? []
  return (
    <div className="calendar-wrap">
      <div className="calendar-layout">
        <MonthGrid day={day} groups={groups} pick={pick} browse={pick} />
        <section className="agenda">
          <h2>
            <button
              className="open-day"
              aria-label="打开当天大纲"
              onClick={() => zoom(root, { mode: 'agenda', day })}
            >
              {day}
              <ChevronRight />
            </button>
            <small>{items.length} 项</small>
            {!access.root_node_id && (
              <button className="jump-diary" onClick={() => zoom(null, { mode: 'day', day })}>
                当天笔记
              </button>
            )}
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
