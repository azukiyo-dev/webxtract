import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { extract, modelVersion } from '../../packages/dom-extractor/dist/index.js'
import { isLikelyArticleUrl, parseFeed } from './rss.js'
import { sources } from './sources.js'

const ROOT = dirname(fileURLToPath(import.meta.url))
const DEFAULT_OUT = resolve(ROOT, '../../site/blogs-catalog.json')
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAX_HTML_BYTES = 2 * 1024 * 1024
const MAX_FEED_BYTES = 6 * 1024 * 1024
const MAX_MARKDOWN_CHARS = 80_000
const BLOCKED_TITLE = /^(?:attention required!?|just a moment\.?|access denied|please wait\.?|403 forbidden)$/i

function arg(name, fallback) {
  const flag = process.argv.find((item) => item.startsWith(`--${name}=`))
  return flag ? flag.slice(name.length + 3) : fallback
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`)
}

function articleId(url) {
  return createHash('sha1').update(url).digest('hex').slice(0, 12)
}

function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function publicDomain(job, pageUrl, extracted) {
  try {
    const page = new URL(pageUrl)
    const hostname = page.hostname.replace(/^www\./, '')
    if (hostname === 'medium.com') {
      const pub = page.pathname.split('/').filter(Boolean)[0]
      if (pub && !pub.startsWith('@')) return `medium.com/${pub}`
    }
    return extracted || hostname || host(job.source.home)
  } catch {
    return extracted || host(job.source.home)
  }
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length)
  let next = 0
  async function run() {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return results
}

function isChallengePage(html, status) {
  if (status && status >= 400) return true
  return /<title>\s*(?:Attention Required!?|Just a moment\.?|Access [Dd]enied|Please wait\.?)/i.test(html)
    || /cf-browser-verification|challenge-platform|cdn-cgi\/challenge-platform/i.test(html)
}

function escapeAttr(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]))
}

function htmlFromFeed(job) {
  if (!job.html) return null
  return `<!doctype html><html><head><title>${escapeAttr(job.title)}</title>
<meta name="author" content="${escapeAttr(job.author)}">
<meta property="article:published_time" content="${escapeAttr(job.publishedAt)}">
</head><body><article><h1>${escapeAttr(job.title)}</h1>${job.html}</article></body></html>`
}

async function fetchText(url, timeoutMs, maxBytes = MAX_HTML_BYTES) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ac.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml,application/rss+xml,application/atom+xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
    })
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new Error('body too large')
    return { url: res.url || url, status: res.status, text: buf.toString('utf8') }
  } catch (err) {
    const detail = err?.cause?.message || err?.message || err
    throw new Error(String(detail))
  } finally {
    clearTimeout(timer)
  }
}

function cleanAuthors(names) {
  const out = []
  const seen = new Set()
  for (const raw of names) {
    const name = String(raw || '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (name.length < 2 || name.length > 80) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out.slice(0, 6)
}

function excerpt(text, max = 220) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max).replace(/\s+\S*$/, '')}…`
}

function toIsoDay(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString().slice(0, 10)
}

async function loadFeed(source, timeoutMs, postsPerDomain) {
  try {
    const { text, status, url } = await fetchText(source.rss, timeoutMs, MAX_FEED_BYTES)
    if (isChallengePage(text, status)) {
      return { source, items: [], error: `HTTP ${status}` }
    }
    const items = parseFeed(text, url || source.rss)
      .filter((item) => isLikelyArticleUrl(item.url))
      .slice(0, postsPerDomain)
    return { source, items, error: items.length ? null : 'no-items' }
  } catch (err) {
    return { source, items: [], error: String(err?.message || err) }
  }
}

async function extractPost(job, timeoutMs) {
  try {
    let pageHtml = null
    let pageUrl = job.url
    try {
      const page = await fetchText(job.url, timeoutMs)
      pageUrl = page.url
      if (!isChallengePage(page.text, page.status)) pageHtml = page.text
    } catch {
      pageHtml = null
    }
    if (!pageHtml) pageHtml = htmlFromFeed(job)
    if (!pageHtml) return { ok: false, reason: 'fetch-failed', job }
    const result = await extract(pageHtml, {
      url: pageUrl,
      formats: ['text', 'markdown'],
    })
    if (!result.isArticle || !result.title || !result.markdown || BLOCKED_TITLE.test(result.title)) {
      return { ok: false, reason: 'not-article', job }
    }
    const authors = cleanAuthors(result.authors?.length ? result.authors : [job.author])
    return {
      ok: true,
      article: {
        id: articleId(pageUrl),
        url: pageUrl,
        title: result.title,
        domain: publicDomain(job, pageUrl, result.domain),
        site: result.site || job.source.name,
        source: job.source.name,
        authors,
        publishedAt: result.publishedAt || toIsoDay(job.publishedAt),
        wordCount: result.wordCount ?? 0,
        excerpt: excerpt(result.bodyText || result.markdown),
        markdown: result.markdown.slice(0, MAX_MARKDOWN_CHARS),
      },
    }
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), job }
  }
}

function roundRobin(groups) {
  const queues = groups.map((group) => [...group])
  const out = []
  let added = true
  while (added) {
    added = false
    for (const queue of queues) {
      if (!queue.length) continue
      out.push(queue.shift())
      added = true
    }
  }
  return out
}

export async function runEtl({
  sourceList = sources,
  postsPerDomain = 6,
  targetArticles = 500,
  concurrency = 8,
  timeoutMs = 12_000,
} = {}) {
  const started = Date.now()
  const feeds = await mapPool(sourceList, concurrency, (source) =>
    loadFeed(source, timeoutMs, postsPerDomain),
  )
  const liveFeeds = feeds.filter((feed) => feed.items.length)
  const jobs = roundRobin(
    liveFeeds.map((feed) =>
      feed.items.map((item) => ({
        url: item.url,
        title: item.title,
        author: item.author,
        publishedAt: item.publishedAt,
        html: item.html,
        source: feed.source,
      })),
    ),
  )

  const articles = []
  const failures = []
  const seen = new Set()
  await mapPool(jobs, concurrency, async (job) => {
    if (articles.length >= targetArticles) return
    const row = await extractPost(job, timeoutMs)
    if (!row.ok) {
      failures.push({ url: job.url, domain: host(job.url), reason: row.reason })
      return
    }
    if (seen.has(row.article.id) || articles.length >= targetArticles) return
    seen.add(row.article.id)
    articles.push(row.article)
    if (articles.length % 25 === 0) {
      console.error(`extracted ${articles.length}/${targetArticles}`)
    }
  })

  articles.sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')))
  return {
    generatedAt: new Date().toISOString(),
    modelVersion,
    stats: {
      sourceCount: sourceList.length,
      feedsOk: liveFeeds.length,
      feedsFailed: feeds.length - liveFeeds.length,
      candidates: jobs.length,
      extracted: articles.length,
      failed: failures.length,
      domains: new Set(articles.map((item) => item.domain)).size,
      elapsedMs: Date.now() - started,
    },
    feedErrors: feeds
      .filter((feed) => feed.error)
      .map((feed) => ({ name: feed.source.name, rss: feed.source.rss, error: feed.error })),
    articles,
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] || '')).href) {
  const postsPerDomain = Number(arg('posts', '6'))
  const targetArticles = Number(arg('target', '500'))
  const concurrency = Number(arg('concurrency', '8'))
  const limitSources = Number(arg('limit-sources', '0'))
  const out = resolve(arg('out', DEFAULT_OUT))
  const sourceList = limitSources > 0 ? sources.slice(0, limitSources) : sources
  if (hasFlag('help')) {
    console.log('Usage: node examples/eng-blogs/etl.mjs [--posts=6] [--target=500] [--concurrency=8] [--limit-sources=N] [--out=path]')
    process.exit(0)
  }
  console.error(`etl: ${sourceList.length} sources, ${postsPerDomain} posts/domain, target ${targetArticles}`)
  const catalog = await runEtl({ sourceList, postsPerDomain, targetArticles, concurrency })
  const { feedErrors, ...published } = catalog
  if (feedErrors.length) console.error(`feed errors: ${feedErrors.length}`)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, `${JSON.stringify(published)}\n`)
  console.error(`wrote ${catalog.articles.length} articles from ${catalog.stats.domains} domains to ${out}`)
  console.error(JSON.stringify(catalog.stats, null, 2))
}
