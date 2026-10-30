import { contextBridge, ipcRenderer } from 'electron'
import {
  ActivityLog,
  AppSettings,
  GitHubUser,
  GitInstallInfo,
  Project,
  PushStepProgress,
  PullStepProgress,
  CloneStepProgress,
  IncomingCommit,
  RemoteGitHubRepo,
  TechStack,
  CreateReleaseOptions,
  GitHubRelease,
} from './types'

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

/** IPC katmanından gelen, sarmalayıcının normalize ettiği hata */
function isIpcError(value: unknown): value is IpcErrorShape {
  return !!value && typeof value === 'object' && (value as any).__ipcError === true
}

/**
 * Tüm IPC çağrılarını tek noktadan geçirir:
 * - Main process'teki beklenmeyen hatalar Promise reject olarak sızar (modallar donmasın diye)
 * - Renderer tarafında tek tip hata şekli garanti edilir
 */
async function invoke<T>(channel: string, ...args: any[]): Promise<T> {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (isIpcError(result)) {
    throw new Error(result.message)
  }
  return result as T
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

const api: ElectronAPI = {
  checkGitInstalled: () => invoke('git:check-installed'),
  selectDirectory: () => invoke('dialog:select-directory'),
  scanDirectory: (rootDir: string, refreshRemote?: boolean) =>
    invoke('git:scan-directory', rootDir, refreshRemote),
  scanSingleProject: (projectPath: string, refreshRemote?: boolean) =>
    invoke('git:scan-single-project', projectPath, refreshRemote),

  openTerminal: (targetPath: string) => invoke('shell:open-terminal', targetPath),
  openFolder: (targetPath: string) => invoke('shell:open-folder', targetPath),
  openExternal: (url: string) => invoke('shell:open-external', url),

  addEnvToGitIgnore: (projectPath: string) => invoke('git:add-env-to-gitignore', projectPath),
  createGitIgnore: (projectPath: string, techStack: TechStack) =>
    invoke('git:create-gitignore', projectPath, techStack),
  cleanOversizedFiles: (projectPath: string) => invoke('git:clean-oversized-files', projectPath),

  pushProject: (projectPath: string, commitMessage: string) =>
    invoke('git:push-project', projectPath, commitMessage),
  pullProject: (projectPath: string) => invoke('git:pull-project', projectPath),
  getIncomingCommits: (projectPath: string) => invoke('git:get-incoming-commits', projectPath),
  cloneRepo: (cloneUrl: string, targetDirectory: string) =>
    invoke('git:clone-repo', cloneUrl, targetDirectory),
  listUserRepos: () => invoke('github:list-user-repos'),
  getDefaultProjectsDir: () => invoke('git:get-default-projects-dir'),

  initAndCreateRepo: (options) => invoke('git:init-and-create-repo', options),
  connectRemote: (projectPath: string, remoteUrl: string, pushAfterConnect = true) =>
    invoke('git:connect-remote', projectPath, remoteUrl, pushAfterConnect),

  verifyToken: (token: string) => invoke('github:verify-token', token),
  detectSystemAccount: () => invoke('github:detect-system-account'),
  startDeviceFlow: () => invoke('github:start-device-flow'),
  pollDeviceFlow: (deviceCode: string) => invoke('github:poll-device-flow', deviceCode),
  disconnectGitHub: () => invoke('github:disconnect'),
  checkRepo: (owner: string, repo: string) => invoke('github:check-repo', owner, repo),
  getCurrentUser: () => invoke('github:get-current-user'),

  getSettings: () => invoke('store:get-settings'),
  saveSettings: (settings) => invoke('store:save-settings', settings),
  getHistory: () => invoke('store:get-history'),
  clearHistory: () => invoke('store:clear-history'),
  getProjectsCache: () => invoke('store:get-projects-cache'),
  saveProjectsCache: (projects: Project[]) => invoke('store:save-projects-cache', projects),

  createRelease: (options) => invoke('github:create-release', options),
  listReleases: (owner: string, repo: string) => invoke('github:list-releases', owner, repo),
  getTags: (projectPath: string) => invoke('git:get-tags', projectPath),
  getRecentCommits: (projectPath: string, count = 10) =>
    invoke('git:get-recent-commits', projectPath, count),

  onPushProgress: (callback) => {
    const handler = (_: unknown, data: PushStepProgress & { projectPath: string }) => callback(data)
    ipcRenderer.on('push:progress', handler)
    return () => {
      ipcRenderer.removeListener('push:progress', handler)
    }
  },

  onPullProgress: (callback) => {
    const handler = (_: unknown, data: PullStepProgress & { projectPath: string }) => callback(data)
    ipcRenderer.on('pull:progress', handler)
    return () => {
      ipcRenderer.removeListener('pull:progress', handler)
    }
  },

  onCloneProgress: (callback) => {
    const handler = (_: unknown, data: CloneStepProgress & { targetDirectory: string }) => callback(data)
    ipcRenderer.on('clone:progress', handler)
    return () => {
      ipcRenderer.removeListener('clone:progress', handler)
    }
  },

  onUserChanged: (callback) => {
    const handler = (_: unknown, user: GitHubUser | null) => callback(user)
    ipcRenderer.on('github:user-changed', handler)
    return () => {
      ipcRenderer.removeListener('github:user-changed', handler)
    }
  },
}

contextBridge.exposeInMainWorld('electronAPI', api)
