import { Fragment, lazy, Suspense, type ReactNode } from 'react'
import './noteCode.css'

const Highlight = lazy(() => import('./NoteCodeHighlight').catch(() => ({
  default: ({ code }: { code: string }) => code,
})))

export function NoteCode({ text, prose }: {
  text: string
  prose: (text: string, offset: number) => ReactNode
}) {
  const blocks: ReactNode[] = []
  let start = 0
  let opening: RegExpMatchArray | undefined
  for (const fence of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm)) {
    if (!opening) {
      if (fence[1][0] !== '`' || !fence[2].includes('`')) opening = fence
      continue
    }
    if (fence[2].trim() || fence[1][0] !== opening[1][0] || fence[1].length < opening[1].length)
      continue

    const openAt = opening.index!
    const closeAt = fence.index!
    const code = text.slice(openAt + opening[0].length, closeAt)
    const language = opening[2].trim().split(/\s+/, 1)[0].toLowerCase()
    // Keep fences in the DOM text for note offsets and outline clipboard copies.
    blocks.push(
      <Fragment key={openAt}>
        {prose(text.slice(start, openAt), start)}
        <span hidden>{opening[0]}</span>
        <pre className="note-code"><code>
          {language ? (
            <Suspense fallback={code}><Highlight code={code} language={language} /></Suspense>
          ) : code}
        </code></pre>
        <span hidden>{fence[0]}</span>
      </Fragment>,
    )
    start = closeAt + fence[0].length
    opening = undefined
  }
  if (!blocks.length) return prose(text, 0)
  return <>{blocks}{prose(text.slice(start), start)}</>
}
