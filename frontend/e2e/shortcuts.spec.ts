import { test, expect, type Page, type APIRequestContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
test.beforeEach(async ({ request, context }) => {
  const user = { username: 'flow-' + randomUUID().slice(0, 10), password: 'only-in-local-test' }
  const login = (data: typeof user) => request.post('/api/auth/login', { data })
  expect((await login({ username: 'owner', password: 'flowcore-tests-only' })).ok()).toBeTruthy()
  expect((await request.post('/api/admin/users', { data: user })).ok()).toBeTruthy()
  expect((await login(user)).ok()).toBeTruthy()
  await context.addCookies((await request.storageState()).cookies)
})
async function add(api: APIRequestContext, content: string, parent_id?: string) {
  const res = await api.post('/api/nodes', { data: { content, parent_id } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).focus as string
}
const row = (page: Page, id: string) => page.locator('[data-id="' + id + '"]:not([data-mirror])')
const editor = (page: Page) => page.getByLabel('编辑节点')

async function start(page: Page, request: APIRequestContext) {
  const a = await add(request, '准备采访')
  const child = await add(request, '确认时间', a)
  const b = await add(request, '整理录音')
  await page.goto('/')
  await row(page, a).locator('.preview').click()
  await expect(editor(page)).toBeFocused()
  return { a, child, b }
}
test('右侧 Hotkeys 可重复开关并保持光标，过滤、输入法和窄屏', async ({ page, request }) => {
  const { a } = await start(page, request)
  const help = page.locator('.hotkeys')
  const field = editor(page)
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    await field.dispatchEvent('keydown', { key: '/', code: 'Slash', ctrlKey: true, ...init })
    await field.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, ...init })
    await expect(help).toHaveCount(0)
    await expect(row(page, a)).not.toHaveClass(/done/)
  }
  await field.press('Home')
  await field.press('Control+/')
  await expect(help).toBeVisible()
  expect(await help.locator('[data-shortcut]').count()).toBeGreaterThan(50)
  await expect(help.locator('[data-shortcut=help]')).toContainText('Ctrl+/')
  const box = (await help.boundingBox())!
  expect(box.x).toBeGreaterThan(600)
  await expect(field).toBeFocused()
  await page.keyboard.press('Control+/')
  await expect(help).toHaveCount(0)
  await page.keyboard.insertText('先')
  await expect(field).toHaveText('先准备采访')
  await field.press('Control+/')
  await page.getByLabel('查找快捷键').fill('镜像')
  await expect(help.locator('[data-shortcut]')).toHaveCount(1)
  await page.keyboard.press('Control+/')
  await expect(help).toHaveCount(0)
  await page.setViewportSize({ width: 780, height: 715 })
  await page.keyboard.press('Control+/')
  await expect(page.locator('aside')).toHaveCount(0)
  await expect(help).toBeVisible()
  await page.keyboard.press('Control+/')
  await expect(page.locator('aside')).toBeVisible()
  await page.setViewportSize({ width: 375, height: 715 })
  await page.keyboard.press('Control+/')
  expect((await help.boundingBox())!.width).toBeLessThanOrEqual(375)
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
})
test('同级聚焦、折叠、两种缩放、同级跳转、收藏、侧栏、跳转菜单', async ({ page, request }) => {
  const { a, b, child } = await start(page, request)
  const press = (key: string) => page.keyboard.press(key)
  await press('Control+ArrowUp')
  await expect(row(page, child)).toHaveCount(0)
  await press('Control+ArrowDown')
  await expect(row(page, child)).toBeVisible()
  await press('Control+Space')
  await expect(row(page, child)).toHaveCount(0)
  await press('Control+Alt+ArrowDown')
  await expect(row(page, b).locator('.tiptap')).toBeFocused()
  await press('Control+Alt+ArrowUp')
  await expect(row(page, a).locator('.tiptap')).toBeFocused()
  await press('Alt+ArrowDown')
  await expect(page.locator('h1')).toHaveText('准备采访')
  await press('Control+Shift+Digit8')
  await expect(page.locator('.heading .starred')).toBeVisible()
  await press('Alt+Shift+Digit0')
  await expect(page.locator('h1')).toHaveText('整理录音')
  await press('Alt+Shift+Digit9')
  await expect(page.locator('h1')).toHaveText('准备采访')
  await press('Alt+,')
  await expect(page.locator('h1')).toHaveText('全部笔记')
  await expect(editor(page)).toBeFocused()
  await press('Alt+.')
  await expect(page.locator('h1')).toHaveText('准备采访')
  await press('Alt+ArrowUp')
  await expect(page.locator('h1')).toHaveText('全部笔记')
  await press('Alt+Shift+b')
  await expect(page.locator('aside')).toHaveCount(0)
  await press('Alt+Shift+b')
  await expect(page.locator('aside')).toBeVisible()
  await press('Control+Semicolon')
  await expect(page.locator('dialog[open]')).toBeVisible()
  await press('Escape')
  await press('Control+Quote')
  await expect(page.locator('h1')).toHaveText('全部笔记')
  await press('Alt+w')
  await expect(page.getByPlaceholder('搜索命令')).toBeVisible()
  await press('Escape')
})
test('文字样式、选区链接、块类型与编号持久化', async ({ page, request }) => {
  const { a, b } = await start(page, request)
  const field = editor(page)
  await field.press('Home')
  await field.press('Shift+ArrowRight')
  await field.press('Shift+ArrowRight')
  for (const [key, name] of [
    ['Control+b', 'bold'],
    ['Control+i', 'italic'],
    ['Control+u', 'underline'],
    ['Control+Shift+x', 'strike'],
    ['Control+Shift+c', 'code'],
    ['Control+Shift+h', 'highlight'],
  ]) {
    await field.press(key)
    await expect(field.locator('.fmt-' + name)).toHaveText('准备')
  }
  await field.press('Control+k')
  const dialog = page.getByRole('dialog', { name: '添加链接' })
  await dialog.getByLabel('链接地址').fill('https://example.org/notes')
  await dialog.getByRole('button', { name: '应用' }).click()
  await expect(field).toBeFocused()
  await expect(field.locator('.fmt-link')).toHaveText('准备')
  for (const [n, kind] of [
    'heading',
    'heading2',
    'heading3',
    'paragraph',
    '',
    'code',
    'quote',
    'bullet',
    'todo',
    'number',
  ].entries()) {
    if (!kind) continue
    await page.keyboard.press('Control+Alt+Digit' + ((n + 1) % 10))
    await expect(row(page, a)).toHaveAttribute('data-kind', kind)
  }
  await row(page, b).locator('.preview').click()
  await page.keyboard.press('Control+Alt+Digit0')
  await expect(row(page, b).locator('.bullet')).toHaveText('2.')
  await page.reload()
  await expect(row(page, a).getByRole('link')).toHaveAttribute('href', 'https://example.org/notes')
  await expect(row(page, b).locator('.bullet')).toHaveText('2.')
})
test('窗格独立缩放和搜索，共享编辑，关闭后保留原位置', async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }))
  const { a, child } = await start(page, request)
  const panes = page.locator('.workspace-pane')
  await page.keyboard.press('Alt+Shift+Digit2')
  await expect(panes).toHaveCount(2)
  await expect(panes.nth(1).locator('h1')).toHaveText('准备采访')
  await expect(panes.first().locator('h1')).toHaveText('全部笔记')
  await expect(page).toHaveTitle('准备采访 - FlowCore')
  await panes.nth(1).locator('.preview').first().click()
  await editor(page).fill('约好周五')
  await page.keyboard.press('Control+s')
  await expect(panes.first().locator('[data-id="' + child + '"]')).toContainText('约好周五')
  await page.keyboard.press('Alt+Digit1')
  await expect(panes.first()).toHaveAttribute('data-active', 'true')
  await expect(page).toHaveTitle('全部笔记 - FlowCore')
  await panes.first().getByLabel('搜索笔记').fill('周五')
  await expect(panes.first().getByRole('treeitem')).toHaveCount(1)
  await page.keyboard.press('Alt+Digit2')
  await expect(panes.nth(1)).toHaveAttribute('data-active', 'true')
  await expect(panes.nth(1).getByLabel('搜索笔记')).toHaveValue('')
  await expect(page).toHaveTitle('准备采访 - FlowCore')
  await page.keyboard.press('Alt+r')
  await expect(panes).toHaveCount(3)
  await expect(panes.nth(2).locator('h1')).toHaveText('准备采访')
  await page.keyboard.press('Alt+Control+w')
  await expect(panes).toHaveCount(2)
  await expect(panes.first().getByLabel('搜索笔记')).toHaveValue('周五')
  await page.keyboard.press('Alt+Digit8')
  await expect(panes).toHaveCount(8)
  await expect(panes.last()).toHaveAttribute('data-active', 'true')
  await page.keyboard.press('Alt+Digit2')
  await expect(panes.nth(1)).toHaveAttribute('data-active', 'true')
  await expect(page).toHaveURL(new RegExp('#node/' + a + '$'))
})
test('复制、导出、镜像剪贴板、移动菜单、删除与显示已完成', async ({ page, request }) => {
  const { a, b } = await start(page, request)
  await page.keyboard.press('Alt+Shift+e')
  const exporter = page.getByRole('dialog', { name: '导出笔记' })
  await expect(exporter.getByRole('button', { name: 'Markdown', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(exporter).toHaveCount(0)
  await row(page, a).locator('.preview').click()
  await page.keyboard.press('Control+Alt+m')
  await expect(page.getByPlaceholder('搜索目标位置')).toBeVisible()
  await page.keyboard.press('Escape')
  await row(page, a).locator('.preview').click()
  await page.keyboard.press('Alt+Shift+m')
  await expect(page.locator('.command-notice')).toContainText('镜像')
  await row(page, b).locator('.preview').click()
  await page.keyboard.press('Alt+Shift+d')
  await expect(page.getByRole('treeitem')).toHaveCount(4)
  await expect(editor(page)).toHaveText('整理录音')
  await page.keyboard.press('Control+Shift+Backspace')
  await expect(page.getByRole('treeitem')).toHaveCount(3)
  await row(page, b).locator('.preview').click()
  await page.keyboard.press('Control+Enter')
  await expect(row(page, b)).toHaveClass(/done/)
  await page.keyboard.press('Control+o')
  await expect(row(page, b)).toHaveCount(0)
  await page.keyboard.press('Control+o')
  await expect(row(page, b)).toBeVisible()
})
test('精简目录和顶栏对勾，完成时正文、链接、标签和备注统一置灰划线', async ({ page, request }) => {
  const id = await add(request, '打开资料 #归档')
  const other = await add(request, '待安排')
  const marks = [
    { style: 'red', from: 0, to: 2 },
    { style: 'link', from: 2, to: 4, href: 'https://example.org/' },
  ]
  expect(
    (await request.patch('/api/nodes/' + id, { data: { note: '确认后归档', meta: { marks } } })).ok(),
  ).toBeTruthy()
  await page.goto('/')
  const sidebar = page.locator('aside')
  await expect(sidebar.locator('nav button')).toHaveText(['收件箱', '今天'])
  await expect(sidebar.locator('.outline-directory')).toContainText('Calendar')
  await expect(sidebar.getByText('新建条目')).toBeVisible()
  await expect(sidebar).not.toContainText(/草稿|回收站|快速跳转|我的分享|任务月历|已完成|事务|FlowCore/)
  const line = row(page, id)
  const toggle = page.locator('header .completed-toggle')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await line.locator('.preview').click({ position: { x: 4, y: 8 } })
  const field = editor(page)
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    await field.dispatchEvent('keydown', { key: 'O', code: 'KeyO', ctrlKey: true, ...init })
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  }
  await field.press('Control+Enter')
  const gray = 'rgb(150, 157, 162)'
  for (const text of [line.locator('.tiptap p'), line.locator('.note')]) {
    await expect(text).toHaveCSS('text-decoration-line', 'line-through')
    await expect(text).toHaveCSS('color', gray)
  }
  await expect(row(page, other)).not.toHaveClass(/done/)
  await page.locator('h1').click()
  for (const part of ['.preview', '.fmt-red', '.web-link', '.tag']) {
    await expect(line.locator(part)).toHaveCSS('color', gray)
  }
  await expect(line.locator('.preview')).toHaveCSS('text-decoration-line', 'line-through')
  await toggle.click()
  await expect(line).toHaveCount(0)
  await expect(sidebar).not.toContainText('打开资料')
  await expect(row(page, other)).toBeVisible()
  // Simulate a slow first snapshot. The checkmark and shortcut must agree even during loading.
  let resume!: () => void
  const pending = new Promise<void>((resolve) => {
    resume = resolve
  })
  await page.route('**/api/snapshot', async (route) => {
    await pending
    await route.continue()
  })
  // Exercise cold startup here. Warm startup deliberately shows the last saved snapshot first.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('flowcore-workspace-cache', 1)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const transaction = open.result.transaction('workspace', 'readwrite')
      transaction.objectStore('workspace').clear()
      transaction.oncomplete = () => { open.result.close(); resolve() }
      transaction.onabort = () => { open.result.close(); reject(transaction.error) }
    }
  }))
  const snapshot = page.waitForRequest('**/api/snapshot')
  await page.reload()
  await snapshot
  try {
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(line).toHaveCount(0)
    await page.keyboard.press('Control+Shift+o')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  } finally {
    resume()
  }
  await expect(line).toHaveClass(/done/)
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Control+o')
  await expect(line).toHaveCount(0)
  await page.setViewportSize({ width: 375, height: 760 })
  await toggle.click()
  await expect(line).toBeVisible()
  await line.locator('.note').click()
  const note = page.getByLabel('编辑备注')
  await expect(note).toHaveCSS('text-decoration-line', 'line-through')
  await note.press('Control+Enter')
  await expect(line).not.toHaveClass(/done/)
  await expect(line.locator('.fmt-red')).not.toHaveCSS('color', gray)
  await expect(line.locator('.web-link')).toHaveAttribute('href', 'https://example.org/')
})

test('评论未读、标记、前后定位、可编辑和只读分享隔离', async ({ page, request }) => {
  const { a, b, child } = await start(page, request)
  for (const permission of ['read', 'edit']) {
    const grant = await (
      await request.post('/api/shares', { data: { root_node_id: a, permission } })
    ).json()
    const base = '/api/share/' + grant.token + '/nodes/'
    const data = { body: '一起确认' }
    expect((await request.get(base + b + '/comments')).ok()).toBe(false)
    expect((await request.post(base + b + '/comments', { data })).ok()).toBe(false)
    expect((await request.post(base + child + '/comments', { data })).ok()).toBe(permission === 'edit')
  }
  await request.post('/api/nodes/' + b + '/comments', { data: { body: '另一条' } })
  await expect(page.locator('.row[aria-description="有未读评论"]')).toHaveCount(2)
  await page.keyboard.press('Control+Alt+n')
  await expect(editor(page)).toHaveText('确认时间')
  await page.keyboard.press('Control+Alt+n')
  await expect(editor(page)).toHaveText('整理录音')
  await page.keyboard.press('Control+Alt+p')
  await expect(editor(page)).toHaveText('确认时间')
  await page.keyboard.press('Control+Shift+Enter')
  await expect(page.locator('.row[aria-description="有未读评论"]')).toHaveCount(1)
  await expect(row(page, child)).not.toHaveClass(/done/)
  await page.keyboard.press('Control+m')
  await expect(page.getByRole('dialog')).toContainText('一起确认')
  await page.getByLabel('评论内容').fill('确认完成')
  await page.getByText('发布评论').click()
  await expect(page.locator('.replies')).toContainText('确认完成')
  await page.reload()
  await expect(page.locator('.row[aria-description="有未读评论"]')).toHaveCount(1)
  await row(page, b).getByLabel('节点命令').click()
  await expect(page.getByRole('option', { name: '查看评论' })).toContainText('未读')
})
test('演示、打印完整大纲、离线对话和 AI 节点', async ({ page, request }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'LanguageModel', { value: undefined })
    window.print = () => {
      document.body.dataset.printed = document.querySelector('.printing')?.textContent ?? ''
    }
  })
  await start(page, request)
  await page.keyboard.press('Control+Shift+p')
  await expect(page.locator('.slide h2')).toHaveText('准备采访')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.slide h2')).toHaveText('确认时间')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+p')
  await expect(page.locator('body')).toHaveAttribute('data-printed', /整理录音/)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await page.keyboard.press('Alt+c')
  await page.getByLabel('询问笔记').fill('采访')
  await page.keyboard.press('Enter')
  await expect(page.locator('.assistant article')).toContainText('准备采访')
  await page.keyboard.press('Alt+c')
  await expect(page.locator('.assistant')).toHaveCount(0)
  await page.keyboard.press('Alt+Shift+Space')
  await expect(page.locator('[data-kind=ai]')).toHaveCount(1)
  await expect(page.locator('.assistant')).toBeVisible()
})

test('macOS 键位保留 Control 和 Command 的区别', async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }))
  const { a } = await start(page, request)
  await page.keyboard.press('Meta+/')
  await expect(page.locator('[data-shortcut=help] kbd')).toHaveText('Cmd+/')
  await page.keyboard.press('Control+/')
  await expect(page.locator('.hotkeys')).toHaveCount(0)
  await page.keyboard.press('Meta+Alt+Digit2')
  await expect(row(page, a)).toHaveAttribute('data-kind', 'heading2')
  await page.keyboard.press('Meta+.')
  await expect(page.locator('h1')).toHaveText('准备采访')
  await page.keyboard.press('Control+r')
  await expect(page.locator('.workspace-pane')).toHaveCount(2)
  await page.keyboard.press('Control+Meta+w')
  await expect(page.locator('.workspace-pane')).toHaveCount(1)
  await page.keyboard.press('Control+l')
  await expect(page.locator('aside')).toHaveCount(0)
  await page.keyboard.press('Control+t')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Today')
})

test('Linux 窗格键位，搜索框切换和右栏的点击入口', async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' }))
  await start(page, request)
  await page.keyboard.press('Control+Shift+Digit2')
  await expect(page.locator('[data-pane="2"] h1')).toHaveText('准备采访')
  await page.keyboard.press('Control+Shift+Digit0')
  await expect(page.locator('[data-pane="2"] h1')).toHaveText('整理录音')
  await page.keyboard.press('Alt+Shift+Digit1')
  await expect(page.locator('[data-pane="1"]')).toHaveAttribute('data-active', 'true')
  await page.keyboard.press('Control+Alt+w')
  await page.getByRole('button', { name: '键盘快捷键', exact: true }).click()
  await page.getByLabel('查找快捷键').fill('节点命令')
  await expect(page.locator('.hotkeys dt')).toHaveText('节点命令')
  await page.getByRole('button', { name: '关闭快捷键' }).click()
  await page.getByLabel('搜索笔记').focus()
  await page.keyboard.press('Control+k')
  await expect(page.locator('dialog[open]')).toBeVisible()
})
test('按用途分组，折叠后也能搜索整组和单个组合键', async ({ page, request }) => {
  await start(page, request)
  await page.keyboard.press('Control+/')
  const help = page.locator('.hotkeys')
  const field = help.getByRole('searchbox')
  const entries = await help
    .locator('[data-shortcut]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-shortcut')))
  expect(new Set(entries).size).toBe(65)
  expect(entries).toHaveLength(65)
  await expect(help.locator('[data-shortcut=shareLink]')).toContainText('Alt+L')
  const edit = help.getByRole('region', { name: '编辑', exact: true })
  const moves = help.getByRole('region', { name: '移动与层级' })
  await expect(edit.locator('[data-shortcut=split]')).toBeVisible()
  await expect(moves.locator('[data-shortcut=moveUp]')).toBeVisible()
  await expect(moves.locator('[data-shortcut=indent]')).toBeVisible()
  await moves.getByRole('button').click()
  await expect(moves.locator('dl')).toHaveCount(0)
  await field.fill('移动')
  await expect(moves.locator('dt')).toHaveCount(8)
  await expect(edit).toHaveCount(0)
  await field.fill('Ctrl + /')
  await expect(help.locator('dt')).toHaveText('显示或隐藏快捷键')
  await field.clear()
  await expect(moves.locator('dl')).toHaveCount(0)
  await help.getByRole('button', { name: '收起所有分组' }).click()
  await expect(help.locator('dl')).toHaveCount(0)
  await help.getByRole('button', { name: '展开所有分组' }).click()
  await expect(help.locator('[data-shortcut]')).toHaveCount(65)
})
