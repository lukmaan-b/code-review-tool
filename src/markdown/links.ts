export type Link = { kind: 'web'; href: string } | { kind: 'here'; anchor: string } | { kind: 'file'; path: string; anchor: string }

/** Where a link in the file at `from` leads. Null for anything that isn't a web page, an email address or a file in the project. */
export function linkFrom(from: string, href: string): Link | null {
  if (/^(https?:|mailto:)/i.test(href)) return { kind: 'web', href }
  if (href.startsWith('//')) return { kind: 'web', href: `https:${href}` }
  // Control characters and backslashes are how a harmful address pretends to be a path.
  if (/^[a-z][a-z\d+.-]*:|\\/i.test(href) || [...href].some(c => c < ' ')) return null
  const hash = href.indexOf('#')
  const anchor = decode(hash < 0 ? '' : href.slice(hash + 1))
  const path = decode((hash < 0 ? href : href.slice(0, hash)).replace(/\?.*$/, ''))
  if (!path) return { kind: 'here', anchor }
  const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else if (part && part !== '.') parts.push(part)
  }
  return { kind: 'file', path: parts.join('/'), anchor }
}

function decode(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
