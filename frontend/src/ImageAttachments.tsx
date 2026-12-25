import { useEffect, useState, type DragEvent } from 'react'
import { Download } from 'lucide-react'
import { report, request, uploadAttachment, uploadAttachmentChildren, useStore, type Item } from './store'
import { ImageViewer } from './ImageViewer'
import { imageDownloadUrl, ImageOptions } from './ImageOptions'
import './imageAttachments.css'

export interface Attachment {
  id: string
  original_name: string
  size_bytes: number
  mime_type: string
}

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export function attachmentDropTarget(node: string) {
  return {
    onDragOverCapture(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'copy'
      event.currentTarget.setAttribute('data-file-drop', '')
    },
    onDragLeaveCapture(event: DragEvent) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        event.currentTarget.removeAttribute('data-file-drop')
    },
    onDropCapture(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.removeAttribute('data-file-drop')
      const files = Array.from(event.dataTransfer.files)
      if (files.length) void uploadAttachmentChildren(node, files)
    },
  }
}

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
  const [result, setResult] = useState<{ id: string; files: Attachment[] }>()
  const [viewing, setViewing] = useState<string>()
  const [failed, setFailed] = useState(new Set<string>())
  useEffect(() => {
    if (!count) return
    const controller = new AbortController()
    void request<Attachment[]>('nodes/' + id + '/attachments', 'GET', undefined, controller.signal)
      .then((files) => {
        if (!controller.signal.aborted)
          setResult({ id, files })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult(undefined)
      })
    return () => controller.abort()
  }, [id, count])
  if (!count || result?.id !== id || !result.files.length) return null
  const images = result.files.filter((file) => imageTypes.has(file.mime_type))
  const downloads = result.files.filter((file) => !imageTypes.has(file.mime_type))
  const active = images.findIndex((image) => image.id === viewing)
  return (
    <div className="image-attachments">
      {downloads.map((file) => (
        <a
          key={file.id}
          className="attachment-download"
          href={imageDownloadUrl(file.id)}
          aria-label={'下载 ' + file.original_name}
          title={file.original_name}
          onClick={(event) => event.stopPropagation()}
        >
          <Download /> 下载附件
        </a>
      ))}
      {images.map((image) => (
        <div key={image.id} className="image-thumbnail-frame">
          <button
            type="button"
            className="image-thumbnail"
            aria-label={'查看图片 ' + image.original_name}
            aria-haspopup="dialog"
            onClick={(event) => {
              event.stopPropagation()
              setViewing(image.id)
            }}
          >
            {failed.has(image.id) ? <span>查看原图</span> : <img
              alt={image.original_name}
              src={imageDownloadUrl(image.id) + '/thumbnail'}
              loading="lazy"
              decoding="async"
              onError={() => setFailed((ids) => new Set(ids).add(image.id))}
            />}
          </button>
          <ImageOptions id={image.id} name={image.original_name} view={() => setViewing(image.id)} />
        </div>
      ))}
      {active >= 0 && (
        <ImageViewer
          image={images[active]}
          index={active}
          total={images.length}
          change={(index) => setViewing(images[index].id)}
          close={() => setViewing(undefined)}
        />
      )}
    </div>
  )
}
