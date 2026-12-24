import type { Snapshot } from './store'

type CachedWorkspace = { owner: string; snapshot: Snapshot }
const storeName = 'workspace'
const key = 'last-snapshot'
let database: Promise<IDBDatabase> | undefined

function open() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('flowcore-workspace-cache', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function readWorkspaceCache(): Promise<CachedWorkspace | undefined> {
  try {
    const db = await open()
    return await new Promise((resolve, reject) => {
      const request = db.transaction(storeName).objectStore(storeName).get(key)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } catch {
    return undefined
  }
}

async function write(change: (store: IDBObjectStore) => void) {
  try {
    const db = await open()
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite')
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
      change(transaction.objectStore(storeName))
    })
  } catch {
    // A quota limit or unavailable storage does not prevent server access.
  }
}

export const saveWorkspaceCache = (owner: string, snapshot: Snapshot) =>
  write((store) => store.put({ owner, snapshot } satisfies CachedWorkspace, key))

export const clearWorkspaceCache = () => write((store) => store.delete(key))
