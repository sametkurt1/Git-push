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

export type TechStack = 'Node.js' | 'Python' | '.NET' | 'Go' | 'Rust' | 'Java' | 'PHP' | 'Web' | 'General'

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
  githubMatchStatus: 'matched' | 'not_on_github' | 'different_remote' | 'no_remote' | 'not_git' | 'unknown'
  mismatchDetails?: {
    localRemote: string
    suggestedRepo: string
  }
  changesCount: number
  aheadCount: number
  behindCount: number
  status: 'clean' | 'has_changes' | 'ahead' | 'no_remote' | 'not_on_github' | 'not_git' | 'error'
  changedFiles: ChangedFile[]
  lastCommit: LastCommit | null
  sensitiveFilesFound: string[]
  hasGitIgnore: boolean
  error?: string
  updatedAt: number
}

export interface GitHubUser {
  login: string
  name: string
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

export interface ActivityLog {
  id: string
  timestamp: number
  projectPath: string
  projectName: string
  action: 'push' | 'create_repo' | 'init_git' | 'connect_remote' | 'gitignore_created' | 'env_protected' | 'release'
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
  savedDirectories: string[]
  customProjects: string[]
  autoScanOnStartup: boolean
  autoCheckIntervalMinutes: number
  openBrowserAfterPush: boolean
  defaultCommitPrefix: string
  defaultVisibility: 'private' | 'public'
}

export interface GitInstallInfo {
  installed: boolean
  version: string
  path: string
  error?: string
}

