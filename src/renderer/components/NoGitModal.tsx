import React from 'react'
import { AlertOctagon, Download, RefreshCw, ExternalLink } from 'lucide-react'

interface NoGitModalProps {
  isOpen: boolean
  onRetry: () => void
  onOpenDownload: () => void
  onOpenSettings?: () => void
}

export const NoGitModal: React.FC<NoGitModalProps> = ({
  isOpen,
  onRetry,
  onOpenDownload,
  onOpenSettings,
}) => {
  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
      <div className="relative w-full max-w-md bg-[#0f1626] border border-rose-500/40 rounded-2xl shadow-2xl p-6 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center mx-auto text-rose-400">
          <AlertOctagon className="w-6 h-6" />
        </div>

        <div>
          <h2 className="text-base font-bold text-white">Git Bulunamadı</h2>
          <p className="text-xs text-slate-300 mt-2 leading-relaxed">
            GitHub Push Manager'ın çalışabilmesi için <strong>Git</strong>'in bilgisayarınızda kurulu olması ve PATH üzerinden erişilebilir olması gerekmektedir. Farklı bir konumda kuruluysa Ayarlar'dan belirtebilirsiniz.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-2 pt-2">
          <button
            onClick={onOpenDownload}
            className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white font-bold text-xs shadow-lg shadow-indigo-600/30 transition-all"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Git'i İndir</span>
            <ExternalLink className="w-3 h-3 ml-0.5" />
          </button>
          {onOpenSettings && (
            <button
              onClick={onOpenSettings}
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-950/60 hover:bg-indigo-900/60 border border-indigo-500/30 text-indigo-300 text-xs font-semibold transition-colors"
            >
              Ayarları Aç
            </button>
          )}
          <button
            onClick={onRetry}
            className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Kontrol Et</span>
          </button>
        </div>
      </div>
    </div>
  )
}
