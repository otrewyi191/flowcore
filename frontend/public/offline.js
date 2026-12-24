const status = document.getElementById('status')
const drafts = document.getElementById('drafts')
try {
  const owner = sessionStorage.getItem('flowcore.recovery-owner')
  const entries = JSON.parse(sessionStorage.getItem('flowcore.pending-edits.v1') ?? '[]')
    .filter((entry) => entry.owner === owner)
  const latest = new Map()
  for (const entry of entries) latest.set(entry.id, entry)
  for (const entry of latest.values()) {
    const row = document.createElement('li')
    row.textContent = entry.text || '空白笔记'
    drafts.append(row)
  }
  status.textContent = latest.size
    ? '下面是这个标签页保留的编辑。恢复连接后，FlowCore 会继续同步。'
    : '这个标签页没有待同步编辑。'
} catch {
  status.textContent = '无法读取这个标签页的编辑恢复记录。'
}
document.getElementById('retry').onclick = () => location.reload()
window.addEventListener('online', () => location.reload())
