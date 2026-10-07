import { contextBridge, ipcRenderer } from 'electron'
import { ActivityLog, AppSettings, ChangedFile, GitInstallInfo, GitHubUser, Project, PushStepProgress, TechStack } from './types'

export interface ElectronAPI {
  checkGitInstalled: () => Promise<GitInstallInfo>
  selectDirectory: () => Promise<string | null>
  scanDirectory: (rootDir: string) => Promise<Project[]>
  scanSingleProject: (projectPath: string) => Promise<Project>
  openTerminal: (targetPath: string) => Promise<boolean>
  openFolder: (targetPath: string) => Promise<string>
  openExternal: (url: string) => Promise<void>
  addEnvToGitIgnore: (projectPath: string) => Promise<boolean>
  createGitIgnore: (projectPath: string, techStack: TechStack) => Promise<boolean>
  pushProject: (
    projectPath: string,
    commitMessage: string
  ) => Promise<{ success: boolean; error?: any }>
  initAndCreateRepo: (options: {
    projectPath: string
    repoName: string
    description: string
    isPrivate: boolean
    createGitIgnore: boolean
    techStack: TechStack
  }) => Promise<{ success: boolean; repoUrl?: string; error?: any; rawMessage?: string }>
  connectRemote: (projectPath: string, remoteUrl: string) => Promise<boolean>
  verifyToken: (token: string) => Promise<{ success: boolean; user?: GitHubUser; error?: string }>
  startDeviceFlow: () => Promise<{ success: boolean; device_code?: string; user_code?: string; verification_uri?: string; interval?: number; error?: string }>
  pollDeviceFlow: (deviceCode: string) => Promise<{ status: string; user?: GitHubUser; error?: string }>
  disconnectGitHub: () => Promise<boolean>
  checkRepo: (owner: string, repo: string) => Promise<{ exists: boolean; htmlUrl?: string; cloneUrl?: string; isPrivate?: boolean; error?: string }>
  getSettings: () => Promise<AppSettings>
  saveSettings: (settings: Partial<AppSettings>) => Promise<AppSettings>
  getHistory: () => Promise<ActivityLog[]>
  clearHistory: () => Promise<boolean>
  onPushProgress: (callback: (data: PushStepProgress & { projectPath: string }) => void) => () => void
  createRelease: (options: import('./types').CreateReleaseOptions) => Promise<{ success: boolean; release?: import('./types').GitHubRelease; error?: string }>
  listReleases: (owner: string, repo: string) => Promise<import('./types').GitHubRelease[]>
  getTags: (projectPath: string) => Promise<string[]>
  getRecentCommits: (projectPath: string, count?: number) => Promise<{ hash: string; message: string }[]>
}

const api: ElectronAPI = {
  checkGitInstalled: () => ipcRenderer.invoke('git:check-installed'),
  selectDirectory: () => ipcRenderer.invoke('dialog:select-directory'),
  scanDirectory: (rootDir: string) => ipcRenderer.invoke('git:scan-directory', rootDir),
  scanSingleProject: (projectPath: string) => ipcRenderer.invoke('git:scan-single-project', projectPath),
  openTerminal: (targetPath: string) => ipcRenderer.invoke('shell:open-terminal', targetPath),
  openFolder: (targetPath: string) => ipcRenderer.invoke('shell:open-folder', targetPath),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),
  addEnvToGitIgnore: (projectPath: string) => ipcRenderer.invoke('git:add-env-to-gitignore', projectPath),
  createGitIgnore: (projectPath: string, techStack: TechStack) => ipcRenderer.invoke('git:create-gitignore', projectPath, techStack),
  pushProject: (projectPath: string, commitMessage: string) => ipcRenderer.invoke('git:push-project', projectPath, commitMessage),
  initAndCreateRepo: (options) => ipcRenderer.invoke('git:init-and-create-repo', options),
  connectRemote: (projectPath: string, remoteUrl: string) => ipcRenderer.invoke('git:connect-remote', projectPath, remoteUrl),
  verifyToken: (token: string) => ipcRenderer.invoke('github:verify-token', token),
  startDeviceFlow: () => ipcRenderer.invoke('github:start-device-flow'),
  pollDeviceFlow: (deviceCode: string) => ipcRenderer.invoke('github:poll-device-flow', deviceCode),
  disconnectGitHub: () => ipcRenderer.invoke('github:disconnect'),
  checkRepo: (owner: string, repo: string) => ipcRenderer.invoke('github:check-repo', owner, repo),
  getSettings: () => ipcRenderer.invoke('store:get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('store:save-settings', settings),
  getHistory: () => ipcRenderer.invoke('store:get-history'),
  clearHistory: () => ipcRenderer.invoke('store:clear-history'),
  createRelease: (options) => ipcRenderer.invoke('github:create-release', options),
  listReleases: (owner, repo) => ipcRenderer.invoke('github:list-releases', owner, repo),
  getTags: (projectPath) => ipcRenderer.invoke('git:get-tags', projectPath),
  getRecentCommits: (projectPath, count = 10) => ipcRenderer.invoke('git:get-recent-commits', projectPath, count),
  onPushProgress: (callback) => {
    const handler = (_: any, data: any) => callback(data)
    ipcRenderer.on('push:progress', handler)
    return () => {
      ipcRenderer.removeListener('push:progress', handler)
    }
  },
}

contextBridge.exposeInMainWorld('electronAPI', api)
