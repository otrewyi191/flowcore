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
  await page.getByLabel('设置与工具').click()
  await page.locator('.workspace-menu summary').filter({ hasText: '收藏' }).click()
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
  await page.getByLabel('打开搜索').click()
  await expect(page.getByLabel('搜索笔记')).toBeFocused()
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
  await page.locator('.row').first().getByLabel('节点命令').click()
  await page.getByRole('option', { name: '移出收件箱', exact: true }).click()
  await expect(page.locator('.row')).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.row')).toHaveCount(2)
  await page.locator('.row').first().getByLabel('节点命令').click()
  await page.getByRole('option', { name: '移出收件箱', exact: true }).click()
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

test('WorkFlowy 剪贴板和 FlowCore 大纲复制保留父子关系及超链接', async ({ page, request }) => {
  const source = await add(request, '导入示例')
  const destination = await add(request, '粘贴目标')
  const from = '/#node/' + source
  const to = '/#node/' + destination
  await page.goto(from)
  await pasteText(page, [
    '离线笔记 #todo',
    '',
    '- 访问 [站点](http://example.org/) 和 [账号](http://example.org/account)',
    '  > 保留备注',
    '  - 核对地址',
    '- 更新方法',
  ].join('\n'))
  const heading = page.locator('.row').filter({ has: page.getByText('离线笔记', { exact: false }) }).first()
  await expect(heading).toHaveAttribute('aria-level', '1')
  await expect(page.locator('.row').nth(1)).toHaveAttribute('aria-level', '2')
  await expect(page.locator('.row').nth(2)).toHaveAttribute('aria-level', '3')
  await expect(page.locator('.row').nth(3)).toHaveAttribute('aria-level', '2')
  await expect(page.getByRole('link', { name: '账号', exact: true })).toHaveAttribute('href', 'http://example.org/account')
  await heading.getByLabel('节点命令').click()
  await page.getByRole('option', { name: '复制笔记内容', exact: true }).click()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const clipboard = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read()
    return {
      plain: await (await item.getType('text/plain')).text(),
      html: await (await item.getType('text/html')).text(),
    }
  })
  expect(clipboard.plain).toContain('  - 访问 [站点](http://example.org/)')
  expect(clipboard.plain).toContain('    - 核对地址')
  expect(clipboard.html).toMatch(/<li>[\s\S]*?<ul>[\s\S]*?<li>/)

  async function pasteRich(plain: string, html: string) {
    await editor(page).evaluate((el, data) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', data.plain)
      clipboardData.setData('text/html', data.html)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, { plain, html })
  }
  await page.goto(to)
  await pasteRich(clipboard.plain, clipboard.html)
  await expect(page.locator('.row[aria-level="3"]')).toContainText('核对地址')
  await expect(page.locator('.row[aria-level="2"]')).toHaveCount(2)
  await expect(page.locator('.row[aria-level="2"]').first()).toContainText('保留备注')
  await page.locator('.row').first().locator('.preview').click({ modifiers: ['Control'] })
  const selectedCopy = await page.evaluate(() => {
    const data = new DataTransfer()
    document.body.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
    return data.getData('text/plain')
  })
  expect(selectedCopy).toBe(clipboard.plain)

  await page.goto(from)
  await page.locator('.row').first().locator('.preview').click()
  await pasteRich(
    '网页列表\n外部资料\n另一个项目',
    '<ul><li>网页列表<ul><li><a href="https://example.net/">外部资料</a></li></ul></li><li>另一个项目</li></ul>',
  )
  await expect(page.locator('.row[aria-level="2"]').filter({ hasText: '外部资料' })).toBeVisible()
  await expect(page.locator('.row[aria-level="1"]').filter({ hasText: '另一个项目' })).toBeVisible()
  await pasteRich(
    '独立标题\n第一项\n第二项',
    '<section><p>独立标题</p><ul><li>第一项</li><li>第二项</li></ul></section>',
  )
  await expect(page.locator('.row[aria-level="2"]').filter({ hasText: '第一项' })).toBeVisible()
  await expect(page.locator('.row[aria-level="2"]').filter({ hasText: '第二项' })).toBeVisible()
  await page.locator('.row[aria-level="1"]').filter({ hasText: '独立标题' }).locator('.preview').click()
  await pasteRich(
    '父笔记和标签\n材料\n检查链接',
    '<div class="project"><div class="name"><div class="content">父笔记和标签</div></div>' +
      '<div class="children"><div class="project"><div class="name"><div class="content">' +
      '<a href="https://example.net/docs">材料</a></div></div></div>' +
      '<div class="project"><div class="name"><div class="content">检查链接</div></div></div></div></div>',
  )
  await expect(page.locator('.row[aria-level="1"]').filter({ hasText: '父笔记和标签' })).toBeVisible()
  const materials = page.locator('.row[aria-level="2"]').filter({ hasText: '材料' })
  await expect(materials.getByRole('link', { name: '材料' })).toHaveAttribute('href', 'https://example.net/docs')
  await expect(page.locator('.row[aria-level="2"]').filter({ hasText: '检查链接' })).toBeVisible()
})

test('鼠标跨行拖选后用 Ctrl+C 和 Ctrl+V 复制父子层级', async ({ page, request }) => {
  const source = await add(request, '拖选源')
  const parent = await add(request, '前缀父笔记', source)
  await add(request, '第一条子项', parent)
  const last = await add(request, '第二条子项后缀', parent)
  const target = await add(request, '原生粘贴目标')
  const legacyTarget = await add(request, '旧剪贴板目标')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/#node/' + source)

  async function textPoint(id: string, offset: number) {
    return row(page, id).locator('.preview').evaluate((el, at) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const text = walker.nextNode()!
      const range = document.createRange()
      range.setStart(text, at)
      range.collapse(true)
      const box = range.getBoundingClientRect()
      return { x: box.x, y: box.y + box.height / 2 }
    }, offset)
  }
  const start = await textPoint(parent, 2)
  const end = await textPoint(last, '第二条子项'.length)
  await page.keyboard.down('Alt')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 15 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  const nativeHtml = await page.evaluate(() => {
    const selection = window.getSelection()!
    const el = document.createElement('div')
    el.append(selection.getRangeAt(0).cloneContents())
    return el.innerHTML
  })
  expect(nativeHtml).toContain('aria-level="2"')

  await page.keyboard.press('Control+c')
  const plain = await page.evaluate(() => navigator.clipboard.readText())
  expect(plain.replace(/\r/g, '')).toBe('- 父笔记\n  - 第一条子项\n  - 第二条子项\n')
  await page.goto('/#node/' + target)
  await editor(page).press('Control+v')
  async function checkPasted() {
    const pasted = page.locator('.row[data-id]')
    await expect(pasted).toHaveCount(3)
    for (const [index, label] of ['父笔记', '第一条子项', '第二条子项'].entries()) {
      const item = pasted.nth(index)
      await expect(item).toContainText(label)
      await expect(item).toHaveAttribute('aria-level', index === 0 ? '1' : '2')
    }
    const padding = await pasted.evaluateAll((rows) => rows.map((el) => Number.parseFloat(getComputedStyle(el).paddingLeft)))
    expect(padding[1]).toBeGreaterThan(padding[0])
    expect(padding[2]).toBe(padding[1])
  }
  await checkPasted()

  await page.goto('/#node/' + legacyTarget)
  await editor(page).evaluate((el, html) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '父笔记\r\n\r\n第一条子项\r\n\r\n第二条子项')
    clipboardData.setData('text/html', html)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, nativeHtml)
  await checkPasted()
})

test('WorkFlowy 单分支复制在独立标题后携带子列表', async ({ page, request }) => {
  const destination = await add(request, '')
  await page.goto('/#node/' + destination)
  await editor(page).evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '父笔记 #todo\r\n内部地址 资料\r\n更新方法\r\n1234')
    clipboardData.setData('text/html', '<!--StartFragment-->' +
      '<span class="name"><span class="innerContentContainer">父笔记 #todo</span></span>' +
      '<ul><li><div class="name"><span class="innerContentContainer">内部地址 ' +
      '<a class="contentLink" href="https://example.org/docs">资料</a></span></div></li>' +
      '<li><div class="name"><span class="innerContentContainer">更新方法</span></div>' +
      '<ul><li><div class="name"><span class="innerContentContainer">1234</span></div></li></ul></li></ul>' +
      '<!--EndFragment-->')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  const rows = page.locator('.row[data-id]')
  await expect(rows).toHaveCount(4)
  for (const [index, level] of [1, 2, 2, 3].entries())
    await expect(rows.nth(index)).toHaveAttribute('aria-level', String(level))
  await expect(rows.nth(1).getByRole('link', { name: '资料' })).toHaveAttribute('href', 'https://example.org/docs')
})

test('从编辑中的正文拖过多行可选中整组，复制时保留空父节点', async ({ page, request }) => {
  const source = await add(request, '选区来源')
  const empty = await add(request, '', source)
  const child = await add(request, '原有子项', empty)
  const sibling = await add(request, '另一条笔记', source)
  const destination = await add(request, '复制目标')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/#node/' + source)
  await row(page, sibling).locator('.preview').click()
  await editor(page).press('Home')
  await editor(page).press('Shift+End')
  await expect(page.locator('.selection-tools')).toHaveCount(0)
  const from = (await editor(page).boundingBox())!
  const to = (await row(page, empty).locator('.preview').boundingBox())!
  await page.mouse.move(from.x + 8, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 8, to.y + to.height / 2, { steps: 15 })
  await page.mouse.up()
  for (const id of [empty, child, sibling])
    await expect(row(page, id)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('button', { name: '选择节点' })).toHaveCount(0)
  await expect(page.locator('.selection-tools')).toHaveCount(0)
  await expect(page.getByTitle('复制笔记内容')).toBeVisible()
  await page.keyboard.press('Control+c')
  const plain = await page.evaluate(() => navigator.clipboard.readText())
  expect(plain.replace(/\r/g, '')).toBe('- \n  - 原有子项\n- 另一条笔记\n')
  await page.goto('/#node/' + destination)
  await editor(page).press('Control+v')
  const rows = page.locator('.row[data-id]')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(1)).toHaveAttribute('aria-level', '2')
  await expect(rows.nth(2)).toHaveAttribute('aria-level', '1')
  const id = await rows.first().getAttribute('data-id')
  expect((await (await request.get('/api/nodes/' + id)).json()).content).toBe('')
})

test('WorkFlowy 空父节点的剪贴板格式保留空正文与子项层级', async ({ page, request }) => {
  const destination = await add(request, '空分支目标')
  await page.goto('/#node/' + destination)
  await editor(page).evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'dd')
    clipboardData.setData('text/html',
      '<!--StartFragment--><ul><li><div class="name"><span class="innerContentContainer">dd</span></div></li></ul><!--EndFragment-->',
    )
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  const rows = page.locator('.row[data-id]')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(1)).toHaveAttribute('aria-level', '2')
  const id = await rows.first().getAttribute('data-id')
  expect((await (await request.get('/api/nodes/' + id)).json()).content).toBe('')
  await page.reload()
  await expect(page.locator('.row[aria-level="2"]')).toContainText('dd')
})

test('Backspace 删除鼠标跨行选择和节点多选，整组可撤销', async ({ page, request }) => {
  const keep = await add(request, '保留笔记')
  const a = await add(request, '第一条')
  const child = await add(request, '第一条的子项', a)
  const b = await add(request, '第二条')
  await page.goto('/')
  await row(page, b).locator('.preview').waitFor()
  await page.evaluate(({ a, b }) => {
    const first = document.querySelector('[data-id="' + a + '"] .preview')!
    const last = document.querySelector('[data-id="' + b + '"] .preview')!
    window.getSelection()!.setBaseAndExtent(first, 0, last, last.childNodes.length)
  }, { a, b })
  async function checkDeletedAndUndo() {
    await page.keyboard.press('Backspace')
    for (const id of [a, child, b]) await expect(row(page, id)).toHaveCount(0)
    await expect(row(page, keep)).toBeVisible()
    await page.keyboard.press('Control+z')
    for (const id of [a, child, b]) await expect(row(page, id)).toBeVisible()
  }
  await checkDeletedAndUndo()
  await row(page, a).locator('.preview').click({ modifiers: ['Control'] })
  await row(page, b).locator('.preview').click()
  await checkDeletedAndUndo()
  await row(page, a).locator('.preview').click({ modifiers: ['Control'] })
  await page.keyboard.press('Backspace')
  await expect(row(page, a)).toHaveCount(0)
  await expect(row(page, child)).toHaveCount(0)
  await expect(row(page, b)).toBeVisible()
  await row(page, keep).locator('.preview').click()
  await editor(page).press('End')
  await editor(page).press('Backspace')
  await expect(editor(page)).toHaveText('保留笔')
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

async function openTags(page: Page) {
  await page.getByLabel('设置与工具').click()
  const groups = page.locator('.workspace-menu details.tag-group')
  await expect(groups).toHaveCount(2)
  for (const group of await groups.all()) {
    await group.locator('summary').press('Enter')
    await expect(group).toHaveAttribute('open', '')
  }
}

test('标签按 # 和 @ 分组，正文备注去重，与筛选和远程编辑同步', async ({ page, request }) => {
  const a = await add(request, '计划 #测试 #测试 @NTR @10:30')
  const b = await add(request, '复核 #测试 @ntr @10')
  const c = await add(request, '联系 ntr@example.org https://example.org/@NTR#测试')
  await request.patch('/api/nodes/' + a, { data: { note: '地点 @会议室-A @NTR #测试' } })
  await page.goto('/')
  await openTags(page)
  const groups = page.locator('.workspace-menu .tag-group')
  const topics = groups.first()
  const mentions = groups.nth(1)
  await expect(groups).toHaveCount(2)
  await expect(topics.locator('summary small')).toHaveText('1')
  await expect(mentions.locator('summary small')).toHaveText('4')
  const topic = topics.getByRole('button', { name: '#测试', exact: true })
  const person = mentions.getByRole('button', { name: /^@ntr$/i })
  await expect(topic.locator('small')).toHaveText('2')
  await expect(person.locator('small')).toHaveText('2')
  await expect(mentions.getByLabel('@会议室-A', { exact: true })).toBeVisible()
  await expect(row(page, c).locator('.tag')).toHaveCount(0)
  await topics.locator('summary').click()
  await expect(topic).toBeHidden()
  await expect(person).toBeVisible()
  await topics.locator('summary').click()
  await person.click()
  await openTags(page)
  await topic.click()
  await expect(page.getByLabel('搜索笔记')).toHaveValue(/^@ntr #测试$/i)
  await expect(row(page, c)).toHaveCount(0)
  await expect(page.locator('.row')).toHaveCount(2)
  await openTags(page)
  await expect(person).toHaveAttribute('aria-pressed', 'true')
  await expect(row(page, a).locator('.preview .tag-match')).toHaveText(['#测试', '#测试', '@NTR'])
  await expect(row(page, a).locator('.note .tag-match')).toHaveText(['@NTR', '#测试'])
  await expect(row(page, b).locator('.tag-match')).toHaveText(['#测试', '@ntr'])
  await mentions.getByRole('button', { name: '@10', exact: true }).click()
  await expect(row(page, b)).toBeVisible()
  await expect(row(page, a)).toHaveCount(0)
  await openTags(page)
  await mentions.getByRole('button', { name: '@10', exact: true }).click()
  await openTags(page)
  await mentions.getByRole('button', { name: '@10:30', exact: true }).click()
  await expect(row(page, a)).toBeVisible()
  await expect(row(page, b)).toHaveCount(0)
  await page.getByLabel('搜索笔记').fill('')
  await row(page, a).getByText('@10:30', { exact: true }).click()
  await expect(page.getByLabel('搜索笔记')).toHaveValue('@10:30')
  await expect(row(page, a).locator('.tag-match')).toHaveText('@10:30')
  await expect(row(page, a).locator('.tag-match')).toHaveCSS('background-color', 'rgb(255, 241, 138)')
  await row(page, a)
    .locator('.preview')
    .click({ position: { x: 5, y: 8 } })
  await expect(row(page, a).locator('.tiptap .tag-match')).toHaveText('@10:30')
  await row(page, a).locator('.tiptap .tag-match').click()
  await expect(page.getByLabel('搜索笔记')).toHaveValue('')
  await expect(page.locator('.tag-match')).toHaveCount(0)
  await openTags(page)
  await request.patch('/api/nodes/' + b, { data: { content: '已修改 @小林 #进度' } })
  await expect(person.locator('small')).toHaveText('1')
  await expect(topic.locator('small')).toHaveText('1')
  await expect(mentions.getByLabel('@小林', { exact: true })).toBeVisible()
  await expect(mentions.getByLabel('@10', { exact: true })).toHaveCount(0)
})

test('标签汇总不重复统计镜像，只读分享只汇总授权子树', async ({ page, request, browser }) => {
  const root = await add(request, '共享')
  const a = await add(request, '复盘 #会议 @小林', root)
  await add(request, '其他 #机密 @总部')
  expect(
    (await request.post('/api/mirrors', { data: { parent_id: null, target_node_id: a } })).ok(),
  ).toBeTruthy()
  const share = await (
    await request.post('/api/shares', { data: { root_node_id: root, permission: 'read' } })
  ).json()
  await page.goto('/')
  await openTags(page)
  await expect(page.locator('.workspace-menu .tags').getByLabel('@小林').locator('small')).toHaveText(
    '1',
  )
  const guest = await browser.newPage()
  try {
    await guest.goto(new URL('/share/' + share.token, page.url()).href)
    await expect(row(guest, a)).toBeVisible()
    await openTags(guest)
    const groups = guest.locator('.workspace-menu .tags')
    await expect(groups.getByLabel('@小林')).toBeVisible()
    await expect(groups.getByLabel('#会议')).toBeVisible()
    await expect(groups.getByLabel('@总部')).toHaveCount(0)
    await expect(groups.getByLabel('#机密')).toHaveCount(0)
  } finally {
    await guest.close()
  }
})

test('筛选仅高亮完整的正向标签，保留标签内部的文字样式', async ({ page, request }) => {
  const id = await add(request, '计划 #项目 #项目组 @小林 @小林子')
  const meta = { kind: 'bullet', marks: [{ style: 'bold', from: 4, to: 5 }] }
  expect((await request.patch('/api/nodes/' + id, { data: { meta } })).ok()).toBeTruthy()
  await page.goto('/')
  const note = row(page, id)
  await note.getByRole('button', { name: '#项目', exact: true }).click()
  await expect(note.locator('.tag-match')).toHaveText('#项目')
  await expect(note.locator('.tag-match .fmt-bold')).toHaveText('项')
  await page.getByLabel('搜索笔记').fill('@小林 -#归档')
  await expect(note.locator('.tag-match')).toHaveText('@小林')
  await page.getByLabel('搜索笔记').clear()
  await expect(note.locator('.tag-match')).toHaveCount(0)
  await expect(note.locator('.fmt-bold')).toHaveText('项')
})
