import React from 'react'
import { CheckCircle2, AlertTriangle, CircleDashed, UploadCloud, ShieldAlert, Sparkles } from 'lucide-react'
import { Project } from '../../electron/types'

export type FilterType = 'all' | 'needs_push' | 'clean' | 'not_connected' | 'has_sensitive'

interface StatsBarProps {
  projects: Project[]
  activeFilter: FilterType
  onFilterChange: (filter: FilterType) => void
  onPushAllClick: () => void
}

export const StatsBar: React.FC<StatsBarProps> = ({
  projects,
  activeFilter,
  onFilterChange,
  onPushAllClick,
}) => {
  const totalCount = projects.length

  const cleanCount = projects.filter(
    (p) => p.isGitRepo && p.hasRemote && p.status === 'clean' && p.changesCount === 0 && p.aheadCount === 0
  ).length

  const needsPushCount = projects.filter(
    (p) => p.isGitRepo && (p.changesCount > 0 || p.aheadCount > 0)
  ).length

  const notConnectedCount = projects.filter(
    (p) => !p.isGitRepo || !p.hasRemote || p.githubMatchStatus === 'not_on_github' || p.githubMatchStatus === 'no_remote'
  ).length

  const sensitiveRiskCount = projects.filter(
    (p) => p.sensitiveFilesFound && p.sensitiveFilesFound.length > 0
  ).length

  return (
    <div className="px-6 py-3 bg-[#0f1523]/70 border-b border-white/[0.05] flex flex-wrap items-center justify-between gap-3">
      {/* Summary Pill Filters */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {/* All projects */}
        <button
          onClick={() => onFilterChange('all')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all ${
            activeFilter === 'all'
              ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40 shadow-sm'
              : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
          }`}
        >
          <span className="font-bold text-white">{totalCount}</span>
          <span>Proje</span>
        </button>

        {/* Clean */}
        <button
          onClick={() => onFilterChange('clean')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all ${
            activeFilter === 'clean'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
              : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
          }`}
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          <span className="font-bold text-emerald-300">{cleanCount}</span>
          <span>Güncel</span>
        </button>

        {/* Needs Push */}
        <button
          onClick={() => onFilterChange('needs_push')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all ${
            activeFilter === 'needs_push'
              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm'
              : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
          <span className="font-bold text-amber-300">{needsPushCount}</span>
          <span>Push Bekliyor</span>
        </button>

        {/* Not connected to GitHub */}
        <button
          onClick={() => onFilterChange('not_connected')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all ${
            activeFilter === 'not_connected'
              ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
              : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
          }`}
        >
          <CircleDashed className="w-3.5 h-3.5 text-cyan-400" />
          <span className="font-bold text-cyan-300">{notConnectedCount}</span>
          <span>GitHub'a Bağlı Değil</span>
        </button>

        {/* Sensitive warnings */}
        {sensitiveRiskCount > 0 && (
          <button
            onClick={() => onFilterChange('has_sensitive')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all ${
              activeFilter === 'has_sensitive'
                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm'
                : 'text-rose-400/80 hover:text-rose-300 hover:bg-rose-500/10'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
            <span className="font-bold text-rose-300">{sensitiveRiskCount}</span>
            <span>.env Uyarısı</span>
          </button>
        )}
      </div>

      {/* Push All Button (Secondary/Optional as requested in #32) */}
      {needsPushCount > 0 && (
        <button
          onClick={onPushAllClick}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-amber-600/30 to-amber-500/20 hover:from-amber-600/40 hover:to-amber-500/30 border border-amber-500/40 text-amber-300 hover:text-amber-200 text-xs font-semibold transition-all shadow-sm active:scale-95"
        >
          <UploadCloud className="w-3.5 h-3.5 text-amber-400" />
          <span>TÜM DEĞİŞİKLİKLERİ PUSHLA ({needsPushCount})</span>
        </button>
      )}
    </div>
  )
}
