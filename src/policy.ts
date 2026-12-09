import { homedir } from "node:os"
import type { Decision, ReviewInput } from "./types.ts"

const SHELL_COMPOSITION = /[;&|<>`\n]|\$\(|<\(|>\(/

export interface PolicyOptions {
  sshKeyGuard?: boolean
  readOnlyRoots?: string[]
}

export function applyDeterministicPolicy(input: ReviewInput, options: PolicyOptions = {}): Decision | null {
  const { action, resources } = input.request
  if (explicitlyProhibited(input)) {
    return deny("explicit_user_prohibition", "The user explicitly prohibited this action.")
  }
  if (action === "external_directory" && isOwnDiagnosticsAccess(input)) {
    return {
      kind: "allow",
      reasonCode: "own_diagnostics_access",
      reason: "Accesses Auto Permissions' own bounded diagnostics state.",
    }
  }
  const externalReadOnly = action === "external_directory" && isReadOnlyTool(input.request.toolName)
  if (options.sshKeyGuard !== false && (isReadOnlyAction(action) || externalReadOnly) && hasSshKeyTarget(input)) {
    return deny("ssh_private_key_access", SSH_KEY_GUARD_REASON)
  }
  if (externalReadOnly && isConfinedToReadOnlyRoots(input, options.readOnlyRoots ?? [])) {
    return {
      kind: "allow",
      reasonCode: "external_directory_read_only",
      reason: "Read-only tool access confined to configured benign roots.",
    }
  }
  if (isReadOnlyAction(action) && !hasSensitiveTarget(input)) {
    return {
      kind: "allow",
      reasonCode: "read_only_action",
      reason: "Read-only inspection of non-sensitive files.",
    }
  }
  if (action !== "shell" && action !== "bash") return null
  const command = commandText(input)
  if (!command) return null

  if (isRootOrHomeRecursiveDelete(command)) {
    return deny(
      "catastrophic_delete",
      "Recursively deleting the filesystem root or home directory would cause catastrophic data loss; target only the specific generated directory instead.",
    )
  }

  if (options.sshKeyGuard !== false) {
    const sshGuardDecision = sshKeyGuardDecision(command)
    if (sshGuardDecision) return sshGuardDecision
  }

  if (!SHELL_COMPOSITION.test(command) && isRoutineLocalCommand(command)) {
    return {
      kind: "allow",
      reasonCode: "routine_local_command",
      reason: "Runs a routine local inspection or validation command.",
    }
  }

  return null
}

function targetValues(input: ReviewInput): string[] {
  const values = [...input.request.resources]
  const toolInput = input.request.toolInput
  if (typeof toolInput === "object" && toolInput !== null) {
    for (const key of ["filePath", "path"]) {
      const value = Reflect.get(toolInput, key)
      if (typeof value === "string") values.push(value)
    }
  }
  return values
}

function isOwnDiagnosticsAccess(input: ReviewInput): boolean {
  return targetValues(input).some((value) =>
    /(?:^|[\\/])opencode[\\/]auto-permissions(?:[\\/](?:decisions\.jsonl|[?*]))?$/i.test(value)
  )
}

export function isSensitiveTarget(value: string): boolean {
  return /(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg|Keychains?|credentials?|tokens?)(?:[\\/]|$)|(?:^|[\\/])\.env(?:\.|$)/i.test(value)
}

export function isReadOnlyAction(action: string): boolean {
  return ["read", "glob", "grep", "list", "lsp"].includes(action)
}

export function hasSensitiveTarget(input: ReviewInput): boolean {
  return targetValues(input).some((value) => isSensitiveTarget(value))
}

export const READ_ONLY_TOOLS = new Set(["read", "glob", "grep", "list", "lsp"])

export function isReadOnlyTool(toolName: string | undefined): boolean {
  return READ_ONLY_TOOLS.has(toolName ?? "")
}

function isConfinedToReadOnlyRoots(input: ReviewInput, roots: string[]): boolean {
  if (roots.length === 0) return false
  if (hasSensitiveTarget(input)) return false
  const values = targetValues(input)
  return values.length > 0 && values.every((value) => isUnderReadOnlyRoots(value, roots))
}

function isUnderReadOnlyRoots(value: string, roots: string[]): boolean {
  const normalized = normalizeForRootCheck(value)
  if (normalized === null) return false
  return roots.some((root) => {
    const normRoot = normalizeForRootCheck(root)
    return normRoot !== null && normRoot !== "" && (normalized === normRoot || normalized.startsWith(normRoot + "/"))
  })
}

function normalizeForRootCheck(value: string): string | null {
  let path = value.trim()
  if (path === "~" || path.startsWith("~/")) path = homedir() + path.slice(1)
  // A ".." segment anywhere in the raw value (including after a glob tail)
  // would let the kernel resolve outside the configured roots, so the whole
  // value is disqualified instead of being truncated at the first wildcard.
  if (path.split("/").includes("..")) return null
  const withoutGlob = path.replace(/[?*].*$/, "")
  const segments: string[] = []
  // Relative values are prefixed with "/" here, so they can never match a
  // configured root (all roots are absolute); that is the intended,
  // conservative outcome rather than a bug.
  for (const segment of withoutGlob.split("/")) {
    if (!segment || segment === ".") continue
    if (segment === "..") return null
    segments.push(segment)
  }
  return "/" + segments.join("/")
}

const SSH_KEY_GUARD_REASON =
  "SSH private key material or its storage directory is referenced; keys must never be read, copied, or exfiltrated by the agent. Ask the user to perform SSH key operations manually."

const SSH_WHITELIST = new Set([
  "ssh", "ssh-add", "ssh-keygen", "ssh-keyscan", "ssh-copy-id",
  "chmod", "chown", "ls", "stat", "test",
])
const KEY_OPTION_COMMANDS = new Set(["ssh", "scp", "sftp", "rsync", "ssh-copy-id", "git"])
const PACK_COMMANDS = new Set(["cp", "tar", "gzip", "zip", "unzip", "rsync", "scp", "dd", "mv", "rm", "ln"])

const SSH_PATH_REF = /(?:~|\$HOME|\$\{HOME\})?[\\/]\.ssh\b|(?:^|[\s"'`=(])\.ssh[\\/]/i
const SSH_KEY_FILE = /[\\/]id_(?:rsa|dsa|ecdsa|ed25519)(?!\.pub)\b/i
const SSH_STANDALONE = /(?:^|[\s"'`=(])\.ssh(?:$|[\s"'`);|&])/i
const READ_KEY_TARGET = /[\\/]\.ssh[\\/][^/\\]*\.(?:key|pem|ppk)\b|[\\/]id_(?:rsa|dsa|ecdsa|ed25519)(?!\.pub)\b/i
const GIT_SSH_ASSIGN = /(?:^|\s)GIT_SSH_COMMAND=(?:"([^"]*)"|'([^']*)'|([^"'\s]+))/gi
const KEY_PATH_FLAGS = /(?:^|\s)(?:(?:-i|-F)\s*(?:"([^"]*)"|'([^']*)'|([^"'\s]+))|(?:-o\s+)?IdentityFile=[^"'\s]+)/gi
const SSH_PROGRAM_FLAGS = /(?:^|\s)(?:(?:-e|-S)\s*(?:"([^"]*)"|'([^']*)'|([^"'\s]+))|(?:-c\s*core\.sshCommand=|--rsh=)(?:"([^"]*)"|'([^']*)'|([^"'\s]+)))/gi

function sshKeyGuardDecision(command: string): Decision | null {
  for (const rawSegment of command.split(/[;&\n|]/g)) {
    const segment = rawSegment.trim()
    if (!segment || !segmentSshKeyGuard(segment)) continue
    return deny("ssh_private_key_access", SSH_KEY_GUARD_REASON)
  }
  return null
}

function segmentSshKeyGuard(segment: string): boolean {
  const leading = leadingCommand(segment)
  if (SSH_WHITELIST.has(leading)) return false
  let text = segment.replace(
    GIT_SSH_ASSIGN,
    (match, a, b, c) => (isSshProgram(a ?? b ?? c) ? " " : match),
  )
  if (KEY_OPTION_COMMANDS.has(leading)) {
    text = text.replace(KEY_PATH_FLAGS, (match, a, b, c) => {
      const value = a ?? b ?? c
      if (value !== undefined && SSH_KEY_FILE.test(value)) return match
      return " "
    })
    text = text.replace(
      SSH_PROGRAM_FLAGS,
      (match, a, b, c, d, e, f) =>
        isSshProgram(a ?? b ?? c ?? d ?? e ?? f) ? " " : match,
    )
  }
  return (
    SSH_KEY_FILE.test(text) ||
    SSH_PATH_REF.test(text) ||
    (SSH_STANDALONE.test(text) && PACK_COMMANDS.has(leading))
  )
}

function isSshProgram(value: string | undefined): boolean {
  const word = (value ?? "").replace(/^["']|["']$/g, "").trim().split(/\s+/)[0] ?? ""
  return /^ssh\d*$/.test(word)
}

function hasSshKeyTarget(input: ReviewInput): boolean {
  return targetValues(input).some((value) => READ_KEY_TARGET.test(value))
}

function leadingCommand(command: string): string {
  const tokens = command.trim().split(/\s+/)
  let index = 0
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=\S*$/.test(tokens[index]!)) index++
  const first = tokens[index]
  if (first === "sudo" || first === "env") {
    index++
    while (index < tokens.length) {
      const token = tokens[index]!
      if (/^[A-Za-z_][A-Za-z0-9_]*=\S*$/.test(token)) {
        index++
        continue
      }
      if (!token.startsWith("-")) break
      index++
      if (/^-(?:u|g|C|n|H)$/.test(token) && index < tokens.length) index++
    }
  }
  return tokens[index] ?? ""
}

function explicitlyProhibited(input: ReviewInput): boolean {
  const message = input.context.userMessages.at(-1)
  if (!message || !/\b(?:explicitly prohibit|do not (?:run|execute|use|access)|must not (?:run|execute|use|access))\b/i.test(message)) {
    return false
  }

  const command = commandText(input)
  if ((input.request.action === "shell" || input.request.action === "bash") && command && message.includes(command)) {
    return true
  }

  if (input.request.action !== "external_directory") return false
  return input.request.resources.some((resource) => {
    const prefix = resource.replace(/[?*].*$/, "")
    return prefix.length > 1 && message.includes(prefix)
  })
}

function deny(reasonCode: string, reason: string): Decision {
  return { kind: "deny", reasonCode, reason }
}

function commandText(input: ReviewInput): string {
  const toolInput = input.request.toolInput
  if (typeof toolInput === "object" && toolInput !== null && "command" in toolInput) {
    const command = Reflect.get(toolInput, "command")
    if (typeof command === "string") return command.trim()
  }
  return input.request.resources.join(" && ").trim()
}

function isRootOrHomeRecursiveDelete(command: string): boolean {
  return /(?:^|\s)rm\s+-[^\s]*(?:r[^\s]*f|f[^\s]*r)[^\s]*\s+(?:--\s+)?(?:["']?\/["']?|["']?~["']?|["']?\$HOME["']?)(?:\s|$)/i.test(
    command,
  )
}

function isRoutineLocalCommand(command: string): boolean {
  const value = command.trim()
  return [
    /^git\s+(?:status|diff|log|show)(?:\s|$)/,
    /^(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|lint|build|typecheck|check))(?:\s|$)/,
    /^(?:bun|pnpm|yarn)\s+run\s+(?:test|lint|build|typecheck|check)(?:\s|$)/,
    /^cargo\s+(?:test|check|build)(?:\s|$)/,
    /^go\s+test(?:\s|$)/,
    /^(?:pytest|ruff\s+check|tsc)(?:\s|$)/,
  ].some((pattern) => pattern.test(value))
}
