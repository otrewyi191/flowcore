import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import type { Access } from './Access'
import { startRealtime, flush, report, useStore, type Parent } from './store'
import { Hotkeys } from './Hotkeys'
import { Assistant, Comments, Presentation } from './Tools'
import { hint } from './shortcuts'
import { Keyboard, PanelRightOpen, X } from 'lucide-react'
import './shortcuts.css'

interface Slot {
  key: number
  initial?: Parent
  go?: (node: Parent) => void
  hash?: string
}
type Tools = 'help' | 'chat' | null
interface Clip {
  id: string
  ids: string[]
  token: string
  written: boolean
}
interface Pane {
  clip?: Clip
  remember: (clip?: Clip) => void
  slot: Slot
  index: number
  count: number
  active: boolean
  sidebar: boolean
  setSidebar: (visible: boolean) => void
  sidebarHost: HTMLElement | null
  open: (index: number, node?: Parent) => void
  close: () => void
  tools: Tools
  toggle: (value: Tools) => void
  comment: (id: string) => void
  present: (id: Parent, print?: boolean) => void
  ai: (id: Parent) => void
  read: (id: string, comment?: string) => void
  unread: (id: string) => boolean
  element: RefObject<HTMLDivElement | null>
}
const Context = createContext<Pane | null>(null)
export const usePane = () => useContext(Context)!
const narrow = () => matchMedia('(max-width:760px)').matches

function Frame({
  value,
  activate,
  children,
}: {
  value: Omit<Pane, 'element'>
  activate: () => void
  children: ReactNode
}) {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!value.active) return
    const el = element.current!
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (value.slot.hash !== undefined && location.hash !== value.slot.hash)
      history.replaceState(null, '', location.pathname + value.slot.hash)
    if (!el.contains(document.activeElement) && document.activeElement === document.body)
      el.focus({ preventScroll: true })
  }, [value.active, value.slot])
  return (
    <Context.Provider value={{ ...value, element }}>
      <div
        className="workspace-pane"
        data-pane={value.index + 1}
        data-active={value.active}
        tabIndex={-1}
        aria-label={'窗格 ' + (value.index + 1)}
        ref={element}
        onPointerDownCapture={activate}
        onFocusCapture={activate}
      >
        {children}
      </div>
    </Context.Provider>
  )
}

export function PaneButtons({ root }: { root: Parent }) {
  const pane = usePane()
  return (
    <div className="pane-buttons desktop-only">
      <button
        className="icon"
        title={'键盘快捷键 · ' + hint('help')}
        aria-label="键盘快捷键"
        aria-pressed={pane.tools === 'help'}
        onClick={() => pane.toggle('help')}
      >
        <Keyboard />
      </button>
      <button
        className="icon"
        disabled={pane.count >= 8}
        title={'新建窗格 · ' + hint('newPane')}
        aria-label="新建窗格"
        onClick={() => pane.open(pane.count, root)}
      >
        <PanelRightOpen />
      </button>
      {pane.count > 1 && (
        <button className="icon" title="关闭窗格" aria-label="关闭窗格" onClick={pane.close}>
          <X />
        </button>
      )}
    </div>
  )
}

export function Panes({ children, access }: { children: ReactNode; access: Access }) {
  const [slots, set] = useState<Slot[]>([{ key: 0 }])
  const [active, activate] = useState(0)
  const serial = useRef(1)
  const [navigation, setNavigation] = useState(!access.root_node_id && !narrow())
  const [compact, setCompact] = useState(() => matchMedia('(max-width:960px)').matches)
  const [sidebarHost, host] = useState<HTMLDivElement | null>(null)
  const [clip, remember] = useState<Clip>()
  const [tools, show] = useState<Tools>(null)
  const sidebar = navigation && !(compact && tools)
  function setSidebar(open: boolean) {
    if (open && compact) show(null)
    setNavigation(open)
  }
  const [thread, comment] = useState<string>()
  const [chat, context] = useState<Parent>(null)
  const [slides, present] = useState<{ id: Parent; print: boolean }>()
  const key = 'flowcore.read.' + (access.user?.id ?? 'share-' + access.root_node_id)
  const [receipts, update] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}
    } catch {
      return {}
    }
  })
  const nodes = useStore((s) => s.nodes)
  useEffect(() => {
    if (tools === 'chat' && chat && !nodes.has(chat)) show(null)
    if (slides?.id && !nodes.has(slides.id)) present(undefined)
    if (thread && !nodes.has(thread)) comment(undefined)
  }, [tools, chat, slides, thread, nodes])
  function read(id: string, last = nodes.get(id)?.last_comment) {
    if (!last) return
    update((old) => {
      if (old[id] >= last) return old
      const next = { ...old, [id]: last }
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        /* In-memory receipts still work. */
      }
      return next
    })
  }
  function unread(id: string) {
    const last = nodes.get(id)?.last_comment
    return !!last && (!receipts[id] || receipts[id] < last)
  }
  useEffect(() => {
    const stop = startRealtime()
    const media = matchMedia('(max-width:760px)')
    const compactMedia = matchMedia('(max-width:960px)')
    const layout = () => setCompact(compactMedia.matches)
    compactMedia.addEventListener('change', layout)
    const resize = () => setNavigation(!media.matches)
    media.addEventListener('change', resize)
    return () => {
      stop()
      media.removeEventListener('change', resize)
      compactMedia.removeEventListener('change', layout)
    }
  }, [])
  function focus(slot: Slot) {
    flush()
    activate(slot.key)
    requestAnimationFrame(() => {
      const frame = document.querySelector<HTMLElement>('.workspace-pane[data-active="true"]')
      if (!frame?.contains(document.activeElement)) frame?.focus({ preventScroll: true })
      frame?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }
  function open(index: number, node?: Parent) {
    if (index >= 8) {
      report('最多并排打开 8 个窗格')
      return
    }
    const next = slots.slice()
    while (next.length <= index) next.push({ key: serial.current++, initial: null })
    const target = next[index]
    if (index >= slots.length) {
      target.initial = node ?? null
      set(next)
    } else if (node !== undefined) target.go?.(node)
    focus(target)
  }
  function toggle(value: Tools) {
    if (narrow()) setSidebar(false)
    show((t) => (t === value ? null : value))
  }
  return (
    <div
      className={
        'app flex ' +
        (sidebar ? 'sidebar-open ' : '') +
        (slots.length > 1 ? 'multiple ' : '') +
        (tools ? 'with-tools' : '')
      }
    >
      <div className="pane-sidebar" ref={host} />
      <div className="pane-deck">
        {slots.map((slot, index) => (
          <Frame
            key={slot.key}
            value={{
              slot,
              index,
              active: slot.key === active,
              count: slots.length,
              open,
              sidebar,
              setSidebar,
              sidebarHost,
              tools,
              toggle,
              comment,
              read,
              unread,
              clip,
              remember,
              ai: (id) => {
                context(id)
                show('chat')
              },
              present: (id, print = false) => present({ id, print }),
              close: () => {
                if (slots.length <= 1) return
                const next = slots.filter((s) => s !== slot)
                set(next)
                focus(next[Math.min(index, next.length - 1)])
              },
            }}
            activate={() => {
              if (slot.key !== active) activate(slot.key)
            }}
          >
            {children}
          </Frame>
        ))}
      </div>
      {tools === 'help' && <Hotkeys close={() => show(null)} />}
      {tools === 'chat' && <Assistant root={chat} access={access} close={() => show(null)} />}
      {thread && nodes.has(thread) && (
        <Comments id={thread} editable={access.editable} read={read} close={() => comment(undefined)} />
      )}
      {slides && <Presentation {...slides} close={() => present(undefined)} />}
    </div>
  )
}
