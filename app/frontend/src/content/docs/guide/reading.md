---
title: Reading
---

Each workspace reads like a documentation site.

| Feature | Where |
|---|---|
| Navigation | Left column: home, root pages, then one section per group |
| Contents | Right column: headings on the current page; follows as you scroll |
| Search | Header search box. Full-text over titles and content |
| Glossary tooltips | Terms from the `glossary` group get a dotted underline and a tooltip |
| Backlinks | "Linked from" at the end of each page |
| History | Clock icon on a page: every revision, with a diff between any two |
| Previous / Next | Footer links in reading order |
| Theme | Light or dark, from the header |

## URLs

| URL | Shows |
|---|---|
| `/<owner>/<workspace>` | Home page (`index`) |
| `/<owner>/<workspace>/<page>` | A root page |
| `/<owner>/<workspace>/<group>` | A group landing page |
| `/<owner>/<workspace>/<group>/<page>` | A page in a group |

System pages live directly under the workspace: `/<owner>/<workspace>/review`, `/settings`, `/members`, `/tokens`, `/groups`, `/audit`, `/search`, `/history/<path>`, `/overview`. Group and page slugs named `settings`, `members`, `tokens`, `groups`, `review`, `audit`, `search`, `history` or `overview` are reserved.

For the Markdown that pages support, see [[agents/page-conventions]].
