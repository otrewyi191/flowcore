import {
  ArrowUpFromLine,
  CircleCheckBig,
  Info,
  Keyboard,
  Link2,
  SquarePen,
  Trash2,
  Type,
  UserRound,
  UsersRound,
} from 'lucide-react'
import type { Panel } from './Management'
import { LibraryHistory, Quick, useNavigation } from './Navigation'
import { usePane } from './Panes'
import { TagGroups } from './TagGroups'
import { Dates } from './Tasks'
import { useStore } from './store'

type Props = {
  close: () => void
  manage: (panel: Panel) => void
  files: () => void
  capture: () => void
  draft: boolean
}

export function WorkspaceMenu({ close, manage, files, capture, draft }: Props) {
  const { access, search, query } = useNavigation()
  const { user, root_node_id: shared } = access
  const { nodes, ready } = useStore()
  const pane = usePane()
  let done = 0
  for (const node of nodes.values()) if (node.is_completed) done++

  return (
    <div className="popup workspace-menu">
      <div onClick={close}>
        <Quick />
        {!shared && ready && (
          <button onClick={capture}>
            <SquarePen />
            草稿{draft && <small className="draft-count">1</small>}
          </button>
        )}
      </div>
      <div className="side-content">
        <button
          className={query === 'is:completed' ? 'active' : ''}
          onClick={() => search('is:completed')}
        >
          <CircleCheckBig />
          已完成<small>{done}</small>
        </button>
        <Dates />
        <LibraryHistory />
        <TagGroups />
      </div>
      <div onClick={close}>
        {!shared && (
          <>
            <button onClick={() => manage({ kind: 'shares' })}>
              <Link2 />
              我的分享
            </button>
            <button onClick={() => manage({ kind: 'trash' })}>
              <Trash2 />
              回收站
            </button>
            <button onClick={files}>
              <ArrowUpFromLine />
              导入与导出
            </button>
            <button onClick={() => manage({ kind: 'appearance' })}>
              <Type />
              笔记字体
            </button>
          </>
        )}
        <button onClick={() => pane.toggle('help')}>
          <Keyboard />
          键盘快捷键
        </button>
        {user?.role === 'admin' && (
          <button onClick={() => manage({ kind: 'users' })}>
            <UsersRound />
            用户管理
          </button>
        )}
        <button onClick={() => manage({ kind: 'about' })}>
          <Info />
          关于 FlowCore
        </button>
        {user ? (
          <button aria-label="我的账号" onClick={() => manage({ kind: 'account' })}>
            <UserRound />
            我的账号
            <small className="truncate">{user.display_name}</small>
          </button>
        ) : (
          <a className="home-link" href="/">
            返回我的笔记
          </a>
        )}
      </div>
    </div>
  )
}
