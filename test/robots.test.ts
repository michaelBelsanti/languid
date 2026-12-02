import assert from 'node:assert/strict'
import { test } from 'node:test'
import { robotsTxt, sitemapXml } from '../src/docs.ts'

test('robots.txt opens the public pages and names the sitemap; the sitemap lists the front page and the docs', () => {
  const robots = robotsTxt('https://languid.ai')
  assert.match(robots, /^User-agent: \*\nAllow: \/\n/)
  assert.match(robots, /Disallow: \/agents\//)
  assert.match(robots, /Sitemap: https:\/\/languid\.ai\/sitemap\.xml/)
  const map = sitemapXml('https://languid.ai')
  assert.match(map, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/)
  assert.match(map, /<loc>https:\/\/languid\.ai\/<\/loc>/)
  assert.match(map, /<loc>https:\/\/languid\.ai\/docs\/quickstart<\/loc>/)
  assert.doesNotMatch(map, /\/agents\//)
})
