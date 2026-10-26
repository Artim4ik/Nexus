/**
 * Roblox OAuth 2.0 PKCE authentication manager.
 *
 * Implements authorization code flow with PKCE (RFC 7636) and loopback redirect,
 * token persistence via Electron safeStorage, and token refresh.
 *
 * Scopes:
 * - openid profile
 * - universe.analytics:read
 * - universe.analytics:write
 * - universe.analytics.alert:read
 * - universe.analytics.alert:write
 */
import { createServer, type Server } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage, shell } from 'electron'
import type { RobloxOAuthTokens, RobloxUserInfo, RobloxAuthStatus } from '@nexus/shared'

export const ROBLOX_AUTH_ENDPOINT = 'https://apis.roblox.com/oauth/v1/authorize'
export const ROBLOX_TOKEN_ENDPOINT = 'https://apis.roblox.com/oauth/v1/token'
export const ROBLOX_USERINFO_ENDPOINT = 'https://apis.roblox.com/oauth/v1/userinfo'

export const ROBLOX_SCOPES = [
  'openid',
  'profile',
  'universe.analytics:read',
  'universe.analytics:write',
  'universe.analytics.alert:read',
  'universe.analytics.alert:write',
].join(' ')

export const DEFAULT_ROBLOX_CLIENT_ID = process.env.NEXUS_ROBLOX_CLIENT_ID || '1426425950119854746'

export interface RobloxOAuthConfig {
  clientId?: string
  clientSecret?: string // Optional: public PKCE client does not require secret
  storageDir: string
  redirectPort?: number
}

export class RobloxOAuthManager {
  private clientId: string
  private clientSecret?: string
  private storageDir: string
  private redirectPort: number
  private tokens: RobloxOAuthTokens | null = null
  private userInfo: RobloxUserInfo | null = null
  private activeUniverseId: string | null = null
  private manualApiKey: string | null = null
  private server: Server | null = null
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
    this.loadTokens()
  }

  private tokenFilePath(): string {
    return join(this.storageDir, 'roblox-auth.bin')
  }

  private loadTokens(): void {
    const file = this.tokenFilePath()
    if (!existsSync(file)) return
    try {
      const raw = readFileSync(file)
      const jsonStr = safeStorage?.isEncryptionAvailable?.()
        ? safeStorage.decryptString(raw)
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
      // Corrupt or invalid token file, delete it
      try { unlinkSync(file) } catch { /* ignore */ }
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
    const data = safeStorage?.isEncryptionAvailable?.()
      ? safeStorage.encryptString(payload)
      : Buffer.from(payload, 'utf8')
    writeFileSync(file, data, { mode: 0o600 })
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
    if (this.server) {
      this.cancelAuth('Previous login canceled')
    }

    const { verifier, challenge } = RobloxOAuthManager.generatePkce()
    const state = randomBytes(16).toString('hex')
    const redirectUri = `http://127.0.0.1:${this.redirectPort}/oauth/roblox/callback`

    const promise = new Promise<RobloxOAuthTokens>((resolve, reject) => {
      this.pendingAuth = { verifier, state, resolve, reject }
    })

    await this.startLoopbackServer(redirectUri)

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
    await shell.openExternal(authUrl)

    const tokens = await promise
    const user = await this.fetchUserInfo(tokens.accessToken)
    this.tokens = tokens
    this.userInfo = user
    this.saveTokens()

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

          if (error) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(`<html><body><h2>Roblox authorization failed</h2><p>${error}</p></body></html>`)
            this.pendingAuth?.reject(new Error(`Roblox authorization failed: ${error}`))
            this.cleanupServer()
            return
          }

          if (!code || state !== this.pendingAuth?.state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end('<html><body><h2>Invalid state or missing code</h2></body></html>')
            this.pendingAuth?.reject(new Error('Invalid OAuth state or missing code'))
            this.cleanupServer()
            return
          }

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(`
            <html>
              <head><title>NEXUS - Roblox Authorization Successful</title></head>
              <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0b0f19; color: #f1f5f9; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0;">
                <div style="background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 32px; text-align: center; max-width: 400px; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
                  <h2 style="color: #6366f1; margin-top: 0;">Connected to Roblox</h2>
                  <p style="color: #94a3b8; font-size: 14px;">Authorization complete. You can close this window and return to NEXUS.</p>
                </div>
              </body>
            </html>
          `)

          try {
            const tokens = await this.exchangeCodeForTokens(code, redirectUri, this.pendingAuth.verifier)
            this.pendingAuth.resolve(tokens)
          } catch (err: unknown) {
            this.pendingAuth.reject(err instanceof Error ? err : new Error(String(err)))
          } finally {
            this.cleanupServer()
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
    if (!this.tokens?.refreshToken) {
      throw new Error('No refresh token available to refresh session')
    }

    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'refresh_token',
      refresh_token: this.tokens.refreshToken,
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
      this.tokens = null
      this.saveTokens()
      throw new Error(`Failed to refresh Roblox tokens (${res.status}): ${errText}`)
    }

    const data = await res.json() as {
      access_token: string
      refresh_token?: string
      expires_in: number
      token_type?: string
      scope?: string
    }

    this.tokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? this.tokens.refreshToken,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
      tokenType: data.token_type ?? 'Bearer',
      scope: data.scope ?? this.tokens.scope,
    }
    this.saveTokens()
    return this.tokens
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
    this.manualApiKey = key && key.trim() ? key.trim() : null
    this.saveTokens()
  }

  public getManualApiKey(): string | null {
    return this.manualApiKey
  }

  /** Sets the active Universe ID for analytics queries. */
  public setActiveUniverseId(universeId: string | null): void {
    this.activeUniverseId = universeId && universeId.trim() ? universeId.trim() : null
    this.saveTokens()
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
    this.tokens = null
    this.userInfo = null
    this.activeUniverseId = null
    this.manualApiKey = null
    try {
      const file = this.tokenFilePath()
      if (existsSync(file)) unlinkSync(file)
    } catch { /* ignore */ }
  }
}
