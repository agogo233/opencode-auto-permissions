import type { ReviewModel } from "./types.ts"
import { defaultDiagnosticsPath } from "./diagnostics.ts"
import { homedir } from "node:os"
import { join } from "node:path"

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_USER_MESSAGE_COUNT = 8
const DEFAULT_RETAIN_DAYS = 30
const DEFAULT_MAX_MB = 100

export const DEFAULT_READONLY_ROOTS = [
  "/tmp",
  "~/.cache",
  "~/go/pkg/mod",
  "~/.bun/install/cache",
  "~/.local/share/opencode-task-monitor",
  "~/.local/share/opencode-working-memory",
  "~/.local/state/opencode/auto-permissions",
]

export interface Config {
  model: ReviewModel | undefined
  modelLabel: string | undefined
  variant: string | undefined
  timeoutMs: number
  primaryTimeoutMs: number
  userMessageCount: number
  shadow: boolean
  sessionApprovals: boolean
  sessionResultCache: boolean
  sshKeyGuard: boolean
  readOnlyRoots: string[]
  runtime: "auto" | "stable" | "v2"
  diagnosticsPath: string | undefined
  retainDays: number
  maxBytes: number
}

export function parseConfig(options: Readonly<Record<string, unknown>>): Config {
  const modelValue = options.model
  const variant = parseVariant(options.variant)
  const model = parseModel(modelValue, variant)
  const timeoutMs = boundedInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, 100, 30_000, "timeoutMs")

  return {
    model,
    modelLabel: typeof modelValue === "string" ? modelValue : undefined,
    variant,
    timeoutMs,
    // The primary reviewer candidate gets only this budget when a fallback
    // candidate exists; raising it to timeoutMs keeps both attempts equal.
    // The floor tracks the default so a shortened total budget (timeoutMs <
    // 2000) cannot produce an empty or self-violating range.
    primaryTimeoutMs: boundedInteger(
      options.primaryTimeoutMs,
      Math.floor(timeoutMs / 2),
      Math.min(1000, Math.floor(timeoutMs / 2)),
      timeoutMs,
      "primaryTimeoutMs",
    ),
    userMessageCount: boundedInteger(
      options.userMessageCount,
      DEFAULT_USER_MESSAGE_COUNT,
      1,
      20,
      "userMessageCount",
    ),
    shadow: options.shadow === true,
    sessionApprovals: options.sessionApprovals !== false,
    sessionResultCache: options.sessionResultCache !== false,
    sshKeyGuard: options.sshKeyGuard !== false,
    readOnlyRoots: parseReadOnlyRoots(options.readOnlyRoots),
    runtime: parseRuntime(options.runtime),
    diagnosticsPath: parseDiagnosticsPath(options.debug),
    retainDays: boundedInteger(options.retainDays, DEFAULT_RETAIN_DAYS, 1, 365, "retainDays"),
    maxBytes: boundedInteger(options.maxMb, DEFAULT_MAX_MB, 1, 2048, "maxMb") * 1024 * 1024,
  }
}

function parseModel(value: unknown, variant: string | undefined): ReviewModel | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string" || !value.trim()) {
    throw new Error('Auto Permissions model must use "provider/model" form')
  }
  const slash = value.indexOf("/")
  if (slash < 1 || slash === value.length - 1) {
    throw new Error('Auto Permissions model must use "provider/model" form')
  }
  const providerID = value.slice(0, slash).trim()
  const id = value.slice(slash + 1).trim()
  if (!providerID || !id) throw new Error('Auto Permissions model must use "provider/model" form')
  return { providerID, id, ...(variant ? { variant } : {}) }
}

function parseVariant(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === "string" && value.trim()) return value.trim()
  throw new Error("Auto Permissions variant must be a non-empty string")
}

function parseDiagnosticsPath(value: unknown): string | undefined {
  if (value === undefined || value === false) return undefined
  if (value === true) return defaultDiagnosticsPath()
  if (typeof value === "string" && value.trim()) return value.trim()
  throw new Error('Auto Permissions debug must be true, false, or a file path')
}

function parseRuntime(value: unknown): Config["runtime"] {
  if (value === undefined) return "auto"
  if (value === "auto" || value === "stable" || value === "v2") return value
  throw new Error('Auto Permissions runtime must be "auto", "stable", or "v2"')
}

function parseReadOnlyRoots(value: unknown): string[] {
  if (value === false) return []
  if (value === undefined) return DEFAULT_READONLY_ROOTS.map(expandHome)
  if (Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim())) {
    return value.map((item) => expandHome((item as string).trim()))
  }
  throw new Error("Auto Permissions readOnlyRoots must be an array of paths or false")
}

function expandHome(value: string): string {
  return value === "~" || value.startsWith("~/") ? join(homedir(), value.slice(1)) : value
}

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new Error(`Auto Permissions ${name} must be an integer from ${minimum} to ${maximum}`)
  }
  return value as number
}
