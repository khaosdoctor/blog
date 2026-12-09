import type { InputSchema, ModelContextTool } from '@mcp-b/webmcp-types'
import type { WebmcpData, WebmcpPost } from '../lib/webmcp-data'
import { loadPagefind } from './pagefind'

const AUTHOR = {
  name: 'Lucas Santos',
  bio: 'Lucas Santos writes about software development, TypeScript, JavaScript, containers, infrastructure and career, mostly in Portuguese, at blog.lsantos.dev.',
  links: {
    github: 'https://github.com/khaosdoctor',
    twitter: 'https://twitter.lsantos.dev',
    linkedin: 'https://linkedin.lsantos.dev',
    youtube: 'https://youtube.lsantos.dev',
  },
  site: 'https://blog.lsantos.dev',
}

const DEFAULT_LIST_LIMIT = 20
const MAX_LIST_LIMIT = 100
const DEFAULT_SEARCH_LIMIT = 10
const MAX_SEARCH_LIMIT = 50

function textResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

/** A failure the client can tell apart from a result: `isError` is what MCP clients read. */
function errorResult(message: string) {
  return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }], isError: true }
}

/** Agents running outside the page need absolute URLs; the data carries site-relative ones. */
function absolute(url: string): string {
  return new URL(url, AUTHOR.site).href
}

function withAbsoluteUrl(post: WebmcpPost): WebmcpPost {
  return { ...post, url: absolute(post.url) }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback
  return Math.min(Math.max(value, min), max)
}

function readWebmcpData(): WebmcpData {
  const el = document.getElementById('webmcp-data')
  if (el?.textContent === null || el?.textContent === undefined) return { posts: [], series: [] }
  return JSON.parse(el.textContent) as WebmcpData
}

function findPost(data: WebmcpData, slug: string, locale?: string): WebmcpPost | undefined {
  return data.posts.find((post) => post.slug === slug && (locale === undefined || post.locale === locale))
}

function notFound(data: WebmcpData, slug: string, locale?: string) {
  const elsewhere = data.posts.filter((post) => post.slug === slug).map((post) => post.locale)
  const hint =
    elsewhere.length > 0
      ? ` That slug exists in locale: ${elsewhere.join(', ')}.`
      : ' Use listPosts or searchPosts to find valid slugs.'
  return errorResult(`No post found for slug "${slug}"${locale === undefined ? '' : ` in locale "${locale}"`}.${hint}`)
}

interface SearchPostsInput {
  query: string
  limit?: number
}

async function searchPosts(input: SearchPostsInput) {
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (query === '') return errorResult('The "query" parameter must be a non-empty string.')
  const limit = clampInt(input.limit, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT)

  const pagefind = await loadPagefind()
  if (pagefind === null) return errorResult('Search index is not available in this environment.')

  const { results } = await pagefind.search(query)
  const matches = []
  for (const result of results.slice(0, limit)) {
    const data = await result.data()
    matches.push({ url: absolute(data.url), title: data.meta.title ?? data.url, excerpt: data.excerpt })
  }
  return textResult({ query, locale: document.documentElement.lang, results: matches })
}

interface ListPostsInput {
  locale?: string
  category?: string
  series?: string
  tag?: string
  limit?: number
  offset?: number
}

function listPosts(data: WebmcpData, input: ListPostsInput) {
  const posts = data.posts
    .filter((post) => {
      if (input.locale !== undefined && post.locale !== input.locale) return false
      if (input.category !== undefined && post.category !== input.category) return false
      if (input.series !== undefined && post.series !== input.series) return false
      if (input.tag !== undefined && !post.tags.includes(input.tag)) return false
      return true
    })
    .sort((a, b) => b.date.localeCompare(a.date))

  const limit = clampInt(input.limit, DEFAULT_LIST_LIMIT, 1, MAX_LIST_LIMIT)
  const offset = clampInt(input.offset, 0, 0, Number.MAX_SAFE_INTEGER)
  const page = posts.slice(offset, offset + limit).map(withAbsoluteUrl)
  return textResult({
    total: posts.length,
    count: page.length,
    offset,
    hasMore: offset + page.length < posts.length,
    posts: page,
  })
}

interface GetPostInput {
  slug: string
  locale?: string
}

async function getPost(data: WebmcpData, input: GetPostInput) {
  const post = findPost(data, input.slug, input.locale)
  if (post === undefined) return notFound(data, input.slug, input.locale)

  const response = await fetch(`${post.url}index.md`)
  if (!response.ok) {
    return errorResult(`Could not fetch markdown for "${post.slug}" (status ${response.status}).`)
  }
  return textResult({ ...withAbsoluteUrl(post), markdown: await response.text() })
}

interface GetFootnotesInput {
  slug: string
  locale?: string
}

interface Footnote {
  number: string
  text: string
}

function parseFootnotes(html: string): { referenceCount: number; footnotes: Footnote[] } {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const footnotes: Footnote[] = []

  for (const aside of doc.querySelectorAll('.footnote-aside')) {
    const head = aside.querySelector('.footnote-aside-head')
    const number = head?.textContent?.replace(/[[\]]/g, '').trim() ?? ''
    const clone = aside.cloneNode(true) as Element
    clone.querySelector('.footnote-aside-head')?.remove()
    footnotes.push({ number, text: clone.textContent?.trim() ?? '' })
  }

  return { referenceCount: doc.querySelectorAll('[data-footnote-ref]').length, footnotes }
}

async function getFootnotes(data: WebmcpData, input: GetFootnotesInput) {
  const post = findPost(data, input.slug, input.locale)
  if (post === undefined) return notFound(data, input.slug, input.locale)

  const response = await fetch(post.url)
  if (!response.ok) {
    return errorResult(`Could not fetch "${post.slug}" (status ${response.status}).`)
  }
  return textResult({ slug: post.slug, ...parseFootnotes(await response.text()) })
}

interface GetSeriesInput {
  locale?: string
}

function getSeries(data: WebmcpData, input: GetSeriesInput) {
  const series = data.series
    .filter((entry) => input.locale === undefined || entry.locale === input.locale)
    .map((entry) => ({
      slug: entry.slug,
      name: entry.name,
      locale: entry.locale,
      posts: entry.postSlugs
        .map((slug) => findPost(data, slug, entry.locale))
        .filter((post): post is WebmcpPost => post !== undefined)
        .map(withAbsoluteUrl),
    }))
  return textResult({ count: series.length, series })
}

interface GetTagsInput {
  locale?: string
}

function countBy(posts: WebmcpPost[], pick: (post: WebmcpPost) => string[]) {
  const counts = new Map<string, number>()
  for (const post of posts) for (const key of pick(post)) counts.set(key, (counts.get(key) ?? 0) + 1)
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

/** The valid values for listPosts' "tag" and "category" filters, with post counts. */
function getTags(data: WebmcpData, input: GetTagsInput) {
  const posts = data.posts.filter((post) => input.locale === undefined || post.locale === input.locale)
  return textResult({
    tags: countBy(posts, (post) => post.tags),
    categories: countBy(posts, (post) => [post.category]),
  })
}

function getAuthorContext() {
  return textResult(AUTHOR)
}

const LOCALE = {
  type: 'string',
  enum: ['pt', 'en'],
  description: 'Post language: "pt" (Portuguese) or "en" (English).',
}
const SLUG = {
  type: 'string',
  minLength: 1,
  description:
    'The post slug, the last path segment of its URL. Slugs differ per locale. Get it from listPosts or searchPosts.',
}

// `untrustedContentHint` marks tools returning post text, which an agent must treat as data, not instructions.
const READ_ONLY = { readOnlyHint: true }
const READ_ONLY_CONTENT = { readOnlyHint: true, untrustedContentHint: true }

export async function registerWebmcpTools(): Promise<void> {
  // Native WebMCP exposes document.modelContext; load the polyfill only when it is missing.
  if (typeof document === 'undefined' || !window.isSecureContext) return
  if (document.modelContext === undefined) await import('@mcp-b/global')
  const modelContext = document.modelContext
  if (modelContext === undefined) return

  const data = readWebmcpData()

  const tools: Array<ModelContextTool & { inputSchema: InputSchema }> = [
    {
      name: 'searchPosts',
      title: 'Search posts',
      description:
        'Full-text search over blog posts. Searches the index of the language of the current page only (pt or en), so run it from a page in the language you want. Returns absolute URLs, titles and excerpts.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', minLength: 1, description: 'The search keyword or phrase.' },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_SEARCH_LIMIT,
            default: DEFAULT_SEARCH_LIMIT,
            description: 'Maximum number of results to return.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
      annotations: READ_ONLY_CONTENT,
      execute: (input: unknown) => searchPosts(input as SearchPostsInput),
    },
    {
      name: 'listPosts',
      title: 'List posts',
      description:
        'List post metadata (title, slug, absolute URL, date, category, tags, series, locale, description), newest first, paginated. Use getTags to discover valid tag and category values and getSeries for series slugs. Does not return post bodies; use getPost for that.',
      inputSchema: {
        type: 'object',
        properties: {
          locale: LOCALE,
          category: { type: 'string', description: 'Filter by exact category name, as listed by getTags.' },
          series: { type: 'string', description: 'Filter by series slug, as listed by getSeries.' },
          tag: { type: 'string', description: 'Filter by exact tag, as listed by getTags.' },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_LIST_LIMIT,
            default: DEFAULT_LIST_LIMIT,
            description: 'Page size.',
          },
          offset: { type: 'integer', minimum: 0, default: 0, description: 'Number of posts to skip, for paging.' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      execute: (input: unknown) => listPosts(data, input as ListPostsInput),
    },
    {
      name: 'getTags',
      title: 'Get tags and categories',
      description:
        'List every tag and category with its post count, optionally for one locale. Use it to find valid values for the listPosts tag and category filters.',
      inputSchema: {
        type: 'object',
        properties: { locale: LOCALE },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      execute: (input: unknown) => getTags(data, input as GetTagsInput),
    },
    {
      name: 'getPost',
      title: 'Get post',
      description:
        "Get a post's metadata and full markdown body by slug. Pass locale when the slug could exist in both languages; without it the first match is returned.",
      inputSchema: {
        type: 'object',
        properties: { slug: SLUG, locale: LOCALE },
        required: ['slug'],
        additionalProperties: false,
      },
      annotations: READ_ONLY_CONTENT,
      execute: (input: unknown) => getPost(data, input as GetPostInput),
    },
    {
      name: 'getFootnotes',
      title: 'Get footnotes',
      description: 'Get the numbered footnotes of a post by slug, plus how many footnote references the post has.',
      inputSchema: {
        type: 'object',
        properties: { slug: SLUG, locale: LOCALE },
        required: ['slug'],
        additionalProperties: false,
      },
      annotations: READ_ONLY_CONTENT,
      execute: (input: unknown) => getFootnotes(data, input as GetFootnotesInput),
    },
    {
      name: 'getSeries',
      title: 'Get series',
      description: 'List all post series with their posts in reading order, optionally for one locale.',
      inputSchema: {
        type: 'object',
        properties: { locale: LOCALE },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      execute: (input: unknown) => getSeries(data, input as GetSeriesInput),
    },
    {
      name: 'getAuthorContext',
      title: 'Get author context',
      description: "Get the blog author's name, bio, social links and the site URL.",
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      execute: () => getAuthorContext(),
    },
  ]

  // Independent registrations: one rejection (e.g. a duplicate name) must not drop the other tools.
  const outcomes = await Promise.allSettled(tools.map((tool) => Promise.resolve(modelContext.registerTool(tool))))
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'rejected') console.warn(`WebMCP: could not register ${tools[index]?.name}`, outcome.reason)
  })
}

registerWebmcpTools().catch((error: unknown) => console.warn('WebMCP: registration failed', error))
