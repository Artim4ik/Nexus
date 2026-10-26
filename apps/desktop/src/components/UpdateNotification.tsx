import React, { useEffect, useState } from 'react'
import { Download, RefreshCw, X, AlertCircle, CheckCircle2 } from 'lucide-react'
import type { UpdateStatus } from '../../shared/ipc.js'
import { useI18n } from '../i18n/index.js'

export function UpdateNotification() {
  const { t } = useI18n()
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' })
  const [dismissed, setDismissed] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    // Initial fetch
    if (window.nexus?.updater?.getStatus) {
      window.nexus.updater.getStatus().then(setStatus).catch(() => {})
    }

    if (window.nexusEvents?.onUpdateStatus) {
      const unsub = window.nexusEvents.onUpdateStatus((s: UpdateStatus) => {
        setStatus(s)
        if (s.state === 'available' || s.state === 'downloaded') {
          setDismissed(false)
        }
      })
      return unsub
    }
    return undefined
  }, [])

  if (dismissed || status.state === 'idle' || status.state === 'not-available') {
    return null
  }

  const handleDownload = async () => {
    setBusy(true)
    try {
      await window.nexus.updater.download()
    } finally {
      setBusy(false)
    }
  }

  const handleInstall = async () => {
    await window.nexus.updater.install()
  }

  return (
    <div style={{
      position: 'fixed',
      bottom: '16px',
      right: '16px',
      zIndex: 9999,
      maxWidth: '380px',
      backgroundColor: 'var(--color-surface, #1e222d)',
      border: '1px solid var(--color-border, #2d3343)',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
      borderRadius: '8px',
      padding: '12px 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      color: 'var(--color-text, #f0f3f8)',
      fontSize: '13px',
      animation: 'slideUp 0.2s ease-out',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600 }}>
          {status.state === 'downloaded' ? (
            <CheckCircle2 size={16} color="var(--color-ok, #10b981)" />
          ) : status.state === 'error' ? (
            <AlertCircle size={16} color="var(--color-bad, #ef4444)" />
          ) : (
            <Download size={16} color="var(--color-accent, #00f0ff)" />
          )}
          <span>
            {status.state === 'available' && `${t.updater.available} (${status.version})`}
            {status.state === 'downloading' && `${t.updater.downloading} ${status.progressPercent ?? 0}%`}
            {status.state === 'downloaded' && t.updater.downloaded}
            {status.state === 'error' && (status.error ?? t.updater.error)}
          </span>
        </div>
        <button
          onClick={() => setDismissed(true)}
          style={{ background: 'none', border: 'none', color: '#8892b0', cursor: 'pointer', padding: '2px' }}
          title={t.common.cancel}
        >
          <X size={14} />
        </button>
      </div>

      {status.state === 'downloading' && (
        <div style={{ width: '100%', height: '4px', backgroundColor: '#2d3343', borderRadius: '2px', overflow: 'hidden' }}>
          <div style={{
            width: `${status.progressPercent ?? 0}%`,
            height: '100%',
            backgroundColor: 'var(--color-accent, #00f0ff)',
            transition: 'width 0.2s ease',
          }} />
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
        {status.state === 'available' && (
          <button
            onClick={handleDownload}
            disabled={busy}
            style={{
              padding: '6px 12px',
              backgroundColor: 'var(--color-accent, #00f0ff)',
              color: '#0a0d14',
              border: 'none',
              borderRadius: '4px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Download size={14} />
            <span>{t.updater.downloadBtn}</span>
          </button>
        )}

        {status.state === 'downloaded' && (
          <button
            onClick={handleInstall}
            style={{
              padding: '6px 12px',
              backgroundColor: 'var(--color-ok, #10b981)',
              color: '#ffffff',
              border: 'none',
              borderRadius: '4px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <RefreshCw size={14} />
            <span>{t.updater.restartBtn}</span>
          </button>
        )}
      </div>
    </div>
  )
}
