function decode(value) {
  return String(value ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function tag(block, name) {
  const named = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block)
  if (named) return decode(named[1])
  const href = new RegExp(`<${name}[^>]*\\shref=["']([^"']+)["']`, 'i').exec(block)
  return href ? decode(href[1]) : ''
}

function linkHref(block, base) {
  const links = [...block.matchAll(/<link\b([^>]*)>/gi)]
  const hrefs = []
  for (const [, attrs] of links) {
    const href = /href=["']([^"']+)["']/i.exec(attrs)?.[1]
    if (!href) continue
    const rel = /rel=["']([^"']+)["']/i.exec(attrs)?.[1] || ''
    try {
      const url = new URL(decode(href), base).href
      if (!/^https?:\/\//i.test(url)) continue
      hrefs.push({ url, rel })
    } catch {}
  }
  return hrefs.find((item) => /\balternate\b/i.test(item.rel))?.url
    || hrefs.find((item) => !/\b(?:self|replies|enclosure)\b/i.test(item.rel))?.url
    || ''
}

function htmlContent(block) {
  const names = ['content:encoded', 'content', 'description', 'summary']
  for (const name of names) {
    const named = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block)
    if (!named) continue
    const html = named[1]
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .trim()
    if (/<[a-z][\s\S]*>/i.test(html) && html.length > 80) return html
  }
  return ''
}

function chunks(xml, names) {
  const out = []
  for (const name of names) {
    const re = new RegExp(`<${name}\\b[\\s\\S]*?<\\/${name}>`, 'gi')
    let match
    while ((match = re.exec(xml))) out.push(match[0])
  }
  return out
}

export function parseFeed(xml, feedUrl) {
  const items = []
  const seen = new Set()
  const base = new URL(feedUrl)
  for (const block of chunks(xml, ['item', 'entry'])) {
    const href = linkHref(block, feedUrl) || tag(block, 'link') || tag(block, 'id') || tag(block, 'guid')
    if (!href) continue
    let url
    try {
      url = new URL(href, base).href
    } catch {
      continue
    }
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    items.push({
      url,
      title: tag(block, 'title'),
      publishedAt: tag(block, 'published') || tag(block, 'pubDate') || tag(block, 'updated') || tag(block, 'dc:date'),
      author: tag(block, 'dc:creator') || tag(block, 'author') || tag(block, 'name'),
      html: htmlContent(block),
    })
  }
  return items
}

export function isLikelyArticleUrl(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const path = url.pathname.replace(/\/+$/, '') || '/'
  if (path === '/') return false
  return !/(?:^|\/)(?:tag|tags|category|categories|author|authors|page|pages|label|labels|search|topic|topics)(?:\/|$)/i.test(path)
}
