# AGENTS.md — opencode-auto-permissions

OpenCode plugin that auto-reviews permission requests with a hidden reviewer agent.
Loaded via `package.json` `main: ./dist/server.js` — **the built `dist/` is what runs, not `src/`**.
Registered globally in `~/.config/opencode/opencode.json` (`plugin` array, absolute path).

## Artifact protection (read before any cleanup)

| Artifact | Cleanable | Notes |
|---|---|---|
| `dist/` (`server.js`, `tui.js`, `v1-server.js`) | ❌ never delete | This is the code OpenCode actually loads; deleting it breaks the plugin until `npm run build` (requires bun) |
| `src/`, `test/`, `scripts/` | ❌ keep | Required to rebuild `dist/` |
| `node_modules/`, `bun.lock` | ⚠️ keep | Needed for rebuild/tests; `bun install` restores them |
| Global `opencode.json` plugin entry | ❌ not garbage | Only registration point; remove the entry only when intentionally disabling the plugin |
| `~/.local/state/opencode/auto-permissions/decisions.jsonl` | ✅ yes | Diagnostic record; plugin self-prunes by `retainDays` (30) or `maxMb` (100), recreated on demand |
| `os.tmpdir()/opencode-auto-permissions/` | ✅ yes | Temporary reviewer workspace, OS-managed |

## Diagnostics

`decisions.jsonl` is only written when the `debug` option is truthy. The
code default remains off (no `debug` option → no diagnostics); the global
`opencode.json` registration entry is a tuple with `{"debug": true}`.
Retention is controlled by `retainDays` (default 30) and `maxMb` (default
100): each write prunes records older than the window, and the oldest
records are trimmed once the byte cap is crossed. `scripts/audit-decisions.sh`
summarizes the retained decisions for periodic review (`--summary` for
aggregates, `--raw`/`--event` for detail). A project-level skill
`auto-permissions-audit` ships at `.opencode/skills/auto-permissions-audit/`
(auto-loaded only inside this repo; **not** registered globally).
bun is now installed (`~/.bun/bin/bun`), so `dist/` can be rebuilt with
`npm run build` and tests run with `bun test`.

## Verify

```bash
npm run check && npm test   # `check` = tsc --noEmit; `test` runs `bun test` (requires bun)
```
