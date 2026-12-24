// Keep quoted phrases together. Embedded double quotes are escaped as "".
export function tokens(q: string): string[] {
  return q.match(/-?"(?:[^"]|"")*(?:"|$)|\S+/gu) ?? []
}

export function toggleTerm(q: string, term: string, group: string[] = [term]) {
  const { prefix, words } = searchParts(q)
  const active = words.some((w) => w.toLowerCase() === term.toLowerCase())
  const choices = new Set(group.flatMap((k) => [k.toLowerCase(), '-' + k.toLowerCase()]))
  const next = words.filter((w) => !choices.has(w.toLowerCase()))
  if (!active) next.push(term)
  return [...prefix, ...next].join(' ')
}

export function searchParts(q: string) {
  const words = tokens(q)
  const start = words.indexOf('>') + 1
  return { prefix: words.slice(0, start), words: words.slice(start) }
}

export function dayKey(diff = 0, base = new Date()) {
  const d = new Date(base)
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() + diff)
  return [
    String(d.getFullYear()).padStart(4, '0'),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}

// Move to the first day of the next Sunday-start calendar week.
export function nextWeekKey(base = new Date()) {
  return dayKey(7 - base.getDay(), base)
}

// Saved searches keep relative dates. Resolve them in the device's local time.
export function resolveDates(query: string) {
  const days: Record<string, string> = {
    today: dayKey(),
    tomorrow: dayKey(1),
    next7: dayKey() + '..' + dayKey(6),
    overdue: '..' + dayKey(-1),
  }
  return tokens(query)
    .map((token) => {
      const match = /^(-?)date:(today|tomorrow|next7|overdue)$/i.exec(token)
      if (!match) return token
      const key = match[2].toLowerCase()
      if (key === 'overdue' && match[1]) return token
      return match[1] + 'date:' + days[key] + (key === 'overdue' ? ' -is:completed' : '')
    })
    .join(' ')
}
