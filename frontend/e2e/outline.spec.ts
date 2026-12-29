import { expect, test, type Page, type APIRequestContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Item } from '../src/store'

async function tree(request: APIRequestContext): Promise<Item[]> {
  return (await request.get('/api/nodes')).json()
}

test.beforeEach(async ({ request, context }) => {
  const login = await request.post('/api/auth/login', {
    data: { username: 'owner', password: 'flowcore-tests-only' },
  })
  expect(login.ok()).toBeTruthy()
  // Each outline starts empty, including the one after the 10,000-node test.
  const user = { username: 'outline-' + randomUUID().slice(0, 10), password: 'only-in-local-test' }
  expect((await request.post('/api/admin/users', { data: user })).ok()).toBeTruthy()
  expect((await request.post('/api/auth/login', { data: user })).ok()).toBeTruthy()
  await context.addCookies((await request.storageState()).cookies)
})

const rows = (page: Page) => page.getByRole('treeitem')
const editor = (page: Page) => page.getByRole('textbox', { name: '编辑节点' })
async function saved(page: Page) {
  await expect(page.getByRole('status')).toHaveText('已保存到本地')
}

test('创建、拖动排序、中文 2 字与 4 字搜索、离线请求', async ({ page, request }, info) => {
  const outside: string[] = []
  page.on('request', (r) => {
    if (!r.url().startsWith(String(info.project.use.baseURL) + '/')) outside.push(r.url())
  })
  await page.goto('/')
  await expect(page.getByText('从第一个节点开始')).toBeVisible()
  await page.screenshot({ path: info.outputPath('empty.png') })
  await page.getByText('新建节点').click()
  await editor(page).fill('中文搜索示例 #笔记')
  await editor(page).press('End')
  await editor(page).press('Enter')
  await expect(rows(page)).toHaveCount(2)
  await editor(page).fill('整理笔记')
  await editor(page).press('Escape')
  const input = page.getByRole('textbox', { name: '搜索笔记' })
  await expect(input).toBeFocused()
  await saved(page)
  const source = rows(page).nth(1).getByRole('button', { name: '拖动排序' })
  await source.dragTo(rows(page).first(), { targetPosition: { x: 100, y: 3 } })
  await expect(rows(page).first()).toContainText('整理笔记')
  await page.reload()
  await expect(rows(page).first()).toContainText('整理笔记')
  expect((await tree(request)).map((n) => n.content)).toEqual(['整理笔记', '中文搜索示例 #笔记'])
  for (const q of ['中文', '中文搜索']) {
    await input.fill(q)
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page)).toContainText('中文搜索示例')
    console.log(q, '→', await rows(page).allTextContents())
  }
  await input.clear()
  await rows(page).last().getByText('#笔记').click()
  await expect(input).toHaveValue('#笔记')
  await expect(rows(page)).toHaveCount(1)
  expect(outside).toEqual([])
})

test('大纲拖放用灰线预览同级、子项和向左提层的实际落点', async ({ page, request }) => {
  async function add(content: string, parent_id: string | null = null) {
    const response = await request.post('/api/nodes', { data: { content, parent_id } })
    expect(response.ok()).toBeTruthy()
    return (await response.json()).focus as string
  }
  const parent = await add('目标笔记')
  await add('已有子项', parent)
  await add('其他同级项')
  const moving = await add('待移动笔记')
  await page.goto('/')

  const target = rows(page).filter({ hasText: '目标笔记' })
  const child = rows(page).filter({ hasText: '已有子项' })
  const source = rows(page).filter({ hasText: '待移动笔记' })
  const marker = page.locator('.outline-drop-line')
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  async function at(row: typeof target, x: number, y: number, type = 'dragover') {
    const box = (await row.boundingBox())!
    await row.dispatchEvent(type, { dataTransfer, clientX: box.x + x, clientY: box.y + box.height * y })
  }

  await source.getByLabel('进入节点').dispatchEvent('dragstart', { dataTransfer })
  await at(target, 65, 0.85)
  await expect(child.locator('.outline-drop-line')).toHaveCSS('left', '47px')
  await at(target, 95, 0.85)
  await expect(target.locator('.outline-drop-line')).toHaveCSS('left', '75px')
  await at(target, 95, 0.85, 'drop')
  await expect(marker).toHaveCount(0)
  await expect(source).toHaveAttribute('aria-level', '2')
  await expect(rows(page).nth(1)).toContainText('待移动笔记')
  expect((await tree(request)).find((node) => node.id === moving)?.parent_id).toBe(parent)

  await source.getByLabel('进入节点').dispatchEvent('dragstart', { dataTransfer })
  await at(child, 15, 0.85)
  await expect(child.locator('.outline-drop-line')).toHaveCSS('left', '47px')
  await source.getByLabel('进入节点').dispatchEvent('dragend', { dataTransfer })
  await expect(marker).toHaveCount(0)
  const childBox = (await child.boundingBox())!
  await source.getByLabel('进入节点').dragTo(child, {
    targetPosition: { x: 15, y: childBox.height * 0.85 },
  })
  await expect(marker).toHaveCount(0)
  await expect(source).toHaveAttribute('aria-level', '1')
  await expect(rows(page).nth(2)).toContainText('待移动笔记')
  expect((await tree(request)).find((node) => node.id === moving)?.parent_id).toBeNull()
})

test('服务器尚未确认时连续回车和输入，保存后保留顺序与文字', async ({ page, request }) => {
  expect((await request.post('/api/nodes', { data: { content: '原笔记' } })).ok()).toBeTruthy()
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let loseFirstReply = true
  await page.route('**/api/nodes/*/append', async (route) => {
    await held
    if (loseFirstReply) {
      loseFirstReply = false
      expect((await route.fetch()).ok()).toBeTruthy()
      await route.abort('connectionreset')
      return
    }
    await route.continue()
  })
  try {
    await page.goto('/')
    await rows(page).getByText('原笔记', { exact: true }).click()
    await editor(page).press('End')
    await editor(page).press('Enter')
    await expect(rows(page)).toHaveCount(2)
    await expect(editor(page)).toBeFocused()
    await editor(page).fill('第二条')
    await editor(page).press('End')
    await editor(page).press('Enter')
    await expect(rows(page)).toHaveCount(3)
    await editor(page).fill('第三条')
    expect((await tree(request)).map((node) => node.content)).toEqual(['原笔记'])
  } finally {
    release()
  }
  await saved(page)
  await page.reload()
  await expect(rows(page)).toHaveText([/原笔记/, /第二条/, /第三条/])
  expect((await tree(request)).map((node) => node.content)).toEqual(['原笔记', '第二条', '第三条'])
})

test('断网连写三条后刷新可找回，重连只保存一次', async ({ page, request, context }) => {
  expect((await request.post('/api/nodes', { data: { content: '原笔记' } })).ok()).toBeTruthy()
  await page.routeWebSocket('**/api/ws', () => {})
  await page.goto('/')
  await expect(rows(page)).toContainText('原笔记')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await context.setOffline(true)
  await rows(page).getByText('原笔记', { exact: true }).click()
  for (const [index, text] of ['断网第一条', '断网第二条', '断网第三条'].entries()) {
    await editor(page).press('End')
    await editor(page).press('Enter')
    await expect(rows(page)).toHaveCount(index + 2)
    await editor(page).fill(text)
  }
  await page.reload()
  await expect(page.getByRole('heading', { name: 'FlowCore 暂时无法连接' })).toBeVisible()
  for (const text of ['断网第一条', '断网第二条', '断网第三条'])
    await expect(page.getByText(text, { exact: true })).toBeVisible()
  await context.setOffline(false)
  await expect(rows(page)).toHaveCount(4)
  await page.reload()
  await expect(rows(page)).toHaveCount(4)
  expect((await tree(request)).map((node) => node.content)).toEqual([
    '原笔记', '断网第一条', '断网第二条', '断网第三条',
  ])
})

test('首次大纲随账号信息加载，静态脚本可压缩和缓存', async ({ page, request }) => {
  expect((await request.post('/api/nodes', { data: { content: '首屏笔记' } })).ok()).toBeTruthy()
  await page.routeWebSocket('**/api/ws', () => {})
  await page.route('**/api/snapshot', (route) => route.abort())
  const bootstrap = page.waitForResponse('**/api/auth/bootstrap')
  await page.goto('/')
  await expect(rows(page)).toContainText('首屏笔记')
  const bootstrapHeaders = (await bootstrap).headers()
  expect(bootstrapHeaders['cache-control']).toBe('no-store')
  expect(bootstrapHeaders['content-encoding']).toBe('gzip')
  const app = await page.locator('script[type="module"][src]').getAttribute('src')
  const response = await request.get(app!, { headers: { 'Accept-Encoding': 'gzip' } })
  expect(response.headers()['content-encoding']).toBe('gzip')
  expect(response.headers()['cache-control']).toContain('immutable')
})

test('验证账号后先显示本机大纲，后台更新到最新内容', async ({ page, request }) => {
  const parent = await (await request.post('/api/nodes', { data: { content: '缓存父项' } })).json()
  const child = await (await request.post('/api/nodes', { data: { content: '上次同步的子项', parent_id: parent.focus } })).json()
  expect((await request.patch('/api/nodes/' + parent.focus, { data: { is_collapsed: true } })).ok()).toBeTruthy()
  await page.routeWebSocket('**/api/ws', () => {})
  await page.goto('/')
  const branch = rows(page).filter({ hasText: '缓存父项' })
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => page.evaluate(() => new Promise<boolean>((resolve) => {
    const db = indexedDB.open('flowcore-workspace-cache', 1)
    db.onsuccess = () => {
      const row = db.result.transaction('workspace').objectStore('workspace').get('last-snapshot')
      row.onsuccess = () => { db.result.close(); resolve(!!row.result) }
    }
  }))).toBe(true)

  expect((await request.patch('/api/nodes/' + child.focus, { data: { content: '服务器最新子项' } })).ok()).toBeTruthy()
  let allowIdentity!: () => void
  let allowSnapshot!: () => void
  const identity = new Promise<void>((resolve) => { allowIdentity = resolve })
  const snapshot = new Promise<void>((resolve) => { allowSnapshot = resolve })
  await page.route('**/api/auth/me', async (route) => { await identity; await route.continue() })
  await page.route('**/api/snapshot', async (route) => { await snapshot; await route.continue() })
  await page.reload()
  await expect(page.getByText('正在打开笔记…')).toBeVisible()
  await expect(rows(page)).toHaveCount(0)
  allowIdentity()
  await expect(branch).toBeVisible()
  const collapse = branch.getByLabel('展开', { exact: true })
  await collapse.click()
  await expect(rows(page).filter({ hasText: '上次同步的子项' })).toBeVisible()
  await expect(editor(page)).toHaveCount(0)
  allowSnapshot()
  await expect(rows(page).filter({ hasText: '服务器最新子项' })).toBeVisible()
  await saved(page)
  await branch.getByLabel('折叠', { exact: true }).click()
  await saved(page)

  let finishFold!: () => void
  const fold = new Promise<void>((resolve) => { finishFold = resolve })
  await page.route('**/api/nodes/' + parent.focus, async (route) => {
    await fold
    await route.continue()
  })
  const childrenFetch = page.waitForRequest((req) => req.method() === 'GET' && /\/api\/(nodes|snapshot)/.test(req.url()), { timeout: 500 })
    .then(() => true, () => false)
  await branch.getByLabel('展开', { exact: true }).click()
  await expect(rows(page).filter({ hasText: '服务器最新子项' })).toBeVisible()
  expect(await childrenFetch).toBe(false)
  finishFold()
  await saved(page)
})

test('新增被拒绝时撤回预览行，保留用户已输入的文字', async ({ page, request }) => {
  expect((await request.post('/api/nodes', { data: { content: '原笔记' } })).ok()).toBeTruthy()
  let reject!: () => void
  const pending = new Promise<void>((resolve) => { reject = resolve })
  await page.route('**/api/nodes/*/append', async (route) => {
    await pending
    await route.fulfill({ status: 400, json: { error: '新增失败' } })
  })
  try {
    await page.goto('/')
    await rows(page).getByText('原笔记', { exact: true }).click()
    await editor(page).press('End')
    await editor(page).press('Enter')
    await expect(rows(page)).toHaveCount(2)
    await editor(page).fill('待恢复的笔记')
  } finally {
    reject()
  }
  await expect(rows(page)).toHaveCount(1)
  const alert = page.getByRole('alert')
  await alert.getByText('未保存的笔记文字', { exact: true }).click()
  await expect(alert.getByLabel('未保存的笔记文字')).toHaveValue('待恢复的笔记')
})

test('空白子项按回车移到父项之后，当前视图顶层继续新增同级', async ({ page, request }) => {
  async function add(content: string, parent_id?: string) {
    const response = await request.post('/api/nodes', { data: { content, parent_id } })
    expect(response.ok()).toBeTruthy()
    return (await response.json()).focus as string
  }
  const root = await add('游戏')
  const parent = await add('地平线', root)
  await add('地平线6', parent)
  const next = await add('其他游戏', root)
  await page.goto('/#node/' + root)
  await rows(page).getByText('地平线6', { exact: true }).click()
  await editor(page).press('End')
  await editor(page).press('Enter')
  await expect(rows(page)).toHaveCount(4)
  await expect(editor(page)).toHaveText('')
  const empty = page.locator('.row.editing')
  await expect(empty).toHaveAttribute('aria-level', '2')
  const blankId = await empty.getAttribute('data-id')
  const blank = page.locator(`[data-id="${blankId}"]`)

  await editor(page).press('Enter')
  await expect(blank).toHaveAttribute('aria-level', '1')
  await expect(rows(page).nth(2)).toHaveAttribute('data-id', blankId!)
  await expect(rows(page).nth(3)).toHaveAttribute('data-id', next)
  await expect(rows(page)).toHaveCount(4)
  await expect(blank.getByRole('textbox', { name: '编辑节点' })).toBeFocused()
  await expect.poll(async () => (await tree(request)).find((node) => node.id === blankId)?.parent_id)
    .toBe(root)

  const child = await add('已有子项', blankId!)
  await page.reload()
  await expect(page.locator(`[data-id="${child}"]`)).toHaveAttribute('aria-level', '2')
  await blank.getByText('空白节点', { exact: true }).click()
  await editor(page).press('Enter')
  await expect(rows(page)).toHaveCount(6)
  await expect(rows(page).nth(3)).toHaveAttribute('data-id', child)
  await expect(rows(page).nth(4)).toHaveClass(/editing/)
  await expect(page.locator('.row.editing')).toHaveAttribute('aria-level', '1')
  await expect(page.locator('h1')).toHaveText('游戏')
})

test('正文方向键跳到相邻笔记或父笔记的开头', async ({ page, request }) => {
  async function add(content: string, parent_id?: string) {
    const response = await request.post('/api/nodes', { data: { content, parent_id } })
    expect(response.ok()).toBeTruthy()
    return (await response.json()).focus as string
  }
  const first = await add('第一条正文')
  const child = await add('可见的子笔记', first)
  const folded = await add('已折叠的笔记')
  await add('隐藏的子笔记', folded)
  const last = await add('最后一条正文')
  expect((await request.patch('/api/nodes/' + folded, { data: { is_collapsed: true } })).ok()).toBeTruthy()
  await page.goto('/')
  await expect(rows(page)).toHaveCount(4)
  const row = (id: string) => page.locator(`.row[data-id="${id}"]`)
  const field = editor(page)
  async function atStart(id: string) {
    await expect(row(id).getByRole('textbox', { name: '编辑节点' })).toBeFocused()
    await expect.poll(() => field.evaluate((element) => {
      const selection = window.getSelection()
      if (!selection?.isCollapsed || !element.contains(selection.anchorNode)) return null
      const start = document.createRange()
      start.selectNodeContents(element)
      start.setEnd(selection.anchorNode!, selection.anchorOffset)
      return start.toString().length
    })).toBe(0)
  }
  await row(child).locator('.preview').click()
  await field.press('Home')
  await field.press('ArrowRight')
  await field.dispatchEvent('keydown', { key: 'ArrowDown', keyCode: 229, isComposing: true })
  await expect(row(child).getByRole('textbox', { name: '编辑节点' })).toBeFocused()
  await field.press('ArrowUp')
  await atStart(first)
  await field.press('ArrowUp')
  await atStart(first)
  await field.press('ArrowRight')
  await field.press('ArrowDown')
  await atStart(child)
  await field.press('ArrowRight')
  await field.press('ArrowRight')
  await field.press('ArrowLeft')
  await expect(row(child).getByRole('textbox', { name: '编辑节点' })).toBeFocused()
  await field.press('Home')
  await atStart(child)
  await field.press('ArrowLeft')
  await atStart(first)
  await field.press('ArrowLeft')
  await atStart(first)
  await field.press('ArrowDown')
  await atStart(child)
  await field.press('ArrowDown')
  await atStart(folded)
  await field.press('ArrowDown')
  await atStart(last)
  await field.press('ArrowDown')
  await atStart(last)
  await row(first).getByLabel('进入节点').click()
  await expect(rows(page)).toHaveCount(1)
  await row(child).locator('.preview').click()
  await field.press('Home')
  await field.press('ArrowLeft')
  await atStart(child)
})

test('IME 拦截、拆分、合并、缩进、折叠、Zoom、备注与完成', async ({ page }) => {
  await page.goto('/')
  await page.getByText('新建节点').click()
  const field = editor(page)
  await field.fill('甲乙')
  await field.press('Home')
  for (const key of ['Enter', 'Backspace', 'Tab']) {
    await field.dispatchEvent('keydown', { key, isComposing: true })
    await field.dispatchEvent('keydown', { key, keyCode: 229 })
  }
  await saved(page)
  await expect(rows(page)).toHaveCount(1)
  await field.press('ArrowRight')
  await field.press('Enter')
  await expect(rows(page)).toHaveCount(2)
  await expect(rows(page).first()).toContainText('甲')
  await expect(field).toHaveText('乙')
  await field.press('Tab')
  await expect(rows(page).last()).toHaveAttribute('aria-level', '2')
  await field.press('Shift+Tab')
  await expect(rows(page).last()).toHaveAttribute('aria-level', '1')
  await field.press('Alt+Shift+ArrowUp')
  await expect(rows(page).first()).toContainText('乙')
  await field.press('Alt+Shift+ArrowDown')
  await expect(rows(page).last()).toContainText('乙')
  await field.press('Tab')
  await expect(rows(page).last()).toHaveAttribute('aria-level', '2')
  await rows(page).first().getByLabel('折叠').click()
  await expect(rows(page)).toHaveCount(1)
  await rows(page).first().getByLabel('展开').click()
  await rows(page).first().getByLabel('进入节点').click()
  await expect(page.locator('h1')).toHaveText('甲')
  await expect(rows(page)).toHaveCount(1)
  await rows(page).first().getByLabel('节点命令').click()
  await page.getByRole('option', { name: '备注', exact: true }).click()
  const note = page.getByLabel('编辑备注')
  await note.fill('子项备注')
  await note.press('Shift+Enter')
  await saved(page)
  await page.getByLabel('返回全部笔记').click()
  await rows(page).last().getByText('乙').click()
  await field.press('Control+Enter')
  await expect(rows(page).last()).toHaveClass(/done/)
  await page.getByRole('button', { name: '隐藏已完成', exact: true }).click()
  await expect(rows(page)).toHaveCount(1)
  await page.getByRole('button', { name: '显示已完成', exact: true }).click()
  await rows(page).last().getByText('乙').click()
  await field.press('Home')
  await field.press('Backspace')
  await expect(rows(page)).toHaveCount(1)
  await expect(field).toHaveText('甲乙')
  await expect(rows(page)).toContainText('子项备注')
})

test('Markdown 和 OPML 2.0 导入、导出及回读', async ({ page, request }, info) => {
  await page.goto('/')
  await page.getByText('导入文件').click()
  const upload = page.locator('input[type=file]')
  await upload.setInputFiles({
    name: '笔记.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '- [ ] 新项目 #任务\n  > 规划与设计\n  - [x] 完成文档\n  - [ ] 讨论细节\n- [ ] 周会 <记录> & "想法"',
    ),
  })
  await expect(rows(page)).toHaveCount(4)
  await page.screenshot({ path: info.outputPath('outline.png') })
  const expected = (await tree(request)).map((n) => [n.content, n.note, n.is_completed])
  for (const ext of ['opml', 'md']) {
    await page.getByLabel('设置与工具').click()
    await page.getByText('导入与导出').click()
    await page.getByRole('button', { name: '导出全部笔记' }).click()
    const exporter = page.getByRole('dialog', { name: '导出笔记' })
    await exporter.getByRole('button', { name: ext === 'opml' ? 'OPML' : 'Markdown', exact: true }).click()
    const download = page.waitForEvent('download')
    await exporter.getByRole('button', { name: '下载', exact: true }).click()
    const buffer = await readFile(await (await download).path())
    if (ext === 'opml') expect(buffer.toString()).toContain('opml version="2.0"')
    for (const node of await tree(request))
      if (!node.parent_id) await request.delete('/api/nodes/' + node.id)
    await page.reload()
    await page.getByText('导入文件').click()
    await upload.setInputFiles({ name: 'test.' + ext, mimeType: 'text/plain', buffer })
    await expect(rows(page)).toHaveCount(4)
    expect((await tree(request)).map((n) => [n.content, n.note, n.is_completed])).toEqual(expected)
  }
})

test('HTTP 子树、批量移动与缩进、循环保护和级联软删除', async ({ request }) => {
  const created = await request.post('/api/nodes/import', {
    data: {
      rows: ['父节点', '正文 A', '正文 B', '结尾'].map((content) => ({ depth: 0, content })),
    },
  })
  expect(created.ok()).toBeTruthy()
  const [a, b, c, d]: Item[] = (await created.json()).nodes
  const ids = [b.id, c.id]
  const post = (action: string, data: unknown) => request.post('/api/nodes/' + action, { data })
  expect((await post('indent', { ids })).ok()).toBeTruthy()
  const subtree = await request.get('/api/nodes?root_id=' + a.id)
  expect((await subtree.json()).map((n: Item) => n.id)).toEqual([a.id, b.id, c.id])
  expect((await post('move', { ids: [a.id], parent_id: c.id })).status()).toBe(400)
  expect((await post('indent', { ids, outdent: true })).ok()).toBeTruthy()
  expect((await post('move', { ids, parent_id: d.id })).ok()).toBeTruthy()
  const child = await request.get('/api/nodes/' + c.id)
  expect((await child.json()).parent_id).toBe(d.id)
  expect((await request.delete('/api/nodes/' + d.id)).ok()).toBeTruthy()
  expect((await request.get('/api/nodes/' + b.id)).status()).toBe(404)
  expect((await tree(request)).map((n) => n.id)).toEqual([a.id])
})

test('万节点虚拟滚动与末尾命中', async ({ page, request }) => {
  const data = {
    rows: Array.from({ length: 10000 }, (_, i) => ({ depth: 0, content: '记录编号' + i })),
  }
  expect((await request.post('/api/nodes/import', { data })).ok()).toBeTruthy()
  await page.goto('/')
  await expect(rows(page).first()).toContainText('记录编号0')
  expect(await rows(page).count()).toBeLessThan(100)
  await page.locator('.scroll').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(rows(page).last()).toContainText('记录编号9999')
  await page.getByLabel('搜索笔记').fill('编号9999')
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page)).toContainText('记录编号9999')
})

test('聚焦空笔记可立即输入，不写入占位节点，已有子项和筛选空状态不受影响', async ({ page, request }) => {
  const root = (await (await request.post('/api/nodes', { data: { content: '今日记录' } })).json()).focus
  await page.goto('/')
  const field = editor(page)
  await rows(page).getByTitle('聚焦此节点').click()
  await expect(page.locator('h1')).toHaveText('今日记录')
  await expect(page.getByText('从第一个节点开始')).toHaveCount(0)
  await expect(page.getByText('导入文件', { exact: true })).toHaveCount(0)
  await expect(field).toBeFocused()
  for (const key of ['Enter', 'Tab', 'Backspace']) {
    await field.dispatchEvent('keydown', { key, isComposing: true })
    await field.dispatchEvent('keydown', { key, keyCode: 229 })
  }
  await page.keyboard.press('Alt+ArrowUp')
  await expect(page.locator('h1')).toHaveText('全部笔记')
  expect((await tree(request)).length).toBe(1)
  await rows(page).getByTitle('聚焦此节点').click()
  await expect(field).toBeFocused()
  await page.keyboard.insertText('第一条记录')
  await expect(rows(page).first()).toHaveAttribute('data-id', /.+/)
  await expect(field).toBeFocused()
  await field.press('Enter')
  await expect(rows(page)).toHaveCount(2)
  await field.fill('第二条记录')
  await field.press('Escape')
  await saved(page)
  const children = (await tree(request)).filter((n) => n.parent_id === root)
  expect(children.map((n) => n.content)).toEqual(['第一条记录', '第二条记录'])
  await page.reload()
  await expect(rows(page)).toHaveCount(2)
  await expect(field).toHaveCount(0)
  await page.getByLabel('搜索笔记').fill('肯定找不到')
  await expect(page.getByText('没有找到匹配的节点')).toBeVisible()
  await expect(field).toHaveCount(0)
})

test('首行创建请求受延迟时可连续打字，回到父页再进入不会重复创建', async ({ page, request }) => {
  const root = (await (await request.post('/api/nodes', { data: { content: '空项目' } })).json()).focus
  await page.route('**/api/nodes', async (route) => {
    if (route.request().method() === 'POST') await new Promise((resolve) => setTimeout(resolve, 350))
    await route.continue()
  })
  await page.goto('/#node/' + root)
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type('abcdefghijk')
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page).first()).toHaveAttribute('data-id', /.+/)
  await expect(editor(page)).toBeFocused()
  await expect(editor(page)).toHaveText('abcdefghijk')
  await page.keyboard.insertText('后续')
  await page.keyboard.press('Alt+ArrowUp')
  await saved(page)
  await expect(page.locator('h1')).toHaveText('全部笔记')
  await rows(page).first().getByTitle('聚焦此节点').click()
  await expect(rows(page)).toHaveText(['abcdefghijk后续'])
  expect((await tree(request)).filter((n) => n.parent_id === root)).toHaveLength(1)
})
test('从今天的笔记聚焦空节点，第一行可直接使用斜杠命令', async ({ page }) => {
  await page.goto('/#calendar/today')
  await page.getByLabel('添加当日笔记').click()
  await editor(page).fill('当天的项目')
  await editor(page).press('Escape')
  await saved(page)
  await rows(page).getByTitle('聚焦此节点').click()
  await expect(page.locator('h1')).toHaveText('当天的项目')
  await expect(editor(page)).toBeFocused()
  await page.keyboard.press('/')
  await expect(page.getByRole('option', { name: '备注', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor(page)).toBeFocused()
  await expect(rows(page)).toHaveCount(1)
})
