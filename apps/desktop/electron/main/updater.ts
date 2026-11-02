import { app, BrowserWindow, ipcMain } from 'electron'
import { autoUpdater, type UpdateInfo, type ProgressInfo } from 'electron-updater'
import type { UpdateStatus } from '../../shared/ipc.js'
import { canCheckForReleaseUpdates, RELEASE_CHANNEL_UNCONFIGURED, updaterErrorMessage } from './updater-policy.js'

let mainWindow: BrowserWindow | null = null

let currentStatus: UpdateStatus = {
  state: 'idle',
}

function emitStatus(patch: Partial<UpdateStatus>): void {
  currentStatus = { ...currentStatus, ...patch }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('updater:status', currentStatus)
  }
}

/**
 * Configure and initialize auto-updater with GitHub Releases provider
 */
export function initAutoUpdater(window: BrowserWindow): void {
  mainWindow = window

  // Auto-updater configuration
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false

  autoUpdater.on('checking-for-update', () => {
    emitStatus({ state: 'checking', error: undefined })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    emitStatus({
      state: 'available',
      version: info.version,
      releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
    })
  })

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    emitStatus({
      state: 'not-available',
      version: info.version,
    })
  })

  autoUpdater.on('error', (err: Error) => {
    emitStatus({
      state: 'error',
      error: updaterErrorMessage(err),
    })
  })

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    emitStatus({
      state: 'downloading',
      progressPercent: Math.round(progress.percent),
    })
  })

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    emitStatus({
      state: 'downloaded',
      version: info.version,
      progressPercent: 100,
    })
  })

  // Wire IPC handlers
  ipcMain.handle('updater:check', async () => {
    return checkForUpdates()
  })

  ipcMain.handle('updater:download', async () => {
    return downloadUpdate()
  })

  ipcMain.handle('updater:install', async () => {
    quitAndInstall()
  })

  ipcMain.handle('updater:getStatus', async () => {
    return currentStatus
  })

  // Check for updates shortly after app launches if packaged
  if (canCheckForReleaseUpdates(Boolean(app?.isPackaged), process.env['NEXUS_ENABLE_RELEASE_UPDATES'])) {
    setTimeout(() => {
      void checkForUpdates()
    }, 5000)
  }
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!canCheckForReleaseUpdates(Boolean(app?.isPackaged), process.env['NEXUS_ENABLE_RELEASE_UPDATES'])) {
    emitStatus({
      state: 'not-available',
      version: app?.getVersion ? app.getVersion() : '0.1.0',
      error: RELEASE_CHANNEL_UNCONFIGURED,
    })
    return currentStatus
  }

  try {
    emitStatus({ state: 'checking', error: undefined })
    await autoUpdater.checkForUpdates()
  } catch (err: unknown) {
    emitStatus({
      state: 'error',
      error: updaterErrorMessage(err),
    })
  }

  return currentStatus
}

export async function downloadUpdate(): Promise<{ ok: boolean; error?: string }> {
  if (!canCheckForReleaseUpdates(Boolean(app?.isPackaged), process.env['NEXUS_ENABLE_RELEASE_UPDATES'])) {
    return { ok: false, error: RELEASE_CHANNEL_UNCONFIGURED }
  }
  try {
    emitStatus({ state: 'downloading', progressPercent: 0 })
    await autoUpdater.downloadUpdate()
    return { ok: true }
  } catch (err: unknown) {
    const error = updaterErrorMessage(err)
    emitStatus({ state: 'error', error })
    return { ok: false, error }
  }
}

export function quitAndInstall(): void {
  if (currentStatus.state === 'downloaded') {
    autoUpdater.quitAndInstall(false, true)
  }
}

export function getUpdateStatus(): UpdateStatus {
  return currentStatus
}
