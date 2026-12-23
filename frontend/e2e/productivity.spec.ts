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

test('组合条件、负向标签、相对日期和缩放范围收藏', async ({ page, request }) => {
  const folder = await add(request, '部门计划')
  const target = await add(request, '周会 #项目 #跟进', folder)
  await add(request, '周会 #项目 #归档', folder)
  await add(request, '周会 #跟进')
  await request.patch('/api/nodes/' + target, {
    data: { note: '发给同事', meta: { kind: 'todo', date: '2024-03-01' } },
  })
  await page.goto('/')
  await row(page, folder).getByLabel('进入节点').click()
  const search = page.getByLabel('搜索笔记')
  await row(page, target).getByText('#项目').click()
  await row(page, target).getByText('#跟进').click()
  await expect(search).toHaveValue('#项目 #跟进')
  await row(page, target).getByText('#项目').click()
  await expect(search).toHaveValue('#跟进')
  await page.getByLabel('收藏搜索条件').click()
  await page.getByLabel('返回全部笔记').click()
  await page.locator('.library-row').getByText('部门计划 · #跟进').click()
  await expect(page.locator('.row')).toHaveCount(1)
  await expect(page).toHaveURL(/#node\//)
  await search.fill('周会 -#归档')
  await page.getByLabel('筛选搜索').click()
  const filters = page.getByRole('group', { name: '组合筛选' })
  for (const name of ['待办', '逾期', '备注'])
    await filters.getByRole('button', { name, exact: true }).click()
  await expect(search).toHaveValue('周会 -#归档 is:todo date:overdue has:note')
  await expect(row(page, target)).toBeVisible()
  await filters.getByLabel('开始日期').fill('2025-03-01')
  await filters.getByText('应用').click()
  await expect(row(page, target)).toHaveCount(0)
  await filters.getByText('清除筛选').click()
  await expect(search).toHaveValue('周会 -#归档')
  await expect(row(page, target)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(filters).toHaveCount(0)
})
test('手机端标签补全、输入法与取消、范围选择', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await add(request, '来源 #季度 @阿明')
  const id = await add(request, '记录')
  await page.goto('/')
  await row(page, id).locator('.preview').click()
  const input = editor(page)
  await input.press('End')
  await page.keyboard.type(' #')
  const list = page.getByRole('listbox', { name: '标签候选' })
  await expect(list).toContainText('#季度')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await input.dispatchEvent('keydown', { key: 'Tab', keyCode: 229 })
  await expect(input).toHaveText('记录 #')
  await input.press('Tab')
  await expect(input).toContainText('记录 #季度')
  await page.keyboard.type('@')
  await expect(list).toContainText('@阿明')
  await input.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(input).toBeFocused()
  await input.press('Backspace')
  await page.keyboard.type('@')
  await list.getByRole('option').click()
  await expect(input).toContainText('@阿明')
  await page.getByLabel('筛选搜索').click()
  await page.screenshot({ path: info.outputPath('filters.png') })
  const bounds = await page.locator('.filter-sheet').boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
})

test('快速记录、草稿、收件箱整理及撤销后保留原笔记', async ({ page, request }, info) => {
  const id = await add(request, '原有计划')
  await page.goto('/')
  await row(page, id).getByLabel('进入节点').click()
  await page.keyboard.press('Control+Shift+Space')
  const field = page.getByLabel('记录内容')
  await field.fill('灵感 #待整理\n  - [ ] 梳理需求\n链接示例')
  await field.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '快速记录', exact: true }).click()
  await expect(field).toHaveValue(/梳理需求/)
  await page.screenshot({ path: info.outputPath('capture.png') })
  await field.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
  await expect(field).toBeVisible()
  await field.press('Control+Enter')
  await expect(page.locator('h1')).toHaveText('原有计划')
  await page.getByText('查看收件箱').click()
  await expect(page.locator('h1')).toHaveText('收件箱')
  await expect(page.locator('.row')).toHaveCount(2)
  await page.getByLabel('移出收件箱').first().click()
  await expect(page.locator('.row')).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.row')).toHaveCount(2)
  await page.getByLabel('移出收件箱').first().click()
  await expect(page.locator('.row')).toHaveCount(1)
  await page.reload()
  await page.getByLabel('切换侧栏').click()
  await page.locator('nav').getByText('收件箱').click()
  await expect(page.locator('.row')).toHaveCount(1)
  await expect(page.locator('.row')).toContainText('链接示例')
  await page.getByLabel('清除搜索').click()
  await expect(page.getByText('梳理需求')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: '待办' })).toBeVisible()
})
async function pasteText(page: Page, text: string) {
  await editor(page).evaluate((el, text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, text)
}
test('多行粘贴复用空行、保留层级、备注与勾选，支持整组撤销重做', async ({ page, request }) => {
  const empty = await add(request, '')
  const tail = await add(request, '保留在末尾')
  await page.goto('/')
  await row(page, empty).locator('.preview').click()
  await pasteText(
    page,
    '# 会议安排\r\n  - [x] 准备议程\r\n    > 备注内容\r\n  - [ ] 确认时间\r\n后续跟进',
  )
  await expect(page.locator('.row')).toHaveCount(5)
  await expect(row(page, empty)).toContainText('会议安排')
  await expect(page.locator('.row').nth(1)).toContainText('备注内容')
  await expect(page.getByRole('checkbox', { name: '待办' }).first()).toBeChecked()
  await expect(page.locator('.row').last()).toContainText('保留在末尾')
  await page.locator('h1').click()
  await page.keyboard.press('Control+z')
  await expect(page.locator('.row')).toHaveCount(2)
  await expect(row(page, empty)).toContainText('空白节点')
  await page.keyboard.press('Control+Shift+z')
  await expect(page.locator('.row')).toHaveCount(5)
  await row(page, tail).locator('.preview').click()
  await pasteText(page, '项一\n\t项二')
  await expect(page.locator('.row')).toHaveCount(7)
  await page.reload()
  await expect(row(page, tail)).toContainText('保留在末尾')
  await expect(page.locator('.row').last()).toContainText('项二')
})
test('分享页不读取个人收件箱，非法多行写入整体回滚', async ({ request }) => {
  const base = '/api/nodes/import'
  const capture = { capture: true, rows: [{ depth: 0, content: '个人收集' }] }
  const made = await (await request.post(base, { data: capture })).json()
  const share = await (
    await request.post('/api/shares', { data: { root_node_id: made.focus, permission: 'edit' } })
  ).json()
  const url = '/api/share/' + share.token
  expect((await request.post(url + '/nodes/import', { data: capture })).status()).toBe(403)
  expect(await (await request.get(url + '/search?q=is:inbox')).json()).toEqual([])
  expect((await (await request.get(url + '/snapshot')).json()).nodes[0].inbox).toBe(false)
  const failed = await request.post(base, {
    data: {
      rows: [
        { depth: 0, content: '不应保留' },
        { depth: 1, content: '坏数据', meta: { kind: 'invalid' } },
      ],
    },
  })
  expect(failed.status()).toBe(400)
  expect(await (await request.get('/api/search?q=不应保留')).json()).toEqual([])
})
