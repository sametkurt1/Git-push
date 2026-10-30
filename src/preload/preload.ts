import { contextBridge, ipcRenderer } from 'electron'
import type {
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
  FormattedGitError,
  IpcErrorShape,
  ElectronAPI,
} from '../shared/types'

export type {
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
  FormattedGitError,
  IpcErrorShape,
  ElectronAPI,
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
  getStorageStatus: () => invoke('app:get-storage-status'),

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
