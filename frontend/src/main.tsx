import { WorkspaceMenu } from './WorkspaceMenu'
import { WebLinks } from './WebLinks'
import { hint } from './shortcuts'
import { Capture } from './Capture'
import { SearchFilters } from './SearchFilters'
import { searchParts, toggleTerm } from './query'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  CalendarRange,
  Menu,
  ArrowDownToLine,
  Ellipsis,
  Check,
  Settings,
  Columns3,
  Radio,
  ChevronRight,
  FileText,
  FileUp,
  House,
  Inbox,
  ListTree,
  MessageCircle,
  Pencil,
  Paperclip,
  PanelLeft,
  Plus,
  Search,
  Share2,
  X,
} from 'lucide-react'
import {
  ancestors,
  dayKey,
  ensureDay,
  journalIndex,
  flatten,
  flush,
  entries,
  patch,
  type Layout,
  mutate,
  report,
  search,
  useStore,
  type Parent,
} from './store'
import Editor, { type Selection } from './Editor'
import { parseMarkdown, parseOpml } from './formats'
import Outline, { Note, Preview, previewSelection } from './Outline'
import { LinkedText } from './Links'
import { YouTubePreviews } from './YouTube'
import { attachmentDropTarget, ImageAttachments } from './ImageAttachments'
import { Gate, type Access } from './Access'
import type { Panel as Manager } from './Management'
import './style.css'
import './management.css'
import { Navigation, Library, StarButton, NavArrows, UndoButtons } from './Navigation'
import {
  Calendar,
  CalendarPath,
  DayHeading,
  DayStrip,
  calendarIndex,
  caption as dayCaption,
  validDay,
  type CalendarPage,
} from './Calendar'
import { TaskHost, TemplateButton } from './Tasks'
import { CalendarDays } from 'lucide-react'
import { CommandHost, Incoming } from './Commands'
import { DeleteNotice } from './Trash'
import './views.css'
import './commands.css'
import '@fontsource/courier-prime/latin-400.css'
import '@fontsource/courier-prime/latin-700.css'
import 'lxgw-wenkai-webfont/lxgwwenkai-light.css'
import 'lxgw-wenkai-webfont/lxgwwenkai-regular.css'
import 'lxgw-wenkai-webfont/lxgwwenkai-bold.css'
import './workspace.css'

import { Panes, PaneButtons, usePane } from './Panes'
import { KeyboardActions } from './KeyboardActions'
import { trialWritingFont, type WritingFont } from './appearance'
const Board = lazy(() => import('./Board'))
const Management = lazy(() => import('./Management').then(({ Management }) => ({ default: Management })))

type Panel = 'files'
function Dialog({
  root,
  close,
  imported,
  exportPage,
}: {
  root: Parent
  close: () => void
  imported: () => void
  exportPage: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function read(value: File) {
    setBusy(true)
    try {
      const text = await value.text()
      const rows = /\.(opml|xml)$/i.test(value.name) ? parseOpml(text) : parseMarkdown(text)
      await mutate('/import', { parent_id: root, rows })
      imported()
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
      close()
    }
  }
  return (
    <dialog ref={ref} onCancel={close} aria-label={'导入与导出'}>
      <div className="flex items-center justify-between">
        <h2>{'导入与导出'}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      <p>文件在本地解析，导入的节点会追加到{root ? '当前节点下' : '大纲末尾'}。</p>
      <input
        type="file"
        hidden
        accept=".opml,.xml,.md,.markdown"
        ref={file}
        onChange={(e) => {
          const value = e.target.files?.[0]
          if (value) void read(value)
        }}
      />
      <button className="upload" disabled={busy} onClick={() => file.current?.click()}>
        <FileUp />
        {busy ? '正在导入…' : '选择 OPML 或 Markdown 文件'}
      </button>
      <button className="secondary mt-4" disabled={busy} onClick={exportPage}>
        <ArrowDownToLine />
        导出{root ? '当前笔记' : '全部笔记'}
      </button>
    </dialog>
  )
}

const narrow = () => window.matchMedia('(max-width: 760px)').matches
const completed = 'is:completed'
const empty = new Set<string>()
function App({ access }: { access: Access }) {
  const [manager, setManager] = useState<Manager | null>(null)
  const { editable, root_node_id: shared, user } = access
  const [font, setFont] = useState<WritingFont>(() =>
    user?.is_trial ? trialWritingFont() : (user?.writing_font ?? 'wenkai'),
  )
  useLayoutEffect(() => {
    document.documentElement.dataset.writingFont = font
    return () => {
      delete document.documentElement.dataset.writingFont
    }
  }, [font])
  const home = shared ? '分享内容' : '全部笔记'
  function manage(value: Manager) {
    flush()
    setManager(value)
    if (narrow()) setSidebar(false)
  }
  const tree = useStore()
  const { nodes, childrenByParent, ready, syncing, pending, dirty, error, recovery } = tree
  const [focused, setRoot] = useState<Parent>(null)
  const [navigationInitialized, initializeNavigation] = useState(false)
  const root = focused ?? shared ?? null
  const [titleSelection, setTitleSelection] = useState<Selection>()
  const [sharedNoteEditing, setSharedNoteEditing] = useState(false)
  const [selected, select] = useState<Selection | null>(null)
  const pane = usePane()
  const { sidebar, setSidebar, slot } = pane
  const active = useRef(pane.active)
  active.current = pane.active
  slot.go = zoom
  const [panel, setPanel] = useState<Panel | null>(null)
  const [hidden, setHidden] = useState(localStorage.getItem('hideCompleted') === '1')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<{ q: string; ids: Set<string> }>()
  const input = useRef<HTMLInputElement>(null)
  const capture = useRef<() => void>(null)
  const newColumn = useRef<() => void>(null)
  const [draft, onDraft] = useState(false)
  const [searchOpen, showSearch] = useState(false)
  const q = query.trim()
  const searching = q.length > 0
  const matches = searching ? (results?.q === q ? results.ids : empty) : undefined
  const activeTerms = searchParts(q).words.map((t) => t.toLowerCase())
  const showCompleted = activeTerms.includes(completed)
  const inbox = !shared && !root && q === 'is:inbox'
  // Explicit completed searches start visible without changing the saved outline preference.
  const [hideResults, setHideResults] = useState(false)
  const hide = showCompleted ? hideResults : hidden
  const completedLabel = hide ? '显示已完成' : '隐藏已完成'
  const [popup, setPopup] = useState<'settings' | 'view'>()
  const [highlight, setHighlight] = useState<string>()
  function reveal(parent: Parent, key: string) {
    zoom(parent)
    const latest = useStore.getState()
    const id = latest.mirrors.get(key)?.target_node_id ?? key
    if (hidden && latest.nodes.get(id)?.is_completed) setHidden(false)
    setHighlight(key)
  }
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(undefined), 2500)
    return () => clearTimeout(timer)
  }, [highlight])
  useEffect(() => {
    if (!popup) return
    function outside(e: PointerEvent) {
      if (!(e.target as Element).closest('.popup-anchor')) setPopup(undefined)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [popup])
  const [expanded, setExpanded] = useState(new Set<string>())
  const topKey = 'flowcore.view.' + user?.id
  const [topView, setTopView] = useState<Layout>(() =>
    localStorage.getItem(topKey) === 'board' ? 'board' : 'list',
  )
  const [viewer, setViewer] = useState<Record<string, Layout>>({})
  const layoutNode = root ?? shared ?? null
  const layout = layoutNode ? (viewer[layoutNode] ?? nodes.get(layoutNode)?.layout ?? 'list') : topView
  const [page, showCalendar] = useState<CalendarPage>()
  const navigationId = useRef(0)
  const waitingForRoute = useRef(false)
  const calendar = page?.mode === 'day' ? undefined : page
  const journals = useMemo(() => journalIndex(nodes), [nodes])
  const period = root && nodes.get(root)?.calendar_key
  const journal =
    !searching && !calendar && period?.length === 10 && journals.get(period)?.id === root
      ? period
      : undefined
  const isCalendar = !!calendar
  const day = calendar?.mode === 'agenda' ? calendar.day : undefined
  const month = calendar?.mode === 'month'
  const dates = useMemo(
    () => (isCalendar ? calendarIndex({ nodes, childrenByParent }, layoutNode, hide) : undefined),
    [nodes, childrenByParent, layoutNode, hide, isCalendar],
  )
  const board = !calendar && !searching && layout === 'board'
  function switchView(next: Layout) {
    if (calendar) zoom(root)
    flush()
    select(null)
    if (!layoutNode) {
      setTopView(next)
      localStorage.setItem(topKey, next)
    } else if (editable) patch(layoutNode, { layout: next })
    else setViewer({ ...viewer, [layoutNode]: next })
  }
  const childrenOf = useMemo(
    () => entries({ nodes, childrenByParent }, tree.mirrors),
    [nodes, childrenByParent, tree.mirrors],
  )
  const dailyChildren = useMemo(() => {
    if (!day || !dates) return childrenOf
    return (id: Parent) => {
      if (!id) return dates.roots.get(day)?.map((row) => ({ ...row })) ?? []
      return childrenOf(id).filter((row) => {
        const date = nodes.get(row.id)?.meta.date
        return !date || date === day
      })
    }
  }, [dates, day, nodes, childrenOf])
  const lines = useMemo(
    () =>
      board || month
        ? []
        : flatten(
            { nodes, childrenByParent },
            day ? null : root,
            hide,
            matches,
            dailyChildren,
            expanded,
          ),
    [board, month, nodes, childrenByParent, root, day, hide, matches, dailyChildren, expanded],
  )
  const path = ancestors(tree, root)
  const current = root ? nodes.get(root) : null
  const showsNoteTitle = !!current && !searching && !calendar && !current.calendar_key
  const canEditTitle = editable && showsNoteTitle
  function editTitle(selection: Selection) {
    select(null)
    setSharedNoteEditing(false)
    setTitleSelection(selection)
  }
  function finishTitle(editNote = false) {
    flush()
    setTitleSelection(undefined)
    if (editNote) setSharedNoteEditing(true)
  }
  const firstChild =
    !!current &&
    editable &&
    !calendar &&
    !board &&
    !searching &&
    !journal &&
    !lines.length &&
    !childrenOf(root).length
  const noteName = current?.content.trim() || (root ? '未命名节点' : '')
  const label = noteName || home
  const heading = month
    ? root
      ? label + ' · 日历'
      : 'Calendar'
    : searching
      ? ({
          [completed]: '已完成',
          'is:inbox': '收件箱',
          'date:today': '今天',
          'date:tomorrow': '明天',
          'date:overdue': '逾期',
        }[q] ?? '搜索结果')
      : label
  const tabLabel = day ? dayCaption(day) : month ? heading : noteName || heading
  useEffect(() => {
    if (!pane.active || !ready) return
    const previous = document.title
    document.title = tabLabel + ' - FlowCore'
    return () => {
      document.title = previous
    }
  }, [pane.active, ready, tabLabel])

  function focusSearch() {
    if (narrow())
      flushSync(() => {
        setSidebar(false)
        showSearch(true)
      })
    input.current?.focus()
    input.current?.select()
  }
  function filter(value: string) {
    navigationId.current++
    if (slot.hash?.startsWith('#calendar/')) {
      slot.hash = root ? '#node/' + root : ''
      if (active.current) history.pushState(null, '', location.pathname + slot.hash)
    }
    showCalendar(undefined)
    flush()
    select(null)
    setTitleSelection(undefined)
    setSharedNoteEditing(false)
    if (!value) showSearch(false)
    setHideResults(false)
    setQuery(value)
    if (narrow()) setSidebar(false)
  }
  function filterTag(value: string) {
    filter(value ? toggleTerm(q, value) : '')
  }
  function zoom(id: Parent, page?: CalendarPage, restoredQuery = '') {
    const request = ++navigationId.current
    if (page?.mode === 'day' && !shared) {
      const key = page.today ? dayKey() : page.day
      if (!validDay(key)) return
      ensureDay(key, (target) => {
        if (request === navigationId.current) navigate(target, { ...page, day: key }, restoredQuery)
      })
      return
    }
    navigate(id, page?.mode === 'day' ? { ...page, mode: 'agenda' } : page, restoredQuery)
  }
  function navigate(id: Parent, page?: CalendarPage, restoredQuery = '') {
    waitingForRoute.current = false
    flush()
    select(null)
    setTitleSelection(undefined)
    setSharedNoteEditing(false)
    setQuery(restoredQuery)
    setHideResults(false)
    setPopup(undefined)
    showSearch(false)
    if (narrow()) setSidebar(false)
    showCalendar(page)
    const hash = page?.today
      ? '#calendar/today'
      : page
        ? '#calendar/' + page.mode + '/' + page.day + (id && page.mode !== 'day' ? '/' + id : '')
        : id
          ? '#node/' + id
          : ''
    slot.hash = hash
    if (active.current && location.hash !== hash) history.pushState(null, '', location.pathname + hash)
    setHighlight(undefined)
    setRoot(id === shared ? null : id)
    initializeNavigation(true)
  }
  function today() {
    zoom(null, { mode: shared ? 'agenda' : 'day', day: dayKey(), today: true })
  }
  function open(value: Panel) {
    flush()
    setPanel(value)
    if (narrow()) setSidebar(false)
  }
  function add() {
    const parent_id = layoutNode
    const date = calendar?.day
    if (date) {
      void mutate('/import', { parent_id, rows: [{ depth: 0, meta: { date } }] }, (id) => {
        if (month) zoom(root, { mode: 'agenda', day: date })
        if (id) select({ id })
      })
      return
    }
    if (board) {
      newColumn.current?.()
      return
    }
    void mutate('', { parent_id }, (id) => {
      if (!journal) filter('')
      if (id) select({ id })
    })
  }

  useEffect(() => {
    if (!ready) return
    function follow() {
      if (!active.current) return
      if (location.hash === '#calendar/today') {
        if (!shared && syncing && !journals.has(dayKey())) missingRoute()
        else today()
        return
      }
      const cal = location.hash.match(
        /^#calendar\/(day|agenda|month)\/(\d{4}-\d{2}-\d{2})(?:\/([0-9a-f-]+))?$/,
      )
      if (cal && validDay(cal[2])) {
        if (cal[3] && !useStore.getState().nodes.has(cal[3])) missingRoute()
        else if (cal[1] === 'day' && !cal[3] && !shared && syncing && !journals.has(cal[2])) missingRoute()
        else
          zoom(cal[3] ?? null, {
            mode: cal[1] === 'month' ? 'month' : cal[1] === 'day' && !cal[3] ? 'day' : 'agenda',
            day: cal[2],
          })
        return
      }
      const id = location.hash.match(/^#node\/([0-9a-f-]+)$/i)?.[1]
      if (!id) {
        if (!location.hash) zoom(null)
        return
      }
      if (useStore.getState().nodes.has(id)) zoom(id)
      else missingRoute()
    }
    function missingRoute() {
      if (syncing) waitingForRoute.current = true
      else report('该节点已删除或不在当前访问范围内')
    }
    if (!navigationInitialized || waitingForRoute.current) {
      waitingForRoute.current = false
      if (slot.initial === undefined) follow()
      else zoom(slot.initial)
    }
    window.addEventListener('hashchange', follow)
    return () => window.removeEventListener('hashchange', follow)
  }, [ready, syncing])
  useEffect(() => {
    if (!page?.today) return
    const currentDay = page.day
    function checkDay() {
      if (currentDay !== dayKey() && slot.hash === '#calendar/today') today()
    }
    const interval = window.setInterval(checkDay, 60000)
    document.addEventListener('visibilitychange', checkDay)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', checkDay)
    }
  }, [page?.today, page?.day])
  function toggleCompleted() {
    if (showCompleted) {
      setHideResults(!hideResults)
      return
    }
    setHidden(!hidden)
    localStorage.setItem('hideCompleted', hidden ? '0' : '1')
  }
  function toggleRef(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }
  function escape() {
    if (popup) {
      setPopup(undefined)
      return
    }
    if (document.activeElement === input.current) {
      filter('')
      input.current?.blur()
    } else focusSearch()
  }
  useEffect(() => {
    if (root && ready && !syncing && !nodes.has(root)) setRoot(null)
    if (selected && !nodes.has(selected.id)) select(null)
  }, [nodes, root, ready, syncing, selected])

  useEffect(() => {
    if (!q) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const ids = await search(q, controller.signal)
        if (!controller.signal.aborted) setResults({ q, ids })
      } catch (e) {
        if (!controller.signal.aborted) report(e)
      }
    }, 100)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [q, nodes, dirty, pending])

  return (
    <Navigation
      access={access}
      root={root}
      query={q}
      calendar={page}
      lines={lines}
      hide={hide}
      zoom={zoom}
      search={(v, scope = null) => {
        zoom(scope)
        filter(v)
      }}
    >
      <TaskHost>
        <CommandHost access={access} childrenOf={childrenOf} manage={manage} zoom={zoom} reveal={reveal}>
          <>
            <KeyboardActions
              select={select}
              today={today}
              toggleCompleted={toggleCompleted}
              escape={escape}
              reveal={reveal}
              exportPage={(node) => manage({ kind: 'export', node })}
              toggleRef={toggleRef}
              expanded={expanded}
              childrenOf={childrenOf}
            />
            {pane.active &&
              sidebar &&
              pane.sidebarHost &&
              createPortal(
                <>
                  <button className="shade" aria-label="收起导航" onClick={() => setSidebar(false)} />
                  <aside>
                    <button
                      className="close-drawer"
                      aria-label="关闭侧栏"
                      onClick={() => setSidebar(false)}
                    >
                      <ArrowLeft />
                    </button>
                    <nav>
                      {!shared && (
                        <button
                          className={inbox ? 'active' : ''}
                          onClick={() => {
                            zoom(null)
                            filter('is:inbox')
                          }}
                        >
                          <Inbox />
                          收件箱
                        </button>
                      )}
                      <button
                        className={(journal ?? day) === dayKey() ? 'active' : ''}
                        title={'今天 · ' + hint('today')}
                        aria-keyshortcuts={hint('today').replace('Ctrl', 'Control')}
                        onClick={today}
                      >
                        <CalendarRange />
                        今天
                      </button>
                    </nav>
                    <div className="library-scroll min-h-0 overflow-auto">
                      <div className="side-content">
                        <Library />
                      </div>
                      {editable && ready && (
                        <button
                          className="drawer-add"
                          onClick={() => {
                            if (narrow()) setSidebar(false)
                            add()
                          }}
                        >
                          <Plus />
                          {board ? '新建看板列' : '新建条目'}
                        </button>
                      )}
                    </div>
                  </aside>
                </>,
                pane.sidebarHost,
              )}
            <main className={'min-w-0 flex-1 flex flex-col' + (journal ? ' journal' : '')}>
              <header className={searchOpen || query ? 'search-visible' : ''}>
                <div className="dock">
                  <button
                    className="icon"
                    title="切换侧栏"
                    aria-label="切换侧栏"
                    onClick={() => setSidebar(!sidebar)}
                  >
                    <PanelLeft className="desktop-only" />
                    <Menu className="mobile-only" />
                  </button>
                  <NavArrows initialized={navigationInitialized} restore={zoom} />
                  <button
                    className="mobile-only"
                    aria-label={board ? '新建看板列' : '新增条目'}
                    disabled={!editable || !ready}
                    onClick={add}
                  >
                    <Plus />
                  </button>
                  <button className="mobile-only" aria-label="今日日历" onClick={today}>
                    <CalendarRange />
                  </button>
                  <button className="mobile-only" aria-label="打开搜索" onClick={focusSearch}>
                    <Search />
                  </button>
                </div>
                <div className="crumbs flex items-center min-w-0 flex-1">
                  <button onClick={() => zoom(null)} aria-label="返回全部笔记">
                    <House />
                    {!calendar && !journal && <span>{home}</span>}
                  </button>
                  {path.map((p) => (
                    <div className="crumb" key={p.id}>
                      <ChevronRight />
                      <button onClick={(e) => (e.altKey ? pane.open(pane.count, p.id) : zoom(p.id))}>
                        {p.calendar_key === 'calendar' && <CalendarDays />}
                        {p.content || '未命名节点'}
                      </button>
                    </div>
                  ))}
                  {calendar && <CalendarPath page={calendar} />}
                </div>
                <span
                  className={'signal ' + (tree.online ? 'live' : '')}
                  title={tree.online ? '实时协同已连接' : '正在重新连接'}
                >
                  <Radio />
                </span>
                <div
                  className={
                    'status ' + (error ? 'failure' : editable && !dirty && !pending ? 'quiet' : '')
                  }
                  role="status"
                >
                  {syncing ? (
                    '正在同步大纲…'
                  ) : !editable ? (
                    '只读分享'
                  ) : error ? (
                    '请检查错误'
                  ) : dirty || pending ? (
                    '保存中…'
                  ) : ready ? (
                    <>{shared ? '已保存更改' : '已保存到本地'}</>
                  ) : null}
                </div>
                {!shared && ready && editable && <Capture ref={capture} onDraft={onDraft} />}
                <div className="search" role="search">
                  <Search />
                  <input
                    ref={input}
                    value={query}
                    onChange={(e) => {
                      const value = e.target.value
                      filter(value)
                      showSearch(true)
                    }}
                    placeholder="搜索笔记"
                    aria-label="搜索笔记"
                  />
                  {query || searchOpen ? (
                    <button
                      aria-label="清除搜索"
                      onClick={() => (query ? filter('') : showSearch(false))}
                    >
                      <X />
                    </button>
                  ) : (
                    <kbd>Esc</kbd>
                  )}
                  <SearchFilters q={q} change={filter} />
                </div>
                <button
                  className="icon desktop-only today-shortcut"
                  aria-label="跳转到今天"
                  title={'今天 · ' + hint('today')}
                  onClick={today}
                >
                  <CalendarRange />
                </button>
                <button
                  className="icon completed-toggle"
                  aria-pressed={!hide}
                  aria-label={completedLabel}
                  aria-keyshortcuts={hint('completed').replace('Ctrl', 'Control').replace('Cmd', 'Meta')}
                  title={completedLabel + ' · ' + hint('completed')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={toggleCompleted}
                >
                  <Check />
                </button>
                <PaneButtons root={root} />
                <div className="popup-anchor">
                  <button
                    className="icon"
                    aria-label="设置与工具"
                    title="设置与工具"
                    aria-expanded={popup === 'settings'}
                    onClick={() => setPopup(popup === 'settings' ? undefined : 'settings')}
                  >
                    <Settings />
                  </button>
                  {popup === 'settings' && (
                    <WorkspaceMenu
                      manage={manage}
                      files={() => open('files')}
                      capture={() => capture.current?.()}
                      draft={draft}
                      close={() => setPopup(undefined)}
                    />
                  )}
                </div>
              </header>
              <section className={board || month ? 'paper wide' : 'paper'}>
                <div className="heading" {...(editable && current && !searching && attachmentDropTarget(current.id))}>
                  {canEditTitle && current && titleSelection?.id === current.id ? (
                    <div className="note-title-editor">
                      <Editor
                        node={current}
                        line={{ id: current.id, key: current.id, depth: 0, projected: false }}
                        selection={titleSelection}
                        label="编辑标题"
                        note={() => finishTitle(current.id === shared)}
                        command={(action) => {
                          if (action === 'note' || action === 'split' || action === 'search')
                            finishTitle(action === 'note' && current.id === shared)
                          else if (action === 'complete')
                            patch(current.id, { is_completed: !current.is_completed })
                        }}
                        blur={() => setTitleSelection((selection) => selection === titleSelection ? undefined : selection)}
                        filter={filterTag}
                      />
                    </div>
                  ) : (
                    <h1
                      className={showsNoteTitle ? 'note-title' : undefined}
                      tabIndex={canEditTitle ? 0 : undefined}
                      title={canEditTitle ? '点击编辑标题' : undefined}
                      onClick={canEditTitle && current ? (event) => {
                        if (!(event.target as Element).closest('a,button')) {
                          editTitle({ id: current.id, ...previewSelection(event) })
                        }
                      } : undefined}
                      onKeyDown={canEditTitle && current ? (event) => {
                        if (event.target !== event.currentTarget || event.key !== 'Enter' || event.nativeEvent.isComposing) return
                        event.preventDefault()
                        editTitle({ id: current.id })
                      } : undefined}
                    >
                      {journal ? (
                        <DayHeading day={journal} title={current?.content} />
                      ) : day ? (
                        <DayHeading day={day} />
                      ) : showsNoteTitle && current?.content ? (
                        <LinkedText
                          node={current}
                          render={(text, start) => (
                            <Preview node={current} value={text} start={start} filter={filterTag} />
                          )}
                        />
                      ) : (
                        heading
                      )}
                    </h1>
                  )}
                  {!calendar && <StarButton />}
                  {root && !calendar && !searching && <Incoming id={root} />}
                  {shared && <span className="badge scope">{editable ? '可编辑' : '只读'}</span>}
                  {user?.is_trial && (
                    <button
                      className="badge"
                      title="所有试用访客共享这些笔记，点击查看账号或退出"
                      onClick={() => manage({ kind: 'account' })}
                    >
                      共享试用
                    </button>
                  )}
                  {searching && <span className="count">{lines.length}</span>}
                  <div className="flex-1" />
                  {!shared && editable && current && !calendar && !searching && (
                    <button
                      className="icon"
                      aria-label="分享当前笔记"
                      title="分享当前笔记"
                      onClick={() => manage({ kind: 'shares', node: current.id })}
                    >
                      <Share2 />
                    </button>
                  )}
                  {editable &&
                    ready &&
                    !searching &&
                    !calendar &&
                    !board &&
                    (lines.length > 0 || firstChild) && (
                      <button
                        className="icon new-node"
                        aria-label="新建节点"
                        title="新建节点"
                        onClick={add}
                      >
                        <Plus />
                      </button>
                    )}
                  {ready && (!searching || editable) && (
                    <div className="popup-anchor view-menu">
                      <button
                        className="icon"
                        aria-label="视图选项"
                        title="视图选项"
                        aria-expanded={popup === 'view'}
                        onClick={() => setPopup(popup === 'view' ? undefined : 'view')}
                      >
                        <Ellipsis />
                      </button>
                      {popup === 'view' && (
                        <div className="popup" onClick={() => setPopup(undefined)}>
                          {editable && <UndoButtons />}
                          <button onClick={() => manage({ kind: 'export', node: root })}>
                            <ArrowDownToLine /> 导出{root ? '当前笔记' : '全部笔记'}
                          </button>
                          {shared && current?.id === shared && !searching && !calendar && (
                            <>
                              {editable && (
                                <>
                                  {canEditTitle && <button onClick={() => editTitle({ id: current.id })}>
                                    <Pencil /> 编辑分享标题
                                  </button>}
                                  <button onClick={() => {
                                    setTitleSelection(undefined)
                                    setSharedNoteEditing(true)
                                  }}>
                                    <FileText /> 编辑分享备注
                                  </button>
                                </>
                              )}
                              {(editable || current.attachment_count > 0) && (
                                <button
                                  onClick={() => manage({ kind: 'attachments', node: current.id })}
                                >
                                  <Paperclip /> 节点附件
                                </button>
                              )}
                              {(editable || current.last_comment) && (
                                <button onClick={() => pane.comment(current.id)}>
                                  <MessageCircle /> 查看评论
                                </button>
                              )}
                            </>
                          )}
                          {!searching && (
                            <>
                              <button
                                aria-label="大纲视图"
                                aria-pressed={!board && !calendar}
                                onClick={() => switchView('list')}
                              >
                                <ListTree />
                                大纲视图
                              </button>
                              <button
                                aria-label="看板视图"
                                aria-pressed={board}
                                onClick={() => switchView('board')}
                              >
                                <Columns3 />
                                看板视图
                              </button>
                              <button
                                aria-label="日历视图"
                                aria-pressed={month}
                                onClick={() =>
                                  zoom(journal ? null : root, {
                                    mode: 'month',
                                    day: journal ?? calendar?.day ?? dayKey(),
                                  })
                                }
                              >
                                <CalendarDays />
                                日历视图
                              </button>
                              <button
                                aria-label="按日期查看任务"
                                aria-pressed={!!day}
                                onClick={() =>
                                  zoom(journal ? null : root, {
                                    mode: 'agenda',
                                    day: journal ?? calendar?.day ?? dayKey(),
                                  })
                                }
                              >
                                <CalendarRange />
                                按日期查看任务
                              </button>
                              {editable && !calendar && <TemplateButton />}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {journal && <DayStrip day={journal} journals={journals} />}
                {day && dates && <DayStrip day={day} groups={dates.groups} />}
                {!calendar &&
                  !searching &&
                  current &&
                  (editable && current.id === shared && sharedNoteEditing ? (
                    <Note node={current} close={() => setSharedNoteEditing(false)} />
                  ) : (
                    current.note && (
                      <p className="subtitle">
                        <Preview node={current} note value={current.note} filter={filterTag} />
                      </p>
                    )
                  ))}
                {!calendar && !searching && current && <YouTubePreviews node={current} />}
                {!searching && current && current.attachment_count > 0 && (
                  <ImageAttachments node={current} editable={editable} />
                )}
              </section>
              {!ready ? (
                <p className="empty">{error ? '无法加载大纲' : '正在加载…'}</p>
              ) : month && dates ? (
                <Calendar day={calendar.day} groups={dates.groups} />
              ) : board ? (
                <Suspense fallback={<p className="empty">正在加载看板…</p>}>
                  <Board
                    newColumn={newColumn}
                    key={layoutNode}
                    highlightKey={highlight}
                    root={layoutNode}
                    nodes={nodes}
                    childrenOf={childrenOf}
                    hide={hide}
                    editable={editable}
                    zoom={zoom}
                    filter={filterTag}
                    search={focusSearch}
                    files={(node) => manage({ kind: 'attachments', node })}
                  />
                </Suspense>
              ) : (
                <Outline
                  firstChild={firstChild}
                  journal={!!journal}
                  day={day}
                  dailyChildren={dailyChildren}
                  childrenOf={childrenOf}
                  expanded={expanded}
                  highlight={highlight}
                  toggleRef={toggleRef}
                  access={access}
                  tree={tree}
                  lines={lines}
                  root={root}
                  inbox={inbox}
                  searching={searching}
                  zoom={zoom}
                  filter={filterTag}
                  focusSearch={focusSearch}
                  files={() => open('files')}
                  selected={selected}
                  select={select}
                  add={add}
                />
              )}
            </main>
            {panel && (
              <Dialog
                root={root}
                close={() => setPanel(null)}
                imported={() => filter('')}
                exportPage={() => {
                  setPanel(null)
                  manage({ kind: 'export', node: root })
                }}
              />
            )}

            {manager && (
              <Suspense fallback={null}>
                <Management
                  panel={manager}
                  access={access}
                  close={() => setManager(null)}
                  font={font}
                  setFont={setFont}
                />
              </Suspense>
            )}
            {pane.active && manager?.kind !== 'attachments' && !error && <DeleteNotice />}
            {pane.active && (error || recovery) && (
              <div role="alert">
                {error}
                {recovery && (
                  <details>
                    <summary>未保存的笔记文字</summary>
                    <textarea className="mt-2 rounded bg-white p-2 text-black"
                      aria-label="未保存的笔记文字" readOnly value={recovery} />
                  </details>
                )}
                <button
                  aria-label="关闭提示"
                  onClick={() => useStore.setState({ error: '', recovery: '' })}
                >
                  <X />
                </button>
              </div>
            )}
          </>
        </CommandHost>
      </TaskHost>
    </Navigation>
  )
}

if (window.isSecureContext && 'serviceWorker' in navigator && location.pathname === '/') {
  void navigator.serviceWorker.register('/recovery-worker.js').catch(() => {})
}

createRoot(document.getElementById('root')!).render(
  <Gate>
    {(a) => (
      <WebLinks editable={a.editable}>
        <Panes access={a}>
          <App access={a} />
        </Panes>
      </WebLinks>
    )}
  </Gate>,
)
