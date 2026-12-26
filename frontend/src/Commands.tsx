import { usePane } from './Panes'
import { hint } from './shortcuts'
import {
  Presentation,
  PanelRightOpen,
  MessageCircle,
  Heading2,
  Heading3,
  Code,
  ListOrdered,
} from 'lucide-react'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
} from 'react'
import {
  ArrowLeft,
  ArrowDownAZ,
  ArrowDownZA,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Camera,
  CalendarPlus,
  CalendarArrowUp,
  CalendarClock,
  CalendarRange,
  ArrowRight,
  ArrowRightToLine,
  Check,
  CheckCheck,
  CircleCheck,
  ClipboardPaste,
  Columns3,
  Copy,
  CopyPlus,
  Ellipsis,
  Files,
  Focus,
  Link2,
  ListTree,
  MapPin,
  MessageSquareText,
  Paperclip,
  Search,
  Trash2,
  Unlink,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  ancestors,
  ensureDay,
  bulk,
  copyBranch,
  flush,
  mirror,
  mutate,
  patch,
  report,
  request,
  saved,
  shareUrl,
  uploadAttachment,
  useStore,
  type Line,
  type Parent,
} from './store'
import { fixedLink, updateWorkspace } from './store'
import { LinkPanel, CopyAddress } from './Links'
import { activeLinkPosition } from './Editor'
import { useTasks } from './Tasks'
import { format as formatText } from './Formatting'
import { metadata, dayKey, type BlockKind } from './store'
import {
  CalendarDays,
  SquareCheck,
  Heading,
  Quote,
  Minus,
  Pilcrow,
  List,
  Bold,
  Italic,
  Highlighter,
  Palette as ColorIcon,
  LayoutTemplate,
  Repeat2,
} from 'lucide-react'
import { useNavigation } from './Navigation'
import { star } from './store'
import { Star, ListChecks, Link, ExternalLink, CornerDownLeft } from 'lucide-react'
import { MonthGrid } from './Calendar'
import type { Access } from './Access'
import type { Panel } from './Management'
import { nextWeekKey } from './query'
import { outline } from './formats'
import { copyOutline } from './outlineClipboard'

export interface Target {
  line: Line
  note: () => void
}
type Mode = 'types' | 'moveDay' | 'commands' | 'to' | 'here' | 'view' | 'move' | 'link'
interface Menu extends Target {
  dropdown?: boolean
  grouped?: boolean
  x: number
  y: number
  trigger?: string
  restore?: (literal?: string | null) => void
  offset?: number
  expected?: string
  initial?: Mode
}
interface Actions {
  copy: (id: string, ids?: string[]) => void
  permalink: (id: string) => void
  shareLink: (id: string) => void
  message: (text: string) => void
  activeKey?: string
  show: (menu: Menu) => void
  paste: (line: Line, data: DataTransfer | null) => boolean
  showLinks: (id: string) => void
  moveDay: (line: Line, day: string, noticeText?: string) => void
  marked: Set<string>
  editable: boolean
}
const Context = createContext<Actions | null>(null)
export const useCommands = () => useContext(Context)!

type Handle = Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'draggable' | 'onDragStart' | 'onDragEnd'>
export function More({ line, note, ...handle }: Target & Handle) {
  const { show, activeKey } = useCommands()
  const position = useRef<ReturnType<typeof activeLinkPosition>>(undefined)

  return (
    <button
      className="row-tool node-more"
      {...handle}
      title={handle.draggable ? '点击打开节点命令，拖动排序，按住 Shift 拖动创建镜像' : '节点命令'}
      aria-label={handle.draggable ? '节点命令，拖动排序' : '节点命令'}
      aria-haspopup="dialog"
      aria-expanded={activeKey === line.key}
      onPointerDown={(event) => {
        position.current = event.button === 0 ? activeLinkPosition(line) : undefined
      }}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect()
        const dropdown = !!e.currentTarget.closest('.row') && !matchMedia('(max-width: 760px)').matches
        show({ line, note, dropdown, x: dropdown ? box.left : box.right - 330, y: box.bottom,
          ...(e.detail ? position.current : undefined) })
        position.current = undefined
      }}
    >
      <Ellipsis />
    </button>
  )
}

interface Props {
  access: Access
  children: ReactNode
  childrenOf: (parent: Parent) => Line[]
  manage: (panel: Panel) => void
  zoom: (id: Parent) => void
  reveal: (parent: Parent, key: string) => void
}
const format = 'application/x-flowcore-mirror'
function copyToken(token: string, text: string) {
  // A synchronous copy event works on HTTP LANs. The opaque token is valid
  // only while this particular workspace is open. Other apps receive text.
  let written = false
  function copy(e: ClipboardEvent) {
    if (!e.clipboardData) return
    e.clipboardData.setData('text/plain', text)
    e.clipboardData.setData(format, token)
    e.preventDefault()
    written = true
  }
  document.addEventListener('copy', copy, true)
  try {
    return document.execCommand('copy') && written
  } catch {
    return false
  } finally {
    document.removeEventListener('copy', copy, true)
  }
}

export function removeLine(line: Line) {
  if (line.projected) return
  if (line.mirror) {
    if (confirm('仅移除此处的镜像？')) void mirror(line.mirror.id)
    return
  }
  void mutate('/' + line.id)
}

function copyAddress(value: string) {
  const field = document.createElement('textarea')
  field.value = value
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.append(field)
  field.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
  }
}

export function CommandHost(props: Props) {
  const {
    access: { editable, root_node_id: shared },
    childrenOf,
  } = props
  const { nodes, mirrors } = useStore()
  const [linkPanel, showLinks] = useState<string>()
  const [address, showAddress] = useState<{ url: string; external?: boolean }>()
  function permalink(id: string) {
    const url = fixedLink(id)
    if (copyAddress(url)) notify({ text: '已复制固定链接，访问仍需原有权限' })
    else showAddress({ url })
  }
  async function shareLink(id: string) {
    await saved()
    const link = await request<{ token: string }>('/api/shares/quick', 'POST', { root_node_id: id })
    const url = shareUrl(link.token)
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      if (!copyAddress(url)) {
        showAddress({ url, external: true })
        return
      }
    }
    notify({ text: '已复制只读分享链接' })
  }
  const [menu, open] = useState<Menu>()
  const [showClip, setShowClip] = useState(false)
  const { clip, remember, active: activePane } = usePane()
  const [notice, notify] = useState<{ text: string; goto?: () => void; undo?: () => void }>()
  const marked = useMemo(() => new Set(Array.from(mirrors.values(), (m) => m.target_node_id)), [mirrors])
  useEffect(() => {
    const timer = setTimeout(() => notify(undefined), notice?.undo ? 8000 : 4200)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (clip && !nodes.has(clip.id)) remember(undefined)
    if (menu && (!nodes.has(menu.line.id) || (menu.line.mirror && !mirrors.has(menu.line.mirror.id)))) {
      menu.restore?.()
      open(undefined)
    }
  }, [nodes, mirrors, menu, clip])
  function show(next: Menu) {
    const position = next.offset === undefined ? activeLinkPosition(next.line) : undefined
    flush()
    open({ ...next, ...position })
  }
  function copy(id: string, ids: string[] = []) {
    const token = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const written = copyToken(token, nodes.get(id)?.content || '未命名节点')
    remember({ id, ids, token, written })
    setShowClip(true)
    notify(undefined)
  }
  function create(
    target_node_id: string,
    parent_id: Parent,
    before_id: Parent = null,
    replace_id?: string,
  ) {
    void mirror(null, { target_node_id, parent_id, before_id, replace_id })
      .then(() => {
        if (parent_id && nodes.get(parent_id)?.is_collapsed) patch(parent_id, { is_collapsed: false })
        notify({ text: '已创建镜像', goto: () => props.zoom(parent_id) })
      })
      .catch(report)
  }
  function insert(line: Line, target: string) {
    const n = nodes.get(line.id)
    setShowClip(false)
    if (!n || !editable || line.projected) return
    if (n.id === shared) {
      create(target, n.id)
      return
    }
    const parent = line.mirror ? line.mirror.parent_id : n.parent_id
    const siblings = childrenOf(parent)
    const at = siblings.findIndex((l) => l.key === line.key)
    if (at < 0) return
    if (clip?.id === target && clip.ids.length > 1) {
      void bulk(
        clip.ids.map((id) => ({
          kind: 'mirror',
          id,
          position: { parent_id: parent, before_id: siblings[at + 1]?.key ?? null },
        })),
      )
      return
    }
    const blank =
      !n.last_comment &&
      !n.calendar_key &&
      !line.mirror &&
      n.id !== target &&
      !n.content &&
      !n.note &&
      !n.attachment_count &&
      !n.is_completed &&
      n.layout === 'list' &&
      !childrenOf(n.id).length &&
      !marked.has(n.id) &&
      !useStore.getState().outgoing.has(n.id) &&
      !useStore.getState().incoming.has(n.id)
    create(target, parent, blank ? n.id : (siblings[at + 1]?.key ?? null), blank ? n.id : undefined)
  }
  function paste(line: Line, data: DataTransfer | null) {
    if (!editable || !clip || line.projected || !nodes.has(clip.id)) return false
    if (data?.getData(format) !== clip.token && (clip.written || data?.types.length)) return false
    insert(line, clip.id)
    return true
  }
  const active = menu && nodes.get(menu.line.id)
  function moveDay(line: Line, day: string, noticeText?: string) {
    const node = useStore.getState().nodes.get(line.id)
    if (!editable || shared || line.projected || !node || node.calendar_key) return
    ensureDay(day, (target) => {
      const view = () => props.reveal(target, line.key)
      const parent = line.mirror ? line.mirror.parent_id : node.parent_id
      if (parent === target) {
        if (noticeText) notify({ text: '笔记已经在这一天', goto: view })
        else view()
      } else if (line.mirror) {
        const moved = mirror(line.mirror.id, { target_node_id: line.id, parent_id: target })
        if (noticeText)
          void moved.then(
            () => notify({ text: noticeText, goto: view }),
            () => {},
          )
      } else {
        void mutate('/move', { ids: [line.id], parent_id: target }, (_, undo) => {
          if (noticeText) notify({ text: noticeText, goto: view, undo })
          else view()
        })
      }
    })
  }
  function duplicate(line: Line) {
    void copyBranch(line, (node) => props.reveal(node.parent_id, node.id))
  }
  return (
    <Context.Provider
      value={{
        show,
        paste,
        copy,
        permalink,
        shareLink: (id) => void shareLink(id).catch(report),
        message: (text) => notify({ text }),
        marked,
        editable,
        showLinks,
        moveDay,
        activeKey: menu?.dropdown ? menu.line.key : undefined,
      }}
    >
      {props.children}
      {linkPanel && (
        <LinkPanel
          id={linkPanel}
          close={() => showLinks(undefined)}
          editable={editable}
          reveal={props.reveal}
        />
      )}
      {address && <CopyAddress {...address} close={() => showAddress(undefined)} />}

      {menu && active && (
        <Palette
          {...props}
          menu={menu}
          close={() => open(undefined)}
          copy={copy}
          create={create}
          insert={insert}
          permalink={permalink}
          showLinks={showLinks}
          moveDay={moveDay}
          duplicate={duplicate}
          clip={clip?.id}
        />
      )}
      {activePane && !menu && (notice || (clip && showClip)) && (
        <div className="command-notice" aria-live="polite">
          {notice ? (
            <>
              <span>{notice.text}</span>
              {notice.goto && (
                <button
                  onClick={() => {
                    notice.goto?.()
                    notify(undefined)
                  }}
                >
                  查看
                </button>
              )}
              {notice.undo && (
                <button
                  onClick={() => {
                    notice.undo?.()
                    notify(undefined)
                  }}
                >
                  撤销
                </button>
              )}
            </>
          ) : (
            <>
              <Copy />
              <span>
                {clip?.written
                  ? '在目标行按 Ctrl / ⌘ + V 或选「粘贴镜像」'
                  : '在目标行点 ··· 选择「粘贴镜像」'}
              </span>
            </>
          )}
          <button
            aria-label="关闭命令提示"
            onClick={() => (notice ? notify(undefined) : setShowClip(false))}
          >
            <X />
          </button>
        </div>
      )}
    </Context.Provider>
  )
}

interface Choice {
  id: string
  title: string
  name?: string
  aliases?: string
  icon: LucideIcon
  hint?: string
  action: () => void
  more?: boolean
  danger?: boolean
}
const compact = (s: string) => s.toLowerCase().replace(/[\s-]/g, '')
// Keep the keyboard palette flat and searchable. Group the pointer menu by task.
const menuGroups = [
  ['Types', 'Pane', 'Zoom In', 'List', 'Board', 'Present'],
  [
    'Remove from Inbox',
    'Complete',
    'Note',
    'Comment',
    'Date',
    'Color',
    'Link',
    'Backlinks',
    'Star',
    'Select',
  ],
  [
    'Move To',
    'Move Today',
    'Move Tomorrow',
    'Move Next Week',
    'Move Date',
    'Take Photo',
    'Upload File',
    'Files',
  ],
  ['Mirror To', 'Mirror', 'Mirror Here', 'Paste Mirror', 'View Mirrors', 'Detach Mirror', 'Duplicate'],
  ['Copy Outline', 'Share', 'Export', 'Permalink', 'Save Template', 'Template'],
  ['Remove Mirror', 'Delete'],
  ['Expand', 'Collapse', 'Sort A-Z', 'Sort Z-A'],
]
const titles = {
  types: '转换为',
  moveDay: '移到指定日期',
  link: '插入内部链接',
  commands: '节点命令',
  to: '镜像到',
  here: '在此插入镜像',
  view: '查看镜像位置',
  move: '移动到',
}
const placeholders = {
  types: '搜索节点类型',
  moveDay: '选择目标日期',
  link: '搜索要链接的节点',
  commands: '搜索命令',
  to: '搜索目标位置',
  here: '搜索原节点',
  view: '搜索位置',
  move: '搜索目标位置',
}

function Palette({
  menu,
  access: { editable, root_node_id: shared },
  childrenOf,
  manage,
  reveal,
  zoom,
  clip,
  permalink,
  showLinks,
  moveDay,
  duplicate,
  close,
  copy,
  create,
  insert,
}: Props & {
  menu: Menu
  permalink: (id: string) => void
  showLinks: (id: string) => void
  moveDay: Actions['moveDay']
  duplicate: (line: Line) => void
  close: () => void
  copy: (id: string) => void
  create: (id: string, parent: Parent) => void
  insert: (line: Line, target: string) => void
  clip?: string
}) {
  const [month, browse] = useState(() => dayKey())
  const [mode, setMode] = useState<Mode>(menu.initial ?? 'commands')
  const [query, setQuery] = useState('')
  const [index, select] = useState(0)
  const modal = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const tree = useStore()
  const { nodes, mirrors } = tree
  const { choose } = useNavigation()
  const pane = usePane()
  const task = useTasks()
  const { line, trigger } = menu
  const { id, mirror: ref, projected } = line
  const n = nodes.get(id)!
  const parent = ref ? ref.parent_id : n.parent_id
  const destinations = Array.from(mirrors.values()).filter((m) => m.target_node_id === id)
  const canPlace = !projected && editable
  const movable = canPlace && id !== shared
  const placing = id === shared ? id : parent
  function finish(restore = false, literal?: string) {
    modal.current?.close()
    close()
    if (restore) menu.restore?.(literal)
    else menu.restore?.(null)
  }
  function changeMode(m: Mode) {
    setMode(m)
    setQuery('')
    select(0)
    input.current?.focus()
  }
  function back() {
    if (mode === 'commands' || mode === menu.initial) finish(true)
    else changeMode('commands')
  }
  function run(fn: () => void) {
    return () => {
      finish()
      fn()
    }
  }
  const choices: Choice[] = []
  const add = (
    title: string,
    name: string,
    icon: LucideIcon,
    action: () => void,
    options: Partial<Choice> = {},
  ) => choices.push({ id: name, title, name, icon, action, ...options })
  const q = compact(query)
  function path(p: Parent) {
    return [
      shared ? '分享内容' : '全部笔记',
      ...ancestors(tree, p).map((n) => n.content || '未命名'),
    ].join('  ›  ')
  }
  const grouped = (menu.grouped || menu.dropdown) && !q && mode === 'commands'
  function attach(file?: File) {
    if (!file) return
    finish()
    void uploadAttachment(id, file).then(() => manage({ kind: 'attachments', node: id }), report)
  }
  function moveToDay(key: string) {
    if (!movable || shared || n.calendar_key) return
    finish()
    moveDay(line, key)
  }
  function foldBranch(collapsed: boolean) {
    const stack = [id]
    const actions = []
    while (stack.length) {
      const next = stack.pop()!
      const children = tree.childrenByParent.get(next)
      if (!children?.length) continue
      if (nodes.get(next)?.is_collapsed !== collapsed)
        actions.push({ kind: 'set', id: next, fields: { is_collapsed: collapsed } })
      if (actions.length > 500) return report('一次最多展开或折叠 500 个父节点，请分支操作')
      for (const child of children) stack.push(child)
    }
    if (actions.length) void bulk(actions)
  }
  function addTypes() {
    const types: [BlockKind, string, string, LucideIcon, string][] = [
      ['todo', '待办', 'Todo', SquareCheck, '任务 复选框 checkbox'],
      ['heading', '标题', 'Heading', Heading, '标题 h1'],
      ['heading2', '二级标题', 'Heading 2', Heading2, 'h2'],
      ['heading3', '三级标题', 'Heading 3', Heading3, 'h3'],
      ['code', '代码块', 'Code Block', Code, '代码'],
      ['number', '编号列表', 'Numbered List', ListOrdered, '数字'],
      ['paragraph', '段落', 'Paragraph', Pilcrow, '正文'],
      ['quote', '引用', 'Quote', Quote, '引用块'],
      ['divider', '分隔线', 'Divider', Minus, '分割线 horizontal'],
      ['bullet', '普通节点', 'Bullet', List, '还原'],
    ]
    for (const [kind, title, name, icon, aliases] of types)
      if (kind !== n.meta.kind)
        add(
          title,
          name,
          icon,
          run(() => metadata(id, { kind })),
          { aliases },
        )
  }
  if (mode === 'types') {
    if (editable) addTypes()
  } else if (mode === 'commands') {
    if (!trigger) {
      add(
        '在新窗格打开',
        'Pane',
        PanelRightOpen,
        run(() => pane.open(pane.count, id)),
      )
      add(
        '演示',
        'Present',
        Presentation,
        run(() => pane.present(id)),
        { hint: hint('present') },
      )
      if (editable && !shared && n.inbox && !ref && !projected)
        add(
          '移出收件箱',
          'Remove from Inbox',
          CheckCheck,
          run(() => void bulk([{ kind: 'inbox', id, active: false }])),
          { aliases: '整理 归档' },
        )
      if (editable || n.last_comment)
        add(
          n.last_comment ? '查看评论' : '添加评论',
          'Comment',
          MessageCircle,
          run(() => pane.comment(id)),
          { hint: pane.unread(id) ? '未读' : hint('comment'), aliases: '添加评论 查看评论' },
        )
    }
    if (canPlace && clip)
      add(
        '粘贴镜像',
        'Paste Mirror',
        ClipboardPaste,
        run(() => insert(line, clip)),
        { hint: nodes.get(clip)?.content },
      )
    if (editable) {
      add(n.note ? '编辑备注' : '备注', 'Note', MessageSquareText, run(menu.note), {
        aliases: 'beizhu 备注',
        hint: 'Shift ↵',
      })
      add(
        n.is_completed ? '取消完成' : '标记完成',
        'Complete',
        CircleCheck,
        run(() => patch(id, { is_completed: !n.is_completed })),
        { aliases: 'done 完成 wancheng', hint: 'Ctrl / ⌘ ↵' },
      )
    }
    if (editable)
      add('插入内部链接', 'Link', Link, () => changeMode('link'), {
        more: true,
        hint: '[[',
        aliases: '链接 lianjie',
      })
    const backlinks = tree.incoming.get(id)?.length
    if (backlinks || tree.outgoing.has(id))
      add(
        '链接与反向链接',
        'Backlinks',
        CornerDownLeft,
        run(() => showLinks(id)),
        { aliases: '反链 引用', hint: backlinks ? backlinks + ' 条反链' : undefined },
      )
    add(
      '复制笔记内容',
      'Copy Outline',
      Copy,
      run(() => void copyOutline(outline(useStore.getState(), id, true)).catch(report)),
      { aliases: '剪贴板 复制子项 大纲' },
    )
    add(
      '复制固定链接',
      'Permalink',
      ExternalLink,
      run(() => permalink(id)),
      { aliases: 'copy link 固定地址 复制内部链接', hint: hint('copyLink') },
    )
    if (destinations.length)
      add('查看镜像', 'View Mirrors', MapPin, () => changeMode('view'), {
        aliases: 'locations 位置',
        hint: destinations.length + 1 + ' 个位置',
        more: true,
      })
    if (canPlace) {
      add('镜像到', 'Mirror To', CopyPlus, () => changeMode('to'), {
        more: true,
        aliases: '创建镜像 jingxiangdao',
      })
      add('在此插入镜像', 'Mirror Here', Copy, () => changeMode('here'), {
        more: true,
        aliases: 'jingxiang here',
        hint: '((',
      })
      add(
        '复制镜像',
        'Mirror',
        ClipboardPaste,
        run(() => copy(id)),
        { aliases: 'copy mirror jingxiang', hint: hint('mirror') },
      )
    }
    if (!shared) {
      const pinned = tree.bookmarks.some((b) => b.kind === 'node' && b.value === id)
      add(
        pinned ? '取消收藏节点' : '收藏节点',
        'Star',
        Star,
        run(() => star('node', id)),
        { aliases: 'favorite 收藏' },
      )
    }
    if (movable && !ref)
      add(
        '多选节点',
        'Select',
        ListChecks,
        run(() => choose(id)),
        { aliases: '批量选择' },
      )
    if (editable) {
      if (grouped) add('转换为', 'Types', List, () => changeMode('types'), { more: true })
      else addTypes()

      add(
        '日期与重复',
        'Date',
        CalendarDays,
        run(() => task({ kind: 'date', id })),
        { aliases: '日期 设置时间', more: true },
      )
      add(
        '今天',
        'Today',
        CalendarDays,
        run(() => metadata(id, { date: dayKey() })),
      )
      add(
        '明天',
        'Tomorrow',
        CalendarDays,
        run(() => metadata(id, { date: dayKey(1) })),
      )
      add(
        '重复任务',
        'Repeat',
        Repeat2,
        run(() => task({ kind: 'date', id })),
      )
      if (n.content) {
        add(
          '加粗',
          'Bold',
          Bold,
          run(() => formatText(id, 'bold')),
        )
        add(
          '斜体',
          'Italic',
          Italic,
          run(() => formatText(id, 'italic')),
        )
        add(
          '高亮',
          'Highlight',
          Highlighter,
          run(() => formatText(id, 'highlight')),
        )
        add(
          '文字样式',
          'Color',
          ColorIcon,
          run(() => task({ kind: 'style', id })),
          { aliases: '颜色 格式 样式', more: true },
        )
      }
      if (!shared)
        add(
          n.meta.template ? '取消模板' : '设为模板',
          'Save Template',
          LayoutTemplate,
          run(() => metadata(id, { template: !n.meta.template })),
        )
      add(
        '使用模板',
        'Template',
        LayoutTemplate,
        run(() => task({ kind: 'template', parent: id })),
        { more: true },
      )
    }
    add(
      '导出节点',
      'Export',
      Download,
      run(() => manage({ kind: 'export', node: id })),
      {
        aliases: '富文本 markdown 纯文本 opml',
      },
    )
    if (movable && !shared && !n.calendar_key) {
      add('移到今天', 'Move Today', CalendarArrowUp, () => moveToDay(dayKey()))
      add('移到明天', 'Move Tomorrow', CalendarPlus, () => moveToDay(dayKey(1)))
      add('移到下周', 'Move Next Week', CalendarClock, () => moveToDay(nextWeekKey()))
      add('移到指定日期', 'Move Date', CalendarRange, () => changeMode('moveDay'), { more: true })
    }
    if (editable && !projected && !ref && tree.childrenByParent.has(id)) {
      add(
        '全部展开',
        'Expand',
        ChevronsUpDown,
        run(() => foldBranch(false)),
      )
      add(
        '全部折叠',
        'Collapse',
        ChevronsDownUp,
        run(() => foldBranch(true)),
      )
      const children = childrenOf(id)
      if (
        children.length > 1 &&
        children.length <= 500 &&
        !children.some((c) => c.mirror || nodes.get(c.id)?.calendar_key)
      ) {
        function sort(direction: number) {
          const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
          const ids = children
            .map((c) => c.id)
            .sort((a, b) => direction * order.compare(nodes.get(a)!.content, nodes.get(b)!.content))
          if (ids.some((key, i) => children[i].id !== key))
            void bulk(ids.map((child) => ({ kind: 'move', id: child, position: { parent_id: id } })))
        }
        add(
          '子项升序排列',
          'Sort A-Z',
          ArrowDownAZ,
          run(() => sort(1)),
        )
        add(
          '子项降序排列',
          'Sort Z-A',
          ArrowDownZA,
          run(() => sort(-1)),
        )
      }
    }
    if (movable && ref) {
      add(
        '解除镜像',
        'Detach Mirror',
        Unlink,
        run(() => {
          if (confirm('将这里的镜像转为独立副本？子项和附件会保留，此后与原节点分开编辑。'))
            void copyBranch(line, (node) => reveal(node.parent_id, node.id))
        }),
        { aliases: '拆分 取消镜像 脱离 独立' },
      )
      add(
        '移除镜像',
        'Remove Mirror',
        Trash2,
        run(() => void mirror(ref.id)),
        { danger: true, aliases: 'delete 删除镜像', hint: '仅此位置' },
      )
    }
    if (movable)
      add('移动到', 'Move To', ArrowRightToLine, () => changeMode('move'), {
        more: true,
        aliases: 'yidong',
        hint: hint('move'),
      })
    if (movable && !ref)
      add(
        '创建副本',
        'Duplicate',
        Files,
        run(() => duplicate(line)),
        { aliases: '复制节点 copy', hint: hint('duplicate') },
      )
    add(
      '进入节点',
      'Zoom In',
      Focus,
      run(() => zoom(id)),
    )
    if (editable) {
      const board = n.layout === 'board'
      add(
        board ? '大纲视图' : '看板视图',
        board ? 'List' : 'Board',
        board ? ListTree : Columns3,
        run(() => {
          patch(id, { layout: board ? 'list' : 'board' })
          zoom(id)
        }),
      )
    }
    if (editable && !trigger) {
      add('拍照', 'Take Photo', Camera, () => camera.current?.click())
      add('上传文件', 'Upload File', Paperclip, () => filePicker.current?.click())
    }
    if (editable || n.attachment_count)
      add(
        '节点附件',
        'Files',
        Paperclip,
        run(() => manage({ kind: 'attachments', node: id })),
        {
          aliases: 'file attach 上传 fujian',
          hint: n.attachment_count ? n.attachment_count + ' 个附件' : undefined,
        },
      )
    if (!shared)
      add(
        '分享节点',
        'Share',
        Link2,
        run(() => manage({ kind: 'shares', node: id })),
      )
    if (movable && !ref)
      add(
        '删除节点',
        'Delete',
        Trash2,
        run(() => removeLine(line)),
        { danger: true, hint: hint('remove') },
      )
  } else if (mode === 'link') {
    for (const target of nodes.values()) {
      if (target.id === id || (q && !compact(target.content + ' ' + target.note).includes(q))) continue
      choices.push({
        id: target.id,
        title: target.content || '未命名节点',
        hint: path(target.parent_id),
        aliases: target.note,
        icon: Link,
        action: run(
          () =>
            void updateWorkspace('links', 'POST', {
              source: id,
              target: target.id,
              offset: menu.offset ?? n.content.length,
              expected: menu.expected,
            }),
        ),
      })
      if (choices.length >= 100) break
    }
  } else if (mode === 'view') {
    for (const loc of [null, ...destinations]) {
      const p = loc ? loc.parent_id : n.parent_id
      const key = loc?.id ?? id
      const current = key === (ref?.id ?? id)
      const order = childrenOf(p).findIndex((l) => l.key === key) + 1
      choices.push({
        id: key,
        title: path(p),
        icon: current ? Check : loc ? Copy : MapPin,
        hint: (loc ? '镜像' : '原节点') + ' · 第 ' + order + ' 项' + (current ? ' · 当前位置' : ''),
        action: run(() => reveal(p, key)),
      })
    }
  } else if (mode !== 'moveDay') {
    function choose(p: Parent) {
      if (mode === 'here' && p) insert(line, p)
      else if (mode === 'to') create(id, p)
      else if (ref) void mirror(ref.id, { target_node_id: id, parent_id: p })
      else void mutate('/move', { ids: [id], parent_id: p })
    }
    if (!shared && mode !== 'here')
      choices.push({ id: 'root', title: '全部笔记', icon: ListTree, action: run(() => choose(null)) })
    // Walk both kinds of edges in the correct direction. The server repeats
    // the check in the write transaction for changes made by collaborators.
    const reverse = mode === 'here'
    const blocked = new Set<string>()
    const stack = reverse ? (placing ? [placing] : []) : [id]
    const incoming = new Map<string, string[]>()
    if (reverse)
      for (const m of mirrors.values()) {
        if (!m.parent_id) continue
        const group = incoming.get(m.target_node_id) ?? []
        group.push(m.parent_id)
        incoming.set(m.target_node_id, group)
      }
    while (stack.length) {
      const key = stack.pop()!
      if (blocked.has(key)) continue
      blocked.add(key)
      if (reverse) {
        const p = nodes.get(key)?.parent_id
        if (p) stack.push(p)
        for (const other of incoming.get(key) ?? []) stack.push(other)
      } else for (const row of childrenOf(key)) stack.push(row.id)
    }
    for (const item of nodes.values()) {
      if (blocked.has(item.id) || (!n.content && item.id === id)) continue
      const title = item.content || '未命名节点'
      if (q && !compact(title + ' ' + item.note).includes(q)) continue
      choices.push({
        id: item.id,
        title,
        icon: reverse ? Copy : ArrowRightToLine,
        hint: path(item.parent_id),
        aliases: item.note,
        action: run(() => choose(item.id)),
      })
      if (choices.length >= 100) break
    }
  }

  const ordered = grouped
    ? menuGroups.flatMap((group) => group.flatMap((name) => choices.filter((c) => c.name === name)))
    : choices
  const results = ordered.filter(
    (c) =>
      !q ||
      [c.name, c.title, c.aliases, c.hint].some(
        (x) =>
          x &&
          (mode !== 'commands' || q.length >= 3 ? compact(x).includes(q) : x.toLowerCase().includes(q)),
      ),
  )
  function score(c: Choice) {
    if (mode === 'commands' && q === 'mirror' && c.name === 'Mirror') return 0
    if ([c.name, c.title].some((x) => x && compact(x) === q)) return 1
    if ([c.name, c.title].some((x) => x && compact(x).startsWith(q))) return 2
    return 3
  }
  if (q) results.sort((a, b) => score(a) - score(b))
  const active = Math.min(index, Math.max(0, results.length - 1))
  const literal = trigger && mode === (menu.initial ?? 'commands')
  const pasteText = () => finish(true, trigger + query)
  useLayoutEffect(() => {
    const el = modal.current!
    el.showModal()
    input.current?.focus({ preventScroll: true })
    const vp = window.visualViewport
    function position() {
      const width = vp?.width ?? innerWidth
      const height = vp?.height ?? innerHeight
      const mobile = width <= 760
      const above = menu.y > height * 0.55
      el.style.maxHeight =
        (mobile
          ? Math.min(height - 10, 475)
          : Math.min(
              menu.dropdown ? 1050 : 460,
              Math.max(180, above ? menu.y - 42 : height - menu.y - 20),
            )) + 'px'
      el.style.left = (mobile ? 0 : Math.min(Math.max(10, menu.x), width - el.offsetWidth - 10)) + 'px'
      el.style.top =
        (vp?.offsetTop ?? 0) +
        (mobile
          ? height - el.offsetHeight
          : above
            ? Math.max(8, menu.y - el.offsetHeight - 32)
            : menu.y + 4) +
        'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(el)
    vp?.addEventListener('resize', position)
    vp?.addEventListener('scroll', position)
    return () => {
      observer.disconnect()
      vp?.removeEventListener('resize', position)
      vp?.removeEventListener('scroll', position)
    }
  }, [menu])
  useLayoutEffect(() => {
    modal.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, mode, query])
  return (
    <dialog
      className={
        'palette' + (menu.dropdown ? ' node-dropdown' : '') + (mode === 'moveDay' ? ' move-day' : '')
      }
      ref={modal}
      aria-label={titles[mode]}
      onCancel={(e) => {
        e.preventDefault()
        back()
      }}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return
        const b = e.currentTarget.getBoundingClientRect()
        if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
          finish(true)
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) {
          e.stopPropagation()
          if (e.key === 'Escape') e.preventDefault()
          return
        }
        if (mode === 'moveDay' && e.key !== 'Escape') return
        switch (e.key) {
          case 'Escape':
            e.preventDefault()
            back()
            break
          case 'ArrowDown':
          case 'ArrowUp':
            e.preventDefault()
            if (results.length)
              select((active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            break
          case 'Enter':
          case 'Tab':
            e.preventDefault()
            if (results[active]) results[active].action()
            else if (literal) pasteText()
            break
          case 'Backspace':
            if (!query) {
              e.preventDefault()
              back()
            }
            break
        }
      }}
    >
      {editable && mode === 'commands' && !trigger && (
        <>
          <input
            ref={camera}
            aria-label="拍照上传"
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(event) => attach(event.currentTarget.files?.[0])}
          />
          <input
            ref={filePicker}
            aria-label="选择附件"
            type="file"
            hidden
            onChange={(event) => attach(event.currentTarget.files?.[0])}
          />
        </>
      )}
      <div className="palette-bar">
        {mode !== 'commands' ? (
          <button onClick={back} aria-label="返回">
            <ArrowLeft />
          </button>
        ) : trigger ? (
          <b>{trigger}</b>
        ) : (
          <Search />
        )}
        {mode === 'moveDay' ? (
          <span className="flex-1">{titles[mode]}</span>
        ) : (
          <input
            autoFocus
            ref={input}
            role="combobox"
            aria-controls="command-list"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={results.length ? 'choice-' + active : undefined}
            aria-label={placeholders[mode]}
            placeholder={placeholders[mode]}
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              const next = e.target.value
              if (
                literal &&
                mode === 'commands' &&
                /[\\/]/.test(next) &&
                !(e.nativeEvent as InputEvent).isComposing
              ) {
                finish(true, trigger + next)
                return
              }
              setQuery(next)
              select(0)
            }}
          />
        )}
        <button onClick={() => finish(true)} aria-label="关闭命令">
          <X />
        </button>
      </div>
      {mode === 'moveDay' ? (
        <div className="journal-picker">
          <MonthGrid day={month} browse={browse} pick={moveToDay} />
        </div>
      ) : (
        <>
          {mode !== 'commands' && (
            <div className="palette-heading">
              {titles[mode]}
              <span className="truncate">{n.content || '空白节点'}</span>
            </div>
          )}
          <div
            role="listbox"
            id="command-list"
            className={'choices ' + (mode === 'commands' ? '' : 'locations')}
          >
            {results.map((c, i) => (
              <button
                key={c.id}
                data-divider={
                  (grouped &&
                    i > 0 &&
                    !menuGroups.some((g) => g.includes(c.name!) && g.includes(results[i - 1].name!))) ||
                  undefined
                }
                role="option"
                aria-label={c.title}
                id={'choice-' + i}
                aria-selected={i === active}
                tabIndex={-1}
                title={[c.title, c.name, c.hint].filter(Boolean).join(' · ')}
                className={c.danger ? 'danger' : ''}
                onMouseDown={(e) => e.preventDefault()}
                onPointerMove={(e) => {
                  if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) select(i)
                }}
                onClick={c.action}
              >
                <c.icon />
                <span className="option-text">
                  <span>{c.title}</span>
                  {c.name && <small>{c.name}</small>}
                  {!c.name && c.hint && <small>{c.hint}</small>}
                </span>
                {c.name && c.hint && <kbd>{c.hint}</kbd>}
                {c.more && <ArrowRight />}
              </button>
            ))}
            {!results.length && (
              <div className="command-empty">
                {mode === 'commands' ? '没有匹配的命令' : '没有可选的节点'}
              </div>
            )}
          </div>
          {mode === 'commands' && !trigger && !q && n.created_at && n.updated_at && (
            <dl className="command-timestamps">
              <div>
                <dt>最后修改</dt>
                <dd>{new Date(n.updated_at * 1000).toLocaleString()}</dd>
              </div>
              <div>
                <dt>创建时间</dt>
                <dd>{new Date(n.created_at * 1000).toLocaleString()}</dd>
              </div>
            </dl>
          )}
        </>
      )}
      {literal && (
        <button className="as-text" onClick={pasteText}>
          <span className="truncate">
            保留为文字 “{trigger}
            {query}”
          </span>
        </button>
      )}
    </dialog>
  )
}

export function Incoming({ id }: { id: string }) {
  const { showLinks } = useCommands()
  const count = useStore((s) => s.incoming.get(id)?.length ?? 0)
  const outgoing = useStore((s) => s.outgoing.get(id)?.length ?? 0)
  const label = count ? '查看反向链接' : '管理内部链接'
  return count || outgoing ? (
    <button
      className="back-count"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        showLinks(id)
      }}
    >
      {count ? <CornerDownLeft /> : <Link />}
      {count || outgoing}
    </button>
  ) : null
}
