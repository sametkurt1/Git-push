import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  X,
  ArrowDownLeft,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Terminal,
  ShieldCheck,
  GitPullRequestArrow,
  GitBranch,
} from 'lucide-react'
import { Project, PullStepProgress, IncomingCommit } from '../../shared/types'
import type { FormattedGitError } from '../../shared/types'

interface PullModalProps {
  project: Project
  isOpen: boolean
  onClose: () => void
  onPull: (
    projectPath: string
  ) => Promise<{ success: boolean; message?: string; error?: FormattedGitError; rawOutput?: string }>
  progress?: PullStepProgress | null
  autoStart?: boolean
}

export const PullModal: React.FC<PullModalProps> = ({
  project,
  isOpen,
  onClose,
  onPull,
  progress,
  autoStart = false,
}) => {
  const [isPulling, setIsPulling] = useState(false)
  const [isLoadingCommits, setIsLoadingCommits] = useState(false)
  const [incomingCommits, setIncomingCommits] = useState<IncomingCommit[]>([])
  const [pullResult, setPullResult] = useState<{
    success: boolean
    message?: string
    error?: FormattedGitError
  } | null>(null)
  const [showRawOutput, setShowRawOutput] = useState(false)

  const projectPath = project.path
  const closeTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const scheduleClose = useCallback(() => {
    clearCloseTimer()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, 1800)
  }, [clearCloseTimer, onClose])

  const executePull = useCallback(async () => {
    setIsPulling(true)
    setPullResult(null)

    try {
      const res = await onPull(projectPath)
      if (!mountedRef.current) return
      setPullResult(res)
      if (res.success) {
        scheduleClose()
      }
    } catch (err: any) {
      if (!mountedRef.current) return
      setPullResult({
        success: false,
        error: {
          title: 'Pull Başarısız Oldu',
          message: err?.message || 'Uzak depodan değişiklikler çekilemedi.',
          suggestions: [],
          rawStderr: '',
        },
      })
    } finally {
      if (mountedRef.current) setIsPulling(false)
    }
  }, [onPull, projectPath, scheduleClose])

  // onClose inline bir fonksiyon olduğu için her App render'ında değişebilir.
  // Effect'in yeniden çalışıp aynı pull'u iki kez başlatmasını önlemek için
  // güncel callback'i ref üzerinden kullan.
  const executePullRef = useRef(executePull)
  useEffect(() => {
    executePullRef.current = executePull
  }, [executePull])

  // Modal açıldığında sıfırla ve yeni commitleri yükle
  useEffect(() => {
    clearCloseTimer()
    if (!isOpen) return

    setIsPulling(false)
    setPullResult(null)
    setShowRawOutput(false)
    setIncomingCommits([])

    if (autoStart) {
      executePullRef.current()
      return
    }

    let cancelled = false
    setIsLoadingCommits(true)

    window.electronAPI
      .getIncomingCommits(projectPath)
      .then((commits) => {
        if (!cancelled) {
          setIncomingCommits(commits)
        }
      })
      .catch((e) => {
        console.warn('Incoming commits alınamadı:', e)
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingCommits(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [isOpen, projectPath, autoStart, clearCloseTimer])

  // Modal kapanırken/başka projeye geçerken bekleyen otomatik kapatma zamanlayıcısını
  // temizle ve devam eden isteğin unmounted bileşene state yazmasını engelle.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearCloseTimer()
    }
  }, [clearCloseTimer])

  const handleClose = useCallback(() => {
    if (isPulling) return
    clearCloseTimer()
    onClose()
  }, [isPulling, onClose, clearCloseTimer])

  // ESC tuşu ile kapatma
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, handleClose])

  const handlePullSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isPulling) return
    await executePull()
  }

  const handleOpenTerminal = () => {
    window.electronAPI.openTerminal(project.path).catch(() => {})
  }

  if (!isOpen) return null

  const stepOrder = ['validating', 'git_fetch', 'git_pull', 'completed'] as const
  const currentStepIndex = progress ? stepOrder.indexOf(progress.step as any) : -1

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-xl bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <ArrowDownLeft className="w-5 h-5 text-cyan-400" />
              <span>GitHub'dan Güncellemeleri Çek (Pull)</span>
            </h2>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-xs text-slate-300 font-semibold">{project.name}</span>
              <span className="text-slate-500">•</span>
              <span className="text-xs text-slate-400 font-mono flex items-center gap-1">
                <GitBranch className="w-3 h-3 text-slate-400" />
                {project.gitBranch || 'main'}
              </span>
              {project.githubOwner && project.githubRepo && (
                <>
                  <span className="text-slate-500">•</span>
                  <span className="text-xs text-slate-400 font-mono">
                    {project.githubOwner}/{project.githubRepo}
                  </span>
                </>
              )}
            </div>
          </div>
          <button
            onClick={handleClose}
            disabled={isPulling}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors disabled:opacity-40"
            title="Kapat"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Durum / Yeni commit bilgisi */}
          {isLoadingCommits ? (
            <div className="p-4 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center gap-3 text-cyan-300 text-xs">
              <Loader2 className="w-4 h-4 animate-spin text-cyan-400 shrink-0" />
              <span>GitHub'daki yeni commitler taranıyor...</span>
            </div>
          ) : incomingCommits.length > 0 ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-cyan-300">
                <span className="flex items-center gap-1.5">
                  <GitPullRequestArrow className="w-4 h-4 text-cyan-400" />
                  GitHub'da {incomingCommits.length} Yeni Commit Tespit Edildi
                </span>
                <span className="text-[11px] text-slate-400">Çekilmeye hazır</span>
              </div>

              <div className="max-h-48 overflow-y-auto rounded-xl bg-[#0a0f1d] border border-white/[0.06] p-2 space-y-1.5 divide-y divide-white/[0.04]">
                {incomingCommits.map((c) => (
                  <div key={c.hash} className="pt-1.5 first:pt-0 flex items-start gap-2.5 text-xs">
                    <span className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-cyan-950 text-cyan-300 border border-cyan-800/60 shrink-0">
                      {c.hash}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-slate-200 font-medium truncate" title={c.message}>
                        {c.message}
                      </p>
                      <p className="text-[10px] text-slate-500 mt-0.5">
                        {c.author} • {c.relativeTime}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : project.behindCount > 0 ? (
            <div className="p-3.5 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-start gap-2.5 text-xs text-cyan-200">
              <GitPullRequestArrow className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-cyan-100">
                  Uzak depoda {project.behindCount} yeni commit bulunuyor.
                </p>
                <p className="text-cyan-300/80 mt-0.5 text-[11px]">
                  Bu versiyonu çekerek yerel projenizi GitHub'daki son haline güncelleyebilirsiniz.
                </p>
              </div>
            </div>
          ) : (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-start gap-2.5 text-xs text-emerald-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-emerald-100">Depo şu anda güncel görünüyor.</p>
                <p className="text-emerald-300/80 mt-0.5 text-[11px]">
                  Yine de uzak depodaki en son değişiklikleri çekip yerel dalınızı senkronize edebilirsiniz.
                </p>
              </div>
            </div>
          )}

          {/* Autostash güvencesi uyarısı */}
          {project.changesCount > 0 && (
            <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-start gap-2.5 text-xs text-indigo-200">
              <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
              <div className="text-[11px] leading-relaxed">
                <span className="font-semibold text-indigo-100">
                  Yerel {project.changesCount} değişiklik koruma altında (Autostash):
                </span>{' '}
                Çalışma alanınızdaki kaydedilmemiş dosyalarınız işlem süresince geçici olarak saklanacak ve
                çekme bittiğinde otomatik geri yüklenecektir.
              </div>
            </div>
          )}

          {/* Diverged durumu uyarısı */}
          {project.status === 'diverged' && (
            <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/30 flex items-start gap-2.5 text-xs text-orange-200">
              <AlertTriangle className="w-4 h-4 text-orange-400 shrink-0 mt-0.5" />
              <div className="text-[11px] leading-relaxed">
                <span className="font-semibold text-orange-100">
                  Çatallanmış Durum ({project.aheadCount} önde, {project.behindCount} geride):
                </span>{' '}
                Yerel commitleriniz rebase yöntemi ile uzak depodan gelen yeni commitlerin üzerine güvenle
                aktarılacaktır.
              </div>
            </div>
          )}

          {/* İlerleme Çubuğu */}
          {isPulling && progress && (
            <div className="p-4 rounded-xl bg-[#0a0f1d] border border-white/[0.08] space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-cyan-300 font-medium flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {progress.message}
                </span>
                <span className="font-mono text-slate-400 text-[11px]">%{progress.percent}</span>
              </div>

              <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-cyan-500 to-blue-500 transition-all duration-300 ease-out"
                  style={{ width: `${Math.max(5, progress.percent)}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-[10px] text-slate-500 pt-1 border-t border-white/[0.04]">
                <span className={currentStepIndex >= 0 ? 'text-cyan-400 font-semibold' : ''}>Doğrulama</span>
                <span>→</span>
                <span className={currentStepIndex >= 1 ? 'text-cyan-400 font-semibold' : ''}>Fetch (Uzak)</span>
                <span>→</span>
                <span className={currentStepIndex >= 2 ? 'text-cyan-400 font-semibold' : ''}>Pull (Birleştir)</span>
                <span>→</span>
                <span className={currentStepIndex >= 3 ? 'text-emerald-400 font-semibold' : ''}>Tamamlandı</span>
              </div>
            </div>
          )}

          {/* Sonuç: Başarı */}
          {pullResult?.success && (
            <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs flex items-start gap-3 animate-fade-in">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-emerald-100 text-sm">Güncelleme Başarılı!</h4>
                <p className="mt-1 leading-relaxed text-emerald-200/90">
                  {pullResult.message || 'Uzak depodaki son versiyon yerel çalışma alanınıza başarıyla aktarıldı.'}
                </p>
              </div>
            </div>
          )}

          {/* Sonuç: Hata */}
          {pullResult && !pullResult.success && pullResult.error && (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-3 animate-fade-in">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <h4 className="font-bold text-rose-100 text-sm">{pullResult.error.title}</h4>
                  <p className="mt-1 leading-relaxed text-rose-200/90">{pullResult.error.message}</p>
                </div>
              </div>

              {pullResult.error.suggestions?.length > 0 && (
                <div className="p-2.5 rounded-lg bg-black/30 border border-rose-500/20 text-[11px] space-y-1">
                  <span className="font-semibold text-rose-300">Öneriler:</span>
                  <ul className="list-disc list-inside space-y-0.5 text-slate-300">
                    {pullResult.error.suggestions.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleOpenTerminal}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white font-medium text-xs transition-colors"
                >
                  <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Terminalde İncele</span>
                </button>

                {pullResult.error.rawStderr && (
                  <button
                    type="button"
                    onClick={() => setShowRawOutput((prev) => !prev)}
                    className="text-[11px] text-slate-400 hover:text-slate-200 underline ml-auto"
                  >
                    {showRawOutput ? 'Teknik çıktıyı gizle' : 'Teknik çıktıyı gör'}
                  </button>
                )}
              </div>

              {showRawOutput && pullResult.error.rawStderr && (
                <pre className="p-2.5 rounded-lg bg-black/60 font-mono text-[10px] text-rose-200 overflow-x-auto max-h-32 whitespace-pre-wrap">
                  {pullResult.error.rawStderr}
                </pre>
              )}
            </div>
          )}
        </div>

        {/* Footer Buttons */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-white/[0.08] bg-[#131b2e]/60">
          <button
            type="button"
            onClick={handleClose}
            disabled={isPulling}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-300 hover:text-white hover:bg-white/[0.06] transition-colors disabled:opacity-40"
          >
            {pullResult?.success ? 'Kapat' : 'Vazgeç'}
          </button>

          <button
            type="button"
            onClick={handlePullSubmit}
            disabled={isPulling}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white font-bold text-xs shadow-lg shadow-cyan-600/25 active:scale-[0.98] transition-all disabled:opacity-50"
          >
            {isPulling ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Çekiliyor...</span>
              </>
            ) : (
              <>
                <ArrowDownLeft className="w-4 h-4 stroke-[2.5]" />
                <span>
                  {incomingCommits.length > 0
                    ? `GÜNCELLEMELERİ ÇEK (${incomingCommits.length} COMMIT)`
                    : project.behindCount > 0
                      ? `GÜNCELLEMELERİ ÇEK (${project.behindCount} COMMIT)`
                      : 'GÜNCELLEMELERİ ÇEK (PULL)'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
