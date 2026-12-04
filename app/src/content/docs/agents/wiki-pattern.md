---
title: The LLM wiki pattern
---

dnotes follows the "LLM wiki" pattern: instead of searching raw files on every question, an agent reads each source once and keeps a set of linked Markdown pages current.

## Three layers

| Layer | Holds | Who writes |
|---|---|---|
| Sources | Original files, stored as attachments. Never edited | People upload; the agent links |
| Wiki | Summary, entity, concept and glossary pages, plus `index` and `log` | The agent |
| Schema | The `schema` page: structure, page types, naming, tone | People, with the agent's help |

## Three operations

| Operation | What happens |
|---|---|
| Ingest | Read one source. Write its summary page. Update every entity and concept page it touches. Add it to `index`; append to `log` |
| Query | Answer from the wiki with links to pages. A good answer is filed back as a new page |
| Lint | Check the wiki: orphan pages, broken links, contradictions, claims newer sources have replaced |

## Why it works in dnotes

- **One task, one changeset.** An ingest that touches ten pages is reviewed and applied as one unit.
- **No lost edits.** Every write names the revision it read. If someone changed the page since, the API answers `409` and the agent merges again.
- **People decide.** With review on, nothing goes live until a reviewer approves the diff.
- **Traceable.** Pages cite source pages and attachments; the audit log records who changed what.

See [[agents/page-conventions]] for the default page rules.
