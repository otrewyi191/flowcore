import { useEffect, useState } from 'react'
import { base, report, request, uploadAttachment, useStore, type Item } from './store'
import './imageAttachments.css'

export interface Attachment {
  id: string
  original_name: string
  size_bytes: number
  mime_type: string
}

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export function clipboardImages(data: DataTransfer | null) {
  if (!data) return []
  const files = Array.from(data.files)
  return (files.length ? files : Array.from(data.items, (item) => item.getAsFile())).filter(
    (file): file is File => !!file && imageTypes.has(file.type),
  )
}

export async function refreshAttachments(node: string) {
  const files = await request<Attachment[]>('nodes/' + node + '/attachments')
  useStore.setState((s) => {
    const item = s.nodes.get(node)
    if (!item || item.attachment_count === files.length) return s
    return { nodes: new Map(s.nodes).set(node, { ...item, attachment_count: files.length }) }
  })
  return files
}

export async function uploadPastedImages(node: string, images: File[]) {
  let uploaded = false
  for (const image of images) {
    try {
      await uploadAttachment(node, image)
      uploaded = true
    } catch (error) {
      report(error)
    }
  }
  if (uploaded) await refreshAttachments(node).catch(report)
}

export function ImageAttachments({ node }: { node: Item }) {
  const { id, attachment_count: count } = node
  const [result, setResult] = useState<{ id: string; images: Attachment[] }>()
  useEffect(() => {
    if (!count) return
    const controller = new AbortController()
    void request<Attachment[]>('nodes/' + id + '/attachments', 'GET', undefined, controller.signal)
      .then((files) => {
        if (!controller.signal.aborted)
          setResult({ id, images: files.filter((file) => imageTypes.has(file.mime_type)) })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult(undefined)
      })
    return () => controller.abort()
  }, [id, count])
  if (!count || result?.id !== id || !result.images.length) return null
  return (
    <div className="image-attachments">
      {result.images.map((image) => (
        <img
          key={image.id}
          alt={image.original_name}
          src={base + 'attachments/' + image.id + '/preview'}
          loading="lazy"
          decoding="async"
        />
      ))}
    </div>
  )
}
