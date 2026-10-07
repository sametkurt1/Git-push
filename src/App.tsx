import React, { useState, useEffect, useMemo } from 'react'
import {
  FolderOpen,
  Plus,
  RefreshCw,
  AlertTriangle,
  FolderSearch,
  Sparkles,
  GitFork,
  CheckCircle2,
} from 'lucide-react'
import {
  Project,
  GitHubUser,
  AppSettings,
  GitInstallInfo,
  ActivityLog,
  PushStepProgress,
} from '../electron/types'
import { Header } from './components/Header'
import { StatsBar, FilterType } from './components/StatsBar'
import { ProjectCard } from './components/ProjectCard'
import { CommitModal } from './components/CommitModal'
import { CreateRepoModal } from './components/CreateRepoModal'
import { ConnectRepoModal } from './components/ConnectRepoModal'
import { PushAllModal } from './components/PushAllModal'
import { ActivityHistoryModal } from './components/ActivityHistoryModal'
import { SettingsModal } from './components/SettingsModal'
import { NoGitModal } from './components/NoGitModal'
import { CreateReleaseModal } from './components/CreateReleaseModal'

export default function App() {
  const [projects, setProjects] = useState<Project[]>([])
  const [currentUser, setCurrentUser] = useState<GitHubUser | null>(null)
  const [currentDir, setCurrentDir] = useState<string>('')
  const [gitInfo, setGitInfo] = useState<GitInstallInfo | null>(null)
  const [settings, setSettings] = useState<AppSettings>({
    gitPath: 'git',
    githubToken: '',
    lastScannedDir: '',
    savedDirectories: [],
    customProjects: [],
    autoScanOnStartup: true,
    autoCheckIntervalMinutes: 5,
    openBrowserAfterPush: false,
    defaultCommitPrefix: 'Update',
    defaultVisibility: 'private',
  })

  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false)
  const [searchTerm, setSearchTerm] = useState<string>('')
  const [activeFilter, setActiveFilter] = useState<FilterType>('all')
  const [historyLogs, setHistoryLogs] = useState<ActivityLog[]>([])

  // Active Modals
  const [activeCommitProject, setActiveCommitProject] = useState<Project | null>(null)
  const [activeCreateProject, setActiveCreateProject] = useState<Project | null>(null)
  const [activeConnectProject, setActiveConnectProject] = useState<Project | null>(null)
  const [activeReleaseProject, setActiveReleaseProject] = useState<Project | null>(null)
  const [isPushAllOpen, setIsPushAllOpen] = useState<boolean>(false)
  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false)
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false)
  const [isNoGitOpen, setIsNoGitOpen] = useState<boolean>(false)

  // Real-time Push Progress
  const [progressMap, setProgressMap] = useState<Record<string, PushStepProgress>>({})

  // App Initialization
  useEffect(() => {
    async function init() {
      setIsLoading(true)
      try {
        // 1. Check Git Installation
        const git = await window.electronAPI.checkGitInstalled()
        setGitInfo(git)
        if (!git.installed) {
          setIsNoGitOpen(true)
        }

        // 2. Load Settings & History
        const savedSettings = await window.electronAPI.getSettings()
        setSettings(savedSettings)

        const logs = await window.electronAPI.getHistory()
        setHistoryLogs(logs)

        // 3. Verify GitHub Token if present
        if (savedSettings.githubToken) {
          const authRes = await window.electronAPI.verifyToken(savedSettings.githubToken)
          if (authRes.success && authRes.user) {
            setCurrentUser(authRes.user)
          }
        }

        // 4. Auto-scan last directory if available
        if (savedSettings.autoScanOnStartup && savedSettings.lastScannedDir) {
          setCurrentDir(savedSettings.lastScannedDir)
          const scanned = await window.electronAPI.scanDirectory(savedSettings.lastScannedDir)
          setProjects(scanned)
        }
      } catch (err) {
        console.error('Initialization error:', err)
      } finally {
        setIsLoading(false)
      }
    }

    init()

    // Subscribe to IPC push progress events
    const unsubscribeProgress = window.electronAPI.onPushProgress((data) => {
      setProgressMap((prev) => ({
        ...prev,
        [data.projectPath]: data,
      }))
    })

    return () => {
      unsubscribeProgress()
    }
  }, [])

  // Auto-scan interval (polite background scan as per #30: "sürekli Git komutu çalıştırıp sistemi yorma")
  useEffect(() => {
    if (!currentDir) return

    const intervalMinutes = Math.max(settings.autoCheckIntervalMinutes || 5, 2)
    const intervalId = setInterval(async () => {
      // Quiet background refresh without full page loading spinner
      try {
        const updated = await window.electronAPI.scanDirectory(currentDir)
        setProjects(updated)
      } catch (e) {
        console.error('Background refresh failed:', e)
      }
    }, intervalMinutes * 60 * 1000)

    return () => clearInterval(intervalId)
  }, [currentDir, settings.autoCheckIntervalMinutes])

  // Select directory via native folder dialog
  const handleSelectDirectory = async () => {
    const selected = await window.electronAPI.selectDirectory()
    if (!selected) return

    setIsRefreshing(true)
    try {
      setCurrentDir(selected)
      await window.electronAPI.saveSettings({ lastScannedDir: selected })
      const scanned = await window.electronAPI.scanDirectory(selected)
      setProjects(scanned)
    } finally {
      setIsRefreshing(false)
    }
  }

  // Add single project via folder dialog
  const handleAddSingleProject = async () => {
    const selected = await window.electronAPI.selectDirectory()
    if (!selected) return

    setIsRefreshing(true)
    try {
      const singleProj = await window.electronAPI.scanSingleProject(selected)
      setProjects((prev) => {
        const filtered = prev.filter((p) => p.path !== singleProj.path)
        return [singleProj, ...filtered]
      })
    } finally {
      setIsRefreshing(false)
    }
  }

  // Refresh current directory
  const handleRefresh = async () => {
    if (!currentDir) {
      handleSelectDirectory()
      return
    }

    setIsRefreshing(true)
    try {
      const scanned = await window.electronAPI.scanDirectory(currentDir)
      setProjects(scanned)
      const logs = await window.electronAPI.getHistory()
      setHistoryLogs(logs)
    } finally {
      setIsRefreshing(false)
    }
  }

  // Refresh a single project
  const handleRefreshSingleProject = async (project: Project) => {
    try {
      const refreshed = await window.electronAPI.scanSingleProject(project.path)
      setProjects((prev) => prev.map((p) => (p.path === refreshed.path ? refreshed : p)))
      if (activeCommitProject?.path === project.path) {
        setActiveCommitProject(refreshed)
      }
    } catch (e) {
      console.error('Refresh single project error:', e)
    }
  }

  // Push project
  const handlePush = async (projectPath: string, commitMessage: string) => {
    const res = await window.electronAPI.pushProject(projectPath, commitMessage)
    // Refresh project status
    const targetProject = projects.find((p) => p.path === projectPath)
    if (targetProject) {
      await handleRefreshSingleProject(targetProject)
    }
    const logs = await window.electronAPI.getHistory()
    setHistoryLogs(logs)
    return res
  }

  // Create repository and push
  const handleCreateAndPush = async (options: {
    projectPath: string
    repoName: string
    description: string
    isPrivate: boolean
    createGitIgnore: boolean
    techStack: Project['techStack']
  }) => {
    const res = await window.electronAPI.initAndCreateRepo(options)
    const targetProject = projects.find((p) => p.path === options.projectPath)
    if (targetProject) {
      await handleRefreshSingleProject(targetProject)
    }
    const logs = await window.electronAPI.getHistory()
    setHistoryLogs(logs)
    return res
  }

  // Connect remote
  const handleConnectRemote = async (projectPath: string, remoteUrl: string) => {
    const res = await window.electronAPI.connectRemote(projectPath, remoteUrl)
    const targetProject = projects.find((p) => p.path === projectPath)
    if (targetProject) {
      await handleRefreshSingleProject(targetProject)
    }
    const logs = await window.electronAPI.getHistory()
    setHistoryLogs(logs)
    return res
  }

  // Create GitHub Release
  const handleCreateRelease = async (options: any) => {
    const res = await window.electronAPI.createRelease(options)
    const logs = await window.electronAPI.getHistory()
    setHistoryLogs(logs)
    return res
  }

  // Add .env to .gitignore
  const handleAddEnvToGitIgnore = async (projectPath: string) => {
    await window.electronAPI.addEnvToGitIgnore(projectPath)
    const targetProject = projects.find((p) => p.path === projectPath)
    if (targetProject) {
      await handleRefreshSingleProject(targetProject)
    }
    return true
  }

  // Create .gitignore
  const handleCreateGitIgnore = async (project: Project) => {
    await window.electronAPI.createGitIgnore(project.path, project.techStack)
    await handleRefreshSingleProject(project)
  }

  // Push all
  const handlePushAll = async (projectsToPush: Project[], commitMessage: string) => {
    for (const proj of projectsToPush) {
      await window.electronAPI.pushProject(proj.path, commitMessage)
      await handleRefreshSingleProject(proj)
    }
    const logs = await window.electronAPI.getHistory()
    setHistoryLogs(logs)
  }

  // Shell open handlers
  const handleOpenTerminal = (project: Project) => {
    window.electronAPI.openTerminal(project.path)
  }

  const handleOpenFolder = (project: Project) => {
    window.electronAPI.openFolder(project.path)
  }

  const handleOpenGitHub = (project: Project) => {
    if (project.githubHtmlUrl) {
      window.electronAPI.openExternal(project.githubHtmlUrl)
    }
  }

  // Filtered & searched project list
  const filteredProjects = useMemo(() => {
    return projects.filter((project) => {
      // 1. Search term match
      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase()
        const matchName = project.name.toLowerCase().includes(term)
        const matchTech = project.techStack.toLowerCase().includes(term)
        const matchPath = project.path.toLowerCase().includes(term)
        const matchRepo = (project.githubRepo || '').toLowerCase().includes(term)
        if (!matchName && !matchTech && !matchPath && !matchRepo) {
          return false
        }
      }

      // 2. Filter tabs match
      switch (activeFilter) {
        case 'clean':
          return (
            project.isGitRepo &&
            project.hasRemote &&
            project.status === 'clean' &&
            project.changesCount === 0 &&
            project.aheadCount === 0
          )
        case 'needs_push':
          return project.isGitRepo && (project.changesCount > 0 || project.aheadCount > 0)
        case 'not_connected':
          return (
            !project.isGitRepo ||
            !project.hasRemote ||
            project.githubMatchStatus === 'not_on_github' ||
            project.githubMatchStatus === 'no_remote'
          )
        case 'has_sensitive':
          return project.sensitiveFilesFound && project.sensitiveFilesFound.length > 0
        default:
          return true
      }
    })
  }, [projects, searchTerm, activeFilter])

  const projectsNeedingPush = useMemo(() => {
    return projects.filter((p) => p.isGitRepo && (p.changesCount > 0 || p.aheadCount > 0))
  }, [projects])

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#0b0f17] text-slate-100 select-none">
      {/* Header */}
      <Header
        user={currentUser}
        searchTerm={searchTerm}
        onSearchChange={setSearchTerm}
        onSelectDirectory={handleSelectDirectory}
        onAddSingleProject={handleAddSingleProject}
        onRefresh={handleRefresh}
        isRefreshing={isRefreshing}
        onOpenHistory={() => setIsHistoryOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenAuth={() => setIsSettingsOpen(true)}
        currentPath={currentDir}
      />

      {/* Global Status Bar */}
      {projects.length > 0 && (
        <StatsBar
          projects={projects}
          activeFilter={activeFilter}
          onFilterChange={setActiveFilter}
          onPushAllClick={() => setIsPushAllOpen(true)}
        />
      )}

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-3">
            <RefreshCw className="w-8 h-8 animate-spin text-indigo-400" />
            <p className="text-sm font-medium">Projeler taranıyor ve Git durumları kontrol ediliyor...</p>
          </div>
        ) : projects.length === 0 ? (
          /* Empty State */
          <div className="h-full min-h-[400px] flex flex-col items-center justify-center text-center p-8 max-w-lg mx-auto">
            <div className="w-16 h-16 rounded-3xl bg-indigo-600/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 mb-5 shadow-inner">
              <FolderSearch className="w-8 h-8" />
            </div>
            <h2 className="text-lg font-bold text-white mb-2">Başlamak için Bir Klasör Seçin</h2>
            <p className="text-xs text-slate-400 leading-relaxed mb-6">
              AI / vibe coding ile geliştirdiğiniz projelerin bulunduğu ana klasörü (örn.{' '}
              <code className="text-indigo-300 font-mono">C:\Projects</code>) seçin. Klasördeki tüm alt projeler otomatik olarak taranacak ve Git durumları belirlenecektir.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <button
                onClick={handleSelectDirectory}
                className="flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white font-bold text-xs shadow-xl shadow-indigo-600/30 transition-all active:scale-[0.98]"
              >
                <FolderOpen className="w-4 h-4" />
                <span>KLASÖR SEÇ</span>
              </button>
              <button
                onClick={handleAddSingleProject}
                className="flex items-center gap-2 px-4 py-3 rounded-xl bg-[#131b2e] hover:bg-[#1a243d] border border-white/[0.08] text-slate-300 hover:text-white font-semibold text-xs transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Tek Proje Ekle</span>
              </button>
            </div>
          </div>
        ) : filteredProjects.length === 0 ? (
          /* Search / Filter Empty */
          <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-slate-400 text-xs">
            <AlertTriangle className="w-8 h-8 text-amber-400/60 mb-2" />
            <p className="font-semibold text-slate-300">Aramanıza veya filtreye uygun proje bulunamadı</p>
            <button
              onClick={() => {
                setSearchTerm('')
                setActiveFilter('all')
              }}
              className="mt-3 text-indigo-400 hover:underline"
            >
              Filtreleri Temizle
            </button>
          </div>
        ) : (
          /* Projects Grid */
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.path}
                project={project}
                onPushClick={(p) => setActiveCommitProject(p)}
                onViewChangesClick={(p) => setActiveCommitProject(p)}
                onCreateRepoClick={(p) => setActiveCreateProject(p)}
                onConnectRepoClick={(p) => setActiveConnectProject(p)}
                onReleaseClick={(p) => setActiveReleaseProject(p)}
                onAddEnvToGitIgnore={(p) => handleAddEnvToGitIgnore(p.path)}
                onCreateGitIgnore={(p) => handleCreateGitIgnore(p)}
                onRefreshProject={handleRefreshSingleProject}
                onOpenFolder={handleOpenFolder}
                onOpenTerminal={handleOpenTerminal}
                onOpenGitHub={handleOpenGitHub}
                isBusy={isRefreshing}
              />
            ))}
          </div>
        )}
      </main>

      {/* Commit & Push Modal */}
      {activeCommitProject && (
        <CommitModal
          project={activeCommitProject}
          isOpen={!!activeCommitProject}
          onClose={() => setActiveCommitProject(null)}
          onPush={handlePush}
          onAddEnvToGitIgnore={handleAddEnvToGitIgnore}
          progress={progressMap[activeCommitProject.path] || null}
        />
      )}

      {/* Create Repo Modal */}
      {activeCreateProject && (
        <CreateRepoModal
          project={activeCreateProject}
          currentUser={currentUser}
          isOpen={!!activeCreateProject}
          onClose={() => setActiveCreateProject(null)}
          onCreateAndPush={handleCreateAndPush}
          onConnectExisting={handleConnectRemote}
          progress={progressMap[activeCreateProject.path] || null}
        />
      )}

      {/* Connect Remote Modal */}
      {activeConnectProject && (
        <ConnectRepoModal
          project={activeConnectProject}
          currentUser={currentUser}
          isOpen={!!activeConnectProject}
          onClose={() => setActiveConnectProject(null)}
          onConnectRemote={handleConnectRemote}
        />
      )}

      {/* GitHub Release Modal */}
      {activeReleaseProject && (
        <CreateReleaseModal
          project={activeReleaseProject}
          isOpen={!!activeReleaseProject}
          onClose={() => setActiveReleaseProject(null)}
          onCreateRelease={handleCreateRelease}
          onOpenExternal={(url) => window.electronAPI.openExternal(url)}
        />
      )}

      {/* Push All Modal */}
      <PushAllModal
        projectsToPush={projectsNeedingPush}
        isOpen={isPushAllOpen}
        onClose={() => setIsPushAllOpen(false)}
        onConfirmPushAll={handlePushAll}
      />

      {/* History Modal */}
      <ActivityHistoryModal
        logs={historyLogs}
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        onClearHistory={async () => {
          await window.electronAPI.clearHistory()
          setHistoryLogs([])
        }}
      />

      {/* Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        currentUser={currentUser}
        gitInfo={gitInfo}
        onSaveSettings={async (newSet) => {
          const saved = await window.electronAPI.saveSettings(newSet)
          setSettings(saved)
          return saved
        }}
        onVerifyToken={async (token) => {
          const res = await window.electronAPI.verifyToken(token)
          if (res.success && res.user) {
            setCurrentUser(res.user)
            setSettings((prev) => ({ ...prev, githubToken: token }))
          }
          return res
        }}
        onDisconnectGitHub={async () => {
          await window.electronAPI.disconnectGitHub()
          setCurrentUser(null)
          setSettings((prev) => ({ ...prev, githubToken: '' }))
          return true
        }}
        onOpenExternal={(url) => window.electronAPI.openExternal(url)}
      />

      {/* Git Missing Modal */}
      <NoGitModal
        isOpen={isNoGitOpen}
        onRetry={async () => {
          const res = await window.electronAPI.checkGitInstalled()
          setGitInfo(res)
          if (res.installed) {
            setIsNoGitOpen(false)
          }
        }}
        onOpenDownload={() => window.electronAPI.openExternal('https://git-scm.com/download/win')}
      />
    </div>
  )
}
