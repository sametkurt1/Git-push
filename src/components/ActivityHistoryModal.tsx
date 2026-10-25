import React from 'react'
import {
  X,
  History,
  CheckCircle2,
  XCircle,
  Trash2,
  ShieldCheck,
  PlusCircle,
  Link2,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowDownToLine,
  FileCode,
  GitBranch,
  Rocket,
} from 'lucide-react'
import { ActivityLog } from '../../electron/types'
import { formatRelativeTime } from '../utils/formatters'

interface ActivityHistoryModalProps {
  logs: ActivityLog[]
  isOpen: boolean
  onClose: () => void
  onClearHistory: () => Promise<void>
}

export const ActivityHistoryModal: React.FC<ActivityHistoryModalProps> = ({
  logs,
  isOpen,
  onClose,
  onClearHistory,
}) => {
  if (!isOpen) return null

  const getActionIcon = (action: ActivityLog['action']) => {
    switch (action) {
      case 'push':
        return <ArrowUpRight className="w-4 h-4 text-emerald-400" />
      case 'pull':
        return <ArrowDownLeft className="w-4 h-4 text-cyan-400" />
      case 'clone':
        return <ArrowDownToLine className="w-4 h-4 text-cyan-400" />
      case 'create_repo':
        return <PlusCircle className="w-4 h-4 text-indigo-400" />
      case 'connect_remote':
        return <Link2 className="w-4 h-4 text-cyan-400" />
      case 'env_protected':
        return <ShieldCheck className="w-4 h-4 text-amber-400" />
      case 'gitignore_created':
        return <FileCode className="w-4 h-4 text-slate-400" />
      case 'init_git':
        return <GitBranch className="w-4 h-4 text-slate-400" />
      case 'release':
        return <Rocket className="w-4 h-4 text-violet-400" />
      default:
        return <CheckCircle2 className="w-4 h-4 text-emerald-400" />
    }
  }

  const getActionLabel = (action: ActivityLog['action']): string => {
    switch (action) {
      case 'push':
        return 'Push'
      case 'pull':
        return 'Pull (Çekme)'
      case 'clone':
        return 'Repo İndirildi (Clone)'
      case 'create_repo':
        return 'Repo Oluşturuldu'
      case 'connect_remote':
        return 'Remote Bağlandı'
      case 'env_protected':
        return 'Hassas Dosya Korundu'
      case 'gitignore_created':
        return '.gitignore Oluşturuldu'
      case 'init_git':
        return 'Git Başlatıldı'
      case 'release':
        return 'Release'
      default:
        return 'İşlem'
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-lg bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-indigo-400" />
            <h2 className="text-base font-bold text-white">İşlem Geçmişi</h2>
            <span className="text-xs text-slate-400">({logs.length})</span>
          </div>
          <div className="flex items-center gap-2">
            {logs.length > 0 && (
              <button
                onClick={onClearHistory}
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-white/[0.06] transition-colors"
                title="Geçmişi Temizle"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          {logs.length === 0 ? (
            <div className="py-12 text-center text-slate-500 text-xs">
              <History className="w-8 h-8 mx-auto text-slate-600 mb-2 opacity-50" />
              Henüz kaydedilmiş bir işlem geçmişi bulunmuyor.
            </div>
          ) : (
            logs.map((log) => {
              const isSuccess = log.status === 'success'
              return (
                <div
                  key={log.id}
                  className="p-3.5 rounded-xl bg-[#0b0f19] border border-white/[0.06] hover:border-white/[0.12] transition-colors flex items-start gap-3 text-xs"
                >
                  <div className="mt-0.5 shrink-0">
                    {isSuccess ? (
                      getActionIcon(log.action)
                    ) : (
                      <XCircle className="w-4 h-4 text-rose-400" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-200 truncate">{log.projectName}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0">
                        {getActionLabel(log.action)}
                      </span>
                      <span className="text-[11px] text-slate-500 shrink-0">
                        {formatRelativeTime(log.timestamp)}
                      </span>
                    </div>
                    <p className="text-slate-400 mt-0.5 leading-relaxed line-clamp-2" title={log.details}>
                    {log.details}
                  </p>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
