import type { Mark } from './store'

const hexColor = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i
const fontList = /^[\p{L}\p{N} "'_,\-]{1,180}$/u

export function fontValue(value: string) {
  return fontList.test(value) ? value : undefined
}

export function colorValue(value: string) {
  if (hexColor.test(value)) return value.toLowerCase()
  if (/^#[0-9a-f]{3,4}$/i.test(value))
    return '#' + [...value.slice(1)].map((digit) => digit.repeat(2)).join('').toLowerCase()
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(value)
  if (rgb) {
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4])
    const bytes = rgb.slice(1, 4).map(Number)
    if (alpha <= 0 || alpha > 1 || !Number.isFinite(alpha) || bytes.some((byte) => byte > 255)) return
    if (alpha < 1) bytes.push(Math.round(alpha * 255))
    return '#' + bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  if (/^[a-z]+$/i.test(value) && value !== 'transparent') {
    const context = document.createElement('canvas').getContext('2d')
    if (context) {
      context.fillStyle = '#010203'
      context.fillStyle = value
      if (hexColor.test(context.fillStyle) && context.fillStyle !== '#010203') return context.fillStyle
    }
  }
}

export function markStyle(mark: Mark) {
  const value = mark.value ?? ''
  if (mark.style === 'font' && fontValue(value)) return { fontFamily: value }
  if (mark.style === 'color' && hexColor.test(value)) return { color: value }
  if (mark.style === 'background' && hexColor.test(value)) return { backgroundColor: value }
  return undefined
}

export function markCSS(mark: Mark) {
  const style = markStyle(mark)
  if (!style) return ''
  if (style.fontFamily) return 'font-family:' + style.fontFamily
  if (style.backgroundColor) return 'background-color:' + style.backgroundColor
  return 'color:' + style.color
}
