import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { FolderOpen, Plus, RefreshCw, AlertTriangle, FolderSearch, X, CheckCircle2 } from 'lucide-react'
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

const DEFAULT_SETTINGS: AppSettings = {
  gitPath: 'git',
  githubToken: '',
  lastScannedDir: '',
  customProjects: [],
  autoScanOnStartup: true,
  autoCheckIntervalMinutes: 5,
  openBrowserAfterPush: false,
  defaultCommitPrefix: 'Update',
  defaultVisibility: 'private',
  oauthClientId: '',
  disableWindowsCredentialManager: true,
}

interface Toast {
  id: number
  kind: 'success' | 'error' | 'info'
  message: string
}

export default function App() {
  const [projects, setProjects] = useState<Project[]>([])
  const [currentUser, setCurrentUser] = useState<GitHubUser | null>(null)
  const [currentDir, setCurrentDir] = useState<string>('')
  const [gitInfo, setGitInfo] = useState<GitInstallInfo | null>(null)
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)

  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false)
  const [searchTerm, setSearchTerm] = useState<string>('')
  const [activeFilter, setActiveFilter] = useState<FilterType>('all')
  const [historyLogs, setHistoryLogs] = useState<ActivityLog[]>([])
  const [toasts, setToasts] = useState<Toast[]>([])

  // Aktif Modallar
  const [activeCommitProject, setActiveCommitProject] = useState<Project | null>(null)
  const [activeCreateProject, setActiveCreateProject] = useState<Project | null>(null)
  const [activeConnectProject, setActiveConnectProject] = useState<Project | null>(null)
  const [activeReleaseProject, setActiveReleaseProject] = useState<Project | null>(null)
  const [isPushAllOpen, setIsPushAllOpen] = useState<boolean>(false)
  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false)
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false)
  const [isNoGitOpen, setIsNoGitOpen] = useState<boolean>(false)

  // Gerçek Zamanlı Push İlerlemesi
  const [progressMap, setProgressMap] = useState<Record<string, PushStepProgress>>({})

  const toastSeq = useRef(0)
  const mountedRef = useRef(true)

  const showToast = useCallback((kind: Toast['kind'], message: string) => {
    const id = ++toastSeq.current
    setToasts((prev) => [...prev, { id, kind, message }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 6000)
  }, [])

  /** Push bittikten sonra ilerleme kaydını temizle */
  const clearProgress = useCallback((projectPath: string) => {
    setProgressMap((prev) => {
      if (!prev[projectPath]) return prev
      const next = { ...prev }
      delete next[projectPath]
      return next
    })
  }, [])

  /** Tek bir projenin taze verisini al ve listede güncelle (uzak referanslar dahil) */
  const refreshProject = useCallback(
    async (projectPath: string): Promise<Project | null> => {
      try {
        const refreshed = await window.electronAPI.scanSingleProject(projectPath, true)
        setProjects((prev) => prev.map((p) => (p.path === refreshed.path ? refreshed : p)))
        return refreshed
      } catch (e) {
        console.error('Proje yenilenemedi:', e)
        return null
      }
    },
    []
  )

  /** Açık olan tüm modalların gösterdiği proje nesnesini tazele */
  const syncActiveProjects = useCallback((refreshed: Project | null) => {
    if (!refreshed) return
    setActiveCommitProject((prev) => (prev?.path === refreshed.path ? refreshed : prev))
    setActiveCreateProject((prev) => (prev?.path === refreshed.path ? refreshed : prev))
    setActiveConnectProject((prev) => (prev?.path === refreshed.path ? refreshed : prev))
    setActiveReleaseProject((prev) => (prev?.path === refreshed.path ? refreshed : prev))
  }, [])

  const reloadHistory = useCallback(async () => {
    try {
      const logs = await window.electronAPI.getHistory()
      if (mountedRef.current) setHistoryLogs(logs)
    } catch (e) {
      console.error('Geçmiş alınamadı:', e)
    }
  }, [])

  // ---- Uygulama Başlangıcı ----
  useEffect(() => {
    mountedRef.current = true
    let cancelled = false

    async function init() {
      setIsLoading(true)
      try {
        // 1. Ayar ve geçmiş
        const savedSettings = await window.electronAPI.getSettings()
        if (cancelled) return
        setSettings({ ...DEFAULT_SETTINGS, ...savedSettings })

        // 2. Git kurulumu
        const git = await window.electronAPI.checkGitInstalled()
        if (cancelled) return
        setGitInfo(git)
        if (!git.installed) setIsNoGitOpen(true)

        // 3. GitHub token doğrulaması (hata halinde da uygulamayı engellemez)
        if (savedSettings.githubToken) {
          try {
            const user = await window.electronAPI.getCurrentUser()
            if (user) setCurrentUser(user)
          } catch {
            // main process doğrulamayı kendisi yaptı; yoksay
          }
        }

        const logs = await window.electronAPI.getHistory()
        if (cancelled) return
        setHistoryLogs(logs)

        // 4. Son klasörü ve eklenen tekil projeleri tara (refreshRemote=false: açılış hızlı olsun)
        const initialProjects: Project[] = []
        if (savedSettings.autoScanOnStartup && savedSettings.lastScannedDir) {
          setCurrentDir(savedSettings.lastScannedDir)
          try {
            const scanned = await window.electronAPI.scanDirectory(
              savedSettings.lastScannedDir,
              false
            )
            initialProjects.push(...scanned)
          } catch (e) {
            console.error('Başlangıç taraması başarısız:', e)
            showToast('error', 'Son kullanılan klasör taranamadı.')
          }
        }

        if (savedSettings.customProjects && savedSettings.customProjects.length > 0) {
          for (const customPath of savedSettings.customProjects) {
            try {
              const single = await window.electronAPI.scanSingleProject(customPath, false)
              if (single && !initialProjects.some((p) => p.path === single.path)) {
                initialProjects.push(single)
              }
            } catch {
              // Ulaşılamayan özel klasörler sessizce atlanır
            }
          }
        }
        if (!cancelled) setProjects(initialProjects)
      } catch (err) {
        console.error('Başlangıç hatası:', err)
        showToast('error', 'Uygulama başlatılırken bir hata oluştu.')
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    init()

    const unsubscribeProgress = window.electronAPI.onPushProgress((data) => {
      setProgressMap((prev) => ({ ...prev, [data.projectPath]: data }))
    })

    const unsubscribeUser = window.electronAPI.onUserChanged((user) => {
      setCurrentUser(user)
    })

    return () => {
      cancelled = true
      mountedRef.current = false
      unsubscribeProgress()
      unsubscribeUser()
    }
  }, [showToast])

  // ---- Arka plan taraması ----
  useEffect(() => {
    if (!currentDir) return
    const minutes = Math.max(Number(settings.autoCheckIntervalMinutes) || 5, 2)
    const intervalId = setInterval(async () => {
      try {
        const updated = await window.electronAPI.scanDirectory(currentDir, true)
        if (!mountedRef.current) return
        setProjects((prev) => mergeProjects(prev, updated))
        // Açık modal varsa onun projesini de tazele
        setActiveCommitProject((prev) => (prev ? updated.find((p) => p.path === prev.path) || prev : prev))
      } catch (e) {
        console.error('Arka plan taraması başarısız:', e)
      }
    }, minutes * 60 * 1000)

    return () => clearInterval(intervalId)
  }, [currentDir, settings.autoCheckIntervalMinutes])

  // ---- Klasör seçimi ----
  const handleSelectDirectory = useCallback(async () => {
    try {
      const selected = await window.electronAPI.selectDirectory()
      if (!selected) return

      setIsRefreshing(true)
      setCurrentDir(selected)
      const saved = await window.electronAPI.saveSettings({ lastScannedDir: selected })
      setSettings(saved)

      // Kullanıcı bilerek taradı: uzak referansları tazele
      const scanned = await window.electronAPI.scanDirectory(selected, true)
      if (!mountedRef.current) return
      setProjects(scanned)
      if (scanned.length === 0) {
        showToast('info', 'Bu klasörde proje bulunamadı.')
      }
    } catch (err: any) {
      showToast('error', err?.message || 'Klasör taranamadı.')
    } finally {
      if (mountedRef.current) setIsRefreshing(false)
    }
  }, [showToast])

  // ---- Tek proje ekle ----
  const handleAddSingleProject = useCallback(async () => {
    try {
      const selected = await window.electronAPI.selectDirectory()
      if (!selected) return

      setIsRefreshing(true)
      const singleProj = await window.electronAPI.scanSingleProject(selected, true)
      if (!mountedRef.current) return
      setProjects((prev) => [singleProj, ...prev.filter((p) => p.path !== singleProj.path)])

      // Kalıcı olsun ki yenilemede kaybolmasın
      const saved = await window.electronAPI.saveSettings({
        customProjects: [...new Set([...settings.customProjects, selected])],
      })
      setSettings(saved)
      showToast('success', `${singleProj.name} eklendi.`)
    } catch (err: any) {
      showToast('error', err?.message || 'Proje eklenemedi.')
    } finally {
      if (mountedRef.current) setIsRefreshing(false)
    }
  }, [settings.customProjects, showToast])

  // ---- Yenileme ----
  const handleRefresh = useCallback(async () => {
    if (!currentDir) {
      await handleSelectDirectory()
      return
    }

    setIsRefreshing(true)
    try {
      // Manuel yenileme: uzak referansları da tazele
      const scanned = await window.electronAPI.scanDirectory(currentDir, true)
      if (settings.customProjects && settings.customProjects.length > 0) {
        for (const customPath of settings.customProjects) {
          try {
            const single = await window.electronAPI.scanSingleProject(customPath, true)
            if (single && !scanned.some((p) => p.path === single.path)) {
              scanned.push(single)
            }
          } catch {
            // Ulaşılamayan klasörler atlanır
          }
        }
      }
      if (!mountedRef.current) return
      setProjects((prev) => mergeProjects(prev, scanned))
      await reloadHistory()
    } catch (err: any) {
      showToast('error', err?.message || 'Yenileme başarısız.')
    } finally {
      if (mountedRef.current) setIsRefreshing(false)
    }
  }, [currentDir, settings.customProjects, handleSelectDirectory, reloadHistory, showToast])

  const handleRefreshSingleProject = useCallback(
    async (project: Project) => {
      const refreshed = await refreshProject(project.path)
      syncActiveProjects(refreshed)
      return refreshed
    },
    [refreshProject, syncActiveProjects]
  )

  // ---- Push ----
  const handlePush = useCallback(
    async (projectPath: string, commitMessage: string) => {
      try {
        const res = await window.electronAPI.pushProject(projectPath, commitMessage)
        const refreshed = await refreshProject(projectPath)
        syncActiveProjects(refreshed)
        await reloadHistory()

        if (res.success) {
          showToast('success', 'Push başarıyla tamamlandı.')
        } else {
          showToast('error', res.error?.message || 'Push başarısız oldu.')
        }
        return res
      } catch (err: any) {
        showToast('error', err?.message || 'Push sırasında bir hata oluştu.')
        return {
          success: false,
          error: {
            title: 'Push Başarısız',
            message: err?.message || 'Beklenmeyen bir hata oluştu.',
            suggestions: [],
            rawStderr: '',
          },
        }
      } finally {
        clearProgress(projectPath)
      }
    },
    [refreshProject, syncActiveProjects, reloadHistory, showToast, clearProgress]
  )

  // ---- Repo oluştur ----
  const handleCreateAndPush = useCallback(
    async (options: {
      projectPath: string
      repoName: string
      description: string
      isPrivate: boolean
      createGitIgnore: boolean
      techStack: Project['techStack']
      connectIfExists?: boolean
    }) => {
      try {
        const res = await window.electronAPI.initAndCreateRepo(options)
        const refreshed = await refreshProject(options.projectPath)
        syncActiveProjects(refreshed)
        await reloadHistory()
        return res
      } catch (err: any) {
        const message = err?.message || 'Repository oluşturulamadı.'
        showToast('error', message)
        return {
          success: false,
          error: {
            title: 'İşlem Başarısız',
            message,
            suggestions: [],
            rawStderr: '',
          },
        }
      } finally {
        clearProgress(options.projectPath)
      }
    },
    [refreshProject, syncActiveProjects, reloadHistory, showToast, clearProgress]
  )

  // ---- Remote bağla ----
  const handleConnectRemote = useCallback(
    async (projectPath: string, remoteUrl: string, pushAfterConnect?: boolean) => {
      try {
        const res = await window.electronAPI.connectRemote(projectPath, remoteUrl, pushAfterConnect)
        const refreshed = await refreshProject(projectPath)
        syncActiveProjects(refreshed)
        await reloadHistory()

        if (res.success) showToast('success', 'Proje GitHub deposuna bağlandı.')
        else showToast('error', res.error?.message || 'Bağlantı kurulamadı.')

        return res
      } catch (err: any) {
        const message = err?.message || 'Bağlantı kurulamadı.'
        showToast('error', message)
        return {
          success: false,
          error: {
            title: 'Bağlantı Hatası',
            message,
            suggestions: [],
            rawStderr: '',
          },
        }
      } finally {
        clearProgress(projectPath)
      }
    },
    [refreshProject, syncActiveProjects, reloadHistory, showToast, clearProgress]
  )

  // ---- Release ----
  const handleCreateRelease = useCallback(
    async (options: any) => {
      try {
        const res = await window.electronAPI.createRelease(options)
        await reloadHistory()
        if (!res.success) showToast('error', res.error || 'Release oluşturulamadı.')
        return res
      } catch (err: any) {
        const message = err?.message || 'Release oluşturulamadı.'
        showToast('error', message)
        return { success: false, error: message }
      }
    },
    [reloadHistory, showToast]
  )

  // ---- .env koruması ----
  const handleAddEnvToGitIgnore = useCallback(
    async (projectPath: string) => {
      try {
        await window.electronAPI.addEnvToGitIgnore(projectPath)
        const refreshed = await refreshProject(projectPath)
        syncActiveProjects(refreshed)
        showToast('success', 'Hassas dosyalar .gitignore içine eklendi.')
        return true
      } catch (err: any) {
        showToast('error', err?.message || '.gitignore güncellenemedi.')
        return false
      }
    },
    [refreshProject, syncActiveProjects, showToast]
  )

  // ---- .gitignore oluştur ----
  const handleCreateGitIgnore = useCallback(
    async (project: Project) => {
      try {
        await window.electronAPI.createGitIgnore(project.path, project.techStack)
        const refreshed = await refreshProject(project.path)
        syncActiveProjects(refreshed)
        showToast('success', `${project.techStack} .gitignore hazırlandı.`)
      } catch (err: any) {
        showToast('error', err?.message || '.gitignore oluşturulamadı.')
      }
    },
    [refreshProject, syncActiveProjects, showToast]
  )

  // ---- Büyük dosyaları temizle ----
  const handleCleanOversizedFiles = useCallback(
    async (project: Project) => {
      try {
        const res = await window.electronAPI.cleanOversizedFiles(project.path)
        const refreshed = await refreshProject(project.path)
        syncActiveProjects(refreshed)
        showToast('success', res.message || 'Büyük dosyalar Git takibinden temizlendi.')
        return true
      } catch (err: any) {
        showToast('error', err?.message || 'Büyük dosyalar temizlenemedi.')
        return false
      }
    },
    [refreshProject, syncActiveProjects, showToast]
  )

  // ---- Toplu push ----
  const handlePushAll = useCallback(
    async (projectsToPush: Project[], commitMessage: string) => {
      let successCount = 0
      const failures: string[] = []

      for (const proj of projectsToPush) {
        try {
          const res = await window.electronAPI.pushProject(proj.path, commitMessage)
          if (res.success) successCount++
          else failures.push(proj.name)
        } catch {
          failures.push(proj.name)
        }
        const refreshed = await refreshProject(proj.path)
        if (refreshed) syncActiveProjects(refreshed)
        clearProgress(proj.path)
      }

      await reloadHistory()

      if (failures.length === 0) {
        showToast('success', `${successCount} proje başarıyla pushlandı.`)
      } else {
        showToast(
          'error',
          `${successCount} başarılı, ${failures.length} başarısız: ${failures.join(', ')}`
        )
      }

      return { successCount, failures }
    },
    [refreshProject, syncActiveProjects, reloadHistory, showToast, clearProgress]
  )

  // ---- Shell ----
  const handleOpenTerminal = useCallback((project: Project) => {
    window.electronAPI.openTerminal(project.path).catch((e) => showToast('error', e.message))
  }, [showToast])

  const handleOpenFolder = useCallback((project: Project) => {
    window.electronAPI.openFolder(project.path).catch((e) => showToast('error', e.message))
  }, [showToast])

  const handleOpenGitHub = useCallback((project: Project) => {
    if (project.githubHtmlUrl) {
      window.electronAPI.openExternal(project.githubHtmlUrl).catch(() => {})
    }
  }, [])

  // ---- Filtreleme ----
  const filteredProjects = useMemo(() => {
    return projects.filter((project) => {
      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase()
        const matchName = project.name.toLowerCase().includes(term)
        const matchTech = project.techStack.toLowerCase().includes(term)
        const matchPath = project.path.toLowerCase().includes(term)
        const matchRepo = (project.githubRepo || '').toLowerCase().includes(term)
        if (!matchName && !matchTech && !matchPath && !matchRepo) return false
      }

      switch (activeFilter) {
        case 'clean':
          return (
            project.isGitRepo &&
            project.hasRemote &&
            project.status === 'clean' &&
            project.changesCount === 0 &&
            project.aheadCount === 0 &&
            project.behindCount === 0
          )
        case 'needs_push':
          return project.isGitRepo && project.hasRemote && (project.changesCount > 0 || project.aheadCount > 0)
        case 'needs_pull':
          return project.isGitRepo && project.hasRemote && project.behindCount > 0
        case 'not_connected':
          return (
            !project.isGitRepo ||
            !project.hasRemote ||
            project.githubMatchStatus === 'not_on_github' ||
            project.githubMatchStatus === 'no_remote'
          )
        case 'has_sensitive':
          return !!project.sensitiveFilesFound?.length
        default:
          return true
      }
    })
  }, [projects, searchTerm, activeFilter])

  /** Push edilebilir projeler: Git repo + remote var + değişiklik veya commit var */
  const projectsNeedingPush = useMemo(() => {
    return projects.filter(
      (p) => p.isGitRepo && p.hasRemote && (p.changesCount > 0 || p.aheadCount > 0)
    )
  }, [projects])

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#0b0f17] text-slate-100 select-none">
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

      {projects.length > 0 && (
        <StatsBar
          projects={projects}
          activeFilter={activeFilter}
          onFilterChange={setActiveFilter}
          onPushAllClick={() => setIsPushAllOpen(true)}
        />
      )}

      <main className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-3">
            <RefreshCw className="w-8 h-8 animate-spin text-indigo-400" />
            <p className="text-sm font-medium">Projeler taranıyor ve Git durumları kontrol ediliyor...</p>
          </div>
        ) : projects.length === 0 ? (
          <div className="h-full min-h-[400px] flex flex-col items-center justify-center text-center p-8 max-w-lg mx-auto">
            <div className="w-16 h-16 rounded-3xl bg-indigo-600/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 mb-5 shadow-inner">
              <FolderSearch className="w-8 h-8" />
            </div>
            <h2 className="text-lg font-bold text-white mb-2">Başlamak için Bir Klasör Seçin</h2>
            <p className="text-xs text-slate-400 leading-relaxed mb-6">
              AI / vibe coding ile geliştirdiğiniz projelerin bulunduğu ana klasörü (örn.{' '}
              <code className="text-indigo-300 font-mono">C:\Projects</code>) seçin. Klasördeki tüm alt
              projeler otomatik olarak taranacak ve Git durumları belirlenecektir.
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
          <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-slate-400 text-xs">
            <AlertTriangle className="w-8 h-8 text-amber-400/60 mb-2" />
            <p className="font-semibold text-slate-300">
              Aramanıza veya filtreye uygun proje bulunamadı
            </p>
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
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.path}
                project={project}
                onPushClick={setActiveCommitProject}
                onViewChangesClick={setActiveCommitProject}
                onCreateRepoClick={setActiveCreateProject}
                onConnectRepoClick={setActiveConnectProject}
                onReleaseClick={setActiveReleaseProject}
                onAddEnvToGitIgnore={(p) => handleAddEnvToGitIgnore(p.path)}
                onCreateGitIgnore={handleCreateGitIgnore}
                onCleanOversizedFiles={handleCleanOversizedFiles}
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

      {/* Toast Bildirimleri */}
      {toasts.length > 0 && (
        <div className="fixed bottom-5 right-5 z-[60] flex flex-col gap-2 max-w-sm">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`flex items-start gap-2.5 px-4 py-3 rounded-xl border backdrop-blur-md shadow-2xl text-xs font-medium animate-slide-up ${
                toast.kind === 'success'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                  : toast.kind === 'error'
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                    : 'bg-indigo-500/15 border-indigo-500/40 text-indigo-200'
              }`}
            >
              {toast.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-px" />
              ) : toast.kind === 'error' ? (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-px" />
              ) : (
                <FolderSearch className="w-4 h-4 shrink-0 mt-px" />
              )}
              <span className="flex-1 leading-relaxed">{toast.message}</span>
              <button
                onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                className="opacity-60 hover:opacity-100 transition-opacity"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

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

      {activeCreateProject && (
        <CreateRepoModal
          project={activeCreateProject}
          currentUser={currentUser}
          defaultVisibility={settings.defaultVisibility}
          isOpen={!!activeCreateProject}
          onClose={() => setActiveCreateProject(null)}
          onCreateAndPush={handleCreateAndPush}
          onProjectUpdated={(updated) => {
            setProjects((prev) => prev.map((p) => (p.path === updated.path ? updated : p)))
            setActiveCreateProject(updated)
          }}
          progress={progressMap[activeCreateProject.path] || null}
        />
      )}

      {activeConnectProject && (
        <ConnectRepoModal
          project={activeConnectProject}
          currentUser={currentUser}
          isOpen={!!activeConnectProject}
          onClose={() => setActiveConnectProject(null)}
          onConnectRemote={handleConnectRemote}
        />
      )}

      {activeReleaseProject && (
        <CreateReleaseModal
          project={activeReleaseProject}
          isOpen={!!activeReleaseProject}
          onClose={() => setActiveReleaseProject(null)}
          onCreateRelease={handleCreateRelease}
          onOpenExternal={(url) => window.electronAPI.openExternal(url).catch(() => {})}
        />
      )}

      <PushAllModal
        projectsToPush={projectsNeedingPush}
        isOpen={isPushAllOpen}
        onClose={() => setIsPushAllOpen(false)}
        onConfirmPushAll={handlePushAll}
      />

      <ActivityHistoryModal
        logs={historyLogs}
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        onClearHistory={async () => {
          await window.electronAPI.clearHistory()
          setHistoryLogs([])
        }}
      />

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
          if (res.success && res.user) setCurrentUser(res.user)
          return res
        }}
        onDisconnectGitHub={async () => {
          await window.electronAPI.disconnectGitHub()
          setCurrentUser(null)
          const saved = await window.electronAPI.getSettings()
          setSettings(saved)
          return true
        }}
        onOpenExternal={(url) => window.electronAPI.openExternal(url).catch(() => {})}
        onRefreshGitInfo={async () => {
          const info = await window.electronAPI.checkGitInstalled()
          setGitInfo(info)
          return info
        }}
      />

      <NoGitModal
        isOpen={isNoGitOpen}
        onRetry={async () => {
          const res = await window.electronAPI.checkGitInstalled()
          setGitInfo(res)
          if (res.installed) setIsNoGitOpen(false)
        }}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenDownload={() => window.electronAPI.openExternal('https://git-scm.com/download/win').catch(() => {})}
      />
    </div>
  )
}

/**
 * Yenileme sonrası liste birleştirme: taranan sonuçlar yeni liste olur,
 * ama kaydedilmiş tek projeler kaybolmaz.
 */
function mergeProjects(previous: Project[], scanned: Project[]): Project[] {
  if (scanned.length === 0 && previous.length > 0) return previous
  return scanned
}
