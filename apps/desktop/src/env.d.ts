import type { NexusApi, NexusEvents } from '../shared/ipc'

declare global {
  interface Window {
    nexus: NexusApi
    nexusEvents: NexusEvents
  }
}

export {}
