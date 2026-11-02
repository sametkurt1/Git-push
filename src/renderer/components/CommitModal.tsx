import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  X,
  ArrowUpRight,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  FileCode,
  Terminal,
  GitPullRequestArrow,
  CloudOff,
} from 'lucide-react'
import { Project, PushStepProgress } from '../../shared/types'
import type { FormattedGitError } from '../../shared/types'
import { getStatusBadgeInfo } from '../utils/formatters'

interface CommitModalProps {
  project: Project
  isOpen: boolean
  onClose: () => void
  onPush: (
    projectPath: string,
    commitMessage: string
  ) => Promise<{ success: boolean; error?: FormattedGitError }>
  onAddEnvToGitIgnore: (projectPath: string) => Promise<boolean>
  progress?: PushStepProgress | null
}

export const CommitModal: React.FC<CommitModalProps> = ({
  project,
  isOpen,
  onClose,
  onPush,
  onAddEnvToGitIgnore,
  progress,
}) => {
  const [commitMessage, setCommitMessage] = useState('')
  const [ignoreWarningBypassed, setIgnoreWarningBypassed] = useState(false)
  const [isPushing, setIsPushing] = useState(false)
  const [pushResult, setPushResult] = useState<{ success: boolean; error?: FormattedGitError } | null>(null)
  const [showRawError, setShowRawError] = useState(false)

  // Modal her açıldığında sıfırlanır. `project` referansı her taramada değiştiği
  // için yalnızca yol ve açık/kapalı durumuna bağlıdır.
  const projectPath = project.path
  const closeTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    clearCloseTimer()
    if (!isOpen) return
    setCommitMessage(`Update ${project.name}`)
    setIgnoreWarningBypassed(false)
    setIsPushing(false)
    setPushResult(null)
    setShowRawError(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, projectPath, clearCloseTimer])

  // Modal kapanırken başka projenin modalını kapatan zamanlayıcı kalmasın.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearCloseTimer()
    }
  }, [clearCloseTimer])

  const handleClose = useCallback(() => {
    if (isPushing) return
    clearCloseTimer()
    onClose()
  }, [isPushing, onClose, clearCloseTimer])

  // ESC ile kapatma
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, handleClose])

  const hasSensitiveFiles =
    !!project.sensitiveFilesFound?.length && !ignoreWarningBypassed

  const handlePushSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (hasSensitiveFiles || isPushing) return
    if (!commitMessage.trim()) return

    setIsPushing(true)
    setPushResult(null)
    try {
      const result = await onPush(project.path, commitMessage.trim())
      if (!mountedRef.current) return
      setPushResult(result)
      if (result.success) {
        clearCloseTimer()
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = null
          onClose()
        }, 1800)
      }
    } catch (err: any) {
      if (!mountedRef.current) return
      setPushResult({
        success: false,
        error: {
          title: 'Push Başarısız',
          message: err?.message || 'Beklenmeyen bir hata oluştu.',
          suggestions: [],
          rawStderr: '',
        },
      })
    } finally {
      if (mountedRef.current) setIsPushing(false)
    }
  }

  const handleAddEnv = async () => {
    const ok = await onAddEnvToGitIgnore(project.path)
    // Başarılıysa uyarıyı kapat; başarısızsa uyarı kalır (veri kaybı riski)
    if (ok) setIgnoreWarningBypassed(true)
  }

  // Push sonrası ilerleme adımı
  const stepOrder = ['validating', 'git_add', 'git_commit', 'git_push', 'completed'] as const
  const currentStepIndex = progress ? stepOrder.indexOf(progress.step as any) : -1

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-xl bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <ArrowUpRight className="w-5 h-5 text-amber-400" />
              <span>Değişiklikleri GitHub'a Gönder</span>
            </h2>
            <p className="text-xs text-slate-400 font-mono mt-0.5">
              {project.name} ({project.gitBranch || 'branch yok'})
            </p>
          </div>
          <button
            onClick={handleClose}
            disabled={isPushing}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors disabled:opacity-40"
            title="Kapat"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Hassas dosya uyarısı */}
          {hasSensitiveFiles && (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-2.5">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-rose-300 text-sm">Hassas Dosya Tespit Edildi!</h4>
                  <p className="text-rose-200/90 mt-1 leading-relaxed">
                    Projede hassas ortam değişkenleri veya gizli anahtarlar (
                    {project.sensitiveFilesFound.slice(0, 4).join(', ')}
                    {project.sensitiveFilesFound.length > 4 &&
                      ` +${project.sensitiveFilesFound.length - 4} dosya daha`}
                    ) bulundu. Bu dosyalar GitHub'a gönderilmemelidir.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 pt-1 pl-7">
                <button
                  type="button"
                  onClick={handleAddEnv}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shadow transition-colors"
                >
                  .gitignore'a Ekle (Önerilen)
                </button>
                <button
                  type="button"
                  onClick={() => setIgnoreWarningBypassed(true)}
                  className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-rose-300 text-xs transition-colors"
                >
                  Yine de Devam Et
                </button>
              </div>
            </div>
          )}

          {/* GitHub bağlantısı yok uyarısı */}
          {!project.hasRemote && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-2">
              <div className="flex items-start gap-2.5">
                <CloudOff className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-amber-300 text-sm">GitHub Bağlantısı Yok</h4>
                  <p className="text-amber-200/90 mt-1">
                    Bu projede tanımlı bir remote bulunmuyor. Push öncesinde projeyi bir GitHub deposuna
                    bağlamanız gerekiyor.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Remote'da fazladan commit varsa */}
          {project.behindCount > 0 && (
            <div className="p-4 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-xs flex items-start gap-2.5">
              <GitPullRequestArrow className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-cyan-300 text-sm">
                  Uzak depoda {project.behindCount} commit sizde yok
                </h4>
                <p className="text-cyan-200/90 mt-1">
                  Push sırasında uzak depodaki değişiklikler otomatik olarak alınıp (rebase) tekrar
                  denenecektir.
                </p>
              </div>
            </div>
          )}

          {/* Değişiklik listesi */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <FileCode className="w-4 h-4 text-indigo-400" />
                Pushlanacak Değişiklikler ({project.changesCount} dosya)
              </span>
              {project.aheadCount > 0 && (
                <span className="text-[11px] font-mono text-cyan-400 bg-cyan-500/10 px-2 py-0.5 rounded-md border border-cyan-500/20">
                  ↑ {project.aheadCount} commit önde
                </span>
              )}
            </div>

            <div className="bg-[#0b0f19] border border-white/[0.06] rounded-xl max-h-48 overflow-y-auto divide-y divide-white/[0.04] p-1 font-mono text-xs">
              {project.changedFiles.length === 0 ? (
                <div className="p-3 text-center text-slate-500 italic">
                  Çalışma alanında değişiklik yok.
                  {project.aheadCount > 0
                    ? ' Önceki commitler pushlanabilir.'
                    : project.hasRemote
                      ? ' Her şey güncel görünüyor.'
                      : ' Henüz hiçbir şey commit edilmedi.'}
                </div>
              ) : (
                project.changedFiles.map((file, idx) => {
                  const badge = getStatusBadgeInfo(file.status)
                  return (
                    <div
                      key={`${file.path}-${idx}`}
                      className="flex items-center justify-between gap-3 px-3 py-1.5 hover:bg-white/[0.02] text-slate-300"
                    >
                      <span className="truncate flex-1" title={file.path}>
                        {file.path}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 ${badge.color}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          {/* Gerçek Zamanlı İlerleme */}
          {isPushing && progress && (
            <div className="p-4 rounded-xl bg-indigo-950/40 border border-indigo-500/30 space-y-3">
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
              <div className="flex items-center justify-between text-[10px] text-slate-500">
                {['validating', 'git_add', 'git_commit', 'git_push', 'completed'].map((step, i) => (
                  <span
                    key={step}
                    className={
                      i <= currentStepIndex ? 'text-indigo-400 font-semibold' : 'text-slate-600'
                    }
                  >
                    {step === 'validating'
                      ? 'Kontrol'
                      : step === 'git_add'
                        ? 'Sahnele'
                        : step === 'git_commit'
                          ? 'Commit'
                          : step === 'git_push'
                            ? 'Push'
                            : 'Bitti'}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Başarı */}
          {pushResult?.success && (
            <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3">
              <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
              <div>
                <p className="font-bold text-sm">Başarıyla Pushlandı</p>
                <p className="text-emerald-200/80 mt-0.5">GitHub repository güncel.</p>
              </div>
            </div>
          )}

          {/* Hata */}
          {pushResult && !pushResult.success && pushResult.error && (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-2.5">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h4 className="font-bold text-rose-300 text-sm">
                    {pushResult.error.title || 'Push Başarısız Oldu'}
                  </h4>
                  <p className="text-rose-200/90 mt-1 leading-relaxed">
                    {pushResult.error.message || (typeof pushResult.error === 'string' ? pushResult.error : 'İşlem sırasında bir hata oluştu.')}
                  </p>
                  {pushResult.error.suggestions?.length > 0 && (
                    <ul className="list-disc list-inside mt-2 space-y-1 text-rose-300/80">
                      {pushResult.error.suggestions.map((sug: string, i: number) => (
                        <li key={i}>{sug}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {pushResult.error.rawStderr && (
                <div className="pt-2 border-t border-rose-500/20">
                  <button
                    type="button"
                    onClick={() => setShowRawError(!showRawError)}
                    className="text-[11px] text-rose-400 underline hover:text-rose-300 flex items-center gap-1"
                  >
                    <Terminal className="w-3 h-3" />
                    {showRawError ? 'Detayları Gizle' : 'Teknik Git Çıktısını Göster'}
                  </button>
                  {showRawError && (
                    <pre className="mt-2 p-2 bg-black/60 rounded text-[10px] font-mono text-rose-300 overflow-x-auto whitespace-pre-wrap max-h-36">
                      {pushResult.error.rawStderr}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Commit mesajı + aksiyonlar */}
          {!pushResult?.success && (
            <form onSubmit={handlePushSubmit} className="space-y-4 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Commit Mesajı
                </label>
                <input
                  type="text"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  placeholder="Değişiklikleri açıklayan bir mesaj girin..."
                  disabled={isPushing}
                  maxLength={200}
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500/50 transition-all font-sans"
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={isPushing}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  İptal
                </button>
                <button
                  type="submit"
                  disabled={isPushing || hasSensitiveFiles || !commitMessage.trim() || !project.hasRemote}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/20 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isPushing ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Pushlanıyor...</span>
                    </>
                  ) : (
                    <>
                      <ArrowUpRight className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>PUSH ET</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
