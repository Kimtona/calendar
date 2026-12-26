export interface TextPart {
  text: string
  /** Set when the text is a web address. */
  href?: string
}

// The host is ASCII only, so in "https://example.com에서" the link ends before 에서.
const URL_PATTERN = /(?<![\w@./-])(?:https?:\/\/|www\.)[\w.-]+(?::\d+)?(?:[/?#][^\s<>"]*)?/gi

/** Drops punctuation that belongs to the sentence, keeping brackets opened inside the URL. */
function trimUrl(url: string): string {
  for (;;) {
    const last = url.at(-1)!
    const unmatched = last === ')' && url.split(')').length > url.split('(').length
    if (!unmatched && !/[.,;:!?'\]}]/.test(last)) return url
    url = url.slice(0, -1)
  }
}

/** Splits text into plain parts and links. Only http and https addresses become links. */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = []
  let end = 0
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = trimUrl(match[0])
    const href = /^http/i.test(url) ? url : `https://${url}`
    if (!URL.canParse(href)) continue
    if (match.index > end) parts.push({ text: text.slice(end, match.index) })
    parts.push({ text: url, href })
    end = match.index + url.length
  }
  if (end < text.length) parts.push({ text: text.slice(end) })
  return parts
}
