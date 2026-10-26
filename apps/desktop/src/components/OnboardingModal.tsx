import React, { useState, useEffect } from 'react'
import {
  Sparkles, Network, FolderOpen, Bot, CheckCircle2, AlertCircle,
  ArrowRight, ArrowLeft, RefreshCw, X, Play, Users, FolderSync,
} from 'lucide-react'
import { useI18n } from '../i18n/index.js'
import type { AgentDiscoverInfo, StudioConnection } from '@nexus/shared'

interface OnboardingModalProps {
  isOpen: boolean
  onClose: () => void
  onFinish: () => void
}

export function OnboardingModal({ isOpen, onClose, onFinish }: OnboardingModalProps) {
  const { t } = useI18n()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [hubMode, setHubMode] = useState<'host' | 'client'>('host')
  const [hostStatus, setHostStatus] = useState<{ running: boolean; restUrl?: string; tailscaleIp?: string | null; lanIp?: string } | null>(null)
  const [remoteHubUrl, setRemoteHubUrl] = useState('')
  const [hubBusy, setHubBusy] = useState(false)
  const [hubConnected, setHubConnected] = useState(false)

  // Step 2: Game folder
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null)
  const [folderBusy, setFolderBusy] = useState(false)

  // Step 3: Studio & Agents
  const [studioStatus, setStudioStatus] = useState<StudioConnection | null>(null)
  const [agents, setAgents] = useState<AgentDiscoverInfo[]>([])
  const [checksBusy, setChecksBusy] = useState(false)

  // Poll status on step 3
  const runChecks = async () => {
    setChecksBusy(true)
    try {
      const [sStatus, discovered] = await Promise.all([
        window.nexus.studio.getStatus().catch(() => ({ state: 'disconnected', tools: [] } as StudioConnection)),
        window.nexus.agents.discover().catch(() => [] as AgentDiscoverInfo[]),
      ])
      setStudioStatus(sStatus)
      setAgents(discovered)
    } finally {
      setChecksBusy(false)
    }
  }

  useEffect(() => {
    if (isOpen && step === 3) {
      void runChecks()
    }
  }, [isOpen, step])

  if (!isOpen) return null

  const handleStartHost = async () => {
    setHubBusy(true)
    try {
      const res = await window.nexus.sync.hostHubStart()
      setHostStatus(res)
      if (res.running) {
        setHubConnected(true)
      }
    } finally {
      setHubBusy(false)
    }
  }

  const handleConnectRemote = async () => {
    if (!remoteHubUrl.trim()) return
    setHubBusy(true)
    try {
      const check = await window.nexus.sync.hostHubCheck(remoteHubUrl.trim())
      if (check.ok) {
        const collabUrl = remoteHubUrl.trim().replace(/^http/, 'ws').replace(/:8787/, ':8788')
        await window.nexus.hub.configure({ url: remoteHubUrl.trim(), collabUrl })
        setHubConnected(true)
      } else {
        alert(check.error ?? 'Failed to connect to Hub')
      }
    } catch (err: any) {
      alert(err?.message ?? 'Connection error')
    } finally {
      setHubBusy(false)
    }
  }

  const handlePickFolder = async () => {
    setFolderBusy(true)
    try {
      const dir = await window.nexus.pickDirectory()
      if (dir) {
        setSelectedFolder(dir)
        const name = dir.split(/[\\/]/).pop() || 'RobloxGame'
        await window.nexus.projects.create(name, dir).catch(() => {})
        // Also register in connected folders
        await window.nexus.knowledge.addFolder(dir, { syncPolicy: 'shared-knowledge' }).catch(() => {})
      }
    } finally {
      setFolderBusy(false)
    }
  }

  const handleComplete = () => {
    localStorage.setItem('nexus.onboarding_done', 'true')
    onFinish()
  }

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(5, 7, 12, 0.75)',
      backdropFilter: 'blur(6px)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 10000,
    }}>
      <div style={{
        width: '640px',
        maxWidth: '92vw',
        backgroundColor: 'var(--color-bg, #0d111a)',
        border: '1px solid var(--color-border, #1f2738)',
        borderRadius: '12px',
        boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}>
        {/* Header */}
        <div style={{
          padding: '20px 24px',
          borderBottom: '1px solid var(--color-border, #1f2738)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: '32px',
              height: '32px',
              borderRadius: '8px',
              backgroundColor: 'rgba(0, 240, 255, 0.1)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--color-accent, #00f0ff)',
            }}>
              <Sparkles size={18} />
            </div>
            <div>
              <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: 'var(--color-text, #f0f3f8)' }}>
                {t.onboarding.welcomeTitle}
              </h2>
              <span style={{ fontSize: '12px', color: '#8892b0' }}>
                {step === 1 && t.onboarding.step1Title}
                {step === 2 && t.onboarding.step2Title}
                {step === 3 && t.onboarding.step3Title}
              </span>
            </div>
          </div>
          <button
            onClick={handleComplete}
            style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', padding: '4px' }}
            title={t.onboarding.skipBtn}
          >
            <X size={18} />
          </button>
        </div>

        {/* Stepper Progress */}
        <div style={{ display: 'flex', height: '4px', backgroundColor: '#161d2b' }}>
          <div style={{ flex: 1, backgroundColor: step >= 1 ? 'var(--color-accent, #00f0ff)' : 'transparent', transition: 'background-color 0.2s' }} />
          <div style={{ flex: 1, backgroundColor: step >= 2 ? 'var(--color-accent, #00f0ff)' : 'transparent', transition: 'background-color 0.2s' }} />
          <div style={{ flex: 1, backgroundColor: step >= 3 ? 'var(--color-accent, #00f0ff)' : 'transparent', transition: 'background-color 0.2s' }} />
        </div>

        {/* Step Body */}
        <div style={{ padding: '24px', minHeight: '260px' }}>
          {step === 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', lineHeight: 1.5 }}>
                {t.onboarding.step1Desc}
              </p>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  onClick={() => setHubMode('host')}
                  style={{
                    flex: 1,
                    padding: '10px',
                    borderRadius: '8px',
                    border: `1px solid ${hubMode === 'host' ? 'var(--color-accent, #00f0ff)' : '#1f2738'}`,
                    backgroundColor: hubMode === 'host' ? 'rgba(0, 240, 255, 0.08)' : '#111724',
                    color: '#f0f3f8',
                    cursor: 'pointer',
                    fontWeight: 600,
                    fontSize: '13px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                  }}
                >
                  <Network size={16} />
                  <span>Host Multiplayer Hub</span>
                </button>
                <button
                  onClick={() => setHubMode('client')}
                  style={{
                    flex: 1,
                    padding: '10px',
                    borderRadius: '8px',
                    border: `1px solid ${hubMode === 'client' ? 'var(--color-accent, #00f0ff)' : '#1f2738'}`,
                    backgroundColor: hubMode === 'client' ? 'rgba(0, 240, 255, 0.08)' : '#111724',
                    color: '#f0f3f8',
                    cursor: 'pointer',
                    fontWeight: 600,
                    fontSize: '13px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                  }}
                >
                  <Users size={16} />
                  <span>Connect to Teammate</span>
                </button>
              </div>

              {hubMode === 'host' ? (
                <div style={{ padding: '16px', backgroundColor: '#111724', borderRadius: '8px', border: '1px solid #1f2738' }}>
                  <button
                    onClick={handleStartHost}
                    disabled={hubBusy}
                    style={{
                      padding: '8px 16px',
                      backgroundColor: 'var(--color-accent, #00f0ff)',
                      color: '#0a0d14',
                      border: 'none',
                      borderRadius: '6px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                    }}
                  >
                    <Play size={14} />
                    <span>{hostStatus?.running ? 'Host Hub Running' : t.onboarding.step1HostBtn}</span>
                  </button>

                  {hostStatus?.running && (
                    <div style={{ marginTop: '12px', fontSize: '12px', color: '#10b981', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <CheckCircle2 size={14} />
                      <span>Host Hub active at {hostStatus.tailscaleIp ? `http://${hostStatus.tailscaleIp}:8787 (Tailscale)` : hostStatus.restUrl}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ padding: '16px', backgroundColor: '#111724', borderRadius: '8px', border: '1px solid #1f2738', display: 'flex', gap: '10px' }}>
                  <input
                    type="text"
                    value={remoteHubUrl}
                    onChange={(e) => setRemoteHubUrl(e.target.value)}
                    placeholder={t.onboarding.step1HubUrlPlaceholder}
                    style={{
                      flex: 1,
                      backgroundColor: '#0a0d14',
                      border: '1px solid #2d3343',
                      borderRadius: '6px',
                      padding: '8px 12px',
                      color: '#f0f3f8',
                      fontSize: '13px',
                    }}
                  />
                  <button
                    onClick={handleConnectRemote}
                    disabled={hubBusy || !remoteHubUrl.trim()}
                    style={{
                      padding: '8px 16px',
                      backgroundColor: 'var(--color-accent, #00f0ff)',
                      color: '#0a0d14',
                      border: 'none',
                      borderRadius: '6px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {t.onboarding.step1ConnectBtn}
                  </button>
                </div>
              )}
            </div>
          )}

          {step === 2 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', lineHeight: 1.5 }}>
                {t.onboarding.step2Desc}
              </p>

              <div style={{
                border: '2px dashed #2d3343',
                borderRadius: '8px',
                padding: '32px 20px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px',
                textAlign: 'center',
              }}>
                <FolderOpen size={36} color="var(--color-accent, #00f0ff)" />
                <button
                  onClick={handlePickFolder}
                  disabled={folderBusy}
                  style={{
                    padding: '8px 18px',
                    backgroundColor: 'var(--color-accent, #00f0ff)',
                    color: '#0a0d14',
                    border: 'none',
                    borderRadius: '6px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <FolderSync size={16} />
                  <span>{t.onboarding.step2PickBtn}</span>
                </button>
                {selectedFolder ? (
                  <div style={{ fontSize: '13px', color: '#10b981', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <CheckCircle2 size={16} />
                    <span>{t.onboarding.step2Selected} {selectedFolder}</span>
                  </div>
                ) : (
                  <span style={{ fontSize: '12px', color: '#64748b' }}>Select a folder containing your Rojo/Luau game scripts</span>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', lineHeight: 1.5 }}>
                {t.onboarding.step3Desc}
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {/* Studio Check */}
                <div style={{
                  padding: '12px 16px',
                  backgroundColor: '#111724',
                  borderRadius: '8px',
                  border: '1px solid #1f2738',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {studioStatus?.state === 'connected' ? (
                      <CheckCircle2 size={18} color="var(--color-ok, #10b981)" />
                    ) : (
                      <AlertCircle size={18} color="#f59e0b" />
                    )}
                    <div>
                      <strong style={{ fontSize: '13px', color: '#f0f3f8' }}>{t.onboarding.step3StudioStatus}</strong>
                      <div style={{ fontSize: '12px', color: '#8892b0' }}>
                        {studioStatus?.state === 'connected'
                          ? `Connected (${studioStatus.placeName || 'Active Session'})`
                          : 'Studio not detected. Launch Roblox Studio with NEXUS plugin to enable live edits.'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Agents Check */}
                <div style={{
                  padding: '12px 16px',
                  backgroundColor: '#111724',
                  borderRadius: '8px',
                  border: '1px solid #1f2738',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {agents.some((a) => a.installed) ? (
                      <CheckCircle2 size={18} color="var(--color-ok, #10b981)" />
                    ) : (
                      <Bot size={18} color="#f59e0b" />
                    )}
                    <div>
                      <strong style={{ fontSize: '13px', color: '#f0f3f8' }}>{t.onboarding.step3AgentsStatus}</strong>
                      <div style={{ fontSize: '12px', color: '#8892b0' }}>
                        {agents.filter((a) => a.installed).map((a) => a.label).join(', ') || 'No CLI agent installed. Claude Code or Codex CLI can be installed anytime.'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                <button
                  onClick={runChecks}
                  disabled={checksBusy}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--color-accent, #00f0ff)',
                    cursor: 'pointer',
                    fontSize: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: 0,
                  }}
                >
                  <RefreshCw size={12} className={checksBusy ? 'spin' : ''} />
                  <span>Re-check connections</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{
          padding: '16px 24px',
          borderTop: '1px solid var(--color-border, #1f2738)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          backgroundColor: '#0a0d14',
        }}>
          <div>
            {step > 1 ? (
              <button
                onClick={() => setStep((s) => (s - 1) as any)}
                style={{
                  padding: '6px 14px',
                  backgroundColor: 'transparent',
                  border: '1px solid #2d3343',
                  borderRadius: '6px',
                  color: '#94a3b8',
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <ArrowLeft size={14} />
                <span>{t.onboarding.backBtn}</span>
              </button>
            ) : (
              <button
                onClick={handleComplete}
                style={{
                  padding: '6px 14px',
                  backgroundColor: 'transparent',
                  border: 'none',
                  color: '#64748b',
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                {t.onboarding.skipBtn}
              </button>
            )}
          </div>

          <div>
            {step < 3 ? (
              <button
                onClick={() => setStep((s) => (s + 1) as any)}
                style={{
                  padding: '8px 18px',
                  backgroundColor: 'var(--color-accent, #00f0ff)',
                  color: '#0a0d14',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>{t.onboarding.nextBtn}</span>
                <ArrowRight size={14} />
              </button>
            ) : (
              <button
                onClick={handleComplete}
                style={{
                  padding: '8px 20px',
                  backgroundColor: 'var(--color-ok, #10b981)',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span>{t.onboarding.finishBtn}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
