/**
 * What the folder indexer may touch. Default-deny for secrets, VCS internals,
 * dependency trees and build output; users can add extra exclusions per folder.
 */
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const EXCLUDED_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'bower_components', '.pnpm-store',
  'dist', 'build', 'out', 'release', '.next', '.nuxt', '.turbo', '.cache', '.parcel-cache',
  'coverage', '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', 'target',
  '.idea', '.vs', '.gradle', 'graphify-out',
  // browser profiles / credential stores that sometimes live inside project trees
  'User Data', 'Profiles', '.gnupg', '.ssh', '.aws', '.azure', '.kube', '.docker',
])

const SECRET_FILE_PATTERNS: RegExp[] = [
  /^\.env(\..*)?$/i, /\.env$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|asc|gpg|ovpn)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^(credentials|secrets?)(\..*)?$/i,
  /^\.(npmrc|pypirc|netrc|git-credentials|htpasswd)$/i,
  /^(login data|cookies|web data)$/i,
]

const TEMP_FILE_PATTERNS: RegExp[] = [/~$/, /\.(tmp|temp|swp|swo|part|crdownload|lock)$/i, /^\.#/, /^#.*#$/]

/** Content that must never be indexed even if the filename looks innocent. */
const SECRET_CONTENT = /-----BEGIN [A-Z ]*PRIVATE KEY-----/

// Windows/macOS filesystems are case-insensitive: `.SSH` or `Node_Modules` must match too
const EXCLUDED_DIRS_LC = new Set([...EXCLUDED_DIRS].map((d) => d.toLowerCase()))
const inExtra = (name: string, extra: string[]) => extra.some((e) => e.toLowerCase() === name.toLowerCase())

export function isExcludedDir(name: string, extra: string[] = []): boolean {
  return EXCLUDED_DIRS_LC.has(name.toLowerCase()) || inExtra(name, extra)
}

export function isExcludedFile(name: string, extra: string[] = []): boolean {
  return SECRET_FILE_PATTERNS.some((r) => r.test(name)) || TEMP_FILE_PATTERNS.some((r) => r.test(name)) || inExtra(name, extra)
}

/** Any path segment excluded → the whole path is excluded. */
export function isExcludedRelPath(relPath: string, extra: string[] = []): boolean {
  const parts = relPath.split(/[\\/]/)
  const file = parts.pop() ?? ''
  return parts.some((p) => isExcludedDir(p, extra)) || isExcludedFile(file, extra)
}

export function containsSecret(text: string): boolean {
  return SECRET_CONTENT.test(text)
}

/**
 * Resolve `relPath` inside `root`, following symlinks, and refuse anything that
 * lands outside the root (traversal or symlink escape). Returns null if refused.
 */
export function resolveInsideRoot(root: string, relPath: string): string | null {
  if (isAbsolute(relPath)) return null
  const candidate = resolve(root, relPath)
  let real: string
  let realRoot: string
  try {
    realRoot = realpathSync(root)
    real = realpathSync(candidate)
  } catch {
    // missing file: still check the lexical path so callers can report "unavailable"
    realRoot = resolve(root)
    real = candidate
  }
  const rel = relative(realRoot, real)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  return real
}

export function toPosix(p: string): string {
  return p.split(sep).join('/')
}
