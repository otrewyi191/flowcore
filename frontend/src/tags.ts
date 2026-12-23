import { urlPattern } from './webAddress'
import type { Mark, Tree } from './store'

// Keep URL fragments inside the URL, and keep mail addresses out of the tag list.
// This expression also drives inline rendering. Keep a single matcher for preview and editing.
const mention = /(?:(?<![\w.%+-])@|@(?![\w-]+\.\w))/
const name = /[\p{L}\p{M}\p{N}_-]/u
const time = /(?:[:：][0-9]{2}){0,2}/
export const inlinePattern = new RegExp(
  '(' +
    urlPattern.source +
    '|#' +
    name.source +
    '+|' +
    mention.source +
    name.source +
    '+' +
    time.source +
    ')',
  'giu',
)
const completing = new RegExp(
  '(?:#' + name.source + '*|' + mention.source + name.source + '*(?:[:：][0-9]{0,2}){0,2})$',
  'iu',
)

// Tokenize before applying bold/color styles, which may split a single tag.
export function inlineMatches(text: string, marks: Mark[], start = 0) {
  const links = marks.filter((m) => m.style === 'link')
  return Array.from(text.matchAll(inlinePattern)).filter(
    (match) =>
      (match[0].startsWith('#') || match[0].startsWith('@')) &&
      !links.some((m) => m.from < start + match.index + match[0].length && m.to > start + match.index),
  )
}
export function tagClass(tag: string, activeTags: ReadonlySet<string>) {
  return activeTags.has(tag.toLowerCase()) ? 'tag tag-match' : 'tag'
}

export function tagPrefix(before: string) {
  const prefix = before.match(completing)?.[0]
  if (!prefix || /https?:\/\/[^\s<>"'，。；！？、（）]*$/i.test(before)) return
  return prefix
}

export type TagCount = [text: string, count: number]
// Zustand replaces the node map on every change. Reuse one index between panes
// and autocomplete without retaining snapshots from earlier workspaces.
const byName = new Intl.Collator('zh-CN', { numeric: true })
const cache = new WeakMap<Tree['nodes'], TagCount[]>()
export function collectTags(nodes: Tree['nodes']) {
  const previous = cache.get(nodes)
  if (previous) return previous
  const counts = new Map<string, TagCount>()
  for (const n of nodes.values()) {
    const seen = new Set<string>()
    for (const match of (n.content + ' ' + n.note).matchAll(inlinePattern)) {
      const tag = match[0]
      if (tag[0] !== '#' && tag[0] !== '@') continue
      const key = tag.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const current = counts.get(key)
      if (current) current[1]++
      else counts.set(key, [tag, 1])
    }
  }
  const result = [...counts.values()].sort((a, b) => b[1] - a[1] || byName.compare(a[0], b[0]))
  cache.set(nodes, result)
  return result
}
