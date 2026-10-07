import React, { useState } from 'react'
import { X, UploadCloud, AlertTriangle, CheckCircle2, Loader2, ArrowRight } from 'lucide-react'
import { Project } from '../../electron/types'

interface PushAllModalProps {
  projectsToPush: Project[]
  isOpen: boolean
  onClose: () => void
  onConfirmPushAll: (projects: Project[], commitMessage: string) => Promise<void>
}

export const PushAllModal: React.FC<PushAllModalProps> = ({
  projectsToPush,
  isOpen,
  onClose,
  onConfirmPushAll,
}) => {
  const [commitMessage, setCommitMessage] = useState('Update projects')
  const [isProcessing, setIsProcessing] = useState(false)

  if (!isOpen) return null

  const handleConfirm = async () => {
    setIsProcessing(true)
    await onConfirmPushAll(projectsToPush, commitMessage)
    setIsProcessing(false)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-md bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <UploadCloud className="w-5 h-5 text-amber-400" />
            <span>Tüm Değişiklikleri Pushla</span>
          </h2>
          <button
            onClick={onClose}
            disabled={isProcessing}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-4 text-xs">
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-amber-300">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{projectsToPush.length} proje için toplu push yapılacak</span>
            </div>
            <p className="text-amber-200/90 leading-relaxed">
              Bu işlem seçilen tüm projelerde değişiklikleri sahneleyecek, commit oluşturacak ve GitHub'a pushlayacaktır.
            </p>
          </div>

          <div>
            <label className="block font-semibold text-slate-300 mb-1.5">
              Etkilenecek Projeler ({projectsToPush.length})
            </label>
            <div className="bg-[#0b0f19] border border-white/[0.06] rounded-xl max-h-36 overflow-y-auto divide-y divide-white/[0.04] p-1 font-mono">
              {projectsToPush.map((p) => (
                <div key={p.path} className="px-3 py-1.5 flex items-center justify-between text-slate-300">
                  <span className="truncate">{p.name}</span>
                  <span className="text-[11px] text-amber-400 shrink-0 font-sans">
                    {p.changesCount} değişiklik
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-300 mb-1.5">
              Ortak Commit Mesajı
            </label>
            <input
              type="text"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              disabled={isProcessing}
              className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-sans"
            />
          </div>

          {/* Action buttons */}
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isProcessing}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition-colors"
            >
              İptal
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={isProcessing || !commitMessage.trim()}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold shadow-lg shadow-amber-500/20 active:scale-[0.98] transition-all disabled:opacity-50"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Pushlanıyor...</span>
                </>
              ) : (
                <>
                  <span>Devam Et ve Pushla</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
