import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { isContained, similarity, targetKeyword, titleKeyword } from '../hooks/register.tsx'

const ROOT = '/site'

const FILES: Record<string, string> = {
  '/site/.seo-client.json': JSON.stringify({ domain: 'acmedental.com' }),
  '/site/src/content/services/emergency-dentist.md': '---\ntitle: Emergency Dentist\nkeyword: emergency dentist austin\n---\nBody',
  '/site/src/content/services/implants.md': '---\ntitle: Implants\nkeyword: dental implants austin\n---\nBody',
}

const DIRS: Record<string, { name: string; kind: 'file' | 'dir' }[]> = {
  '/site/src/content': [{ name: 'services', kind: 'dir' }],
  '/site/src/content/services': [
    { name: 'emergency-dentist.md', kind: 'file' },
    { name: 'implants.md', kind: 'file' },
  ],
}

const QUERIES = [
  { query: 'teeth whitening austin', clicks: 12, impressions: 340, avg_position: 6.2, avg_ctr: 0.03 },
  { query: 'best teeth whitening in austin', clicks: 2, impressions: 80, avg_position: 9.1, avg_ctr: 0.02 },
]

const RANKED = [
  { keyword: 'teeth whitening austin tx', position: 5, search_volume: 590, url: 'https://acmedental.com/blog/whitening-guide/' },
]

function engine(on: On, writes: string[], cwd = ROOT, isConnected = true) {
  const store = new Map<string, unknown>()
  on('session.cwd', () => ({ value: cwd }))
  on('clock.now', () => ({ value: 1_000_000 }))
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('fs.exists', ($, e) => ({ value: e.path in FILES }))
  on('fs.read', ($, e) => {
    const text = FILES[e.path]
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.list', ($, e) => ({
    value: (DIRS[e.path] ?? []).map(entry => ({ ...entry, size: 0, mtimeMs: 0, isLink: false })),
  }))
  on('mcp.call', ($, e) => {
    if (!isConnected) throw new Error(`no server ${e.server}`)
    const body =
      e.tool === 'datawise_ranked_keywords'
        ? { keywords: RANKED }
        : e.args.action === 'list_properties'
          ? { properties: [{ id: 'p1', site_url: 'sc-domain:acmedental.com', kind: 'gsc', is_enabled: 1 }] }
          : { queries: { rows: QUERIES } }
    return { value: { content: [{ type: 'text', text: JSON.stringify(body) }], isError: false } }
  })
  on('tool.call', { tool: 'Write' }, ($, e) => {
    writes.push(e.file_path)
    return { result: { type: 'create', filePath: e.file_path, content: e.content, structuredPatch: [], originalFile: null } } as never
  })
}

const write = (file_path: string, content: string) => ({ tool: 'Write' as const, file_path, content })

test('reads the target keyword from frontmatter, Astro code and HTML comments', () => {
  expect(targetKeyword('---\nkeyword: emergency dentist austin\n---')).toBe('emergency dentist austin')
  expect(targetKeyword('---\nconst targetKeyword = "roof repair dallas";\n---')).toBe('roof repair dallas')
  expect(targetKeyword('<!-- keyword: plumber denver -->\n<h1>Hi</h1>')).toBe('plumber denver')
  expect(targetKeyword('---\nkeywords: [a, b]\n---')).toBe(null)
})

test('treats near-identical keywords as the same and different cities as different', () => {
  expect(similarity('emergency dentist austin', 'emergency dentist in austin tx')).toBeGreaterThanOrEqual(0.6)
  expect(similarity('emergency dentist austin', 'emergency dentist dallas')).toBeLessThan(0.6)
  expect(similarity('dentista de urgencia santiago', 'dentista urgencia en santiago')).toBe(1)
})

test('blocks a new page whose keyword an existing local page targets', async ($, on) => {
  const writes: string[] = []
  engine(on, writes)
  const result = await $.tool.call(write('/site/src/content/services/emergency-dental-care.md', '---\nkeyword: emergency dentist in austin\n---\nNew page'))

  expect(writes).toEqual([])
  expect('deny' in result ? result.deny : result.text).toMatch(/src\/content\/services\/emergency-dentist\.md/)
})

test('blocks a new page Google already ranks the site for, naming impressions and the ranking URL', async ($, on) => {
  const writes: string[] = []
  engine(on, writes)
  const result = await $.tool.call(write('/site/src/content/blog/whitening.md', '---\nkeyword: teeth whitening austin\n---\nNew page'))
  const message = 'deny' in result ? result.deny : result.text

  expect(writes).toEqual([])
  expect(message).toMatch(/340 impressions/)
  expect(message).toMatch(/acmedental\.com\/blog\/whitening-guide/)
})

test('lets a page with a new keyword through', async ($, on) => {
  const writes: string[] = []
  engine(on, writes)
  await $.tool.call(write('/site/src/content/services/veneers.md', '---\nkeyword: porcelain veneers austin\n---\nNew page'))

  expect(writes).toEqual(['/site/src/content/services/veneers.md'])
})

test('lets a page through when the user approved it with cannibalization: ok', async ($, on) => {
  const writes: string[] = []
  engine(on, writes)
  await $.tool.call(write('/site/src/content/services/er-dentist.md', '---\nkeyword: emergency dentist austin\ncannibalization: ok\n---\nNew page'))

  expect(writes).toEqual(['/site/src/content/services/er-dentist.md'])
})

const notices = (session: ReturnType<typeof mock.session>) =>
  session.appended().map(row => (row.message.content as { text: string }[])[0]?.text ?? '')

test('falls back to the title when a page has no keyword line', () => {
  expect(titleKeyword('---\ntitle: "OpenAI Dots for SEO: Give Your Dot Real SEO Data"\n---')).toBe('OpenAI Dots for SEO')
  expect(titleKeyword('---\ntitle: Emergency Dentist Austin | Acme Dental\n---')).toBe('Emergency Dentist Austin')
  expect(titleKeyword('no frontmatter')).toBe(null)
})

test('finds the config above a subfolder session and writes a visible verdict', async ($, on) => {
  const writes: string[] = []
  const session = mock.session(on)
  engine(on, writes, '/site/marketing')
  const blocked = await $.tool.call(write('/site/marketing/src/content/blog/er.md', '---\ntitle: "Emergency Dentist in Austin: Open Late"\n---\nBody'))
  await $.tool.call(write('/site/marketing/src/content/blog/veneers.md', '---\nkeyword: porcelain veneers austin\n---\nBody'))

  expect('deny' in blocked ? blocked.deny : '').toMatch(/emergency-dentist\.md/)
  expect(writes).toEqual(['/site/marketing/src/content/blog/veneers.md'])
  const lines = notices(session)
  expect(lines[0]).toMatch(/^✗ Cannibalization Guard blocked blog\/er\.md/)
  expect(lines[1]).toMatch(/^✓ Cannibalization Guard: blog\/veneers\.md targets "porcelain veneers austin"\. No overlap with your pages and acmedental\.com/)
})

test('/cannibal checks a keyword and draws a verdict card on terminal and desktop', async ($, on) => {
  engine(on, [])
  on('command.register', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }) as never)
  await $.session.start({ source: 'startup', cwd: ROOT } as never)

  const covered = await $.command.run({ command: 'cannibal', args: 'teeth whitening austin' } as never)
  const safe = await $.command.run({ command: 'cannibal', args: 'porcelain veneers austin' } as never)
  expect((covered as { text?: string }).text).toMatch(/already covered/)
  expect((covered as { text?: string }).text).toMatch(/340 impressions/)
  expect((safe as { text?: string }).text).toMatch(/no overlap/)

  for (const surface of ['terminal', 'desktop'] as const) {
    const card = await $.ui.mount({
      plugin: 'cannibal-guard',
      surface,
      component: 'CommandOutput',
      props: { command: 'cannibal', args: 'teeth whitening austin', text: '', isErrored: false },
    } as never)
    expect(await card.find({ type: 'Text', text: /ALREADY COVERED/ })).toBeDefined()
    expect(await card.find({ type: 'Text', text: /blog\/whitening-guide/ })).toBeDefined()
    await card.unmount()

    const ok = await $.ui.mount({
      plugin: 'cannibal-guard',
      surface,
      component: 'CommandOutput',
      props: { command: 'cannibal', args: 'porcelain veneers austin', text: '', isErrored: false },
    } as never)
    expect(await ok.find({ type: 'Text', text: /SAFE TO CREATE/ })).toBeDefined()
    await ok.unmount()
  }
})

test('/cannibal reads the keyword from a page file', async ($, on) => {
  engine(on, [])
  on('command.register', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }) as never)
  await $.session.start({ source: 'startup', cwd: ROOT } as never)
  const answer = await $.command.run({ command: 'cannibal', args: 'src/content/services/implants.md' } as never)

  expect((answer as { text?: string }).text).toMatch(/"dental implants austin" \(services\/implants\.md\): no overlap/)
})

test('matches a keyword whose words all appear in a longer page title', () => {
  expect(isContained('track ai visibility', 'How to Track AI Visibility Without Guessing')).toBe(true)
  expect(isContained('seo', 'Local SEO Guide')).toBe(false)
  expect(isContained('rank tracking tools', 'Complete Guide to Rank Tracking')).toBe(false)
})

test('says plainly when DataWise is not connected instead of claiming Search Console was checked', async ($, on) => {
  const session = mock.session(on)
  engine(on, [], ROOT, false)
  on('tool.list', () => ({ value: [] }) as never)
  on('command.register', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }) as never)
  await $.session.start({ source: 'startup', cwd: ROOT } as never)
  const answer = await $.command.run({ command: 'cannibal', args: 'porcelain veneers austin' } as never)
  await $.tool.call(write('/site/src/content/services/veneers.md', '---\nkeyword: porcelain veneers austin\n---\nBody'))

  expect((answer as { text?: string }).text).toMatch(/no overlap\. Checked 2 pages\. Safe to create\. Note: DataWise is not connected/)
  const lines = session.appended().map(row => (row.message.content as { text: string }[])[0]?.text ?? '')
  expect(lines.at(-1)).toMatch(/No overlap with your pages \(DataWise is not connected/)
})
