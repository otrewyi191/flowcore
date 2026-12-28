import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test.beforeEach(async ({ request, context }) => {
  const admin = { username: 'owner', password: 'flowcore-tests-only' }
  const user = { username: 'p2-' + randomUUID().slice(0, 12), password: 'collaboration-test' }
  expect((await request.post('/api/auth/login', { data: admin })).ok()).toBeTruthy()
  expect((await request.post('/api/admin/users', { data: user })).ok()).toBeTruthy()
  expect((await request.post('/api/auth/login', { data: user })).ok()).toBeTruthy()
  await context.addCookies((await request.storageState()).cookies)
})

async function add(api: APIRequestContext, content: string, parent_id?: string) {
  const res = await api.post('/api/nodes', { data: { content, parent_id } })
  expect(res.ok()).toBeTruthy()
  return (await res.json()).focus as string
}
const row = (page: Page, id: string) => page.locator('[data-id="' + id + '"]:not([data-mirror])')
const editor = (page: Page) => page.getByLabel('编辑节点')
const online = (page: Page) => expect(page.getByTitle('实时协同已连接')).toBeVisible()

test('两个独立会话协同编辑同一节点、同步备注、搜索与撤销分享', async ({ page, request, browser }) => {
  const root = await add(request, '团队项目')
  const child = await add(request, '中文😀', root)
  const share = await (
    await request.post('/api/shares', { data: { root_node_id: root, permission: 'edit' } })
  ).json()
  const guest = await browser.newPage()
  try {
    const ack = new Set<Page>()
    for (const p of [page, guest]) {
      p.on('websocket', (ws) =>
        ws.on('framereceived', ({ payload }) => {
          if (JSON.parse(payload.toString()).type === 'ack') ack.add(p)
        }),
      )
    }
    await page.goto('/')
    await guest.goto(new URL('/share/' + share.token, page.url()).href)
    for (const p of [page, guest]) {
      await online(p)
      await row(p, child).locator('.preview').click()
      await editor(p).press(p === page ? 'Home' : 'End')
    }
    await Promise.all([page.keyboard.insertText('同步'), guest.keyboard.insertText('协作')])
    for (const p of [page, guest]) await expect(editor(p)).toHaveText('同步中文😀协作')
    await expect.poll(() => ack.size).toBe(2)
    await editor(guest).press('Shift+Enter')
    await guest.getByLabel('编辑备注').fill('中国团队协作')
    await expect(row(page, child)).toContainText('中国团队协作')
    await page.getByLabel('搜索笔记').fill('团队协作')
    await expect(page.getByRole('treeitem')).toHaveCount(1)
    await expect(row(page, child)).toContainText('同步中文😀协作')
    await page.reload()
    await expect(row(page, child)).toContainText('同步中文😀协作')
    expect((await request.delete('/api/shares/' + share.id)).ok()).toBeTruthy()
    await expect(guest.getByText('无法访问分享')).toBeVisible({ timeout: 8000 })
  } finally {
    await guest.close()
  }
})

test('镜像编辑、共享边界、跨镜像环路和移除', async ({ page, request }) => {
  const a = await add(request, '原始任务')
  const b = await add(request, '汇总清单')
  const c = await add(request, '第三组')
  await page.goto('/')
  await row(page, a).hover()
  await row(page, a).getByLabel('节点命令').click()
  await page.getByRole('option', { name: '镜像到', exact: true }).click()
  await page.getByPlaceholder('搜索目标位置').fill('汇总')
  await page.locator('.locations button').first().click()
  const ref = page.locator('[data-mirror]')
  await expect(ref).toContainText('原始任务')
  await expect(page.locator('.row .bullet .mirror-mark')).toHaveCount(2)
  for (const item of [row(page, a), ref]) {
    await expect(item.locator('.bullet .mirror-mark')).toHaveCSS('border-radius', '0px')
    await expect(item.locator('.bullet .mirror-mark')).toHaveCSS('transform', /matrix/)
    await expect(item.locator('.body ~ *')).toHaveCount(0)
  }
  await expect(row(page, b).locator('.bullet span')).toHaveCSS('border-radius', '50%')
  await ref.locator('.preview').click()
  await editor(page).fill('改写任务')
  await expect(row(page, a)).toContainText('改写任务')
  const link = (parent_id: string, target_node_id: string) =>
    request.post('/api/mirrors', { data: { parent_id, target_node_id } })
  expect((await link(a, c)).ok()).toBeTruthy()
  expect((await link(c, b)).status()).toBe(400)
  const share = await (
    await request.post('/api/shares', { data: { root_node_id: b, permission: 'edit' } })
  ).json()
  const base = '/api/share/' + share.token
  expect((await (await request.get(base + '/snapshot')).json()).mirrors).toEqual([])
  expect(
    (await request.post(base + '/nodes/' + a + '/sync', { data: { update: 'AAA=' } })).status(),
  ).toBe(403)
  const task = page.locator('[data-mirror][data-id="' + a + '"]')
  await task.hover()
  await task.getByLabel('节点命令').click()
  await page.getByRole('option', { name: '移除镜像', exact: true }).click()
  await expect(task).toHaveCount(0)
  await expect(row(page, a).locator('.mirror-mark')).toHaveCount(0)
  await expect(row(page, a)).toContainText('改写任务')
})

test('看板双向切换、拖动卡片、添加卡片与移动端布局', async ({ page, request }, info) => {
  const root = await add(request, '迭代计划')
  const a = await add(request, '待安排', root)
  const b = await add(request, '进行中', root)
  const delivered = await add(request, '已交付', root)
  const card = await add(request, '测试新版本 #内测', a)
  await add(request, '梳理本周需求', a)
  await add(request, '整理交付文档', b)
  await page.goto('/')
  await row(page, root).getByLabel('进入节点').click()
  await page.getByLabel('视图选项').click()
  await page.getByRole('button', { name: '看板视图' }).click()
  const to = page.locator('[data-column="' + b + '"]')
  const task = page.locator('[data-card="' + card + '"]')
  await task.getByLabel('拖动卡片').dragTo(to.locator('.column-title'))
  await expect(to).toContainText('测试新版本')
  await to.getByText('添加卡片').click()
  await editor(page).fill('收集反馈')
  await editor(page).press('Escape')
  await expect(page.getByRole('status')).toHaveText('已保存到本地')
  await expect(to).toContainText('收集反馈')
  await page.screenshot({ path: info.outputPath('board.png') })
  await page.reload()
  await expect(page.locator('h1')).toHaveText('迭代计划')
  await expect(to).toContainText('测试新版本')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('视图选项').click()
  await expect(page.getByRole('button', { name: '大纲视图' })).toBeVisible()
  await page.getByLabel('视图选项').click()
  await expect(page.getByLabel('收起导航')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('board-mobile.png') })
  await task.getByLabel('拖动卡片').click()
  await page.getByLabel('移动到其他列').selectOption(delivered)
  await expect(page.locator('[data-column="' + delivered + '"]')).toContainText('测试新版本')
  await page.getByLabel('视图选项').click()
  await page.getByRole('button', { name: '大纲视图' }).click()
  await expect(row(page, card)).toBeVisible()
  expect((await (await request.get('/api/nodes/' + card)).json()).parent_id).toBe(delivered)
})

test('断线时保留正文修改，恢复连接后合并远端修改', async ({ page, request }) => {
  const id = await add(request, '计划')
  let interrupted = true
  let retries = 0
  await page.routeWebSocket('**/api/ws', (socket) => {
    if (interrupted) void socket.close()
    else socket.connectToServer()
  })
  await page.route('**/nodes/*/sync', (route) => {
    retries++
    return interrupted ? route.abort() : route.continue()
  })
  await page.goto('/')
  await row(page, id).locator('.preview').click()
  await editor(page).press('End')
  await page.keyboard.insertText('清单')
  await expect.poll(() => retries).toBeGreaterThan(0)
  expect((await request.patch('/api/nodes/' + id, { data: { content: '工作计划' } })).ok()).toBeTruthy()
  interrupted = false
  await online(page)
  await expect(editor(page)).toHaveText('工作计划清单')
  await expect(page.getByRole('status')).toHaveText('已保存到本地')
  await page.reload()
  await expect(row(page, id)).toContainText('工作计划清单')
})

test('只读分享仅接收子树内的更新，禁止写入协同通道', async ({ request, page, browser }) => {
  const root = await add(request, '只读范围')
  const child = await add(request, '公开状态', root)
  const outside = await add(request, '私人任务')
  const share = await (
    await request.post('/api/shares', { data: { root_node_id: root, permission: 'read' } })
  ).json()
  await page.goto('/')
  const viewer = await browser.newPage()
  try {
    const received: string[] = []
    viewer.on('websocket', (ws) =>
      ws.on('framereceived', ({ payload }) => {
        const frame = JSON.parse(payload.toString())
        if (frame.type === 'node') received.push(frame.node.id)
      }),
    )
    await viewer.goto(new URL('/share/' + share.token, page.url()).href)
    await online(viewer)
    const denied = await viewer.evaluate(
      ({ token, id }) =>
        new Promise<string>((resolve, reject) => {
          const socket = new WebSocket('ws://' + location.host + '/api/share/' + token + '/ws')
          socket.onerror = () => reject(new Error('无法建立测试连接'))
          socket.onmessage = (e) => {
            const frame = JSON.parse(e.data)
            if (frame.type === 'ready') socket.send(JSON.stringify({ seq: 1, id, update: 'AAA=' }))
            if (frame.seq === 1) {
              resolve(frame.type)
              socket.close()
            }
          }
        }),
      { token: share.token, id: child },
    )
    expect(denied).toBe('error')
    expect(
      (await request.patch('/api/nodes/' + outside, { data: { content: '私人任务修改' } })).ok(),
    ).toBeTruthy()
    expect(
      (await request.patch('/api/nodes/' + child, { data: { content: '公开任务修改' } })).ok(),
    ).toBeTruthy()
    await expect(row(viewer, child)).toContainText('公开任务修改')
    expect(received).toContain(child)
    expect(received).not.toContain(outside)
    await viewer.getByLabel('视图选项').click()
    await viewer.getByRole('button', { name: '看板视图' }).click()
    await expect(viewer.locator('[data-column]')).toHaveCount(1)
    await expect(viewer.getByText('添加列')).toHaveCount(0)
    expect((await (await request.get('/api/nodes/' + root)).json()).layout).toBe('list')
  } finally {
    await viewer.close()
  }
})

const command = (page: Page, title: string) => page.getByRole('option', { name: title, exact: true })
const option = (page: Page) => page.getByRole('option', { selected: true })
const refs = (page: Page) => page.locator('[data-mirror]')

test('行内命令、中文输入法、保留路径与命令临时文字隔离', async ({ page, request }, info) => {
  const a = await add(request, '工作项')
  const b = await add(request, '季度计划')
  await page.goto('/')
  await row(page, a).locator('.preview').click()
  await editor(page).press('Home')
  await editor(page).dispatchEvent('keydown', { key: '/', keyCode: 229, isComposing: true })
  await expect(page.getByRole('combobox')).toHaveCount(0)
  const sync: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/sync')) sync.push(r.url())
  })
  page.on('websocket', (ws) => ws.on('framesent', (e) => sync.push(String(e.payload))))
  await page.keyboard.type('/mi')
  await expect(option(page)).toHaveAttribute('aria-label', '镜像到')
  await page.screenshot({ path: info.outputPath('commands.png') })
  await page.keyboard.press('ArrowDown')
  await expect(option(page)).toHaveAttribute('aria-label', '在此插入镜像')
  await page.keyboard.press('ArrowUp')
  await page
    .getByRole('combobox')
    .dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true })
  await expect(page.getByPlaceholder('搜索命令')).toBeVisible()
  await page.keyboard.press('Tab')
  await page.getByPlaceholder('搜索目标位置').fill('季度')
  await page.keyboard.press('Enter')
  await expect(refs(page)).toHaveCount(1)
  await expect(row(page, b)).toHaveAttribute('aria-expanded', 'true')
  await row(page, a).locator('.preview').click()
  await editor(page).press('Home')
  await page.keyboard.type('\\')
  await page.keyboard.insertText('镜像')
  await expect(command(page, '镜像到')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor(page)).toBeFocused()
  await expect(editor(page)).toHaveText('工作项')
  expect(sync).toEqual([])
  const original = await (await request.get('/api/nodes/' + a)).json()
  expect(original.content).toBe('工作项')
  expect(original.y_state).toBeUndefined()
  await editor(page).press('End')
  await page.keyboard.type(' 1/2 C:\\temp https://example.test /usr/bin (A)')
  await editor(page).press('Escape')
  await expect(page.getByRole('status')).toHaveText('已保存到本地')
  expect((await (await request.get('/api/nodes/' + a)).json()).content).toBe(
    '工作项 1/2 C:\\temp https://example.test /usr/bin (A)',
  )
})

test('协作更新保留尚未确定是正文还是命令的起始括号', async ({ page, request }) => {
  const id = await add(request, '工作项')
  await page.goto('/')
  await online(page)
  await row(page, id).locator('.preview').click()
  await editor(page).press('End')
  await page.keyboard.type('(')
  await expect(editor(page)).toHaveText('工作项(')
  const url = '/api/nodes/' + id
  expect((await (await request.get(url)).json()).content).toBe('工作项')
  expect((await request.patch(url, { data: { content: '新工作项' } })).ok()).toBeTruthy()
  await expect(editor(page)).toHaveText('新工作项(')
  await page.keyboard.type('A)')
  await editor(page).press('Escape')
  await expect.poll(async () => (await (await request.get(url)).json()).content).toBe('新工作项(A)')

  await row(page, id).locator('.preview').click()
  await editor(page).press('End')
  await page.keyboard.type('[')
  expect((await request.patch(url, { data: { content: '修改工作项(A)' } })).ok()).toBeTruthy()
  await expect(editor(page)).toHaveText('修改工作项(A)[')
  await page.keyboard.type('[')
  await expect(page.getByRole('combobox')).toBeVisible()
  expect((await (await request.get(url)).json()).content).toBe('修改工作项(A)')
})

test('双括号替换空行、位置跳转、解除后子树与附件独立', async ({ page, request }) => {
  const source = await add(request, '原始项目')
  const child = await add(request, '任务清单', source)
  const folder = await add(request, '目标项目')
  const blank = await add(request, '', folder)
  const pdf = Buffer.from('%PDF-1.4\n% test\n%%EOF')
  await request.patch('/api/nodes/' + child, { data: { note: '备注内容', is_completed: true } })
  const original = await (
    await request.post('/api/nodes/' + child + '/attachments', {
      multipart: { file: { name: '测试.pdf', mimeType: 'application/pdf', buffer: pdf } },
    })
  ).json()
  await page.goto('/')
  await row(page, blank).locator('.preview').click()
  await page.keyboard.type('((')
  await page.getByPlaceholder('搜索原节点').fill('原始')
  await page.keyboard.press('Enter')
  await expect(refs(page)).toHaveCount(1)
  await expect(row(page, blank)).toHaveCount(0)
  await row(page, source).getByLabel('节点命令').click()
  await command(page, '查看镜像').click()
  await expect(page.getByRole('option')).toHaveCount(2)
  await page.getByRole('option', { name: /目标项目/ }).click()
  await expect(page.locator('h1')).toHaveText('目标项目')
  await expect(refs(page)).toHaveAttribute('data-highlight', 'true')
  await refs(page).getByLabel('展开').click()
  await expect(page.locator('.row').last()).toContainText('备注内容')
  await refs(page).getByLabel('节点命令').click()
  page.once('dialog', (d) => d.accept())
  await command(page, '解除镜像').click()
  await expect(refs(page)).toHaveCount(0)
  const snap = await (await request.get('/api/snapshot')).json()
  const copy = snap.nodes.find((n: { parent_id: string }) => n.parent_id === folder)
  expect(copy.id).not.toBe(source)
  const sub = snap.nodes.find((n: { parent_id: string }) => n.parent_id === copy.id)
  expect(sub).toMatchObject({ note: '备注内容', is_completed: true, attachment_count: 1 })
  const [file] = await (await request.get('/api/nodes/' + sub.id + '/attachments')).json()
  expect(file.id).not.toBe(original.id)
  expect((await request.delete('/api/attachments/' + file.id)).ok()).toBeTruthy()
  expect(await (await request.get('/api/attachments/' + original.id)).body()).toEqual(pdf)
  await row(page, copy.id).locator('.preview').click()
  await editor(page).fill('独立项目')
  await editor(page).press('Escape')
  await expect(page.getByRole('status')).toHaveText('已保存到本地')
  expect((await (await request.get('/api/nodes/' + source)).json()).content).toBe('原始项目')
  expect((await (await request.get('/api/nodes/' + copy.id)).json()).content).toBe('独立项目')
})

test('镜像剪贴板与 Shift 拖动，菜单移除只作用于一个位置', async ({ page, request }) => {
  const a = await add(request, '待复制')
  const b = await add(request, '粘贴目标')
  const c = await add(request, '拖动目标')
  await page.goto('/')
  await row(page, a).locator('.preview').click()
  await editor(page).press('Home')
  await page.keyboard.type('/mirror')
  await expect(option(page)).toHaveAttribute('aria-label', '复制镜像')
  await page.keyboard.press('Enter')
  await row(page, b).locator('.preview').click()
  await page.keyboard.press('Control+v')
  await expect(refs(page)).toHaveCount(1)
  await page.keyboard.down('Shift')
  await row(page, a).getByLabel('拖动排序').dragTo(row(page, c))
  await page.keyboard.up('Shift')
  await expect(refs(page)).toHaveCount(2)
  await refs(page).last().getByLabel('节点命令').click()
  await command(page, '移除镜像').click()
  await expect(refs(page)).toHaveCount(1)
  await expect(row(page, a)).toContainText('待复制')
  expect((await (await request.get('/api/nodes/' + a)).json()).parent_id).toBeNull()
})

test('移动端滑动、菜单粘贴、看板镜像与触摸操作', async ({ page, request }, info) => {
  const a = await add(request, '源节点')
  const b = await add(request, '目标节点')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const preview = row(page, a).locator('.preview')
  async function swipe(start: number, end: number) {
    await preview.dispatchEvent('touchstart', {
      touches: [{ identifier: 1, clientX: start, clientY: 250 }],
    })
    await preview.dispatchEvent('touchend', {
      changedTouches: [{ identifier: 1, clientX: end, clientY: 248 }],
    })
  }
  await swipe(50, 240)
  await expect(row(page, a)).toHaveClass(/done/)
  await expect(preview).toHaveCSS('text-decoration-line', 'line-through')
  await swipe(180, 50)
  await row(page, a).getByRole('button', { name: '更多操作' }).click()
  await expect(command(page, '复制镜像')).toBeVisible()
  await page.screenshot({ path: info.outputPath('mobile-commands.png') })
  await command(page, '复制镜像').click()
  await row(page, b).getByLabel('节点命令').click()
  await command(page, '粘贴镜像').click()
  await expect(refs(page)).toHaveCount(1)
  await page.getByLabel('视图选项').click()
  await page.getByLabel('看板视图').click()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.locator('[data-column]')).toHaveCount(3)
  await page.locator('[data-column]').last().getByLabel('节点命令').click()
  await command(page, '移除镜像').click()
  await expect(page.locator('[data-column]')).toHaveCount(2)
  await page.keyboard.down('Shift')
  await page
    .locator('[data-column]')
    .first()
    .getByLabel('拖动列')
    .dragTo(page.locator('[data-column]').last().locator('.column-title'))
  await page.keyboard.up('Shift')
  await expect(page.locator('[data-column]')).toHaveCount(3)
  await page.locator('[data-column]').first().locator('.board-title').click()
  await editor(page).press('Home')
  await page.keyboard.type('/view')
  await page.keyboard.press('Enter')
  await expect(page.getByPlaceholder('搜索位置')).toBeVisible()
  await expect(page.getByRole('option')).toHaveCount(2)
})

test('手机右滑完成当前行，左滑显示快捷操作，上传照片后可展开预览', async ({ browser, request }, info) => {
  const visitor = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    await visitor.addCookies((await request.storageState()).cookies)
    const page = await visitor.newPage()
    await page.clock.setFixedTime(new Date(2026, 11, 23, 12))
    const today = '2026-12-23'
    const nextSunday = '2026-12-27'
    const journal = await request.post('/api/calendar/' + today)
    expect(journal.ok()).toBeTruthy()
    const root = (await journal.json()).focus
    const item = await add(request, '准备录音', root)
    const child = await add(request, '检查录音设备', item)
    expect((await request.patch('/api/nodes/' + item, { data: { note: '保留备注' } })).ok()).toBeTruthy()
    await page.goto(new URL('/#calendar/today', journal.url()).href)
    await expect(row(page, item)).toBeVisible()
    const cdp = await visitor.newCDPSession(page)
    async function dragRow(direction: -1 | 1, distance: number) {
      const bounds = (await row(page, item).locator('.preview').boundingBox())!
      const x = bounds.x + bounds.width * (direction < 0 ? 0.7 : 0.25)
      const y = bounds.y + bounds.height / 2
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (const progress of [0.2, 0.4, 0.7, 1]) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + direction * distance * progress, y }],
        })
      }
    }
    async function openSwipe() {
      const actions = row(page, item).getByRole('group', { name: '笔记快捷操作' })
      if (!(await actions.isVisible())) {
        await dragRow(-1, 130)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      await expect(actions).toBeVisible()
      await expect(actions.getByRole('button').first()).toHaveAccessibleName('移到明天')
      await expect(actions.getByRole('button').nth(1)).toHaveAccessibleName('移到下周')
      return actions
    }
    async function tap(button: ReturnType<Page['getByRole']>) {
      const bounds = (await button.boundingBox())!
      const x = bounds.x + bounds.width / 2
      const y = bounds.y + bounds.height / 2
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const original = row(page, item)
    await dragRow(1, 35)
    await expect(original.locator('.swipe-complete')).toBeVisible()
    await expect(original).not.toHaveAttribute('data-completion-ready')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(original).not.toHaveClass(/done/)
    for (const completed of [true, false]) {
      await dragRow(1, 130)
      await expect(original).toHaveAttribute('data-completion-ready', '')
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      if (completed) await expect(original).toHaveClass(/done/)
      else await expect(original).not.toHaveClass(/done/)
      await expect(original.locator('.swipe-complete')).toBeHidden()
      await expect(row(page, child)).not.toHaveClass(/done/)
    }
    const nextRowTop = (await row(page, child).boundingBox())!.y
    const rowTop = (await original.boundingBox())!.y
    const toolbar = await openSwipe()
    expect((await toolbar.boundingBox())!.y).toBeCloseTo(rowTop)
    expect((await row(page, child).boundingBox())!.y).toBeCloseTo(nextRowTop)
    await page.screenshot({ path: info.outputPath('swipe-actions.png') })
    for (const [move, action] of [['移到明天', '撤销'], ['移到下周', '撤销'], ['移到下周', '查看']]) {
      await tap((await openSwipe()).getByRole('button', { name: move, exact: true }))
      await expect(row(page, item)).toHaveCount(0)
      await expect(page.locator('h1 time')).toHaveAttribute('datetime', today)
      const notice = page.locator('.command-notice')
      await expect(notice).toContainText('已' + move)
      await tap(notice.getByRole('button', { name: action, exact: true }))
      await expect(row(page, child)).toBeVisible()
      await expect(page.locator('h1 time')).toHaveAttribute('datetime', action === '查看' ? nextSunday : today)
    }
    const moved = await (await request.get('/api/nodes/' + item)).json()
    const following = await add(request, '后面的笔记', moved.parent_id)
    await expect(row(page, following)).toBeVisible()
    const actions = await openSwipe()
    const remove = actions.getByRole('button').nth(2)
    await expect(remove).toHaveAccessibleName('删除节点')
    const copy = actions.getByRole('button').nth(3)
    await expect(copy).toHaveAccessibleName('复制笔记')
    await tap(copy)
    const siblings = page.locator('.row[aria-level="1"]')
    await expect(siblings).toHaveCount(3)
    await expect(siblings.nth(0)).toHaveAttribute('data-id', item)
    await expect(siblings.nth(1)).toContainText('准备录音')
    await expect(siblings.nth(1)).toContainText('保留备注')
    await expect(siblings.nth(2)).toHaveAttribute('data-id', following)
    await expect(page.getByText('检查录音设备', { exact: true })).toHaveCount(2)
    await expect(actions).toBeVisible()
    const copiedId = await siblings.nth(1).getAttribute('data-id')
    await siblings.nth(1).locator('.preview').click()
    await editor(page).fill('只修改副本')
    await editor(page).press('Escape')
    await expect.poll(async () => (await (await request.get('/api/nodes/' + copiedId)).json()).content)
      .toBe('只修改副本')
    await expect(row(page, item)).toContainText('准备录音')
    await tap((await openSwipe()).getByRole('button').nth(4))
    const more = page.getByRole('dialog', { name: '节点命令' })
    for (const name of ['转换为', '移到指定日期', '拍照', '上传文件', '复制镜像', '导出节点']) {
      await expect(more.getByRole('option', { name, exact: true })).toBeAttached()
    }
    await expect(more.getByText('创建时间', { exact: true })).toBeVisible()
    const camera = more.getByLabel('拍照上传')
    await expect(camera).toHaveAttribute('capture', 'environment')
    await camera.setInputFiles({
      name: '测试照片.png',
      mimeType: 'image/png',
      buffer: Buffer.from(await page.evaluate(() =>
        document.createElement('canvas').toDataURL('image/png').split(',')[1]), 'base64'),
    })
    const files = page.getByRole('dialog', { name: '节点附件' })
    await expect(files.getByText('测试照片.png')).toBeVisible()
    await files.getByRole('button', { name: '关闭' }).click()
    const photos = original.getByRole('button', { name: '图片（1 张）' })
    await expect(photos).toHaveAttribute('aria-expanded', 'false')
    await tap(photos)
    const preview = original.getByRole('img', { name: '测试照片.png' })
    await expect(preview).toBeVisible()
    await expect(preview).toHaveJSProperty('naturalWidth', 300)
    const childPreview = row(page, child).locator('.preview')
    await childPreview.scrollIntoViewIfNeeded()
    await tap(childPreview)
    await expect(photos).toHaveAttribute('aria-expanded', 'false')
    await expect(row(page, child).getByRole('textbox', { name: '编辑节点' })).toBeFocused()
    await editor(page).press('Escape')
    page.once('dialog', (dialog) => dialog.accept())
    await tap((await openSwipe()).getByRole('button').nth(2))
    await expect(row(page, item)).toHaveCount(0)
    await expect(row(page, copiedId!)).toContainText('只修改副本')
  } finally {
    await visitor.close()
  }
})

test('分享权限、跨范围镜像、空行竞争和复制事务回滚', async ({ request }) => {
  const root = await add(request, '可分享')
  const source = await add(request, '内容', root)
  const privateNode = await add(request, '私有')
  const target = await add(request, '不是空行', root)
  const inside = await (
    await request.post('/api/mirrors', { data: { target_node_id: source, parent_id: root } })
  ).json()
  const outside = await (
    await request.post('/api/mirrors', { data: { target_node_id: privateNode, parent_id: root } })
  ).json()
  const url = async (permission: string) =>
    '/api/share/' +
    (await (await request.post('/api/shares', { data: { root_node_id: root, permission } })).json())
      .token
  const read = await url('read'),
    edit = await url('edit')
  expect((await request.post(read + '/mirrors/' + inside.id + '/detach')).status()).toBe(403)
  expect((await request.post(read + '/nodes/' + source + '/duplicate')).status()).toBe(403)
  expect((await request.post(edit + '/mirrors/' + outside.id + '/detach')).status()).toBe(403)
  expect((await request.post(edit + '/nodes/' + privateNode + '/duplicate')).status()).toBe(403)
  expect((await request.post(edit + '/nodes/' + root + '/duplicate')).status()).toBe(403)
  expect(
    (
      await request.post(edit + '/mirrors', {
        data: { parent_id: root, target_node_id: source, replace_id: target, before_id: target },
      })
    ).status(),
  ).toBe(400)
  const snap = await (await request.get(edit + '/snapshot')).json()
  expect(snap.mirrors).toEqual([inside])
  expect(snap.nodes).toHaveLength(3)
  expect((await request.post(edit + '/mirrors/' + inside.id + '/detach')).ok()).toBeTruthy()
  expect((await request.post(edit + '/nodes/' + source + '/duplicate')).ok()).toBeTruthy()
})

test('镜像位置的缩进、反缩进、排序和回车不移动原节点', async ({ page, request }) => {
  const a = await add(request, '任务')
  const b = await add(request, '计划')
  const link = await (
    await request.post('/api/mirrors', { data: { parent_id: null, target_node_id: a } })
  ).json()
  await page.goto('/')
  await refs(page).locator('.preview').click()
  await editor(page).press('Tab')
  await expect(refs(page)).toHaveAttribute('aria-level', '2')
  await editor(page).press('Shift+Tab')
  await expect(refs(page)).toHaveAttribute('aria-level', '1')
  await editor(page).press('Alt+Shift+ArrowUp')
  await expect(page.getByRole('treeitem').nth(1)).toHaveAttribute('data-mirror', link.id)
  await editor(page).press('End')
  await editor(page).press('Enter')
  await expect(page.getByRole('treeitem')).toHaveCount(4)
  await expect(page.getByRole('treeitem').nth(2).getByLabel('编辑节点')).toBeFocused()
  await expect(row(page, b)).toContainText('计划')
  expect((await (await request.get('/api/nodes/' + a)).json()).parent_id).toBeNull()
})
