export interface ChangedFile {
  path: string
  status: 'M' | 'A' | 'D' | 'R' | '??' | 'C' | 'U'
  staged: boolean
  isSensitive: boolean
}

export interface LastCommit {
  hash: string
  message: string
  author: string
  relativeTime: string
  date: string
}

export type TechStack =
  | 'Node.js'
  | 'Python'
  | '.NET'
  | 'Go'
  | 'Rust'
  | 'Java'
  | 'PHP'
  | 'Ruby'
  | 'Flutter'
  | 'Dart'
  | 'Web'
  | 'General'

export type ProjectStatus =
  | 'clean'
  | 'has_changes'
  | 'ahead'
  | 'behind'
  | 'diverged'
  | 'no_remote'
  | 'not_on_github'
  | 'not_git'
  | 'error'

export type GitHubMatchStatus =
  | 'matched'
  | 'not_on_github'
  | 'different_remote'
  | 'no_remote'
  | 'not_git'
  | 'unknown'
  | 'unverified'

export interface Project {
  path: string
  name: string
  isGitRepo: boolean
  techStack: TechStack
  gitBranch: string | null
  remoteUrl: string | null
  hasRemote: boolean
  githubOwner: string | null
  githubRepo: string | null
  githubExists: boolean | null
  githubHtmlUrl: string | null
  githubMatchStatus: GitHubMatchStatus
  mismatchDetails?: {
    localRemote: string
    suggestedRepo: string
  }
  changesCount: number
  aheadCount: number
  behindCount: number
  /** Yerel branch'in upstream (tracking) dalı var mı? */
  hasUpstream: boolean
  status: ProjectStatus
  changedFiles: ChangedFile[]
  lastCommit: LastCommit | null
  sensitiveFilesFound: string[]
  hasGitIgnore: boolean
  /** 100 MB üzeri dosyalar (GitHub'ın reddettiği boyut) */
  oversizedFiles?: { path: string; size: number }[]
  /** Uzak repo GitHub'da oluşturulmuş ama henüz hiç commit yok (boş) */
  isRemoteEmpty?: boolean
  /** Tarama sırasında oluşan hata (erişim izni vb.) */
  error?: string
  updatedAt: number
}

export interface GitHubUser {
  login: string
  name: string
  email?: string
  avatarUrl: string
  htmlUrl: string
  publicRepos: number
  totalPrivateRepos: number
}

export interface PushStepProgress {
  step: 'validating' | 'git_add' | 'git_commit' | 'git_push' | 'completed' | 'error'
  message: string
  percent: number
  rawOutput?: string
}

export interface PullStepProgress {
  step: 'validating' | 'git_fetch' | 'git_pull' | 'completed' | 'error'
  message: string
  percent: number
  rawOutput?: string
}

export interface CloneStepProgress {
  step: 'validating' | 'git_clone' | 'completed' | 'error'
  message: string
  percent: number
  rawOutput?: string
}

export interface RemoteGitHubRepo {
  id: number
  name: string
  fullName: string
  owner: string
  avatarUrl: string
  description: string | null
  htmlUrl: string
  cloneUrl: string
  sshUrl: string
  isPrivate: boolean
  isFork: boolean
  language: string | null
  stars: number
  updatedAt: string
  pushedAt: string
  defaultBranch: string
  size: number
}

export interface IncomingCommit {
  hash: string
  message: string
  author: string
  relativeTime: string
  date: string
}

export interface ActivityLog {
  id: string
  timestamp: number
  projectPath: string
  projectName: string
  action: 'push' | 'pull' | 'clone' | 'create_repo' | 'init_git' | 'connect_remote' | 'gitignore_created' | 'env_protected' | 'release'
  status: 'success' | 'failed'
  details: string
}
export type ReleaseType = 'stable' | 'prerelease' | 'draft'

export interface CreateReleaseOptions {
  projectPath?: string
  owner: string
  repo: string
  tagName: string
  targetCommitish?: string
  name: string
  body?: string
  releaseType: ReleaseType
  generateReleaseNotes?: boolean
}

export interface GitHubRelease {
  id: number
  tagName: string
  name: string
  body: string
  draft: boolean
  prerelease: boolean
  htmlUrl: string
  createdAt: string
  publishedAt: string
}

export interface AppSettings {
  gitPath: string
  githubToken: string
  lastScannedDir: string
  customProjects: string[]
  autoScanOnStartup: boolean
  autoCheckIntervalMinutes: number
  openBrowserAfterPush: boolean
  defaultCommitPrefix: string
  defaultVisibility: 'private' | 'public'
  /** GitHub OAuth App Client ID (tarayıcıyla giriş / Device Flow için) */
  oauthClientId: string
  /** Windows Credential Manager'ın UI açıp bekletmesini engelle */
  disableWindowsCredentialManager: boolean
}

export interface GitInstallInfo {
  installed: boolean
  version: string
  path: string
  error?: string
  /** Taranan klasörlerde "dubious ownership" hatası alındı mı? */
  hasOwnershipWarning?: boolean
}

export interface FormattedGitError {
  title: string
  message: string
  suggestions: string[]
  rawStderr: string
}

export interface IpcErrorShape {
  __ipcError: true
  message: string
  code?: number | string
}

export interface ElectronAPI {
  checkGitInstalled: () => Promise<GitInstallInfo>
  selectDirectory: () => Promise<string | null>
  /** refreshRemote=false ile uzak referanslar yenilenmez (hızlı, lokal tarama) */
  scanDirectory: (rootDir: string, refreshRemote?: boolean) => Promise<Project[]>
  scanSingleProject: (projectPath: string, refreshRemote?: boolean) => Promise<Project>
  openTerminal: (targetPath: string) => Promise<boolean>
  openFolder: (targetPath: string) => Promise<boolean>
  openExternal: (url: string) => Promise<boolean>
  addEnvToGitIgnore: (projectPath: string) => Promise<boolean>
  createGitIgnore: (projectPath: string, techStack: TechStack) => Promise<boolean>
  cleanOversizedFiles: (projectPath: string) => Promise<{ success: boolean; message: string }>
  pushProject: (
    projectPath: string,
    commitMessage: string
  ) => Promise<{ success: boolean; error?: FormattedGitError; committed?: boolean }>
  pullProject: (
    projectPath: string
  ) => Promise<{ success: boolean; message?: string; error?: FormattedGitError; rawOutput?: string }>
  getIncomingCommits: (projectPath: string) => Promise<IncomingCommit[]>
  cloneRepo: (
    cloneUrl: string,
    targetDirectory: string
  ) => Promise<{ success: boolean; project?: Project; message?: string; error?: FormattedGitError }>
  listUserRepos: () => Promise<RemoteGitHubRepo[]>
  getDefaultProjectsDir: () => Promise<string>
  getStorageStatus: () => Promise<{
    isFallback: boolean
    dataDir: string
    legacyAppDataDir: string
    tokenDecryptionFailed: boolean
  }>
  initAndCreateRepo: (options: {
    projectPath: string
    repoName: string
    description: string
    isPrivate: boolean
    createGitIgnore: boolean
    techStack: TechStack
    connectIfExists?: boolean
  }) => Promise<{ success: boolean; repoUrl?: string; error?: FormattedGitError; rawMessage?: string }>
  connectRemote: (
    projectPath: string,
    remoteUrl: string,
    pushAfterConnect?: boolean
  ) => Promise<{ success: boolean; error?: FormattedGitError }>
  verifyToken: (token: string) => Promise<{ success: boolean; user?: GitHubUser; error?: string }>
  detectSystemAccount: () => Promise<{ success: boolean; user?: GitHubUser; error?: string }>
  startDeviceFlow: () => Promise<{
    success: boolean
    device_code?: string
    user_code?: string
    verification_uri?: string
    interval?: number
    expires_in?: number
    error?: string
  }>
  pollDeviceFlow: (deviceCode: string) => Promise<{ status: string; user?: GitHubUser; error?: string }>
  disconnectGitHub: () => Promise<boolean>
  checkRepo: (
    owner: string,
    repo: string
  ) => Promise<{ exists: boolean | null; htmlUrl?: string; cloneUrl?: string; isPrivate?: boolean; error?: string }>
  getCurrentUser: () => Promise<GitHubUser | null>
  getSettings: () => Promise<AppSettings>
  saveSettings: (settings: Partial<AppSettings>) => Promise<AppSettings>
  getHistory: () => Promise<ActivityLog[]>
  clearHistory: () => Promise<boolean>
  getProjectsCache: () => Promise<Project[]>
  saveProjectsCache: (projects: Project[]) => Promise<boolean>
  onPushProgress: (callback: (data: PushStepProgress & { projectPath: string }) => void) => () => void
  onPullProgress: (callback: (data: PullStepProgress & { projectPath: string }) => void) => () => void
  onCloneProgress: (callback: (data: CloneStepProgress & { targetDirectory: string }) => void) => () => void
  onUserChanged: (callback: (user: GitHubUser | null) => void) => () => void
  createRelease: (
    options: CreateReleaseOptions
  ) => Promise<{ success: boolean; release?: GitHubRelease; error?: string }>
  listReleases: (owner: string, repo: string) => Promise<GitHubRelease[]>
  getTags: (projectPath: string) => Promise<string[]>
  getRecentCommits: (projectPath: string, count?: number) => Promise<{ hash: string; message: string }[]>
}

