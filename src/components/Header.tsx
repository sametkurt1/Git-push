import React from 'react'
import { FolderOpen, Plus, RefreshCw, History, Settings, Search, GitBranch } from 'lucide-react'
import { GithubIcon } from './GithubIcon'
import { GitHubUser } from '../../electron/types'

interface HeaderProps {
  user: GitHubUser | null
  searchTerm: string
  onSearchChange: (value: string) => void
  onSelectDirectory: () => void
  onAddSingleProject: () => void
  onOpenGitHubRepos: () => void
  onRefresh: () => void
  isRefreshing: boolean
  onOpenHistory: () => void
  onOpenSettings: () => void
  onOpenAuth: () => void
  currentPath: string
}

export const Header: React.FC<HeaderProps> = ({
  user,
  searchTerm,
  onSearchChange,
  onSelectDirectory,
  onAddSingleProject,
  onOpenGitHubRepos,
  onRefresh,
  isRefreshing,
  onOpenHistory,
  onOpenSettings,
  onOpenAuth,
  currentPath,
}) => {
  return (
    <header className="sticky top-0 z-30 bg-[#0d121f]/95 backdrop-blur-md border-b border-white/[0.08] px-6 py-3.5 shadow-xl">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        {/* Brand & Active Directory */}
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-indigo-600 via-indigo-500 to-cyan-400 p-[1px] shadow-lg shadow-indigo-500/20">
            <div className="h-full w-full bg-[#0b0f17] rounded-[11px] flex items-center justify-center">
              <GitBranch className="h-5 w-5 text-indigo-400" />
            </div>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold text-white tracking-tight flex items-center gap-1.5">
                GitHub Push Manager
                <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
                  Desktop
                </span>
              </h1>
            </div>
            <p className="text-xs text-slate-400 truncate max-w-md font-mono" title={currentPath || 'Henüz klasör seçilmedi'}>
              {currentPath ? (
                <span className="text-slate-300">📁 {currentPath}</span>
              ) : (
                <span className="text-slate-500">Projelerinizi içeren bir klasör seçin</span>
              )}
            </p>
          </div>
        </div>

        {/* Center Search */}
        <div className="relative flex-1 max-w-md mx-2">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Projelerde ara (isim, teknoloji, durum)..."
            className="w-full bg-[#131b2e] border border-white/[0.08] hover:border-white/[0.15] focus:border-indigo-500 rounded-xl pl-9 pr-4 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500/50 transition-all shadow-inner"
          />
          {searchTerm && (
            <button
              onClick={() => onSearchChange('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 text-xs px-1"
            >
              ✕
            </button>
          )}
        </div>

        {/* Right Actions & Account */}
        <div className="flex items-center gap-2">
          {/* GitHub Auth Status */}
          {user ? (
            <button
              onClick={onOpenSettings}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[#131b2e] hover:bg-[#1a243d] border border-emerald-500/30 text-xs transition-all shadow-sm group"
              title="GitHub Hesabı Ayarları"
            >
              <img
                src={user.avatarUrl}
                alt={user.login}
                className="w-5 h-5 rounded-full border border-emerald-500/50"
              />
              <span className="font-medium text-slate-200 group-hover:text-white max-w-[100px] truncate">
                {user.login}
              </span>
              <span className="flex h-2 w-2 relative">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
            </button>
          ) : (
            <button
              onClick={onOpenAuth}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 hover:text-amber-200 text-xs font-medium transition-all"
            >
              <GithubIcon className="w-3.5 h-3.5" />
              <span>GitHub'a Bağlan</span>
            </button>
          )}

          {/* Refresh Button */}
          <button
            onClick={onRefresh}
            disabled={isRefreshing}
            className={`p-2 rounded-xl bg-[#131b2e] hover:bg-[#1a243d] border border-white/[0.08] hover:border-white/[0.15] text-slate-300 hover:text-white transition-all ${
              isRefreshing ? 'opacity-50 cursor-not-allowed' : ''
            }`}
            title="Yenile (F5)"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-indigo-400' : ''}`} />
          </button>

          {/* History */}
          <button
            onClick={onOpenHistory}
            className="p-2 rounded-xl bg-[#131b2e] hover:bg-[#1a243d] border border-white/[0.08] hover:border-white/[0.15] text-slate-300 hover:text-white transition-all"
            title="İşlem Geçmişi"
          >
            <History className="w-4 h-4" />
          </button>

          {/* Settings */}
          <button
            onClick={onOpenSettings}
            className="p-2 rounded-xl bg-[#131b2e] hover:bg-[#1a243d] border border-white/[0.08] hover:border-white/[0.15] text-slate-300 hover:text-white transition-all"
            title="Ayarlar"
          >
            <Settings className="w-4 h-4" />
          </button>

          {/* GitHub Repolarım & İndir */}
          <button
            onClick={onOpenGitHubRepos}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-cyan-600/20 to-indigo-600/20 hover:from-cyan-600/30 hover:to-indigo-600/30 border border-cyan-500/30 hover:border-cyan-500/50 text-cyan-300 hover:text-white text-xs font-semibold transition-all shadow-sm active:scale-95"
            title="GitHub'daki tüm repolarınızı görün ve bilgisayarınıza indirin"
          >
            <GithubIcon className="w-3.5 h-3.5 text-cyan-400" />
            <span>GitHub Repolarım</span>
          </button>

          {/* Add Single Project */}
          <button
            onClick={onAddSingleProject}
            className="hidden sm:flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#162036] hover:bg-[#1e2c4a] border border-indigo-500/30 text-indigo-300 hover:text-indigo-200 text-xs font-medium transition-all"
            title="Tek bir proje klasörü ekle"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>+ Proje Ekle</span>
          </button>

          {/* Main Action: Select Directory */}
          <button
            onClick={onSelectDirectory}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white text-xs font-semibold shadow-lg shadow-indigo-600/30 hover:shadow-indigo-500/40 transition-all active:scale-[0.98]"
          >
            <FolderOpen className="w-4 h-4" />
            <span>KLASÖR SEÇ</span>
          </button>
        </div>
      </div>
    </header>
  )
}
