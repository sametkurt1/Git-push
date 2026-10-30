import fs from 'fs'
import path from 'path'
import { GitService } from './gitService'
import { GitHubService } from './githubService'
import { Project, GitHubUser } from '../shared/types'

/** Tarama sırasında atlanacak ağır klasörler */
const IGNORED_DIRS = new Set([
  'node_modules',
  '$RECYCLE.BIN',
  'System Volume Information',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
  'vendor',
  'obj',
  'bin',
])

/** Eşzamanlı çalıştırılacak azami proje sayısı (git süreçlerini ezmemek için) */
const SCAN_CONCURRENCY = 6
/** Eşzamanlı ağ / remote kontrolü sınırı (git.exe fırtınasını ve rate-limit'i önlemek için) */
const MAX_CONCURRENT_REMOTE_CHECKS = 3

class Semaphore {
  private active = 0
  private queue: Array<() => void> = []

  constructor(private readonly max: number) {}

  public async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve))
    }
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      const next = this.queue.shift()
      if (next) next()
    }
  }
}

class CircuitBreaker {
  private failures = 0
  private maxFailures: number
  private trippedAt = 0
  private coolDownMs: number

  constructor(maxFailures = 2, coolDownMs = 60_000) {
    this.maxFailures = maxFailures
    this.coolDownMs = coolDownMs
  }

  public isOpen(): boolean {
    if (this.failures >= this.maxFailures) {
      if (Date.now() - this.trippedAt < this.coolDownMs) {
        return true
      }
      this.reset()
    }
    return false
  }

  public recordSuccess(): void {
    this.failures = 0
  }

  public recordFailure(): void {
    this.failures++
    if (this.failures >= this.maxFailures) {
      this.trippedAt = Date.now()
    }
  }

  public reset(): void {
    this.failures = 0
    this.trippedAt = 0
  }
}

export class ProjectScanner {
  private remoteSemaphore = new Semaphore(MAX_CONCURRENT_REMOTE_CHECKS)
  private circuitBreaker = new CircuitBreaker(2, 60_000)

  constructor(
    private gitService: GitService,
    private githubService: GitHubService
  ) {}

  /**
   * Scan a single directory as a project
   */
  public async scanSingleProject(
    projectPath: string,
    currentUser: GitHubUser | null,
    githubToken?: string,
    options: { refreshRemote?: boolean } = {}
  ): Promise<Project> {
    const refreshRemote = options.refreshRemote !== false
    const name = path.basename(projectPath) || 'project'
    const cleanName = this.gitService.sanitizeRepoName(name)

    if (!fs.existsSync(projectPath)) {
      return {
        path: projectPath,
        name,
        isGitRepo: false,
        techStack: 'General',
        gitBranch: null,
        remoteUrl: null,
        hasRemote: false,
        githubOwner: currentUser?.login || null,
        githubRepo: cleanName,
        githubExists: null,
        githubHtmlUrl: null,
        githubMatchStatus: 'unknown',
        changesCount: 0,
        aheadCount: 0,
        behindCount: 0,
        hasUpstream: false,
        status: 'error',
        changedFiles: [],
        lastCommit: null,
        sensitiveFilesFound: [],
        hasGitIgnore: false,
        error: 'Klasör bulunamadı veya disk bağlı değil',
        updatedAt: Date.now(),
      }
    }

    const isGit = this.gitService.isGitRepo(projectPath)
    const techStack = this.gitService.detectTechStack(projectPath)
    const hasGitIgnore = this.gitService.hasGitIgnore(projectPath)

    if (!isGit) {
      const sensitiveFiles = await this.scanSensitiveFilesNonGit(projectPath)
      let githubExists: boolean | null = null
      let githubHtmlUrl: string | null = null
      if (currentUser && githubToken) {
        if (refreshRemote) {
          const check = await this.githubService.checkRepoExistsCached(currentUser.login, cleanName, githubToken)
          githubExists = check.exists
          if (check.exists && check.htmlUrl) {
            githubHtmlUrl = check.htmlUrl
          }
        } else {
          const cached = this.githubService.getRepoCache(currentUser.login, cleanName)
          if (cached) {
            githubExists = cached.exists
            githubHtmlUrl = cached.htmlUrl || null
          }
        }
      }

      const nonGitOversized = await this.gitService.checkOversizedFiles(projectPath, [])

      return {
        path: projectPath,
        name,
        isGitRepo: false,
        techStack,
        gitBranch: null,
        remoteUrl: null,
        hasRemote: false,
        githubOwner: currentUser?.login || null,
        githubRepo: cleanName,
        githubExists,
        githubHtmlUrl,
        githubMatchStatus: 'not_git',
        changesCount: 0,
        aheadCount: 0,
        behindCount: 0,
        hasUpstream: false,
        status: 'not_git',
        changedFiles: [],
        lastCommit: null,
        sensitiveFilesFound: sensitiveFiles,
        hasGitIgnore,
        oversizedFiles: nonGitOversized.length > 0 ? nonGitOversized : undefined,
        updatedAt: Date.now(),
      }
    }

    // 1) Tek komutta branch, hasCommits, ahead/behind (upstream varsa) ve changedFiles al
    const statusV2 = await this.gitService.getStatusV2(projectPath)
    const changedFiles = statusV2.files
    const branch = statusV2.branch
    let ahead = statusV2.ahead
    let behind = statusV2.behind
    let hasUpstream = statusV2.hasUpstream

    // 2) Hızlı lokal okumalar (paralel)
    const [remoteInfo, sensitiveFiles, lastCommit] = await Promise.all([
      this.gitService.getRemoteInfo(projectPath),
      this.gitService.scanSensitiveFiles(projectPath, changedFiles),
      this.gitService.getLastCommit(projectPath),
    ])

    // Uzak referansları tazele: Yalnızca refreshRemote=true ve devre kesici kapalıysa çalışır
    const shouldRefreshRemote = refreshRemote && !this.circuitBreaker.isOpen()
    if (shouldRefreshRemote && remoteInfo.hasRemote) {
      await this.remoteSemaphore.run(async () => {
        try {
          const needsFetch = await this.gitService.hasRemoteUpdates(
            projectPath,
            'origin',
            branch,
            githubToken,
            currentUser?.login
          )
          if (needsFetch) {
            await this.gitService.fetchRemote(projectPath, 'origin', githubToken, currentUser?.login, branch)
          }
          this.circuitBreaker.recordSuccess()
        } catch {
          this.circuitBreaker.recordFailure()
        }
      })
      const ab = await this.gitService.getAheadBehind(projectPath, branch)
      ahead = ab.ahead
      behind = ab.behind
      hasUpstream = ab.hasUpstream
    }

    let githubExists: boolean | null = null
    let githubHtmlUrl: string | null = null
    let githubMatchStatus: Project['githubMatchStatus'] = 'unknown'
    let isRemoteEmpty: boolean = false
    let mismatchDetails: Project['mismatchDetails'] = undefined
    let scanError: string | undefined = undefined

    if (remoteInfo.hasRemote && remoteInfo.githubOwner && remoteInfo.githubRepo) {
      const cleanRepo = this.gitService.sanitizeRepoName(remoteInfo.githubRepo)

      if (githubToken) {
        if (shouldRefreshRemote) {
          const check = await this.githubService.checkRepoExistsCached(
            remoteInfo.githubOwner,
            cleanRepo,
            githubToken
          )
          githubExists = check.exists
          githubHtmlUrl =
            check.htmlUrl || `https://github.com/${remoteInfo.githubOwner}/${cleanRepo}`
          if (check.isEmpty !== undefined) {
            isRemoteEmpty = check.isEmpty
          }

          if (check.exists === true) {
            githubMatchStatus = 'matched'
          } else if (check.exists === false) {
            githubMatchStatus = 'not_on_github'
          } else {
            githubMatchStatus = 'unverified'
            scanError = check.error
          }
        } else {
          // Offline / yerel tarama: Sadece bellek içi önbelleği kontrol et, asla ağ çağrısı yapma
          const cached = this.githubService.getRepoCache(remoteInfo.githubOwner, cleanRepo)
          if (cached) {
            githubExists = cached.exists
            githubHtmlUrl = cached.htmlUrl || `https://github.com/${remoteInfo.githubOwner}/${cleanRepo}`
            if (cached.isEmpty !== undefined) isRemoteEmpty = cached.isEmpty
            githubMatchStatus = cached.exists === true ? 'matched' : cached.exists === false ? 'not_on_github' : 'unverified'
          } else {
            githubHtmlUrl = `https://github.com/${remoteInfo.githubOwner}/${cleanRepo}`
            githubMatchStatus = 'unverified'
          }
        }
      } else {
        githubHtmlUrl = `https://github.com/${remoteInfo.githubOwner}/${cleanRepo}`
        githubMatchStatus = 'unverified'
      }

      // Remote sahibi farklıysa ve kullanıcının aynı isimli başka bir deposu varsa uyar
      if (
        currentUser &&
        githubToken &&
        remoteInfo.githubOwner.toLowerCase() !== currentUser.login.toLowerCase()
      ) {
        if (refreshRemote) {
          const userRepoCheck = await this.githubService.checkRepoExistsCached(
            currentUser.login,
            cleanName,
            githubToken
          )
          if (userRepoCheck.exists === true) {
            mismatchDetails = {
              localRemote: `${remoteInfo.githubOwner}/${cleanRepo}`,
              suggestedRepo: `${currentUser.login}/${cleanName}`,
            }
            githubMatchStatus = 'different_remote'
          }
        } else {
          const cached = this.githubService.getRepoCache(currentUser.login, cleanName)
          if (cached?.exists === true) {
            mismatchDetails = {
              localRemote: `${remoteInfo.githubOwner}/${cleanRepo}`,
              suggestedRepo: `${currentUser.login}/${cleanName}`,
            }
            githubMatchStatus = 'different_remote'
          }
        }
      }
    } else if (remoteInfo.hasRemote) {
      githubMatchStatus = 'different_remote'
    } else {
      githubMatchStatus = 'no_remote'
      if (currentUser && githubToken) {
        if (refreshRemote) {
          const check = await this.githubService.checkRepoExistsCached(currentUser.login, cleanName, githubToken)
          if (check.exists === true) {
            githubExists = true
            githubHtmlUrl = check.htmlUrl || `https://github.com/${currentUser.login}/${cleanName}`
            mismatchDetails = {
              localRemote: 'Yok',
              suggestedRepo: `${currentUser.login}/${cleanName}`,
            }
          }
        } else {
          const cached = this.githubService.getRepoCache(currentUser.login, cleanName)
          if (cached?.exists === true) {
            githubExists = true
            githubHtmlUrl = cached.htmlUrl || `https://github.com/${currentUser.login}/${cleanName}`
            mismatchDetails = {
              localRemote: 'Yok',
              suggestedRepo: `${currentUser.login}/${cleanName}`,
            }
          }
        }
      }
    }

    // Yüksek seviye proje durumu
    let status: Project['status']
    if (!remoteInfo.hasRemote) {
      status = 'no_remote'
    } else if (githubMatchStatus === 'not_on_github') {
      status = 'not_on_github'
    } else if (ahead > 0 && behind > 0) {
      status = 'diverged'
    } else if (behind > 0) {
      status = 'behind'
    } else if (ahead > 0) {
      status = 'ahead'
    } else if (changedFiles.length > 0) {
      status = 'has_changes'
    } else {
      status = 'clean'
    }

    const gitOversized = await this.gitService.checkOversizedFiles(projectPath, changedFiles, ahead > 0)

    return {
      path: projectPath,
      name,
      isGitRepo: true,
      techStack,
      gitBranch: branch,
      remoteUrl: remoteInfo.remoteUrl,
      hasRemote: remoteInfo.hasRemote,
      githubOwner: remoteInfo.githubOwner,
      githubRepo: remoteInfo.githubRepo
        ? this.gitService.sanitizeRepoName(remoteInfo.githubRepo)
        : null,
      githubExists,
      githubHtmlUrl,
      githubMatchStatus,
      isRemoteEmpty,
      mismatchDetails,
      changesCount: changedFiles.length,
      aheadCount: ahead,
      behindCount: behind,
      hasUpstream,
      status,
      changedFiles,
      lastCommit,
      sensitiveFilesFound: sensitiveFiles,
      hasGitIgnore,
      oversizedFiles: gitOversized.length > 0 ? gitOversized : undefined,
      error: scanError,
      updatedAt: Date.now(),
    }
  }

  /**
   * Git olmayan klasörlerde hassas dosya kontrolü (git'e ihtiyaç duymaz)
   */
  private async scanSensitiveFilesNonGit(projectPath: string): Promise<string[]> {
    const found: string[] = []
    try {
      const entries = fs.readdirSync(projectPath, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isFile()) continue
        if (this.gitService.isSensitivePath(entry.name)) {
          found.push(entry.name)
        }
      }
    } catch {
      // okunamayan klasörler
    }
    return found.sort()
  }

  /**
   * Scan all immediate child directories inside rootDir
   */
  public async scanDirectory(
    rootDir: string,
    currentUser: GitHubUser | null,
    githubToken?: string,
    options: { refreshRemote?: boolean } = {}
  ): Promise<Project[]> {
    if (!rootDir || !fs.existsSync(rootDir)) return []
    try {
      if (!fs.statSync(rootDir).isDirectory()) return []
    } catch {
      return []
    }

    const targets: string[] = []

    // Kök dizin kendisi bir repo ise onu da dahil et
    if (this.gitService.isGitRepo(rootDir)) {
      targets.push(rootDir)
    }

    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true })
    } catch {
      return []
    }

    for (const entry of entries) {
      const name = entry.name
      if (name.startsWith('.')) continue
      if (IGNORED_DIRS.has(name) || IGNORED_DIRS.has(name.toLowerCase())) continue

      let isDir = entry.isDirectory()
      // Sembolik bağlantı / junction takip et (entry.isDirectory() bağlantılarda false döner)
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(path.join(rootDir, name)).isDirectory()
        } catch {
          isDir = false
        }
      }

      if (isDir) {
        targets.push(path.join(rootDir, name))
      }
    }

    // Sınırlı eşzamanlılık - çok fazla git süreci sistemi yorar
    const projects: Project[] = []
    const queue = [...targets]
    const refreshRemote = options.refreshRemote !== false

    const workers = Array.from({ length: Math.min(SCAN_CONCURRENCY, queue.length) }, async () => {
      while (queue.length > 0) {
        const dir = queue.shift()
        if (!dir) break
        // İlk açılışta uzak referansları tazelemek yerine lokal veriyi göster;
        // kullanıcı yenilediğinde veya arka plan taramasında güncel durum gelsin.
        // (Açılışta 100 proje için 100 fetch = çok yavaş açılış)
        try {
          const project = await this.scanSingleProject(dir, currentUser, githubToken, {
            refreshRemote,
          })
          projects.push(project)
        } catch (err) {
          console.error(`Proje taranamadı: ${dir}`, err)
        }
      }
    })

    await Promise.all(workers)

    // Öncelik: aksiyon gerektirenler önce, sonra alfabetik
    const priority = (p: Project): number => {
      if (p.sensitiveFilesFound.length > 0) return 0
      if (!p.isGitRepo) return 1
      if (!p.hasRemote) return 2
      if (p.githubMatchStatus === 'not_on_github') return 2
      if (p.status === 'diverged' || p.status === 'behind') return 3
      if (p.changesCount > 0 || p.aheadCount > 0) return 4
      return 5
    }

    projects.sort((a, b) => {
      const pa = priority(a)
      const pb = priority(b)
      if (pa !== pb) return pa - pb
      return a.name.localeCompare(b.name, 'tr')
    })

    return projects
  }
}
