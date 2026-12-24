import { useState, useEffect, useRef, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Compass, Eye, EyeOff, KeyRound, LockKeyhole, UserRound } from 'lucide-react'
import {
  base, request, HttpError, shareToken, clearWorkspace, accountEvents, applySnapshot, resumeEdits,
  snapshotCacheOwner, useStore, type Snapshot,
} from './store'
import type { WritingFont } from './appearance'
import { clearWorkspaceCache, readWorkspaceCache } from './workspaceCache'

export interface User {
  id: string
  username: string
  display_name: string
  role: 'user' | 'admin'
  is_active: boolean
  is_trial: boolean
  writing_font?: WritingFont
}
export type Access = { user?: User; root_node_id?: string; editable: boolean }
type View = 'loading' | 'login' | 'unlock' | 'error'
export function Gate({ children }: { children: (access: Access) => ReactNode }) {
  const [access, setAccess] = useState<Access>()
  const [view, setView] = useState<View>('loading')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'form' | 'trial'>()
  const [trial, setTrial] = useState(false)
  const [visible, setVisible] = useState(false)
  const syncing = useStore((s) => s.syncing)
  const generation = useRef(0)
  async function check() {
    const current = ++generation.current
    try {
      if (shareToken) {
        const next = await request<Access>(base.slice(0, -1))
        if (generation.current === current) setAccess(next)
      } else {
        const cached = await readWorkspaceCache()
        if (generation.current !== current) return
        if (cached) {
          // Only show cached notes after the server confirms the active account.
          const user = await request<User>('/api/auth/me')
          if (generation.current !== current) return
          if (user.id === cached.owner && !user.is_trial) {
            snapshotCacheOwner(user.id)
            applySnapshot(cached.snapshot, true)
            setAccess({ user, editable: true })
            return
          }
          void clearWorkspaceCache()
        }
        const { user, snapshot } = await request<{ user: User; snapshot: Snapshot }>('/api/auth/bootstrap')
        if (generation.current !== current) return
        snapshotCacheOwner(user.is_trial ? undefined : user.id)
        applySnapshot(snapshot)
        setAccess({ user, editable: true })
      }
    } catch (e) {
      if (generation.current !== current) return
      if (e instanceof HttpError && e.status === 401) {
        setView('login')
        if (!shareToken) {
          void clearWorkspaceCache()
          const enabled = await request<boolean>('/api/auth/trial').catch(() => false)
          if (generation.current === current) setTrial(enabled)
        }
      } else if (e instanceof HttpError && e.status === 423) setView('unlock')
      else {
        setView('error')
        setError((e as Error).message)
      }
    }
  }
  const recoveryUser = access?.user?.is_trial ? undefined : access?.user?.id
  useEffect(() => {
    if (!syncing && recoveryUser) resumeEdits(recoveryUser)
  }, [syncing, recoveryUser])
  useEffect(() => {
    void check()
    function reset() {
      setAccess(undefined)
      setView('loading')
      setTrial(false)
      setError('')
      clearWorkspace()
      void check()
    }
    window.addEventListener('access-changed', reset)
    function restore(e: PageTransitionEvent) {
      if (e.persisted) reset()
    }
    window.addEventListener('pageshow', restore)
    accountEvents?.addEventListener('message', reset)
    return () => {
      window.removeEventListener('access-changed', reset)
      window.removeEventListener('pageshow', restore)
      accountEvents?.removeEventListener('message', reset)
    }
  }, [])
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    void authenticate(Object.fromEntries(new FormData(e.currentTarget)))
  }
  async function authenticate(data?: Record<string, FormDataEntryValue>) {
    if (busy) return
    setBusy(data ? 'form' : 'trial')
    setError('')
    try {
      const path = !data ? '/api/auth/trial' : view === 'login' ? '/api/auth/login' : 'unlock'
      await request(path, 'POST', data)
      setVisible(false)
      await check()
    } catch (e) {
      if (!data && e instanceof HttpError && e.status === 403) {
        setTrial(false)
        setError('试用已关闭，请使用个人账号登录。')
      } else setError((e as Error).message)
    } finally {
      setBusy(undefined)
    }
  }
  if (access) return children(syncing ? { ...access, editable: false } : access)
  const unlock = view === 'unlock'
  return (
    <main className="entry">
      <div className="entry-card">
        <div className="brand">
          <img src="/flowcore.svg" width="31" height="31" alt="" />
          FlowCore
        </div>
        {view === 'loading' ? (
          <p>正在打开笔记…</p>
        ) : view === 'error' ? (
          <>
            <h1>{shareToken ? '无法访问分享' : '暂时无法登录'}</h1>
            <p>{error}</p>
            {shareToken ? (
              <a className="entry-home" href="/">
                返回我的笔记
              </a>
            ) : (
              <button className="secondary" onClick={() => location.reload()}>
                重试
              </button>
            )}
          </>
        ) : (
          <form key={view} onSubmit={submit}>
            <h1>{unlock ? '打开受保护的分享' : '登录'}</h1>
            <p>
              {unlock
                ? '请输入分享者设置的访问密码。'
                : shareToken
                  ? '此分享需要先登录 FlowCore 账号。'
                  : '登录后继续整理你的大纲笔记。'}
            </p>
            {!unlock && (
              <label>
                用户名
                <div className="input-box">
                  <UserRound />
                  <input
                    name="username"
                    autoComplete="username"
                    placeholder="输入用户名"
                    autoFocus
                    required
                  />
                </div>
              </label>
            )}
            <label>
              {unlock ? '分享密码' : '密码'}
              <div className="input-box">
                {unlock ? <KeyRound /> : <LockKeyhole />}
                <input
                  name="password"
                  autoFocus={unlock}
                  type={visible ? 'text' : 'password'}
                  autoComplete={unlock ? 'off' : 'current-password'}
                  placeholder={unlock ? '输入分享密码' : '输入密码'}
                  required
                />
                <button
                  type="button"
                  aria-label={visible ? '隐藏密码' : '显示密码'}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff /> : <Eye />}
                </button>
              </div>
            </label>
            {error && <div className="form-error">{error}</div>}
            <button type="submit" className="primary" disabled={!!busy}>
              {busy === 'form' ? '正在验证…' : unlock ? '打开分享' : '登录'}
              <ArrowRight />
            </button>
            {trial && !shareToken && !unlock && (
              <>
                <button
                  type="button"
                  className="secondary trial-entry"
                  disabled={!!busy}
                  aria-describedby="trial-hint"
                  onClick={() => void authenticate()}
                >
                  <Compass />
                  {busy === 'trial' ? '正在进入…' : '直接试用'}
                </button>
                <p id="trial-hint">免注册，所有访客共享笔记。请勿输入私人信息。</p>
              </>
            )}
          </form>
        )}
      </div>
    </main>
  )
}
