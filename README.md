# SEO Mods for Claude Code

Three Claude Code mods for SEO work: live rankings while Claude works, a guard against keyword cannibalization, and a filter that keeps AI slop off your pages.

- **Client Pulse:** a band above the prompt showing the client's Search Console clicks and impressions (week over week), tracked keyword movement, AI citations and the top opportunity query.
- **Cannibalization Guard:** stops Claude from creating a new page for a keyword your site already covers or ranks for, and tells it to improve the existing page instead.
- **Slop Filter:** scores every page Claude writes for AI tells and SEO cliches ("look no further", "nestled in the heart of", "it's not just X, it's Y"), in English and Spanish, and makes Claude rewrite anything that reads like AI. No data source needed, no tokens used.

Client Pulse and Cannibalization Guard read their data from [DataWise SEO](https://www.datawiseseo.com/) through its Claude connector.

## Requirements

All you need is **Claude Code** and **DataWise SEO**.

- **Claude Code:** a recent version (mods are new, so run `claude update`). Mods run in Claude Code sessions in the terminal, cmux, VS Code or the desktop app's Code tab, not in regular claude.ai chats.
- **DataWise SEO**, connected to Claude in either of these ways (the mods find it under either name):
  - claude.ai: Settings > Connectors > add DataWise
  - Claude Code: `claude mcp add --transport http datawise https://mcp.datawiseseo.com/mcp`
- **Search Console connected inside DataWise** for the site you work on. Rank tracking and AI visibility projects in DataWise add more numbers to Client Pulse, but they're optional.

Nothing else: no API keys to paste, and no separate DataForSEO account (the "which URL already ranks" lookup runs through DataWise, whose market data comes from [DataForSEO](https://app.dataforseo.com/?aff=781fd796-48e7-4b81-a3d0-b4489fef613f)). The **Slop Filter** needs no data at all and works on its own.

If DataWise isn't connected, the mods say so instead of failing silently: Client Pulse shows how to connect it, and the Guard still checks your own pages and notes that Search Console wasn't checked.

## Install

In a Claude Code terminal session:

```
/plugin install client-pulse --marketplace NicoSKOOL/seo-mods
/plugin install cannibal-guard --marketplace NicoSKOOL/seo-mods
/plugin install slop-filter --marketplace NicoSKOOL/seo-mods
```

Answer `y` to add the marketplace, then choose the user scope.

## Set up a client project

Put a `.seo-client.json` in the root of each client's website project:

```json
{ "domain": "example.com" }
```

Optional fields:

| Field | What it does |
| --- | --- |
| `locationCode`, `languageCode` | DataForSEO market for ranked keywords (for example `2152` and `es` for Chile) |
| `contentDirs` | Folders holding your pages (default: `src/content`, `src/pages`, `content`, `pages`) |
| `cannibalization.minImpressions` | Search Console impressions before a keyword counts as taken (default 20) |
| `cannibalization.rankedKeywords` | `false` to skip the DataForSEO lookup |
| `datawiseServer` | Force a DataWise connector name (normally found automatically) |

## Using Client Pulse

Open Claude Code in the client project and the band appears. Data is cached for 6 hours.

- `/pulse` refreshes the numbers and shares them with Claude.
- `/pulse otherclient.com` switches client.
- `×` hides the band.

## Using Cannibalization Guard

The Guard checks every new page Claude creates (edits to existing pages are left alone). It reads the page's target keyword from any of these, falling back to the page title:

```
---
keyword: emergency dentist austin
---
```

`const keyword = "emergency dentist austin"` in an Astro file, or `<!-- keyword: emergency dentist austin -->` in HTML.

Add this line to your project's CLAUDE.md so every new page gets one:

> Every new page gets a `keyword:` field in its frontmatter with its primary target keyword.

Check any keyword or page on demand, with no page being written:

```
/cannibal emergency dentist austin
/cannibal src/content/blog/my-draft.mdx
```

It draws a card in the transcript: green "safe to create", or red "already covered" with the pages, Search Console queries and ranking URLs that overlap.

When the Guard blocks a page, Claude explains what already covers the keyword. If you still want the new page, tell Claude, and it adds `cannibalization: ok` to the frontmatter.

## Using Slop Filter

It works out of the box. Every time Claude writes or edits website copy (`.astro`, `.html`, `.mdx`, and `.md` inside your content folders), the filter scores the new text from 0 to 100:

- **Always blocked:** leftover chatbot text ("Here's the revised version"), citation junk (`oaicite`, `utm_source=chatgpt.com`) and unfilled placeholders like `[Your Phone Number]`.
- **Blocked when it piles up:** AI vocabulary (delve, tapestry, nestled, vibrant), stock openers ("In today's fast-paced world"), SEO cliches ("look no further", "your trusted partner", "seamless"), "it's not just X, it's Y", "In conclusion" sections, and in Spanish "cabe destacar", "juega un papel fundamental" and Title Case Headings. One "crucial" proves nothing, so a page is only blocked when the score drops under 60 and at least 3 different tells show up.

When it blocks, Claude gets the list of tells with examples and rewrites the copy. The status line shows each page's score. If Claude cannot get a page under the bar in two tries, the third write goes through with a warning, so it never loops.

Tune it under `slop` in `.seo-client.json`:

```json
{
  "slop": {
    "threshold": 60,
    "minTells": 3,
    "mode": "block",
    "banned": ["leading provider", "state-of-the-art"],
    "allow": ["Heart of Texas"],
    "emDash": "block"
  }
}
```

| Field | What it does |
| --- | --- |
| `threshold` | Score below which a page is blocked (default 60) |
| `minTells` | Different tells needed before a block (default 3) |
| `mode` | `warn` writes the page and only flags it to Claude |
| `banned` | Your own phrases that always block |
| `allow` | Names or phrases never to flag (a business name like "Vibrant Smiles") |
| `emDash` | `block`, `count` (default) or `off` |

To publish a page anyway, tell Claude, and it adds `slop: ok` to the frontmatter.

Patterns draw on Wikipedia's [Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing), [slop-score](https://github.com/sam-paech/slop-score) and [slop-guard](https://github.com/eric-tramel/slop-guard).
