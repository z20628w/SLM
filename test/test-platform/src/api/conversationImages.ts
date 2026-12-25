const storeName = 'images'
const maxBytes = 16 * 1024 * 1024
let connection: Promise<IDBDatabase> | undefined
const pending = new Map<string, Promise<void>>()
const saved = new Set<string>()

function database() {
  if (!connection) connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('slm.task-router.images', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); connection = undefined; saved.clear() }
      resolve(db)
    }
  }).catch(error => { connection = undefined; throw error })
  return connection
}

export function imageKey(chat: string, turn: string, index: number) {
  return chat + '.' + turn + '.' + index
}

export async function storedImage(key: string): Promise<Blob | undefined> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function writeImage(key: string, url: string) {
  if (await storedImage(key)) return
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) })
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) throw new Error('无法保存原图')
  const blob = await response.blob()
  if (!blob.size || blob.size > maxBytes || !/^image\/(png|gif|jpeg|webp)$/i.test(blob.type)) throw new Error('图片大小或格式不受支持')
  const db = await database()
  // 事务提交后再向聊天室报告保存成功。
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error || new Error('图片保存中断'))
    tx.objectStore(storeName).put(blob, key)
  })
}

export function saveImage(key: string, url: string): Promise<void> {
  if (saved.has(key)) return Promise.resolve()
  const previous = pending.get(key)
  if (previous) return previous
  const write = writeImage(key, url).then(() => { saved.add(key) }).finally(() => pending.delete(key))
  pending.set(key, write)
  return write
}
