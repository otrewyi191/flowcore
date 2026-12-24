import * as Y from 'yjs'
import type { Item } from './store'

type Local = { doc: Y.Doc; revision: number; acknowledged: number; composing: boolean }
const local = new Map<string, Local>()

function decode(value: string) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
}
function encode(bytes: Uint8Array) {
  let value = ''
  for (let i = 0; i < bytes.length; i += 8192)
    value += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(value)
}

// Y.Text and ProseMirror positions count UTF-16 code units. Keep the common
// prefix and suffix, but never split a surrogate pair at either boundary.
export function difference(old: string, next: string) {
  let start = 0,
    end = 0
  while (start < old.length && old[start] === next[start]) start++
  if (start > 0 && /[\uD800-\uDBFF]/.test(old[start - 1])) start--
  while (
    end < old.length - start &&
    end < next.length - start &&
    old[old.length - end - 1] === next[next.length - end - 1]
  )
    end++
  if (end && /[\uDC00-\uDFFF]/.test(old[old.length - end])) end--
  return { start, remove: old.length - end - start, insert: next.slice(start, next.length - end) }
}

function open(node: Item) {
  const doc = new Y.Doc()
  if (node.y_state) Y.applyUpdate(doc, decode(node.y_state))
  else {
    const client = doc.clientID
    doc.clientID = 1
    for (const field of ['content', 'note'] as const) {
      if (node[field]) doc.getText(field).insert(0, node[field])
    }
    doc.clientID = client
  }
  const value: Local = { doc, revision: 0, acknowledged: 0, composing: false }
  local.set(node.id, value)
  return value
}
// During IME input the native editor still shows the pre-merge text.
// Keep that exact base for local edits until the composition is committed.
export function beginComposition(node: Item) {
  const entry = local.get(node.id) ?? open(node)
  entry.composing = true
}
export function endComposition(node: Item) {
  const entry = local.get(node.id)
  if (!entry?.composing) return
  entry.composing = false
  const merged = reconcile(node)
  release(node.id, entry.acknowledged)
  return merged
}
export function revise(node: Item, fields: Partial<Pick<Item, 'content' | 'note'>>) {
  const entry = local.get(node.id) ?? open(node)
  const { doc } = entry
  const vector = Y.encodeStateVector(doc)
  let removed = false
  doc.transact(() => {
    for (const field of ['content', 'note'] as const) {
      const next = fields[field]
      if (next === undefined) continue
      const text = doc.getText(field)
      const { start, remove, insert } = difference(text.toString(), next)
      if (remove) removed = true
      if (remove) text.delete(start, remove)
      if (insert) text.insert(start, insert)
    }
  })
  return { revision: ++entry.revision, bytes: Y.encodeStateAsUpdate(doc, vector), removed }
}
// A queued metadata write must check the server text at its turn in the queue,
// even if the user has already typed more into the local Y.Doc.
const snapshots = new WeakMap<Item, Item>()
export function committed(node: Item) {
  return snapshots.get(node) ?? node
}
export function reconcile(node: Item): Item {
  const entry = local.get(node.id)
  if (!entry) return node
  if (!entry.composing && node.y_state) Y.applyUpdate(entry.doc, decode(node.y_state))
  const merged = {
    ...node,
    content: entry.doc.getText('content').toString(),
    note: entry.doc.getText('note').toString(),
  }
  snapshots.set(merged, committed(node))
  return merged
}
export function release(id: string, revision?: number) {
  const entry = local.get(id)
  if (!entry) return
  if (revision !== undefined) {
    entry.acknowledged = revision
    if (entry.composing || entry.revision !== revision) return
  }
  entry.doc.destroy()
  local.delete(id)
}

type Frame = { type: string; node: Item; seq: number; error?: string }
let ws: WebSocket | undefined
let sequence = 0
const requests = new Map<number, (response?: Frame) => void>()
export async function transmit(
  id: string,
  updates: Uint8Array[],
  fallback: (value: string) => Promise<Item>,
) {
  const update = encodeUpdates(updates)
  const socket = ws
  if (!socket || socket.readyState !== WebSocket.OPEN) return fallback(update)
  const seq = ++sequence
  const frame = await new Promise<Frame | undefined>((resolve) => {
    const timer = window.setTimeout(() => finish(), 3000)
    function finish(message?: Frame) {
      clearTimeout(timer)
      requests.delete(seq)
      resolve(message)
    }
    requests.set(seq, finish)
    try {
      socket.send(JSON.stringify({ seq, id, update }))
    } catch {
      finish()
    }
  })
  // V1 updates are idempotent, including a retry after a lost acknowledgement.
  if (!frame) return fallback(update)
  if (frame.error) throw new Error(frame.error)
  return frame.node
}

export function encodeUpdates(updates: Uint8Array[]) {
  return encode(Y.mergeUpdates(updates))
}

export function connect(
  base: string,
  receive: (node: Item) => void,
  reload: () => void,
  status: (online: boolean) => void,
) {
  let stopped = false,
    retry = 500,
    timer: number
  const url = new URL(base + 'ws', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  function start() {
    const socket = new WebSocket(url)
    socket.onmessage = (event) => {
      if (stopped) return
      const frame: Frame = JSON.parse(event.data)
      switch (frame.type) {
        case 'ready':
          ws = socket
          retry = 500
          status(true)
          break
        case 'refresh':
          reload()
          break
        case 'node':
          receive(frame.node)
          break
        case 'ack':
        case 'error':
          requests.get(frame.seq)?.(frame)
          break
        case 'reauth':
          window.dispatchEvent(new Event('access-changed'))
          break
      }
    }
    socket.onclose = () => {
      if (ws === socket) {
        ws = undefined
        for (const done of requests.values()) done()
      }
      if (!stopped) {
        status(false)
        timer = window.setTimeout(start, retry)
        retry = Math.min(retry * 2, 8000)
      }
    }
    current = socket
  }
  let current: WebSocket
  start()
  return () => {
    stopped = true
    clearTimeout(timer)
    if (ws === current) ws = undefined
    current.close()
    for (const id of local.keys()) release(id)
  }
}
