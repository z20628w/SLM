/** 在读取中限制解压后的字节数，超限会终止上游响应。 */
export async function readLimitedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('BabelArk 返回了空响应')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 4 * 1024 * 1024) {
        await reader.cancel()
        throw new Error('BabelArk 数据响应过大')
      }
      chunks.push(Buffer.from(value))
    }
  } finally { reader.releaseLock() }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
