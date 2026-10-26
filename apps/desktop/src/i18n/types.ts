export type Language = 'en' | 'ru'

export interface TranslationDictionary {
  nav: {
    dashboard: string
    command: string
    projects: string
    knowledge: string
    liveops: string
    brain: string
    uigen: string
    video: string
    brain2: string
    team: string
    integrations: string
    settings: string
    workspaceGroup: string
    buildGroup: string
    createGroup: string
    prefGroup: string
  }
  header: {
    workspace: string
    searchPlaceholder: string
    searchShortcut: string
    themeToggle: string
    langToggle: string
  }
  sidebar: {
    localWorkspace: string
    personalWorkspace: string
    teamConnected: string
    studioConnected: string
    studioError: string
    studioNotConnected: string
    collapse: string
  }
  onboarding: {
    welcomeTitle: string
    welcomeSubtitle: string
    step1Title: string
    step1Desc: string
    step1HostBtn: string
    step1ConnectBtn: string
    step1HubUrlPlaceholder: string
    step2Title: string
    step2Desc: string
    step2PickBtn: string
    step2Selected: string
    step3Title: string
    step3Desc: string
    step3StudioStatus: string
    step3AgentsStatus: string
    step3Checking: string
    backBtn: string
    nextBtn: string
    finishBtn: string
    skipBtn: string
  }
  updater: {
    available: string
    downloading: string
    downloaded: string
    downloadBtn: string
    restartBtn: string
    upToDate: string
    error: string
  }
  common: {
    save: string
    cancel: string
    delete: string
    apply: string
    retry: string
    loading: string
    error: string
    success: string
  }
}
