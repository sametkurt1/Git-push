import React, { useState, useEffect } from 'react'
import { X, Link2, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react'
import { Project, GitHubUser } from '../../electron/types'

interface ConnectRepoModalProps {
  project: Project
  currentUser: GitHubUser | null
  isOpen: boolean
  onClose: () => void
  onConnectRemote: (projectPath: string, remoteUrl: string) => Promise<boolean>
}

export const ConnectRepoModal: React.FC<ConnectRepoModalProps> = ({
  project,
  currentUser,
  isOpen,
  onClose,
  onConnectRemote,
}) => {
  const [remoteUrl, setRemoteUrl] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isSuccess, setIsSuccess] = useState(false)

  useEffect(() => {
    if (isOpen) {
      if (project.mismatchDetails?.suggestedRepo) {
        setRemoteUrl(`https://github.com/${project.mismatchDetails.suggestedRepo}.git`)
      } else if (currentUser) {
        setRemoteUrl(`https://github.com/${currentUser.login}/${project.name}.git`)
      } else {
        setRemoteUrl('')
      }
      setIsSubmitting(false)
      setIsSuccess(false)
    }
  }, [isOpen, project, currentUser])

  if (!isOpen) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!remoteUrl.trim()) return

    setIsSubmitting(true)
    const success = await onConnectRemote(project.path, remoteUrl.trim())
    setIsSubmitting(false)
    if (success) {
      setIsSuccess(true)
      setTimeout(() => {
        onClose()
      }, 1500)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-md bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Link2 className="w-5 h-5 text-indigo-400" />
              <span>GitHub Remote Bağlantısı</span>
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

        {/* Content */}
        <div className="p-6 space-y-4">
          {project.mismatchDetails && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-300">GitHub Bağlantısı Tespit Edildi</p>
                  <p className="text-amber-200/90 mt-1">
                    Yerel remote: <span className="font-mono">{project.mismatchDetails.localRemote || 'Yok'}</span>
                  </p>
                  <p className="text-amber-200/90">
                    Önerilen GitHub repo: <span className="font-mono text-cyan-300">{project.mismatchDetails.suggestedRepo}</span>
                  </p>
                </div>
              </div>
            </div>
          )}

          {isSuccess ? (
            <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3">
              <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
              <div>
                <p className="font-bold text-sm">✓ Remote Başarıyla Bağlandı</p>
                <p className="text-emerald-200/80 mt-0.5">Proje artık GitHub deposuna bağlı.</p>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  GitHub Repository Remote URL (HTTPS / SSH)
                </label>
                <input
                  type="text"
                  value={remoteUrl}
                  onChange={(e) => setRemoteUrl(e.target.value)}
                  placeholder="https://github.com/username/project.git"
                  required
                  disabled={isSubmitting}
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono transition-all"
                />
              </div>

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
                  disabled={isSubmitting || !remoteUrl.trim()}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white font-bold text-xs shadow-lg shadow-indigo-600/30 active:scale-[0.98] transition-all disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Bağlanıyor...</span>
                    </>
                  ) : (
                    <span>Bağlantıyı Kaydet</span>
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
