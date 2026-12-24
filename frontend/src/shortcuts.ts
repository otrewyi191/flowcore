// The help list and the handlers use the same platform-specific assignments.
// Match physical keys so Shift+8, shifted punctuation and non-Latin layouts work.
const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const linux = /Linux/.test(navigator.platform) && !/Android/.test(navigator.userAgent)
const mod = mac ? 'Cmd' : 'Ctrl'
const action = mac ? 'Cmd' : 'Alt'
const opt = mac ? 'Ctrl' : 'Alt'
const both = mac ? 'Alt+Cmd' : 'Alt+Ctrl'
const page = linux ? 'Ctrl' : action
const pane = linux ? 'Alt+Shift' : opt
const toPane = linux ? 'Ctrl+Shift' : opt + '+Shift'

export const bindings = {
  zoomIn: ['进入当前笔记', mac ? 'Cmd+.' : 'Alt+↓', mac ? 'Alt+↓' : 'Alt+.'],
  zoomOut: ['返回上一级', mac ? 'Cmd+,' : 'Alt+↑', mac ? 'Alt+↑' : 'Alt+,'],
  today: ['跳转到今天', opt + '+T'],
  expand: ['展开', mod + '+↓'],
  collapse: ['折叠', mod + '+↑'],
  toggle: ['切换展开与折叠', 'Ctrl+Space'],
  indent: ['缩进', 'Tab'],
  outdent: ['取消缩进', 'Shift+Tab'],
  moveUp: ['向上移动', action + '+Shift+↑'],
  moveDown: ['向下移动', action + '+Shift+↓'],
  nextSibling: ['聚焦下一条同级笔记', both + '+↓'],
  prevSibling: ['聚焦上一条同级笔记', both + '+↑'],
  complete: ['切换完成状态', mod + '+Enter'],
  duplicate: ['创建副本', action + '+Shift+D'],
  export: ['导出', action + '+Shift+E'],
  remove: ['删除选中的笔记', 'Backspace', mod + '+Shift+Backspace'],
  move: ['移动到…', mac ? 'Ctrl+Cmd+M' : 'Alt+Ctrl+M'],
  note: ['添加或编辑备注', 'Shift+Enter'],
  search: ['搜索或退出搜索', 'Esc'],
  completed: ['显示或隐藏已完成', mod + '+O', mod + '+Shift+O'],
  star: ['收藏或取消收藏当前页', mod + '+Shift+8'],
  home: ['返回首页', mod + "+'"],
  jump: ['快速跳转', mod + '+K', mod + '+;'],
  palette: ['命令面板', 'Alt+W'],
  bold: ['加粗', mod + '+B'],
  italic: ['斜体', mod + '+I'],
  underline: ['下划线', mod + '+U'],
  strike: ['删除线', mod + '+Shift+X'],
  code: ['行内代码', mod + '+Shift+C'],
  highlight: ['高亮', mod + '+Shift+H', mod + '+H'],
  link: ['选中文字添加链接，或编辑光标处的链接', mod + '+K'],
  left: ['显示或隐藏左侧栏', mac ? 'Ctrl+L' : 'Alt+Shift+B'],
  help: ['显示或隐藏快捷键', mod + '+/'],
  pane: ['打开或聚焦窗格', pane + '+1–8'],
  sendPane: ['在指定窗格打开笔记', toPane + '+1–8'],
  newPane: ['新建窗格', opt + '+R'],
  closePane: ['关闭当前窗格', mac ? 'Ctrl+Cmd+W' : 'Alt+Ctrl+W'],
  mirror: ['复制为镜像', action + '+Shift+M'],
  copyLink: ['复制笔记链接', action + '+Shift+L'],
  shareLink: ['复制外部分享链接', 'Alt+L'],
  previousPage: ['进入上一个同级页面', page + '+Shift+9'],
  nextPage: ['进入下一个同级页面', page + '+Shift+0'],
  heading: ['一级标题', both + '+1'],
  heading2: ['二级标题', both + '+2'],
  heading3: ['三级标题', both + '+3'],
  paragraph: ['段落', both + '+4'],
  codeBlock: ['代码块', both + '+6'],
  quote: ['引用', both + '+7'],
  bullet: ['普通圆点', both + '+8'],
  todo: ['待办事项', both + '+9'],
  number: ['编号列表', both + '+0'],
  comment: ['添加评论', 'Ctrl+M'],
  read: ['标记为已读', mod + '+Shift+Enter'],
  chat: ['打开或关闭 AI 对话', opt + '+C'],
  ai: ['创建 AI 节点', 'Alt+Shift+Space'],
  previousUnread: ['上一条未读', (mac ? 'Alt+Ctrl' : both) + '+P'],
  nextUnread: ['下一条未读', (mac ? 'Alt+Ctrl' : both) + '+N'],
  present: ['演示模式', mod + '+Shift+P'],
  sync: ['保存并同步', mod + '+S'],
  undo: ['撤销', mod + '+Z'],
  redo: ['重做', mod + '+Y', mod + '+Shift+Z'],
  print: ['打印', mod + '+P'],
  capture: ['快速记录', mod + '+Shift+Space'],
  split: ['拆分节点', 'Enter'],
  merge: ['行首合并', 'Backspace'],
} as const
export type Shortcut = keyof typeof bindings
export const shortcuts = Object.keys(bindings) as Shortcut[]
const map = new Map<string, Shortcut>()
function register(key: string, action: Shortcut) {
  if (action === 'remove' && key === 'Backspace') return // Resolved by outline selection before editor shortcuts.
  const parts = key.split('+')
  const last = parts.pop()!
  const prefix = parts.sort().join('+') + ':'
  if (last === '1–8') {
    for (let i = 1; i <= 8; i++) if (!map.has(prefix + i)) map.set(prefix + i, action)
  } else map.set(prefix + last, action)
}
for (const id of shortcuts) {
  if (id === 'link') continue // Ctrl+K is resolved against the selection by the editor.
  for (const key of bindings[id].slice(1)) register(key, id)
}
if (linux) {
  for (const [key, id] of [
    ['Alt+1–8', 'pane'],
    ['Alt+Shift+9', 'previousPage'],
    ['Alt+Shift+0', 'nextPage'],
    ['Alt+Ctrl+Shift+8', 'sendPane'],
  ] as const)
    register(key, id)
}
if (mac) {
  register('Ctrl+/', 'help')
  register('Ctrl+O', 'completed')
  register('Ctrl+Shift+O', 'completed')
  register('Alt+Shift+↑', 'moveUp')
  register('Alt+Shift+↓', 'moveDown')
}
const codes: Record<string, string> = {
  ArrowDown: '↓',
  ArrowUp: '↑',
  Slash: '/',
  NumpadDivide: '/',
  Quote: "'",
  Semicolon: ';',
  Comma: ',',
  Period: '.',
  Escape: 'Esc',
  NumpadEnter: 'Enter',
  ' ': 'Space',
}
export function keyOf(event: KeyboardEvent) {
  const code = event.code || event.key
  return (
    codes[code] ??
    (/^(Key[A-Z]|Digit\d)$/.test(code) ? code.slice(-1) : code.length === 1 ? code.toUpperCase() : code)
  )
}
export function linkShortcut(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.altKey &&
    (event.ctrlKey || event.metaKey) &&
    keyOf(event) === 'K'
  )
}
export function shortcut(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.getModifierState?.('AltGraph')
  )
    return
  const modifiers = [
    event.altKey && 'Alt',
    event.metaKey && 'Cmd',
    event.ctrlKey && 'Ctrl',
    event.shiftKey && 'Shift',
  ].filter(Boolean)
  return map.get(modifiers.join('+') + ':' + keyOf(event))
}
export function hint(id: Shortcut) {
  return bindings[id][1]
}
export const linuxConflict = linux
