import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { Decision, PermissionRequest } from "./types.ts"

const DAY_MS = 86_400_000
const DEFAULT_RETAIN_DAYS = 30
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024
const queues = new Map<string, Promise<void>>()
const prunedOn = new Map<string, string>()

export interface DiagnosticSettings {
  diagnosticsPath?: string | undefined
  retainDays?: number | undefined
  maxBytes?: number | undefined
}

export interface DiagnosticRecord {
  timestamp: string
  event:
    | "plugin_started"
    | "plugin_environment"
    | "model_attempt"
    | "model_failure"
    | "model_decision"
    | "request_received"
    | "request_cancelled"
    | "decision"
    | "failure"
    | "resumed"
    | "resume_failed"
  requestID?: string
  sessionID?: string
  protocol?: PermissionRequest["protocol"]
  action?: string
  resourceCount?: number
  resourcesSample?: string[]
  toolName?: string
  elapsedMs?: number
  source?: "policy" | "model" | "session"
  decision?: Decision["kind"]
  approvalScope?: "once" | "session"
  reasonCode?: string
  reason?: string
  shadow?: boolean
  replyResult?: "replied" | "not_found" | "manual"
  delivery?: "steer" | "resume" | "resume_fallback" | "queue"
  failureCategory?: "timeout" | "cancelled" | "invalid_response" | "error"
  errorName?: string
  errorMessage?: string
  errorTag?: string
  errorCode?: string | number
  errorStatus?: string | number
  version?: string
  providerID?: string
  modelID?: string
  variant?: string
  attempt?: number
  clientCapabilities?: string[]
}

export function defaultDiagnosticsPath(): string {
  const stateRoot = process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state")
  return join(stateRoot, "opencode", "auto-permissions", "decisions.jsonl")
}

export function writeDiagnostic(settings: DiagnosticSettings | undefined, record: DiagnosticRecord): void {
  const path = settings?.diagnosticsPath
  if (!path) return
  const retainDays = settings?.retainDays ?? DEFAULT_RETAIN_DAYS
  const maxBytes = settings?.maxBytes ?? DEFAULT_MAX_BYTES
  const previous = queues.get(path) ?? Promise.resolve()
  const next = previous
    .then(() => appendBounded(path, record, retainDays, maxBytes))
    .catch(() => undefined)
  queues.set(path, next)
  void next.finally(() => {
    if (queues.get(path) === next) queues.delete(path)
  })
}

/**
 * Drops records older than `retainDays` and, if the survivors still exceed
 * `maxBytes`, keeps the newest records that fit. The rewrite is atomic
 * (temp file + rename) so in-process writers (serialized through the queue)
 * never observe a partial file. Multiple plugin processes share one file; a
 * concurrent append landing inside the read/rename window may be lost, which
 * is acceptable for best-effort diagnostics and only happens on the rare
 * pruning write (once per day or when the size cap is crossed).
 */
export async function pruneDiagnostics(
  path: string,
  options: { retainDays?: number; maxBytes?: number } = {},
): Promise<void> {
  const retainDays = options.retainDays ?? DEFAULT_RETAIN_DAYS
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const existing = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return ""
    throw error
  })
  const cutoff = Date.now() - retainDays * DAY_MS
  const retained = existing.split("\n").filter(Boolean).filter((line) => {
    let timestamp: unknown
    try {
      timestamp = (JSON.parse(line) as { timestamp?: unknown }).timestamp
    } catch {
      return false
    }
    if (typeof timestamp !== "string") return false
    const at = Date.parse(timestamp)
    return !Number.isNaN(at) && at >= cutoff
  })
  const bounded = boundByBytes(retained, maxBytes)
  const next = bounded.length ? bounded.join("\n") + "\n" : ""
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    await writeFile(tmp, next, { mode: 0o600 })
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

function boundByBytes(lines: string[], maxBytes: number): string[] {
  let total = 0
  let start = lines.length
  for (let index = lines.length - 1; index >= 0; index--) {
    const size = Buffer.byteLength(lines[index]!, "utf8") + 1
    if (total + size > maxBytes && start < lines.length) break
    total += size
    start = index
  }
  return lines.slice(start)
}

async function appendBounded(
  path: string,
  record: DiagnosticRecord,
  retainDays: number,
  maxBytes: number,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const line = JSON.stringify(record) + "\n"
  const today = new Date().toISOString().slice(0, 10)
  const size = await stat(path).then(
    (info) => info.size,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    },
  )
  if (size === undefined) {
    // Nothing to prune on the first write; remember the day so later writes
    // within the same day skip the prunedOn check.
    prunedOn.set(path, today)
  } else if (prunedOn.get(path) !== today || size >= maxBytes) {
    // Retention is "whichever comes first": a new day triggers the age cutoff,
    // and crossing the byte cap trims the oldest records immediately.
    await pruneDiagnostics(path, { retainDays, maxBytes })
    prunedOn.set(path, today)
  }
  const handle = await open(path, "a", 0o600)
  try {
    await handle.appendFile(line, "utf8")
  } finally {
    await handle.close()
  }
}

export function failureCategory(error: unknown): NonNullable<DiagnosticRecord["failureCategory"]> {
  const message = describeError(error).message
  if (/timed out/i.test(message)) return "timeout"
  if (error instanceof DOMException && error.name === "AbortError") return "cancelled"
  if (/invalid decision|no structured output|invalid response/i.test(message)) return "invalid_response"
  return "error"
}

export function describeError(error: unknown): {
  name: string
  message: string
  tag?: string
  code?: string | number
  status?: string | number
} {
  const records = nestedRecords(error)
  const name = firstString(records, ["name"]) ?? (error instanceof Error ? error.name : "Error")
  const message = firstString(records, ["message", "detail", "reason", "error_description"])
    ?? (typeof error === "string" ? error : "Unknown non-Error failure")
  const tag = firstString(records, ["_tag", "type"])
  const code = firstScalar(records, ["code"])
  const status = firstScalar(records, ["status", "statusCode"])
  return {
    name: bounded(name),
    message: bounded(message),
    ...(tag ? { tag: bounded(tag) } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(status !== undefined ? { status } : {}),
  }
}

function nestedRecords(value: unknown): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = []
  let current = value
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    const record = current as Record<string, unknown>
    records.push(record)
    current = record.error ?? record.data ?? record.cause
  }
  return records
}

function firstString(records: Record<string, unknown>[], keys: string[]): string | undefined {
  for (const record of records) {
    for (const key of keys) {
      if (typeof record[key] === "string" && record[key]) return record[key]
    }
  }
}

function firstScalar(records: Record<string, unknown>[], keys: string[]): string | number | undefined {
  for (const record of records) {
    for (const key of keys) {
      const value = record[key]
      if (typeof value === "string" || typeof value === "number") return value
    }
  }
}

function bounded(value: string): string {
  return value.slice(0, 500)
}
