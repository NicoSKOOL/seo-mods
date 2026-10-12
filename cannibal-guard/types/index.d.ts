export type CannibalClash =
  | { source: 'local'; path: string; keyword: string }
  | { source: 'search-console'; query: string; impressions: number; clicks: number; position: number }
  | { source: 'ranked'; keyword: string; url: string; position: number; volume: number }

/** One /cannibal check, drawn as a card under the command. */
export type CannibalCheck = {
  keyword: string
  /** Where the keyword came from: typed, a page's keyword line, or its title. */
  source: 'typed' | 'keyword' | 'title'
  page: string | null
  domain: string | null
  pagesScanned: number
  queriesChecked: number
  rankedChecked: number
  /** What could not be checked (no config, DataWise not connected), or null. */
  problem: string | null
  clashes: CannibalClash[]
}

declare module 'claude-code' {
  interface PluginState {
    'cannibal-guard': { checks: Record<string, CannibalCheck> }
  }
}
