import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const admin = { username: 'owner', password: 'flowcore-tests-only' }
test.beforeEach(async ({ request, context }) => {
  const data = { username: 'trash-' + randomUUID().slice(0, 10), password: 'trash-tests-only' }
  expect((await request.post('/api/auth/login', { data: admin })).ok()).toBeTruthy()
  expect((await request.post('/api/admin/users', { data })).ok()).toBeTruthy()
  expect((await request.post('/api/auth/login', { data })).ok()).toBeTruthy()
  await context.addCookies((await request.storageState()).cookies)
})
async function add(api: APIRequestContext, content: string, parent_id?: string) {
  const response = await api.post('/api/nodes', { data: { content, parent_id } })
  expect(response.ok()).toBeTruthy()
  return (await response.json()).focus as string
}
function row(page: Page, id: string) {
  return page.locator('[data-id="' + id + '"]')
}
async function remove(page: Page, id: string) {
  await row(page, id).hover()
  page.once('dialog', (d) => d.accept())
  await row(page, id).getByLabel('节点命令').click()
  await page.getByRole('option', { name: '删除节点', exact: true }).click()
  await expect(row(page, id)).toHaveCount(0)
}

test('删除后快速撤销，重新删除后从手机回收站恢复整组并同步', async ({ page, request }, info) => {
  const folder = await add(request, '工作计划')
  const root = await add(request, '新产品发布', folder)
  const child = await add(request, '发布会邀请函', root)
  await request.patch('/api/nodes/' + child, { data: { note: '核对嘉宾名单' } })
  const peer = await page.context().newPage()
  await peer.goto('/')
  await expect(peer.getByTitle('实时协同已连接')).toBeVisible()
  await page.goto('/')
  // Hover and click the row menu on the foreground tab while the peer receives updates.
  await page.bringToFront()
  await remove(page, root)
  await expect(peer.getByText('发布会邀请函')).toHaveCount(0)
  await expect(page.getByText('已将 2 个节点移入回收站')).toBeVisible()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(row(page, child)).toContainText('核对嘉宾名单')
  await expect(row(peer, root)).toBeVisible()
  const other = await add(request, '场地备选方案', folder)
  await remove(page, other)
  await remove(page, root)
  await page.reload()
  await page.getByLabel('设置与工具').click()
  await page.getByRole('button', { name: '回收站', exact: true }).click()
  const modal = page.getByRole('dialog', { name: '回收站' })
  await expect(modal.getByText('共 2 组')).toBeVisible()
  await page.screenshot({ path: info.outputPath('trash.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: info.outputPath('trash-mobile.png') })
  await modal.getByLabel('搜索回收站').fill('新产品')
  await expect(modal.getByText('共 1 组')).toBeVisible()
  await expect(modal.getByText('场地备选方案')).toHaveCount(0)
  await modal.getByRole('button', { name: '恢复', exact: true }).click()
  await expect(modal.getByText('已恢复 2 个节点')).toBeVisible()
  await modal.getByLabel('关闭').click()
  await expect(row(page, child)).toContainText('核对嘉宾名单')
  await expect(row(peer, child)).toContainText('核对嘉宾名单')
  await expect(row(peer, other)).toHaveCount(0)
  expect((await (await request.get('/api/nodes/' + root)).json()).parent_id).toBe(folder)
  await page.reload()
  await expect(row(page, child)).toBeVisible()
})

test('仅所有者可恢复，保留附件和协同状态，旧链接及重复恢复请求失效', async ({
  request,
  playwright,
  baseURL,
}) => {
  const outside = await playwright.request.newContext({ baseURL })
  try {
    const root = await add(request, '对外项目')
    const child = await add(request, '项目资料', root)
    const node = '/api/nodes/' + child
    const state = await (
      await request.patch(node, { data: { note: '活动计划', layout: 'board' } })
    ).json()
    const pdf = Buffer.from('%PDF-1.4\n% test\n%%EOF')
    const file = await (
      await request.post(node + '/attachments', {
        multipart: { file: { name: '资料.pdf', mimeType: 'application/pdf', buffer: pdf } },
      })
    ).json()
    const url = '/api/attachments/' + file.id
    const link = async (root_node_id: string) =>
      '/api/share/' +
      (await (await request.post('/api/shares', { data: { root_node_id, permission: 'edit' } })).json())
        .token
    const parentLink = await link(root)
    const direct = await link(child)
    expect((await outside.get(direct + '/nodes')).ok()).toBeTruthy()
    const removed = await outside.delete(parentLink + '/nodes/' + child)
    expect(removed.ok()).toBeTruthy()
    expect((await removed.json()).trash_id).toBeUndefined()
    expect((await request.get(url)).status()).toBe(404)
    const [item] = await (await request.get('/api/trash')).json()
    const restore = '/api/trash/' + item.id + '/restore'
    expect((await outside.get('/api/trash')).status()).toBe(401)
    expect((await outside.get(parentLink + '/trash')).status()).toBe(404)
    expect(
      (await outside.post(parentLink + '/trash/' + item.id + '/restore', { data: {} })).status(),
    ).toBe(404)
    await outside.post('/api/auth/login', { data: admin })
    expect(
      (await (await outside.get('/api/trash')).json()).some((e: { id: string }) => e.id === item.id),
    ).toBeFalsy()
    expect((await outside.post(restore, { data: {} })).status()).toBe(404)
    const attempts = await Promise.all(
      [0, 1].map(() => request.post(restore, { data: { top_level: true } })),
    )
    expect(attempts.map((r) => r.status()).sort()).toEqual([200, 404])
    expect((await outside.get(direct + '/nodes')).status()).toBe(410)
    expect((await outside.get(parentLink + '/nodes/' + child)).status()).toBe(403)
    const restored = await (await request.get(node)).json()
    expect(restored.parent_id).toBeNull()
    expect(restored.y_state).toBe(state.y_state)
    expect(restored.layout).toBe('board')
    expect(restored.attachment_count).toBe(1)
    expect(await (await request.get(url)).body()).toEqual(pdf)
    expect(await (await request.get('/api/trash')).json()).toEqual([])
  } finally {
    await outside.dispose()
  }
})
