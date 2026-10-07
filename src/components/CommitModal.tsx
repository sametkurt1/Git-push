import React, { useState, useEffect } from 'react'
import {
  X,
  ArrowUpRight,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  FileCode,
  Terminal,
} from 'lucide-react'
import { Project, PushStepProgress } from '../../electron/types'
import { getStatusBadgeInfo } from '../utils/formatters'

interface CommitModalProps {
  project: Project
  isOpen: boolean
  onClose: () => void
  onPush: (projectPath: string, commitMessage: string) => Promise<{ success: boolean; error?: any }>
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
  const [pushResult, setPushResult] = useState<{ success: boolean; error?: any } | null>(null)
  const [showRawError, setShowRawError] = useState(false)

  useEffect(() => {
    if (isOpen) {
      setCommitMessage(`Update ${project.name}`)
      setIgnoreWarningBypassed(false)
      setIsPushing(false)
      setPushResult(null)
      setShowRawError(false)
    }
  }, [isOpen, project])

  if (!isOpen) return null

  const hasSensitiveFiles =
    project.sensitiveFilesFound && project.sensitiveFilesFound.length > 0 && !ignoreWarningBypassed

  const handlePushSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (hasSensitiveFiles) return

    setIsPushing(true)
    setPushResult(null)
    const result = await onPush(project.path, commitMessage)
    setPushResult(result)
    setIsPushing(false)
    if (result.success) {
      // Auto close after 1.8s
      setTimeout(() => {
        onClose()
      }, 1800)
    }
  }

  const handleAddEnv = async () => {
    await onAddEnvToGitIgnore(project.path)
    setIgnoreWarningBypassed(true)
  }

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
            <p className="text-xs text-slate-400 font-mono mt-0.5">{project.name} ({project.gitBranch || 'main'})</p>
          </div>
          <button
            onClick={onClose}
            disabled={isPushing}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Sensitive files warning banner */}
          {hasSensitiveFiles && (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-2.5">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-rose-300 text-sm">⚠ Hassas Dosya Tespit Edildi!</h4>
                  <p className="text-rose-200/90 mt-1 leading-relaxed">
                    Projede hassas ortam değişkenleri veya gizli anahtarlar ({project.sensitiveFilesFound.join(', ')}) bulundu.
                    Bu dosyalar GitHub'a gönderilmemelidir.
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

          {/* Changed files summary */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <FileCode className="w-4 h-4 text-indigo-400" />
                Pushlanacak Değişiklikler ({project.changedFiles.length} dosya)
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
                  İşlenmemiş çalışma alanı değişikliği yok (önceki commitler pushlanabilir).
                </div>
              ) : (
                project.changedFiles.map((file, idx) => {
                  const badge = getStatusBadgeInfo(file.status)
                  return (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-3 px-3 py-1.5 hover:bg-white/[0.02] text-slate-300"
                    >
                      <span className="truncate flex-1" title={file.path}>
                        {file.path}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 ${badge.color}`}
                      >
                        {file.status} {badge.label}
                      </span>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          {/* Real-time Push Status Visualization */}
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
            </div>
          )}

          {/* Success state */}
          {pushResult?.success && (
            <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3">
              <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
              <div>
                <p className="font-bold text-sm">✓ Başarıyla Pushlandı</p>
                <p className="text-emerald-200/80 mt-0.5">GitHub repository güncel.</p>
              </div>
            </div>
          )}

          {/* Error state */}
          {pushResult && !pushResult.success && pushResult.error && (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs space-y-2.5">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h4 className="font-bold text-rose-300 text-sm">{pushResult.error.title || 'Push Başarısız Oldu'}</h4>
                  <p className="text-rose-200/90 mt-1 leading-relaxed">
                    {pushResult.error.message}
                  </p>
                  {pushResult.error.suggestions && (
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

          {/* Commit Message input */}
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
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500/50 transition-all font-sans"
                  required
                />
              </div>

              {/* Actions */}
              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isPushing}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors"
                >
                  İptal
                </button>
                <button
                  type="submit"
                  disabled={isPushing || hasSensitiveFiles || !commitMessage.trim()}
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
