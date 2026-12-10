# Installing From Source / 从源码安装

This guide is for contributors and anyone who wants to run **unreleased changes**
from this repository instead of the published npm package. Most users do **not**
need this: the documented npm install and update flows keep working exactly as
described in the README.

本文面向贡献者，以及想在本仓库中直接运行**尚未发布的改动**的人。普通用户不需要
此文档：README 中描述的 npm 安装与更新流程完全不受影响。

## Prerequisites / 前置条件

- [Bun](https://bun.sh/) and Node.js 22 or later (same as normal development).
- After changing source code, run `bun install && bun run verify` first. The
  server and TUI entries below load `dist/`, so a source change is only visible
  after `bun run build` produces a fresh `dist/`.

- 需要 [Bun](https://bun.sh/) 与 Node.js 22 及以上（和日常开发要求一致）。
- 修改源码后必须先执行 `bun install && bun run verify`。下面的 server / TUI 条目加载
  的是 `dist/`，因此源码改动必须重新 `bun run build` 生成新的 `dist/` 才会生效。

## Method 1: Isolated runtime launchers (recommended for testing changes) / 方式一：隔离运行器（推荐用于验证改动）

The repository's own test launchers install the source build into a **temporary,
isolated environment** and never touch your real OpenCode configuration or data:

仓库自带的测试运行器会把源码产物安装进一个**临时的隔离环境**，完全不碰你真实的
OpenCode 配置与数据：

```bash
bun run test:stable   # stable OpenCode on PATH / 使用 PATH 上的稳定版 opencode
bun run test:v2       # pinned V2 beta in node_modules / 使用仓库内固定的 V2 beta
```

What they do / 行为说明：

- Run `bun run verify` first (typecheck + tests + build + package smoke).
- Create an isolated home under
  `/tmp/opencode-auto-permissions-<stable|v2>-test` (XDG config/data/state/cache),
  use an in-memory database, and disable project config and external skills.
- Install the plugin **from this repository's source** into that isolated config,
  start a headless server on a random local port, and attach the matching TUI.
- The isolated directory is removed on exit; your normal configuration and data
  are untouched. See `docs/TESTING.md` for setup and acceptance scenarios.

- 先执行 `bun run verify`（类型检查 + 测试 + 构建 + 打包冒烟）。
- 在 `/tmp/opencode-auto-permissions-<stable|v2>-test` 下创建隔离的 XDG
  config/data/state/cache，使用内存数据库，并禁用项目配置与外部技能。
- 把插件按**本仓库源码**安装进该隔离配置，在随机本地端口启动无头 server，并挂接对应 TUI。
- 退出时清理隔离目录；真实配置与数据零接触。详细场景见 `docs/TESTING.md`。

## Method 2: Install the source build into the real config / 方式二：把源码产物装进真实配置

Both paths reference `dist/` directly and are enabled by restarting OpenCode
(configuration is loaded at startup).

两种方式都直接指向 `dist/`，重启 OpenCode 后生效（配置在启动时加载）。

### V2 runtimes / V2 运行时

Install from the repository directory (a directory IS the package):

直接把仓库目录当作插件包装入：

```bash
opencode plugin /absolute/path/to/opencode-auto-permissions --global --force
```

OpenCode then records a server entry whose `package` points at the repository
root and a TUI entry that points at `dist/tui.js`. Keep the options tuple in the
server and TUI entries synchronized:

OpenCode 随后会记录一个 `package` 指向仓库根目录的 server 条目，以及一个指向
`dist/tui.js` 的 TUI 条目。请保持两端条目里的 options 配置一致：

```jsonc
// server entry / server 条目
{ "package": "/absolute/path/to/opencode-auto-permissions", "model": "provider/model", "variant": "none" }
// TUI entry / TUI 条目
{ "package": "/absolute/path/to/opencode-auto-permissions/dist/tui.js", "model": "provider/model", "variant": "none" }
```

### Stable runtimes / Stable 运行时

No `plugin` command is involved; write the entry directly and point it at the
built server file:

不执行 `plugin` 命令，直接写入条目并指向构建产物的 server 文件：

```jsonc
{
  "plugin": [["/absolute/path/to/opencode-auto-permissions/dist/server.js", { "model": "provider/model" }]]
}
```

## Verify the install / 验证安装

1. Restart OpenCode.
2. Confirm the entries in the global config files reference the local `dist/`
   path rather than the npm package name.
3. Smoke-test with an `ask` rule (for example the scenarios in
   `docs/TESTING.md`): a routine command should resolve automatically and a
   model-reviewed denial should block the action.

1. 重启 OpenCode。
2. 确认全局配置文件里的条目指向本地 `dist/` 路径，而不是 npm 包名。
3. 用一条 `ask` 规则冒烟（例如 `docs/TESTING.md` 中的场景）：常规命令应自动放行，
   一条需要模型审核的操作应被正常拦截。

## Uninstall / Rollback / 卸载与回滚

- V2: `opencode plugin remove opencode-auto-permissions` — or remove the local
  entries from the config files and re-install the npm package afterwards.
- Stable: remove the `dist/server.js` entry from the config, then restore the
  npm package string and run `opencode plugin update opencode-auto-permissions`.
- Delete leftover isolated roots such as `/tmp/opencode-auto-permissions-*-test`
  and `/tmp/opencode-auto-permissions/reviewer`.
- Restart OpenCode after uninstalling.

- V2：执行 `opencode plugin remove opencode-auto-permissions`；或删除配置中的本地条目，
  之后再按 npm 方式重装。
- Stable：删除配置中的 `dist/server.js` 条目，恢复 npm 包名字符串，再执行
  `opencode plugin update opencode-auto-permissions`。
- 清理残留隔离目录，例如 `/tmp/opencode-auto-permissions-*-test` 和
  `/tmp/opencode-auto-permissions/reviewer`。
- 卸载后重启 OpenCode。

## Notes / 注意事项

- A local directory entry and the published npm package have the same plugin id;
  do not load both at the same time or the reviewer may run twice.
- The version shown in diagnostics comes from `src/version.ts`; keep it in sync
  with `package.json` when releasing, not when testing locally.
- Approved session patterns are held in memory and never persist across
  sessions, so no cleanup of approvals is needed after switching install methods.

- 本地目录条目与 npm 包共用一个插件 id，不要同时加载两者，否则评审器可能被重复执行。
- 诊断里的版本号来自 `src/version.ts`；只在发版时与 `package.json` 同步，本地测试无需改动。
- 会话审批只保存在内存中、不会跨会话持久化，因此切换安装方式后无需清理审批状态。