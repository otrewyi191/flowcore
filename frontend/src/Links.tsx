import { Fragment, useEffect, useRef } from 'react'
import { ArrowUpRight, CornerDownLeft, X, Unlink } from 'lucide-react'
import { ancestors, fixedLink, removeNodeLink, useStore, type Item, type Parent } from './store'
import './links.css'

export function LinkedText({
  node,
  render,
}: {
  node: Item
  render: (text: string, start: number) => React.ReactNode
}) {
  const links = useStore((s) => s.outgoing.get(node.id))
  const nodes = useStore((s) => s.nodes)
  if (!links) return render(node.content, 0)
  let at = 0
  return (
    <>
      {links.map((l) => {
        const target = nodes.get(l.target)
        if (!target) return null
        const end = Math.min(l.offset, node.content.length)
        const before = render(node.content.slice(at, end), at)
        at = end
        return (
          <Fragment key={l.id}>
            {before}
            <a
              className="node-link"
              data-node-link={l.id}
              draggable={false}
              href={fixedLink(target.id)}
              onClick={(e) => e.stopPropagation()}
              title={target.content}
            >
              <ArrowUpRight />
              {target.content || '未命名节点'}
            </a>
          </Fragment>
        )
      })}
      {render(node.content.slice(at), at)}
    </>
  )
}

export function LinkPanel({
  id,
  close,
  editable,
  reveal,
}: {
  id: string
  close: () => void
  editable: boolean
  reveal: (p: Parent, key: string) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const tree = useStore()
  const current = tree.nodes.get(id)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog className="links-dialog" ref={ref} aria-label="链接与反向链接" onCancel={close}>
      <div className="flex items-center justify-between">
        <h2>链接与反向链接</h2>
        <button aria-label="关闭链接" className="icon" onClick={close}>
          <X />
        </button>
      </div>
      <p className="truncate">{current?.content || '未命名节点'}</p>
      {(['incoming', 'outgoing'] as const).map((kind) => {
        const incoming = kind === 'incoming'
        const links = (tree[kind].get(id) ?? []).filter(
          (l) => tree.nodes.has(l.target) && tree.nodes.has(l.source),
        )
        return (
          <section key={kind}>
            <h3>
              {incoming ? '引用此节点' : '指向其他节点'} · {links.length}
            </h3>
            {links.map((l) => {
              const n = tree.nodes.get(incoming ? l.source : l.target)!
              return (
                <div key={l.id} className="link-location">
                  <button
                    onClick={() => {
                      close()
                      reveal(n.parent_id, n.id)
                    }}
                  >
                    {incoming ? <CornerDownLeft /> : <ArrowUpRight />}
                    <span>
                      <b>{n.content || '未命名节点'}</b>
                      <small>
                        {ancestors(tree, n.parent_id)
                          .map((x) => x.content || '未命名')
                          .join(' › ') || '顶层大纲'}
                      </small>
                    </span>
                  </button>
                  {editable && (
                    <button
                      className="icon"
                      title="移除链接"
                      aria-label="移除链接"
                      onClick={() => void removeNodeLink(l.id).catch(() => {})}
                    >
                      <Unlink />
                    </button>
                  )}
                </div>
              )
            })}
          </section>
        )
      })}
    </dialog>
  )
}
export function CopyAddress({ url, external, close }: { url: string; external?: boolean; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
    ref.current?.querySelector('input')?.select()
  }, [])
  const title = external ? '只读分享链接' : '节点固定链接'
  return (
    <dialog ref={ref} onCancel={close} aria-label={title}>
      <h2>{title}</h2>
      <p>{external ? '复制下面的地址即可分享此节点。' : '复制下面的地址后，可回到此节点。访问仍需原有权限。'}</p>
      <input
        className="permalink"
        aria-label="节点地址"
        value={url}
        readOnly
        onFocus={(e) => e.target.select()}
      />
      <button className="secondary" onClick={close}>
        关闭
      </button>
    </dialog>
  )
}
