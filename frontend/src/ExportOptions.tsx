import { useMemo, useRef, useState } from 'react'
import { Copy, Download } from 'lucide-react'
import {
  downloadExport,
  exportFormats,
  formattedHtml,
  markdown,
  opml,
  outline,
  plainText,
} from './formats'
import { useStore, type Parent } from './store'
import './export.css'

export function ExportOptions({ node }: { node: Parent }) {
  const [index, select] = useState(0)
  const [status, setStatus] = useState('')
  const container = useRef<HTMLDivElement>(null)
  const nodes = useStore((s) => s.nodes)
  const childrenByParent = useStore((s) => s.childrenByParent)
  const saving = useStore((s) => s.dirty || !!s.pending)
  const format = exportFormats[index]
  const rows = useMemo(
    () => (node && !nodes.has(node) ? [] : outline({ nodes, childrenByParent }, node, true)),
    [node, nodes, childrenByParent],
  )
  const content = useMemo(() => {
    switch (format.id) {
      case 'html':
        return formattedHtml(rows)
      case 'md':
        return markdown(rows)
      case 'txt':
        return plainText(rows)
      case 'opml':
        return opml(rows)
    }
  }, [format, rows])

  async function copy() {
    const html = format.id === 'html' ? content : undefined
    const text = html === undefined ? content : plainText(rows)
    let copied = false
    try {
      if (html === undefined) {
        await navigator.clipboard.writeText(text)
      } else {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([text], { type: 'text/plain' }),
            'text/html': new Blob([html], { type: 'text/html' }),
          }),
        ])
      }
      copied = true
    } catch {
      const field = document.createElement('textarea')
      field.value = text
      field.className = 'export-copy-field'
      const button = document.activeElement
      const decorate = (event: ClipboardEvent) => {
        if (!event.clipboardData) return
        event.clipboardData.setData('text/plain', text)
        if (html !== undefined) event.clipboardData.setData('text/html', html)
        event.preventDefault()
      }
      field.addEventListener('copy', decorate)
      container.current?.append(field)
      field.select()
      try {
        copied = document.execCommand('copy')
      } catch {
        copied = false
      } finally {
        field.remove()
        if (button instanceof HTMLElement) button.focus({ preventScroll: true })
      }
    }
    setStatus(copied ? '已复制' : '无法访问剪贴板，可以下载文件')
  }

  return (
    <div className="export-options" ref={container}>
      <div role="group" aria-label="导出格式" className="export-formats">
        {exportFormats.map((choice, i) => (
          <button
            key={choice.id}
            aria-pressed={i === index}
            onClick={() => {
              select(i)
              setStatus('')
            }}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {format.id === 'html' ? (
        // All markup comes from DOM nodes created by formattedHtml. Note text and URLs
        // are assigned as text or validated attributes, never interpreted as markup.
        <div
          className="export-preview export-rich"
          tabIndex={0}
          aria-label="导出预览"
          dangerouslySetInnerHTML={{ __html: content }}
        />
      ) : (
        <textarea className="export-preview" aria-label="导出预览" readOnly value={content} />
      )}
      <div className="export-actions">
        <button className="primary" onClick={() => void copy()} disabled={saving || !rows.length}>
          <Copy /> 复制
        </button>
        <button
          className="secondary"
          onClick={() => downloadExport(content, format)}
          disabled={saving || !rows.length}
        >
          <Download /> 下载
        </button>
      </div>
      <span className="export-status" role="status">
        {saving ? '正在保存笔记…' : status}
      </span>
    </div>
  )
}
