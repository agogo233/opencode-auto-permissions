import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describeError, failureCategory, pruneDiagnostics, writeDiagnostic } from "../src/diagnostics.ts"

const DAY_MS = 86_400_000

describe("diagnostics", () => {
  test("describes nested SDK error objects", () => {
    const error = {
      status: 400,
      error: {
        _tag: "ProviderError",
        code: "invalid_request",
        data: { message: "Structured output is unavailable." },
      },
    }

    expect(describeError(error)).toEqual({
      name: "Error",
      message: "Structured output is unavailable.",
      tag: "ProviderError",
      code: "invalid_request",
      status: 400,
    })
    expect(failureCategory(error)).toBe("error")
  })

  test("prunes records older than the retention window and drops corrupt lines", async () => {
    const directory = await mkdtemp(join(tmpdir(), "auto-permissions-diagnostics-"))
    const path = join(directory, "decisions.jsonl")
    try {
      const expired = line({ timestamp: new Date(Date.now() - 31 * DAY_MS).toISOString(), event: "decision" })
      const recent = line({ timestamp: new Date(Date.now() - 1 * DAY_MS).toISOString(), event: "decision" })
      await writeFile(path, expired + "{not-json\n" + recent)

      await pruneDiagnostics(path, { retainDays: 30, maxBytes: 10 * 1024 * 1024 })

      const lines = (await readFile(path, "utf8")).trim().split("\n")
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0]!).timestamp).toBe(JSON.parse(recent).timestamp)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("bounds the file to maxBytes while keeping the newest records", async () => {
    const directory = await mkdtemp(join(tmpdir(), "auto-permissions-diagnostics-"))
    const path = join(directory, "decisions.jsonl")
    try {
      const stamps = Array.from({ length: 6 }, (_, index) =>
        new Date(Date.now() - (5 - index) * DAY_MS).toISOString(),
      )
      const newest = stamps.at(-1)!
      const oldest = stamps[0]!
      const records = stamps.map((timestamp) =>
        line({ timestamp, event: "decision", reason: "x".repeat(40) }),
      )
      await writeFile(path, records.join(""))

      // Keep only roughly the two newest records.
      await pruneDiagnostics(path, { retainDays: 30, maxBytes: 240 })

      const text = await readFile(path, "utf8")
      const lines = text.trim().split("\n")
      expect(lines.length).toBeGreaterThanOrEqual(1)
      expect(lines.length).toBeLessThanOrEqual(3)
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(240)
      const timestamps = lines.map((entry) => JSON.parse(entry).timestamp)
      // The newest survives; the oldest is trimmed by the byte cap.
      expect(timestamps).toContain(newest)
      expect(timestamps).not.toContain(oldest)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("appends atomically and prunes before writing when the size cap is crossed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "auto-permissions-diagnostics-"))
    const path = join(directory, "decisions.jsonl")
    try {
      const expired = line({ timestamp: new Date(Date.now() - 31 * DAY_MS).toISOString(), event: "decision" })
      await writeFile(path, expired.repeat(12))

      writeDiagnostic(
        { diagnosticsPath: path, retainDays: 30, maxBytes: 1 },
        {
          timestamp: new Date().toISOString(),
          event: "decision",
          requestID: "per_fresh",
          decision: "allow",
        },
      )
      await waitForLine(path, "per_fresh")

      const lines = (await readFile(path, "utf8")).trim().split("\n")
      // Expired records are dropped by the retention pass triggered by the cap,
      // leaving only the newly appended record.
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0]!).requestID).toBe("per_fresh")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

function line(record: Record<string, unknown>): string {
  return JSON.stringify(record) + "\n"
}

async function waitForLine(path: string, needle: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const text = await readFile(path, "utf8").catch(() => "")
    if (text.includes(needle)) return
    await Bun.sleep(10)
  }
  throw new Error("Diagnostics did not flush")
}
