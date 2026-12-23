import { useState } from 'react'
import { AtSign, ChevronRight, Hash } from 'lucide-react'
import { useNavigation } from './Navigation'
import { tokens, toggleTerm } from './query'
import { useStore } from './store'
import { collectTags, type TagCount } from './tags'

export function TagGroups() {
  const tags = useStore((s) => collectTags(s.nodes))
  return (
    <>
      <Group prefix="#" title="事务 · 分类 · 特征" tags={tags.filter(([tag]) => tag.startsWith('#'))} />
      <Group prefix="@" title="人物 · 时间 · 地点" tags={tags.filter(([tag]) => tag.startsWith('@'))} />
    </>
  )
}

function Group({ prefix, title, tags }: { prefix: '#' | '@'; title: string; tags: TagCount[] }) {
  const { search, query } = useNavigation()
  const active = tokens(query).map((t) => t.toLowerCase())
  const [all, expand] = useState(false)
  const Icon = prefix === '#' ? Hash : AtSign
  const limit = 10
  return (
    <details className="tag-group" data-prefix={prefix} open={tags.length > 0}>
      <summary aria-label={prefix + ' 标签 · ' + title} title={prefix + ' ' + title}>
        <ChevronRight />
        <Icon />
        <span className="truncate">{title}</span>
        <small>{tags.length}</small>
      </summary>
      <div className="tags">
        {!tags.length && (
          <p>{prefix === '#' ? '输入 #项目 或 #重要 归类笔记' : '输入 @小林、@10:30 或 @上海'}</p>
        )}
        {(all ? tags : tags.slice(0, limit)).map(([tag, count]) => {
          const selected = active.includes(tag.toLowerCase())
          return (
            <button
              key={tag}
              aria-label={tag}
              aria-pressed={selected}
              title={tag + ' · ' + count + ' 条笔记'}
              className={selected ? 'active' : ''}
              onClick={() => search(toggleTerm(query, tag))}
            >
              <b>{prefix}</b>
              <span className="truncate">{tag.slice(1)}</span>
              <small>{count}</small>
            </button>
          )
        })}
        {tags.length > limit && (
          <button className="tag-more" onClick={() => expand(!all)}>
            {all ? '收起' : '查看其余 ' + (tags.length - limit) + ' 个标签'}
          </button>
        )}
      </div>
    </details>
  )
}
