import React, { useState, useEffect } from 'react'
import { X, Lock, Globe, Loader2, CheckCircle2, AlertTriangle, FileCode, ShieldCheck } from 'lucide-react'
import { GithubIcon } from './GithubIcon'
import { GitHubUser, Project, PushStepProgress } from '../../electron/types'
import type { FormattedGitError } from '../../electron/preload'

interface CreateRepoModalProps {
  project: Project
  currentUser: GitHubUser | null
  defaultVisibility: 'private' | 'public'
  isOpen: boolean
  onClose: () => void
  onCreateAndPush: (options: {
    projectPath: string
    repoName: string
    description: string
    isPrivate: boolean
    createGitIgnore: boolean
    techStack: Project['techStack']
    connectIfExists?: boolean
  }) => Promise<{ success: boolean; repoUrl?: string; error?: FormattedGitError; rawMessage?: string }>
  onProjectUpdated?: (project: Project) => void
  progress?: PushStepProgress | null
}

/** GitHub repository adı kuralları */
function sanitizeRepoName(name: string): string {
  if (!name) return ''
  const cleaned = name
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .replace(/\.git$/i, '')
    .slice(0, 100)
  return cleaned.replace(/[._-]+$/g, '')
}

export const CreateRepoModal: React.FC<CreateRepoModalProps> = ({
  project,
  currentUser,
  defaultVisibility,
  isOpen,
  onClose,
  onCreateAndPush,
  onProjectUpdated,
  progress,
}) => {
  const [currentProject, setCurrentProject] = useState<Project>(project)
  const [isCleaningOversized, setIsCleaningOversized] = useState(false)
  const [repoName, setRepoName] = useState('')
  const [description, setDescription] = useState('')
  const [isPrivate, setIsPrivate] = useState(true)
  const [createGitIgnore, setCreateGitIgnore] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [result, setResult] = useState<{ success: boolean; repoUrl?: string; error?: FormattedGitError } | null>(
    null
  )
  const [alreadyExistsRepo, setAlreadyExistsRepo] = useState<string | null>(null)
  const [nameError, setNameError] = useState<string | null>(null)

  useEffect(() => {
    setCurrentProject(project)
  }, [project])

  const handleCleanOversized = async () => {
    setIsCleaningOversized(true)
    try {
      const res = await window.electronAPI.cleanOversizedFiles(currentProject.path)
      if (res.success) {
        const updated = await window.electronAPI.scanSingleProject(currentProject.path, true)
        setCurrentProject(updated)
        onProjectUpdated?.(updated)
      }
    } catch (err: any) {
      setResult({
        success: false,
        error: {
          title: 'Temizleme Hatası',
          message: err?.message || 'Büyük dosyalar temizlenirken bir hata oluştu.',
          suggestions: [],
          rawStderr: '',
        },
      })
    } finally {
      setIsCleaningOversized(false)
    }
  }

  const projectPath = project.path
  useEffect(() => {
    if (!isOpen) return
    setRepoName(sanitizeRepoName(project.name))
    setDescription('')
    setIsPrivate(defaultVisibility !== 'public')
    setCreateGitIgnore(!project.hasGitIgnore)
    setIsSubmitting(false)
    setResult(null)
    setAlreadyExistsRepo(null)
    setNameError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, projectPath, defaultVisibility])

  const handleNameChange = (value: string) => {
    setRepoName(value.replace(/\s+/g, '-'))
    if (nameError) setNameError(null)
  }

  const validateName = (): boolean => {
    const clean = sanitizeRepoName(repoName)
    if (!clean) {
      setNameError('Geçerli bir repository adı girin (harf, rakam, tire, nokta ve alt çizgi).')
      return false
    }
    if (clean.length > 100) {
      setNameError('Repository adı en fazla 100 karakter olabilir.')
      return false
    }
    return true
  }

  const submit = async (connectIfExists: boolean, overrideName?: string) => {
    const cleanName = sanitizeRepoName(overrideName ?? repoName)
    if (!cleanName && !connectIfExists) {
      if (!validateName()) return
    }

    setIsSubmitting(true)
    setResult(null)
    setAlreadyExistsRepo(null)

    try {
      const res = await onCreateAndPush({
        projectPath: project.path,
        repoName: cleanName,
        description: description.trim(),
        isPrivate,
        createGitIgnore,
        techStack: project.techStack,
        connectIfExists: connectIfExists || undefined,
      })

      if (!res.success && res.rawMessage?.startsWith('ALREADY_EXISTS:')) {
        setAlreadyExistsRepo(res.rawMessage.replace('ALREADY_EXISTS:', ''))
        setIsSubmitting(false)
        return
      }

      setResult(res)
      setIsSubmitting(false)

      if (res.success) {
        window.setTimeout(() => onClose(), 2000)
      }
    } catch (err: any) {
      setResult({
        success: false,
        error: {
          title: 'İşlem Başarısız',
          message: err?.message || 'Beklenmeyen bir hata oluştu.',
          suggestions: [],
          rawStderr: '',
        },
      })
      setIsSubmitting(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!validateName()) return
    await submit(false)
  }

  const handleConnectToExisting = async () => {
    if (!alreadyExistsRepo) return
    const parts = alreadyExistsRepo.split('/')
    const existingRepoName = parts[parts.length - 1] || repoName
    await submit(true, existingRepoName)
  }

  if (!isOpen) return null

  const handleClose = () => {
    if (isSubmitting) return
    onClose()
  }

  const cleanPreview = sanitizeRepoName(repoName)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-lg bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <GithubIcon className="w-5 h-5 text-indigo-400" />
              <span>GitHub Repository Oluştur</span>
            </h2>
            <p className="text-xs text-slate-400 font-mono mt-0.5">{project.name}</p>
          </div>
          <button
            onClick={handleClose}
            disabled={isSubmitting}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4 overflow-y-auto">
          {!currentUser && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p>
                GitHub hesabınız bağlı değil. Repository oluşturabilmek için önce Ayarlar bölümünden
                GitHub ile giriş yapmanız gerekiyor.
              </p>
            </div>
          )}

          {alreadyExistsRepo ? (
            <div className="p-5 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-amber-300 text-sm">
                    Bu isimde bir GitHub repository zaten mevcut
                  </h4>
                  <p className="text-amber-200/90 mt-1 leading-relaxed font-mono break-all">
                    {alreadyExistsRepo}
                  </p>
                  <p className="text-amber-300/80 mt-1.5">
                    Güvenlik nedeniyle otomatik üzerine yazılmaz. Ne yapmak istiyorsunuz?
                  </p>
                </div>
              </div>

              {isSubmitting && progress && (
                <div className="p-3.5 rounded-xl bg-indigo-950/40 border border-indigo-500/30 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-indigo-300 flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                      {progress.message}
                    </span>
                    <span className="font-mono text-indigo-400 font-bold">{progress.percent}%</span>
                  </div>
                  <div className="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-indigo-500 to-cyan-400 h-full rounded-full transition-all duration-300 ease-out"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                </div>
              )}

              {result && !result.success && result.error && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
                  <h5 className="font-bold text-rose-300">{result.error.title || 'Hata Oluştu'}</h5>
                  <p className="mt-1">{result.error.message}</p>
                </div>
              )}

              {result?.success && (
                <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Başarıyla bağlandı ve pushlandı!</span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleConnectToExisting}
                  disabled={isSubmitting}
                  className="w-full sm:w-auto px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow transition-all flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Bağlanıyor ve Pushlanıyor...</span>
                    </>
                  ) : (
                    <span>Mevcut Repository'ye Bağlan ve Pushla</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setAlreadyExistsRepo(null)}
                  disabled={isSubmitting}
                  className="w-full sm:w-auto px-4 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-amber-200 font-medium text-xs transition-colors disabled:opacity-50"
                >
                  Farklı İsim Kullan
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Repository Adı */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Repository Adı
                </label>
                <div className="relative">
                  {currentUser && (
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-mono pointer-events-none">
                      {currentUser.login}/
                    </span>
                  )}
                  <input
                    type="text"
                    value={repoName}
                    onChange={(e) => handleNameChange(e.target.value)}
                    placeholder="ornek-proje-adi"
                    required
                    maxLength={100}
                    disabled={isSubmitting}
                    className={`w-full bg-[#0b0f19] border focus:border-indigo-500 rounded-xl py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono transition-all ${
                      nameError ? 'border-rose-500/60' : 'border-white/[0.1]'
                    } ${currentUser ? 'pl-32 pr-3' : 'px-3.5'}`}
                  />
                </div>
                {nameError ? (
                  <p className="text-[11px] text-rose-400 mt-1">{nameError}</p>
                ) : (
                  <p className="text-[10px] text-slate-400 mt-1">
                    Boşluklar otomatik olarak tireye (-) dönüştürülür. GitHub'da boşluk kullanılamaz.
                  </p>
                )}
              </div>

              {/* Açıklama */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Açıklama (İsteğe bağlı)
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Projenin kısa açıklaması..."
                  maxLength={350}
                  disabled={isSubmitting}
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all"
                />
              </div>

              {/* Görünürlük */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-2">Görünürlük</label>
                <div className="grid grid-cols-2 gap-3">
                  <label
                    className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                      isPrivate
                        ? 'bg-indigo-600/15 border-indigo-500/50 text-white'
                        : 'bg-[#0b0f19] border-white/[0.06] text-slate-400 hover:border-white/[0.15]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="visibility"
                      checked={isPrivate}
                      onChange={() => setIsPrivate(true)}
                      className="sr-only"
                    />
                    <Lock className={`w-4 h-4 shrink-0 ${isPrivate ? 'text-indigo-400' : 'text-slate-500'}`} />
                    <div>
                      <div className="text-xs font-bold flex items-center gap-1.5">
                        Private
                        {defaultVisibility === 'private' && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 font-normal">
                            Varsayılan
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-400">Yalnızca siz görebilirsiniz</div>
                    </div>
                  </label>

                  <label
                    className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                      !isPrivate
                        ? 'bg-indigo-600/15 border-indigo-500/50 text-white'
                        : 'bg-[#0b0f19] border-white/[0.06] text-slate-400 hover:border-white/[0.15]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="visibility"
                      checked={!isPrivate}
                      onChange={() => setIsPrivate(false)}
                      className="sr-only"
                    />
                    <Globe className={`w-4 h-4 shrink-0 ${!isPrivate ? 'text-indigo-400' : 'text-slate-500'}`} />
                    <div>
                      <div className="text-xs font-bold">Public</div>
                      <div className="text-[10px] text-slate-400">Herkes görebilir</div>
                    </div>
                  </label>
                </div>
              </div>

              {/* .gitignore */}
              {!project.hasGitIgnore && (
                <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/[0.06] flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 text-slate-300">
                    <FileCode className="w-4 h-4 text-indigo-400 shrink-0" />
                    <div>
                      <p className="font-semibold">{project.techStack} için Standart .gitignore</p>
                      <p className="text-[11px] text-slate-400">
                        node_modules, .env ve derleme çıktılarını engeller.
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={createGitIgnore}
                    onChange={(e) => setCreateGitIgnore(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-700 text-indigo-600 focus:ring-indigo-500"
                  />
                </div>
              )}

              {/* Güvenlik notu */}
              {project.sensitiveFilesFound.length > 0 && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <p>
                    Bu projede hassas dosyalar ({project.sensitiveFilesFound.slice(0, 3).join(', ')}) var.
                    İlk push'tan önce .gitignore'a eklendiklerinden emin olun.
                  </p>
                </div>
              )}

              {/* Çok büyük dosya uyarısı (100 MB+ GitHub sınırı) */}
              {currentProject.oversizedFiles && currentProject.oversizedFiles.length > 0 && (
                <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <h5 className="font-bold text-rose-300">100 MB Üzeri Dosyalar Tespit Edildi</h5>
                      <p className="mt-1 leading-relaxed">
                        Projenizde GitHub sınırını (100 MB) aşan {currentProject.oversizedFiles.length} dosya bulunuyor:
                      </p>
                      <ul className="list-disc list-inside mt-1 font-mono text-[11px] text-rose-200/90">
                        {currentProject.oversizedFiles.slice(0, 3).map((f) => (
                          <li key={f.path} className="truncate">
                            {f.path} ({(f.size / (1024 * 1024)).toFixed(1)} MB)
                          </li>
                        ))}
                      </ul>
                      <p className="mt-1.5 text-rose-300 font-medium">
                        Bu dosyaları .gitignore içine ekleyip Git indeksinden temizlemeden repo oluşturup pushlayamazsınız (GitHub reddeder).
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleCleanOversized}
                    disabled={isCleaningOversized}
                    className="w-full py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {isCleaningOversized ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Git İndeksinden Temizleniyor...</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-4 h-4" />
                        <span>Büyük Dosyaları ve Çıktıları .gitignore'a Ekle ve Git'ten Temizle</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* İlerleme */}
              {isSubmitting && progress && (
                <div className="p-4 rounded-xl bg-indigo-950/40 border border-indigo-500/30 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-indigo-300 flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                      {progress.message}
                    </span>
                    <span className="font-mono text-indigo-400 font-bold">{progress.percent}%</span>
                  </div>
                  <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-indigo-500 to-cyan-400 h-full rounded-full transition-all duration-300 ease-out"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                </div>
              )}

              {isSubmitting && !progress && (
                <div className="p-3 rounded-xl bg-slate-900/60 border border-white/[0.06] text-xs text-slate-400 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  İşlem başlatılıyor...
                </div>
              )}

              {result?.success && (
                <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3">
                  <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
                  <div>
                    <p className="font-bold text-sm">Repository Başarıyla Oluşturuldu</p>
                    <p className="text-emerald-200/80 mt-0.5">İlk push tamamlandı ve proje bağlandı.</p>
                  </div>
                </div>
              )}

              {result && !result.success && result.error && (
                <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-2">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <h5 className="font-bold text-rose-300 text-sm">
                        {result.error.title || 'Hata Oluştu'}
                      </h5>
                      <p className="text-rose-200/90 mt-1">{result.error.message}</p>
                      {result.error.suggestions?.length > 0 && (
                        <ul className="list-disc list-inside mt-1.5 text-rose-300/80 space-y-0.5">
                          {result.error.suggestions.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {!result?.success && (
                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handleClose}
                    disabled={isSubmitting}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors disabled:opacity-50"
                  >
                    İptal
                  </button>
                  <button
                    type="submit"
                    disabled={
                      isSubmitting ||
                      !cleanPreview ||
                      !currentUser ||
                      Boolean(currentProject.oversizedFiles && currentProject.oversizedFiles.length > 0)
                    }
                    className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-cyan-500 hover:from-indigo-500 hover:to-cyan-400 text-white font-bold text-xs shadow-lg shadow-indigo-600/30 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Oluşturuluyor...</span>
                      </>
                    ) : currentProject.oversizedFiles && currentProject.oversizedFiles.length > 0 ? (
                      <span>Önce Büyük Dosyaları Temizleyin</span>
                    ) : (
                      <>
                        <GithubIcon className="w-3.5 h-3.5" />
                        <span>OLUŞTUR VE PUSHLA</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
