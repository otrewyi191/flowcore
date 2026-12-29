import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test'
import { randomUUID } from 'node:crypto'
const admin = { username: 'owner', password: 'flowcore-tests-only' }
async function ok(response: APIResponse) {
  expect(response.ok(), response.status() + ' ' + (await response.text())).toBe(true)
  return response.json()
}
async function login(api: APIRequestContext, credentials = admin) {
  return ok(await api.post('/api/auth/login', { data: credentials }))
}
async function node(api: APIRequestContext, content: string, parent_id?: string) {
  return (await ok(await api.post('/api/nodes', { data: { content, parent_id } }))).focus as string
}
async function share(api: APIRequestContext, root: string, options = {}) {
  const result = await ok(
    await api.post('/api/shares', { data: { root_node_id: root, permission: 'read', ...options } }),
  )
  expect(result.token).toMatch(/^[A-Za-z0-9_-]{32}$/)
  expect(result.password_hash).toBeUndefined()
  return { ...result, url: '/api/share/' + result.token }
}
const pdf = Buffer.from('%PDF-1.4\n% local test\n%%EOF')
const attachment = (buffer: Buffer) => ({
  file: { name: '项目.pdf', mimeType: 'application/pdf', buffer },
})

test('关于页面显示当前构建的版本、完成时间和项目链接', async ({ page }) => {
  await login(page.request)
  await page.goto('/')
  await page.getByRole('button', { name: '设置与工具' }).click()
  await page.getByRole('button', { name: '关于 FlowCore' }).click()
  const about = page.getByRole('dialog', { name: '关于 FlowCore' })
  const repo = 'https://github.com/otrewyi191/flowcore'
  await expect(about.getByRole('link', { name: /GitHub/ })).toHaveAttribute('href', repo)
  await expect(about.getByRole('link', { name: /Docker Hub/ })).toHaveAttribute('href', 'https://hub.docker.com/r/otrewyi191/flowcore')
  await expect(about.getByRole('link', { name: '0123456' })).toHaveAttribute('href', repo + '/commit/0123456789abcdef0123456789abcdef01234567')
  await expect(about.locator('time')).toHaveAttribute('datetime', '2024-01-01T00:00:00.000Z')
  await expect(about).toContainText(/\b\d+\.\d+\.\d+\b/)
})

test('笔记默认用霞鹜臻楷，保留文楷选项和跨浏览器字体设置', async ({ page, request, browser }) => {
  await login(request)
  const credentials = { username: 'user-' + randomUUID(), password: 'example pass' }
  await ok(await request.post('/api/admin/users', { data: credentials }))
  await login(page.request, credentials)
  await node(page.request, '笔记字体样例')
  await page.goto('/')
  const note = page.getByRole('treeitem').getByText('笔记字体样例')
  await expect(note).toHaveCSS('font-family', /FlowCore ZhenKai Web/)
  const zhenkaiFaces = await page.evaluate(async () =>
    (await document.fonts.load('400 14px "FlowCore ZhenKai Web"', '笔记')).map((face) => face.status),
  )
  expect(zhenkaiFaces).toContain('loaded')
  async function fontDialog() {
    await page.getByLabel('设置与工具').click()
    await page.getByRole('button', { name: '笔记字体', exact: true }).click()
    return page.getByRole('dialog', { name: '笔记字体' })
  }
  const preferences = await fontDialog()
  await expect(preferences.getByLabel('字体')).toHaveValue('zhenkai')
  await preferences.getByLabel('字体').selectOption('wenkai')
  await preferences.getByRole('button', { name: '关闭' }).click()
  await expect(note).toHaveCSS('font-family', /LXGW WenKai/)
  await expect(note).toHaveCSS('font-weight', '300')
  const loadedFaces = await page.evaluate(async () =>
    (await document.fonts.load('300 14px "LXGW WenKai"', '笔记')).map((face) => face.weight),
  )
  expect(loadedFaces).toContain('300')
  await note.click()
  const editor = page.getByRole('textbox', { name: '编辑节点' })
  await editor.press('Control+a')
  await editor.press('Control+b')
  await expect(editor.locator('.fmt-bold')).toHaveCSS('font-weight', '700')
  const emphasisFaces = await page.evaluate(async () =>
    (await document.fonts.load('700 14px "LXGW WenKai"', '笔记')).map((face) => face.weight),
  )
  expect(emphasisFaces).toContain('700')
  await page.getByRole('heading', { name: '全部笔记', exact: true }).click()
  const dialog = await fontDialog()
  await expect(dialog.getByLabel('字体')).toHaveValue('wenkai')
  await dialog.getByLabel('字体').selectOption('courier')
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(note).toHaveCSS('font-family', /Courier Prime/)
  expect((await ok(await request.get('/api/auth/me'))).writing_font).toBe('zhenkai')
  expect((await page.request.patch('/api/auth/preferences', {
    data: { writing_font: 'unsupported' },
  })).status()).toBe(400)
  await ok(await page.request.post('/api/auth/logout'))
  const baseURL = new URL(page.url()).origin
  const other = await browser.newContext({ baseURL })
  try {
    const next = await other.newPage()
    await login(next.request, credentials)
    await next.goto('/')
    await expect(next.getByRole('treeitem').getByText('笔记字体样例'))
      .toHaveCSS('font-family', /Courier Prime/)
  } finally {
    await other.close()
  }
})

test('登录、管理账号、退出、强制会话失效和用户隔离', async ({ page, request }, info) => {
  const web = page.request
  expect((await web.get('/api/nodes')).status()).toBe(401)
  expect((await web.get('/api/auth/bootstrap')).status()).toBe(401)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '登录' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('login.png') })
  await page.getByPlaceholder('输入用户名').fill(admin.username)
  await page.getByPlaceholder('输入密码').fill(admin.password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByLabel('设置与工具').click()
  await page.getByText('用户管理').click()
  await page.getByText('新建用户').click()
  const username = 'user-' + randomUUID()
  const credentials = { username, password: 'example pass' }
  const modal = page.getByRole('dialog')
  await modal.getByLabel('用户名').fill(username)
  await modal.getByLabel('显示名称').fill('项目成员')
  await modal.getByLabel('初始密码').fill(credentials.password)
  await modal.getByRole('button', { name: '创建用户' }).click()
  await expect(modal.getByText('项目成员')).toBeVisible()
  await page.screenshot({ path: info.outputPath('users.png') })
  const user = await login(request, credentials)
  expect(user.role).toBe('user')
  expect(user.password_hash).toBeUndefined()
  const cookie = (await request.storageState()).cookies.find((c) => c.name === 'flowcore_session')!
  expect(cookie.httpOnly).toBeTruthy()
  expect(cookie.sameSite).toBe('Lax')
  expect((await request.get('/api/admin/users')).status()).toBe(403)
  const privateId = await node(web, '不对外公开')
  expect((await request.get('/api/nodes/' + privateId)).status()).toBe(404)
  expect(await ok(await request.get('/api/search', { params: { q: '不对外公开' } }))).toEqual([])
  expect((await request.post('/api/nodes', { data: { parent_id: privateId } })).ok()).toBeFalsy()
  const own = await node(request, '自己的笔记')
  expect((await web.get('/api/nodes/' + own)).status()).toBe(404)
  expect(
    (await request.post('/api/nodes/move', { data: { ids: [own], parent_id: privateId } })).ok(),
  ).toBeFalsy()
  expect(
    (
      await request.post('/api/nodes', { headers: { Origin: 'https://other.invalid' }, data: {} })
    ).status(),
  ).toBe(403)
  await modal.locator('.record').filter({ hasText: '项目成员' })
    .getByRole('button', { name: '管理', exact: true }).click()
  await modal.getByLabel('启用账号').uncheck()
  await modal.getByText('保存更改').click()
  await expect(modal.getByText('已停用')).toBeVisible()
  expect((await request.get('/api/nodes')).status()).toBe(401)
  expect((await request.post('/api/auth/login', { data: credentials })).status()).toBe(401)
  await ok(
    await web.patch('/api/admin/users/' + user.id, {
      data: { is_active: true, password: 'new-password' },
    }),
  )
  expect((await request.post('/api/auth/login', { data: credentials })).status()).toBe(401)
  await login(request, { username, password: 'new-password' })
  await ok(
    await request.post('/api/auth/password', {
      data: { current_password: 'new-password', password: 'other-password' },
    }),
  )
  expect((await request.get('/api/auth/me')).status()).toBe(401)
  await login(request, { username, password: 'other-password' })
  await modal.getByLabel('关闭').click()
  const secondTab = await page.context().newPage()
  await secondTab.goto('/')
  await expect(secondTab.getByRole('treeitem').getByText('不对外公开')).toBeVisible()
  await secondTab.getByRole('treeitem').filter({ hasText: '不对外公开' }).getByLabel('进入节点').click()
  await expect(secondTab).toHaveTitle('不对外公开 - FlowCore')
  await page.getByLabel('设置与工具').click()
  await page.getByLabel('我的账号').click()
  await page.getByText('退出登录').click()
  await expect(page.getByPlaceholder('输入用户名')).toBeVisible()
  expect((await web.get('/api/nodes')).status()).toBe(401)
  await expect(secondTab.getByPlaceholder('输入用户名')).toBeVisible()
  await expect(secondTab.getByText('不对外公开')).toHaveCount(0)
  await expect(secondTab).toHaveTitle('FlowCore · 大纲笔记')
})

test('手机一键试用、共享笔记、退出与正式账号隔离', async ({ page, request, playwright }, info) => {
  await login(request)
  const privateId = await node(request, '试用不可见的笔记')
  const restricted = await share(request, privateId, { require_login: true })
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/')
  const trial = page.getByRole('button', { name: '直接试用' })
  await expect(trial).toBeInViewport()
  await expect(page.getByText(/所有访客共享笔记/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('trial-login.png') })
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/auth/trial') && r.method() === 'POST')
  await trial.click()
  expect((await sent).postData()).toBeNull()
  const account = page.getByRole('button', { name: '共享试用' })
  await expect(account).toBeVisible()
  const guest = page.request
  const me = await ok(await guest.get('/api/auth/me'))
  expect(me).toMatchObject({ username: 'test', role: 'user', is_trial: true })
  expect(me.password_hash).toBeUndefined()
  expect((await guest.get('/api/admin/users')).status()).toBe(403)
  expect((await guest.get('/api/nodes/' + privateId)).status()).toBe(404)
  expect((await guest.get(restricted.url + '/nodes')).status()).toBe(401)
  const password = { current_password: 'ignored', password: 'not-allowed' }
  expect((await guest.post('/api/auth/password', { data: password })).status()).toBe(403)
  expect((await guest.patch('/api/auth/preferences', {
    data: { writing_font: 'system' },
  })).status()).toBe(403)
  for (const data of [{ role: 'admin' }, { password: 'not-allowed' }]) {
    expect((await request.patch('/api/admin/users/' + me.id, { data })).status()).toBe(400)
  }
  const content = '共享试用笔记' + randomUUID()
  const sharedId = await node(guest, content)
  await page.getByLabel('设置与工具').click()
  await page.getByRole('button', { name: '笔记字体', exact: true }).click()
  const fonts = page.getByRole('dialog', { name: '笔记字体' })
  await fonts.getByLabel('字体').selectOption('system')
  await expect(page.locator('html')).toHaveAttribute('data-writing-font', 'system')
  await fonts.getByRole('button', { name: '关闭' }).click()
  await page.reload()
  await expect(page.getByRole('treeitem').getByText(content)).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-writing-font', 'system')
  const other = await playwright.request.newContext({ baseURL: info.project.use.baseURL })
  try {
    expect((await ok(await other.post('/api/auth/trial'))).id).toBe(me.id)
    expect((await ok(await other.get('/api/auth/me'))).writing_font).toBe('zhenkai')
    expect((await ok(await other.get('/api/nodes/' + sharedId))).content).toBe(content)
    await account.click()
    await expect(page.getByLabel('原密码')).toHaveCount(0)
    await page.getByText('退出登录').click()
    await expect(trial).toBeVisible()
    expect((await guest.get('/api/auth/me')).status()).toBe(401)
    expect((await other.get('/api/auth/me')).status()).toBe(200)
  } finally {
    await other.dispose()
  }
  await page.goto('/share/' + restricted.token)
  await expect(page.getByPlaceholder('输入用户名')).toBeVisible()
  await expect(trial).toHaveCount(0)
})

test('管理员停用试用会注销现有会话并隐藏入口，重新启用后可以进入', async ({ page, request, browser }) => {
  await login(page.request)
  const me = await ok(await request.post('/api/auth/trial'))
  await page.goto('/')
  await page.getByLabel('设置与工具').click()
  await page.getByText('用户管理').click()
  const modal = page.getByRole('dialog')
  const visitor = await browser.newPage()
  try {
    await visitor.goto('/')
    const button = visitor.getByRole('button', { name: '直接试用' })
    await expect(button).toBeVisible()
    await modal.getByText('停用试用').click()
    await expect(modal.getByText('启用试用')).toBeVisible()
    expect((await request.get('/api/auth/me')).status()).toBe(401)
    expect(await ok(await request.get('/api/auth/trial'))).toBe(false)
    expect((await request.post('/api/auth/trial')).status()).toBe(403)
    await button.click()
    await expect(visitor.getByText(/试用已关闭/)).toBeVisible()
    await visitor.reload()
    await expect(visitor.getByPlaceholder('输入用户名')).toBeVisible()
    await expect(button).toHaveCount(0)
    await modal.getByText('启用试用').click()
    await expect(modal.getByText('停用试用')).toBeVisible()
    expect((await ok(await request.post('/api/auth/trial'))).id).toBe(me.id)
  } finally {
    await page.request.patch('/api/admin/users/' + me.id, { data: { is_active: true } })
    await visitor.close()
  }
})

test('访问密码、只读、登录要求、编辑分享边界和撤销', async ({ page, request }) => {
  await login(request)
  const outside = await node(request, '外部项目')
  const root = await node(request, '分享项目', outside)
  const child = await node(request, '子节点', root)
  const guest = page.request
  const pass = 'shared-test'
  const read = await share(request, root, { password: pass })
  expect((await guest.get(read.url + '/nodes')).status()).toBe(423)
  await page.goto('/share/' + read.token)
  await page.getByPlaceholder('输入分享密码').fill(pass)
  await page.getByRole('button', { name: '打开分享' }).click()
  await expect(page.getByRole('heading', { name: '分享项目', exact: true })).toBeVisible()
  await expect(page.getByRole('treeitem')).toHaveCount(1)
  await expect(page.getByText('外部项目')).toHaveCount(0)
  await expect(page.getByText('新建节点')).toHaveCount(0)
  await page.getByRole('treeitem').getByText('子节点', { exact: true }).click()
  await expect(page.getByLabel('编辑节点')).toHaveCount(0)
  expect(
    (await guest.patch(read.url + '/nodes/' + child, { data: { note: 'blocked' } })).status(),
  ).toBe(403)
  const grant = (await page.context().cookies()).find((c) => c.name === 'flowcore_share')!
  expect(grant.httpOnly).toBeTruthy()
  expect(grant.path).toBe(read.url)
  const edit = await share(request, root, { permission: 'edit', require_login: true, password: pass })
  expect((await guest.get(edit.url + '/nodes')).status()).toBe(401)
  await login(guest)
  expect(
    (
      await guest.get(edit.url + '/nodes', {
        headers: {
          Cookie:
            'flowcore_share=' +
            grant.value +
            '; flowcore_session=' +
            (await page.context().cookies()).find((c) => c.name === 'flowcore_session')!.value,
        },
      })
    ).status(),
  ).toBe(423)
  await ok(await guest.post(edit.url + '/unlock', { data: { password: pass } }))
  const url = edit.url + '/nodes'
  const list = await ok(await guest.get(url))
  expect(list.find((n: { id: string }) => n.id === root).parent_id).toBeNull()
  expect((await guest.get(url + '/' + outside)).status()).toBe(403)
  expect((await guest.get(url, { params: { root_id: outside } })).status()).toBe(403)
  expect(await ok(await guest.get(edit.url + '/search', { params: { q: '外部' } }))).toEqual([])
  for (const data of [
    { ids: [outside], parent_id: root },
    { ids: [child], parent_id: outside },
    { ids: [child], parent_id: null },
    { ids: [root], parent_id: outside },
  ]) {
    expect((await guest.post(url + '/move', { data })).status()).toBe(403)
  }
  expect((await guest.post(url + '/indent', { data: { ids: [child], outdent: true } })).status()).toBe(
    403,
  )
  expect((await guest.delete(url + '/' + root)).status()).toBe(403)
  expect(
    (
      await guest.post(url + '/import', {
        data: { parent_id: outside, rows: [{ depth: 0, content: '拒绝' }] },
      })
    ).status(),
  ).toBe(403)
  await ok(await guest.patch(url + '/' + child, { data: { note: '更新了备注' } }))
  expect((await ok(await request.get('/api/nodes/' + child))).note).toBe('更新了备注')
  const other = (await ok(await guest.post(url, { data: { parent_id: root, content: '新增项' } })))
    .focus
  await ok(await guest.post(url + '/move', { data: { ids: [child], parent_id: other } }))
  await ok(await request.delete('/api/shares/' + edit.id))
  expect((await guest.get(url)).status()).toBe(410)
  expect((await guest.patch(url + '/' + child, { data: { note: '已撤销' } })).status()).toBe(410)
  expect(
    (
      await request.post('/api/shares', {
        data: { root_node_id: root, permission: 'read', expires_at: 1 },
      })
    ).status(),
  ).toBe(400)
})

test('普通附件下载、去重和分享范围', async ({ page, request }) => {
  await login(request)
  const guest = page.request
  const root = await node(request, '附件归属')
  const other = await node(request, '外部节点')
  const url = '/api/nodes/' + root + '/attachments'
  const opaque = Buffer.from('<svg/>')
  const svg = await ok(await request.post('/api/nodes/' + other + '/attachments', {
    multipart: { file: { name: 'test.svg', mimeType: 'image/svg+xml', buffer: opaque } },
  }))
  expect(svg.original_name).toBe('test.svg')
  const svgPath = '/api/attachments/' + svg.id
  const svgDownload = await request.get(svgPath)
  expect(svgDownload.headers()['content-type']).toBe('application/octet-stream')
  expect(svgDownload.headers()['content-disposition']).toContain('attachment;')
  expect(svgDownload.headers()['x-content-type-options']).toBe('nosniff')
  expect(await svgDownload.body()).toEqual(opaque)
  expect((await request.get(svgPath + '/preview')).status()).toBe(404)
  expect((await request.get(svgPath + '/thumbnail')).status()).toBe(404)
  const file = await ok(await request.post(url, { multipart: attachment(pdf) }))
  expect(file.storage_name).toBeUndefined()
  expect(file.sha256).toMatch(/^[a-f0-9]{64}$/)
  expect((await ok(await request.post(url, { multipart: attachment(pdf) }))).id).toBe(file.id)
  expect(await ok(await request.get(url))).toHaveLength(1)
  const path = '/attachments/' + file.id
  expect((await guest.get('/api' + path)).status()).toBe(401)
  const unrelated = await share(request, other)
  expect((await guest.get(unrelated.url + path)).status()).toBe(403)
  const read = await share(request, root)
  const download = await guest.get(read.url + path)
  expect(download.headers()['content-type']).toBe('application/pdf')
  expect(download.headers()['content-disposition']).toContain('attachment;')
  expect(download.headers()['x-content-type-options']).toBe('nosniff')
  expect(await download.body()).toEqual(pdf)
  expect((await guest.get(read.url + path + '/preview')).status()).toBe(404)
  expect((await guest.delete(read.url + path)).status()).toBe(403)
  expect(
    (
      await guest.post(read.url + '/nodes/' + root + '/attachments?child=true', { multipart: attachment(pdf) })
    ).status(),
  ).toBe(403)
  const edit = await share(request, root, { permission: 'edit' })
  await ok(await guest.delete(edit.url + path))
  expect((await request.get('/api' + path)).status()).toBe(404)
})

test('向大纲拖入文件后各自成为目标的子节点', async ({ page }) => {
  await login(page.request)
  const workspace = await node(page.request, '附件测试')
  const parent = await node(page.request, '拖放目标', workspace)
  await node(page.request, '原有子项', parent)
  await ok(await page.request.patch('/api/nodes/' + parent, { data: { is_collapsed: true } }))
  await page.goto('/#node/' + workspace)
  const row = page.locator(`[role=treeitem][data-id="${parent}"]`)
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(['mail content'], '示例.msg'))
    data.items.add(new File(['text content'], '备注.txt'))
    return data
  })
  await row.dispatchEvent('dragover', { dataTransfer })
  await expect(row).toHaveAttribute('data-file-drop', '')
  await row.dispatchEvent('drop', { dataTransfer })
  for (const [name, content] of [['示例.msg', 'mail content'], ['备注.txt', 'text content']]) {
    const link = page.getByRole('link', { name: '下载 ' + name, exact: true })
    const child = page.getByRole('treeitem').filter({ has: link })
    await expect(child).toHaveAttribute('aria-level', '2')
    const id = await child.getAttribute('data-id')
    const stored = await ok(await page.request.get('/api/nodes/' + id))
    expect(stored.parent_id).toBe(parent)
    expect(stored.content).toBe(name)
    const url = await link.getAttribute('href')
    expect(await (await page.request.get(url!)).text()).toBe(content)
  }
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  expect(await ok(await page.request.get('/api/nodes/' + parent + '/attachments'))).toEqual([])
})

test('折叠图片最多七张，悬停按窗口放大，点缩略图直接全屏', async ({ page }) => {
  await login(page.request)
  const root = await node(page.request, '多图笔记')
  for (let index = 1; index <= 8; index++) {
    const png = await page.evaluate((width) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = 900
      return canvas.toDataURL('image/png').split(',')[1]
    }, 1440 + index)
    await ok(await page.request.post('/api/nodes/' + root + '/attachments', {
      multipart: { file: { name: `图片${index}.png`, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') } },
    }))
  }
  const thumbnails = new Set<string>()
  const originals: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/thumbnail')) thumbnails.add(req.url())
    if (req.url().endsWith('/preview')) originals.push(req.url())
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#node/' + root)
  const summary = page.getByRole('button', { name: '图片（8 张）' })
  const compact = page.locator('.image-attachment-strip img')
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(compact).toHaveCount(7)
  await expect.poll(() => thumbnails.size).toBe(7)
  const boxes = await Promise.all((await compact.all()).map((image) => image.boundingBox()))
  boxes.forEach((box, index) => {
    expect(box!.width).toBeGreaterThan(0)
    expect(box!.width).toBeLessThanOrEqual(24)
    expect(box!.height).toBe(24)
    expect(box!.y).toBe(boxes[0]!.y)
    if (index > 0) expect(box!.x).toBeGreaterThan(boxes[index - 1]!.x)
  })
  const hover = page.locator('.image-attachment-hover')
  for (const image of [compact.first(), compact.last()]) {
    await image.hover()
    await expect(hover).toHaveAttribute('src', (await image.getAttribute('src'))! + '?large=true')
    await expect(hover).toBeVisible()
    const bounds = (await hover.boundingBox())!
    expect(bounds.width).toBeGreaterThan(24)
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
    expect(bounds.y).toBeGreaterThanOrEqual(0)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(844)
  }
  await page.getByRole('heading', { name: '多图笔记', exact: true }).hover()
  await expect(hover).toHaveCount(0)
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await page.setViewportSize({ width: 1280, height: 900 })
  await compact.first().hover()
  await expect(hover).toHaveCSS('width', '1264px')
  await expect(hover).toHaveCSS('height', '884px')
  await expect(hover).toHaveCSS('object-fit', 'contain')
  await expect(hover).toHaveJSProperty('naturalWidth', 1200)
  await expect(compact.first()).toHaveJSProperty('naturalWidth', 480)
  expect(originals).toHaveLength(0)
  const previewUrl = (await compact.last().getAttribute('src'))!.replace(/\/thumbnail$/, '/preview')
  await compact.last().click()
  const viewer = page.getByRole('dialog', { name: '图片预览' })
  await expect(viewer.locator('img')).toHaveAttribute('src', previewUrl)
  await expect(viewer.locator('img')).toBeVisible()
  await expect(hover).toHaveCount(0)
  await viewer.getByRole('button', { name: '下一张' }).click()
  await expect(viewer.locator('img')).not.toHaveAttribute('src', previewUrl)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await summary.click()
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: /^查看图片 / })).toHaveCount(8)
  await expect(hover).toHaveCount(0)
  await expect(compact).toHaveCount(0)
  await summary.click()
  await expect(compact).toHaveCount(7)
})

test('粘贴图片会保存为附件，可放大、切换、下载，且预览受笔记授权限制', async ({ page, request, browser }) => {
  const originals: string[] = []
  page.on('request', (req) => {
    if (/\/attachments\/[^/]+\/preview$/.test(req.url())) originals.push(req.url())
  })
  await login(request)
  await page.context().addCookies((await request.storageState()).cookies)
  const root = await node(request, '图片笔记')
  const other = await node(request, '其他笔记')
  await page.goto('/#node/' + root)

  async function pasteImage(name: string, width: number, height = 8, field = page.getByRole('textbox', { name: '编辑节点' })) {
    await field.evaluate(async (editor, image) => {
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((data) => resolve(data!)))
      const data = new DataTransfer()
      data.items.add(new File([blob], image.name, { type: 'image/png' }))
      editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, { name, width, height })
  }

  await pasteImage('剪贴板图片.png', 12)
  const image = page.getByRole('img', { name: '剪贴板图片.png' })
  const summary = page.getByRole('button', { name: /^图片（/ })
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(image).toHaveCount(0)
  await expect(page.locator('.image-attachment-strip img')).toHaveCount(1)
  const child = (await page.locator('.row[data-id]').filter({ has: summary }).getAttribute('data-id'))!
  const row = page.locator(`.row[data-id="${child}"]`)
  const next = await node(request, '下一条笔记', root)
  const nextRow = page.locator(`.row[data-id="${next}"]`)
  await page.reload()
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await summary.press('Enter')
  await expect(image).toHaveJSProperty('naturalWidth', 12)
  await page.getByRole('textbox', { name: '搜索笔记' }).focus()
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await expect(image).toHaveCount(0)
  await summary.click()
  await nextRow.locator('.preview').click()
  await expect(nextRow.getByRole('textbox', { name: '编辑节点' })).toBeFocused()
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await row.locator('.preview').click()
  const body = row.getByRole('textbox', { name: '编辑节点' })
  await body.fill('带图片的正文')
  await body.press('Shift+Enter')
  const note = row.getByRole('textbox', { name: '编辑备注' })
  await note.fill('图片说明')
  await pasteImage('第二张图片.png', 1440, 900, note)
  await note.press('Shift+Enter')
  await expect(row).toContainText('带图片的正文')
  const thumbnail = row.getByRole('img', { name: '第二张图片.png' })
  await expect(summary).toHaveText('图片（2 张）')
  expect(await ok(await request.get('/api/nodes/' + child))).toMatchObject({ content: '带图片的正文', note: '图片说明' })
  await summary.click()
  await expect(thumbnail).toHaveJSProperty('naturalWidth', 480)
  expect(originals).toHaveLength(0)
  const thumbnailUrl = await thumbnail.getAttribute('src')
  const thumbnailResponse = await request.get(thumbnailUrl!)
  expect(thumbnailResponse.headers()['content-type']).toBe('image/webp')
  const original = await request.get(thumbnailUrl!.replace(/\/thumbnail$/, '/preview'))
  expect((await thumbnailResponse.body()).length).toBeLessThan((await original.body()).length)
  expect((await request.get(thumbnailUrl!, {
    headers: { 'If-None-Match': thumbnailResponse.headers().etag },
  })).status()).toBe(304)
  await row.getByRole('button', { name: '图片选项 剪贴板图片.png' }).click()
  await expect(row.getByRole('button', { name: '全屏查看' })).toBeVisible()
  await expect(row.getByRole('link', { name: '下载原图' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row.getByRole('button', { name: '全屏查看' })).toBeHidden()
  await page.getByRole('button', { name: '查看图片 剪贴板图片.png' }).click()
  const viewer = page.getByRole('dialog', { name: '图片预览' })
  await expect(viewer.getByRole('img', { name: '剪贴板图片.png' })).toHaveCSS('width', '48px')
  expect(await viewer.boundingBox()).toMatchObject({ x: 0, y: 0, ...page.viewportSize() })
  await page.keyboard.press('ArrowRight')
  const enlarged = viewer.getByRole('img', { name: '第二张图片.png' })
  await expect(enlarged).toBeVisible()
  expect(originals).toHaveLength(2)
  const fit = (await enlarged.boundingBox())!.width
  await viewer.getByRole('button', { name: '放大图片' }).click()
  expect((await enlarged.boundingBox())!.width).toBeGreaterThan(fit)
  await viewer.getByRole('button', { name: '原始大小（100%）' }).click()
  await expect(enlarged).toHaveCSS('width', '1440px')
  const stage = viewer.locator('.image-viewer-stage')
  const { x, y, width, height } = (await stage.boundingBox())!
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width / 2 - 100, y + height / 2 - 100, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => stage.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await viewer.getByRole('button', { name: '图片选项 第二张图片.png' }).click()
  await expect(viewer.getByRole('link', { name: '查看原图' })).toHaveAttribute('href', /\/preview$/)
  const download = page.waitForEvent('download')
  await viewer.getByRole('link', { name: '下载原图' }).click()
  expect((await download).suggestedFilename()).toBe('第二张图片.png')
  await page.setViewportSize({ width: 390, height: 844 })
  await viewer.getByRole('button', { name: '适应屏幕' }).click()
  await expect.poll(async () => (await enlarged.boundingBox())!.width).toBeLessThan(390)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await row.getByRole('button', { name: '图片选项 第二张图片.png' }).click()
  await row.getByRole('button', { name: '全屏查看' }).click()
  await expect(enlarged).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  const [file] = await ok(await request.get('/api/nodes/' + child + '/attachments'))
  const path = '/attachments/' + file.id + '/preview'
  const read = await share(request, child)
  const unrelated = await share(request, other)
  const visitor = await browser.newPage()
  try {
    expect((await visitor.request.get('/api' + path)).status()).toBe(401)
    expect((await visitor.request.get(unrelated.url + path)).status()).toBe(403)
    expect((await visitor.request.get(unrelated.url + path.replace('/preview', '/thumbnail'))).status()).toBe(403)
    expect((await visitor.request.get(unrelated.url + path.replace('/preview', '/thumbnail?large=true'))).status()).toBe(403)
    const response = await visitor.request.get(read.url + path)
    expect(response.headers()['content-disposition']).toContain('inline;')
    expect(response.headers()['content-type']).toBe('image/png')
    expect(response.headers()['x-content-type-options']).toBe('nosniff')
    await visitor.goto('/share/' + read.token)
    await visitor.getByRole('button', { name: '图片（2 张）' }).click()
    await expect(visitor.getByRole('img', { name: '剪贴板图片.png' })).toHaveJSProperty('naturalWidth', 12)
    await visitor.getByRole('button', { name: '查看图片 剪贴板图片.png' }).click()
    const shareViewer = visitor.getByRole('dialog', { name: '图片预览' })
    await expect(shareViewer.getByRole('img', { name: '剪贴板图片.png' })).toBeVisible()
    await shareViewer.getByRole('button', { name: '图片选项 剪贴板图片.png' }).click()
    await expect(shareViewer.getByRole('link', { name: '下载原图' })).toHaveAttribute('href', read.url + '/attachments/' + file.id)
    await expect(shareViewer.getByRole('button', { name: '删除图片' })).toHaveCount(0)
  } finally {
    await visitor.close()
  }
  await row.getByRole('button', { name: '图片选项 剪贴板图片.png' }).click()
  const confirmations: string[] = []
  page.on('dialog', async (dialog) => {
    confirmations.push(dialog.message())
    await dialog.dismiss()
  })
  await row.getByRole('button', { name: '删除图片' }).click()
  await expect(summary).toHaveText('图片（1 张）')
  await expect(image).toHaveCount(0)
  expect((await request.get('/api' + path)).status()).toBe(404)
  await page.locator('.delete-notice').getByRole('button', { name: '撤销', exact: true }).click()
  await expect(summary).toHaveText('图片（2 张）')
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  await summary.click()
  await expect(image).toBeVisible()
  expect((await request.get('/api' + path)).status()).toBe(200)
  await row.getByRole('button', { name: '查看图片 第二张图片.png' }).click()
  await page.keyboard.press('Backspace')
  await expect(viewer).toHaveCount(0)
  await expect(thumbnail).toHaveCount(0)
  expect(await ok(await request.get('/api/nodes/' + child + '/attachments'))).toHaveLength(1)
  await page.keyboard.press('Control+z')
  await expect(summary).toHaveText('图片（2 张）')
  await page.keyboard.press('Control+Shift+z')
  await expect(summary).toHaveText('图片（1 张）')
  expect(confirmations).toEqual([])
  await expect(row).toContainText('带图片的正文')
})

test('图片空行退格删除时，附件跟随原笔记进入回收站', async ({ page, request }) => {
  await login(request)
  await page.context().addCookies((await request.storageState()).cookies)
  const root = await node(request, '图片删除测试')
  const previous = await node(request, '上一条笔记', root)
  const child = await node(request, '', root)
  await page.goto('/#node/' + root)
  const row = page.locator(`.row[data-id="${child}"]`)
  await row.locator('.preview').click()
  const editor = page.getByRole('textbox', { name: '编辑节点' })
  await editor.evaluate(async (element) => {
    const canvas = document.createElement('canvas')
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((data) => resolve(data!)))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([blob], '待删除.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  const summary = row.getByRole('button', { name: '图片（1 张）' })
  await expect(summary).toHaveAttribute('aria-expanded', 'false')
  const [file] = await ok(await request.get('/api/nodes/' + child + '/attachments'))
  expect((await request.post('/api/nodes/' + child + '/merge', { data: { previous_id: previous } })).status()).toBe(400)
  await editor.press('Backspace')
  await expect(row).toHaveCount(0)
  expect(await ok(await request.get('/api/nodes/' + previous + '/attachments'))).toEqual([])
  expect((await request.get('/api/attachments/' + file.id)).status()).toBe(404)
  await page.keyboard.press('Control+z')
  await summary.click()
  await expect(row.getByRole('img', { name: '待删除.png' })).toBeVisible()
})

test('Alt+L 复制短只读链接，重复复制复用分享，并兼容旧路径', async ({ page, request, browser }) => {
  await login(request)
  await page.context().addCookies((await request.storageState()).cookies)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const root = await node(request, '快捷分享的笔记')
  await node(request, '可以访问的子项', root)
  await node(request, '未分享旁支')
  await page.goto('/#node/' + root)
  await expect(page.getByRole('heading', { name: '快捷分享的笔记' })).toBeVisible()
  await page.keyboard.press('Alt+l')
  await expect(page.getByText('已复制只读分享链接')).toBeVisible()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  const path = new URL(url).pathname
  expect(path).toMatch(/^\/s\/[A-Za-z0-9_-]{32}$/)
  await page.evaluate(() => navigator.clipboard.writeText(''))
  await page.keyboard.press('Alt+l')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(url)
  expect((await ok(await request.get('/api/shares'))).filter((link: { root_node_id: string }) => link.root_node_id === root)).toHaveLength(1)
  const visitor = await browser.newPage()
  try {
    for (const link of [url, url.replace('/s/', '/share/')]) {
      await visitor.goto(link)
      await expect(visitor.getByText('可以访问的子项')).toBeVisible()
      await expect(visitor.getByText('未分享旁支')).toHaveCount(0)
      await expect(visitor.getByText('只读', { exact: true })).toBeVisible()
    }
    expect((await visitor.request.post('/api/shares/quick', { data: { root_node_id: root } })).status()).toBe(401)
  } finally {
    await visitor.close()
  }
})

test('快捷分享沿用现有的密码、登录要求和有效期', async ({ request, browser }) => {
  await login(request)
  const root = await node(request, '受保护的快捷分享')
  const expires_at = Math.floor(Date.now() / 1000) + 600
  const edit = await share(request, root, { permission: 'edit', password: 'private-share', require_login: true, expires_at })
  async function quick() {
    return ok(await request.post('/api/shares/quick', { data: { root_node_id: root } }))
  }
  const [first, second] = await Promise.all([quick(), quick()])
  expect(first).toEqual(second)
  expect(first).toMatchObject({ permission: 'read', require_login: true, protected: true, expires_at })
  expect(first.token).not.toBe(edit.token)
  const visitor = await browser.newPage()
  try {
    expect((await visitor.request.get('/api/share/' + first.token + '/nodes')).status()).toBe(401)
  } finally {
    await visitor.close()
  }
})

test('分享直接打开子树，匿名权限切换保留同一链接，附件下载及撤销', async ({ page, request, browser }, info) => {
  await login(request)
  await page.context().addCookies((await request.storageState()).cookies)
  const parent = await node(request, '上级私人笔记')
  const id = await node(request, '本周工作计划', parent)
  await node(request, '旁支私人笔记', parent)
  await page.goto('/')
  await page.locator('[data-id="' + parent + '"]').getByLabel('进入节点').click()
  const row = page.locator('[data-id="' + id + '"]')
  await row.getByLabel('节点命令').click()
  await page.getByRole('option', { name: '节点附件', exact: true }).click()
  const modal = page.getByRole('dialog')
  await modal.locator('input[type=file]').setInputFiles(attachment(pdf).file)
  await expect(modal.getByText('项目.pdf')).toBeVisible()
  await modal.getByLabel('关闭').click()
  await row.getByLabel('节点命令').click()
  await page.getByRole('option', { name: '分享节点', exact: true }).click()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await modal.getByRole('button', { name: '复制笔记内容' }).click()
  await expect(modal.getByText('内容已复制')).toBeVisible()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toContain('本周工作计划')
  expect(copied).not.toContain('上级私人笔记')
  expect(copied).not.toContain('旁支私人笔记')
  await modal.getByText('创建链接').click()
  await expect(modal.getByLabel('分享链接')).toBeVisible()
  const url = await modal.getByLabel('分享链接').inputValue()
  await expect(modal.getByRole('link', { name: '用邮件发送链接' })).toHaveAttribute(
    'href',
    expect.stringContaining(encodeURIComponent(url)),
  )
  await page.screenshot({ path: info.outputPath('share.png') })
  const visitor = await browser.newPage({ viewport: { width: 390, height: 820 } })
  await visitor.goto(url)
  await expect(visitor.getByRole('heading', { name: '本周工作计划', exact: true })).toBeVisible()
  await expect(visitor.getByText('上级私人笔记', { exact: true })).toHaveCount(0)
  await expect(visitor.getByText('旁支私人笔记', { exact: true })).toHaveCount(0)
  await expect(visitor.getByText('只读', { exact: true })).toBeVisible()
  await visitor.getByLabel('视图选项').click()
  await visitor.getByRole('button', { name: '节点附件', exact: true }).click()
  const downloading = visitor.waitForEvent('download')
  await visitor.getByLabel('下载 项目.pdf').click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('项目.pdf')
  expect(await download.failure()).toBeNull()
  await visitor.getByLabel('关闭').click()
  await expect(visitor.getByLabel('编辑节点')).toHaveCount(0)
  const permission = modal.getByLabel('链接访问权限')
  await permission.selectOption('edit')
  await expect(visitor.getByText('可编辑', { exact: true })).toBeVisible()
  await expect(modal.getByLabel('分享链接')).toHaveValue(url)
  const editor = visitor.getByRole('textbox', { name: '编辑节点' })
  await editor.click()
  await editor.fill('来宾添加的工作项')
  await editor.press('Escape')
  await expect(visitor.getByRole('treeitem')).toContainText('来宾添加的工作项')
  await expect
    .poll(async () => (await ok(await request.get('/api/nodes', { params: { root_id: id } }))).length)
    .toBe(2)
  await visitor.screenshot({ path: info.outputPath('guest-mobile.png') })
  await permission.selectOption('read')
  await expect(visitor.getByText('只读', { exact: true })).toBeVisible()
  await expect(visitor.getByRole('treeitem')).toHaveCount(1)
  await expect(visitor.getByRole('treeitem')).toContainText('来宾添加的工作项')
  await visitor.getByText('来宾添加的工作项', { exact: true }).click()
  await expect(visitor.getByLabel('编辑节点')).toHaveCount(0)
  const shareToken = new URL(url).pathname.split('/').at(-1)
  const readOnly = await visitor.request.patch('/api/share/' + shareToken + '/nodes/' + id, {
    data: { content: '不可保存' },
  })
  expect(readOnly.status()).toBe(403)
  await visitor.getByLabel('视图选项').click()
  await visitor.getByRole('button', { name: '导出当前笔记', exact: true }).click()
  const exporter = visitor.getByRole('dialog', { name: '导出笔记' })
  await exporter.getByRole('button', { name: '纯文本', exact: true }).click()
  const exportedOutline = await exporter.getByLabel('导出预览').inputValue()
  expect(exportedOutline).toContain('本周工作计划')
  expect(exportedOutline).toContain('来宾添加的工作项')
  expect(exportedOutline).not.toContain('旁支私人笔记')
  await exporter.getByRole('button', { name: '关闭', exact: true }).click()
  await modal.getByLabel('关闭').click()
  await page.getByLabel('设置与工具').click()
  await page.getByText('我的分享').click()
  const link = modal.locator('.link-item').filter({ hasText: '本周工作计划' })
  page.once('dialog', (dialog) => dialog.accept())
  await link.getByText('撤销').click()
  await expect(link).toHaveCount(0)
  await visitor.reload()
  await expect(visitor.getByText('无法访问分享')).toBeVisible()
  await visitor.close()
})
