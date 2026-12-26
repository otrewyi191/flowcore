import { common, createLowlight } from 'lowlight'
import type { ReactNode } from 'react'

const highlighter = createLowlight(common)
type Token = ReturnType<typeof highlighter.highlight>['children'][number]

function render(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => {
    if (token.type === 'text') return token.value
    if (token.type !== 'element') return null
    const classes = token.properties.className
    return <span key={index} className={Array.isArray(classes) ? classes.join(' ') : undefined}>
      {render(token.children)}
    </span>
  })
}

export default function NoteCodeHighlight({ code, language }: { code: string; language: string }) {
  if (!highlighter.registered(language)) return code
  return render(highlighter.highlight(language, code).children)
}
