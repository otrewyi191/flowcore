export type PendingEdit =
  | { kind: 'append'; anchor: string; id: string; text: string }
  | { kind: 'text'; id: string; update: string; text: string }

type Entry = PendingEdit & { key: string; owner: string; failed?: boolean }
const entriesKey = 'flowcore.pending-edits.v1'
const ownerKey = 'flowcore.recovery-owner'

function entries(): Entry[] {
  return JSON.parse(sessionStorage.getItem(entriesKey) ?? '[]')
}

let owner: string | undefined
export function recoveryOwner(id?: string) {
  owner = id
  if (id) sessionStorage.setItem(ownerKey, id)
  else sessionStorage.removeItem(ownerKey)
}

export function pendingEdits() {
  return entries().filter((entry) => entry.owner === owner)
}

export function rememberEdit(edit: PendingEdit) {
  if (!owner) return
  const key = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  sessionStorage.setItem(entriesKey, JSON.stringify([...entries(), { ...edit, key, owner }]))
  return key
}

export function finishEdit(key?: string, failed = false) {
  if (!key) return
  const next = entries().flatMap((entry) =>
    entry.key !== key ? [entry] : failed && entry.text ? [{ ...entry, failed: true }] : [],
  )
  if (next.length) sessionStorage.setItem(entriesKey, JSON.stringify(next))
  else sessionStorage.removeItem(entriesKey)
}
