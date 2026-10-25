import React from 'react'
import {
  CheckCircle2,
  AlertTriangle,
  CircleDashed,
  UploadCloud,
  ShieldAlert,
  GitPullRequestArrow,
  ArrowDownLeft,
} from 'lucide-react'
import { Project } from '../../electron/types'

export type FilterType = 'all' | 'needs_push' | 'clean' | 'not_connected' | 'has_sensitive' | 'needs_pull'

interface StatsBarProps {
  projects: Project[]
  activeFilter: FilterType
  onFilterChange: (filter: FilterType) => void
  onPushAllClick: () => void
  onPullAllClick?: () => void
}

export const StatsBar: React.FC<StatsBarProps> = ({
  projects,
  activeFilter,
  onFilterChange,
  onPushAllClick,
  onPullAllClick,
}) => {
  const totalCount = projects.length

  const cleanCount = projects.filter(
    (p) =>
      p.isGitRepo &&
      p.hasRemote &&
      p.status === 'clean' &&
      p.changesCount === 0 &&
      p.aheadCount === 0 &&
      p.behindCount === 0
  ).length

  // Push edilebilir = Git repo + remote var + (çalışma alanı değişikliği VEYA pushlanmamış commit)
  const needsPushCount = projects.filter(
    (p) => p.isGitRepo && p.hasRemote && (p.changesCount > 0 || p.aheadCount > 0)
  ).length

  const needsPullCount = projects.filter((p) => p.isGitRepo && p.hasRemote && p.behindCount > 0).length

  const notConnectedCount = projects.filter(
    (p) =>
      !p.isGitRepo ||
      !p.hasRemote ||
      p.githubMatchStatus === 'not_on_github' ||
      p.githubMatchStatus === 'no_remote'
  ).length

  const sensitiveRiskCount = projects.filter((p) => p.sensitiveFilesFound?.length > 0).length

  const pillClass = (active: boolean, activeCls: string) =>
    `flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all ${
      active
        ? `${activeCls} border shadow-sm`
        : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
    }`

  return (
    <div className="px-6 py-3 bg-[#0f1523]/70 border-b border-white/[0.05] flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <button
          onClick={() => onFilterChange('all')}
          className={pillClass(activeFilter === 'all', 'bg-indigo-600/20 text-indigo-300 border-indigo-500/40')}
        >
          <span className="font-bold text-white">{totalCount}</span>
          <span>Proje</span>
        </button>

        <button
          onClick={() => onFilterChange('clean')}
          className={pillClass(
            activeFilter === 'clean',
            'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
          )}
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          <span className="font-bold text-emerald-300">{cleanCount}</span>
          <span>Güncel</span>
        </button>

        <button
          onClick={() => onFilterChange('needs_push')}
          className={pillClass(
            activeFilter === 'needs_push',
            'bg-amber-500/20 text-amber-300 border-amber-500/40'
          )}
        >
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
          <span className="font-bold text-amber-300">{needsPushCount}</span>
          <span>Push Bekliyor</span>
        </button>

        {needsPullCount > 0 && (
          <button
            onClick={() => onFilterChange('needs_pull')}
            className={pillClass(
              activeFilter === 'needs_pull',
              'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
            )}
          >
            <GitPullRequestArrow className="w-3.5 h-3.5 text-cyan-400" />
            <span className="font-bold text-cyan-300">{needsPullCount}</span>
            <span>Güncelleme Bekliyor</span>
          </button>
        )}

        <button
          onClick={() => onFilterChange('not_connected')}
          className={pillClass(
            activeFilter === 'not_connected',
            'bg-purple-500/20 text-purple-300 border-purple-500/40'
          )}
        >
          <CircleDashed className="w-3.5 h-3.5 text-purple-400" />
          <span className="font-bold text-purple-300">{notConnectedCount}</span>
          <span>Bağlı Değil</span>
        </button>

        {sensitiveRiskCount > 0 && (
          <button
            onClick={() => onFilterChange('has_sensitive')}
            className={pillClass(
              activeFilter === 'has_sensitive',
              'bg-rose-500/20 text-rose-300 border-rose-500/40'
            )}
          >
            <ShieldAlert className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
            <span className="font-bold text-rose-300">{sensitiveRiskCount}</span>
            <span>Hassas Dosya</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-2">
        {needsPullCount > 0 && onPullAllClick && (
          <button
            onClick={onPullAllClick}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-cyan-600/30 to-cyan-500/20 hover:from-cyan-600/40 hover:to-cyan-500/30 border border-cyan-500/40 text-cyan-300 hover:text-cyan-200 text-xs font-semibold transition-all shadow-sm active:scale-95"
          >
            <ArrowDownLeft className="w-3.5 h-3.5 text-cyan-400" />
            <span>TÜM GÜNCELLEMELERİ ÇEK ({needsPullCount})</span>
          </button>
        )}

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
    </div>
  )
}
