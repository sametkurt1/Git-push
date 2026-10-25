import React from 'react'
import {
  GitBranch,
  CheckCircle2,
  AlertTriangle,
  FolderOpen,
  Terminal,
  ExternalLink,
  ShieldAlert,
  Clock,
  ArrowUpRight,
  ArrowDownLeft,
  RefreshCw,
  PlusCircle,
  FileWarning,
  Rocket,
  GitPullRequestArrow,
  HelpCircle,
} from 'lucide-react'
import { GithubIcon } from './GithubIcon'
import { Project } from '../../electron/types'
import { getTechStackColor } from '../utils/formatters'

interface ProjectCardProps {
  project: Project
  onPushClick: (project: Project) => void
  onPullClick: (project: Project) => void
  onViewChangesClick: (project: Project) => void
  onCreateRepoClick: (project: Project) => void
  onConnectRepoClick: (project: Project) => void
  onReleaseClick: (project: Project) => void
  onAddEnvToGitIgnore: (project: Project) => void
  onCreateGitIgnore: (project: Project) => void
  onCleanOversizedFiles?: (project: Project) => void
  onRefreshProject: (project: Project) => void
  onOpenFolder: (project: Project) => void
  onOpenTerminal: (project: Project) => void
  onOpenGitHub: (project: Project) => void
  isBusy?: boolean
}

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  onPushClick,
  onPullClick,
  onViewChangesClick,
  onCreateRepoClick,
  onConnectRepoClick,
  onReleaseClick,
  onAddEnvToGitIgnore,
  onCreateGitIgnore,
  onCleanOversizedFiles,
  onRefreshProject,
  onOpenFolder,
  onOpenTerminal,
  onOpenGitHub,
  isBusy = false,
}) => {
  const isGit = project.isGitRepo
  const hasRemote = project.hasRemote
  const hasChanges = project.changesCount > 0 || project.aheadCount > 0
  const hasSensitiveFiles = !!project.sensitiveFilesFound?.length
  const missingGitIgnore = !project.hasGitIgnore
  const isUnverified = project.githubMatchStatus === 'unverified'

  let cardBorder = 'border-white/[0.07] hover:border-white/[0.15]'
  let glowEffect = ''
  if (!isGit) {
    cardBorder = 'border-purple-500/20 hover:border-purple-500/40'
  } else if (hasSensitiveFiles || (project.oversizedFiles && project.oversizedFiles.length > 0)) {
    cardBorder = 'border-rose-500/30 hover:border-rose-500/50'
    glowEffect = 'hover:shadow-[0_0_20px_rgba(244,63,94,0.15)]'
  } else if (project.githubMatchStatus === 'not_on_github') {
    cardBorder = 'border-amber-500/30 hover:border-amber-500/50'
    glowEffect = 'hover:shadow-[0_0_20px_rgba(245,158,11,0.15)]'
  } else if (project.status === 'behind' || project.status === 'diverged') {
    cardBorder = 'border-cyan-500/30 hover:border-cyan-500/50'
    glowEffect = 'hover:shadow-[0_0_20px_rgba(34,211,238,0.15)]'
  } else if (hasChanges) {
    cardBorder = 'border-amber-500/30 hover:border-amber-500/50'
    glowEffect = 'hover:shadow-[0_0_20px_rgba(245,158,11,0.15)]'
  } else if (isGit && hasRemote) {
    cardBorder = 'border-emerald-500/20 hover:border-emerald-500/40'
  }

  return (
    <div
      className={`relative flex flex-col justify-between bg-[#111726]/80 hover:bg-[#141b2c] backdrop-blur-sm rounded-2xl p-5 border ${cardBorder} ${glowEffect} transition-all duration-200 group`}
    >
      <div>
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3
                className="text-base font-bold text-white tracking-tight truncate group-hover:text-indigo-300 transition-colors"
                title={project.name}
              >
                {project.name}
              </h3>

              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${getTechStackColor(
                  project.techStack
                )}`}
              >
                {project.techStack}
              </span>

              {isGit && project.gitBranch && (
                <span className="text-[10px] font-mono font-medium px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 flex items-center gap-1">
                  <GitBranch className="w-2.5 h-2.5 text-slate-400" />
                  {project.gitBranch}
                </span>
              )}

              {isGit && !project.gitBranch && (
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-800/60 text-slate-400 border border-slate-700">
                  Detached HEAD
                </span>
              )}
            </div>

            <p className="text-[11px] text-slate-400 truncate mt-0.5 font-mono" title={project.path}>
              {project.path}
            </p>
          </div>

          <div className="flex items-center gap-1 opacity-80 group-hover:opacity-100 transition-opacity">
            <button
              onClick={() => onRefreshProject(project)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
              title="Yeniden Tara"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onOpenTerminal(project)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
              title="Terminali Burada Aç"
            >
              <Terminal className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onOpenFolder(project)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
              title="Klasörü Dosya Gezgininde Aç"
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
            {isGit && hasRemote && (
              <button
                onClick={() => onPullClick(project)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-400 hover:bg-white/[0.06] transition-colors"
                title="GitHub'dan Güncellemeleri Çek (git pull)"
              >
                <ArrowDownLeft className="w-3.5 h-3.5" />
              </button>
            )}
            {project.githubHtmlUrl && (
              <>
                <button
                  onClick={() => onReleaseClick(project)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-400 hover:bg-white/[0.06] transition-colors"
                  title="GitHub Release Oluştur / Yönet"
                >
                  <Rocket className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => onOpenGitHub(project)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-400 hover:bg-white/[0.06] transition-colors"
                  title="GitHub'da Aç"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </div>

        {/* Durum göstergeleri */}
        <div className="space-y-1.5 my-3.5 text-xs">
          {/* 1. Git Repository */}
          {isGit ? (
            <div className="flex items-center gap-2 text-slate-300">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Git Repository</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-purple-300">
              <AlertTriangle className="w-4 h-4 text-purple-400 shrink-0" />
              <span className="font-medium">Git Repository değil</span>
            </div>
          )}

          {/* 2. GitHub bağlantı durumu */}
          {isGit && (
            <>
              {hasRemote && project.githubMatchStatus === 'matched' && (
                <div className="flex items-center gap-2 text-slate-300">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="truncate">
                    GitHub bağlı:{' '}
                    <span className="font-mono text-slate-200">
                      {project.githubOwner}/{project.githubRepo}
                    </span>
                    {project.isRemoteEmpty && (
                      <span className="text-amber-400 font-sans ml-1.5 font-semibold text-[11px]">(Depo Boş)</span>
                    )}
                  </span>
                </div>
              )}

              {hasRemote && project.githubMatchStatus === 'not_on_github' && (
                <div className="flex items-center gap-2 text-amber-300">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="truncate">GitHub Repository bulunamadı</span>
                </div>
              )}

              {hasRemote && project.githubMatchStatus === 'unverified' && (
                <div
                  className="flex items-center gap-2 text-slate-400"
                  title={project.error || 'GitHub API ile doğrulanamadı'}
                >
                  <HelpCircle className="w-4 h-4 text-slate-500 shrink-0" />
                  <span className="truncate">
                    GitHub bağlantısı doğrulanamadı
                    {project.error ? ` — ${project.error}` : ''}
                  </span>
                </div>
              )}

              {hasRemote && project.githubMatchStatus === 'different_remote' && (
                <div className="flex items-center gap-2 text-amber-300">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="truncate">GitHub dışı remote bağlı</span>
                </div>
              )}

              {!hasRemote && project.mismatchDetails?.suggestedRepo && (
                <div className="flex items-center gap-2 text-cyan-300">
                  <GithubIcon className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span className="truncate">
                    GitHub'da aynı isimde repo var:{' '}
                    <span className="font-mono text-cyan-200">
                      {project.mismatchDetails.suggestedRepo}
                    </span>
                  </span>
                </div>
              )}

              {!hasRemote && !project.mismatchDetails?.suggestedRepo && (
                <div className="flex items-center gap-2 text-slate-400">
                  <AlertTriangle className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>GitHub Remote bulunamadı</span>
                </div>
              )}
            </>
          )}

          {/* 3. Değişiklik / senkronizasyon durumu */}
          {isGit && (
            <>
              {project.status === 'behind' && (
                <div className="flex items-center gap-2 text-cyan-300 font-medium">
                  <GitPullRequestArrow className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span>{project.behindCount} commit uzak depoda sizde yok</span>
                </div>
              )}

              {project.status === 'diverged' && (
                <div className="flex items-center gap-2 text-orange-300 font-medium">
                  <GitPullRequestArrow className="w-4 h-4 text-orange-400 shrink-0" />
                  <span>
                    {project.aheadCount} önde, {project.behindCount} geride — çakışma var
                  </span>
                </div>
              )}

              {(project.status === 'has_changes' || project.status === 'ahead') && (
                <div className="flex items-center gap-2 text-amber-300 font-medium">
                  <span className="h-2 w-2 rounded-full bg-amber-400 animate-ping shrink-0" />
                  <span>
                    {project.changesCount > 0 && `${project.changesCount} değişiklik`}
                    {project.changesCount > 0 && project.aheadCount > 0 && ' • '}
                    {project.aheadCount > 0 && `${project.aheadCount} commit pushlanmamış`}
                  </span>
                </div>
              )}

              {project.status === 'clean' && hasRemote && (
                <div className="flex items-center gap-2 text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Güncel</span>
                </div>
              )}

              {!hasRemote && project.changesCount > 0 && (
                <div className="flex items-center gap-2 text-amber-300">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>{project.changesCount} yerel değişiklik var (push için bağlantı gerekli)</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Hassas dosya uyarısı */}
        {hasSensitiveFiles && (
          <div className="my-2.5 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-rose-300 min-w-0">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="truncate" title={project.sensitiveFilesFound.join(', ')}>
                Hassas dosya ({project.sensitiveFilesFound.slice(0, 2).join(', ')}
                {project.sensitiveFilesFound.length > 2 && ` +${project.sensitiveFilesFound.length - 2}`})
              </span>
            </div>
            <button
              onClick={() => onAddEnvToGitIgnore(project)}
              className="px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-[11px] font-semibold shrink-0 transition-colors"
              title=".gitignore içine ekle ve koru"
            >
              .gitignore'a Ekle
            </button>
          </div>
        )}

        {/* Çok büyük dosya uyarısı (100MB+ GitHub sınırı) */}
        {project.oversizedFiles && project.oversizedFiles.length > 0 && (
          <div className="my-2.5 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-start gap-2 text-xs min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <span className="font-semibold text-rose-300">100 MB üzeri dosya ({project.oversizedFiles.length} adet):</span>
                <p
                  className="text-[11px] text-rose-200/80 truncate mt-0.5 font-mono"
                  title={project.oversizedFiles.map((f) => `${f.path} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`).join(', ')}
                >
                  {project.oversizedFiles.slice(0, 2).map((f) => `${f.path} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`).join(', ')}
                  {project.oversizedFiles.length > 2 && ` +${project.oversizedFiles.length - 2} daha`}
                </p>
              </div>
            </div>
            {onCleanOversizedFiles && (
              <button
                onClick={() => onCleanOversizedFiles(project)}
                className="px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-[11px] font-semibold shrink-0 transition-colors"
                title="Büyük dosyaları .gitignore içine ekle ve Git indeksinden temizle"
              >
                Temizle
              </button>
            )}
          </div>
        )}

        {/* .gitignore önerisi */}
        {missingGitIgnore && !hasSensitiveFiles && (
          <div className="my-2 p-2 rounded-xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-300 min-w-0">
              <FileWarning className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="truncate">.gitignore bulunamadı</span>
            </div>
            <button
              onClick={() => onCreateGitIgnore(project)}
              className="px-2 py-0.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 text-[10px] font-semibold shrink-0 transition-colors"
            >
              Oluştur ({project.techStack})
            </button>
          </div>
        )}

        {/* Son commit */}
        {project.lastCommit && (
          <div className="mt-3 pt-2.5 border-t border-white/[0.05] flex items-center gap-2 text-[11px] text-slate-400">
            <Clock className="w-3 h-3 text-slate-500 shrink-0" />
            <span className="truncate font-mono text-slate-300" title={project.lastCommit.message}>
              {project.lastCommit.message}
            </span>
            <span className="text-slate-500 shrink-0 ml-auto">• {project.lastCommit.relativeTime}</span>
          </div>
        )}
      </div>

      {/* Aksiyon butonları */}
      <div className="mt-4 pt-3 border-t border-white/[0.05] flex items-center gap-2">
        {/* Git değil */}
        {!isGit && (
          <button
            onClick={() => onCreateRepoClick(project)}
            disabled={isBusy}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold shadow-lg shadow-purple-600/20 active:scale-[0.98] transition-all disabled:opacity-50"
          >
            <GithubIcon className="w-4 h-4" />
            <span>GitHub'a Ekle</span>
          </button>
        )}

        {/* Remote yok veya GitHub'da yok */}
        {isGit && (!hasRemote || project.githubMatchStatus === 'not_on_github') && (
          <div className="flex items-center gap-2 w-full">
            <button
              onClick={() => onCreateRepoClick(project)}
              disabled={isBusy}
              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-semibold shadow-md active:scale-[0.98] transition-all disabled:opacity-50"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>REPO OLUŞTUR</span>
            </button>
            <button
              onClick={() => onConnectRepoClick(project)}
              disabled={isBusy}
              className="px-3 py-2 rounded-xl bg-[#1a233b] hover:bg-[#232f50] border border-white/[0.08] text-slate-200 text-xs font-medium transition-colors disabled:opacity-50"
              title="Var olan bir GitHub repository'sine bağla"
            >
              Bağla
            </button>
          </div>
        )}

        {/* Remote farklı */}
        {isGit && hasRemote && project.githubMatchStatus === 'different_remote' && (
          <div className="flex items-center gap-2 w-full">
            <button
              onClick={() => onConnectRepoClick(project)}
              className="flex-1 px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-xs font-semibold transition-all"
            >
              Bağlantıyı Değiştir
            </button>
            {hasChanges && (
              <button
                onClick={() => onPushClick(project)}
                className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all"
              >
                PUSH
              </button>
            )}
          </div>
        )}

        {/* Bağlı ve (matched veya unverified) */}
        {isGit && hasRemote && (project.githubMatchStatus === 'matched' || isUnverified) && (
          <>
            {hasChanges ? (
              <div className="flex items-center gap-2 w-full">
                <button
                  onClick={() => onViewChangesClick(project)}
                  className="px-2.5 py-2 rounded-xl bg-[#162036] hover:bg-[#1e2c4a] border border-white/[0.08] text-slate-300 hover:text-white text-xs font-medium transition-colors"
                >
                  Değişiklikler
                </button>
                {project.behindCount > 0 && (
                  <button
                    onClick={() => onPullClick(project)}
                    disabled={isBusy}
                    className="px-3 py-2 rounded-xl bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 text-cyan-300 hover:text-cyan-200 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
                    title="Uzak değişiklikleri yerel çalışma alanına çek"
                  >
                    <ArrowDownLeft className="w-3.5 h-3.5 stroke-[2.5]" />
                    <span>PULL ({project.behindCount})</span>
                  </button>
                )}
                <button
                  onClick={() => onPushClick(project)}
                  disabled={isBusy}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/20 active:scale-[0.98] transition-all disabled:opacity-50"
                >
                  <ArrowUpRight className="w-4 h-4 stroke-[2.5]" />
                  <span>PUSH ET</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 w-full">
                {project.isRemoteEmpty ? (
                  <button
                    onClick={() => onPushClick(project)}
                    disabled={isBusy}
                    className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white font-bold text-xs shadow-lg shadow-cyan-600/20 active:scale-[0.98] transition-all disabled:opacity-50"
                  >
                    <ArrowUpRight className="w-4 h-4 stroke-[2.5]" />
                    <span>İLK PUSH'I YAP</span>
                  </button>
                ) : project.behindCount > 0 || project.status === 'behind' ? (
                  <button
                    onClick={() => onPullClick(project)}
                    disabled={isBusy}
                    className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white font-bold text-xs shadow-lg shadow-cyan-600/20 active:scale-[0.98] transition-all disabled:opacity-50"
                  >
                    <ArrowDownLeft className="w-4 h-4 stroke-[2.5]" />
                    <span>
                      {project.behindCount > 0
                        ? `PULL ET (${project.behindCount} YENİ COMMIT)`
                        : 'PULL ET (GÜNCELLE)'}
                    </span>
                  </button>
                ) : (
                  <>
                    <div className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-default border bg-emerald-500/10 border-emerald-500/20 text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Güncel</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onReleaseClick(project)}
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#162036] hover:bg-[#1e2c4a] border border-cyan-500/30 text-cyan-300 hover:text-cyan-200 text-xs font-semibold transition-colors"
                      title="GitHub Release Yayınla"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>Release</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
