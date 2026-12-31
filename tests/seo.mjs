import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const origin = 'https://moontogether.pages.dev/'
const slugs = ['watch-party-guide', 'watch-together-on-phone', 'movie-audio-sync-help']
const dist = file => readFile(new URL('../dist/' + file, import.meta.url), 'utf8')
test('public guide pages survive build with unique search metadata and safe navigation', async () => {
  const home = await dist('index.html')
  const titles = new Set()
  assert.match(home, /<link rel="canonical" href="https:\/\/moontogether\.pages\.dev\/">/)
  assert.match(home, /name="google-site-verification"/)
  assert.match(home, /id="create"/)
  assert.match(home, /id="guestAudioPanel"/)
  for (const slug of slugs) {
    assert.ok(home.includes('href="./' + slug + '.html"'))
    const page = await dist(slug + '.html')
    const title = page.match(/<title>([^<]+)<\/title>/)?.[1]
    assert.ok(title && !titles.has(title))
    titles.add(title)
    assert.ok(page.includes('rel="canonical" href="' + origin + slug + '"'))
    assert.match(page, /name="description" content="[^"]{50,}"/)
    assert.match(page, /<h1>[^<]+<\/h1>/)
    assert.ok(page.includes('href="/"'))
    assert.doesNotMatch(page, /<script|name="keywords"|cloudAccessCode|invitePassword/)
    for (const sibling of slugs) assert.ok(page.includes('href="/' + sibling + '.html"'))
  }
  const sitemap = await dist('sitemap.xml')
  const urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), x => x[1])
  assert.deepEqual(urls, [origin, ...slugs.map(slug => origin + slug)])
  const robots = await dist('robots.txt')
  assert.ok(robots.includes('Sitemap: ' + origin + 'sitemap.xml'))
  for (const path of ['/signal','/cloud','/moon-stream/']) assert.ok(robots.includes('Disallow: ' + path))
})
