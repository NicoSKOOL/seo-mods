import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { CannibalCheck, CannibalClash } from '../types'

// The DataWise connector's usual name when connected through claude.ai. Others
// are found by datawiseServer; "datawiseServer" in .seo-client.json overrides.
const DEFAULT_SERVER = 'claude.ai DataWise SEO'
const CONFIG_FILE = '.seo-client.json'
const MAX_CONFIG_DEPTH = 12
const DEFAULT_CONTENT_DIRS = ['src/content', 'src/pages', 'content', 'pages']
const PAGE_FILE = /\.(md|mdx|astro|html)$/i
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '.astro', '.next', '.wrangler'])
const MAX_FILES = 2000
const DAY_MS = 24 * 60 * 60 * 1000
const SIMILARITY = 0.6

type Row = Record<string, any>
type Config = {
  domain: string | null
  server: string | undefined
  contentDirs: string[]
  minImpressions: number
  useRankedKeywords: boolean
  locationCode?: number
  languageCode?: string
}
type LocalPage = { path: string; keyword: string }
type Clash = CannibalClash

const checks = atom({ plugin: 'cannibal-guard', key: 'checks' } as const, {} as Record<string, CannibalCheck>)

const STOPWORDS = new Set(
  'a an the in on at for of to and or near me best top my your with by from de la el los las en y o para del al con por cerca mejor'.split(' '),
)

export function tokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(word => word.length > 0 && !STOPWORDS.has(word))

  return new Set(words)
}

/** Share of words two keywords have in common (Jaccard over their meaningful words). */
export function similarity(a: string, b: string): number {
  const left = tokens(a)
  const right = tokens(b)
  if (left.size === 0 || right.size === 0) return 0
  const shared = [...left].filter(word => right.has(word)).length

  return shared / (left.size + right.size - shared)
}

/** The target keyword a page declares: frontmatter, an Astro const, or an HTML comment. */
export function targetKeyword(content: string): string | null {
  const head = content.slice(0, 4000)
  const match = head.match(
    /\b(?:target_?keyword|targetKeyword|primary_?keyword|primaryKeyword|focus_?keyword|focusKeyword|keyword)\b\s*[:=]\s*["'`]?([^"'`\n]+?)["'`]?\s*(?:;|,|-->|$)/im,
  )
  const keyword = match?.[1]?.trim()

  return keyword ? keyword : null
}

/** The page title, cut at a colon or dash ("OpenAI Dots for SEO: Give Your Dot..." becomes "OpenAI Dots for SEO"). */
export function titleKeyword(content: string): string | null {
  const head = content.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? ''
  const title = head.match(/^title\s*:\s*["']?(.+?)["']?\s*$/m)?.[1]
  if (!title) return null
  const main = title.split(/\s[:|–-]\s|:\s/)[0]?.trim()
  return main && main.length >= 4 ? main : null
}

/**
 * Whether every word of a 2+ word keyword appears in a page's keyword or title
 * ("track ai visibility" in "How to Track AI Visibility Without Guessing").
 */
export function isContained(keyword: string, pageKeyword: string): boolean {
  const words = tokens(keyword)
  if (words.size < 2) return false
  const page = tokens(pageKeyword)
  return [...words].every(word => page.has(word))
}

export const isOverridden = (content: string) => /\bcannibali[sz]ation\s*:\s*["']?ok\b/i.test(content.slice(0, 4000))

const bareDomain = (url: string) =>
  url.toLowerCase().replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '')

const NOT_CONNECTED =
  'DataWise is not connected. Connect it in Claude (Settings > Connectors), or run: claude mcp add --transport http datawise https://mcp.datawiseseo.com/mcp'

// The DataWise connector's name, found once per session.
let resolvedServer: string | null = null

/**
 * The name DataWise is connected under: the one .seo-client.json names, else
 * whichever connected server serves datawise_search_console (claude.ai
 * connector, or one added with `claude mcp add`), checked with a free call.
 */
async function datawiseServer($: EngineInterface, configured: string | undefined): Promise<string> {
  if (configured) return configured
  if (resolvedServer !== null) return resolvedServer
  const candidates: string[] = []
  const tools = await $.tool.list().catch(() => [])
  for (const tool of tools) {
    const prefix = tool.name.match(/^mcp__(.+)__datawise_search_console$/)?.[1]
    if (prefix === undefined) continue
    if (prefix.startsWith('claude_ai_')) candidates.push(`claude.ai ${prefix.slice('claude_ai_'.length).replace(/_/g, ' ')}`)
    candidates.push(prefix)
  }
  candidates.push(DEFAULT_SERVER, 'datawise', 'DataWise', 'datawise-seo')
  for (const name of [...new Set(candidates)]) {
    const result = await $.mcp.call(name, 'datawise_search_console', { action: 'list_properties' }).catch(() => null)
    if (result !== null && !result.isError) {
      resolvedServer = name
      return name
    }
  }
  throw new Error(NOT_CONNECTED)
}

async function datawise($: EngineInterface, configured: string | undefined, tool: string, args: Row): Promise<Row> {
  const server = await datawiseServer($, configured)
  const result = await $.mcp.call(server, tool, args)
  const text = result.content.find(block => block.type === 'text')?.text ?? ''
  if (result.isError) throw new Error(`${tool}: ${text.slice(0, 200)}`)

  return JSON.parse(text)
}

/**
 * Finds .seo-client.json in the session's folder or the nearest folder above
 * it, the way git finds .git, so a session started in a subfolder or a
 * worktree still finds the project's config.
 */
async function findConfig($: EngineInterface): Promise<{ dir: string; raw: Row } | null> {
  let dir = await $.session.cwd()
  for (let depth = 0; depth < MAX_CONFIG_DEPTH; depth++) {
    const path = `${dir}/${CONFIG_FILE}`
    if (await $.fs.exists(path)) return { dir, raw: JSON.parse(await $.fs.read(path)) }
    const parent = dir.replace(/\/[^/]+\/?$/, '')
    if (parent === dir || parent === '') return null
    dir = parent
  }
  return null
}

/** A line in the transcript the person sees and the model never reads. */
async function notice($: EngineInterface, text: string): Promise<void> {
  await $.session.append({ message: { type: 'system', content: [{ type: 'text', text }] } }).catch(() => undefined)
}

async function loadConfig($: EngineInterface): Promise<Config & { dir: string | null }> {
  const found = await findConfig($)
  const raw: Row = found?.raw ?? {}

  return {
    dir: found?.dir ?? null,
    domain: typeof raw.domain === 'string' && raw.domain !== '' ? bareDomain(raw.domain) : null,
    server: raw.datawiseServer,
    contentDirs: Array.isArray(raw.contentDirs) ? raw.contentDirs : DEFAULT_CONTENT_DIRS,
    minImpressions: raw.cannibalization?.minImpressions ?? 20,
    useRankedKeywords: raw.cannibalization?.rankedKeywords ?? true,
    locationCode: raw.locationCode,
    languageCode: raw.languageCode,
  }
}

async function walk($: EngineInterface, dir: string, found: string[], depth = 0): Promise<void> {
  if (depth > 8 || found.length >= MAX_FILES) return
  const entries = await $.fs.list(dir).catch(() => [])
  for (const entry of entries) {
    if (found.length >= MAX_FILES) return
    const path = `${dir}/${entry.name}`
    if (entry.kind === 'dir' && !SKIP_DIRS.has(entry.name)) await walk($, path, found, depth + 1)
    else if (entry.kind === 'file' && PAGE_FILE.test(entry.name)) found.push(path)
  }
}

async function indexLocalPages($: EngineInterface, roots: string[], dirs: string[]): Promise<LocalPage[]> {
  const files: string[] = []
  for (const root of roots) for (const dir of dirs) await walk($, `${root}/${dir}`, files)
  const pages: LocalPage[] = []
  for (const path of files) {
    const content = await $.fs.read(path).catch(() => '')
    const keyword = targetKeyword(content) ?? titleKeyword(content)
    if (keyword !== null) pages.push({ path, keyword })
  }

  return pages.filter((page, i) => pages.findIndex(other => other.path === page.path) === i)
}

/** Search Console queries and DataForSEO ranked keywords, cached once a day per domain. */
type SearchData = { queries: Row[]; ranked: Row[]; problem: string | null }

async function searchData($: EngineInterface, config: Config): Promise<SearchData> {
  const domain = config.domain
  if (domain === null) return { queries: [], ranked: [], problem: 'no .seo-client.json with a domain, so only your pages were checked' }
  const cacheKey = `search:v3:${domain}`
  const cached = (await $.store.get(cacheKey)) as ({ at: number } & SearchData) | undefined
  if (cached !== undefined && (await $.clock.now()) - cached.at < DAY_MS) return cached

  let problem: string | null = null

  let queries: Row[] = []
  try {
    const { properties = [] } = await datawise($, config.server, 'datawise_search_console', { action: 'list_properties' })
    // A domain property (sc-domain:) covers every version of the site, so it wins.
    const property = (properties as Row[])
      .filter(row => row.kind === 'gsc' && row.is_enabled && bareDomain(row.site_url) === domain)
      .sort((a, b) => Number(String(b.site_url).startsWith('sc-domain:')) - Number(String(a.site_url).startsWith('sc-domain:')))[0]
    if (property !== undefined) {
      const result = await datawise($, config.server, 'datawise_search_console', {
        action: 'queries',
        property_id: property.id,
        sort: 'impressions',
        limit: 200,
      })
      queries = result.queries?.rows ?? []
    } else {
      problem = `no Search Console property for ${domain} in DataWise, so Search Console was not checked`
    }
  } catch (error) {
    // The local check still runs; the verdict says what was not checked.
    const message = String((error as Error).message ?? error)
    problem = message === NOT_CONNECTED ? NOT_CONNECTED : `DataWise could not be reached (${message.slice(0, 120)}), so Search Console was not checked`
  }

  let ranked: Row[] = []
  if (config.useRankedKeywords) {
    try {
      const result = await datawise($, config.server, 'datawise_ranked_keywords', {
        domain,
        limit: 100,
        ...(config.locationCode ? { location_code: config.locationCode } : {}),
        ...(config.languageCode ? { language_code: config.languageCode } : {}),
      })
      ranked = result.keywords ?? []
    } catch {
      // DataForSEO lookup is optional.
    }
  }

  const fresh = { at: await $.clock.now(), queries, ranked, problem }
  // A failed lookup is not cached, so the next check tries DataWise again.
  if (problem === null) await $.store.set(cacheKey, fresh)

  return fresh
}

export function findClashes(
  keyword: string,
  newPath: string,
  pages: LocalPage[],
  queries: Row[],
  ranked: Row[],
  minImpressions: number,
): Clash[] {
  const local: Clash[] = pages
    .filter(page => page.path !== newPath && (similarity(keyword, page.keyword) >= SIMILARITY || isContained(keyword, page.keyword)))
    .map(page => ({ source: 'local', path: page.path, keyword: page.keyword }))

  const matchedQueries = queries.filter(row => similarity(keyword, row.query) >= SIMILARITY)
  const totalImpressions = matchedQueries.reduce((total, row) => total + (row.impressions ?? 0), 0)
  const console: Clash[] =
    totalImpressions >= minImpressions
      ? matchedQueries
          .sort((a, b) => b.impressions - a.impressions)
          .slice(0, 3)
          .map(row => ({
            source: 'search-console',
            query: row.query,
            impressions: row.impressions,
            clicks: row.clicks,
            position: row.avg_position,
          }))
      : []

  const rankedClashes: Clash[] = ranked
    .filter(row => row.url && similarity(keyword, row.keyword) >= SIMILARITY)
    .sort((a, b) => a.position - b.position)
    .slice(0, 3)
    .map(row => ({ source: 'ranked', keyword: row.keyword, url: row.url, position: row.position, volume: row.search_volume }))

  return [...local, ...console, ...rankedClashes]
}

export function explain(keyword: string, newPath: string, clashes: Clash[], root: string): string {
  const relative = (path: string) => (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path)
  const lines = clashes.map(clash => {
    if (clash.source === 'local') return `- Existing page ${relative(clash.path)} already targets "${clash.keyword}".`
    if (clash.source === 'search-console') {
      return `- Google already shows this site for "${clash.query}": ${clash.impressions} impressions, ${clash.clicks} clicks, average position ${clash.position} (Search Console via DataWise).`
    }
    return `- ${clash.url} already ranks #${clash.position} for "${clash.keyword}" (${clash.volume}/mo).`
  })

  return [
    `Cannibalization Guard stopped this new page: ${relative(newPath)} targets "${keyword}", which the site already covers.`,
    ...lines,
    'Two pages on one keyword split rankings. Improve the existing page instead (add the new content there, or make the new page target a different keyword).',
    'Tell the user what was found. Only if the user confirms a separate page is intended, add `cannibalization: ok` to its frontmatter and write it again.',
  ].join('\n')
}

const shortPath = (path: string) => path.split('/').slice(-2).join('/')

// The site's pages and their keywords, read once per session (a module reload starts over).
let localIndex: { key: string; pages: LocalPage[] } | null = null

/** Runs every check for a keyword: the site's own pages, Search Console and ranked keywords. */
async function check($: EngineInterface, keyword: string, source: CannibalCheck['source'], page: string | null): Promise<CannibalCheck> {
  const cwd = await $.session.cwd()
  const config = await loadConfig($)
  const roots = [cwd, ...(config.dir !== null && config.dir !== cwd ? [config.dir] : [])]
  const key = roots.join('|')
  if (localIndex === null || localIndex.key !== key) {
    localIndex = { key, pages: await indexLocalPages($, roots, config.contentDirs) }
  }
  $.ui.status(`Cannibalization Guard: checking "${keyword}"`)
  const { queries, ranked, problem } = await searchData($, config)
  $.ui.status(undefined)

  return {
    keyword,
    source,
    page,
    domain: config.domain,
    pagesScanned: localIndex.pages.length,
    queriesChecked: queries.length,
    rankedChecked: ranked.length,
    problem,
    clashes: findClashes(keyword, page ?? '', localIndex.pages, queries, ranked, config.minImpressions),
  }
}


export function summarizeCheck(check: CannibalCheck): string {
  const head = `Cannibalization check for "${check.keyword}"${check.page ? ` (${shortPath(check.page)})` : ''}: `
  const caveat = check.problem ? ` Note: ${check.problem}.` : ''
  if (check.clashes.length === 0) {
    return `${head}no overlap. Checked ${check.pagesScanned} pages${check.problem === null ? `, ${check.queriesChecked} Search Console queries and ${check.rankedChecked} ranked keywords for ${check.domain}` : ''}. Safe to create.${caveat}`
  }
  const lines = check.clashes.map(clash =>
    clash.source === 'local'
      ? `- Page ${shortPath(clash.path)} targets "${clash.keyword}"`
      : clash.source === 'search-console'
        ? `- Search Console: "${clash.query}" ${clash.impressions} impressions, ${clash.clicks} clicks, position ${clash.position}`
        : `- ${clash.url} ranks #${clash.position} for "${clash.keyword}" (${clash.volume}/mo)`,
  )
  return [`${head}already covered. Improve the existing page instead of creating a new one.`, ...lines, ...(caveat ? [caveat.trim()] : [])].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'cannibal',
      description: 'Cannibalization Guard: check a keyword or a page file against your pages and Search Console',
      argumentHint: '<keyword or page path>',
    })
    return next(e)
  })

  on('command.run', { command: 'cannibal' }, async ($, e) => {
    const input = e.args.trim().replace(/^["']|["']$/g, '')
    if (input === '') return { text: 'Usage: /cannibal emergency dentist austin, or /cannibal src/content/blog/post.mdx' }

    let keyword = input
    let source: CannibalCheck['source'] = 'typed'
    let page: string | null = null
    if (PAGE_FILE.test(input)) {
      const path = input.startsWith('/') ? input : `${await $.session.cwd()}/${input}`
      const content = await $.fs.read(path).catch(() => null)
      if (content === null) return { text: `Cannibalization check: could not read ${input}` }
      const declared = targetKeyword(content)
      const found = declared ?? titleKeyword(content)
      if (found === null) return { text: `Cannibalization check: ${input} has no keyword: line or title` }
      keyword = found
      source = declared !== null ? 'keyword' : 'title'
      page = path
    }

    const result = await check($, keyword, source, page)
    await update($, checks, all => ({ ...all, [e.args]: result }))

    return { text: summarizeCheck(result) }
  })

  on('ui.render', { component: 'CommandOutput', props: { command: 'cannibal' } }, async ($, e, next) => {
    const result = (await read($, checks))[e.props.args]
    if (result === undefined || e.props.isErrored) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const isSafe = result.clashes.length === 0
    const row = (key: string, label: string, body: unknown) => (
      <Box key={key}>
        <Box minWidth={18}>
          <Text color="subtle">{label}</Text>
        </Box>
        <Text wrap="truncate-end">{body as never}</Text>
      </Box>
    )
    const fromLabel = result.source === 'title' ? 'from the page title' : result.source === 'keyword' ? 'from its keyword line' : 'typed'

    return (
      <Box flexDirection="column" borderStyle="round" borderColor={isSafe ? 'success' : 'error'} paddingX={1}>
        <Box justifyContent="space-between">
          <Text>
            <Text color="claude">◆ </Text>
            <Text bold>Cannibalization check </Text>
            <Text>"{result.keyword}"</Text>
            <Text color="subtle"> {fromLabel}</Text>
          </Text>
          <Text color="subtle">{result.domain ?? 'no .seo-client.json'}</Text>
        </Box>
        <Box marginTop={1}>
          <Text bold color={isSafe ? 'success' : 'error'}>
            {isSafe ? '✓ SAFE TO CREATE' : `✗ ALREADY COVERED (${result.clashes.length})`}
          </Text>
        </Box>
        {result.clashes.map((clash, i) =>
          clash.source === 'local'
            ? row(`c${i}`, 'Your page', <Text><Text bold>{shortPath(clash.path)}</Text><Text color="subtle"> targets "{clash.keyword}"</Text></Text>)
            : clash.source === 'search-console'
              ? row(`c${i}`, 'Search Console', <Text>"{clash.query}" <Text bold>{clash.impressions.toLocaleString('en-US')}</Text><Text color="subtle"> impressions · {clash.clicks} clicks · position {clash.position}</Text></Text>)
              : row(`c${i}`, 'Ranking URL', <Text><Text bold>{clash.url.replace(/^https?:\/\/(www\.)?/, '')}</Text><Text color="subtle"> #{clash.position} for "{clash.keyword}" · {clash.volume}/mo</Text></Text>),
        )}
        {!isSafe && (
          <Text>
            <Text color="suggestion">→ </Text>
            Improve the existing page instead of creating a new one.
          </Text>
        )}
        <Box marginTop={isSafe ? 0 : 1}>
          <Text color="subtle">
            Checked {result.pagesScanned} pages
            {result.problem === null ? ` · ${result.queriesChecked} Search Console queries · ${result.rankedChecked} ranked keywords` : ''}
          </Text>
        </Box>
        {result.problem !== null && <Text color="warning">! {result.problem}</Text>}
      </Box>
    )
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const path = e.file_path
    if (!PAGE_FILE.test(path) || isOverridden(e.content) || (await $.fs.exists(path))) return next(e)
    const declared = targetKeyword(e.content)
    const keyword = declared ?? titleKeyword(e.content)
    if (keyword === null) return next(e)

    const result = await check($, keyword, declared !== null ? 'keyword' : 'title', path)
    const cwd = await $.session.cwd()
    const name = shortPath(path)
    if (result.clashes.length > 0) {
      $.ui.toast(`Cannibalization Guard: "${keyword}" is already covered. Claude was told to improve the existing page.`)
      const first = result.clashes[0]!
      const where =
        first.source === 'local' ? shortPath(first.path) : first.source === 'ranked' ? first.url : `"${first.query}" in Search Console`
      await notice($, `✗ Cannibalization Guard blocked ${name}: "${keyword}" is already covered by ${where}${result.clashes.length > 1 ? ` (+${result.clashes.length - 1} more)` : ''}`)
      return { deny: explain(keyword, path, result.clashes, cwd) }
    }

    const written = await next(e)
    if (!('deny' in written && written.deny !== undefined)) {
      localIndex?.pages.push({ path, keyword })
      const checked = result.problem === null ? `your pages and ${result.domain}'s Search Console` : `your pages (${result.problem})`
      await notice($, `✓ Cannibalization Guard: ${name} targets "${keyword}"${result.source === 'title' ? ' (from its title, add a keyword: line to be exact)' : ''}. No overlap with ${checked}.`)
    }

    return written
  })
}
