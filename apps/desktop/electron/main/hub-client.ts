/**
 * Hub client (runs in the Electron main process). Holds the user's JWT in
 * memory + local settings only — NEVER shared with the hub beyond auth
 * headers, and never exposed to other workspace members.
 */
import type { HubConfig, HubMe, HubState } from '../../shared/ipc.js'
import type { ActivityItem, Comment, Invitation, Member, TeamNotification, WorkspaceSummary } from '@nexus/shared'

const DEFAULT: HubConfig = { url: 'http://127.0.0.1:8787', collabUrl: 'ws://127.0.0.1:8788' }

export class HubClient {
  private cfg: HubConfig = DEFAULT
  private me: HubMe | null = null
  private workspaces: Array<WorkspaceSummary & { role: string }> = []
  private activeWorkspaceId: string | null = null
  private members: Member[] = []
  private invitations: Invitation[] = []
  private activity: ActivityItem[] = []
  private notifications: TeamNotification[] = []
  private error: string | null = null

  private async api<T>(path: string, init: RequestInit = {}, auth = true): Promise<T> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...((init.headers as Record<string, string>) ?? {}),
    }
    if (auth && this.me) headers['authorization'] = `Bearer ${this.me.token}`
    let res: Response
    try {
      res = await fetch(`${this.cfg.url}${path}`, { ...init, headers })
    } catch (e) {
      throw new Error(`hub unreachable at ${this.cfg.url} (${String(e)})`)
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({ error: res.statusText }))) as { error?: string }
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    return (await res.json()) as T
  }

  getState(): HubState {
    return {
      configured: this.cfg.url !== DEFAULT.url || this.me !== null,
      loggedIn: this.me !== null,
      me: this.me,
      workspaces: this.workspaces,
      activeWorkspaceId: this.activeWorkspaceId,
      members: this.members,
      invitations: this.invitations,
      activity: this.activity,
      notifications: this.notifications,
      error: this.error,
    }
  }

  async configure(cfg: HubConfig): Promise<HubState> {
    this.cfg = cfg
    this.error = null
    return this.getState()
  }

  async register(email: string, password: string, displayName: string): Promise<HubState> {
    try {
      const res = await this.api<{ token: string; user: HubMe['user'] }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, displayName }),
      }, false)
      this.me = { token: res.token, user: res.user }
      this.error = null
      await this.refresh()
    } catch (e) {
      this.error = String((e as Error).message ?? e)
    }
    return this.getState()
  }

  async login(email: string, password: string): Promise<HubState> {
    try {
      const res = await this.api<{ token: string; user: HubMe['user'] }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }, false)
      this.me = { token: res.token, user: res.user }
      this.error = null
      await this.refresh()
    } catch (e) {
      this.error = String((e as Error).message ?? e)
    }
    return this.getState()
  }

  async logout(): Promise<HubState> {
    this.me = null
    this.workspaces = []
    this.activeWorkspaceId = null
    this.members = []
    this.invitations = []
    this.activity = []
    this.notifications = []
    return this.getState()
  }

  async refresh(): Promise<HubState> {
    if (!this.me) return this.getState()
    try {
      const meRes = await this.api<{ user: HubMe['user']; workspaces: Array<WorkspaceSummary & { role: string }> }>('/api/auth/me')
      this.workspaces = meRes.workspaces
      this.me.user = meRes.user
      if (this.activeWorkspaceId && this.workspaces.some((w) => w.id === this.activeWorkspaceId)) {
        await this.loadWorkspace(this.activeWorkspaceId)
      } else if (this.workspaces[0]) {
        await this.setActiveWorkspace(this.workspaces[0].id)
      }
      const notes = await this.api<{ notifications: TeamNotification[] }>('/api/notifications')
      this.notifications = notes.notifications
      this.error = null
    } catch (e) {
      this.error = String((e as Error).message ?? e)
    }
    return this.getState()
  }

  private async loadWorkspace(id: string): Promise<void> {
    const detail = await this.api<{ members: Member[] }>(`/api/workspaces/${id}`)
    this.members = detail.members
    const [activityRes, invRes] = await Promise.all([
      this.api<{ activity: ActivityItem[] }>(`/api/workspaces/${id}/activity`),
      this.api<{ invitations: Invitation[] }>(`/api/workspaces/${id}/invitations`).catch(() => ({ invitations: [] as Invitation[] })),
    ])
    this.activity = activityRes.activity
    this.invitations = invRes.invitations
  }

  async createWorkspace(name: string): Promise<HubState> {
    try {
      await this.api('/api/workspaces', { method: 'POST', body: JSON.stringify({ name }) })
      await this.refresh()
    } catch (e) {
      this.error = String((e as Error).message ?? e)
    }
    return this.getState()
  }

  async setActiveWorkspace(id: string): Promise<HubState> {
    this.activeWorkspaceId = id
    try {
      await this.loadWorkspace(id)
      this.error = null
    } catch (e) {
      this.error = String((e as Error).message ?? e)
    }
    return this.getState()
  }

  async createInvitation(role: string): Promise<HubState> {
    if (!this.activeWorkspaceId) return this.getState()
    try {
      await this.api(`/api/workspaces/${this.activeWorkspaceId}/invitations`, {
        method: 'POST',
        body: JSON.stringify({ role }),
      })
      await this.refresh()
    } catch (e) {
      this.error = String((e as Error).message ?? e)
    }
    return this.getState()
  }

  async acceptInvitation(code: string): Promise<HubState> {
    try {
      await this.api(`/api/invitations/${code}/accept`, { method: 'POST' })
      await this.refresh()
    } catch (e) {
      this.error = String((e as Error).message ?? e)
    }
    return this.getState()
  }

  async postActivity(kind: string, summary: string): Promise<void> {
    if (!this.activeWorkspaceId || !this.me) return
    await this.api(`/api/workspaces/${this.activeWorkspaceId}/activity`, {
      method: 'POST',
      body: JSON.stringify({ kind, summary }),
    }).catch(() => undefined)
  }

  async comments(targetId: string): Promise<Comment[]> {
    if (!this.activeWorkspaceId || !this.me) return []
    const res = await this.api<{ comments: Comment[] }>(
      `/api/comments?workspaceId=${this.activeWorkspaceId}&targetId=${encodeURIComponent(targetId)}`,
    ).catch(() => ({ comments: [] as Comment[] }))
    return res.comments
  }

  async addComment(targetId: string, targetType: Comment['targetType'], body: string): Promise<Comment> {
    if (!this.activeWorkspaceId || !this.me) throw new Error('not connected to hub')
    const res = await this.api<{ comment: Comment }>('/api/comments', {
      method: 'POST',
      body: JSON.stringify({ workspaceId: this.activeWorkspaceId, targetId, targetType, body }),
    })
    return res.comment
  }

  async markNotificationRead(id: string): Promise<HubState> {
    await this.api(`/api/notifications/${id}/read`, { method: 'POST' }).catch(() => undefined)
    this.notifications = this.notifications.map((n) => (n.id === id ? { ...n, read: true } : n))
    return this.getState()
  }

  /** Owner-only: the secret Roblox ingest key for the active workspace. */
  async getIngestKey(): Promise<string | null> {
    if (!this.activeWorkspaceId || !this.me) return null
    const res = await this.api<{ workspace: { ingestKey?: string } }>(`/api/workspaces/${this.activeWorkspaceId}`).catch(() => null)
    return res?.workspace?.ingestKey ?? null
  }

  /* telemetry reads */
  async funnel(workspaceId: string, funnelId: string): Promise<{ totalSessions: number; steps: Array<{ index: number; event: string; label: string; reached: number; droppedHere: number; dropRate: number; conversionFromStart: number }> } | null> {
    return this.api<{ totalSessions: number; steps: Array<{ index: number; event: string; label: string; reached: number; droppedHere: number; dropRate: number; conversionFromStart: number }> }>(
      `/api/workspaces/${workspaceId}/telemetry/funnel?funnelId=${encodeURIComponent(funnelId)}`,
    ).catch(() => null)
  }

  async events(workspaceId: string, limit: number): Promise<Array<{ name: string; count: number }>> {
    const res = await this.api<{ events: Array<{ name: string }> }>(`/api/workspaces/${workspaceId}/telemetry/events?limit=${limit}`).catch(() => ({ events: [] }))
    const counts = new Map<string, number>()
    for (const ev of res.events) counts.set(ev.name, (counts.get(ev.name) ?? 0) + 1)
    return [...counts.entries()].map(([name, count]) => ({ name, count }))
  }

  async ingestDemo(batch: { gameId: string; events: unknown[] }): Promise<{ accepted: number; rejected: number; error?: string }> {
    if (!this.me) return { accepted: 0, rejected: 0, error: 'not logged in' }
    // demo ingestion through the REST API requires the ingest key; try it
    const key = await this.getIngestKey()
    if (!key) return { accepted: 0, rejected: 0, error: 'ingest key requires owner role' }
    try {
      const res = await fetch(`${this.cfg.url}/api/telemetry/batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-nexus-ingest-key': key },
        body: JSON.stringify(batch),
      })
      if (!res.ok) return { accepted: 0, rejected: 0, error: `HTTP ${res.status}` }
      return (await res.json()) as { accepted: number; rejected: number }
    } catch (e) {
      return { accepted: 0, rejected: 0, error: String(e) }
    }
  }
}
