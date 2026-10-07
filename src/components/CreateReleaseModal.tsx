import React, { useState, useEffect } from 'react'
import {
  X,
  Tag,
  Rocket,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ExternalLink,
  Sparkles,
  GitCommit,
  ShieldCheck,
  FileText,
  Clock,
  Layers,
} from 'lucide-react'
import { Project, ReleaseType, GitHubRelease } from '../../electron/types'

interface CreateReleaseModalProps {
  project: Project
  isOpen: boolean
  onClose: () => void
  onCreateRelease: (options: {
    projectPath: string
    owner: string
    repo: string
    tagName: string
    targetCommitish: string
    name: string
    body: string
    releaseType: ReleaseType
    generateReleaseNotes: boolean
  }) => Promise<{ success: boolean; release?: GitHubRelease; error?: string }>
  onOpenExternal: (url: string) => void
}

export const CreateReleaseModal: React.FC<CreateReleaseModalProps> = ({
  project,
  isOpen,
  onClose,
  onCreateRelease,
  onOpenExternal,
}) => {
  const [activeTab, setActiveTab] = useState<'create' | 'list'>('create')
  const [tagName, setTagName] = useState('v1.0.0')
  const [targetBranch, setTargetBranch] = useState(project.gitBranch || 'main')
  const [releaseTitle, setReleaseTitle] = useState('Release v1.0.0')
  const [description, setDescription] = useState('')
  const [releaseType, setReleaseType] = useState<ReleaseType>('stable')
  const [autoGenerateNotes, setAutoGenerateNotes] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [createdRelease, setCreatedRelease] = useState<GitHubRelease | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  // Existing tags and releases
  const [existingTags, setExistingTags] = useState<string[]>([])
  const [existingReleases, setExistingReleases] = useState<GitHubRelease[]>([])
  const [isLoadingReleases, setIsLoadingReleases] = useState(false)

  useEffect(() => {
    if (isOpen && project.githubOwner && project.githubRepo) {
      setActiveTab('create')
      setErrorMessage(null)
      setCreatedRelease(null)
      setIsSubmitting(false)
      setTargetBranch(project.gitBranch || 'main')

      // Fetch tags to suggest next version
      window.electronAPI.getTags(project.path).then((tags) => {
        setExistingTags(tags)
        if (tags.length > 0) {
          const latest = tags[0]
          // Simple semver bump guess if vX.Y.Z
          const match = latest.match(/^v?(\d+)\.(\d+)\.(\d+)$/)
          if (match) {
            const nextTag = `v${match[1]}.${match[2]}.${parseInt(match[3], 10) + 1}`
            setTagName(nextTag)
            setReleaseTitle(`Release ${nextTag}`)
          } else {
            setTagName(`${latest}-patch`)
            setReleaseTitle(`Release ${latest}-patch`)
          }
        } else {
          setTagName('v1.0.0')
          setReleaseTitle('Release v1.0.0')
        }
      })

      // Fetch existing releases
      setIsLoadingReleases(true)
      window.electronAPI
        .listReleases(project.githubOwner, project.githubRepo)
        .then((rels) => setExistingReleases(rels))
        .catch(() => setExistingReleases([]))
        .finally(() => setIsLoadingReleases(false))
    }
  }, [isOpen, project])

  if (!isOpen) return null

  const handleFillFromCommits = async () => {
    const commits = await window.electronAPI.getRecentCommits(project.path, 8)
    if (commits.length > 0) {
      const notes =
        '### 🚀 Yenilikler ve Değişiklikler\n\n' +
        commits.map((c) => `- ${c.message} (${c.hash})`).join('\n')
      setDescription(notes)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!project.githubOwner || !project.githubRepo) return

    setIsSubmitting(true)
    setErrorMessage(null)
    setCreatedRelease(null)

    const res = await onCreateRelease({
      projectPath: project.path,
      owner: project.githubOwner,
      repo: project.githubRepo,
      tagName: tagName.trim(),
      targetCommitish: targetBranch.trim() || 'main',
      name: releaseTitle.trim() || tagName.trim(),
      body: description.trim(),
      releaseType,
      generateReleaseNotes: autoGenerateNotes,
    })

    setIsSubmitting(false)
    if (res.success && res.release) {
      setCreatedRelease(res.release)
      // refresh list
      window.electronAPI
        .listReleases(project.githubOwner, project.githubRepo)
        .then((rels) => setExistingReleases(rels))
    } else {
      setErrorMessage(res.error || 'Release oluşturulamadı.')
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-2xl bg-[#0f1626] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-[#131b2e]/60">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
              <Rocket className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>GitHub Release Yöneticisi</span>
              </h2>
              <p className="text-xs text-slate-400 font-mono mt-0.5">
                {project.githubOwner}/{project.githubRepo}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Tabs */}
            <div className="flex bg-[#0b0f19] p-1 rounded-xl border border-white/[0.06] text-xs">
              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                  activeTab === 'create'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Yeni Release
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('list')}
                className={`px-3 py-1 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                  activeTab === 'list'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <span>Sürümler</span>
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-black/40 text-slate-300">
                  {existingReleases.length}
                </span>
              </button>
            </div>

            <button
              onClick={onClose}
              disabled={isSubmitting}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 text-xs space-y-4">
          {activeTab === 'list' ? (
            /* Tab: Existing releases list */
            <div className="space-y-3">
              {isLoadingReleases ? (
                <div className="py-12 flex flex-col items-center justify-center text-slate-400 gap-2">
                  <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
                  <span>Sürümler yükleniyor...</span>
                </div>
              ) : existingReleases.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  <Rocket className="w-8 h-8 mx-auto text-slate-600 mb-2 opacity-50" />
                  Bu repo için henüz yayınlanmış bir GitHub Release bulunmuyor.
                </div>
              ) : (
                existingReleases.map((rel) => (
                  <div
                    key={rel.id}
                    className="p-4 rounded-xl bg-[#0b0f19] border border-white/[0.06] hover:border-white/[0.12] transition-colors flex items-start justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-white text-sm">{rel.name || rel.tagName}</span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 text-indigo-300 font-mono text-[11px] border border-indigo-500/20">
                          {rel.tagName}
                        </span>

                        {rel.draft && (
                          <span className="px-2 py-0.5 rounded-full bg-slate-500/20 text-slate-300 font-semibold text-[10px] border border-slate-500/30">
                            Draft (Taslak)
                          </span>
                        )}

                        {rel.prerelease && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-semibold text-[10px] border border-amber-500/30">
                            Pre-release
                          </span>
                        )}

                        {!rel.draft && !rel.prerelease && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-semibold text-[10px] border border-emerald-500/30">
                            Latest (Kararlı)
                          </span>
                        )}
                      </div>

                      {rel.body && (
                        <p className="text-slate-400 line-clamp-2 mt-1 whitespace-pre-wrap font-sans">
                          {rel.body}
                        </p>
                      )}

                      <div className="text-[11px] text-slate-500 flex items-center gap-2 pt-1">
                        <Clock className="w-3 h-3" />
                        <span>{new Date(rel.publishedAt || rel.createdAt).toLocaleDateString('tr-TR')}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenExternal(rel.htmlUrl)}
                      className="px-3 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] text-indigo-300 flex items-center gap-1 shrink-0 transition-colors"
                    >
                      <span>GitHub'da Gör</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                ))
              )}
            </div>
          ) : (
            /* Tab: Create Release Form */
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Success Result Banner */}
              {createdRelease && (
                <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-bold text-sm">
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                      <span>✓ Release Başarıyla Oluşturuldu!</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenExternal(createdRelease.htmlUrl)}
                      className="flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold transition-colors"
                    >
                      <span>GitHub'da Aç</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-emerald-200/90 text-xs">
                    <strong>{createdRelease.name}</strong> ({createdRelease.tagName}) GitHub üzerinde yayınlandı.
                  </p>
                </div>
              )}

              {/* Error Banner */}
              {errorMessage && (
                <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 flex items-center gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Tag and Target Branch in 2 Columns */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1 flex items-center justify-between">
                    <span>Etiket / Tag Adı (Tag Name)</span>
                    {existingTags.length > 0 && (
                      <span className="text-[10px] text-slate-500 font-mono">
                        Son: {existingTags[0]}
                      </span>
                    )}
                  </label>
                  <div className="relative">
                    <Tag className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                    <input
                      type="text"
                      value={tagName}
                      onChange={(e) => setTagName(e.target.value)}
                      placeholder="v1.0.0"
                      required
                      disabled={isSubmitting}
                      className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl pl-9 pr-3 py-2 text-white font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Hedef Dal / Branch (Target)
                  </label>
                  <input
                    type="text"
                    value={targetBranch}
                    onChange={(e) => setTargetBranch(e.target.value)}
                    placeholder="main"
                    required
                    disabled={isSubmitting}
                    className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2 text-white font-mono"
                  />
                </div>
              </div>

              {/* Release Title */}
              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Release Başlığı (Release Title)
                </label>
                <input
                  type="text"
                  value={releaseTitle}
                  onChange={(e) => setReleaseTitle(e.target.value)}
                  placeholder="v1.0.0 - Yeni Özellikler ve Hata Düzeltmeleri"
                  required
                  disabled={isSubmitting}
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl px-3.5 py-2 text-white font-sans"
                />
              </div>

              {/* Release Type (REQUIREMENT 5: Stable, Pre-release, Draft) */}
              <div>
                <label className="block text-slate-300 font-semibold mb-2">
                  5. Release Türü (GitHub API ile Tam Eşleşmeli)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {/* Stable */}
                  <label
                    className={`flex flex-col p-3 rounded-xl border cursor-pointer transition-all ${
                      releaseType === 'stable'
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-white shadow-sm'
                        : 'bg-[#0b0f19] border-white/[0.06] text-slate-400 hover:border-white/[0.15]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5 font-bold text-xs text-emerald-300">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Stable Release</span>
                      </div>
                      <input
                        type="radio"
                        name="releaseType"
                        checked={releaseType === 'stable'}
                        onChange={() => setReleaseType('stable')}
                        className="sr-only"
                      />
                    </div>
                    <p className="text-[10px] text-slate-400 leading-tight">
                      Normal kararlı sürüm. Kullanıcılar için en güncel stabil dağıtım.
                    </p>
                  </label>

                  {/* Pre-release */}
                  <label
                    className={`flex flex-col p-3 rounded-xl border cursor-pointer transition-all ${
                      releaseType === 'prerelease'
                        ? 'bg-amber-500/15 border-amber-500/50 text-white shadow-sm'
                        : 'bg-[#0b0f19] border-white/[0.06] text-slate-400 hover:border-white/[0.15]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5 font-bold text-xs text-amber-300">
                        <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                        <span>Pre-release</span>
                      </div>
                      <input
                        type="radio"
                        name="releaseType"
                        checked={releaseType === 'prerelease'}
                        onChange={() => setReleaseType('prerelease')}
                        className="sr-only"
                      />
                    </div>
                    <p className="text-[10px] text-slate-400 leading-tight">
                      GitHub'da "This is a pre-release" olarak işaretlenir. Beta/RC içindir.
                    </p>
                  </label>

                  {/* Draft */}
                  <label
                    className={`flex flex-col p-3 rounded-xl border cursor-pointer transition-all ${
                      releaseType === 'draft'
                        ? 'bg-indigo-500/15 border-indigo-500/50 text-white shadow-sm'
                        : 'bg-[#0b0f19] border-white/[0.06] text-slate-400 hover:border-white/[0.15]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5 font-bold text-xs text-indigo-300">
                        <FileText className="w-3.5 h-3.5 text-indigo-400" />
                        <span>Draft (Taslak)</span>
                      </div>
                      <input
                        type="radio"
                        name="releaseType"
                        checked={releaseType === 'draft'}
                        onChange={() => setReleaseType('draft')}
                        className="sr-only"
                      />
                    </div>
                    <p className="text-[10px] text-slate-400 leading-tight">
                      Taslak sürüm. Sadece siz görebilir ve düzenleyebilirsiniz.
                    </p>
                  </label>
                </div>
              </div>

              {/* Release Description / Notes */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-300 font-semibold">
                    Sürüm Notları (Release Notes / Changelog)
                  </label>
                  <button
                    type="button"
                    onClick={handleFillFromCommits}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 flex items-center gap-1"
                  >
                    <GitCommit className="w-3 h-3" />
                    <span>Son Commitlerden Doldur</span>
                  </button>
                </div>

                <textarea
                  rows={4}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Markdown formatında sürüm notları veya yenilikler..."
                  disabled={isSubmitting}
                  className="w-full bg-[#0b0f19] border border-white/[0.1] focus:border-indigo-500 rounded-xl p-3 text-white placeholder-slate-500 font-mono text-xs focus:outline-none"
                />

                <div className="flex items-center justify-between mt-1.5">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-400 hover:text-slate-300">
                    <input
                      type="checkbox"
                      checked={autoGenerateNotes}
                      onChange={(e) => setAutoGenerateNotes(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-700 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>GitHub otomatik sürüm notu oluştursun (generate_release_notes)</span>
                  </label>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition-colors"
                >
                  Kapat
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || !tagName.trim()}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-cyan-500 hover:from-indigo-500 hover:to-cyan-400 text-white font-bold shadow-lg shadow-indigo-600/30 active:scale-[0.98] transition-all disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Release Oluşturuluyor...</span>
                    </>
                  ) : (
                    <>
                      <Rocket className="w-3.5 h-3.5" />
                      <span>
                        {releaseType === 'draft'
                          ? 'TASLAK OLARAK KAYDET'
                          : releaseType === 'prerelease'
                          ? 'PRE-RELEASE YAYINLA'
                          : 'STABLE RELEASE YAYINLA'}
                      </span>
                    </>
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
