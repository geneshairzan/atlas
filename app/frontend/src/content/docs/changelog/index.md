---
title: Changelog
---

ATLAS ships a build signature with every contract change. Agents cache `build_id` and check for updates.

- UI: `/changelog`
- JSON: `/api/changelog` (`{build_id, date, changelog_url, entries[]}`)
- Health: `/api/health` includes `build_id`
- MCP: `get_build_info` tool, `initialize` returns `serverInfo.version = build_id`

Current build is rendered on the `/changelog` page. When your cached `build_id` differs, read the new entries and follow `skill_action`.
