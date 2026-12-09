import { describe, expect, test } from "bun:test"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseConfig } from "../src/config.ts"

describe("parseConfig", () => {
  test("parses an arbitrary provider/model reference", () => {
    expect(parseConfig({ model: "cloudflare-workers-ai/@cf/deepseek-ai/deepseek-v4-flash-0731" })).toEqual({
      model: { providerID: "cloudflare-workers-ai", id: "@cf/deepseek-ai/deepseek-v4-flash-0731" },
      modelLabel: "cloudflare-workers-ai/@cf/deepseek-ai/deepseek-v4-flash-0731",
      variant: undefined,
      timeoutMs: 30_000,
      primaryTimeoutMs: 15_000,
      userMessageCount: 8,
      shadow: false,
      sessionApprovals: true,
      sessionResultCache: true,
      sshKeyGuard: true,
      readOnlyRoots: [
        "/tmp",
        join(homedir(), ".cache"),
        join(homedir(), "go", "pkg", "mod"),
        join(homedir(), ".bun", "install", "cache"),
        join(homedir(), ".local", "share", "opencode-task-monitor"),
        join(homedir(), ".local", "share", "opencode-working-memory"),
        join(homedir(), ".local", "state", "opencode", "auto-permissions"),
      ],
      runtime: "auto",
      diagnosticsPath: undefined,
      retainDays: 30,
      maxBytes: 100 * 1024 * 1024,
    })
  })

  test("allows slashes inside the model id", () => {
    expect(parseConfig({ model: "provider/org/model" }).model).toEqual({
      providerID: "provider",
      id: "org/model",
    })
  })

  test("applies an optional reviewer variant", () => {
    expect(parseConfig({ model: "cloudflare-workers-ai/@cf/deepseek-ai/deepseek-v4-flash-0731", variant: "high" }).model).toEqual({
      providerID: "cloudflare-workers-ai",
      id: "@cf/deepseek-ai/deepseek-v4-flash-0731",
      variant: "high",
    })
    expect(() => parseConfig({ model: "a/b", variant: "" })).toThrow(/variant/)
  })

  test("inherits the requesting session model by default", () => {
    expect(parseConfig({})).toMatchObject({ model: undefined, modelLabel: undefined, variant: undefined })
  })

  test.each([{ model: "" }, { model: "deepseek-v4-flash-0731" }, { model: "/deepseek-v4-flash-0731" }, { model: "provider/" }])(
    "rejects invalid model option %#",
    (options) => expect(() => parseConfig(options)).toThrow(),
  )

  test("rejects out-of-range runtime options", () => {
    expect(() => parseConfig({ model: "a/b", timeoutMs: 99 })).toThrow(/timeoutMs/)
    expect(() => parseConfig({ model: "a/b", userMessageCount: 21 })).toThrow(/userMessageCount/)
  })

  test("supports a diagnostics-only runtime override", () => {
    expect(parseConfig({ model: "a/b", runtime: "stable" }).runtime).toBe("stable")
    expect(parseConfig({ model: "a/b", runtime: "v2" }).runtime).toBe("v2")
    expect(() => parseConfig({ model: "a/b", runtime: "other" })).toThrow(/runtime/)
  })

  test("allows session approvals to be disabled", () => {
    expect(parseConfig({ model: "a/b" }).sessionApprovals).toBeTrue()
    expect(parseConfig({ model: "a/b", sessionApprovals: false }).sessionApprovals).toBeFalse()
  })

  test("allows the session result cache to be disabled", () => {
    expect(parseConfig({ model: "a/b" }).sessionResultCache).toBeTrue()
    expect(parseConfig({ model: "a/b", sessionResultCache: false }).sessionResultCache).toBeFalse()
  })

  test("allows the SSH key guard to be disabled", () => {
    expect(parseConfig({ model: "a/b" }).sshKeyGuard).toBeTrue()
    expect(parseConfig({ model: "a/b", sshKeyGuard: false }).sshKeyGuard).toBeFalse()
  })

  test("supports overriding or disabling the read-only root list", () => {
    expect(parseConfig({ model: "a/b", readOnlyRoots: ["/data"] }).readOnlyRoots).toEqual(["/data"])
    expect(parseConfig({ model: "a/b", readOnlyRoots: ["~/x"] }).readOnlyRoots).toEqual([join(homedir(), "x")])
    expect(parseConfig({ model: "a/b", readOnlyRoots: false }).readOnlyRoots).toEqual([])
    expect(parseConfig({ model: "a/b", readOnlyRoots: [] }).readOnlyRoots).toEqual([])
    expect(() => parseConfig({ model: "a/b", readOnlyRoots: [1] })).toThrow(/readOnlyRoots/)
    expect(() => parseConfig({ model: "a/b", readOnlyRoots: "nope" })).toThrow(/readOnlyRoots/)
  })

  test("derives the primary timeout from the total budget and bounds overrides", () => {
    expect(parseConfig({}).primaryTimeoutMs).toBe(15_000)
    expect(parseConfig({ timeoutMs: 20_000 }).primaryTimeoutMs).toBe(10_000)
    expect(parseConfig({ timeoutMs: 20_000, primaryTimeoutMs: 5_000 }).primaryTimeoutMs).toBe(5_000)
    expect(parseConfig({ timeoutMs: 20_000, primaryTimeoutMs: 20_000 }).primaryTimeoutMs).toBe(20_000)
    expect(() => parseConfig({ primaryTimeoutMs: 999 })).toThrow(/primaryTimeoutMs/)
    expect(() => parseConfig({ primaryTimeoutMs: 30_001 })).toThrow(/primaryTimeoutMs/)
  })

  test("keeps the primary timeout range coherent for shortened total budgets", () => {
    expect(parseConfig({ timeoutMs: 100 }).primaryTimeoutMs).toBe(50)
    expect(parseConfig({ timeoutMs: 100, primaryTimeoutMs: 100 }).primaryTimeoutMs).toBe(100)
    expect(parseConfig({ timeoutMs: 1_500 }).primaryTimeoutMs).toBe(750)
    expect(parseConfig({ timeoutMs: 1_500, primaryTimeoutMs: 1_500 }).primaryTimeoutMs).toBe(1_500)
    expect(() => parseConfig({ timeoutMs: 1_500, primaryTimeoutMs: 749 })).toThrow(/primaryTimeoutMs/)
  })

  test("enables bounded diagnostics with a default or explicit path", () => {
    expect(parseConfig({ model: "a/b", debug: true }).diagnosticsPath).toEndWith("opencode/auto-permissions/decisions.jsonl")
    expect(parseConfig({ model: "a/b", debug: "/tmp/decisions.jsonl" }).diagnosticsPath).toBe("/tmp/decisions.jsonl")
    expect(() => parseConfig({ model: "a/b", debug: 1 })).toThrow(/debug/)
  })

  test("bounds diagnostics retention by age and size", () => {
    expect(parseConfig({}).retainDays).toBe(30)
    expect(parseConfig({}).maxBytes).toBe(100 * 1024 * 1024)
    expect(parseConfig({ retainDays: 7, maxMb: 50 }).retainDays).toBe(7)
    expect(parseConfig({ maxMb: 50 }).maxBytes).toBe(50 * 1024 * 1024)
    expect(() => parseConfig({ retainDays: 0 })).toThrow(/retainDays/)
    expect(() => parseConfig({ retainDays: 366 })).toThrow(/retainDays/)
    expect(() => parseConfig({ maxMb: 0 })).toThrow(/maxMb/)
    expect(() => parseConfig({ maxMb: 2049 })).toThrow(/maxMb/)
  })
})
