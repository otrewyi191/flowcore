import { Download, Ellipsis, ExternalLink, Maximize, Trash2 } from 'lucide-react'
import { useId, useRef } from 'react'
import { base } from './store'

export function imageDownloadUrl(id: string) {
  return base + 'attachments/' + id
}

export function ImageOptions({ id, name, view, remove }: {
  id: string
  name: string
  view?: () => void
  remove?: () => void
}) {
  const popupId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const url = imageDownloadUrl(id)

  return (
    <div className="image-options" onClick={(event) => event.stopPropagation()}>
      <button type="button" className="image-options-trigger" aria-label={'图片选项 ' + name}
        title="图片选项" popoverTarget={popupId} onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          popup.current!.style.setProperty('--image-options-top', `${box.bottom + 4}px`)
          popup.current!.style.setProperty('--image-options-right', `${Math.max(8, innerWidth - box.right)}px`)
        }}
      >
        <Ellipsis />
      </button>
      <div id={popupId} ref={popup} popover="auto" className="image-options-popover"
        data-removable={remove ? '' : undefined} aria-label="图片操作">
        {view && (
          <button type="button" onClick={() => { popup.current?.hidePopover(); view() }}>
            <Maximize /> 全屏查看
          </button>
        )}
        <a href={url + '/preview'} target="_blank" rel="noopener" onClick={() => popup.current?.hidePopover()}>
          <ExternalLink /> 查看原图
        </a>
        <a href={url} onClick={() => popup.current?.hidePopover()}>
          <Download /> 下载原图
        </a>
        {remove && (
          <button type="button" className="danger" onClick={() => { popup.current?.hidePopover(); remove() }}>
            <Trash2 /> 删除图片
          </button>
        )}
      </div>
    </div>
  )
}
