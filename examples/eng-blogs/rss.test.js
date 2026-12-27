import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLikelyArticleUrl, parseFeed } from './rss.js'

const rss = `<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[Why we batched our writes]]></title>
      <link>https://example.org/blog/batched-writes</link>
      <pubDate>Thu, 04 May 2026 12:00:00 GMT</pubDate>
      <dc:creator>Tae Kim</dc:creator>
      <content:encoded><![CDATA[<p>Our crawler used to write one row per request.</p><p>We grouped the rows into batches of <strong>100</strong>.</p>]]></content:encoded>
    </item>
    <item>
      <title>Tags page</title>
      <link>https://example.org/blog/tag/etl</link>
    </item>
  </channel>
</rss>`

const atom = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Atom post</title>
    <link rel="self" href="https://example.org/feed.atom"></link>
    <link rel="alternate" href="/engineering/atom-post"></link>
    <published>2026-01-02T00:00:00Z</published>
    <author><name>Ada</name></author>
  </entry>
</feed>`

test('parseFeed reads RSS items', () => {
  const items = parseFeed(rss, 'https://example.org/feed.xml')
  assert.equal(items[0].url, 'https://example.org/blog/batched-writes')
  assert.equal(items[0].title, 'Why we batched our writes')
  assert.equal(items[0].author, 'Tae Kim')
  assert.match(items[0].publishedAt, /2026/)
  assert.match(items[0].html, /batches of <strong>100<\/strong>/)
})

test('parseFeed reads Atom entries and resolves relative links', () => {
  const items = parseFeed(atom, 'https://example.org/feed.xml')
  assert.equal(items[0].url, 'https://example.org/engineering/atom-post')
  assert.equal(items[0].author, 'Ada')
})

test('isLikelyArticleUrl skips indexes and tag pages', () => {
  assert.equal(isLikelyArticleUrl('https://example.org/blog/batched-writes'), true)
  assert.equal(isLikelyArticleUrl('https://example.org/'), false)
  assert.equal(isLikelyArticleUrl('https://example.org/blog/tag/etl'), false)
})
