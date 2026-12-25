export type ReplyPart = { kind: 'text'; text: string } | { kind: 'page'; name: string; html: string; index: number }

function includeAsset(html: string, language: string, code: string) {
  const css = language === 'css'
  const tag = css ? '<style>' + code.replace(/<\/style/gi, '<\\/style') + '</style>'
    : '<script>' + code.replace(/<\/script/gi, '<\\/script') + '</script>'
  const reference = css ? /<link\b(?=[^>]*\brel=["']stylesheet["'])(?=[^>]*\bhref=["'](?![\w+.-]+:|\/\/)[^"']+\.css["'])[^>]*>/gi
    : /<script\b[^>]*\bsrc=["'](?![\w+.-]+:|\/\/)[^"']+\.js["'][^>]*>\s*<\/script>/gi
  const refs = [...html.matchAll(reference)]
  if (refs.length > 1) return
  if (refs.length) return html.replace(reference, () => tag)
  const end = css ? /<\/head\s*>/i : /<\/body\s*>/i
  return end.test(html) ? html.replace(end, closing => tag + closing) : html + tag
}

/** 只认完整的代码围栏或 HTML 文档，普通回复保持原文。 */
export function replyParts(answer: string): ReplyPart[] {
  const parts: ReplyPart[] = []
  const blocks = /^[ \t]*`{3}([^\r\n`]*)\r?\n([\s\S]*?)^[ \t]*`{3}[ \t]*\r?$|(?:<!doctype\s+html\s*>\s*)?<html\b[^>]*>[\s\S]*?<\/html\s*>/gim
  let offset = 0
  let count = 0
  for (const match of answer.matchAll(blocks)) {
    if (match.index! < offset) continue
    const language = match[1]?.trim().toLowerCase()
    const content = (match[2] ?? match[0]).trim()
    if (language !== undefined && !['', 'html', 'htm'].includes(language)) continue
    if (!/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(content) &&
      !(language === 'html' && /^\s*<(?:!--|[a-z][\w-]*(?:\s|>))/i.test(content))) continue
    const start = match.index!
    if (answer.slice(offset, start).trim()) parts.push({ kind: 'text', text: answer.slice(offset, start) })
    const title = /<title\b[^>]*>([^<]+)<\/title>/i.exec(content)?.[1]
    const name = title?.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 70) || (count ? '网页-' + (count + 1) : 'index')
    offset = start + match[0].length
    let html = content
    // 旧回复常把同一页的样式、脚本紧跟在 HTML 后面分别交付。
    const companion = /\s*(?:(?:#{1,6}\s*|\*\*)?(?:CSS(?:\s*样式)?|JavaScript(?:\s*脚本)?|style\.css|script\.js)(?:\*\*)?[：:]?\s*)?`{3}(css|javascript|js)[ \t]*\r?\n([\s\S]*?)^[ \t]*`{3}[ \t]*\r?$/gimy
    companion.lastIndex = offset
    let asset
    while ((asset = companion.exec(answer))) {
      const combined = includeAsset(html, asset[1].toLowerCase(), asset[2])
      if (combined === undefined) break
      html = combined
      offset = companion.lastIndex
    }
    parts.push({ kind: 'page', name: name + '.html', html, index: count++ })
  }
  if (answer.slice(offset).trim()) parts.push({ kind: 'text', text: answer.slice(offset) })
  return parts
}

export function previewDocument(html: string) {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'"
  // 在任何生成的标签前应用策略；iframe 保持独立来源，页面内联交互可用。
  const meta = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'
  return '<!doctype html>' + meta + html.replace(/^\s*<!doctype\s+html\s*>/i, '')
}
