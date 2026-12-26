// Every visible string is written in both languages, as t(chinese, english).
// This Chinese fork keeps Chinese as the default language; English is still available.
export type T = (zh: string, en: string) => string

export function translator(locale: string): T {
  return /^en(?:-|$)/i.test(locale) ? (_zh, en) => en : (zh) => zh
}
