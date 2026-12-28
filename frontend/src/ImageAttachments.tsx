import { useEffect, useId, useRef, useState, type DragEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Download, ImageIcon } from 'lucide-react'
import { deleteImage, report, request, uploadAttachment, uploadAttachmentChildren, useStore, type Item } from './store'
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
const compactPreviewLimit = 7
export const isPreviewImage = (file: Attachment) => imageTypes.has(file.mime_type)

type HoverPreview = { id: string; left: number; top: number; width: number; height: number }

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

export function ImageAttachments({ node, editable }: { node: Item; editable: boolean }) {
  const { id, attachment_count: count } = node
  const [result, setResult] = useState<{ id: string; files: Attachment[] }>()
  const [expanded, setExpanded] = useState(false)
  const [viewing, setViewing] = useState<string>()
  const [hoverPreview, setHoverPreview] = useState<HoverPreview>()
  const [failed, setFailed] = useState(new Set<string>())
  const removing = useRef(false)
  const imageGroup = useRef<HTMLDivElement>(null)
  const outsidePress = useRef(false)
  const previewsId = useId()
  const files = count && result?.id === id ? result.files : []
  const images = files.filter(isPreviewImage)
  const compactImages = images.slice(0, compactPreviewLimit)
  const downloads = files.filter((file) => !isPreviewImage(file))
  const active = images.findIndex((image) => image.id === viewing)
  const viewerOpen = active >= 0
  const hovering = !!hoverPreview
  useEffect(() => {
    if (!hovering) return
    const controller = new AbortController()
    const hide = () => setHoverPreview(undefined)
    window.addEventListener('scroll', hide, { capture: true, signal: controller.signal })
    window.addEventListener('resize', hide, { signal: controller.signal })
    window.addEventListener('blur', hide, { signal: controller.signal })
    return () => controller.abort()
  }, [hovering])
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
  useEffect(() => {
    if (!expanded || viewerOpen) return
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const isOutside = (event: Event) => event.target instanceof Node && !imageGroup.current?.contains(event.target)
    const clearPress = () => { outsidePress.current = false }
    // Wait for the outside click to land before changing the height of the outline.
    document.addEventListener('pointerdown', (event) => { outsidePress.current = isOutside(event) }, options)
    document.addEventListener('pointerup', clearPress, options)
    document.addEventListener('pointercancel', clearPress, options)
    document.addEventListener('click', (event) => { if (isOutside(event)) setExpanded(false) }, options)
    return () => {
      controller.abort()
      clearPress()
    }
  }, [expanded, viewerOpen])
  if (!files.length) return null

  function previewOnHover(event: PointerEvent<HTMLSpanElement>, image: Attachment) {
    if (event.pointerType !== 'mouse' || event.buttons || failed.has(image.id)) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const margin = 8
    const { innerWidth, innerHeight } = window
    const maxWidth = Math.min(800, innerWidth - margin * 2)
    const maxHeight = Math.min(550, innerHeight - margin * 2)
    if (maxWidth <= 0 || maxHeight <= 0) return

    const above = bounds.top - margin * 2
    const below = innerHeight - bounds.bottom - margin * 2
    const before = bounds.left - margin * 2
    const after = innerWidth - bounds.right - margin * 2
    const verticalHeight = Math.min(maxHeight, Math.max(above, below))
    const sideWidth = Math.min(maxWidth, Math.max(before, after))
    // Pick the placement with more room for the image, preferring above/below on a tie.
    const beside = sideWidth * maxHeight > maxWidth * verticalHeight
    const width = beside ? sideWidth : maxWidth
    const height = beside ? maxHeight : verticalHeight
    const left = beside
      ? (after >= before ? bounds.right + margin : bounds.left - width - margin)
      : Math.max(margin, Math.min(bounds.left + (bounds.width - width) / 2, innerWidth - width - margin))
    const top = beside
      ? Math.max(margin, Math.min(bounds.top + (bounds.height - height) / 2, innerHeight - height - margin))
      : (below >= above ? bounds.bottom + margin : bounds.top - height - margin)
    if (width > 0 && height > 0) setHoverPreview({ id: image.id, left, top, width, height })
  }

  async function remove(image: Attachment) {
    if (!editable || removing.current) return
    removing.current = true
    try {
      await deleteImage(image.id)
      setResult((current) => current?.id === id
        ? { id, files: current.files.filter((file) => file.id !== image.id) }
        : current)
      setViewing((current) => current === image.id ? undefined : current)
    } catch (error) {
      report(error)
    } finally {
      removing.current = false
    }
  }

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
      {!!images.length && (
        <div
          className="image-attachment-group"
          ref={imageGroup}
          onBlur={(event) => {
            const next = event.relatedTarget
            if (!viewerOpen && !outsidePress.current && (!(next instanceof Node) || !event.currentTarget.contains(next)))
              setExpanded(false)
          }}
        >
          <button
            type="button"
            className="image-attachment-toggle"
            aria-expanded={expanded}
            aria-controls={previewsId}
            onClick={(event) => {
              event.stopPropagation()
              event.currentTarget.focus({ preventScroll: true })
              setHoverPreview(undefined)
              setExpanded(!expanded)
            }}
          >
            <ChevronRight aria-hidden="true" />
            <ImageIcon aria-hidden="true" />
            图片（{images.length} 张）
            {!expanded && (
              <span className="image-attachment-strip" aria-hidden="true">
                {compactImages.map((image) => (
                  <span
                    key={image.id}
                    className="image-attachment-tile"
                    onPointerEnter={(event) => previewOnHover(event, image)}
                    onPointerLeave={() => setHoverPreview(undefined)}
                  >
                    {failed.has(image.id) ? <ImageIcon /> : <img
                      alt=""
                      src={imageDownloadUrl(image.id) + '/thumbnail'}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      onError={() => setFailed((ids) => new Set(ids).add(image.id))}
                    />}
                  </span>
                ))}
              </span>
            )}
          </button>
          {!expanded && hoverPreview && compactImages.some((image) => image.id === hoverPreview.id) && createPortal(
            <img
              key={hoverPreview.id}
              className="image-attachment-hover"
              aria-hidden="true"
              alt=""
              src={imageDownloadUrl(hoverPreview.id) + '/thumbnail?large=true'}
              style={{ left: hoverPreview.left, top: hoverPreview.top, width: hoverPreview.width, height: hoverPreview.height }}
              onError={() => setHoverPreview(undefined)}
            />,
            document.body,
          )}
          <div id={previewsId} className="image-attachment-previews" hidden={!expanded}>
            {expanded && images.map((image) => (
              <div key={image.id} className="image-thumbnail-frame">
                <button
                  type="button"
                  className="image-thumbnail"
                  data-image-keyboard
                  aria-label={'查看图片 ' + image.original_name}
                  aria-haspopup="dialog"
                  onKeyDown={(event) => {
                    if (!editable || !['Backspace', 'Delete'].includes(event.key) ||
                      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
                      event.nativeEvent.isComposing || event.keyCode === 229) return
                    event.preventDefault()
                    event.stopPropagation()
                    if (!event.repeat) void remove(image)
                  }}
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
                <ImageOptions id={image.id} name={image.original_name} view={() => setViewing(image.id)}
                  remove={editable ? () => void remove(image) : undefined} />
              </div>
            ))}
          </div>
          {viewerOpen && (
            <ImageViewer
              image={images[active]}
              index={active}
              total={images.length}
              change={(index) => setViewing(images[index].id)}
              close={() => setViewing(undefined)}
              remove={editable ? () => void remove(images[active]) : undefined}
            />
          )}
        </div>
      )}
    </div>
  )
}
