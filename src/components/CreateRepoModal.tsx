import React, { useState, useEffect } from 'react'
import {
  X,
  Lock,
  Globe,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  FileCode,
  ShieldCheck,
} from 'lucide-react'
import { GithubIcon } from './GithubIcon'
import { GitHubUser, Project, PushStepProgress } from '../../electron/types'

interface CreateRepoModalProps {
  project: Project
  currentUser: GitHubUser | null
  isOpen: boolean
  onClose: () => void
  onCreateAndPush: (options: {
    projectPath: string
    repoName: string
    description: string
    isPrivate: boolean
    createGitIgnore: boolean
    techStack: Project['techStack']
  }) => Promise<{ success: boolean; repoUrl?: string; error?: any; rawMessage?: string }>
  onConnectExisting: (projectPath: string, remoteUrl: string) => Promise<boolean>
  progress?: PushStepProgress | null
}

export const CreateRepoModal: React.FC<CreateRepoModalProps> = ({
  project,
  currentUser,
  isOpen,
  onClose,
  onCreateAndPush,
  onConnectExisting,
  progress,
}) => {
  const [repoName, setRepoName] = useState('')
  const [description, setDescription] = useState('')
  const [isPrivate, setIsPrivate] = useState(true) // Private by default as required!
  const [createGitIgnore, setCreateGitIgnore] = useState(!project.hasGitIgnore)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [result, setResult] = useState<{ success: boolean; repoUrl?: string; error?: any } | null>(null)
  const [alreadyExistsRepo, setAlreadyExistsRepo] = useState<string | null>(null)

  useEffect(() => {
    if (isOpen) {
      // Clean name: replace spaces with dashes, lowercase/alphanumeric
      const sanitized = project.name.trim().replace(/\s+/g, '-')
      setRepoName(sanitized)
      setDescription(`Created with GitHub Push Manager`)
      setIsPrivate(true)
      setCreateGitIgnore(!project.hasGitIgnore)
      setIsSubmitting(false)
      setResult(null)
      setAlreadyExistsRepo(null)
    }
  }, [isOpen, project])

  if (!isOpen) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsSubmitting(true)
    setResult(null)
    setAlreadyExistsRepo(null)

    const res = await onCreateAndPush({
      projectPath: project.path,
      repoName: repoName.trim(),
      description: description.trim(),
      isPrivate,
      createGitIgnore,
      techStack: project.techStack,
    })

    if (!res.success && res.rawMessage && res.rawMessage.startsWith('ALREADY_EXISTS:')) {
      const existingFullName = res.rawMessage.replace('ALREADY_EXISTS:', '')
      setAlreadyExistsRepo(existingFullName)
      setIsSubmitting(false)
      return
    }

    setResult(res)
    setIsSubmitting(false)

    if (res.success) {
      setTimeout(() => {
        onClose()
      }, 2000)
    }
  }

  const handleConnectToExisting = async () => {
    if (!alreadyExistsRepo) return
    setIsSubmitting(true)
    const remoteUrl = `https://github.com/${alreadyExistsRepo}.git`
    await onConnectExisting(project.path, remoteUrl)
    setIsSubmitting(false)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-lg bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <GithubIcon className="w-5 h-5 text-indigo-400" />
              <span>GitHub Repository Oluştur</span>
            </h2>
            <p className="text-xs text-slate-400 font-mono mt-0.5">{project.name}</p>
          </div>
          <button
            onClick={onClose}
            disabled={isSubmitting}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 overflow-y-auto">
          {/* Scenario 21: Existing repo detected conflict prompt */}
          {alreadyExistsRepo ? (
            <div className="p-5 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-amber-300 text-sm">
                    Bu isimde bir GitHub repository zaten mevcut
                  </h4>
                  <p className="text-amber-200/90 mt-1 leading-relaxed font-mono">
                    {alreadyExistsRepo}
                  </p>
                  <p className="text-amber-300/80 mt-1.5">
                    Güvenlik nedeniyle otomatik üzerine yazılmaz. Ne yapmak istiyorsunuz?
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleConnectToExisting}
                  disabled={isSubmitting}
                  className="w-full sm:w-auto px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow transition-all"
                >
                  Mevcut Repository'ye Bağlan
                </button>
                <button
                  type="button"
                  onClick={() => setAlreadyExistsRepo(null)}
                  className="w-full sm:w-auto px-4 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-amber-200 font-medium text-xs transition-colors"
                >
                  Farklı İsim Kullan
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Repository Name */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Repository Adı
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-mono">
                    {currentUser ? `${currentUser.login} /` : ''}
                  </span>
                  <input
                    type="text"
                    value={repoName}
                    onChange={(e) => setRepoName(e.target.value)}
                    required
                    disabled={isSubmitting}
                    className={`w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono transition-all ${
                      currentUser ? 'pl-28 pr-3' : 'px-3.5'
                    }`}
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Açıklama (İsteğe bağlı)
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Projenin kısa açıklaması..."
                  disabled={isSubmitting}
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all"
                />
              </div>

              {/* Visibility: Requirement #14 (Private is default) */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-2">
                  Görünürlük (Visibility)
                </label>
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
                    <Lock className={`w-4 h-4 ${isPrivate ? 'text-indigo-400' : 'text-slate-500'}`} />
                    <div>
                      <div className="text-xs font-bold flex items-center gap-1.5">
                        Private
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 font-normal">
                          Varsayılan
                        </span>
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
                    <Globe className={`w-4 h-4 ${!isPrivate ? 'text-indigo-400' : 'text-slate-500'}`} />
                    <div>
                      <div className="text-xs font-bold">Public</div>
                      <div className="text-[10px] text-slate-400">Herkes görebilir</div>
                    </div>
                  </label>
                </div>
              </div>

              {/* .gitignore Option */}
              {!project.hasGitIgnore && (
                <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/[0.06] flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 text-slate-300">
                    <FileCode className="w-4 h-4 text-indigo-400 shrink-0" />
                    <div>
                      <p className="font-semibold">{project.techStack} için Standart .gitignore</p>
                      <p className="text-[11px] text-slate-400">node_modules, .env, derleme çıktılarını engeller.</p>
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

              {/* Real-time Progress */}
              {isSubmitting && progress && (
                <div className="p-4 rounded-xl bg-indigo-950/40 border border-indigo-500/30 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-indigo-300 flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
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

              {/* Success */}
              {result?.success && (
                <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3">
                  <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
                  <div>
                    <p className="font-bold text-sm">✓ Repository Başarıyla Oluşturuldu</p>
                    <p className="text-emerald-200/80 mt-0.5">İlk push tamamlandı ve repository bağlandı.</p>
                  </div>
                </div>
              )}

              {/* Error */}
              {result && !result.success && result.error && (
                <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <h5 className="font-bold text-rose-300 text-sm">{result.error.title || 'Hata Oluştu'}</h5>
                    <p className="text-rose-200/90 mt-1">{result.error.message}</p>
                  </div>
                </div>
              )}

              {/* Action buttons */}
              {!result?.success && (
                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={isSubmitting}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors"
                  >
                    İptal
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting || !repoName.trim()}
                    className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-cyan-500 hover:from-indigo-500 hover:to-cyan-400 text-white font-bold text-xs shadow-lg shadow-indigo-600/30 active:scale-[0.98] transition-all disabled:opacity-50"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Oluşturuluyor...</span>
                      </>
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
