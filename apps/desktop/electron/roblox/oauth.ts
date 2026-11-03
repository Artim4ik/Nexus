/**
 * Roblox OAuth 2.0 PKCE authentication manager.
 *
 * Implements authorization code flow with PKCE (RFC 7636) and loopback redirect,
 * token persistence via Electron safeStorage, and token refresh.
 *
 * Scopes:
 * - openid profile
 * - universe.analytics:read
 * Read-only account identity and universe analytics scopes
 */
import { createServer, type Server } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, unlinkSync, renameSync, openSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import type { RobloxOAuthTokens, RobloxUserInfo, RobloxAuthStatus } from '@nexus/shared'

export const ROBLOX_AUTH_ENDPOINT = 'https://apis.roblox.com/oauth/v1/authorize'
export const ROBLOX_TOKEN_ENDPOINT = 'https://apis.roblox.com/oauth/v1/token'
export const ROBLOX_USERINFO_ENDPOINT = 'https://apis.roblox.com/oauth/v1/userinfo'

export const ROBLOX_SCOPES = [
  'openid',
  'profile',
  'universe.analytics:read',
].join(' ')

// No built-in Roblox OAuth application is registered for every NEXUS user.
// The user must register an app (or supply an explicitly configured environment ID).
export const DEFAULT_ROBLOX_CLIENT_ID = process.env.NEXUS_ROBLOX_CLIENT_ID?.trim() || ''

/** Public Roblox OAuth app IDs are numeric; never accept an arbitrary URL or shell input. */
export function validRobloxClientId(clientId: string): boolean {
  return /^[0-9]{10,40}$/.test(clientId)
}

/** A static OAuth callback page: never insert untrusted query or token data. */
export function robloxOAuthResultHtml(success: boolean): string {
  const title = success ? 'Roblox authorization complete' : 'Roblox authorization failed'
  const message = success
    ? 'NEXUS received and verified your account connection. You can return to NEXUS.'
    : 'NEXUS could not verify your account. Return to NEXUS to inspect the error and retry.'
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title></head><body style="font-family:system-ui,sans-serif;background:#0b0f19;color:#f1f5f9;display:grid;place-items:center;min-height:90vh">
<main style="max-width:480px;padding:24px;background:#111827;border-radius:12px">
<h2>${title}</h2><p>${message}</p></main></body></html>`
}


export interface RobloxOAuthConfig {
  clientId?: string
  clientSecret?: string // Optional: public PKCE client does not require secret
  storageDir: string
  redirectPort?: number
  /** The Electron main process injects its OS-backed encryption and browser API.
   * Stdio MCP runs under ELECTRON_RUN_AS_NODE, where require('electron') does
   * not exist; it must not import the Electron module at module load time.
   */
  secureStorage?: {
    isEncryptionAvailable(): boolean
    encryptString(value: string): Buffer
    decryptString(value: Buffer): string
  }
  openExternal?: (url: string) => Promise<unknown>
}

export class RobloxOAuthManager {
  private clientId: string
  private clientSecret?: string
  private storageDir: string
  private redirectPort: number
  private secureStorage: RobloxOAuthConfig['secureStorage']
  private openExternal?: RobloxOAuthConfig['openExternal']
  private tokens: RobloxOAuthTokens | null = null
  private userInfo: RobloxUserInfo | null = null
  private activeUniverseId: string | null = null
  private manualApiKey: string | null = null
  private server: Server | null = null
  private authTimeout: ReturnType<typeof setTimeout> | null = null
  private pendingAuth: {
    verifier: string
    state: string
    resolve: (tokens: RobloxOAuthTokens) => void
    reject: (err: Error) => void
  } | null = null

  constructor(config: RobloxOAuthConfig) {
    this.clientId = config.clientId || DEFAULT_ROBLOX_CLIENT_ID
    this.clientSecret = config.clientSecret
    this.storageDir = config.storageDir
    this.redirectPort = config.redirectPort || 54321
    this.secureStorage = config.secureStorage
    this.openExternal = config.openExternal
    this.loadTokens()
  }

  public setClientId(clientId: string): void {
    if (!validRobloxClientId(clientId)) throw new Error('Register a Roblox OAuth app and configure its valid numeric Client ID in NEXUS Analytics before connecting. The Client ID is not a Roblox user ID.')
    if (this.server) throw new Error('Finish or cancel the current Roblox login before changing Client ID')
    if (this.clientId === clientId) return
    // Authorization codes and access tokens are bound to the registered app.
    // Keep the old in-memory session if OS-backed persistence fails. Otherwise
    // the UI would silently lose a usable session while its encrypted file
    // still contains the previous registration.
    const previous = { clientId: this.clientId, tokens: this.tokens, userInfo: this.userInfo }
    this.clientId = clientId
    this.tokens = null
    this.userInfo = null
    try { this.saveTokens() }
    catch (error) {
      this.clientId = previous.clientId
      this.tokens = previous.tokens
      this.userInfo = previous.userInfo
      throw error
    }
  }

  private tokenFilePath(): string {
    return join(this.storageDir, 'roblox-auth.bin')
  }

  private loadTokens(): void {
    const file = this.tokenFilePath()
    if (!existsSync(file)) return
    // If the OS vault is temporarily unavailable, keep the encrypted file
    // untouched. Never reinterpret ciphertext as plaintext or delete it.
    if (this.secureStorage && !this.secureStorage.isEncryptionAvailable()) return
    try {
      const raw = readFileSync(file)
      const jsonStr = this.secureStorage?.isEncryptionAvailable()
        ? this.secureStorage.decryptString(raw)
        : raw.toString('utf8')
      const parsed = JSON.parse(jsonStr) as {
        tokens: RobloxOAuthTokens
        userInfo?: RobloxUserInfo
        universeId?: string
        apiKey?: string
      }
      this.tokens = parsed.tokens ?? null
      this.userInfo = parsed.userInfo ?? null
      this.activeUniverseId = parsed.universeId ?? null
      this.manualApiKey = parsed.apiKey ?? null
    } catch {
      // Keep unreadable ciphertext for recovery rather than deleting secrets.
      this.tokens = null
    }
  }

  private saveTokens(): void {
    const file = this.tokenFilePath()
    const payload = JSON.stringify({
      tokens: this.tokens,
      userInfo: this.userInfo,
      universeId: this.activeUniverseId,
      apiKey: this.manualApiKey,
    })
    if (this.secureStorage && !this.secureStorage.isEncryptionAvailable()) {
      throw new Error('OS encrypted credential storage is unavailable; no Roblox API key or tokens were saved')
    }
    if (!this.secureStorage && process.env.ELECTRON_RUN_AS_NODE === '1') {
      throw new Error('Roblox OAuth token changes require the NEXUS desktop process')
    }
    const data = this.secureStorage?.isEncryptionAvailable()
      ? this.secureStorage.encryptString(payload)
      : Buffer.from(payload, 'utf8')
    // Write to a private sibling file and atomically replace the encrypted
    // credential file. A partial/failed write must never corrupt the last
    // recoverable OAuth refresh token or API key on disk.
    const temp = `${file}.${process.pid}.tmp`
    let fd: number | null = null
    let created = false
    try {
      // Exclusive open rejects stale files and symlinks. Record ownership
      // before writing: a partial ENOSPC/EIO write must not strand a .tmp
      // file that prevents every subsequent credential update.
      fd = openSync(temp, 'wx', 0o600)
      created = true
      writeFileSync(fd, data)
      closeSync(fd)
      fd = null
      renameSync(temp, file)
    } finally {
      if (fd !== null) {
        try { closeSync(fd) } catch { /* best-effort close after write failure */ }
      }
      // Never delete a pre-existing path when exclusive open failed.
      if (created) {
        try { unlinkSync(temp) } catch { /* renamed or best-effort cleanup */ }
      }
    }
  }

  /** Generates PKCE code_verifier and code_challenge. */
  public static generatePkce(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    return { verifier, challenge }
  }

  /**
   * Initiates browser authorization flow:
   * 1. Starts a temporary HTTP loopback server on 127.0.0.1
   * 2. Opens the browser with the Roblox OAuth URL + PKCE challenge
   * 3. Waits for callback and trades code for token
   */
  public async startBrowserAuth(): Promise<{ tokens: RobloxOAuthTokens; user: RobloxUserInfo }> {
    if (!validRobloxClientId(this.clientId)) {
      throw new Error('Roblox OAuth Client ID is not configured. Register an app in Roblox Creator Dashboard, enter its numeric Client ID in NEXUS Analytics, and register the exact callback http://127.0.0.1:54321/oauth/roblox/callback.')
    }
    if (!this.openExternal) throw new Error('Roblox OAuth login must be started from NEXUS desktop')
    if (this.server) {
      this.cancelAuth('Previous login canceled')
    }

    const { verifier, challenge } = RobloxOAuthManager.generatePkce()
    const state = randomBytes(16).toString('hex')
    const redirectUri = `http://127.0.0.1:${this.redirectPort}/oauth/roblox/callback`

    // A failed bind (for example EADDRINUSE) must not leave a pending
    // authorization promise behind. The browser is only opened after listen.
    await this.startLoopbackServer(redirectUri)
    const promise = new Promise<RobloxOAuthTokens>((resolve, reject) => {
      this.pendingAuth = { verifier, state, resolve, reject }
    })
    // Roblox displays invalid-app errors in the browser without redirecting back.
    // Without a deadline the NEXUS login button would stay spinning indefinitely.
    this.authTimeout = setTimeout(() => {
      this.pendingAuth?.reject(new Error('Roblox OAuth timed out without a callback. Verify your registered Client ID, exact callback URL, allowed scopes, and Roblox login page.'))
      this.cleanupServer()
    }, 120_000)

    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: ROBLOX_SCOPES,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })

    const authUrl = `${ROBLOX_AUTH_ENDPOINT}?${params.toString()}`
    try {
      await this.openExternal(authUrl)
    } catch (error) {
      this.pendingAuth?.reject(error instanceof Error ? error : new Error(String(error)))
      this.cleanupServer()
    }

    const tokens = await promise
    const user = this.userInfo
    if (!user) throw new Error('Roblox authorization completed without verified user info')
    return { tokens, user }
  }

  private startLoopbackServer(redirectUri: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${this.redirectPort}`)
          if (reqUrl.pathname !== '/oauth/roblox/callback') {
            res.writeHead(404)
            res.end('Not Found')
            return
          }

          const code = reqUrl.searchParams.get('code')
          const state = reqUrl.searchParams.get('state')
          const error = reqUrl.searchParams.get('error')

          const callbackHeaders = {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
          }
          const pending = this.pendingAuth
          // An unsolicited request (including one from a hostile web page
          // targeting localhost) must not cancel the legitimate PKCE login.
          // Only callbacks carrying our unguessable state may finish it.
          if (!pending || state !== pending.state) {
            res.writeHead(400, callbackHeaders)
            res.end(robloxOAuthResultHtml(false))
            return
          }
          if (error || !code) {
            res.writeHead(400, callbackHeaders)
            res.end(robloxOAuthResultHtml(false))
            pending.reject(new Error(error
              ? `Roblox authorization denied: ${error.slice(0, 80)}`
              : 'Missing OAuth authorization code'))
            this.cleanupServer()
            return
          }

          try {
            const tokens = await this.exchangeCodeForTokens(code, redirectUri, pending.verifier)
            const user = await this.fetchUserInfo(tokens.accessToken)
            // Logout, timeout or a replacement login can invalidate this
            // callback while network requests are in flight. A stale callback
            // must never resurrect credentials or complete a newer login.
            if (this.pendingAuth !== pending) {
              res.writeHead(409, callbackHeaders)
              res.end(robloxOAuthResultHtml(false))
              return
            }
            // Only mark browser login successful after token exchange, user
            // verification and local persistence have all completed.
            // The callback is not authenticated until its encrypted state is
            // durably stored. Roll back the in-memory session on vault failure.
            const previousTokens = this.tokens
            const previousUserInfo = this.userInfo
            this.tokens = tokens
            this.userInfo = user
            try { this.saveTokens() }
            catch (error) {
              this.tokens = previousTokens
              this.userInfo = previousUserInfo
              throw error
            }
            res.writeHead(200, callbackHeaders)
            res.end(robloxOAuthResultHtml(true))
            pending.resolve(tokens)
          } catch (err: unknown) {
            res.writeHead(502, callbackHeaders)
            res.end(robloxOAuthResultHtml(false))
            pending.reject(err instanceof Error ? err : new Error(String(err)))
          } finally {
            // A newer login may already own the manager's listener and timer.
            if (this.pendingAuth === pending) this.cleanupServer()
          }
        } catch (err: unknown) {
          res.writeHead(500)
          res.end('Internal Server Error')
          this.pendingAuth?.reject(err instanceof Error ? err : new Error(String(err)))
          this.cleanupServer()
        }
      })

      server.on('error', (err) => {
        reject(err)
      })

      server.listen(this.redirectPort, '127.0.0.1', () => {
        this.server = server
        resolve()
      })
    })
  }

  private cleanupServer(): void {
    if (this.authTimeout) {
      clearTimeout(this.authTimeout)
      this.authTimeout = null
    }
    if (this.server) {
      try { this.server.close() } catch { /* ignore */ }
      this.server = null
    }
    this.pendingAuth = null
  }

  public cancelAuth(reason = 'Canceled by user'): void {
    if (this.pendingAuth) {
      this.pendingAuth.reject(new Error(reason))
    }
    this.cleanupServer()
  }

  /** Trades code + code_verifier for tokens at Roblox token endpoint. */
  public async exchangeCodeForTokens(code: string, redirectUri: string, verifier: string): Promise<RobloxOAuthTokens> {
    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    })
    if (this.clientSecret) {
      body.append('client_secret', this.clientSecret)
    }

    const res = await fetch(ROBLOX_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    })

    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`Roblox token exchange failed (${res.status}): ${errText}`)
    }

    const data = await res.json() as {
      access_token: string
      refresh_token?: string
      expires_in: number
      token_type?: string
      scope?: string
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000, // 1 min buffer
      tokenType: data.token_type ?? 'Bearer',
      scope: data.scope ?? ROBLOX_SCOPES,
    }
  }

  /** Refreshes an expired token using refresh_token. */
  public async refreshTokens(): Promise<RobloxOAuthTokens> {
    const session = this.tokens
    if (!session?.refreshToken) {
      throw new Error('No refresh token available to refresh session')
    }

    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
    })
    if (this.clientSecret) {
      body.append('client_secret', this.clientSecret)
    }

    const res = await fetch(ROBLOX_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    })

    if (!res.ok) {
      const errText = await res.text()
      // Temporary outages, rate limits, or an ambiguous 401 (for example
      // invalid_client) must not destroy a recoverable encrypted refresh token.
      // Only an explicit invalid_grant response proves revocation.
      let oauthError: unknown
      try {
        oauthError = (JSON.parse(errText) as { error?: unknown }).error
      } catch { /* Non-JSON errors are not proof of token revocation. */ }
      if (this.tokens === session &&
          ((res.status === 400 || res.status === 401) && oauthError === 'invalid_grant')) {
        this.tokens = null
        try { this.saveTokens() }
        catch (error) {
          // A failed encrypted write must not make the in-memory session
          // disagree with the still-persisted credentials.
          this.tokens = session
          throw error
        }
      }
      throw new Error(`Failed to refresh Roblox tokens (${res.status}): ${errText}`)
    }

    const data = await res.json() as {
      access_token: string
      refresh_token?: string
      expires_in: number
      token_type?: string
      scope?: string
    }

    // A refresh started before logout or an OAuth Client ID switch must not
    // write credentials back after the user intentionally cleared the session.
    if (this.tokens !== session) {
      throw new Error('Roblox OAuth session changed while refreshing')
    }
    const nextTokens: RobloxOAuthTokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? session.refreshToken,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
      tokenType: data.token_type ?? 'Bearer',
      scope: data.scope ?? session.scope,
    }
    this.tokens = nextTokens
    try { this.saveTokens() }
    catch (error) {
      // Rotated credentials cannot be treated as committed if OS-backed
      // persistence failed; preserve the previous local session for recovery.
      this.tokens = session
      throw error
    }
    return nextTokens
  }

  /** Returns a valid access token, auto-refreshing if expired. */
  public async getValidAccessToken(): Promise<string | null> {
    if (!this.tokens) return null
    if (Date.now() >= this.tokens.expiresAt) {
      try {
        await this.refreshTokens()
      } catch {
        return null
      }
    }
    return this.tokens?.accessToken ?? null
  }

  /** Fetches authenticated user info. */
  public async fetchUserInfo(accessToken: string): Promise<RobloxUserInfo> {
    const res = await fetch(ROBLOX_USERINFO_ENDPOINT, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    })
    if (!res.ok) {
      throw new Error(`Failed to fetch Roblox user info: ${res.statusText}`)
    }
    const data = await res.json() as {
      sub: string
      name?: string
      nickname?: string
      preferred_username?: string
      profile?: string
      picture?: string
      created_at?: string
    }
    return {
      sub: data.sub,
      name: data.name,
      nickname: data.nickname,
      preferredUsername: data.preferred_username,
      profileUrl: data.profile,
      pictureUrl: data.picture,
      createdAt: data.created_at,
    }
  }

  /** Sets a manual Open Cloud API Key (fallback mode). */
  public setManualApiKey(key: string | null): void {
    const previous = this.manualApiKey
    this.manualApiKey = key && key.trim() ? key.trim() : null
    try { this.saveTokens() }
    catch (error) { this.manualApiKey = previous; throw error }
  }

  public getManualApiKey(): string | null {
    return this.manualApiKey
  }

  /** Sets the active Universe ID for analytics queries. */
  public setActiveUniverseId(universeId: string | null): void {
    const previous = this.activeUniverseId
    this.activeUniverseId = universeId && universeId.trim() ? universeId.trim() : null
    try { this.saveTokens() }
    catch (error) { this.activeUniverseId = previous; throw error }
  }

  public getActiveUniverseId(): string | null {
    return this.activeUniverseId
  }

  public getStatus(): RobloxAuthStatus {
    const isOauth = Boolean(this.tokens && this.tokens.accessToken)
    const isApiKey = Boolean(this.manualApiKey)

    return {
      authenticated: isOauth || isApiKey,
      authMethod: isOauth ? 'oauth' : isApiKey ? 'api-key' : 'none',
      user: this.userInfo ?? undefined,
      activeUniverseId: this.activeUniverseId ?? undefined,
      availableUniverses: [],
    }
  }

  public logout(): void {
    // Logging out while the browser is open must revoke the pending login
    // intent too; otherwise a late callback can restore tokens after logout.
    this.cancelAuth('Roblox login canceled by logout')
    // Do not report a successful logout while the encrypted session still
    // exists on disk: otherwise restarting NEXUS silently signs back in.
    // ENOENT is fine (already logged out), but permission/I/O errors must
    // reach the renderer so the user can retry.
    try {
      unlinkSync(this.tokenFilePath())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.tokens = null
    this.userInfo = null
    this.activeUniverseId = null
    this.manualApiKey = null
  }
}
