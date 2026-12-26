import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react'
import {
  Check,
  Copy,
  Download,
  FileText,
  Link2,
  LogOut,
  Mail,
  Paperclip,
  Plus,
  Share2,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react'
import { base, deleteImage, request, saved, shareUrl, uploadAttachment, useStore } from './store'
import { isPreviewImage, refreshAttachments, type Attachment } from './ImageAttachments'
import type { Access, User } from './Access'
import { DeleteNotice, Trash } from './Trash'
import { outline } from './formats'
import { copyOutline } from './outlineClipboard'
import { ExportOptions } from './ExportOptions'
import type { Parent } from './store'
import { trialWritingFontKey, writingFonts, type WritingFont } from './appearance'

export type Panel =
  | { kind: 'users' | 'account' | 'trash' | 'appearance' | 'about' }
  | { kind: 'shares'; node?: string }
  | { kind: 'export'; node: Parent }
  | { kind: 'attachments'; node: string }
function Modal({
  title,
  close,
  children,
  wide,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className={wide ? 'manage export-dialog' : 'manage'}
      aria-label={title}
      onCancel={close}
    >
      <div className="flex items-center justify-between gap-4">
        <h2>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, run, message: error && <div className="form-error">{error}</div> }
}

export function Management({
  panel,
  access,
  close,
  font,
  setFont,
}: {
  panel: Panel
  access: Access
  close: () => void
  font: WritingFont
  setFont: (font: WritingFont) => void
}) {
  switch (panel.kind) {
    case 'about':
      return (
        <Modal title="关于 FlowCore" close={close}>
          <About />
        </Modal>
      )
    case 'appearance':
      return (
        <Modal title="笔记字体" close={close}>
          <Appearance font={font} setFont={setFont} trial={!!access.user?.is_trial} />
        </Modal>
      )
    case 'export':
      return (
        <Modal title="导出笔记" close={close} wide>
          <ExportOptions node={panel.node} />
        </Modal>
      )
    case 'trash':
      return (
        <Modal title="回收站" close={close}>
          <Trash />
        </Modal>
      )
    case 'account':
      return (
        <Modal title="我的账号" close={close}>
          <Account user={access.user!} />
        </Modal>
      )
    case 'users':
      return (
        <Modal title="用户管理" close={close}>
          <Users self={access.user!} />
        </Modal>
      )
    case 'shares':
      return (
        <Modal title={panel.node ? '分享节点' : '我的分享'} close={close}>
          <Links node={panel.node} />
        </Modal>
      )
    case 'attachments':
      return (
        <Modal title="节点附件" close={close}>
          <Attachments node={panel.node} editable={access.editable} />
        </Modal>
      )
  }
}

const repository = 'https://github.com/otrewyi191/flowcore'
const imageRepository = 'https://hub.docker.com/r/otrewyi191/flowcore'
const buildDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', timeZoneName: 'short',
})
type BuildInfo = { version: string; revision: string | null; built_at: number | null }

function About() {
  const [info, setInfo] = useState<BuildInfo>()
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void request<BuildInfo>('/api/build', 'GET', undefined, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setInfo(data) })
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true) })
    return () => controller.abort()
  }, [])
  const time = info?.built_at ? new Date(info.built_at * 1000) : undefined
  return (
    <div className="about-flowcore">
      <p>FlowCore 是一款可在内网独立运行的多用户大纲笔记应用。用层级笔记整理信息，也可以在看板和日历中管理同一份数据。</p>
      <dl>
        <dt>代码仓库</dt>
        <dd><a href={repository} target="_blank" rel="noreferrer">GitHub · otrewyi191/flowcore</a></dd>
        <dt>镜像仓库</dt>
        <dd><a href={imageRepository} target="_blank" rel="noreferrer">Docker Hub · otrewyi191/flowcore</a></dd>
        <dt>当前版本</dt>
        <dd>
          {info?.version ?? (unavailable ? '无法读取' : '正在读取…')}
          {info?.revision && (
            <> · <a href={repository + '/commit/' + info.revision}
              title={info.revision} target="_blank" rel="noreferrer"><code>{info.revision.slice(0, 7)}</code></a></>
          )}
        </dd>
        <dt>构建完成时间</dt>
        <dd>{time ? <time dateTime={time.toISOString()}>{buildDate.format(time)}</time> :
          info ? '未记录' : unavailable ? '无法读取' : '正在读取…'}</dd>
      </dl>
    </div>
  )
}

function Appearance({
  font,
  setFont,
  trial,
}: {
  font: WritingFont
  setFont: (font: WritingFont) => void
  trial: boolean
}) {
  const { busy, run, message } = useAction()
  return (
    <>
      <label>
        字体
        <select
          value={font}
          disabled={busy}
          onChange={(event) => {
            const next = event.currentTarget.value as WritingFont
            void run(async () => {
              if (trial) localStorage.setItem(trialWritingFontKey, next)
              else await request('/api/auth/preferences', 'PATCH', { writing_font: next })
              setFont(next)
            })
          }}
        >
          {Object.entries(writingFonts).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {trial && <p>共享试用的字体选择保存在当前浏览器。</p>}
      {message}
    </>
  )
}

function roleLabel(user: User) {
  if (user.is_trial) return '共享试用'
  return user.role === 'admin' ? '管理员' : '普通用户'
}

function Account({ user }: { user: User }) {
  const { busy, run, message } = useAction()
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.currentTarget))
    void run(async () => {
      await saved()
      await request('/api/auth/password', 'POST', data)
      location.replace('/')
    })
  }
  return (
    <>
      <div className="record">
        <span className="avatar">{user.display_name.slice(0, 1)}</span>
        <div className="min-w-0 flex-1">
          <strong>{user.display_name}</strong>
          <small>
            {user.username} · {roleLabel(user)}
          </small>
        </div>
        <button
          className="secondary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await saved()
              await request('/api/auth/logout', 'POST')
              location.replace('/')
            })
          }
        >
          <LogOut />
          退出登录
        </button>
      </div>
      {user.is_trial ? (
        <>
          <p>所有试用访客都能查看和修改这里的内容。退出后笔记会保留，请勿存放私人信息。</p>
          {message}
        </>
      ) : (
        <form onSubmit={submit}>
          <h3>修改密码</h3>
          <input type="hidden" name="username" autoComplete="username" value={user.username} />
          <label>
            原密码
            <input type="password" name="current_password" required autoComplete="current-password" />
          </label>
          <label>
            新密码
            <input
              type="password"
              name="password"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="至少 8 个字符"
            />
          </label>
          <p>修改后所有设备均需重新登录。</p>
          {message}
          <button className="primary" disabled={busy}>
            修改密码并退出
          </button>
        </form>
      )}
    </>
  )
}

function Users({ self }: { self: User }) {
  const [users, setUsers] = useState<User[]>([])
  const [editing, setEditing] = useState<User | null>()
  const { busy, run, message } = useAction()
  async function refresh() {
    setUsers(await request<User[]>('/api/admin/users'))
  }
  useEffect(() => {
    void run(refresh)
  }, [])
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const v = new FormData(e.currentTarget)
    const data = {
      display_name: v.get('display_name'),
      password: v.get('password') || undefined,
      role: v.get('role'),
    }
    void run(async () => {
      if (editing)
        await request('/api/admin/users/' + editing.id, 'PATCH', {
          ...data,
          is_active: v.has('active'),
        })
      else await request('/api/admin/users', 'POST', { ...data, username: v.get('username') })
      await refresh()
      setEditing(undefined)
    })
  }
  return (
    <>
      {editing === undefined ? (
        <>
          <div className="record">
            <p className="flex-1">{users.length} 个账号</p>
            <button className="primary compact" disabled={busy} onClick={() => setEditing(null)}>
              <UserPlus />
              新建用户
            </button>
          </div>
          {users.map((user) => (
            <div className="record" key={user.id}>
              <span className="avatar">{user.display_name.slice(0, 1)}</span>
              <div className="min-w-0 flex-1">
                <strong>{user.display_name}</strong>
                <small>{user.username}</small>
              </div>
              <span className="badge">{!user.is_active ? '已停用' : roleLabel(user)}</span>
              {self.id === user.id ? (
                <small>本人</small>
              ) : user.is_trial ? (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await request('/api/admin/users/' + user.id, 'PATCH', {
                        is_active: !user.is_active,
                      })
                      await refresh()
                    })
                  }
                >
                  {user.is_active ? '停用试用' : '启用试用'}
                </button>
              ) : (
                <button className="secondary" onClick={() => setEditing(user)}>
                  管理
                </button>
              )}
            </div>
          ))}
        </>
      ) : (
        <form onSubmit={submit}>
          <h3>{editing ? '管理用户 · ' + editing.username : '新建用户'}</h3>
          {!editing && (
            <label>
              用户名
              <input name="username" autoComplete="off" required maxLength={64} />
            </label>
          )}
          <label>
            显示名称
            <input name="display_name" defaultValue={editing?.display_name} required maxLength={64} />
          </label>
          <label>
            角色
            <select name="role" defaultValue={editing?.role ?? 'user'}>
              <option value="user">普通用户</option>
              <option value="admin">管理员</option>
            </select>
          </label>
          <label>
            {editing ? '重置密码' : '初始密码'}
            <input
              type="password"
              name="password"
              autoComplete="new-password"
              minLength={8}
              required={!editing}
              placeholder={editing ? '留空保留当前密码' : '至少 8 个字符'}
            />
          </label>
          {editing && (
            <label className="toggle">
              <input type="checkbox" name="active" defaultChecked={editing.is_active} />
              启用账号
            </label>
          )}
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setEditing(undefined)}
            >
              取消
            </button>
            <button className="primary" disabled={busy}>
              {editing ? '保存更改' : '创建用户'}
            </button>
          </div>
        </form>
      )}
      {message}
    </>
  )
}

interface Share {
  id: string
  root_node_id: string
  title: string
  permission: 'read' | 'edit'
  token: string
  expires_at: number | null
  protected: boolean
  require_login: boolean
}

function Links({ node }: { node?: string }) {
  const [links, setLinks] = useState<Share[]>([])
  const [copied, setCopied] = useState('')
  const name = useStore((s) => (node ? s.nodes.get(node)?.content : ''))
  const { busy, run, message } = useAction()
  useEffect(() => {
    void run(async () => {
      const items = await request<Share[]>('/api/shares')
      setLinks(items.filter((item) => !node || item.root_node_id === node))
    })
  }, [node])
  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const values = new FormData(form)
    const expires = String(values.get('expires'))
    void run(async () => {
      await saved()
      const share = await request<Share>('/api/shares', 'POST', {
        root_node_id: node,
        permission: values.get('permission'),
        password: values.get('password') || undefined,
        require_login: values.has('require_login'),
        expires_at: expires ? Math.floor(new Date(expires).getTime() / 1000) : null,
      })
      setLinks((current) => [share, ...current])
      form.reset()
    })
  }
  async function copyContents() {
    const tree = useStore.getState()
    if (!node || !tree.nodes.has(node)) return
    await copyOutline(outline(tree, node, true))
    setCopied('contents')
    setTimeout(() => setCopied(''), 2000)
  }
  async function copy(id: string) {
    const el = document.getElementById(id) as HTMLInputElement
    el.select()
    try {
      await navigator.clipboard.writeText(el.value)
    } catch {
      if (!document.execCommand('copy')) throw new Error('请手动复制选中的链接')
    }
    setCopied(id)
    setTimeout(() => setCopied(''), 2000)
  }
  return (
    <>
      {node && (
        <form onSubmit={create}>
          <p className="title-preview" title={name}>
            {name || '未命名节点'}
          </p>
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => void run(copyContents)}
          >
            {copied === 'contents' ? <Check /> : <Copy />}
            {copied === 'contents' ? '内容已复制' : '复制笔记内容'}
          </button>
          <h3>链接分享</h3>
          <div className="form-row">
            <label>
              权限
              <select name="permission">
                <option value="read">只读</option>
                <option value="edit">可编辑</option>
              </select>
            </label>
            <label>
              有效期至
              <input type="datetime-local" name="expires" />
            </label>
          </div>
          <label>
            分享密码
            <input
              name="password"
              type="password"
              minLength={8}
              autoComplete="new-password"
              placeholder="选填，至少 8 个字符"
            />
          </label>
          <label className="toggle">
            <input type="checkbox" name="require_login" />
            仅允许已登录用户访问
          </label>
          <div className="actions">
            <small>链接仅开放这条笔记及其子节点和附件。默认无需登录。</small>
            <button className="primary" disabled={busy}>
              <Plus />
              创建链接
            </button>
          </div>
        </form>
      )}
      {message}
      {!links.length && !busy && (
        <p>{node ? '当前节点还没有分享链接。' : '从笔记左侧的三点菜单选择「分享节点」。'}</p>
      )}
      {links.map((link) => {
        const expired = link.expires_at !== null && link.expires_at * 1000 <= Date.now()
        const url = shareUrl(link.token)
        return (
          <div className="link-item" key={link.id}>
            <div className="flex gap-2 items-center">
              <Link2 />
              <strong className="flex-1 truncate">{link.title || '未命名节点'}</strong>
              <button
                className="danger"
                disabled={busy}
                onClick={() => {
                  if (confirm('撤销后，此链接将立即失效。确认撤销？'))
                    void run(async () => {
                      await request('/api/shares/' + link.id, 'DELETE')
                      setLinks((current) => current.filter((l) => l.id !== link.id))
                    })
                }}
              >
                撤销
              </button>
            </div>
            <small>
              {link.protected ? '有密码 · ' : ''}
              {link.require_login ? '需登录 · ' : '无需登录 · '}
              {expired
                ? '已过期'
                : link.expires_at
                  ? new Date(link.expires_at * 1000).toLocaleString() + ' 到期'
                  : '长期有效'}
            </small>
            {!expired && (
              <>
                <label>
                  链接访问权限
                  <select
                    value={link.permission}
                    disabled={busy}
                    onChange={(e) => {
                      const permission = e.currentTarget.value
                      void run(async () => {
                        const updated = await request<Share>('/api/shares/' + link.id, 'PATCH', {
                          permission,
                        })
                        setLinks((current) =>
                          current.map((item) => (item.id === updated.id ? updated : item)),
                        )
                      })
                    }}
                  >
                    <option value="read">只读</option>
                    <option value="edit">可编辑</option>
                  </select>
                </label>
                <div className="flex items-center gap-2 share-url">
                  <input
                    aria-label="分享链接"
                    readOnly
                    id={link.id}
                    value={url}
                    onClick={(e) => e.currentTarget.select()}
                  />
                  <button className="secondary" onClick={() => void run(() => copy(link.id))}>
                    {copied === link.id ? (
                      <>
                        <Check />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy />
                        复制
                      </>
                    )}
                  </button>
                </div>
                <div className="share-destination">
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    <Share2 /> 打开分享页
                  </a>
                  <a
                    href={
                      'mailto:?subject=' +
                      encodeURIComponent(link.title || 'FlowCore 笔记') +
                      '&body=' +
                      encodeURIComponent(url)
                    }
                  >
                    <Mail /> 用邮件发送链接
                  </a>
                </div>
              </>
            )}
          </div>
        )
      })}
    </>
  )
}

function Attachments({ node, editable }: { node: string; editable: boolean }) {
  const [items, setItems] = useState<Attachment[]>([])
  const ref = useRef<HTMLInputElement>(null)
  const { busy, run, message } = useAction()
  const title = useStore((s) => s.nodes.get(node)?.content)
  const count = useStore((s) => s.nodes.get(node)?.attachment_count)
  async function refresh() {
    setItems(await refreshAttachments(node))
  }
  useEffect(() => {
    void run(refresh)
  }, [node, count])
  return (
    <>
      <p className="title-preview">{title || '未命名节点'}</p>
      {editable && (
        <>
          <input
            hidden
            type="file"
            ref={ref}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file)
                void run(async () => {
                  await uploadAttachment(node, file)
                  await refresh()
                })
            }}
          />
          <button className="upload" disabled={busy} onClick={() => ref.current?.click()}>
            <Paperclip />
            {busy ? '正在处理…' : '上传附件'}
          </button>
          <p>支持任意文件类型，单个文件最大 25 MiB。</p>
        </>
      )}
      {message}
      {!items.length && !busy && <p>暂无附件</p>}
      {items.map((file) => (
        <div key={file.id} className="record">
          <FileText />
          <div className="min-w-0 flex-1">
            <strong>{file.original_name}</strong>
            <small>{Math.max(1, Math.ceil(file.size_bytes / 1024))} KB</small>
          </div>
          <a
            className="icon"
            download
            href={base + 'attachments/' + file.id}
            aria-label={'下载 ' + file.original_name}
          >
            <Download />
          </a>
          {editable && (
            <button
              className="danger icon"
              aria-label={'删除 ' + file.original_name}
              disabled={busy}
              onClick={() => {
                if (isPreviewImage(file)) {
                  void run(async () => {
                    await deleteImage(file.id)
                    await refresh()
                  })
                  return
                }
                if (confirm('确认删除此附件？'))
                  void run(async () => {
                    await request('attachments/' + file.id, 'DELETE')
                    await refresh()
                  })
              }}
            >
              <Trash2 />
            </button>
          )}
        </div>
      ))}
      {editable && <DeleteNotice attachmentOnly />}
    </>
  )
}
