import React, { useState, useEffect } from 'react'
import { X, Link2, AlertTriangle, CheckCircle2, Loader2, Terminal } from 'lucide-react'
import { Project, GitHubUser } from '../../electron/types'
import type { FormattedGitError } from '../../electron/preload'

interface ConnectRepoModalProps {
  project: Project
  currentUser: GitHubUser | null
  isOpen: boolean
  onClose: () => void
  onConnectRemote: (
    projectPath: string,
    remoteUrl: string,
    pushAfterConnect?: boolean
  ) => Promise<{ success: boolean; error?: FormattedGitError }>
}

function sanitizeProjectName(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .replace(/^[._-]+|[._-]+$/g, '')
}

export const ConnectRepoModal: React.FC<ConnectRepoModalProps> = ({
  project,
  currentUser,
  isOpen,
  onClose,
  onConnectRemote,
}) => {
  const [remoteUrl, setRemoteUrl] = useState('')
  const [pushAfterConnect, setPushAfterConnect] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isSuccess, setIsSuccess] = useState(false)
  const [error, setError] = useState<FormattedGitError | null>(null)
  const [urlError, setUrlError] = useState<string | null>(null)

  const projectPath = project.path
  useEffect(() => {
    if (!isOpen) return
    const cleanName = sanitizeProjectName(project.name)
    if (project.mismatchDetails?.suggestedRepo) {
      setRemoteUrl(`https://github.com/${project.mismatchDetails.suggestedRepo.replace(/\s+/g, '-')}.git`)
    } else if (currentUser) {
      setRemoteUrl(`https://github.com/${currentUser.login}/${cleanName}.git`)
    } else {
      setRemoteUrl('')
    }
    setPushAfterConnect(true)
    setIsSubmitting(false)
    setIsSuccess(false)
    setError(null)
    setUrlError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, projectPath, currentUser?.login])

  const validateUrl = (): boolean => {
    const url = remoteUrl.trim()
    if (!url) {
      setUrlError('Remote URL gerekli.')
      return false
    }
    const isHttps = /^https:\/\/[^\s]+\/[^\s]+/i.test(url)
    const isSsh = /^(git@|ssh:\/\/|git:\/\/)/i.test(url)
    if (!isHttps && !isSsh) {
      setUrlError(
        'Geçersiz format. Örnek: https://github.com/kullanici/proje.git veya git@github.com:kullanici/proje.git'
      )
      return false
    }
    return true
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!validateUrl()) return

    setIsSubmitting(true)
    setError(null)
    setUrlError(null)

    try {
      const res = await onConnectRemote(project.path, remoteUrl.trim(), pushAfterConnect)
      if (res.success) {
        setIsSuccess(true)
        window.setTimeout(() => onClose(), 1500)
      } else {
        setError(res.error ?? null)
      }
    } catch (err: any) {
      setError({
        title: 'Bağlantı Hatası',
        message: err?.message || 'Beklenmeyen bir hata oluştu.',
        suggestions: [],
        rawStderr: '',
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!isOpen) return null

  const handleClose = () => {
    if (isSubmitting) return
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-md bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Link2 className="w-5 h-5 text-indigo-400" />
              <span>GitHub Remote Bağlantısı</span>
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
          {project.mismatchDetails && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-300">GitHub Bağlantısı Tespit Edildi</p>
                  <p className="text-amber-200/90 mt-1">
                    Yerel remote:{' '}
                    <span className="font-mono break-all">
                      {project.mismatchDetails.localRemote || 'Yok'}
                    </span>
                  </p>
                  <p className="text-amber-200/90">
                    Önerilen GitHub repo:{' '}
                    <span className="font-mono text-cyan-300">{project.mismatchDetails.suggestedRepo}</span>
                  </p>
                </div>
              </div>
            </div>
          )}

          {project.remoteUrl && (
            <div className="p-3 rounded-xl bg-slate-900/60 border border-white/[0.06] text-xs">
              <p className="text-slate-400 mb-1">Mevcut remote:</p>
              <p className="font-mono text-slate-300 break-all">{project.remoteUrl}</p>
            </div>
          )}

          {isSuccess ? (
            <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3">
              <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
              <div>
                <p className="font-bold text-sm">Remote Başarıyla Bağlandı</p>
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
                  onChange={(e) => {
                    setRemoteUrl(e.target.value)
                    if (urlError) setUrlError(null)
                  }}
                  placeholder="https://github.com/username/project.git"
                  required
                  disabled={isSubmitting}
                  className={`w-full bg-[#0b0f19] border focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono transition-all ${
                    urlError ? 'border-rose-500/60' : 'border-white/[0.1]'
                  }`}
                />
                {urlError && <p className="text-[11px] text-rose-400 mt-1">{urlError}</p>}
              </div>

              <label className="flex items-center gap-2.5 cursor-pointer text-xs text-slate-300 select-none p-2.5 rounded-xl bg-slate-900/60 border border-white/[0.06] hover:bg-slate-900 transition-colors">
                <input
                  type="checkbox"
                  checked={pushAfterConnect}
                  onChange={(e) => setPushAfterConnect(e.target.checked)}
                  disabled={isSubmitting}
                  className="w-4 h-4 rounded text-indigo-500 bg-slate-950 border-slate-700 focus:ring-0"
                />
                <span>Bağlandıktan sonra yerel projeyi hemen GitHub'a pushla</span>
              </label>

              {!pushAfterConnect && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <p>
                    Push yapılmadan yalnızca bağlantı kaydedilir. Boş bir depoda ilk commit olmadığı
                    için GitHub "boş repository" hatası verebilir; bu durumda projeyi pushladıktan sonra
                    tekrar deneyin.
                  </p>
                </div>
              )}

              {error && (
                <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs">
                  <h5 className="font-bold text-rose-300 text-sm">{error.title || 'Hata Oluştu'}</h5>
                  <p className="text-rose-200/90 mt-1">{error.message}</p>
                  {error.suggestions?.length > 0 && (
                    <ul className="list-disc list-inside mt-1.5 text-rose-300/80 space-y-0.5">
                      {error.suggestions.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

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
                  disabled={isSubmitting || !remoteUrl.trim()}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white font-bold text-xs shadow-lg shadow-indigo-600/30 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{pushAfterConnect ? 'Bağlanıyor ve Pushlanıyor...' : 'Bağlanıyor...'}</span>
                    </>
                  ) : (
                    <span>{pushAfterConnect ? 'Bağla ve Pushla' : 'Bağlantıyı Kaydet'}</span>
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
