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
async function command(page: Page, id: string, name: string) {
  await row(page, id).getByLabel('节点命令').click()
  await page.getByRole('option', { name, exact: true }).click()
}
test('内部链接、目标改名、固定地址、反向定位与移除', async ({ page, request }) => {
  const src = await add(request, '参考资料')
  const dst = await add(request, '会议结论')
  await page.goto('/')
  await row(page, src).locator('.preview').click()
  await editor(page).press('End')
  await page.keyboard.type('[[')
  await page.getByPlaceholder('搜索要链接的节点').fill('会议')
  await page.keyboard.press('Enter')
  const link = row(page, src).locator('.node-link')
  await expect(link).toHaveText('会议结论')
  await request.patch('/api/nodes/' + dst, { data: { content: '新结论' } })
  await expect(link).toHaveText('新结论')
  const info = await (await request.get('/api/nodes/' + src)).json()
  expect(info.content).toBe('参考资料')
  expect(info.y_state).toBeUndefined()
  await link.click()
  await expect(page.locator('h1')).toHaveText('新结论')
  await expect(page).toHaveURL(/#node\//)
  await page.reload()
  await expect(page.locator('h1')).toHaveText('新结论')
  await page.locator('.heading').getByLabel('查看反向链接').click()
  await page.getByRole('dialog').getByText('参考资料').click()
  await expect(row(page, src)).toHaveAttribute('data-highlight', 'true')
  await command(page, src, '链接与反向链接')
  await page.getByLabel('移除链接').click()
  await expect(page.getByLabel('移除链接')).toHaveCount(0)
  await page.getByLabel('关闭链接').click()
  await expect(link).toHaveCount(0)
})
test('双向链接隔离、中文和 emoji 位置映射、拆分与合并', async ({ request }) => {
  const root = await add(request, '范围')
  const source = await add(request, '文😀字', root)
  const target = await add(request, '链接', root)
  const other = await add(request, '隐私')
  const data = { source, target, offset: 3 }
  const share = await (
    await request.post('/api/shares', { data: { root_node_id: root, permission: 'edit' } })
  ).json()
  const url = '/api/share/' + share.token
  const links = async () => (await (await request.get(url + '/snapshot')).json()).links
  expect((await request.post(url + '/links', { data: { ...data, target: other } })).status()).toBe(403)
  expect((await request.post(url + '/links', { data: { ...data, offset: 2 } })).status()).toBe(400)
  expect((await request.post('/api/links', { data: { ...data, target: other } })).ok()).toBeTruthy()
  expect(await links()).toHaveLength(0)
  expect((await request.post(url + '/links', { data })).ok()).toBeTruthy()
  await request.patch('/api/nodes/' + source, { data: { content: '新文😀字' } })
  expect((await links())[0].offset).toBe(4)
  const result = await (
    await request.post('/api/nodes/' + source + '/split', { data: { left: '新文', right: '😀字' } })
  ).json()
  expect((await links())[0]).toMatchObject({ source: result.focus, offset: 2 })
  await request.post('/api/nodes/' + result.focus + '/merge', { data: { previous_id: source } })
  expect((await links())[0]).toMatchObject({ source, offset: 4 })
})
