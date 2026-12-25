import assert from 'node:assert/strict'
import test from 'node:test'
import { replyParts } from '../src/api/replyFiles.ts'

test('保留非网页文字、其他语言和多个文件的顺序', () => {
  const example = '```python\nprint("<html></html>")\n```'
  const answer = example + '\n```html\n<h1>欢迎</h1>\n```\n第二页\n<!doctype html><html><title>清单</title></html>'
  const parts = replyParts(answer)
  assert.deepEqual(parts.map(part => part.kind), ['text', 'page', 'text', 'page'])
  assert.equal(parts[0].text.trim(), example)
  assert.equal(parts[1].html, '<h1>欢迎</h1>')
  assert.equal(parts[3].name, '清单.html')
  assert.equal(parts[3].index, 1)
})

test('将旧回复中紧邻网页的样式和脚本打包到同一个文件', () => {
  const html = '<html><head><link href="style.css" rel="stylesheet"></head><body><script src="script.js"></script></body></html>'
  const answer = '```html\n' + html + '\n```\nCSS：\n```css\nh1 {color: red}\n```\n```js\nalert("你好")\n```\n使用说明'
  const [file, prose] = replyParts(answer)
  assert.ok(file.html.includes('<style>h1 {color: red}'))
  assert.ok(file.html.includes('<script>alert("你好")'))
  assert.ok(!file.html.includes('src="script.js"'))
  assert.equal(prose.text.trim(), '使用说明')
})
