import { useMemo, useState } from 'react'
import { Play } from 'lucide-react'
import type { Item, Mark } from './store'
import { overlapsLink, pastedLinks } from './webAddress'
import './youtube.css'

const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'])
const embedHosts = new Set(['www.youtube-nocookie.com', 'youtube-nocookie.com'])

function youtubeVideo(href: string) {
  const url = new URL(href)
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) return
  const host = url.hostname
  const path = url.pathname.replace(/\/$/, '')
  let id: string | null | undefined
  if (host === 'youtu.be') {
    id = /^\/([^/]+)$/.exec(path)?.[1]
  } else if (youtubeHosts.has(host)) {
    id =
      path === '/watch'
        ? url.searchParams.get('v')
        : /^\/(?:shorts|embed|live)\/([^/]+)$/.exec(path)?.[1]
  } else if (embedHosts.has(host)) {
    id = /^\/embed\/([^/]+)$/.exec(path)?.[1]
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return
  return { id, shorts: path.startsWith('/shorts/'), href }
}

function videoLinks(text: string, marks: Mark[] = []) {
  if (!marks.length && !text.includes('://')) return []
  const links = [
    ...marks.filter((mark) => mark.style === 'link'),
    ...pastedLinks(text).filter((link) => !overlapsLink(marks, link)),
  ].sort((a, b) => a.from - b.from)
  return links.flatMap((mark) => {
    if (!mark.href) return []
    try {
      const video = youtubeVideo(mark.href)
      return video ? [video] : []
    } catch {
      return []
    }
  })
}

type Video = NonNullable<ReturnType<typeof youtubeVideo>>

function Player({ video }: { video: Video }) {
  const [playing, play] = useState(false)
  const [thumbnailFailed, hideThumbnail] = useState(false)
  const label = video.shorts ? 'YouTube Shorts' : 'YouTube 视频'

  return (
    <div className="youtube-video">
      {playing ? (
        <iframe
          className="youtube-screen"
          title={label}
          src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&playsinline=1`}
          referrerPolicy="strict-origin"
          allow="autoplay; encrypted-media; fullscreen"
          allowFullScreen
        />
      ) : (
        <button
          className="youtube-screen youtube-preview"
          aria-label={`播放 ${label}`}
          onClick={() => play(true)}
        >
          {!thumbnailFailed && (
            <img
              src={`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => hideThumbnail(true)}
            />
          )}
          <span className="youtube-label">{label}</span>
          <span className="youtube-play" aria-hidden="true">
            <Play fill="currentColor" />
          </span>
        </button>
      )}
      {playing && (
        <div className="youtube-actions">
          <button onClick={() => play(false)}>关闭播放器</button>
          <a href={video.href} target="_blank" rel="noopener noreferrer">
            在 YouTube 打开
          </a>
        </div>
      )}
    </div>
  )
}

export function YouTubePreviews({ node }: { node: Item }) {
  const { content, note, meta } = node
  const videos = useMemo(() => {
    const ordered = [...videoLinks(content, meta.marks), ...videoLinks(note, meta.note_links)]
    const unique = new Map<string, Video>()
    for (const video of ordered) {
      if (!unique.has(video.id)) unique.set(video.id, video)
    }
    return [...unique.values()]
  }, [content, note, meta.marks, meta.note_links])

  return videos.map((video) => <Player key={node.id + ':' + video.id} video={video} />)
}
