import { useRef, useState } from 'react'
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, X, Search } from 'lucide-react'
import { bindings, linuxConflict, type Shortcut } from './shortcuts'

type Entry = Shortcut | readonly [string, ...string[]]
const groups: [string, Entry[]][] = [
  [
    '编辑',
    [
      'split',
      'merge',
      'note',
      'complete',
      'duplicate',
      'remove',
      'undo',
      'redo',
      'capture',
      ['连续选择', 'Shift + 点击'],
    ],
  ],
  ['移动与层级', ['indent', 'outdent', 'moveUp', 'moveDown', 'move', 'expand', 'collapse', 'toggle']],
  [
    '导航与定位',
    [
      'zoomIn',
      'zoomOut',
      'today',
      'home',
      'jump',
      'prevSibling',
      'nextSibling',
      'previousPage',
      'nextPage',
    ],
  ],
  ['文字格式', ['bold', 'italic', 'underline', 'strike', 'code', 'highlight', 'link']],
  [
    '笔记类型',
    ['heading', 'heading2', 'heading3', 'paragraph', 'codeBlock', 'quote', 'bullet', 'todo', 'number'],
  ],
  [
    '复制与引用',
    ['copyLink', 'shareLink', 'mirror', ['插入内部链接', '[['], ['插入镜像', '(('], ['拖动创建镜像', 'Shift + 拖动']],
  ],
  ['搜索与视图', ['search', 'completed', 'star', 'left', 'help', 'palette', ['节点命令', '/', '\\']]],
  ['窗格', ['newPane', 'pane', 'sendPane', 'closePane']],
  ['评论与未读', ['comment', 'read', 'previousUnread', 'nextUnread']],
  ['AI 助手', ['chat', 'ai']],
  ['演示与文件', ['present', 'print', 'export', 'sync']],
]
function row(entry: Entry) {
  return typeof entry === 'string' ? bindings[entry] : entry
}
function normalize(text: string) {
  return text.toLowerCase().replaceAll(' ', '')
}

export function Hotkeys({ close }: { close: () => void }) {
  const [query, filter] = useState('')
  const [folded, fold] = useState(new Set<string>())
  const scroll = useRef<HTMLDivElement>(null)
  const needle = normalize(query)
  const visible = groups.flatMap(([name, entries]) => {
    const items = normalize(name).includes(needle)
      ? entries
      : entries.filter((entry) =>
          [typeof entry === 'string' ? entry : '', ...row(entry)].some((part) =>
            normalize(part).includes(needle),
          ),
        )
    return items.length ? [{ name, items }] : []
  })
  const collapsed = folded.size === groups.length
  const toggleLabel = collapsed ? '展开所有分组' : '收起所有分组'
  function toggle(name: string) {
    const next = new Set(folded)
    if (!next.delete(name)) next.add(name)
    fold(next)
  }
  return (
    <section className="right-tools hotkeys" aria-label="键盘快捷键">
      <div className="tool-title">
        <h2 lang="en">Hotkeys</h2>
        <label>
          <Search />
          <input
            type="search"
            aria-label="查找快捷键"
            placeholder="查找快捷键"
            value={query}
            onChange={(e) => {
              filter(e.target.value)
              scroll.current?.scrollTo(0, 0)
            }}
          />
        </label>
        {!needle && (
          <button
            title={toggleLabel}
            aria-label={toggleLabel}
            onClick={() => {
              fold(new Set(collapsed ? [] : groups.map(([name]) => name)))
              scroll.current?.scrollTo(0, 0)
            }}
          >
            {collapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
          </button>
        )}
        <button title="关闭快捷键" aria-label="关闭快捷键" onClick={close}>
          <X />
        </button>
      </div>
      <div ref={scroll} className="tool-scroll">
        {visible.map(({ name, items }) => {
          const expanded = !!needle || !folded.has(name)
          return (
            <section key={name} className="shortcut-group" aria-label={name}>
              <h3>
                <button
                  aria-label={name}
                  aria-expanded={expanded}
                  disabled={!!needle}
                  onClick={() => toggle(name)}
                >
                  {!needle && <ChevronDown />}
                  {name}
                  <small>{items.length}</small>
                </button>
              </h3>
              {expanded && (
                <dl>
                  {items.map((entry) => {
                    const [title, ...keys] = row(entry)
                    return (
                      <div key={title} data-shortcut={typeof entry === 'string' ? entry : undefined}>
                        <dt>{title}</dt>
                        <dd>
                          {keys.map((key) => (
                            <kbd key={key}>{key}</kbd>
                          ))}
                        </dd>
                      </div>
                    )
                  })}
                </dl>
              )}
            </section>
          )
        })}
        {!visible.length && <p role="status">没有找到匹配的快捷键</p>}
        {!needle && (
          <>
            {linuxConflict && (
              <p>Linux 下 Ctrl+Shift+8 用于收藏。打开到第 8 个窗格请按 Alt+Ctrl+Shift+8。</p>
            )}
            <p>部分快捷键可能由浏览器、输入法或操作系统优先处理。</p>
          </>
        )}
      </div>
    </section>
  )
}
