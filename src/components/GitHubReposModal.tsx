import React, { useState, useEffect, useMemo, useCallback } from 'react'
import {
  X,
  Search,
  Lock,
  Globe,
  Star,
  RefreshCw,
  FolderOpen,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ExternalLink,
  GitFork,
  ArrowDownToLine,
  FolderDown,
} from 'lucide-react'
import { GithubIcon } from './GithubIcon'
import { Project, RemoteGitHubRepo, GitHubUser, CloneStepProgress } from '../../electron/types'
import { formatRelativeTime, getTechStackColor } from '../utils/formatters'

interface GitHubReposModalProps {
  isOpen: boolean
  onClose: () => void
  existingProjects: Project[]
  currentUser: GitHubUser | null
  onProjectCloned: (project: Project) => void
  onOpenFolder: (targetPath: string) => void
  onOpenSettings: () => void
}

type FilterTab = 'all' | 'not_downloaded' | 'downloaded' | 'private' | 'public'

export const GitHubReposModal: React.FC<GitHubReposModalProps> = ({
  isOpen,
  onClose,
  existingProjects,
  currentUser,
  onProjectCloned,
  onOpenFolder,
  onOpenSettings,
}) => {
  const [repos, setRepos] = useState<RemoteGitHubRepo[]>([])
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [activeTab, setActiveTab] = useState<FilterTab>('all')
  const [targetBaseDir, setTargetBaseDir] = useState<string>('')

  // Klonlanan depoların ilerleme durumları (repoId -> progress)
  const [cloningStatus, setCloningStatus] = useState<
    Record<string, { inProgress: boolean; progress?: CloneStepProgress; error?: string }>
  >({})

  // Varsayılan klasörü ve depoları yükle
  const loadRepos = useCallback(async () => {
    try {
      const defaultDir = await window.electronAPI.getDefaultProjectsDir()
      if (defaultDir) setTargetBaseDir(defaultDir)
    } catch {
      // ignore
    }

    if (!currentUser) return
    setIsLoading(true)
    setError(null)

    try {
      const list = await window.electronAPI.listUserRepos()
      setRepos(list)
    } catch (err: any) {
      setError(err?.message || 'GitHub depoları yüklenemedi.')
    } finally {
      setIsLoading(false)
    }
  }, [currentUser])

  useEffect(() => {
    if (isOpen) {
      loadRepos()
    }
  }, [isOpen, loadRepos])

  // ESC tuşu ile kapatma
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, onClose])

  // Canlı klonlama ilerlemesini dinle
  useEffect(() => {
    if (!isOpen) return
    const unsubscribe = window.electronAPI.onCloneProgress((data) => {
      setCloningStatus((prev) => ({
        ...prev,
        [data.targetDirectory]: {
          inProgress: data.step !== 'completed' && data.step !== 'error',
          progress: data,
          error: data.step === 'error' ? data.message : undefined,
        },
      }))
    })
    return () => unsubscribe()
  }, [isOpen])

  // Hedef indirme klasörünü değiştir
  const handleSelectTargetDir = async () => {
    try {
      const selected = await window.electronAPI.selectDirectory()
      if (selected) {
        setTargetBaseDir(selected)
      }
    } catch {
      // ignore
    }
  }

  // Bilgisayarda bu repoya karşılık gelen yerel proje var mı?
  const findLocalProject = useCallback(
    (repo: RemoteGitHubRepo): Project | undefined => {
      const repoNameLower = repo.name.toLowerCase()
      return existingProjects.find((p) => {
        if (p.name.toLowerCase() === repoNameLower) return true
        if (p.githubRepo && p.githubRepo.toLowerCase() === repoNameLower) return true
        return false
      })
    },
    [existingProjects]
  )

  // Tek tıkla bilgisayara indir (git clone)
  const handleCloneRepo = async (repo: RemoteGitHubRepo) => {
    // Hedef klasör: [targetBaseDir]\[repo.name]
    const separator = targetBaseDir.includes('/') ? '/' : '\\'
    const targetPath = `${targetBaseDir.replace(/[\\/]+$/, '')}${separator}${repo.name}`

    setCloningStatus((prev) => ({
      ...prev,
      [targetPath]: { inProgress: true },
    }))

    try {
      const res = await window.electronAPI.cloneRepo(repo.cloneUrl, targetPath)
      if (res.success && res.project) {
        onProjectCloned(res.project)
        setCloningStatus((prev) => ({
          ...prev,
          [targetPath]: { inProgress: false },
        }))
      } else {
        setCloningStatus((prev) => ({
          ...prev,
          [targetPath]: {
            inProgress: false,
            error: res.error?.message || 'İndirme başarısız oldu.',
          },
        }))
      }
    } catch (err: any) {
      setCloningStatus((prev) => ({
        ...prev,
        [targetPath]: {
          inProgress: false,
          error: err?.message || 'İndirme sırasında bir hata oluştu.',
        },
      }))
    }
  }

  // Filtreleme ve arama
  const filteredRepos = useMemo(() => {
    return repos.filter((r) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase()
        const matchName = r.name.toLowerCase().includes(q)
        const matchDesc = (r.description || '').toLowerCase().includes(q)
        const matchLang = (r.language || '').toLowerCase().includes(q)
        if (!matchName && !matchDesc && !matchLang) return false
      }

      const isDownloaded = !!findLocalProject(r)

      switch (activeTab) {
        case 'not_downloaded':
          return !isDownloaded
        case 'downloaded':
          return isDownloaded
        case 'private':
          return r.isPrivate
        case 'public':
          return !r.isPrivate
        default:
          return true
      }
    })
  }, [repos, searchQuery, activeTab, findLocalProject])

  const notDownloadedCount = useMemo(() => {
    return repos.filter((r) => !findLocalProject(r)).length
  }, [repos, findLocalProject])

  const downloadedCount = useMemo(() => {
    return repos.filter((r) => !!findLocalProject(r)).length
  }, [repos, findLocalProject])

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-4xl bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col h-[88vh] max-h-[820px]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500/20 to-cyan-500/20 border border-indigo-500/30 flex items-center justify-center shrink-0">
              <GithubIcon className="w-5 h-5 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-white flex items-center gap-2 truncate">
                <span>GitHub Depolarım &amp; Bilgisayara İndir</span>
                {currentUser && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-mono font-normal">
                    @{currentUser.login}
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 truncate">
                GitHub hesabınızdaki tüm depoları görün, bilgisayarınızda olmayanları tek tıkla indirin.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={loadRepos}
              disabled={isLoading || !currentUser}
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors disabled:opacity-40"
              title="Yeniden Yükle"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-indigo-400' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
              title="Kapat"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Hedef İndirme Klasörü Çubuğu */}
        <div className="px-6 py-2.5 bg-[#0a0f1d] border-b border-white/[0.05] flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <FolderDown className="w-4 h-4 text-cyan-400 shrink-0" />
            <span className="text-slate-400 shrink-0">İndirme Klasörü:</span>
            <span
              className="font-mono text-cyan-200 truncate bg-slate-900/80 px-2 py-0.5 rounded border border-cyan-500/20"
              title={targetBaseDir}
            >
              {targetBaseDir}
            </span>
          </div>
          <button
            onClick={handleSelectTargetDir}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-[11px] font-medium transition-colors shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Değiştir</span>
          </button>
        </div>

        {/* Arama ve Filtre Sekmeleri */}
        <div className="px-6 py-3 bg-[#111726]/80 border-b border-white/[0.05] flex flex-wrap items-center justify-between gap-3">
          {/* Arama Input */}
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Depo adı, açıklama veya dilde ara..."
              className="w-full bg-[#0a0f1d] border border-white/[0.08] focus:border-indigo-500 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all font-sans"
            />
          </div>

          {/* Filtre Butonları */}
          <div className="flex items-center gap-1.5 text-xs">
            <button
              onClick={() => setActiveTab('all')}
              className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                activeTab === 'all'
                  ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
              }`}
            >
              Tümü ({repos.length})
            </button>

            <button
              onClick={() => setActiveTab('not_downloaded')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all ${
                activeTab === 'not_downloaded'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
              }`}
            >
              <span>PC'de Olmayanlar</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-cyan-950 text-cyan-300 border border-cyan-700/60">
                {notDownloadedCount}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('downloaded')}
              className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                activeTab === 'downloaded'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
              }`}
            >
              PC'de Var ({downloadedCount})
            </button>

            <button
              onClick={() => setActiveTab('private')}
              className={`px-2.5 py-1.5 rounded-lg font-medium transition-all ${
                activeTab === 'private'
                  ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
              }`}
            >
              Private
            </button>
          </div>
        </div>

        {/* Depo Listesi */}
        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          {!currentUser ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 text-slate-400">
              <GithubIcon className="w-12 h-12 text-slate-600 mb-3" />
              <h3 className="text-sm font-bold text-white mb-1">GitHub Hesabınız Bağlı Değil</h3>
              <p className="text-xs text-slate-400 max-w-sm mb-4 leading-relaxed">
                GitHub depolarınızı görebilmek ve bilgisayarınıza indirebilmek için önce GitHub hesabınıza
                bağlanmanız gerekir.
              </p>
              <button
                onClick={() => {
                  onClose()
                  onOpenSettings()
                }}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 text-white font-bold text-xs shadow-lg transition-all"
              >
                GitHub Hesabını Bağla
              </button>
            </div>
          ) : isLoading ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-3">
              <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
              <p className="text-xs font-medium">GitHub depolarınız taranıyor...</p>
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-rose-300 text-sm">Hata Oluştu</h4>
                <p className="mt-1">{error}</p>
              </div>
            </div>
          ) : filteredRepos.length === 0 ? (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center text-slate-400 text-xs">
              <Search className="w-8 h-8 text-slate-600 mb-2" />
              <p className="font-semibold text-slate-300">Uygun depo bulunamadı</p>
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="mt-2 text-indigo-400 hover:underline"
                >
                  Aramayı Temizle
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5">
              {filteredRepos.map((repo) => {
                const localProj = findLocalProject(repo)
                const isDownloaded = !!localProj
                const separator = targetBaseDir.includes('/') ? '/' : '\\'
                const targetPath = `${targetBaseDir.replace(/[\\/]+$/, '')}${separator}${repo.name}`
                const cloneState = cloningStatus[targetPath]
                const isCloning = cloneState?.inProgress

                return (
                  <div
                    key={repo.id}
                    className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border transition-all ${
                      isDownloaded
                        ? 'bg-[#111726]/60 border-white/[0.06] hover:border-white/[0.12]'
                        : 'bg-[#111a2e]/90 border-cyan-500/25 hover:border-cyan-500/50 shadow-sm shadow-cyan-950/20'
                    }`}
                  >
                    {/* Sol Bilgiler */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="flex items-center gap-1 font-bold text-sm text-white hover:text-cyan-300 transition-colors">
                          {repo.name}
                        </span>

                        {repo.isPrivate ? (
                          <span className="flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30">
                            <Lock className="w-2.5 h-2.5" />
                            Private
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                            <Globe className="w-2.5 h-2.5 text-slate-400" />
                            Public
                          </span>
                        )}

                        {repo.isFork && (
                          <span className="flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-800/80 text-slate-400 border border-slate-700/80">
                            <GitFork className="w-2.5 h-2.5" />
                            Fork
                          </span>
                        )}

                        {repo.language && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${getTechStackColor(
                              repo.language
                            )}`}
                          >
                            {repo.language}
                          </span>
                        )}

                        {repo.stars > 0 && (
                          <span className="flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/20">
                            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />
                            {repo.stars}
                          </span>
                        )}
                      </div>

                      {repo.description ? (
                        <p className="text-xs text-slate-300 mt-1 line-clamp-2 leading-relaxed" title={repo.description}>
                          {repo.description}
                        </p>
                      ) : (
                        <p className="text-[11px] text-slate-500 italic mt-0.5">Açıklama belirtilmemiş</p>
                      )}

                      <div className="flex items-center gap-3 text-[11px] text-slate-400 mt-2 font-mono">
                        <span>Dal: {repo.defaultBranch}</span>
                        <span>•</span>
                        <span>Son güncelleme: {formatRelativeTime(repo.pushedAt || repo.updatedAt)}</span>
                        <span>•</span>
                        <a
                          href={repo.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => {
                            e.preventDefault()
                            window.electronAPI.openExternal(repo.htmlUrl)
                          }}
                          className="text-indigo-400 hover:text-indigo-300 flex items-center gap-1 font-sans"
                        >
                          <span>GitHub'da Gör</span>
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>

                      {/* Hata veya İlerleme Mesajı */}
                      {cloneState?.error && (
                        <p className="text-xs text-rose-300 mt-2 flex items-center gap-1.5 font-sans font-medium">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                          <span>{cloneState.error}</span>
                        </p>
                      )}

                      {isCloning && cloneState?.progress && (
                        <div className="mt-2.5 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-cyan-300 font-medium flex items-center gap-1.5">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              {cloneState.progress.message}
                            </span>
                            <span className="font-mono text-cyan-400">%{cloneState.progress.percent}</span>
                          </div>
                          <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-cyan-500 to-blue-500 transition-all duration-300"
                              style={{ width: `${Math.max(5, cloneState.progress.percent)}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Sağ Aksiyon Butonları */}
                    <div className="flex sm:flex-col items-end justify-center gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-white/[0.05]">
                      {isDownloaded ? (
                        <>
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                            <span>Bilgisayarda Var</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => localProj && onOpenFolder(localProj.path)}
                            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 text-xs font-medium transition-colors"
                            title="Proje klasörünü Dosya Gezgininde aç"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                            <span>Klasörü Aç</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleCloneRepo(repo)}
                          disabled={isCloning}
                          className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white font-bold text-xs shadow-lg shadow-cyan-600/25 active:scale-[0.98] transition-all disabled:opacity-50"
                        >
                          {isCloning ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>İndiriliyor...</span>
                            </>
                          ) : (
                            <>
                              <ArrowDownToLine className="w-4 h-4 stroke-[2.5]" />
                              <span>BİLGİSAYARA ÇEK</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3 border-t border-white/[0.08] bg-[#131b2e]/70 text-xs text-slate-400">
          <span>Toplam {repos.length} GitHub deposu listelendi</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 font-semibold text-xs transition-colors"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  )
}
