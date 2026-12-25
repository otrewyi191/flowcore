import { ChevronLeft, ChevronRight, Maximize, Minus, Plus, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type Attachment } from './ImageAttachments'
import { imageDownloadUrl, ImageOptions } from './ImageOptions'

type Size = { width: number; height: number }

export function ImageViewer({ image, index, total, change, close, remove }: {
  image: Attachment
  index: number
  total: number
  change: (index: number) => void
  close: () => void
  remove?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 })
  const [loaded, setLoaded] = useState<(Size & { id: string }) | null>(null)
  const [failed, setFailed] = useState<string>()
  const [zoom, setZoom] = useState<number>()
  const preview = imageDownloadUrl(image.id) + '/preview'
  const size = loaded?.id === image.id ? loaded : null
  const fit = size && viewport.width && viewport.height
    ? Math.min(4, (viewport.width - 24) / size.width, (viewport.height - 24) / size.height)
    : 1
  const scale = zoom ?? fit
  const minScale = Math.min(fit, 0.25)

  useLayoutEffect(() => {
    dialog.current?.showModal()
    const view = stage.current!
    function measure() {
      setViewport({ width: Math.max(25, view.clientWidth), height: Math.max(25, view.clientHeight) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    return () => observer.disconnect()
  }, [])

  function step(by: number) {
    if (index + by < 0 || index + by >= total) return
    setZoom(undefined)
    change(index + by)
  }

  function scaleBy(factor: number) {
    setZoom(Math.max(minScale, Math.min(4, scale * factor)))
  }

  const panning = !!size && (size.width * scale + 24 > viewport.width || size.height * scale + 24 > viewport.height)

  return createPortal(
    <dialog
      ref={dialog}
      className="image-viewer"
      aria-label="图片预览"
      onClose={close}
      onClick={(event) => {
        event.stopPropagation()
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}
      onTouchStart={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (remove && !event.shiftKey && ['Backspace', 'Delete'].includes(event.key)) {
          event.stopPropagation()
          if (!event.repeat) remove()
        } else if (event.key === 'ArrowLeft') step(-1)
        else if (event.key === 'ArrowRight') step(1)
        else if (size && (event.key === '+' || event.key === '=')) scaleBy(1.5)
        else if (size && event.key === '-') scaleBy(1 / 1.5)
        else if (size && event.key === '0') setZoom(undefined)
        else return
        event.preventDefault()
      }}
    >
      <header className="image-viewer-bar">
        <span className="image-viewer-file" title={image.original_name}>{image.original_name}</span>
        <ImageOptions id={image.id} name={image.original_name} remove={remove} />
        <button className="image-viewer-close" type="button" aria-label="关闭图片预览" title="关闭（Esc）" autoFocus onClick={() => dialog.current?.close()}><X /></button>
      </header>
      <div
        className="image-viewer-stage"
        data-pan={panning || undefined}
        ref={stage}
        onPointerDown={(event) => {
          if (!panning || event.pointerType !== 'mouse' || event.button !== 0 || !(event.target instanceof HTMLImageElement)) return
          const el = event.currentTarget
          drag.current = { x: event.clientX + el.scrollLeft, y: event.clientY + el.scrollTop }
          el.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (drag.current) event.currentTarget.scrollTo(drag.current.x - event.clientX, drag.current.y - event.clientY)
        }}
        onLostPointerCapture={() => { drag.current = null }}
      >
        <div className="image-viewer-canvas" onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close()
        }}>
          {failed === image.id ? <p role="status">无法载入图片</p> : (
            <img
              key={image.id}
              src={preview}
              alt={image.original_name}
              draggable={false}
              onLoad={({ currentTarget: img }) => setLoaded({ id: image.id, width: img.naturalWidth, height: img.naturalHeight })}
              onError={() => setFailed(image.id)}
              style={size ? { width: size.width * scale, height: size.height * scale } : { visibility: 'hidden', width: 0, height: 0 }}
            />
          )}
        </div>
      </div>
      <footer className="image-viewer-bar image-viewer-tools">
        {total > 1 && (
          <div className="image-viewer-group">
            <button type="button" aria-label="上一张" disabled={index === 0} onClick={() => step(-1)}><ChevronLeft /></button>
            <span aria-live="polite">{index + 1} / {total}</span>
            <button type="button" aria-label="下一张" disabled={index === total - 1} onClick={() => step(1)}><ChevronRight /></button>
          </div>
        )}
        <div className="image-viewer-group">
          <button type="button" aria-label="缩小图片" title="缩小（−）" disabled={!size || scale <= minScale} onClick={() => scaleBy(1 / 1.5)}><Minus /></button>
          <button type="button" aria-label="原始大小（100%）" title="原始大小（100%）" disabled={!size} onClick={() => setZoom(1)}>
            {size ? Math.round(scale * 100) + '%' : '—'}
          </button>
          <button type="button" aria-label="放大图片" title="放大（+）" disabled={!size || scale >= 4} onClick={() => scaleBy(1.5)}><Plus /></button>
          <button type="button" aria-label="适应屏幕" title="适应屏幕（0）" disabled={!size} onClick={() => setZoom(undefined)}><Maximize /></button>
        </div>
      </footer>
    </dialog>,
    document.body,
  )
}
