import { useImperativeHandle, type Ref, useRef, useState, useLayoutEffect, type DragEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowUpRight,
  CheckCircle2,
  Circle,
  GripVertical,
  Layers,
  Paperclip,
  Plus,
  X,
} from 'lucide-react'
import { mirror, mutate, patch, type Item, type Parent, type Line } from './store'
import Editor, { type Selection } from './Editor'
import { Badges } from './Tasks'
import { LinkedText } from './Links'
import { YouTubePreviews } from './YouTube'
import { attachmentDropTarget, ImageAttachments } from './ImageAttachments'
import { useStore } from './store'
import { More, Incoming, useCommands } from './Commands'
import { Note, NotePreview, Preview, previewSelection } from './Outline'

interface Props {
  newColumn: Ref<() => void>
  root: Parent
  nodes: Map<string, Item>
  childrenOf: (parent: Parent) => Line[]
  highlightKey?: string
  hide: boolean
  editable: boolean
  zoom: (id: string) => void
  filter: (tag: string) => void
  search: () => void
  files: (id: string) => void
}
type Drag = { entry: Line; column: boolean }
const width = 300

// Both axes are virtualized. Large lists only mount the visible lanes and cards.
function Cards({
  rows,
  render,
  focus,
}: {
  rows: Line[]
  render: (row: Line) => React.ReactNode
  focus?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const list = useVirtualizer({
    count: rows.length,
    getItemKey: (i) => rows[i].key,
    getScrollElement: () => ref.current,
    estimateSize: () => 112,
    overscan: 5,
  })
  useLayoutEffect(() => {
    const i = rows.findIndex((r) => r.key === focus)
    if (i >= 0) list.scrollToIndex(i, { align: 'auto' })
  }, [focus, rows, list])
  return (
    <div className="cards" ref={ref}>
      <div style={{ position: 'relative', height: list.getTotalSize() }}>
        {list.getVirtualItems().map((v) => (
          <div
            style={{
              position: 'absolute',
              top: 0,
              width: '100%',
              transform: 'translateY(' + v.start + 'px)',
              paddingBottom: 9,
            }}
            key={v.key}
            ref={list.measureElement}
            data-index={v.index}
          >
            {render(rows[v.index])}
          </div>
        ))}
      </div>
      {!rows.length && <div className="card-empty">暂无卡片</div>}
    </div>
  )
}

export default function Board({
  newColumn,
  root,
  nodes,
  childrenOf,
  highlightKey,
  hide,
  editable,
  zoom,
  filter,
  search,
  files,
}: Props) {
  const { marked } = useCommands()
  const [selection, select] = useState<Selection | null>(null)
  const [noting, note] = useState<Parent>(null)
  const [highlight, over] = useState('')
  const copyDrag = useRef(false)
  const drag = useRef<Drag | null>(null)
  const [moving, setMoving] = useState<Drag | null>(null)
  const moveDialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    if (moving) moveDialog.current?.showModal()
  }, [moving])
  const ref = useRef<HTMLDivElement>(null)
  const rows = (id: Parent) => childrenOf(id).filter((r) => !hide || !nodes.get(r.id)!.is_completed)
  const columns = rows(root)
  const list = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getItemKey: (i) => columns[i].key,
    getScrollElement: () => ref.current,
    estimateSize: () => width,
    overscan: 2,
  })
  useLayoutEffect(() => {
    if (!selection && !highlightKey) return
    const index = columns.findIndex((r) => r.key === (highlightKey ?? selection?.key))
    if (index >= 0) list.scrollToIndex(index, { align: 'auto' })
  }, [selection, highlightKey, list, columns])
  function add(parent_id: Parent, prefix = '') {
    void mutate('', { parent_id }, (id) => {
      if (id) select({ id, key: prefix + id })
    })
  }
  useImperativeHandle(newColumn, () => () => add(root))
  function start(event: DragEvent, entry: Line, column: boolean) {
    drag.current = { entry, column }
    event.dataTransfer.setData('text/plain', entry.key)
    copyDrag.current = event.shiftKey
    event.dataTransfer.effectAllowed = 'copyMove'
  }
  function end() {
    drag.current = null
    over('')
  }
  function destination(e: DragEvent, col: Line, card?: Line) {
    const src = drag.current
    if (!src || !editable) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = e.shiftKey || copyDrag.current ? 'copy' : 'move'
    const area = e.currentTarget.getBoundingClientRect()
    const siblings = src.column ? columns : rows(col.id)
    const target = src.column ? col : card
    const after = src.column
      ? e.clientX > area.left + area.width / 2
      : e.clientY > area.top + area.height / 2
    const slot = target
      ? siblings.findIndex((r) => r.key === target.key) + (after ? 1 : 0)
      : siblings.length
    const before_id = siblings[slot]?.key ?? null
    const parent_id = src.column ? root : col.id
    over((src.column ? 'column:' : 'card:') + (target?.key ?? col.key) + (after ? 'after' : 'before'))
    if (e.type !== 'drop') return
    end()
    if (e.shiftKey || copyDrag.current) {
      void mirror(null, { target_node_id: src.entry.id, parent_id, before_id })
      return
    }
    if (target?.key === src.entry.key || before_id === src.entry.key) return
    move(src.entry, parent_id, before_id)
  }
  function move(entry: Line, parent_id: Parent, before_id: Parent) {
    if (entry.mirror) void mirror(entry.key, { target_node_id: entry.id, parent_id, before_id })
    else void mutate('/move', { ids: [entry.id], parent_id, before_id })
  }
  // Tapping the same handle gives touch and keyboard users a precise move command.
  function positionDialog({ entry, column }: Drag) {
    const node = nodes.get(entry.id)
    if (!node) return null
    const parent = entry.mirror ? entry.mirror.parent_id : node.parent_id
    const siblings = rows(parent)
    const i = siblings.findIndex((r) => r.key === entry.key)
    const close = () => setMoving(null)
    const place = (to: Parent, before: Parent) => {
      close()
      move(entry, to, before)
    }
    return (
      <dialog
        ref={moveDialog}
        className="manage"
        aria-label={column ? '移动列' : '移动卡片'}
        onCancel={close}
      >
        <div className="flex items-center justify-between">
          <h2>{column ? '移动列' : '移动卡片'}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        <p className="truncate">{node.content || '未命名'}</p>
        <div className="flex gap-2">
          <button
            disabled={i < 1}
            className="secondary flex-1 disabled:opacity-40"
            onClick={() => place(parent, siblings[i - 1].key)}
          >
            {column ? '左移' : '上移'}
          </button>
          <button
            disabled={i < 0 || i >= siblings.length - 1}
            className="secondary flex-1 disabled:opacity-40"
            onClick={() => place(parent, siblings[i + 2]?.key ?? null)}
          >
            {column ? '右移' : '下移'}
          </button>
        </div>
        {!column && (
          <select
            className="mt-4"
            aria-label="移动到其他列"
            defaultValue=""
            onChange={(e) => place(e.target.value, null)}
          >
            <option disabled value="">
              移动到其他列…
            </option>
            {columns.map((col) => (
              <option disabled={col.id === parent} value={col.id} key={col.key}>
                {nodes.get(col.id)!.content || '未命名列'}
              </option>
            ))}
          </select>
        )}
      </dialog>
    )
  }
  function grip(row: Line, column: boolean) {
    return (
      editable && (
        <button
          className="drag-board"
          aria-label={column ? '拖动列' : '拖动卡片'}
          title="拖动排序，点按选择位置"
          onClick={() => setMoving({ entry: row, column })}
          draggable
          onDragStart={(e) => start(e, row, column)}
          onDragEnd={end}
        >
          <GripVertical />
        </button>
      )
    )
  }
  function title(row: Line, parent: Parent, scope: string) {
    const node = nodes.get(row.id)!
    if (selection?.key === scope && editable)
      return (
        <Editor
          line={row}
          note={() => note(scope)}
          node={node}
          selection={selection}
          pasted={() => select(null)}
          command={(action) => {
            if (action === 'complete') patch(node.id, { is_completed: !node.is_completed })
            if (action === 'note') {
              select(null)
              note(scope)
            }
            if (action === 'search') search()
            if (action === 'split') add(parent, scope.slice(0, -row.key.length))
          }}
          blur={() => select((s) => (s?.key === scope ? null : s))}
          filter={filter}
        />
      )
    return (
      <div
        className="board-title"
        onClick={(e) =>
          editable ? select({ id: node.id, key: scope, ...previewSelection(e) }) : zoom(node.id)
        }
      >
        {marked.has(row.id) && <span className="mirror-mark" role="img" aria-label="镜像" />}
        {node.content || useStore.getState().outgoing.has(node.id) ? (
          <LinkedText
            node={node}
            render={(text, at) => <Preview node={node} value={text} start={at} filter={filter} />}
          />
        ) : (
          <span className="placeholder">未命名</span>
        )}
      </div>
    )
  }
  function card(row: Line, col: Line) {
    if (col.mirror) row = { ...row, projected: true }
    const node = nodes.get(row.id)!
    const scope = col.mirror ? col.key + '/' + row.key : row.key
    const count = childrenOf(row.id).length
    const mark = 'card:' + row.key
    return (
      <article
        data-card={row.id}
        data-kind={node.meta.kind}
        className={
          'card ' +
          (node.is_completed ? 'complete ' : '') +
          (highlight === mark + 'before' ? 'before' : highlight === mark + 'after' ? 'after' : '')
        }
        onDragOver={(e) => {
          if (!drag.current?.column) destination(e, col, row)
        }}
        onDrop={(e) => {
          if (!drag.current?.column) destination(e, col, row)
        }}
        {...(editable && !row.projected && !row.mirror && attachmentDropTarget(row.id))}
      >
        <div className="card-head">
          <button
            className="check-card"
            aria-label={node.is_completed ? '取消完成' : '标记完成'}
            disabled={!editable}
            onClick={() => patch(node.id, { is_completed: !node.is_completed })}
          >
            {node.is_completed ? <CheckCircle2 /> : <Circle />}
          </button>
          {title(row, col.id, scope)}
          {!row.projected && grip(row, false)}
        </div>
        <Badges node={node} />
        {noting === scope ? (
          <Note node={node} close={() => note(null)} />
        ) : (
          node.note && (
            <NotePreview className="card-note" node={node} filter={filter}
              edit={editable ? () => note(scope) : undefined} />
          )
        )}
        <YouTubePreviews node={node} />
        {node.attachment_count > 0 && <ImageAttachments node={node} editable={editable} />}
        <div className="card-meta">
          {count > 0 && (
            <button title="查看子项" onClick={() => zoom(node.id)}>
              <Layers />
              {count}
            </button>
          )}
          <Incoming id={node.id} />
          <More line={row} note={() => note(scope)} />
          {node.attachment_count > 0 && (
            <button aria-label="节点附件" onClick={() => files(node.id)}>
              <Paperclip />
              {node.attachment_count || ''}
            </button>
          )}
          <button className="ml-auto" aria-label="进入卡片" onClick={() => zoom(node.id)}>
            <ArrowUpRight />
          </button>
        </div>
      </article>
    )
  }
  return (
    <div ref={ref} className="board" aria-label="看板视图">
      {moving && positionDialog(moving)}
      <div className="lanes" style={{ width: list.getTotalSize() + (editable ? 225 : 0) }}>
        {list.getVirtualItems().map((v) => {
          const col = columns[v.index],
            cards = rows(col.id)
          const mark = 'column:' + col.key
          return (
            <section
              className={
                'lane ' +
                (highlight === mark + 'before'
                  ? 'left'
                  : highlight === mark + 'after'
                    ? 'right'
                    : highlight.startsWith('card:' + col.key)
                      ? 'over'
                      : '')
              }
              key={col.key}
              data-column={col.id}
              data-highlight={highlightKey === col.key || undefined}
              style={{ left: v.start, width: width - 14 }}
              onDragOver={(e) => destination(e, col)}
              onDrop={(e) => destination(e, col)}
            >
              <div
                className={nodes.get(col.id)!.is_completed ? 'column-title complete' : 'column-title'}
              >
                {grip(col, true)}
                <i style={{ background: ['#559389', '#cb9650', '#738bc8', '#a483b4'][v.index % 4] }} />
                {title(col, root, col.key)}
                <span>{cards.length}</span>
                <More line={col} note={() => note(col.key)} />
                <button aria-label="进入列" onClick={() => zoom(col.id)}>
                  <ArrowUpRight />
                </button>
              </div>
              {noting === col.key ? <Note node={nodes.get(col.id)!} close={() => note(null)} /> :
                nodes.get(col.id)!.note && <NotePreview className="card-note" node={nodes.get(col.id)!}
                  filter={filter} edit={editable ? () => note(col.key) : undefined} />}
              <Cards
                rows={cards}
                focus={col.mirror ? selection?.key?.split('/')[1] : selection?.key}
                render={(r) => card(r, col)}
              />
              {editable && (
                <button
                  className="add-card"
                  onClick={() => add(col.id, col.mirror ? col.key + '/' : '')}
                >
                  <Plus />
                  添加卡片
                </button>
              )}
            </section>
          )
        })}
        {editable && (
          <button className="add-column" style={{ left: list.getTotalSize() }} onClick={() => add(root)}>
            <Plus />
            添加列
          </button>
        )}
        {!editable && !columns.length && <p>暂无可见的列</p>}
      </div>
    </div>
  )
}
