import { applyPastedLinks, overlapsLink, typedLink } from './webAddress'
import { resolveDates } from './query'
export { dayKey } from './query'
import { create } from 'zustand'

import { committed, endComposition, connect, reconcile, revise, release, transmit, encodeUpdates } from './realtime'
import { finishEdit, pendingEdits, recoveryOwner, rememberEdit, type PendingEdit } from './recovery'
import { clearWorkspaceCache, saveWorkspaceCache } from './workspaceCache'
export interface NodeLink {
  id: string
  source: string
  target: string
  offset: number
}
function linkIndex(links: NodeLink[], key: 'source' | 'target') {
  const map = new Map<string, NodeLink[]>()
  for (const link of links) {
    const list = map.get(link[key]) ?? []
    list.push(link)
    map.set(link[key], list)
  }
  return map
}
export interface Mirror {
  id: string
  parent_id: Parent
  target_node_id: string
  sort_key: string
}
export type Layout = 'list' | 'board'
export type NodeId = string
export type Parent = NodeId | null
export type BlockKind =
  | 'bullet'
  | 'todo'
  | 'heading'
  | 'paragraph'
  | 'quote'
  | 'divider'
  | 'heading2'
  | 'heading3'
  | 'code'
  | 'number'
  | 'ai'
export type Style =
  | 'underline'
  | 'strike'
  | 'code'
  | 'link'
  | 'bold'
  | 'italic'
  | 'highlight'
  | 'red'
  | 'green'
  | 'blue'
  | 'purple'
  | 'color'
  | 'background'
  | 'font'
export type Mark = { from: number; to: number; style: Style; href?: string; value?: string }
export type Meta = {
  kind: BlockKind
  template: boolean
  date: string
  repeat: string
  marks: Mark[]
  note_links?: Mark[]
}
export interface Item {
  calendar_key?: string
  last_comment?: string
  inbox: boolean
  meta: Meta
  id: NodeId
  parent_id: Parent
  sort_key: string
  content: string
  note: string
  is_completed: boolean
  is_collapsed: boolean
  version: number
  created_at?: number
  updated_at?: number
  attachment_count: number
  layout: Layout
  y_state?: string
}
export type Fields = Pick<Item, 'content' | 'note' | 'is_completed' | 'is_collapsed'>
export type OutlineRow = Fields & { depth: number; meta?: Partial<Meta> }
export interface Tree {
  nodes: Map<NodeId, Item>
  childrenByParent: Map<Parent, NodeId[]>
}
interface Changes {
  nodes: Item[]
  removed: NodeId[]
  focus: Parent
  trash_id?: string
}
export interface Bookmark {
  kind: 'node' | 'search'
  value: string
}
export type Operation = {
  kind: string
  next?: string
  left?: string
  right?: string
  id?: string
  fields?: Partial<Fields & { layout: Layout; meta: Meta }>
  parent_id?: Parent
  date?: string
  day?: string
  content?: string
  expected?: Partial<Item>
  position?: { parent_id: Parent; before_id?: Parent }
  batch?: string
  deletion?: string | null
  active?: boolean
}
interface State extends Tree {
  bookmarks: Bookmark[]
  canUndo: boolean
  canRedo: boolean
  undo?: { batch: string; root: string; count: number }
  attachmentUndo?: Operation[]
  outgoing: Map<string, NodeLink[]>
  incoming: Map<string, NodeLink[]>
  mirrors: Map<string, Mirror>
  online: boolean
  ready: boolean
  pending: number
  dirty: boolean
  error: string
  recovery: string
  syncing: boolean
}
export const useStore = create<State>(() => ({
  nodes: new Map(),
  childrenByParent: new Map(),
  outgoing: new Map(),
  bookmarks: [],
  canUndo: false,
  canRedo: false,
  incoming: new Map(),
  mirrors: new Map(),
  online: false,
  ready: false,
  pending: 0,
  dirty: false,
  error: '',
  recovery: '',
  syncing: false,
}))

export function report(reason: unknown) {
  useStore.setState({ error: reason instanceof Error ? reason.message : String(reason) })
}

export async function uploadAttachment(node: string, file: File, asChild = false) {
  if (file.size > 25 * 1024 * 1024) throw new Error('附件不能超过 25 MiB')
  const current = epoch
  const form = new FormData()
  form.set('file', file)
  const result = await request<{ changes?: Changes }>(
    'nodes/' + node + '/attachments' + (asChild ? '?child=true' : ''),
    'POST',
    form,
  )
  if (result.changes && current === epoch) apply(result.changes)
}

export async function uploadAttachmentChildren(node: string, files: File[]) {
  const current = epoch
  for (const file of files) {
    if (current !== epoch) return
    try {
      await uploadAttachment(node, file, true)
    } catch (error) {
      if (current === epoch) {
        const message = error instanceof Error ? error.message : String(error)
        report(`${file.name} 上传失败：${message}`)
      }
    }
  }
}

export const shareToken = location.pathname.match(/^\/(?:s|share)\/([A-Za-z0-9_-]+)\/?$/)?.[1]
export const shareUrl = (token: string) => location.origin + '/s/' + token
export const base = shareToken ? '/api/share/' + shareToken + '/' : '/api/'
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
// Broadcast only identity changes. Tokens remain in HttpOnly cookies.
export const accountEvents =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('flowcore-account') : null
export async function request<T>(
  url: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const path = url.startsWith('/api/') ? url : base + url
  const res = await fetch(path, {
    method,
    signal,
    headers: body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const text = await res.text()
    let detail: string
    try {
      detail = JSON.parse(text).error
    } catch {
      detail = text
    }
    if (
      !path.startsWith('/api/auth/') &&
      path !== base.slice(0, -1) &&
      !path.endsWith('/unlock') &&
      [401, 410, 423].includes(res.status)
    ) {
      window.dispatchEvent(new Event('access-changed'))
    }
    throw new HttpError(res.status, detail || '请求失败')
  }
  if (method === 'POST' && path.startsWith('/api/auth/')) {
    if (['/api/auth/logout', '/api/auth/login', '/api/auth/trial'].includes(path)) {
      snapshotOwner = undefined
      await clearWorkspaceCache()
    }
    accountEvents?.postMessage('changed')
  }
  return res.json()
}

// Only replace sibling arrays whose membership or ordering has changed.
const pendingAppends = new Map<NodeId, NodeId>()
type PendingFold = { collapsed: boolean; confirmed: boolean; fromCache: boolean }
const pendingFolds = new Map<NodeId, PendingFold>()

function displayFold(id: NodeId, collapsed: boolean) {
  useStore.setState((state) => {
    const node = state.nodes.get(id)
    if (!node || node.is_collapsed === collapsed) return state
    return { nodes: new Map(state.nodes).set(id, { ...node, is_collapsed: collapsed }) }
  })
}

function apply(changes: Changes, mirrors?: Mirror[], links?: NodeLink[], bookmarks?: Bookmark[], syncing?: boolean) {
  changesSerial++
  useStore.setState((state) => {
    const nodes = new Map(state.nodes)
    const touched = new Map<Parent, Set<NodeId>>()
    function bucket(parent: Parent) {
      if (!touched.has(parent)) touched.set(parent, new Set(state.childrenByParent.get(parent)))
      return touched.get(parent)!
    }
    for (const id of changes.removed) {
      const node = nodes.get(id)
      if (node) bucket(node.parent_id).delete(id)
      release(id)
      pendingFolds.delete(id)
      nodes.delete(id)
    }
    for (const node of changes.nodes) {
      const old = nodes.get(node.id)
      if (old && old.version > node.version && !(state.syncing && syncing === false)) continue
      if (!old || old.parent_id !== node.parent_id || old.sort_key !== node.sort_key) {
        if (old) bucket(old.parent_id).delete(old.id)
        bucket(node.parent_id).add(node.id)
      }
      const fold = pendingFolds.get(node.id)
      if (fold) fold.confirmed = node.is_collapsed
      nodes.set(node.id, reconcile(fold ? { ...node, is_collapsed: fold.collapsed } : node))
    }
    // Keep in-flight siblings beside the anchor when the server assigns its sort key.
    for (const [id, anchorId] of pendingAppends) {
      const node = nodes.get(id)
      const anchor = nodes.get(anchorId)
      if (!node || node.version !== 0 || !anchor) continue
      const sort_key = anchor.sort_key + '!'
      if (node.parent_id === anchor.parent_id && node.sort_key === sort_key) continue
      bucket(node.parent_id).delete(id)
      bucket(anchor.parent_id).add(id)
      nodes.set(id, { ...node, parent_id: anchor.parent_id, sort_key })
    }
    const childrenByParent = touched.size ? new Map(state.childrenByParent) : state.childrenByParent
    for (const [parent, ids] of touched) {
      if (!ids.size) childrenByParent.delete(parent)
      else
        childrenByParent.set(
          parent,
          Array.from(ids).sort((a, b) => (nodes.get(a)!.sort_key < nodes.get(b)!.sort_key ? -1 : 1)),
        )
    }
    return {
      nodes,
      childrenByParent,
      undo: state.undo && !nodes.has(state.undo.root) ? state.undo : undefined,
      ready: true,
      syncing: syncing ?? state.syncing,
      bookmarks: bookmarks ?? state.bookmarks,
      outgoing: links ? linkIndex(links, 'source') : state.outgoing,
      incoming: links ? linkIndex(links, 'target') : state.incoming,
      mirrors: mirrors ? new Map(mirrors.map((m) => [m.id, m])) : state.mirrors,
    }
  })
}

let changesSerial = 0
let refreshTimer: number
let snapshotOwner: string | undefined
export type Snapshot = {
  nodes: Item[]
  mirrors: Mirror[]
  links: NodeLink[]
  bookmarks: Bookmark[]
}
export function snapshotCacheOwner(owner?: string) {
  snapshotOwner = owner
}

export function applySnapshot(data: Snapshot, cached = false) {
  const keep = new Set(data.nodes.map((n) => n.id))
  const removed = Array.from(useStore.getState().nodes.keys())
    .filter((id) => !keep.has(id) && !pendingAppends.has(id))
  apply({ nodes: data.nodes, removed, focus: null }, data.mirrors, data.links, data.bookmarks, cached)
  if (!cached) {
    if (snapshotOwner) void saveWorkspaceCache(snapshotOwner, data)
    for (const [id, fold] of pendingFolds) {
      if (!fold.fromCache) continue
      if (fold.collapsed === fold.confirmed) pendingFolds.delete(id)
      else patch(id, { is_collapsed: fold.collapsed })
    }
  }
}
function schedule(delay = 90) {
  clearTimeout(refreshTimer)
  refreshTimer = window.setTimeout(load, delay)
}
export async function load() {
  const current = epoch
  try {
    const serial = changesSerial
    const data = await request<Snapshot>('snapshot')
    if (current !== epoch) return
    if (serial !== changesSerial) {
      schedule()
      return
    }
    applySnapshot(data)
  } catch (e) {
    if (current !== epoch) return
    report(e)
    if (useStore.getState().syncing && navigator.onLine) schedule(3000)
  }
}
function receive(node: Item) {
  const old = useStore.getState().nodes.get(node.id)
  if (!old || old.parent_id !== node.parent_id) {
    schedule()
    return
  }
  if (node.content !== old.content && useStore.getState().outgoing.has(node.id)) schedule()
  if (node.version >= old.version) apply({ nodes: [node], removed: [], focus: null })
}
export function startRealtime() {
  // Subscribe before fetching the first snapshot, with HTTP fallback when a proxy blocks WS.
  const initial = useStore.getState()
  if (!initial.ready || initial.syncing) schedule(300)
  const reconnect = () => {
    if (useStore.getState().syncing) schedule()
  }
  window.addEventListener('online', reconnect)
  const stop = connect(base, receive, schedule, (online) => {
    useStore.setState({ online })
    if (online) {
      clearTimeout(refreshTimer)
      void load()
    }
  })
  return () => {
    clearTimeout(refreshTimer)
    window.removeEventListener('online', reconnect)
    stop()
  }
}

export async function mirror(
  id: string | null,
  data?: { target_node_id: string; parent_id: Parent; before_id?: Parent; replace_id?: string },
) {
  flush()
  await enqueue(async () => {
    const current = epoch
    const created = await request<Mirror>(
      'mirrors' + (id ? '/' + id : ''),
      id ? (data ? 'PATCH' : 'DELETE') : 'POST',
      data,
    )
    if (current === epoch) {
      if (!id && created && !data?.replace_id) record([{ kind: 'unmirror', id: created.id }])
      await load()
    }
  })
}

export function copyBranch(line: Line, done?: (item: Item) => void) {
  flush()
  return enqueue(async () => {
    const current = epoch
    const path = line.mirror
      ? 'mirrors/' + line.mirror.id + '/detach'
      : 'nodes/' + line.id + '/duplicate'
    const item = await request<Item>(path, 'POST')
    if (current !== epoch) return
    await load()
    if (current === epoch) {
      if (!line.mirror && !shareToken) record([{ kind: 'delete', id: item.id }])
      done?.(item)
    }
  })
}

export async function search(q: string, signal: AbortSignal): Promise<Set<string>> {
  const result = await request<Item[]>(
    'search?q=' + encodeURIComponent(resolveDates(q)),
    'GET',
    undefined,
    signal,
  )
  return new Set(result.map((node) => node.id))
}

let epoch = 0
export function clearWorkspace() {
  flush()
  epoch++
  snapshotOwner = undefined
  recoveryStorage(() => recoveryOwner())
  past.length = 0
  future.length = 0
  for (const id of pendingAppends.keys()) release(id)
  pendingAppends.clear()
  pendingFolds.clear()
  draft = undefined
  window.clearTimeout(timer)
  useStore.setState({
    undo: undefined,
    attachmentUndo: undefined,
    nodes: new Map(),
    childrenByParent: new Map(),
    outgoing: new Map(),
    bookmarks: [],
    canUndo: false,
    canRedo: false,
    incoming: new Map(),
    mirrors: new Map(),
    online: false,
    ready: false,
    dirty: false,
    error: '',
    recovery: '',
    syncing: false,
  })
}
let tail = Promise.resolve()
function enqueue(action: () => Promise<void>) {
  useStore.setState((s) => ({ pending: s.pending + 1 }))
  const current = epoch
  const task = tail.then(() => (current === epoch ? action() : undefined))
  tail = task.catch(report).finally(() => useStore.setState((s) => ({ pending: s.pending - 1 })))
  return task
}

function recoveryStorage<T>(action: () => T) {
  try {
    return action()
  } catch {
    report('浏览器无法保存编辑恢复记录，请保持此页面打开并等待同步。')
  }
}

export function resumeEdits(owner?: string) {
  recoveryStorage(() => recoveryOwner(owner))
  if (!owner) return
  const entries = recoveryStorage(pendingEdits) ?? []
  function recover(text: string) {
    if (text) useStore.setState((state) => ({
      recovery: [state.recovery, text].filter(Boolean).join('\n'),
    }))
  }
  for (const entry of entries) {
    if (entry.failed) {
      recover(entry.text)
      continue
    }
    void enqueue(async () => {
      const current = epoch
      let retry = 500
      while (current === epoch) {
        try {
          if (entry.kind === 'append') {
            const changes = await request<Changes>('nodes/' + entry.anchor + '/append', 'POST', {
              new_id: entry.id,
            })
            if (current === epoch) apply(changes)
          } else {
            const node = await request<Item>('nodes/' + entry.id + '/sync', 'POST', {
              update: entry.update,
            })
            if (current === epoch) receive(node)
          }
          recoveryStorage(() => finishEdit(entry.key))
          return
        } catch (error) {
          if (current !== epoch) return
          if (error instanceof TypeError) {
            await new Promise((resolve) => window.setTimeout(resolve, retry))
            retry = Math.min(8000, retry * 2)
            continue
          }
          recoveryStorage(() => finishEdit(entry.key, true))
          recover(entry.text)
          report(error)
          return
        }
      }
    })
  }
}

function journal(edit: PendingEdit) {
  return recoveryStorage(() => rememberEdit(edit))
}

export async function saved() {
  flush()
  await tail
}

export function appendInstantly(anchor: Item, content: string) {
  const random = crypto.getRandomValues(new Uint8Array(16))
  let timestamp = Date.now()
  for (let index = 5; index >= 0; index--) {
    random[index] = timestamp % 256
    timestamp = Math.floor(timestamp / 256)
  }
  random[6] = (random[6] & 15) | 112
  random[8] = (random[8] & 63) | 128
  const hex = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('')
  const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  const node: Item = {
    id,
    parent_id: anchor.parent_id,
    sort_key: anchor.sort_key + '!',
    content: '',
    note: '',
    meta: { kind: 'bullet', marks: [], date: '', repeat: '', template: false },
    is_completed: false,
    is_collapsed: false,
    attachment_count: 0,
    inbox: false,
    layout: 'list',
    version: 0,
  }
  flush()
  const journalKey = journal({ kind: 'append', anchor: anchor.id, id, text: '' })
  pendingAppends.set(id, anchor.id)
  apply({ nodes: [node], removed: [], focus: id })
  void enqueue(async () => {
    const current = epoch
    let retry = 500
    while (current === epoch) {
      try {
        const changes = await request<Changes>('nodes/' + anchor.id + '/append', 'POST', { new_id: id })
        if (current !== epoch) return
        recoveryStorage(() => finishEdit(journalKey))
        pendingAppends.delete(id)
        record([{ kind: 'join', id: anchor.id, left: content, right: '', next: id }])
        apply(changes)
        return
      } catch (error) {
        if (current !== epoch) return
        if (error instanceof TypeError) {
          await new Promise((resolve) => window.setTimeout(resolve, retry))
          retry = Math.min(8000, retry * 2)
          continue
        }
        const failed = useStore.getState().nodes.get(id)
        const draft = failed && reconcile(failed)
        const text = [draft?.content, draft?.note].filter(Boolean).join('\n')
        recoveryStorage(() => finishEdit(journalKey))
        if (text) useStore.setState((state) => ({
          recovery: [state.recovery, text].filter(Boolean).join('\n'),
        }))
        pendingAppends.delete(id)
        apply({ nodes: [], removed: [id], focus: null })
        throw error
      }
    }
  })
  return id
}

export function localFold(node: Item) {
  const collapsed = !node.is_collapsed
  if (useStore.getState().syncing) {
    const confirmed = pendingFolds.get(node.id)?.confirmed ?? node.is_collapsed
    pendingFolds.set(node.id, { collapsed, confirmed, fromCache: true })
  }
  displayFold(node.id, collapsed)
}

type TextEdit = Partial<Pick<Item, 'content' | 'note'>>
let draft:
  | {
      id: string
      updates: Uint8Array[]
      revision: number
      before: TextEdit
      after: TextEdit
      shortened?: boolean
    }
  | undefined
let timer: number
export function edit(id: NodeId, fields: TextEdit, publish = false) {
  if (draft && draft.id !== id) flush()
  const node = useStore.getState().nodes.get(id)
  if (!node) return
  const { bytes, revision, removed } = revise(node, fields)
  // Keep consecutive backspaces batched, but send the shorter label before
  // retyping. Otherwise deleting and retyping the same letter is a no-op to
  // the server and it cannot distinguish the new suffix from the old link.
  if (draft?.shortened && !removed) flush()
  draft ??= { id, updates: [], revision, before: {}, after: {} }
  draft.shortened =
    removed &&
    !!(
      node.meta.marks.some((m) => m.style === 'link') ||
      node.meta.note_links?.length ||
      useStore.getState().pending
    )
  for (const k of Object.keys(fields) as (keyof TextEdit)[]) draft.before[k] ??= node[k]
  Object.assign(draft.after, fields)
  draft.updates.push(bytes)
  draft.revision = revision
  // A newly mounted editor needs the local text even before the sync acknowledgement.
  if (publish) receive(node)
  if (!useStore.getState().dirty) useStore.setState({ dirty: true })
  clearTimeout(timer)
  timer = window.setTimeout(flush, 85)
}
export function finishComposition(id: string) {
  const node = useStore.getState().nodes.get(id)
  if (!node) return
  const merged = endComposition(node)
  if (merged) receive(merged)
}
export function flush() {
  clearTimeout(timer)
  if (!draft) return
  const { id, updates, revision, before, after } = draft
  draft = undefined
  const key = journal({
    kind: 'text', id, update: encodeUpdates(updates),
    text: [after.content, after.note].filter(Boolean).join('\n'),
  })
  void enqueue(async () => {
    if (!useStore.getState().nodes.has(id)) {
      recoveryStorage(() => finishEdit(key, true))
      return
    }
    const current = epoch
    try {
      // A dropped socket or HTTP response can leave the commit uncertain.
      // Keep the same idempotent update and its local Y.Doc until acknowledged.
      let retry = 500
      while (current === epoch) {
        try {
          const node = await transmit(id, updates, (update) =>
            request<Item>('nodes/' + id + '/sync', 'POST', { update }),
          )
          if (current === epoch) {
            recoveryStorage(() => finishEdit(key))
            if ((Object.keys(after) as (keyof TextEdit)[]).every((k) => node[k] === after[k]))
              record([{ kind: 'set', id, fields: before, expected: after }])
            receive(node)
          }
          break
        } catch (e) {
          if (!(e instanceof TypeError)) {
            recoveryStorage(() => finishEdit(key, true))
            throw e
          }
          await new Promise((resolve) => window.setTimeout(resolve, retry))
          retry = Math.min(8000, retry * 2)
        }
      }
    } finally {
      if (current === epoch) release(id, revision)
    }
  })
  // An editor reopened before the save reply must start from the local Y.Doc.
  const node = useStore.getState().nodes.get(id)
  if (node) receive(node)
  useStore.setState({ dirty: false })
}
window.addEventListener('beforeunload', (event) => {
  flush()
  const { pending, recovery } = useStore.getState()
  if (pending || recovery) event.preventDefault()
})
window.addEventListener('pagehide', flush)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flush()
})

export function patch(
  id: NodeId,
  fields: Partial<Pick<Item, 'is_completed' | 'is_collapsed' | 'layout' | 'meta'>>,
) {
  const item = useStore.getState().nodes.get(id)
  if (fields.is_completed && item?.meta.repeat) {
    void bulk([
      { kind: 'set', id, fields, expected: { meta: item.meta, is_completed: item.is_completed } },
    ])
    return
  }
  const fold = item && fields.is_collapsed !== undefined
    ? { collapsed: fields.is_collapsed, confirmed: pendingFolds.get(id)?.confirmed ?? item.is_collapsed, fromCache: false }
    : undefined
  if (fold) {
    pendingFolds.set(id, fold)
    displayFold(id, fold.collapsed)
  }
  flush()
  void enqueue(async () => {
    const current = epoch
    const old = useStore.getState().nodes.get(id)
    const previousFold = pendingFolds.get(id)?.confirmed
    if (fold && !old) return
    let node: Item
    try {
      node = await request<Item>('nodes/' + id, 'PATCH', fields)
    } catch (error) {
      if (current === epoch && fold && pendingFolds.get(id) === fold) {
        pendingFolds.delete(id)
        displayFold(id, fold.confirmed)
      }
      throw error
    }
    if (current === epoch) {
      if (fold && pendingFolds.get(id) === fold) pendingFolds.delete(id)
      if (old)
        record([
          {
            kind: 'set',
            id,
            fields: Object.fromEntries(Object.keys(fields).map((k) => [k, k === 'is_collapsed' ? previousFold ?? old.is_collapsed : old[k as keyof Item]])),
            expected: fields,
          },
        ])
      receive(node)
    }
  })
}

export function mutate(path: string, body?: unknown, done?: (focus: Parent, undo?: () => void) => void) {
  flush()
  return enqueue(async () => {
    const current = epoch
    const undo: Operation[] = []
    if (path === '/move' || path === '/indent') {
      const state = useStore.getState()
      for (const id of (body as { ids: string[] }).ids) {
        const old = state.nodes.get(id)
        if (old) {
          const rows = entries(state, state.mirrors)(old.parent_id)
          undo.unshift({
            kind: 'move',
            id,
            position: {
              parent_id: old.parent_id,
              before_id: rows[rows.findIndex((x) => x.id === id && !x.mirror) + 1]?.key ?? null,
            },
          })
        }
      }
    }
    const state = useStore.getState()
    const source = state.nodes.get(path.split('/')[1])
    const changes = await request<Changes>('nodes' + path, body === undefined ? 'DELETE' : 'POST', body)
    if (current !== epoch) return
    let focus = changes.focus
    if (!shareToken && path === '' && changes.focus) undo.push({ kind: 'delete', id: changes.focus })
    if (!shareToken && path === '/import') {
      const input = body as { rows: OutlineRow[]; after_id?: string }
      // The last N nodes correspond to the submitted rows. Earlier changes can
      // include expanded parents and siblings rebalanced during key allocation.
      const rows = changes.nodes.slice(-input.rows.length)
      const inserted = new Set(rows.map((r) => r.id))
      const first = rows[0]
      if (first && first.id === input.after_id) {
        inserted.delete(first.id)
        const { content, note, is_completed, is_collapsed, meta } = first
        undo.push({
          kind: 'set',
          id: first.id,
          fields: {
            content: '',
            note: '',
            is_completed: false,
            is_collapsed: false,
            meta: state.nodes.get(first.id)!.meta,
          },
          expected: { content, note, is_completed, is_collapsed, meta },
        })
      }
      for (const n of rows)
        if (inserted.has(n.id) && (!n.parent_id || !inserted.has(n.parent_id)))
          undo.push({ kind: 'delete', id: n.id })
      if (undo.length > 500) undo.length = 0
    }
    if (source && changes.focus) {
      if (path.endsWith('/split')) {
        const split = body as { left: string; right: string }
        const inserted = changes.nodes.find((n) => n.id === changes.focus)
        if (split.left === '' && split.right !== '' && inserted?.content === '') {
          focus = source.id
          if (!shareToken) undo.push({ kind: 'delete', id: changes.focus })
        } else if (!shareToken) {
          undo.push({
            kind: 'join',
            day: inserted?.meta.date || undefined,
            id: source.id,
            left: split.left,
            right: split.right,
            next: changes.focus,
          })
        }
      } else if (!shareToken && path.endsWith('/merge')) {
        const prev = state.nodes.get(changes.focus)
        if (
          prev &&
          source.parent_id === prev.parent_id &&
          !source.note &&
          !source.is_completed &&
          !source.attachment_count &&
          !source.meta.template &&
          (!source.meta.date || source.meta.date === prev.meta.date) &&
          source.meta.kind === 'bullet' &&
          !state.incoming.has(source.id) &&
          !entries(state, state.mirrors)(source.id).length
        ) {
          const siblings = entries(state, state.mirrors)(source.parent_id)
          const pos = siblings.findIndex((x) => x.key === source.id)
          undo.push({
            kind: 'separate',
            day: source.meta.date || undefined,
            id: prev.id,
            left: prev.content,
            right: source.content,
            position: { parent_id: source.parent_id, before_id: siblings[pos + 1]?.key ?? null },
          })
        }
      }
    }
    if (changes.trash_id) undo.push({ kind: 'restore', batch: changes.trash_id })
    if (undo.length) record(undo)
    apply(changes)
    if (changes.trash_id && body === undefined) {
      useStore.setState({
        undo: { batch: changes.trash_id, root: path.slice(1), count: changes.removed.length },
      })
    }
    if (useStore.getState().outgoing.size && (changes.removed.length || path.endsWith('/split')))
      schedule()
    done?.(focus, undo.length ? () => travel(false, undo) : undefined)
  })
}

export function restoreTrash(batch: string, topLevel = false) {
  flush()
  return enqueue(async () => {
    const current = epoch
    await request<Item>('trash/' + batch + '/restore', 'POST', { top_level: topLevel })
    if (current !== epoch) return
    if (past.at(-1)?.[0]?.batch === batch) {
      past.pop()
      historyStatus()
    }
    if (useStore.getState().undo?.batch === batch) useStore.setState({ undo: undefined })
    await load()
  })
}

export interface Line {
  id: string
  depth: number
  key: string
  mirror?: Mirror
  projected: boolean
}
export function entries(tree: Tree, mirrors: Map<string, Mirror>) {
  const groups = new Map<Parent, Mirror[]>()
  for (const ref of mirrors.values()) {
    if (!tree.nodes.has(ref.target_node_id)) continue
    const group = groups.get(ref.parent_id) ?? []
    group.push(ref)
    groups.set(ref.parent_id, group)
  }
  return (parent: Parent): Line[] => {
    const result: Line[] = (tree.childrenByParent.get(parent) ?? []).map((id) => ({
      id,
      key: id,
      depth: 0,
      projected: false,
    }))
    const refs = groups.get(parent)
    if (refs) {
      for (const ref of refs)
        result.push({ id: ref.target_node_id, key: ref.id, mirror: ref, depth: 0, projected: false })
      const sort = (item: Line) => item.mirror?.sort_key ?? tree.nodes.get(item.id)!.sort_key
      result.sort((a, b) => (sort(a) < sort(b) ? -1 : 1))
    }
    return result
  }
}
export function flatten(
  tree: Tree,
  root: Parent,
  hide: boolean,
  matches: Set<string> | undefined,
  children: ReturnType<typeof entries>,
  expanded: Set<string>,
) {
  const stack: Line[] = []
  const result: Line[] = []
  function push(parent: Parent, depth: number, prefix: string) {
    const rows = children(parent)
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      if (matches && row.mirror) continue
      row.projected = !!prefix
      row.depth = depth
      row.key = prefix + row.key
      stack.push(row)
    }
  }
  push(root, 0, '')
  while (stack.length) {
    const row = stack.pop()!
    const node = tree.nodes.get(row.id)!
    if (hide && node.is_completed) continue
    if (!matches || matches.has(row.id)) result.push(matches ? { ...row, depth: 0 } : row)
    if (row.mirror ? !expanded.has(row.key) : !matches && node.is_collapsed) continue
    if (tree.childrenByParent.has(row.id) || !matches)
      push(row.id, row.depth + 1, row.mirror || row.projected ? row.key + '/' : '')
  }
  return result
}

export function ancestors(tree: Tree, id: Parent) {
  const path: Item[] = []
  while (id) {
    const node = tree.nodes.get(id)
    if (!node) break
    path.push(node)
    id = node.parent_id
  }
  return path.reverse()
}
export function updateWorkspace<T = unknown>(
  url: string,
  method: string,
  body?: unknown,
  done?: (result: T) => void,
) {
  flush()
  return enqueue(async () => {
    const current = epoch
    const result = await request<T>(url, method, body)
    if (current !== epoch) return
    await load()
    if (current === epoch) done?.(result)
  })
}
// A moved subtree stays editable, but it is no longer the calendar at this path.
export function journalIndex(nodes: Tree['nodes']) {
  const byPeriod = new Map<string, Item>()
  for (const item of nodes.values()) {
    const key = item.calendar_key
    if (!key) continue
    let parent: Item | undefined = item
    const periods = ['calendar', key.slice(0, 4), key.slice(0, 7), key]
    let level = key === 'calendar' ? 0 : key.length === 4 ? 1 : key.length === 7 ? 2 : 3
    while (level > 0 && parent?.parent_id && parent.calendar_key === periods[level]) {
      parent = nodes.get(parent.parent_id)
      level--
    }
    if (!level && parent?.calendar_key === 'calendar' && !parent.parent_id) byPeriod.set(key, item)
  }
  return byPeriod
}

// Visiting a date isn't an undoable text edit. Queue lazy creation after
// any pending edits, using the same transaction for the entire missing path.
export function ensureDay(day: string, done: (id: string) => void) {
  if (shareToken) return
  flush()
  const find = () => journalIndex(useStore.getState().nodes).get(day)
  const cached = find()
  if (cached) return done(cached.id)
  void enqueue(async () => {
    const current = epoch
    const existing = find()
    if (existing) return done(existing.id)
    const changes = await request<Changes>('calendar/' + encodeURIComponent(day), 'POST')
    if (current !== epoch || !changes.focus) return
    apply(changes)
    done(changes.focus)
  })
}

export function fixedLink(id: string) {
  return location.origin + location.pathname + '#node/' + encodeURIComponent(id)
}

export function removeNodeLink(id: string) {
  return updateWorkspace('links/' + id, 'DELETE')
}

const past: Operation[][] = [],
  future: Operation[][] = []
function historyStatus() {
  useStore.setState((state) => ({
    canUndo: !!past.length,
    canRedo: !!future.length,
    attachmentUndo: state.attachmentUndo === past.at(-1) ? state.attachmentUndo : undefined,
  }))
}
function record(actions: Operation[]) {
  if (!actions.length) return
  past.push(actions)
  if (past.length > 80) past.shift()
  future.length = 0
  historyStatus()
}
export function bulk(actions: Operation[], done?: () => void) {
  return updateWorkspace<Operation[]>('actions', 'POST', actions, (inverse) => {
    record(inverse)
    done?.()
  })
}
export function deleteImage(id: string) {
  return updateWorkspace<Operation[]>('actions', 'POST', [{ kind: 'attachment', id }], (inverse) => {
    record(inverse)
    useStore.setState({ attachmentUndo: inverse, undo: undefined })
  })
}
export function travel(redo = false, expected?: Operation[]) {
  flush()
  void enqueue(async () => {
    const current = epoch
    const [from, to] = redo ? [future, past] : [past, future]
    const steps = from.at(-1)
    if (expected && steps !== expected) {
      report('历史记录已变化，请先撤销后续操作')
      return
    }
    if (!steps) return
    try {
      const inverse = await request<Operation[]>('actions', 'POST', steps)
      if (current !== epoch) return
      from.pop()
      if (inverse.length) to.push(inverse)
      historyStatus()
      await load()
    } catch (e) {
      if (current === epoch && e instanceof HttpError && e.status < 500) {
        from.pop()
        historyStatus()
      }
      throw e
    }
  })
}
export function star(kind: Bookmark['kind'], value: string) {
  void updateWorkspace('bookmarks', 'POST', { kind, value })
}

export function pasteMarks(
  id: string,
  text: string,
  marks: Mark[],
  field: 'content' | 'note' = 'content',
) {
  if (!marks.length) return
  metadata(id, (current) => {
    if (marks.some((m) => current[field].slice(m.from, m.to) !== text.slice(m.from, m.to)))
      throw new Error('粘贴的文字已更改，无法应用格式。')
    const key = field === 'content' ? 'marks' : 'note_links'
    const links = marks.filter((m) => m.style === 'link')
    const result = applyPastedLinks(current.meta[key] ?? [], links)
    return { [key]: [...result, ...marks.filter((m) => m.style !== 'link')].slice(0, 1024) }
  })
}

export function linkOnBoundary(
  id: string,
  text: string,
  end: number,
  field: 'content' | 'note' = 'content',
) {
  const link = typedLink(text, end)
  if (!link) return
  const key = field === 'content' ? 'marks' : 'note_links'
  metadata(id, (current) => {
    const marks = current.meta[key] ?? []
    if (overlapsLink(marks, link) || current[field].slice(link.from, end) !== text.slice(link.from, end))
      return
    return { [key]: [...marks, link] }
  })
}

export function metadata(id: string, update: Partial<Meta> | ((n: Item) => Partial<Meta> | undefined)) {
  flush()
  void enqueue(async () => {
    const current = epoch
    const node = useStore.getState().nodes.get(id)
    if (!node) return
    const old = committed(node)
    const changes = typeof update === 'function' ? update(old) : update
    if (!changes) return
    const meta = { ...old.meta, ...changes }
    if (changes.kind && changes.kind !== 'todo') meta.repeat = ''
    const expected: Partial<Item> = { meta: old.meta }
    if (changes.marks) expected.content = old.content
    if (changes.note_links) expected.note = old.note
    const inverse = await request<Operation[]>('actions', 'POST', [
      { kind: 'set', id, fields: { meta }, expected },
    ])
    if (current !== epoch) return
    record(inverse)
    // A concurrent refresh can discard a workspace snapshot and reschedule
    // it. Resolve the saved ranges before copy or Ctrl+K reads this node.
    if (changes.marks || changes.note_links) {
      const updated = await request<Item>('nodes/' + id)
      if (current === epoch) receive(updated)
    } else await load()
  })
}
