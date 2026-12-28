export const writingFonts = {
  zhenkai: '霞鹜臻楷（默认）',
  wenkai: '霞鹜文楷',
  courier: 'Courier Prime',
  system: '系统默认字体',
}

export type WritingFont = keyof typeof writingFonts
export const defaultWritingFont: WritingFont = 'zhenkai'
export const trialWritingFontKey = 'flowcore.trial.writing-font'

export function trialWritingFont(): WritingFont {
  try {
    const value = localStorage.getItem(trialWritingFontKey)
    if (value === 'courier' || value === 'system') return value
  } catch {
    // Storage may be unavailable in a private browser session.
  }
  return defaultWritingFont
}
