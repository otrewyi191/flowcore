import { test, expect, type Page, type APIRequestContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { Item } from '../src/store'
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

async function highlight(page: Page, value: string) {
  const preview = page.locator('.preview').first()
  await preview.waitFor()
  // The writing font can change the pointer coordinates after the first paint.
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const range = await preview.evaluate((el, selected) => {
    const text = el.firstChild!
    const offset = text.textContent!.indexOf(selected)
    const range = document.createRange()
    range.setStart(text, offset)
    range.setEnd(text, offset + selected.length)
    const r = range.getBoundingClientRect()
    return { x: r.left + 1, y: r.top + r.height / 2, end: r.right - 1 }
  }, value)
  await page.mouse.move(range.x, range.y)
  await page.mouse.down()
  await page.mouse.move(range.end, range.y, { steps: 12 })
  await page.mouse.up()
  await expect(editor(page)).toBeFocused()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(value)
}
async function paste(page: Page, text: string) {
  await editor(page).evaluate((el, text) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }, text)
}

test('富文本粘贴保留字体、加粗、斜体、文字颜色、高亮和链接，复制后仍可粘贴', async ({ page, request }) => {
  const source = await add(request, '')
  const target = await add(request, '')
  const text = '前加粗斜体彩色尾'
  const url = 'https://example.org/guide'
  await page.goto('/')
  await row(page, source).locator('.preview').click()
  async function pasteFormats(plain: string, html: string) {
    await editor(page).evaluate((el, input) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', input.plain)
      clipboardData.setData('text/html', input.html)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, { plain, html })
  }
  await pasteFormats(text,
    '<span style="font-family: IBM Plex Mono, monospace">前</span>' +
    '<b style="font-weight: 700">加粗</b><i>斜体</i>' +
    '<a href="' + url + '"><span style="color: rgb(161, 32, 94)">彩</span>' +
    '<span class="colored bc-yellow" style="background-color: rgb(252, 233, 106)">色</span></a>尾',
  )
  async function checkRich(id: string) {
    await expect.poll(async () => {
      const item: Item = await (await request.get('/api/nodes/' + id)).json()
      return (item.meta?.marks ?? []).map((mark) => [
        mark.style,
        item.content.slice(mark.from, mark.to),
        mark.value?.replaceAll('"', '') ?? mark.href ?? '',
      ])
    }).toEqual(expect.arrayContaining([
      ['font', '前', 'IBM Plex Mono, monospace'],
      ['bold', '加粗', ''],
      ['italic', '斜体', ''],
      ['color', '彩', '#a1205e'],
      ['background', '色', '#fce96a'],
      ['link', '彩色', url],
    ]))
  }
  await checkRich(source)
  await page.reload()
  await expect(row(page, source).locator('.fmt-bold')).toHaveCSS('font-weight', '750')
  await expect(row(page, source).locator('.fmt-italic')).toHaveCSS('font-style', 'italic')
  await expect(row(page, source).locator('.fmt-color')).toHaveCSS('color', 'rgb(161, 32, 94)')
  await expect(row(page, source).locator('.fmt-background')).toHaveCSS('background-color', 'rgb(252, 233, 106)')
  await row(page, source).locator('.preview').click()
  await editor(page).press('Control+a')
  const copy = await editor(page).evaluate((el) => {
    const clipboardData = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }))
    return { plain: clipboardData.getData('text/plain'), html: clipboardData.getData('text/html') }
  })
  expect(copy.plain).toBe('前加粗斜体[彩色](' + url + ')尾')
  expect(copy.html.match(/<a\s/g)).toHaveLength(1)
  await row(page, target).locator('.preview').click()
  await pasteFormats(copy.plain, copy.html)
  await checkRich(target)
})

test('WorkFlowy 多级粘贴保留各层文字样式和备注格式', async ({ page, request }) => {
  const root = await add(request, '导入富文本大纲')
  await page.goto('/#node/' + root)
  await editor(page).evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '父标题\n子项目\n孙项目')
    clipboardData.setData('text/html', '<span class="name"><b>父标题</b></span>' +
      '<ul><li><i>子项目</i><ul><li><span style="color:#b1236a">孙项目</span></li></ul></li></ul>')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('.row[aria-level="1"] .fmt-bold')).toHaveText('父标题')
  await expect(page.locator('.row[aria-level="2"] .fmt-italic')).toHaveText('子项目')
  await page.reload()
  await expect(page.locator('.row[aria-level="3"] .fmt-color')).toHaveCSS('color', 'rgb(177, 35, 106)')
  const id = (await page.locator('.row[aria-level="3"]').getAttribute('data-id'))!
  await row(page, id).locator('.preview').click()
  await editor(page).press('Shift+Enter')
  const note = page.locator('textarea[data-note-editor]')
  await note.evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '重点备注')
    clipboardData.setData('text/html', '<mark style="background-color: #fce96a"><b>重点</b></mark>备注')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await page.locator('h1').click()
  await expect(row(page, id).locator('.note .fmt-bold')).toHaveText('重点')
  await expect(row(page, id).locator('.note .fmt-background')).toHaveCSS('background-color', 'rgb(252, 233, 106)')
})

test('YouTube 链接粘贴后显示预览，点击才加载播放器，缩略图加载失败仍可播放', async ({
  page,
  context,
  request,
}) => {
  const standardUrl = 'https://www.youtube.com/watch?v=M7lc1UVf-VE'
  const shortsUrl = 'https://www.youtube.com/shorts/adw583GfxS4?feature=share'
  const standard = await add(request, '视频 ')
  const shorts = await add(request, '短片 ')
  const old = await add(request, 'https://youtu.be/M7lc1UVf-VE ' + standardUrl)
  const other = await add(request, 'https://www.youtube.com.example/watch?v=M7lc1UVf-VE')
  const players: { url: string; referer?: string }[] = []
  await page.route('https://i.ytimg.com/**', (route) =>
    route.request().url().includes('adw583GfxS4')
      ? route.abort()
      : route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>',
        }),
  )
  await context.route('https://www.youtube-nocookie.com/**', async (route) => {
    const req = route.request()
    players.push({ url: req.url(), referer: (await req.headerValue('referer')) ?? undefined })
    await route.abort()
  })
  await page.goto('/')
  for (const [id, url] of [[standard, standardUrl], [shorts, shortsUrl]]) {
    await row(page, id).locator('.preview').click()
    await editor(page).press('End')
    await paste(page, url)
  }
  const standardPreview = row(page, standard).getByRole('button', { name: '播放 YouTube 视频' })
  await expect(standardPreview).toBeVisible()
  await expect
    .poll(() => standardPreview.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(4)
  const preview = row(page, shorts).getByRole('button', { name: '播放 YouTube Shorts' })
  await expect(preview).toBeVisible()
  await expect(preview.locator('img')).toHaveCount(0)
  await expect(row(page, old).locator('.youtube-video')).toHaveCount(1)
  await expect(row(page, other).locator('.youtube-video')).toHaveCount(0)
  expect(players).toEqual([])
  await preview.click()
  const embed = 'https://www.youtube-nocookie.com/embed/adw583GfxS4?autoplay=1&playsinline=1'
  await expect(page.locator('iframe[title="YouTube Shorts"]')).toHaveAttribute('src', embed)
  await expect.poll(() => players).toEqual([{ url: embed, referer: new URL(page.url()).origin + '/' }])
  await expect(row(page, shorts).getByRole('link', { name: '在 YouTube 打开' })).toHaveAttribute(
    'href',
    shortsUrl,
  )
  await row(page, shorts).getByRole('button', { name: '关闭播放器' }).click()
  await expect(preview).toBeVisible()
  await row(page, shorts).getByLabel('进入节点').click()
  await expect(page.locator('.paper').getByRole('button', { name: '播放 YouTube Shorts' })).toBeVisible()
})

test('拖选后粘贴网址，点击打开，悬浮按钮不占行宽，修改与取消链接可撤销', async ({ page, request }) => {
  const selected = '1343421s1',
    content = '中文😀 ' + selected + '后面的字'
  const id = await add(request, content)
  await page.goto('/')
  await highlight(page, selected)
  const href = new URL('/#note-test', page.url()).href
  await paste(page, ' ' + href + '\n')
  const note = row(page, id)
  const link = note.getByRole('link')
  await expect(link).toHaveAttribute('href', href)
  await expect(link).toHaveText(selected)
  await expect(editor(page)).toHaveText(content)
  const popup = page.waitForEvent('popup', { timeout: 5000 })
  await link.click()
  const child = await popup
  await expect(child).toHaveURL(href)
  await child.close()
  const arrow = page.getByRole('button', { name: '编辑链接', exact: true })
  const after = () =>
    note.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        if (node.textContent?.startsWith('后面')) {
          const range = document.createRange()
          range.setStart(node, 0)
          range.setEnd(node, 1)
          const box = range.getBoundingClientRect()
          return [box.left, box.top, box.width, box.height]
        }
      }
      throw Error('Missing suffix')
    })
  await page.mouse.move(10, 10)
  await expect(arrow).toHaveCount(0)
  const box = await after()
  await link.hover()
  await expect(arrow).toBeVisible()
  expect(await after()).toEqual(box)
  expect(
    await page.evaluate(
      ([x, y, w, h]) => !!document.elementFromPoint(x + w / 2, y + h / 2)?.closest('.web-link-arrow'),
      box,
    ),
  ).toBe(true)
  await arrow.click()
  const dialog = page.getByRole('dialog', { name: '编辑链接' })
  await expect(dialog.getByLabel('显示文字')).toHaveValue(selected)
  await expect(dialog.getByLabel('链接地址')).toHaveValue(href)
  await dialog.getByLabel('显示文字').fill('笔记😀')
  await dialog.getByLabel('链接地址').fill('javascript:invalid')
  await dialog.getByText('应用').click()
  await expect(dialog).toContainText('请输入有效')
  await dialog.getByLabel('链接地址').fill(href + '2')
  await dialog.getByText('应用').click()
  await expect(link).toHaveText('笔记😀')
  await expect(link).toHaveAttribute('href', href + '2')
  await expect(note.locator('.preview')).toHaveText('中文😀 笔记😀后面的字')
  await page.keyboard.press('Control+z')
  await expect(link).toHaveText(selected)
  await expect(link).toHaveAttribute('href', href)
  await page.keyboard.press('Control+Shift+z')
  await expect(link).toHaveText('笔记😀')
  await page.reload()
  await expect(link).toHaveAttribute('href', href + '2')
  await link.hover()
  await arrow.click()
  await dialog.getByLabel('显示文字').fill('未保存')
  await page.keyboard.press('Escape')
  await expect(link).toHaveText('笔记😀')
  await link.hover()
  await arrow.click()
  await dialog.getByText('取消链接').click()
  await expect(dialog).toHaveCount(0)
  await expect(link).toHaveCount(0)
  await expect(note.locator('.preview')).toHaveText('中文😀 笔记😀后面的字')
  await page.keyboard.press('Control+z')
  await expect(link).toHaveText('笔记😀')
})
test('样式与镜像同步，编辑链接不会覆盖其他会话变更，只读分享没有编辑入口', async ({
  page,
  request,
  browser,
}) => {
  const parent = await add(request, '共享')
  const id = await add(request, '访问入口尾部', parent)
  const meta = {
    kind: 'bullet',
    marks: [
      { style: 'bold', from: 0, to: 2 },
      { style: 'underline', from: 4, to: 6 },
    ],
  }
  expect((await request.patch('/api/nodes/' + id, { data: { meta } })).ok()).toBeTruthy()
  expect(
    (await request.post('/api/mirrors', { data: { parent_id: null, target_node_id: id } })).ok(),
  ).toBeTruthy()
  await page.goto('/')
  const note = row(page, id)
  await note.locator('.preview').click()
  await editor(page).press('Home')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
  await paste(page, 'https://example.org/doc?a=1#测试')
  const mirror = page.locator('[data-mirror]').getByRole('link')
  await expect(mirror).toHaveText('访问入口')
  await expect(mirror.locator('.fmt-bold')).toHaveText('访问')
  await mirror.hover()
  await page.getByRole('button', { name: '编辑链接' }).click()
  await page.getByLabel('显示文字').fill('访问网站入口')
  await page.getByText('应用', { exact: true }).click()
  await expect(note.getByRole('link')).toHaveText('访问网站入口')
  await expect(note.locator('.fmt-underline')).toHaveText('尾部')
  await expect(mirror).toHaveText('访问网站入口')
  const share = await (
    await request.post('/api/shares', { data: { root_node_id: parent, permission: 'read' } })
  ).json()
  const viewer = await browser.newPage()
  try {
    await viewer.goto(new URL('/share/' + share.token, page.url()).href)
    const anchor = row(viewer, id).getByRole('link')
    await expect(anchor).toHaveText('访问网站入口')
    await anchor.hover()
    await expect(viewer.locator('.web-link-arrow')).toHaveCount(0)
  } finally {
    await viewer.close()
  }
  await mirror.hover()
  await page.getByRole('button', { name: '编辑链接' }).click()
  await page.getByLabel('显示文字').fill('旧值')
  expect(
    (await request.patch('/api/nodes/' + id, { data: { content: '访问网站入口尾部新增' } })).ok(),
  ).toBeTruthy()
  await expect(note.locator('.preview')).toContainText('尾部新增')
  await page.getByText('应用', { exact: true }).click()
  await expect(page.locator('.web-link-form')).toContainText('变化')
  await page.keyboard.press('Escape')
  await expect(note.locator('.preview')).toHaveText('访问网站入口尾部新增')
})
test('粘贴混合内容只链接网址，非网页协议不会包成链接', async ({ page, request }) => {
  const id = await add(request, '原内容')
  await page.goto('/')
  await row(page, id).locator('.preview').click()
  const field = editor(page)
  await field.press('Control+a')
  await paste(page, 'https://example.org/a 这也是文字')
  await expect(field).toHaveText('https://example.org/a 这也是文字')
  await expect(field.getByRole('link')).toHaveText('https://example.org/a')
  await field.press('Control+a')
  await paste(page, 'javascript:invalid')
  await expect(field).toHaveText('javascript:invalid')
  await field.press('End')
  await paste(page, 'https://example.org/')
  await expect(field).toHaveText('javascript:invalidhttps://example.org/')
  await expect(field.getByRole('link')).toHaveText('https://example.org/')
})

test('全选粘贴和覆盖网址保留同一段文字，窄屏多行链接可编辑', async ({ page, request }) => {
  const content = '项目记录与后续安排'.repeat(5)
  const id = await add(request, content)
  await page.setViewportSize({ width: 375, height: 695 })
  await page.goto('/')
  const note = row(page, id)
  await note.locator('.preview').click()
  for (const url of ['https://example.org/one', 'https://example.org/two']) {
    await editor(page).press('Control+a')
    await paste(page, url)
    const link = note.getByRole('link')
    await expect(link).toHaveAttribute('href', url)
    await expect(link).toHaveText(content)
  }
  await page.reload()
  const link = note.getByRole('link')
  await link.hover()
  const arrow = page.getByRole('button', { name: '编辑链接' })
  const last = await link.evaluate((el) => Array.from(el.getClientRects()).at(-1)!.right)
  await expect(arrow).toBeVisible()
  expect(Math.abs((await arrow.boundingBox())!.x - last)).toBeLessThan(2)
  await arrow.click()
  const menu = page.getByRole('dialog', { name: '编辑链接' })
  await expect(menu.getByLabel('链接地址')).toHaveValue('https://example.org/two')
  const rect = (await menu.boundingBox())!
  expect(rect.x + rect.width).toBeLessThanOrEqual(375)
  await menu.getByRole('button', { name: '取消', exact: true }).click()
  await expect(link).toHaveText(content)
})

test('箭头停留、同址多链接切换及编辑器失焦后，原节点和镜像都能打开对应链接', async ({
  page,
  request,
}) => {
  const folder = await add(request, '周报')
  const id = await add(request, '查看 甲乙丙 参考资料 末尾')
  const href = 'https://example.org/doc'
  const marks = [
    { style: 'bold', from: 3, to: 6 },
    { style: 'link', from: 3, to: 4, href },
    { style: 'link', from: 7, to: 11, href },
  ]
  expect(
    (await request.patch('/api/nodes/' + id, { data: { meta: { kind: 'bullet', marks } } })).ok(),
  ).toBeTruthy()
  expect(
    (await request.post('/api/mirrors', { data: { parent_id: folder, target_node_id: id } })).ok(),
  ).toBeTruthy()
  await page.goto('/')
  const original = row(page, id)
  const arrow = page.getByRole('button', { name: '编辑链接' })
  const dialog = page.getByRole('dialog', { name: '编辑链接' })
  for (const item of [page.locator('[data-mirror]'), original]) {
    for (const label of ['甲', '参考资料']) {
      await item.getByRole('link', { name: label, exact: true }).hover()
      await arrow.hover()
      // Stay beyond the grace interval used when crossing the gap.
      await page.waitForTimeout(320)
      await expect(arrow).toBeVisible()
      await arrow.click()
      await expect(dialog.getByLabel('显示文字')).toHaveValue(label)
      await expect(dialog.getByLabel('链接地址')).toHaveValue(href)
      await page.keyboard.press('Escape')
    }
  }
  await original.locator('.preview').click({ position: { x: 4, y: 8 } })
  await editor(page).getByRole('link', { name: '甲' }).hover()
  await arrow.hover()
  await editor(page).blur()
  await expect(original.locator('.preview')).toBeVisible()
  await arrow.click()
  await expect(dialog.getByLabel('显示文字')).toHaveValue('甲')
  await dialog.getByLabel('显示文字').fill('更新')
  await dialog.getByText('应用').click()
  await expect(original.locator('.preview')).toHaveText('查看 更新乙丙 参考资料 末尾')
  await expect(page.locator('[data-mirror]').getByRole('link', { name: '参考资料' })).toHaveAttribute(
    'href',
    href,
  )
})

test('手敲网址未加分隔符保持原文，粘贴多个网址保留标点、精确范围，取消链接后保持普通文字', async ({
  page,
  request,
}) => {
  const id = await add(request, '起点😀 ')
  let releaseSave!: () => void
  const heldSave = new Promise<void>((resolve) => { releaseSave = resolve })
  await page.routeWebSocket('**/api/ws', (socket) => { void socket.close() })
  await page.route('**/nodes/' + id + '/sync', async (route) => {
    await heldSave
    await route.continue()
  })
  await page.goto('/')
  const note = row(page, id)
  await note.locator('.preview').click()
  const field = editor(page)
  try {
    await field.press('End')
    await page.keyboard.type('http://123')
    await expect(field.locator('a,.web-link')).toHaveCount(0)
    await field.press('Escape')
    await expect(note.getByRole('link')).toHaveCount(0)
    await note.locator('.preview').click()
    await expect(field).toHaveText('起点😀 http://123')
    await field.press('End')
  } finally {
    releaseSave()
  }
  const url = 'https://example.org/wiki/A_(B)?key=3#title'
  const fragment = ' 会议 http://123，参考（' + url + '）。 #工作 @小李'
  await paste(page, fragment)
  await expect(field.getByRole('link')).toHaveText(['http://123', url])
  await expect(field.getByRole('link').first()).toHaveAttribute('href', 'http://123')
  await field.press('Escape')
  await expect(note.locator('.preview')).toHaveText('起点😀 http://123' + fragment)
  await page.reload()
  await expect(note.getByRole('link')).toHaveText(['http://123', url])
  await expect(note.locator('.tag')).toHaveText(['#工作', '@小李'])
  await note.getByRole('link').first().hover()
  await page.getByRole('button', { name: '编辑链接' }).click()
  await expect(page.getByLabel('链接地址')).toHaveValue('http://123')
  await page.getByText('取消链接').click()
  await expect(note.getByRole('link')).toHaveText([url])
  await page.reload()
  await expect(note.getByRole('link')).toHaveText([url])
  await expect(note.locator('.preview')).toHaveText('起点😀 http://123' + fragment)
})

test('聚焦首行、分层粘贴和快速记录支持粘贴的地址', async ({ page, request }) => {
  const id = await add(request, '资料库')
  await page.goto('/#node/' + id)
  await expect(editor(page)).toBeFocused()
  await paste(page, '入口 http://123。')
  await expect(editor(page).getByRole('link')).toHaveText('http://123')
  await paste(page, '示例 https://example.org/a\n  - [ ] 子项 http://127.0.0.1:9090/b')
  await expect(page.locator('.row [data-link-from]')).toHaveText([
    'http://123',
    'https://example.org/a',
    'http://127.0.0.1:9090/b',
  ])
  await page.keyboard.press('Control+Shift+Space')
  const capture = page.getByLabel('记录内容')
  await capture.fill('https://example.org/typed ')
  await capture.press('End')
  await capture.evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', '会议 https://example.org/copied')
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  })
  await capture.press('Control+Enter')
  await page.getByText('查看收件箱').click()
  await expect(page.locator('.row [data-link-from]')).toHaveText('https://example.org/copied')
})

test('备注内转换粘贴的网址，编辑备注链接不影响正文', async ({ page, request }) => {
  const id = await add(request, '正文 http://123')
  await page.goto('/')
  const note = row(page, id)
  await note.locator('.preview').click()
  await editor(page).press('Shift+Enter')
  const field = page.getByLabel('编辑备注')
  await field.fill('手敲 http://123 ')
  await field.press('End')
  await field.evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', '粘贴 http://123。')
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  })
  await field.press('Shift+Enter')
  const link = note.locator('.note a')
  await expect(link).toHaveText('http://123')
  await link.hover()
  await page.getByRole('button', { name: '编辑链接' }).click()
  await page.getByLabel('显示文字').fill('资料')
  await page.getByText('应用', { exact: true }).click()
  await expect(link).toHaveText('资料')
  await page.reload()
  await expect(note.locator('.note')).toHaveText('手敲 http://123 粘贴 资料。')
  await expect(note.locator('.preview')).toHaveText('正文 http://123')
  await expect(note.getByRole('link')).toHaveText(['资料'])
})

test('来自另一会话的完成状态更新不会把未变化的链接误判为冲突', async ({ page, request }) => {
  const id = await add(request, '参考资料')
  const marks = [{ from: 0, to: 4, style: 'link', href: 'https://example.org/' }]
  expect((await request.patch('/api/nodes/' + id, { data: { meta: { marks } } })).ok()).toBeTruthy()
  await page.goto('/')
  const note = row(page, id)
  const link = note.getByRole('link')
  await link.hover()
  await page.getByRole('button', { name: '编辑链接' }).click()
  await page.getByLabel('显示文字').fill('资料入口')
  // The initial snapshot is a struct. Live updates come via a JSON map.
  expect((await request.patch('/api/nodes/' + id, { data: { is_completed: true } })).ok()).toBeTruthy()
  await expect(note).toHaveClass(/done/)
  await page.getByText('应用', { exact: true }).click()
  await expect(page.locator('.web-link-form')).toHaveCount(0)
  await expect(link).toHaveText('资料入口')
  await expect(note).toHaveClass(/done/)
})

test('手敲后仅空格和回车成链，快速删除和补回末字母不会改写目标或扩大范围', async ({ page, request }) => {
  const id = await add(request, '资料😀 ')
  const url = 'https://123.com'
  await page.goto('/')
  const note = row(page, id)
  await note.locator('.preview').click()
  const field = editor(page)
  const link = note.getByRole('link')
  await field.press('End')
  await page.keyboard.type(url)
  await expect(link).toHaveCount(0)
  await field.press('Space')
  await expect(link).toHaveText(url)
  await expect(link).toHaveAttribute('href', url)
  await expect(link).toHaveAttribute('title', url)
  await field.press('ArrowLeft')
  await field.press('Backspace')
  await field.press('m')
  await field.press('Space')
  await expect(link).toHaveText('https://123.co')
  await expect(link).toHaveAttribute('href', url)
  await field.press('Escape')
  await expect(page.getByRole('status')).toHaveText('已保存到本地')
  await page.reload()
  await expect(link).toHaveText('https://123.co')
  await expect(link).toHaveAttribute('href', url)
  await expect(note.locator('.preview')).toHaveText('资料😀 ' + url)
  await note.locator('.preview').click({ position: { x: 3, y: 8 } })
  await field.press('End')
  await page.keyboard.type('https://example.org/a, ')
  await expect(link).toHaveCount(1)
  await page.keyboard.type('https://example.org/b')
  await expect(link).toHaveCount(1)
  await field.press('Enter')
  await expect(page.locator('.row')).toHaveCount(2)
  await expect(link).toHaveText(['https://123.co', 'https://example.org/b'])
  await page.reload()
  await expect(link).toHaveText(['https://123.co', 'https://example.org/b'])
})

test('Ctrl 或 Cmd + K 添加和修改光标处的链接，普通位置仍快速跳转', async ({ page, request }) => {
  const id = await add(request, '前缀 资料链接 后缀')
  await page.goto('/')
  await highlight(page, '资料链接')
  const field = editor(page)
  await field.press('Control+Shift+k')
  const addLink = page.getByRole('dialog', { name: '添加链接' })
  await expect(addLink.getByLabel('显示文字')).toHaveValue('资料链接')
  await expect(addLink.getByLabel('链接地址')).toBeFocused()
  const url = 'https://123.com'
  await addLink.getByLabel('链接地址').fill(url)
  await addLink.getByLabel('链接地址').press('Enter')
  const link = row(page, id).getByRole('link')
  await expect(link).toHaveAttribute('title', url)
  await expect(field).toBeFocused()
  await field.press('Home')
  for (let i = 0; i < 5; i++) await field.press('ArrowRight')
  await field.press('Control+k')
  const editLink = page.getByRole('dialog', { name: '编辑链接' })
  await expect(editLink.getByLabel('显示文字')).toHaveValue('资料链接')
  await expect(editLink.getByLabel('链接地址')).toHaveValue(url)
  await editLink.getByLabel('链接地址').fill('https://example.org/new')
  await editLink.getByLabel('链接地址').press('Enter')
  await expect(link).toHaveAttribute('href', 'https://example.org/new')
  await expect(field).toBeFocused()
  await field.press('Meta+k')
  await expect(editLink.getByLabel('链接地址')).toHaveValue('https://example.org/new')
  await editLink.getByText('取消链接').click()
  await expect(link).toHaveCount(0)
  await expect(field).toBeFocused()
  await field.press('Control+k')
  await expect(page.getByRole('dialog', { name: '快速跳转' })).toBeVisible()
})

test('连续输入网址和正文、备注、回车后链接可编辑且不会串到相邻文本', async ({ page, request }) => {
  const id = await add(request, '正文 ')
  await page.goto('/')
  const note = row(page, id)
  await note.locator('.preview').click()
  const field = editor(page)
  await field.press('End')
  await page.keyboard.type('https://one.example abc http://123 xyz')
  await expect(note.getByRole('link')).toHaveText(['https://one.example', 'http://123'])
  await field.press('Shift+Enter')
  const area = page.getByLabel('编辑备注')
  await expect(area).toBeFocused()
  await page.keyboard.type('https://123.com ')
  await area.press('ArrowLeft')
  await area.press('Control+k')
  const dialog = page.getByRole('dialog', { name: '编辑链接' })
  await expect(dialog.getByLabel('链接地址')).toHaveValue('https://123.com')
  await dialog.getByLabel('显示文字').fill('材料')
  await dialog.getByLabel('显示文字').press('Enter')
  await expect(area).toBeFocused()
  await area.press('End')
  await page.keyboard.type('https://two.example')
  await area.press('Shift+Enter')
  await expect(note.locator('.note a')).toHaveText(['材料', 'https://two.example'])
  await page.reload()
  await expect(note.getByRole('link')).toHaveText([
    'https://one.example',
    'http://123',
    '材料',
    'https://two.example',
  ])
})

test('备注失焦只显示首行，点击或 Shift+Enter 展开后可编辑并预览代码', async ({ page, request }) => {
  const id = await add(request, '代码笔记')
  await page.goto('/')
  const note = row(page, id)
  await note.locator('.preview').click()
  await editor(page).press('Shift+Enter')
  const field = page.getByLabel('编辑备注')
  await field.fill('示例')
  await field.press('Enter')
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('示例\n')

  const python = 'import json\nprint(json.dumps({"ok": True}))\n'
  const literal = '<img src="example.png">\n'
  const source = ['示例', '```python', python.trimEnd(), '```', '~~~unknown', literal.trimEnd(), '~~~', '说明'].join('\n')
  await field.fill(source)
  await expect(note.locator('.hljs-keyword')).toHaveText('import')
  expect(await note.locator('.note-code').first().textContent()).toBe(python)
  expect(await note.locator('.note-code').last().textContent()).toBe(literal)
  await expect(note.locator('.note-code img')).toHaveCount(0)
  await field.press('Shift+Enter')
  await expect(field).toHaveCount(0)
  const preview = note.locator('.note')
  const first = preview.locator('.note-first-line')
  await expect(first).toHaveText('示例')
  expect(await first.evaluate((el) => getComputedStyle(el, '::after').content)).toBe('"..."')
  await expect(preview.getByText('说明')).toBeHidden()
  await expect(preview.locator('.note-code')).toHaveCount(0)
  await expect.poll(async () => {
    const response = await request.get('/api/nodes/' + id)
    return (await response.json()).note
  }).toBe(source)
  await page.reload()
  await first.click()
  await expect(field).toHaveValue(source)
  await expect(note.locator('.hljs-keyword')).toHaveText('import')
  await page.getByRole('heading', { name: '全部笔记' }).click()
  await expect(field).toHaveCount(0)
  await expect(first).toHaveText('示例')
  await note.locator('.preview').click()
  await editor(page).press('Shift+Enter')
  await expect(field).toHaveValue(source)
  await field.press('Shift+Enter')
  await note.getByRole('button', { name: '进入节点' }).click()
  await expect(page.locator('.subtitle .note-first-line')).toHaveText('示例')
  await page.getByRole('heading', { name: '代码笔记' }).click()
  await page.getByRole('textbox', { name: '编辑标题' }).press('Shift+Enter')
  await expect(field).toHaveValue(source)
})

test('空笔记第一行等待创建时，空格识别网址并可立即用 Ctrl+K 编辑', async ({ page, request }) => {
  const id = await add(request, '项目')
  await page.route('**/api/nodes', async (route) => {
    if (route.request().method() === 'POST') await new Promise((resolve) => setTimeout(resolve, 350))
    await route.continue()
  })
  await page.goto('/#node/' + id)
  const field = editor(page)
  await expect(field).toBeFocused()
  await page.keyboard.type('http://123 ')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: '编辑链接' })
  await expect(dialog.getByLabel('链接地址')).toHaveValue('http://123')
  await dialog.getByLabel('显示文字').fill('资料')
  await dialog.getByLabel('显示文字').press('Enter')
  await expect(field).toBeFocused()
  await field.press('End')
  await page.keyboard.type('abc')
  await expect(field).toHaveText('资料 abc')
  await expect(field.getByRole('link')).toHaveText('资料')
  await expect(field.getByRole('link')).toHaveAttribute('href', 'http://123')
})

test('粘贴 Markdown 链接只显示文字，复制同时包含 Markdown 和网页链接，剪切后粘回仍可编辑', async ({
  page,
  request,
}) => {
  const id = await add(request, '目标')
  await page.goto('/')
  const target = row(page, id)
  await target.locator('.preview').click()
  const field = editor(page)
  await field.press('Control+a')
  const md = '[123](http://123.com)'
  await paste(page, md)
  await expect(field).toHaveText('123')
  const link = target.getByRole('link')
  await expect(link).toHaveAttribute('href', 'http://123.com')
  await field.press('Control+a')
  const copied = await field.evaluate((el) => {
    const clipboardData = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
    return { plain: clipboardData.getData('text/plain'), html: clipboardData.getData('text/html') }
  })
  expect(copied.plain).toBe(md)
  expect(copied.html).toBe('<a href="http://123.com">123</a>')
  await field.press('End')
  await page.keyboard.insertText('，')
  await paste(page, copied.plain)
  await expect(link).toHaveText(['123', '123'])
  await field.press('Control+a')
  const cut = await field.evaluate((el) => {
    const clipboardData = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData }))
    return clipboardData.getData('text/plain')
  })
  expect(cut).toBe(md + '，' + md)
  await expect(field).toHaveText('')
  await paste(page, cut)
  await expect(link).toHaveText(['123', '123'])
  await field.press('Escape')
  await expect(page.getByRole('status')).toHaveText('已保存到本地')
  await page.reload()
  await expect(link).toHaveText(['123', '123'])
  const previewCopy = await link.first().evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(r)
    const clipboardData = new DataTransfer()
    document.dispatchEvent(
      new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }),
    )
    selection.removeAllRanges()
    return clipboardData.getData('text/plain')
  })
  expect(previewCopy).toBe(md)
  await link.last().hover()
  await page.getByRole('button', { name: '编辑链接' }).click()
  await expect(page.getByLabel('链接地址')).toHaveValue('http://123.com')
  await expect(page.getByLabel('显示文字')).toHaveValue('123')
})

test('聊天转义链接、混合中文和网页粘贴保留文字与准确地址，忽略非网页协议和外部资源', async ({
  page,
  request,
}) => {
  const id = await add(request, '原文😀 ')
  const outside: string[] = []
  page.on('request', (r) => {
    if (!r.url().startsWith('http://127.0.0.1:')) outside.push(r.url())
  })
  await page.goto('/')
  const target = row(page, id)
  await target.locator('.preview').click()
  const field = editor(page)
  await field.press('End')
  await paste(
    page,
    '[123]\\(http\\://123.com)与[图\\[二\\]](https://example.org/A_(B))，https://example.org/x。',
  )
  const links = target.getByRole('link')
  await expect(links).toHaveText(['123', '图[二]', 'https://example.org/x'])
  await expect(links.nth(1)).toHaveAttribute('href', 'https://example.org/A_(B)')
  await field.evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '123 和 123，危险')
    clipboardData.setData(
      'text/html',
      '<div>123 和 <a href="http://123.com" onclick="alert(1)"><b>123</b></a>，<a href="javascript:alert(1)">危险</a><img src="https://example.org/pixel"></div>',
    )
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })
  await expect(links).toHaveText(['123', '图[二]', 'https://example.org/x', '123'])
  await expect(links.last()).toHaveAttribute('href', 'http://123.com')
  await expect(field.locator('img,[onclick]')).toHaveCount(0)
  await expect(field).toHaveText('原文😀 123与图[二]，https://example.org/x。123 和 123，危险')
  await paste(page, ' [示例](javascript:alert(1))')
  await expect(field).toContainText('[示例](javascript:alert(1))')
  await expect(links).toHaveCount(4)
  expect(outside).toEqual([])
})

test('空节点分层粘贴、备注和快速记录共用 Markdown 链接规则', async ({ page, request }) => {
  const id = await add(request, '项目')
  await page.goto('/#node/' + id)
  await expect(editor(page)).toBeFocused()
  await paste(
    page,
    '- [资料](http://123.com)\n  > 备注[说明](https://example.org/help)\n  - [ ] 阅读[文档](https://example.org/doc)',
  )
  const links = page.locator('.row [data-link-from]')
  await expect(links).toHaveText(['资料', '说明', '文档'])
  await expect(links.nth(1)).toHaveAttribute('href', 'https://example.org/help')
  await page.keyboard.press('Control+Shift+Space')
  const capture = page.getByLabel('记录内容')
  await capture.evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '参考 [123](http://123.com)')
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })
  await expect(capture).toHaveValue('参考 123')
  await capture.press('Control+Enter')
  await page.getByText('查看收件箱').click()
  await expect(links).toHaveText('123')
  await expect(links).toHaveAttribute('href', 'http://123.com')
})
