import React, { useState } from 'react'
import { UploadCloud, AlertTriangle, CheckCircle2, XCircle, Loader2, ArrowRight } from 'lucide-react'
import { Project } from '../../electron/types'

interface PushAllModalProps {
  projectsToPush: Project[]
  isOpen: boolean
  onClose: () => void
  onConfirmPushAll: (
    projects: Project[],
    commitMessage: string
  ) => Promise<{ successCount: number; failures: string[] }>
}

interface PushAllResult {
  successCount: number
  failures: string[]
}

export const PushAllModal: React.FC<PushAllModalProps> = ({
  projectsToPush,
  isOpen,
  onClose,
  onConfirmPushAll,
}) => {
  const [commitMessage, setCommitMessage] = useState('Update projects')
  const [isProcessing, setIsProcessing] = useState(false)
  const [result, setResult] = useState<PushAllResult | null>(null)
  const [currentIndex, setCurrentIndex] = useState(0)

  if (!isOpen) return null

  const handleClose = () => {
    if (isProcessing) return
    setResult(null)
    setCurrentIndex(0)
    onClose()
  }

  const handleConfirm = async () => {
    if (!commitMessage.trim() || isProcessing) return
    setIsProcessing(true)
    setResult(null)
    setCurrentIndex(0)

    // İlerleme göstergesi için sıralı çalış
    let index = 0
    const ticker = setInterval(() => {
      index += 1
      setCurrentIndex(Math.min(index, projectsToPush.length))
    }, 400)

    try {
      const res = await onConfirmPushAll(projectsToPush, commitMessage.trim())
      setResult(res)
    } catch (err) {
      setResult({ successCount: 0, failures: projectsToPush.map((p) => p.name) })
    } finally {
      clearInterval(ticker)
      setIsProcessing(false)
      setCurrentIndex(projectsToPush.length)
    }
  }

  const allSucceeded = result !== null && result.failures.length === 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-md bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <UploadCloud className="w-5 h-5 text-amber-400" />
            <span>Tüm Değişiklikleri Pushla</span>
          </h2>
          <button
            onClick={handleClose}
            disabled={isProcessing}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors disabled:opacity-40"
          >
            <XCircle className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-xs overflow-y-auto">
          {result ? (
            <>
              <div
                className={`p-4 rounded-xl border text-xs space-y-2 ${
                  allSucceeded
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                }`}
              >
                <div className="flex items-center gap-2 font-bold">
                  {allSucceeded ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-amber-400" />
                  )}
                  <span className="text-sm">
                    {result.successCount} başarılı
                    {result.failures.length > 0 && `, ${result.failures.length} başarısız`}
                  </span>
                </div>
                {result.failures.length > 0 && (
                  <div className="pt-1">
                    <p className="text-amber-200/90 mb-1">Başarısız projeler:</p>
                    <ul className="list-disc list-inside space-y-0.5 text-amber-200/80">
                      {result.failures.map((name) => (
                        <li key={name}>{name}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <button
                onClick={handleClose}
                className="w-full px-5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition-colors"
              >
                Kapat
              </button>
            </>
          ) : (
            <>
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 space-y-2">
                <div className="flex items-center gap-2 font-semibold text-amber-300">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>{projectsToPush.length} proje için toplu push yapılacak</span>
                </div>
                <p className="text-amber-200/90 leading-relaxed">
                  Her projede değişiklikler sahnelenecek, commit oluşturulacak ve GitHub'a gönderilecek.
                  İşlemler sırayla yapılır.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-300 mb-1.5">
                  Etkilenecek Projeler ({projectsToPush.length})
                </label>
                <div className="bg-[#0b0f19] border border-white/[0.06] rounded-xl max-h-36 overflow-y-auto divide-y divide-white/[0.04] p-1 font-mono">
                  {projectsToPush.map((p, i) => (
                    <div
                      key={p.path}
                      className={`px-3 py-1.5 flex items-center justify-between text-slate-300 transition-colors ${
                        isProcessing && i < currentIndex ? 'opacity-40' : ''
                      } ${isProcessing && i === currentIndex ? 'bg-white/[0.04]' : ''}`}
                    >
                      <span className="truncate flex items-center gap-2">
                        {isProcessing && i < currentIndex ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                        ) : null}
                        {p.name}
                      </span>
                      <span className="text-[11px] text-amber-400 shrink-0 font-sans">
                        {p.changesCount > 0
                          ? `${p.changesCount} değişiklik`
                          : `${p.aheadCount} commit`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-300 mb-1.5">Ortak Commit Mesajı</label>
                <input
                  type="text"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  maxLength={200}
                  disabled={isProcessing}
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-sans disabled:opacity-60"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={isProcessing}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition-colors disabled:opacity-50"
                >
                  İptal
                </button>
                <button
                  type="button"
                  onClick={handleConfirm}
                  disabled={isProcessing || !commitMessage.trim() || projectsToPush.length === 0}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/20 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>
                        Pushlanıyor... ({Math.min(currentIndex, projectsToPush.length)}/
                        {projectsToPush.length})
                      </span>
                    </>
                  ) : (
                    <>
                      <span>Devam Et ve Pushla</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
