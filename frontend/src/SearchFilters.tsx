import { useEffect, useRef, useState } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import { searchParts, tokens, toggleTerm } from './query'
import './search.css'

const groups = [
  { label: '完成状态', options: { 'is:completed': '已完成', '-is:completed': '未完成' }, single: true },
  {
    label: '内容',
    options: { 'is:todo': '待办', 'is:heading': '标题', 'is:quote': '引用', 'is:paragraph': '段落' },
    single: true,
  },
  {
    label: '包含',
    options: {
      'has:note': '备注',
      'has:file': '附件',
      'has:date': '日期',
      'has:repeat': '重复规则',
      'is:template': '模板',
      'is:board': '看板',
    },
  },
  {
    label: '日期',
    options: {
      'date:overdue': '逾期',
      'date:today': '今天',
      'date:tomorrow': '明天',
      'date:next7': '未来 7 天',
    },
    single: true,
  },
]

export function SearchFilters({ q: query, change: setQuery }: { q: string; change: (query: string) => void }) {
  const [open, show] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const parts = searchParts(query)
  const q = parts.words.join(' ')
  const change = (text: string) => setQuery([...parts.prefix, text].join(' ').trim())
  const words = parts.words.map((t) => t.toLowerCase())
  const dates = words.filter((t) => /^date:/.test(t))
  const selected =
    dates.length > 0 || groups.some((g) => Object.keys(g.options).some((key) => words.includes(key)))
  useEffect(() => {
    if (!open) return
    function close(e: Event) {
      if (!container.current?.contains(e.target as Node)) show(false)
    }
    function key(e: KeyboardEvent) {
      if (!e.isComposing && e.keyCode !== 229 && e.key === 'Escape') {
        e.preventDefault()
        show(false)
        container.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', close)
    document.addEventListener('focusin', close)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('focusin', close)
    }
  }, [open])
  return (
    <div className="filters" ref={container}>
      <button
        aria-expanded={open}
        className={selected ? 'selected' : ''}
        title="筛选搜索"
        aria-label="筛选搜索"
        onClick={() => show(!open)}
      >
        <SlidersHorizontal />
      </button>
      {open && (
        <div className="filter-sheet" role="group" aria-label="组合筛选">
          <div>
            <strong>组合筛选</strong>
            <button aria-label="收起筛选" onClick={() => show(false)}>
              <X />
            </button>
          </div>
          {groups.map(({ label, options, single }) => (
            <section key={label}>
              <b>{label}</b>
              <div>
                {Object.entries(options).map(([key, name]) => (
                  <button
                    key={key}
                    aria-pressed={words.includes(key)}
                    onClick={() => {
                      let base = q
                      if (key === 'date:overdue')
                        base = tokens(q)
                          .filter((t) => t.toLowerCase() !== 'is:completed')
                          .join(' ')
                      if (key === 'is:completed')
                        base = tokens(q)
                          .filter((t) => t.toLowerCase() !== 'date:overdue')
                          .join(' ')
                      if (label === '日期') {
                        setFrom('')
                        setTo('')
                      }
                      change(
                        toggleTerm(
                          base,
                          key,
                          label === '日期' ? [key, ...dates] : single ? Object.keys(options) : [key],
                        ),
                      )
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </section>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const range = 'date:' + from + '..' + to
              if (!dates.includes(range)) change(toggleTerm(q, range, dates))
            }}
          >
            <input
              aria-label="开始日期"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />{' '}
            至
            <input
              aria-label="结束日期"
              type="date"
              min={from}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
            <button disabled={(!from && !to) || !!(from && to && from > to)}>应用</button>
          </form>
          <small>用双引号搜索短语，用减号排除。用空格分隔 &gt; 搜索子项，如 #项目 &gt; -is:completed</small>
          <div>
            <button
              onClick={() => {
                setFrom('')
                setTo('')
                change(
                  tokens(q)
                    .filter(
                      (t) =>
                        !dates.includes(t.toLowerCase()) &&
                        !groups.some((g) =>
                          Object.hasOwn(g.options, t.replace(/^-(?!is:completed)/, '').toLowerCase()),
                        ),
                    )
                    .join(' '),
                )
              }}
            >
              清除筛选
            </button>
            <button onClick={() => show(false)}>查看结果</button>
          </div>
        </div>
      )}
    </div>
  )
}
