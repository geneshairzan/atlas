# ATLAS page conventions

Defaults for every workspace. The workspace `schema` page overrides them.

## Paths and groups

| Item | Rule |
|---|---|
| Path | `page` (root), `group/page`, or `group/folder/.../page`. Max 5 segments (group + 3 folders + page) |
| Slug | `a-z 0-9 -`, 1 to 80 chars. English, singular nouns (`ndvi`, `crop-yield-estimation`) |
| `index` | Root `index` = workspace home. `group/index` = section landing. `group/folder/index` = folder landing |
| Page vs folder | One path cannot be both. To give `group/a` children, move it to `group/a/index` first |
| Special root pages | `index` (catalog), `log` (history), `schema` (conventions) |

Default groups (create on first use):

| Group | Holds |
|---|---|
| `sources` | One summary page per ingested source |
| `entities` | Things: products, organisations, systems, places, people in a public role |
| `concepts` | Methods, ideas, explainers, comparisons, filed query answers |
| `glossary` | One page per term. Reader shows tooltips from these pages |

## Frontmatter

```yaml
---
title: Crop Yield Estimation        # required
type: concept                       # source | entity | concept | glossary | index | log | schema
tags: [agriculture, sar]
sources: [sources/paddy-proposal]    # source pages this page relies on
updated: 2026-12-04                  # date of last substantive change
---
```

- Do not repeat the title as a `# H1`; the reader shows `title`.
- Keep keys in this order. Unknown keys are allowed but not shown.

## Page types

| Type | Must contain |
|---|---|
| Source summary | Attachment link (`[file.pdf](att:<id>)`), origin and date, 3 to 8 key takeaways, "Feeds" list of pages it updated |
| Entity | One-line definition, key facts table, relations (wikilinks), "Sources" list |
| Concept | Definition, how it works, where it is used, open questions, "Sources" list |
| Glossary term | First paragraph = one or two sentence definition (used for tooltips). Then "See also" |

## Links

| Kind | Syntax |
|---|---|
| Wikilink | `[[concepts/crop-zoning]]` or `[[concepts/crop-zoning|crop zoning]]` |
| Attachment download | `[Proposal deck](att:3f2a…)` |
| Inline image | `![Field map](att:9b1c…)` (png, jpg, webp, gif only) |
| External | Normal Markdown link, full URL |

- Every page except `index`, `log`, `schema` links to at least one other page, and is listed in `index`.
- Cite facts with a link to the source page. Unsourced: `!!! note "Unverified"`.

## Reader extras

| Feature | Syntax |
|---|---|
| Admonition | `!!! note "Title"` then 4-space indented body. Types: `note`, `tip`, `info`, `warning`, `danger`, `example`, `quote` |
| Collapsible | `??? note "Title"` (closed), `???+ note "Title"` (open) |
| Button link | `[Browse](concepts/index){ .md-button }`, primary: `{ .md-button .md-button--primary }` |
| Card grid | `<div class="grid cards" markdown>` list of cards `</div>` |
| Tables, footnotes, definition lists, code blocks | Standard GFM / Markdown extra |

## `index` format

```markdown
---
title: Index
type: index
---
## Sources
- [[sources/paddy-proposal|Paddy Monitoring Proposal]] — client proposal, Bogor, 2026-12

## Entities
- [[entities/skysat|SkySat]] — high-resolution optical constellation
```

- One line per page: wikilink with label, em dash, one-line summary.
- Group headings in the order of the groups. Sorted by title inside a group.

## `log` format

Append-only. Newest at the bottom. Never edit old entries.

```markdown
## [2026-12-04] ingest | Paddy Monitoring Proposal
- source: [[sources/paddy-proposal]] (att:3f2a…)
- created: entities/skysat, concepts/crop-zoning
- updated: index, concepts/crop-yield-estimation
- note: 2 contradictions flagged
```

| Verb | When |
|---|---|
| `ingest` | Source added |
| `query` | Answer filed as a page |
| `lint` | Lint fixes applied |
| `restructure` | Moves, renames, group changes |

## Writing

- Tables and bullets over prose. Short sentences.
- Integrate new facts into existing pages; do not append "Update:" paragraphs.
- Contradiction: keep both claims, `!!! warning "Conflict"` with both sources and dates.
- Superseded claim: update the page, keep the old value in a "History" bullet with its source.
