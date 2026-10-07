import React, { useState, useEffect } from 'react'
import {
  X,
  Settings,
  Key,
  FolderOpen,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ExternalLink,
  Laptop,
  Copy,
  LogOut,
} from 'lucide-react'
import { GithubIcon } from './GithubIcon'
import { AppSettings, GitHubUser, GitInstallInfo } from '../../electron/types'

interface SettingsModalProps {
  isOpen: boolean
  onClose: () => void
  settings: AppSettings
  currentUser: GitHubUser | null
  gitInfo: GitInstallInfo | null
  onSaveSettings: (newSettings: Partial<AppSettings>) => Promise<AppSettings>
  onVerifyToken: (token: string) => Promise<{ success: boolean; user?: GitHubUser; error?: string }>
  onDisconnectGitHub: () => Promise<boolean>
  onOpenExternal: (url: string) => void
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  currentUser,
  gitInfo,
  onSaveSettings,
  onVerifyToken,
  onDisconnectGitHub,
  onOpenExternal,
}) => {
  const [gitPath, setGitPath] = useState(settings.gitPath || 'git')
  const [tokenInput, setTokenInput] = useState('')
  const [autoScan, setAutoScan] = useState(settings.autoScanOnStartup ?? true)
  const [openBrowser, setOpenBrowser] = useState(settings.openBrowserAfterPush ?? false)
  const [defaultVisibility, setDefaultVisibility] = useState<'private' | 'public'>(settings.defaultVisibility || 'private')
  const [isVerifying, setIsVerifying] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [authSuccess, setAuthSuccess] = useState<string | null>(null)

  // Device flow state
  const [deviceFlowActive, setDeviceFlowActive] = useState(false)
  const [deviceCodeData, setDeviceCodeData] = useState<{ user_code?: string; verification_uri?: string; device_code?: string } | null>(null)
  const [isPollingDevice, setIsPollingDevice] = useState(false)

  useEffect(() => {
    if (isOpen) {
      setGitPath(settings.gitPath || 'git')
      setAutoScan(settings.autoScanOnStartup ?? true)
      setOpenBrowser(settings.openBrowserAfterPush ?? false)
      setDefaultVisibility(settings.defaultVisibility || 'private')
      setTokenInput('')
      setAuthError(null)
      setAuthSuccess(null)
      setDeviceFlowActive(false)
    }
  }, [isOpen, settings])

  if (!isOpen) return null

  const handleSaveGeneral = async () => {
    await onSaveSettings({
      gitPath,
      autoScanOnStartup: autoScan,
      openBrowserAfterPush: openBrowser,
      defaultVisibility,
    })
    onClose()
  }

  const handleVerifyToken = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!tokenInput.trim()) return

    setIsVerifying(true)
    setAuthError(null)
    setAuthSuccess(null)

    const res = await onVerifyToken(tokenInput.trim())
    setIsVerifying(false)

    if (res.success && res.user) {
      setAuthSuccess(`Giriş başarılı: @${res.user.login}`)
      setTokenInput('')
    } else {
      setAuthError(res.error || 'Token doğrulanamadı.')
    }
  }

  const handleStartDeviceFlow = async () => {
    setDeviceFlowActive(true)
    setAuthError(null)
    const result = await window.electronAPI.startDeviceFlow()
    if (result.success && result.device_code && result.user_code && result.verification_uri) {
      setDeviceCodeData(result)
      onOpenExternal(result.verification_uri)
      startPolling(result.device_code, result.interval || 5)
    } else {
      setAuthError(result.error || 'Device code alınamadı.')
      setDeviceFlowActive(false)
    }
  }

  const startPolling = async (deviceCode: string, intervalSec: number) => {
    setIsPollingDevice(true)
    const intervalMs = Math.max(intervalSec, 5) * 1000

    const timer = setInterval(async () => {
      const poll = await window.electronAPI.pollDeviceFlow(deviceCode)
      if (poll.status === 'success' && poll.user) {
        clearInterval(timer)
        setIsPollingDevice(false)
        setDeviceFlowActive(false)
        setAuthSuccess(`Giriş başarılı: @${poll.user.login}`)
      } else if (poll.status === 'expired' || poll.status === 'error') {
        clearInterval(timer)
        setIsPollingDevice(false)
        setAuthError(poll.error || 'Oturum açma süresi doldu.')
      }
    }, intervalMs)
  }

  const handleDisconnect = async () => {
    await onDisconnectGitHub()
    setAuthSuccess(null)
  }

  const openTokenPage = () => {
    onOpenExternal(
      'https://github.com/settings/tokens/new?scopes=repo,read:user,user:email&description=GitHub-Push-Manager-Desktop'
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-xl bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div className="flex items-center gap-2">
            <Settings className="w-5 h-5 text-indigo-400" />
            <h2 className="text-base font-bold text-white">Ayarlar</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 text-xs">
          {/* Section 1: GitHub Account */}
          <div className="space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2 border-b border-white/[0.06] pb-2">
              <GithubIcon className="w-4 h-4 text-indigo-400" />
              GitHub Hesabı
            </h3>

            {currentUser ? (
              <div className="p-4 rounded-xl bg-[#0b0f19] border border-emerald-500/30 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <img
                    src={currentUser.avatarUrl}
                    alt={currentUser.login}
                    className="w-10 h-10 rounded-full border border-emerald-500"
                  />
                  <div>
                    <div className="font-bold text-white text-sm flex items-center gap-2">
                      {currentUser.name}
                      <span className="font-normal text-slate-400 text-xs">(@{currentUser.login})</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-emerald-400 mt-0.5">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Bağlı • {currentUser.publicRepos} public / {currentUser.totalPrivateRepos} private repo</span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 font-medium transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Bağlantıyı Kes</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-slate-400 leading-relaxed">
                  Repository oluşturmak ve özel depolara push yapmak için GitHub hesabınızı bağlayın.
                  Token bilgisayarınızda Windows Credential Storage (DPAPI) ile güvenle saklanır.
                </p>

                {/* Token form */}
                <form onSubmit={handleVerifyToken} className="space-y-2.5">
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="Personal Access Token (ghp_... veya github_pat_...)"
                      disabled={isVerifying}
                      className="flex-1 bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                    />
                    <button
                      type="submit"
                      disabled={isVerifying || !tokenInput.trim()}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold transition-all disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                    >
                      {isVerifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Key className="w-4 h-4" />}
                      <span>Bağlan</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                    <button
                      type="button"
                      onClick={openTokenPage}
                      className="text-indigo-400 hover:text-indigo-300 flex items-center gap-1 underline"
                    >
                      <span>GitHub'da Yeni Token Oluştur (Otomatik İzinli)</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>

                    <button
                      type="button"
                      onClick={handleStartDeviceFlow}
                      disabled={deviceFlowActive}
                      className="text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-medium"
                    >
                      <Laptop className="w-3 h-3" />
                      <span>Tarayıcı ile Oturum Aç</span>
                    </button>
                  </div>
                </form>

                {/* Device code active banner */}
                {deviceFlowActive && deviceCodeData && (
                  <div className="p-3.5 rounded-xl bg-cyan-950/40 border border-cyan-500/30 text-cyan-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-xs">Tarayıcıda Doğrulama Kodu:</span>
                      <span className="font-mono text-base font-bold text-white bg-black/40 px-2.5 py-1 rounded-md border border-cyan-500/40 tracking-widest">
                        {deviceCodeData.user_code}
                      </span>
                    </div>
                    <p className="text-[11px] text-cyan-300/80">
                      GitHub sayfası açıldı. Kodu girip yetki verdikten sonra uygulama otomatik olarak bağlanacaktır...
                    </p>
                    {isPollingDevice && (
                      <div className="flex items-center gap-2 text-[11px] text-cyan-400">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Yetkilendirme bekleniyor...</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Status messages */}
                {authError && (
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{authError}</span>
                  </div>
                )}

                {authSuccess && (
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>{authSuccess}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Section 2: Git Configuration */}
          <div className="space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2 border-b border-white/[0.06] pb-2">
              <FolderOpen className="w-4 h-4 text-indigo-400" />
              Git Yapılandırması
            </h3>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Git Executable Yolu:
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={gitPath}
                  onChange={(e) => setGitPath(e.target.value)}
                  placeholder="git veya C:\Program Files\Git\cmd\git.exe"
                  className="flex-1 bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>
              {gitInfo && (
                <p className="text-[11px] text-slate-400 mt-1.5 flex items-center gap-1.5">
                  {gitInfo.installed ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Tespit Edilen Sürüm: Git v{gitInfo.version} ({gitInfo.path})</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                      <span className="text-rose-400">Git kurulu değil veya PATH üzerinde bulunamadı</span>
                    </>
                  )}
                </p>
              )}
            </div>
          </div>

          {/* Section 3: General Options */}
          <div className="space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2 border-b border-white/[0.06] pb-2">
              <Settings className="w-4 h-4 text-indigo-400" />
              Genel Tercihler
            </h3>

            <div className="space-y-2.5">
              <label className="flex items-center gap-3 cursor-pointer text-slate-300 hover:text-white">
                <input
                  type="checkbox"
                  checked={autoScan}
                  onChange={(e) => setAutoScan(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-700 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Uygulama açıldığında son seçilen klasörü otomatik tara</span>
              </label>

              <label className="flex items-center gap-3 cursor-pointer text-slate-300 hover:text-white">
                <input
                  type="checkbox"
                  checked={openBrowser}
                  onChange={(e) => setOpenBrowser(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-700 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Başarılı push sonrası GitHub repository'sini tarayıcıda aç</span>
              </label>

              <div className="pt-2">
                <span className="block text-slate-300 font-semibold mb-1">
                  Yeni Projelerde Varsayılan Görünürlük:
                </span>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                    <input
                      type="radio"
                      name="defaultVis"
                      checked={defaultVisibility === 'private'}
                      onChange={() => setDefaultVisibility('private')}
                      className="text-indigo-600"
                    />
                    <span>Private (Gizli)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                    <input
                      type="radio"
                      name="defaultVis"
                      checked={defaultVisibility === 'public'}
                      onChange={() => setDefaultVisibility('public')}
                      className="text-indigo-600"
                    />
                    <span>Public (Açık)</span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-white/[0.08] bg-[#131b2e]/60">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors"
          >
            Kapat
          </button>
          <button
            type="button"
            onClick={handleSaveGeneral}
            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-md"
          >
            Kaydet
          </button>
        </div>
      </div>
    </div>
  )
}
