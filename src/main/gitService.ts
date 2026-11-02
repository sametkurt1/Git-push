import { spawn, execFile, ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { ChangedFile, GitInstallInfo, IncomingCommit, LastCommit, TechStack } from '../shared/types'

/** Unit Separator - kullanılmayan güvenli ayırıcı (commit mesajlarında "|" olabilir) */
const SEP = '\x1f'

/** GitHub'ın kesin dosya boyutu sınırı (bu boyutun üzerindeki dosyalar push'u reddettirir) */
export const GITHUB_FILE_LIMIT_BYTES =
  Number(process.env.GPM_FILE_LIMIT_BYTES) > 0
    ? Number(process.env.GPM_FILE_LIMIT_BYTES)
    : 100 * 1024 * 1024

/** Varsayılan git komutu zaman aşımı */
const DEFAULT_TIMEOUT_MS = 60_000
/** Push gibi büyük veri taşıyan komutlar için zaman aşımı (2 dakika) */
export const NETWORK_TIMEOUT_MS = 120_000

export interface ExecOptions {
  /** Zaman aşımı (ms). Varsayılan 120 sn. */
  timeoutMs?: number
  /** stdin'e yazılacak veri (verilirse stdin kapatılır) */
  input?: string
  /** stderr'den gelen her ilerleme parçası için çağrılır (\r ve \n ile bölünmüş) */
  onStderr?: (line: string) => void
  /** Etkileşime izin ver (Git Credential Manager tarayıcı/giriş penceresi açabilsin) */
  interactive?: boolean
  maxBuffer?: number
}

export interface OversizedFile {
  path: string
  size: number
}

/**
 * Süreç AĞACINI sonlandırır.
 * Windows'ta `git` aslında `cmd\git.exe` sarmalayıcısıdır; sadece onu öldürmek gerçek
 * git.exe'yi (ve git-remote-https'i) arkada çalışır bırakır, pipe'lar açık kalır ve
 * uygulama "pushlanıyor..." ekranında dakikalarca asılı kalırdı.
 */
function killTree(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {})
    } catch {
      child.kill()
    }
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
}

/**
 * decodeURIComponent güvenli sarmalayıcı.
 * "100% Off", "50% İndirim" gibi klasör adları URIError fırlatır ve tüm taramayı çökertir.
 */
function safeDecode(value: string): string {
  if (!value) return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export interface AheadBehindResult {
  ahead: number
  behind: number
  /** Yerel dalın bir upstream (tracking) dalı var mı? */
  hasUpstream: boolean
}

export interface StatusV2Result {
  branch: string | null
  hasCommits: boolean
  ahead: number
  behind: number
  hasUpstream: boolean
  files: ChangedFile[]
}

export class GitService {
  private gitPath: string = 'git'

  constructor(customGitPath?: string) {
    if (customGitPath) {
      this.gitPath = customGitPath
    }
  }

  public setGitPath(newPath: string) {
    this.gitPath = newPath?.trim() || 'git'
  }

  /**
   * Helper to scrub sensitive GitHub tokens from strings
   */
  private sanitizeOutput(text: string): string {
    if (!text) return ''
    return text
      .replace(/https?:\/\/[^\s/@]+@github\.com/gi, 'https://***@github.com')
      .replace(/x-access-token:[^@\s"']+@/g, 'x-access-token:***@')
      .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, (m) => `${m.slice(0, 4)}***`)
      .replace(/github_pat_[A-Za-z0-9_]{10,}/g, (m) => `${m.slice(0, 11)}***`)
  }

  /**
   * Safely execute a git command without shell string evaluation.
   * Tüm çağrılar env tabanlıdır; token'lar argv içine girmez.
   *
   * spawn kullanılır (execFile değil): zaman aşımında tüm süreç ağacı öldürülür,
   * stdin verilebilir ve push ilerlemesi canlı okunabilir.
   */
  public exec(
    args: string[],
    cwd?: string,
    extraEnv?: Record<string, string>,
    executableOverride?: string,
    opts: ExecOptions & { rawStdout?: boolean } = {}
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const maxBuffer = opts.maxBuffer ?? 50 * 1024 * 1024

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LC_ALL: 'en_US.UTF-8',
        // Hiçbir komut konsol kimlik sorusunda sıkışıp kalmasın
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new',
        GIT_OPTIONAL_LOCKS: '0',
        ...extraEnv,
      }
      if (opts.interactive) {
        // Git Credential Manager kendi giriş penceresini/tarayıcıyı açabilsin
        delete env.GCM_INTERACTIVE
        delete env.GCM_MODALPROMPT
      } else if (!extraEnv?.GCM_INTERACTIVE) {
        env.GCM_INTERACTIVE = 'Never'
        env.GCM_MODALPROMPT = '0'
      }

      let child: ChildProcess
      try {
        child = spawn(executableOverride || this.gitPath, args, {
          cwd,
          env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      } catch (spawnErr: any) {
        const e = new Error(spawnErr?.message || 'Git başlatılamadı')
        ;(e as any).code = spawnErr?.code
        reject(e)
        return
      }

      const outChunks: Buffer[] = []
      const errChunks: Buffer[] = []
      let outLen = 0
      let errLen = 0
      let timedOut = false
      let overflow = false
      let settled = false
      let pendingProgress = ''

      const timer = setTimeout(() => {
        timedOut = true
        killTree(child)
      }, timeoutMs)

      child.stdout?.on('data', (d: Buffer) => {
        outLen += d.length
        if (outLen > maxBuffer) {
          overflow = true
          killTree(child)
          return
        }
        outChunks.push(d)
      })

      child.stderr?.on('data', (d: Buffer) => {
        errLen += d.length
        if (errLen <= maxBuffer) errChunks.push(d)
        if (opts.onStderr) {
          pendingProgress += d.toString('utf8')
          const parts = pendingProgress.split(/[\r\n]+/)
          pendingProgress = parts.pop() || ''
          for (const p of parts) {
            const line = p.trim()
            if (line) {
              try {
                opts.onStderr(this.sanitizeOutput(line))
              } catch {
                // ilerleme geri çağrısı hataları komutu bozmasın
              }
            }
          }
        }
      })

      if (opts.input !== undefined) {
        child.stdin?.on('error', () => {})
        child.stdin?.end(opts.input)
      } else {
        child.stdin?.end()
      }

      const finish = (code: number | null, spawnError?: any) => {
        if (settled) return
        settled = true
        clearTimeout(timer)

        const rawStdout = Buffer.concat(outChunks).toString('utf8')
        const cleanStdout = opts.rawStdout ? rawStdout : this.sanitizeOutput(rawStdout)
        const cleanStderr = this.sanitizeOutput(Buffer.concat(errChunks).toString('utf8'))

        if (spawnError || timedOut || overflow || code !== 0) {
          let rawMessage: string
          if (timedOut) {
            rawMessage =
              `Git komutu ${Math.round(timeoutMs / 1000)} saniye içinde tamamlanamadı ve durduruldu.\n` +
              cleanStderr
          } else if (overflow) {
            rawMessage = 'Git komutu çok büyük çıktı üretti ve durduruldu.'
          } else {
            rawMessage =
              cleanStderr ||
              (opts.rawStdout ? '' : cleanStdout) ||
              spawnError?.message ||
              `Git komutu başarısız oldu (çıkış kodu ${code})`
          }
          const formattedError = new Error(this.sanitizeOutput(rawMessage).trim())
          ;(formattedError as any).code = spawnError?.code ?? code
          ;(formattedError as any).stderr = cleanStderr
          ;(formattedError as any).stdout = opts.rawStdout ? '' : cleanStdout
          ;(formattedError as any).timedOut = timedOut
          ;(formattedError as any).rawError = spawnError
          reject(formattedError)
        } else {
          // DİKKAT: stdout BURADA trim EDİLMEZ.
          // `git status --porcelain -z` çıktısı " M path" gibi bir boşlukla başlar;
          // trim() ilk karakteri (porcelain durum kodu) sessizce yutuyordu ve
          // Türkçe karakterli yollarda ilk harf kayboluyordu.
          // Çağıranlar kendi ihtiyacına göre .trim() uygular.
          resolve({ stdout: cleanStdout, stderr: cleanStderr.trim() })
        }
      }

      child.on('error', (err) => finish(null, err))
      child.on('close', (code) => finish(code))
      child.on('exit', (code) => {
        // Windows'ta git.exe sonlandığında alt süreçlerin pipe'ları açık tutması durumunda asılı kalmayı önle
        setTimeout(() => finish(code), 250)
      })
    })
  }

  /**
   * Belirtilen yolun gerçekten çalışan bir git executable'ı olup olmadığını doğrular.
   * `checkInstalled` fallback yolları denediği için burada KULLANILMAZ:
   * yanlış yol verilmiş olsa bile sistemdeki gerçek git'i bulup "geçerli" derdi.
   */
  public async validateGitPath(candidate: string): Promise<{ valid: boolean; version: string }> {
    const clean = candidate?.trim()
    if (!clean) return { valid: false, version: '' }
    try {
      const { stdout } = await this.exec(['--version'], undefined, undefined, clean)
      const match = stdout.trim().match(/git version ([\d.]+)/i)
      return { valid: true, version: match ? match[1] : stdout.trim() }
    } catch {
      return { valid: false, version: '' }
    }
  }

  /**
   * Check if Git is installed and available
   */
  public async checkInstalled(): Promise<GitInstallInfo> {
    try {
      const { stdout } = await this.exec(['--version'])
      const clean = stdout.trim()
      const match = clean.match(/git version ([\d.]+)/i)
      return {
        installed: true,
        version: match ? match[1] : clean,
        path: this.gitPath,
      }
    } catch (err: any) {
      // Try fallback common Windows git paths if default 'git' failed
      const candidates = [
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Programs\\Git\\cmd\\git.exe'),
        path.join(process.env.ProgramW6432 || '', 'Git\\cmd\\git.exe'),
      ].filter(Boolean)

      for (const fallback of candidates) {
        if (fs.existsSync(fallback)) {
          try {
            this.gitPath = fallback
            const { stdout } = await this.exec(['--version'])
            return {
              installed: true,
              version: stdout.trim().replace(/^git version /i, ''),
              path: fallback,
            }
          } catch {
            // continue checking
          }
        }
      }

      this.gitPath = 'git'
      return {
        installed: false,
        version: '',
        path: this.gitPath,
        error: err.message || 'Git bilgisayarınızda bulunamadı.',
      }
    }
  }

  /**
   * Check if a directory is a git repository.
   * Worktree ve submodule'lerde `.git` bir DOSYADIR, bu yüzden sadece varlığı kontrol ediyoruz.
   */
  public isGitRepo(projectPath: string): boolean {
    try {
      if (!projectPath || !fs.existsSync(projectPath)) return false
      const gitPath = path.join(projectPath, '.git')
      const stat = fs.statSync(gitPath)
      // .git klasör (normal repo) veya dosya (worktree/submodule) olabilir
      return stat.isDirectory() || stat.isFile()
    } catch {
      return false
    }
  }

  /**
   * Get porcelain changes in the working directory.
   *
   * -z (NUL ayrılmış) kullanılır: Türkçe karakterli ve boşluklu dosya yolları bozulmaz.
   * --untracked-files=all KULLANILIR: takip edilmeyen bir klasörün İÇİNDEKİ .env
   * dosyalarını da görebilmek için. (--untracked-files=normal kullanılsaydı
   * "backend/" olarak tek satırda listelenir ve içindeki .env gözden kaçardı -
   * bu, uygulamanın en kritik güvenlik özelliğini delerdi.)
   */
  public async getStatus(projectPath: string): Promise<ChangedFile[]> {
    try {
      const { stdout } = await this.exec(
        ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
        projectPath
      )
      if (!stdout) return []

      const raw = stdout.split('\0').filter((s) => s.length > 0)
      const files: ChangedFile[] = []

      for (let i = 0; i < raw.length; i++) {
        const entry = raw[i]
        if (entry.length < 3) continue

        const code = entry.substring(0, 2)
        let filePath = entry.substring(3)

        // Yeniden adlandırmalarda -z formatı: "R  <yeni>\0<eski>"
        if (code[0] === 'R' || code[1] === 'R' || code[0] === 'C' || code[1] === 'C') {
          const oldPath = raw[i + 1]
          if (oldPath !== undefined) i++
          filePath = filePath
          void oldPath
        }

        // Son çare: tırnak içinde kalan yol (nadir)
        if (filePath.startsWith('"') && filePath.endsWith('"')) {
          filePath = filePath.slice(1, -1)
        }

        // Birleşik (unmerged) durumlar önceliklidir: AA/DD/UU/AU/UA/UD/DU
        const unmerged =
          code === 'DD' || code === 'AU' || code === 'UD' || code === 'UA' || code === 'DU' || code === 'AA' || code === 'UU'

        let status: ChangedFile['status']
        if (code === '??') {
          status = '??'
        } else if (unmerged) {
          status = 'U'
        } else if (code.includes('A')) {
          status = 'A'
        } else if (code.includes('D')) {
          status = 'D'
        } else if (code.includes('R')) {
          status = 'R'
        } else if (code.includes('C')) {
          status = 'C'
        } else {
          status = 'M'
        }

        const staged = code[0] !== ' ' && code[0] !== '?'

        files.push({
          path: filePath,
          status,
          staged,
          isSensitive: this.isSensitivePath(filePath),
        })
      }

      return files
    } catch (err: any) {
      console.error(`getStatus hatası (${projectPath}):`, err?.message || err)
      return []
    }
  }

  /**
   * Git 2.11+ porcelain v2 durum ayrıştırması.
   * Tek bir git komutu ile:
   * - Aktif branch
   * - Depoda commit var mı
   * - Ahead / Behind sayıları ve Upstream durumu
   * - Değiştirilmiş / takip edilmeyen dosyalar
   * elde edilir (normalde 4-5 ayrı git sürecinin yaptığı iş).
   */
  public async getStatusV2(projectPath: string): Promise<StatusV2Result> {
    try {
      const { stdout } = await this.exec(
        ['-c', 'core.quotePath=false', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
        projectPath
      )
      if (!stdout) {
        return { branch: null, hasCommits: false, ahead: 0, behind: 0, hasUpstream: false, files: [] }
      }

      const raw = stdout.split('\0').filter((s) => s.length > 0)
      let branch: string | null = null
      let hasCommits = true
      let ahead = 0
      let behind = 0
      let hasUpstream = false
      const files: ChangedFile[] = []

      for (let i = 0; i < raw.length; i++) {
        const entry = raw[i]
        if (!entry) continue

        if (entry.startsWith('# branch.oid ')) {
          const oid = entry.slice(13).trim()
          if (oid === '(initial)') {
            hasCommits = false
          }
        } else if (entry.startsWith('# branch.head ')) {
          const head = entry.slice(14).trim()
          branch = head === '(detached)' ? null : (head || null)
        } else if (entry.startsWith('# branch.upstream ')) {
          hasUpstream = true
        } else if (entry.startsWith('# branch.ab ')) {
          const match = entry.slice(12).trim().match(/\+(\d+)\s+-(\d+)/)
          if (match) {
            ahead = parseInt(match[1], 10) || 0
            behind = parseInt(match[2], 10) || 0
          }
        } else if (entry.startsWith('? ')) {
          const filePath = entry.slice(2)
          files.push({
            path: filePath,
            status: '??',
            staged: false,
            isSensitive: this.isSensitivePath(filePath),
          })
        } else if (entry.startsWith('u ')) {
          const parts = entry.split(' ')
          const filePath = parts.slice(10).join(' ')
          files.push({
            path: filePath,
            status: 'U',
            staged: false,
            isSensitive: this.isSensitivePath(filePath),
          })
        } else if (entry.startsWith('1 ')) {
          const parts = entry.split(' ')
          const xy = parts[1] || '..'
          const filePath = parts.slice(8).join(' ')
          const staged = xy[0] !== '.'
          const code = staged ? xy[0] : xy[1]
          let status: ChangedFile['status'] = 'M'
          if (code === 'A') status = 'A'
          else if (code === 'D') status = 'D'
          else if (code === 'R') status = 'R'
          else if (code === 'C') status = 'C'
          files.push({
            path: filePath,
            status,
            staged,
            isSensitive: this.isSensitivePath(filePath),
          })
        } else if (entry.startsWith('2 ')) {
          const parts = entry.split(' ')
          const xy = parts[1] || '..'
          const filePath = parts.slice(9).join(' ')
          const origPath = raw[i + 1]
          if (origPath !== undefined && !origPath.startsWith('#') && !origPath.startsWith('1 ') && !origPath.startsWith('2 ') && !origPath.startsWith('? ') && !origPath.startsWith('u ')) {
            i++
          }
          const staged = xy[0] !== '.'
          files.push({
            path: filePath,
            status: 'R',
            staged,
            isSensitive: this.isSensitivePath(filePath),
          })
        }
      }

      // Upstream yoksa ve commit varsa, ahead sayısını hesapla
      if (!hasUpstream && hasCommits) {
        try {
          const { stdout: revOut } = await this.exec(
            ['rev-list', '--count', 'HEAD', '--not', '--remotes'],
            projectPath,
            undefined,
            undefined,
            { timeoutMs: 5000 }
          )
          ahead = parseInt(revOut.trim(), 10) || 0
        } catch {
          ahead = 0
        }
      }

      return {
        branch,
        hasCommits,
        ahead,
        behind,
        hasUpstream,
        files: files.slice(0, 1000),
      }
    } catch {
      return { branch: null, hasCommits: false, ahead: 0, behind: 0, hasUpstream: false, files: [] }
    }
  }

  /**
   * Current active branch. Detached HEAD veya commit yoksa null döner.
   */
  public async getBranch(projectPath: string): Promise<string | null> {
    try {
      const { stdout } = await this.exec(['branch', '--show-current'], projectPath)
      const branch = stdout.trim()
      return branch.length > 0 ? branch : null
    } catch {
      return null
    }
  }

  /**
   * Devam eden çok adımlı bir Git işlemi var mı?
   * Rebase/merge sürerken yeni pull/push başlatmak veri kaybına veya
   * anlaşılmaz "already a rebase-merge directory" hatalarına yol açar.
   */
  public async getInProgressOperation(
    projectPath: string
  ): Promise<'rebase' | 'merge' | 'cherry-pick' | 'revert' | null> {
    const gitPath = async (name: string): Promise<string> => {
      try {
        const { stdout } = await this.exec(['rev-parse', '--git-path', name], projectPath, undefined, undefined, {
          timeoutMs: 5000,
        })
        return stdout.trim()
      } catch {
        return ''
      }
    }

    const exists = async (name: string): Promise<boolean> => {
      const relative = await gitPath(name)
      if (!relative) return false
      try {
        return fs.existsSync(path.resolve(projectPath, relative))
      } catch {
        return false
      }
    }

    if (await exists('rebase-merge')) return 'rebase'
    if (await exists('rebase-apply')) return 'rebase'
    if (await exists('MERGE_HEAD')) return 'merge'
    if (await exists('CHERRY_PICK_HEAD')) return 'cherry-pick'
    if (await exists('REVERT_HEAD')) return 'revert'
    if (await exists('sequencer/todo')) return 'cherry-pick'
    return null
  }

  /**
   * Çözülmemiş (unmerged) dosya var mı?
   * Push sırasında `git add .` çalıştırmadan ÖNCE kontrol edilir; aksi halde
   * çakışma işaretleri (<<<<<<<) commit edilebilir.
   */
  public async hasUnmergedFiles(projectPath: string): Promise<boolean> {
    try {
      const { stdout } = await this.exec(
        ['ls-files', '--unmerged', '-z'],
        projectPath,
        undefined,
        undefined,
        { timeoutMs: 5000 }
      )
      return stdout.length > 0
    } catch {
      return false
    }
  }

  /**
   * Pull/push başlamadan önce engelleyici bir durum (yarım kalmış işlem veya
   * çözülmemiş çakışma) varsa kullanıcıya gösterilecek mesajı döndürür.
   * `main.ts` push sırasında `git add .` çalıştırmadan ÖNCE bunu çağırır.
   */
  public async getSyncBlockReason(
    projectPath: string,
    action: 'push' | 'pull'
  ): Promise<string | null> {
    const op = await this.getInProgressOperation(projectPath)
    if (op) return this.inProgressOperationMessage(op)

    if (await this.hasUnmergedFiles(projectPath)) {
      return action === 'push'
        ? 'Projede çözülmemiş çakışmalar (unmerged files) var. Push etmeden önce çakışmaları çözüp commit edin.'
        : 'Projede çözülmemiş çakışmalar (unmerged files) var. Pull işleminden önce çakışmaları çözüp commit edin veya `git rebase --abort` çalıştırın.'
    }

    return null
  }

  /** Devam eden işlem için kullanıcıya gösterilecek açıklama */
  private inProgressOperationMessage(
    op: 'rebase' | 'merge' | 'cherry-pick' | 'revert'
  ): string {
    const label =
      op === 'rebase'
        ? 'rebase'
        : op === 'merge'
          ? 'merge'
          : op === 'cherry-pick'
            ? 'cherry-pick'
            : 'revert'
    return (
      `Projede devam eden bir ${label} işlemi var. Veri kaybını önlemek için işlem durduruldu. ` +
      'Lütfen önce terminalde bu işlemi tamamlayın veya `git rebase --abort` / `git merge --abort` ile iptal edin.'
    )
  }

  /**
   * Yerel dalın upstream bilgisini döndürür (remote adı + dal adı).
   * `origin` dışındaki remote'lar da raporlanır; çağıran taraf hangisini
   * kullanacağına karar verir.
   */
  private async getUpstreamInfo(
    projectPath: string,
    branch: string
  ): Promise<{ remote: string; branch: string } | null> {
    try {
      const { stdout } = await this.exec(
        ['for-each-ref', `--format=%(upstream:remotename)${SEP}%(upstream:lstrip=3)`, `refs/heads/${branch}`],
        projectPath,
        undefined,
        undefined,
        { timeoutMs: 5000 }
      )
      const line = stdout.split(/\r?\n/).find((entry) => entry.includes(SEP)) || ''
      const [remote, upstreamBranch] = line.split(SEP)
      if (remote?.trim() && upstreamBranch?.trim()) {
        return { remote: remote.trim(), branch: upstreamBranch.trim() }
      }
      return null
    } catch {
      return null
    }
  }

  /**
   * Uzak deponun varsayılan dalını (HEAD symbolic ref) bulur.
   * HEAD yoksa mevcut dallardan main/master/ilk dal seçilir.
   * Uzak depo boşsa null döner.
   */
  private async getRemoteDefaultBranch(
    projectPath: string,
    remote: string,
    authArgs: string[],
    extraEnv?: Record<string, string>
  ): Promise<string | null> {
    let stdout = ''
    try {
      const result = await this.exec(
        [...authArgs, 'ls-remote', '--symref', remote, 'HEAD'],
        projectPath,
        extraEnv,
        undefined,
        { timeoutMs: 15_000 }
      )
      stdout = result.stdout
    } catch {
      // --symref desteklenmeyen/boş remote: dalları ayrıca listeleyeceğiz.
      stdout = ''
    }

    const symref = stdout.match(/^ref:\s+refs\/heads\/([^\s]+)\s+HEAD/m)
    if (symref?.[1]) return symref[1]

    const { stdout: headsOut } = await this.exec(
      [...authArgs, 'ls-remote', '--heads', remote],
      projectPath,
      extraEnv,
      undefined,
      { timeoutMs: 15_000 }
    )

    const branches = headsOut
      .split(/\r?\n/)
      .map((line) => line.split(/\s+/)[1] || '')
      .filter((ref) => ref.startsWith('refs/heads/'))
      .map((ref) => ref.slice('refs/heads/'.length))
      .filter(Boolean)

    if (branches.length === 0) return null
    if (branches.includes('main')) return 'main'
    if (branches.includes('master')) return 'master'
    return branches[0]
  }

  /** Fetch hatası gerçekten "uzak dal yok" anlamına mı geliyor? */
  private isMissingRemoteRefError(err: any): boolean {
    const raw = `${err?.stderr || ''}\n${err?.message || ''}`.toLowerCase()
    return (
      raw.includes("couldn't find remote ref") ||
      raw.includes('could not find remote ref') ||
      raw.includes('remote ref does not exist') ||
      (raw.includes('remote branch') && raw.includes('not found'))
    )
  }

  /**
   * İstenen dalı force-prefix ile fetch eder. Dal uzakta yoksa uzak deponun
   * varsayılan dalına düşer. Uzak depo tamamen boşsa branch=null döner.
   */
  private async resolveAndFetchRemoteBranch(
    projectPath: string,
    remote: string,
    preferredBranch: string,
    authArgs: string[],
    extraEnv?: Record<string, string>,
    onStderr?: (line: string) => void,
    timeoutMs: number = NETWORK_TIMEOUT_MS
  ): Promise<{ branch: string | null; usedFallback: boolean }> {
    const fetchBranch = async (branchName: string) => {
      await this.exec(
        [
          ...authArgs,
          'fetch',
          remote,
          `+refs/heads/${branchName}:refs/remotes/${remote}/${branchName}`,
        ],
        projectPath,
        extraEnv,
        undefined,
        { timeoutMs, onStderr }
      )
    }

    try {
      await fetchBranch(preferredBranch)
      return { branch: preferredBranch, usedFallback: false }
    } catch (err: any) {
      if (!this.isMissingRemoteRefError(err)) throw err

      let defaultBranch: string | null
      try {
        defaultBranch = await this.getRemoteDefaultBranch(projectPath, remote, authArgs, extraEnv)
      } catch {
        // Ağ/kimlik hatası: asıl fetch hatasını koru.
        throw err
      }

      if (!defaultBranch) return { branch: null, usedFallback: false }
      if (defaultBranch === preferredBranch) throw err

      await fetchBranch(defaultBranch)
      return { branch: defaultBranch, usedFallback: true }
    }
  }

  /**
   * Uzak depoda yerel izleme referansına göre değişiklik olup olmadığını
   * ağır `git fetch` çalıştırmadan `git ls-remote` ile hızlıca kontrol eder.
   */
  public async hasRemoteUpdates(
    projectPath: string,
    remote: string = 'origin',
    branch?: string | null,
    authToken?: string,
    username?: string | null
  ): Promise<boolean> {
    try {
      const localBranch = branch || (await this.getBranch(projectPath))
      if (!localBranch) return false

      // Yerel dal farklı adlı bir uzak dalı takip ediyorsa doğru ref karşılaştırılır.
      const upstream = await this.getUpstreamInfo(projectPath, localBranch)
      const targetBranch =
        upstream && upstream.remote === remote ? upstream.branch : localBranch

      let localTrackingSha = ''
      try {
        const { stdout } = await this.exec(
          ['rev-parse', `refs/remotes/${remote}/${targetBranch}`],
          projectPath,
          undefined,
          undefined,
          { timeoutMs: 5000 }
        )
        localTrackingSha = stdout.trim()
        if (!localTrackingSha) return true
      } catch {
        return true
      }

      const authArgs = this.buildAuthArgs(authToken, username)
      const { stdout: remoteOut } = await this.exec(
        [...authArgs, 'ls-remote', '--heads', remote, `refs/heads/${targetBranch}`],
        projectPath,
        undefined,
        undefined,
        { timeoutMs: 6000 }
      )
      const remoteSha = remoteOut.trim().split(/\s+/)[0] || ''
      if (!remoteSha) return false
      return remoteSha !== localTrackingSha
    } catch {
      return false
    }
  }

  /**
   * Uzak referansları tazeler (git fetch).
   * Yalnızca mevcut aktif branch fetch edilir (+refs/heads/<b>:refs/remotes/origin/<b>).
   */
  public async fetchRemote(
    projectPath: string,
    remote: string = 'origin',
    authToken?: string,
    username?: string | null,
    branch?: string | null
  ): Promise<boolean> {
    try {
      const requestedBranch = branch || (await this.getBranch(projectPath))
      if (!requestedBranch) {
        const authArgs = this.buildAuthArgs(authToken, username)
        await this.exec(
          [...authArgs, 'fetch', '--quiet', remote, `+refs/heads/*:refs/remotes/${remote}/*`],
          projectPath,
          undefined,
          undefined,
          { timeoutMs: 15_000 }
        )
        return true
      }

      // Yerel dal farklı adlı bir uzak dalı takip ediyorsa (main -> origin/master)
      // yanlış ref'i fetch etmemek için upstream hedefi kullanılır.
      const upstream = await this.getUpstreamInfo(projectPath, requestedBranch)
      const targetBranch =
        upstream && upstream.remote === remote ? upstream.branch : requestedBranch
      const refspec = `+refs/heads/${targetBranch}:refs/remotes/${remote}/${targetBranch}`
      const authArgs = this.buildAuthArgs(authToken, username)
      // + prefix kritik: uzak geçmiş force-push ile yeniden yazıldıysa
      // (non-fast-forward) fetch'in reddedilmemesi gerekir.
      await this.exec(
        [...authArgs, 'fetch', '--quiet', remote, refspec],
        projectPath,
        undefined,
        undefined,
        { timeoutMs: 15_000 }
      )
      return true
    } catch {
      return false
    }
  }

  /**
   * Ahead / behind sayıları.
   * Upstream yoksa (hiç push edilmemiş ya da remote değişmiş) origin/<branch> ve
   * `--not --remotes` ile düşen commitler hesaplanır. Aksi halde "pushlanmamış
   * commit var ama aheadCount = 0" hatası oluşurdu.
   */
  public async getAheadBehind(
    projectPath: string,
    branchName?: string | null
  ): Promise<AheadBehindResult> {
    const branch = branchName || (await this.getBranch(projectPath))
    if (!branch) return { ahead: 0, behind: 0, hasUpstream: false }

    // 1) Upstream varsa en doğru yöntem
    try {
      const { stdout } = await this.exec(['rev-list', '--left-right', '--count', `HEAD...@{u}`], projectPath)
      const parts = stdout.trim().split(/\s+/)
      if (parts.length >= 2) {
        return {
          ahead: parseInt(parts[0], 10) || 0,
          behind: parseInt(parts[1], 10) || 0,
          hasUpstream: true,
        }
      }
    } catch {
      // upstream yok -> aşağıdaki fallback'lere düş
    }

    // 2) Upstream yoksa: remote branch var mı?
    try {
      const { stdout } = await this.exec(
        ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`],
        projectPath
      )
      const parts = stdout.trim().split(/\s+/)
      if (parts.length >= 2) {
        return {
          ahead: parseInt(parts[0], 10) || 0,
          behind: parseInt(parts[1], 10) || 0,
          hasUpstream: false,
        }
      }
    } catch {
      // origin/<branch> yok
    }

    // 3) Hiçbir remote branch yok: tüm commitler push edilmemiş sayılır
    try {
      const hasCommits = await this.hasAnyCommits(projectPath)
      if (!hasCommits) return { ahead: 0, behind: 0, hasUpstream: false }
      const { stdout } = await this.exec(['rev-list', '--count', 'HEAD', '--not', '--remotes'], projectPath)
      return { ahead: parseInt(stdout.trim(), 10) || 0, behind: 0, hasUpstream: false }
    } catch {
      return { ahead: 0, behind: 0, hasUpstream: false }
    }
  }

  /**
   * Sanitize a repository name to follow GitHub's rules:
   * Only alphanumeric, hyphens, underscores, and dots. Max 100 chars.
   */
  public sanitizeRepoName(name: string): string {
    if (!name) return 'project'
    const decoded = safeDecode(String(name)).trim()
    const cleaned = decoded
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9._-]/g, '')
      .replace(/-{2,}/g, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/^[._-]+|[._-]+$/g, '')
      .replace(/\.git$/i, '')
      .slice(0, 100)
      .replace(/[._-]+$/g, '')
    return cleaned || 'project'
  }

  /**
   * Get remote URL and parsed GitHub owner & repository.
   * TARAAMA sırasında remote URL'si DEĞİŞTİRİLMEZ (veri kaybı riski).
   */
  public async getRemoteInfo(projectPath: string): Promise<{
    remoteUrl: string | null
    hasRemote: boolean
    githubOwner: string | null
    githubRepo: string | null
  }> {
    try {
      const { stdout } = await this.exec(['remote', 'get-url', 'origin'], projectPath)
      const remoteUrl = stdout.trim()
      if (!remoteUrl) {
        return { remoteUrl: null, hasRemote: false, githubOwner: null, githubRepo: null }
      }

      const parsed = this.parseGitHubUrl(remoteUrl)
      return {
        remoteUrl,
        hasRemote: true,
        githubOwner: parsed?.owner || null,
        githubRepo: parsed?.repo || null,
      }
    } catch {
      return { remoteUrl: null, hasRemote: false, githubOwner: null, githubRepo: null }
    }
  }

  /**
   * Parse GitHub URL into owner and repo (SSH + HTTPS, tolerates bad characters)
   */
  public parseGitHubUrl(url: string): { owner: string; repo: string } | null {
    if (!url) return null
    const raw = String(url).trim().replace(/\.git$/i, '')
    const cleaned = safeDecode(raw)
    const match = cleaned.match(/github\.com[:/]([^/]+)\/([^/]+)$/i)
    if (match) {
      const owner = match[1].trim()
      if (!owner) return null
      return {
        owner,
        repo: this.sanitizeRepoName(match[2]),
      }
    }
    return null
  }

  /**
   * Get last commit info (delimiter-safe)
   */
  public async getLastCommit(projectPath: string): Promise<LastCommit | null> {
    try {
      const { stdout } = await this.exec(['log', '-1', `--format=%h${SEP}%s${SEP}%an${SEP}%cr${SEP}%cI`], projectPath)
      if (!stdout) return null
      const parts = stdout.split(SEP)
      if (parts.length < 5) return null
      return {
        hash: parts[0].trim(),
        message: parts[1],
        author: parts[2].trim(),
        relativeTime: parts[3].trim(),
        date: parts[4].trim(),
      }
    } catch {
      return null
    }
  }

  /**
   * GitHub 100 MB'dan büyük dosyaları kabul etmez.
   * Henüz commit edilmemiş veya unpushed commit'lerde 100 MB üzeri dosya olup olmadığını kontrol eder.
   */
  public async checkOversizedFiles(
    projectPath: string,
    knownChanges?: ChangedFile[],
    hasUnpushedCommits?: boolean
  ): Promise<OversizedFile[]> {
    const oversized: Map<string, number> = new Map()
    const limit = Number(process.env.GPM_FILE_LIMIT_BYTES) > 0
      ? Number(process.env.GPM_FILE_LIMIT_BYTES)
      : GITHUB_FILE_LIMIT_BYTES

    // 1) Çalışma alanındaki değiştirilmiş/takip edilmeyen dosyaları kontrol et
    const changes = knownChanges ?? (await this.getStatus(projectPath))
    for (const change of changes) {
      if (change.status === 'D') continue
      const fullPath = path.join(projectPath, change.path)
      try {
        if (fs.existsSync(fullPath)) {
          const stat = fs.statSync(fullPath)
          if (stat.isFile() && stat.size >= limit) {
            oversized.set(change.path, stat.size)
          }
        }
      } catch {
        // erişilemeyen dosyalar
      }
    }

    // 2) Eğer depoda unpushed commit varsa, bu commit'lerdeki 100MB+ nesneleri kontrol et
    if (this.isGitRepo(projectPath) && hasUnpushedCommits !== false) {
      try {
        const hasCommits = await this.hasAnyCommits(projectPath)
        if (hasCommits) {
          const { stdout } = await this.exec(
            ['rev-list', '--objects', 'HEAD', '--not', '--remotes'],
            projectPath,
            undefined,
            undefined,
            { timeoutMs: 5000 }
          )
          if (stdout.trim()) {
            const objectLines = stdout.trim().split(/\r?\n/).filter(Boolean)
            const oidsWithPaths = objectLines
              .map((line) => {
                const parts = line.split(/\s+/)
                return { oid: parts[0], path: parts.slice(1).join(' ') }
              })
              .filter((x) => x.path)

            if (oidsWithPaths.length > 0) {
              const oids = oidsWithPaths.map((x) => x.oid).join('\n') + '\n'
              const { stdout: batchOut } = await this.exec(
                ['cat-file', '--batch-check=%(objecttype) %(objectsize) %(objectname)'],
                projectPath,
                undefined,
                undefined,
                { input: oids, timeoutMs: 5000 }
              )
              const batchLines = batchOut.trim().split(/\r?\n/)
              for (let i = 0; i < batchLines.length; i++) {
                const parts = batchLines[i].split(/\s+/)
                if (parts[0] === 'blob') {
                  const size = parseInt(parts[1], 10) || 0
                  if (size >= limit) {
                    const filePath = oidsWithPaths[i]?.path || parts[2]
                    oversized.set(filePath, size)
                  }
                }
              }
            }
          }
        }
      } catch {
        // yok sayılabilir
      }
    }

    return Array.from(oversized.entries()).map(([filePath, size]) => ({ path: filePath, size }))
  }

  /**
   * 100 MB üzeri dosyaları ve standart derleme/paket klasörlerini (node_modules, release, dist vb.)
   * .gitignore'a ekler ve yerel Git index'inden güvenle çıkarır (diskten silmez).
   */
  public async cleanOversizedFilesFromGit(projectPath: string): Promise<{ success: boolean; message: string }> {
    if (!this.isGitRepo(projectPath)) {
      throw new Error('Proje klasörü bir Git deposu değil.')
    }

    // 1) Tespit edilen özel büyük dosyaları belirle ve .gitignore kurallarına dahil et
    const oversized = await this.checkOversizedFiles(projectPath)
    const gitignorePath = path.join(projectPath, '.gitignore')
    const rulesToAdd = [
      '# Dependencies & outputs (auto-added to prevent 100MB+ push rejects)',
      'node_modules/',
      'release/',
      'dist/',
      'dist-electron/',
      'build/',
      'out/',
      '*.exe',
      '*.zip',
      '*.tar.gz',
      ...oversized.map((f) => f.path.replace(/\\/g, '/')),
    ]

    let existingContent = ''
    try {
      if (fs.existsSync(gitignorePath)) {
        existingContent = fs.readFileSync(gitignorePath, 'utf8')
      }
    } catch {
      // ignore
    }

    const lines = existingContent.split(/\r?\n/)
    const missingRules = rulesToAdd.filter((rule) => !lines.some((l) => l.trim() === rule.trim()))
    if (missingRules.length > 0) {
      const newContent = (existingContent ? existingContent.trimEnd() + '\n\n' : '') + missingRules.join('\n') + '\n'
      fs.writeFileSync(gitignorePath, newContent, 'utf8')
    }

    // 2) Git cache'inden kaldır (diskten silinmez!)
    try {
      await this.exec(
        ['rm', '-r', '--cached', '--ignore-unmatch', '--', 'node_modules', 'release', 'dist', 'dist-electron'],
        projectPath
      )
    } catch {
      // ignore
    }

    // 3) Tespit edilen özel büyük dosyaları da cached'den kaldır
    if (oversized.length > 0) {
      try {
        await this.exec(
          ['rm', '-r', '--cached', '--ignore-unmatch', '--', ...oversized.map((f) => f.path)],
          projectPath
        )
      } catch {
        // ignore
      }
    }

    // 4) .gitignore'u stage et ve geçmişi yıkmadan güvenli commit / reset oluştur
    try {
      const hasCommits = await this.hasAnyCommits(projectPath)
      if (hasCommits) {
        const branch = (await this.getBranch(projectPath)) || 'main'
        const authorFlags = await this.ensureAuthorConfig(projectPath)

        // B1: Güvenlik - Herhangi bir işlem öncesi yedek ref oluştur (refs/gpm-backup/...)
        try {
          const backupRef = `refs/gpm-backup/${this.sanitizeRepoName(branch)}-${Date.now()}`
          await this.exec(['update-ref', backupRef, 'HEAD'], projectPath)
        } catch {
          // ignore backup ref creation errors
        }

        // Unpushed commit'lerde büyük blob var mı kontrol et
        let baseSha = ''
        try {
          const { stdout } = await this.exec(['rev-parse', '@{u}'], projectPath)
          baseSha = stdout.trim()
        } catch {
          try {
            const { stdout } = await this.exec(['rev-parse', `origin/${branch}`], projectPath)
            baseSha = stdout.trim()
          } catch {
            baseSha = ''
          }
        }

        let isAncestor = false
        if (baseSha) {
          try {
            await this.exec(['merge-base', '--is-ancestor', baseSha, 'HEAD'], projectPath)
            isAncestor = true
          } catch {
            isAncestor = false
          }
        }

        if (baseSha && isAncestor) {
          await this.exec(['reset', '--soft', baseSha], projectPath)
          await this.exec(
            ['rm', '-r', '--cached', '--ignore-unmatch', '--', 'node_modules', 'release', 'dist', 'dist-electron', ...oversized.map((f) => f.path)],
            projectPath
          ).catch(() => {})
          await this.exec(['add', '.gitignore'], projectPath)
          const stagedAfter = await this.getStatus(projectPath)
          if (stagedAfter.some((f) => f.staged)) {
            await this.exec(
              [...authorFlags, 'commit', '-m', 'chore: untrack oversized files and update .gitignore'],
              projectPath
            )
          }
        } else {
          // Remote base yoksa veya base gerçek bir ata değilse:
          // Geçmişi yok etmek yerine sadece indeksden çıkarıp .gitignore commit'i oluştur
          const { stdout: countOut } = await this.exec(['rev-list', '--count', 'HEAD'], projectPath).catch(() => ({
            stdout: '0',
            stderr: '',
          }))
          const commitCount = parseInt(countOut.trim(), 10) || 0
          await this.exec(['add', '.gitignore'], projectPath)
          if (commitCount === 1) {
            await this.exec(
              [...authorFlags, 'commit', '--amend', '--no-edit'],
              projectPath
            )
          } else {
            const stagedAfter = await this.getStatus(projectPath)
            if (stagedAfter.some((f) => f.staged)) {
              await this.exec(
                [...authorFlags, 'commit', '-m', 'chore: untrack oversized files and update .gitignore'],
                projectPath
              )
            }
          }
        }
      } else {
        await this.exec(['add', '.gitignore'], projectPath)
      }
    } catch (e: any) {
      console.warn('Commit hatası:', e?.message)
    }

    return {
      success: true,
      message: 'Büyük dosyalar Git indeksinden temizlendi ve .gitignore güncellendi.',
    }
  }

  /**
   * Bilgisayarda halihazırda yapılandırılmış GitHub token'ını bulur.
   * Öncelik:
   * 1) `gh auth token` (GitHub CLI)
   * 2) `git credential fill` (Git Credential Manager)
   */
  public async getSystemGitHubToken(): Promise<string | null> {
    // 1) GitHub CLI (gh auth token)
    try {
      const ghResult = await new Promise<string>((resolve, reject) => {
        let ghEnv = process.env
        try {
          const { app } = require('electron')
          if (app && app.getPath) {
            ghEnv = { ...process.env, GH_CONFIG_DIR: path.join(app.getPath('userData'), 'gh') }
          }
        } catch {}
        execFile('gh', ['auth', 'token'], { windowsHide: true, timeout: 5000, env: ghEnv }, (err, stdout) => {
          if (err || !stdout?.trim()) reject(err)
          else resolve(stdout.trim())
        })
      })
      if (ghResult && ghResult.length > 10) return ghResult
    } catch {
      // gh kurulu değil veya oturum açılmamış
    }

    // 2) Git Credential Manager (git credential fill)
    try {
      const { stdout } = await this.exec(
        ['credential', 'fill'],
        undefined,
        undefined,
        undefined,
        {
          input: 'protocol=https\nhost=github.com\n\n',
          timeoutMs: 5000,
          interactive: false,
        }
      )
      const match = stdout.match(/password=([^\r\n]+)/)
      if (match && match[1]?.trim() && match[1].trim().length > 10) {
        return match[1].trim()
      }
    } catch {
      // credential bulunamadı
    }

    return null
  }

  /**
   * Check if a path looks sensitive (.env, credentials, secrets, etc.)
   */
  public isSensitivePath(filePath: string): boolean {
    const normalized = String(filePath).replace(/\\/g, '/')
    const baseName = path.posix.basename(normalized).toLowerCase()

    if (baseName === '.env' || baseName.startsWith('.env.')) return true
    if (baseName.includes('credential') || baseName.includes('secret')) return true
    if (/\.(pem|key|p12|pfx|keystore)$/.test(baseName)) return true
    if (baseName === 'id_rsa' || baseName === 'id_ed25519' || baseName === 'id_ecdsa') return true
    if (baseName === '.npmrc' || baseName === '.pypirc' || baseName === '.netrc') return true
    return false
  }

  /**
   * Scan folder for sensitive files that are NOT ignored by git.
   * - Takip edilmeyen tüm dosyalar (derinlik dahil) status çıktısından alınır
   * - Kök dizindeki klasik aday dosyalar da kontrol edilir
   */
  public async scanSensitiveFiles(projectPath: string, knownChanges?: ChangedFile[]): Promise<string[]> {
    const found = new Set<string>()

    // 1) Değişiklik listesinden tüm hassas dosyaları topla (alt klasörler dahil)
    const changes = knownChanges ?? (await this.getStatus(projectPath))
    for (const change of changes) {
      if (change.isSensitive) {
        found.add(change.path)
      }
    }

    // 2) Kök dizindeki klasik aday dosyalar (henüz status'ta yoksa da kontrol et)
    const candidates = [
      '.env',
      '.env.local',
      '.env.production',
      '.env.development',
      '.env.test',
      'credentials.json',
      'secrets.json',
      'client_secret.json',
      '.npmrc',
      'id_rsa',
    ]

    const present = candidates.filter((f) => fs.existsSync(path.join(projectPath, f)))
    if (present.length > 0) {
      if (!this.isGitRepo(projectPath)) {
        present.forEach((f) => found.add(f))
      } else {
        // Tek seferde toplu kontrol (checkout yerine --stdin: çok daha hızlı)
        try {
          const { execFile: run } = require('child_process')
          const result: string[] = await new Promise((resolve) => {
            const child = run(
              this.gitPath,
              ['check-ignore', '--stdin'],
              {
                cwd: projectPath,
                encoding: 'utf8',
                windowsHide: true,
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
              },
              (err: any, stdout: string) => {
                if (err) {
                  // Hata kodu 1 => hiçbiri ignore edilmiyor
                  resolve([])
                } else {
                  resolve(
                    stdout
                      .split('\n')
                      .map((l) => l.trim())
                      .filter(Boolean)
                  )
                }
              }
            )
            child.stdin?.end(present.join('\n') + '\n')
          })
          present.forEach((f) => {
            if (!result.includes(f)) found.add(f)
          })
        } catch {
          present.forEach((f) => found.add(f))
        }
      }
    }

    return Array.from(found).sort()
  }

  /**
   * Check if .gitignore exists
   */
  public hasGitIgnore(projectPath: string): boolean {
    try {
      return fs.existsSync(path.join(projectPath, '.gitignore'))
    } catch {
      return false
    }
  }

  /**
   * Detect tech stack based on project files
   */
  public detectTechStack(projectPath: string): TechStack {
    try {
      const files = fs.readdirSync(projectPath)
      const has = (name: string) => files.includes(name)
      if (has('package.json') || has('pnpm-workspace.yaml')) return 'Node.js'
      if (has('requirements.txt') || has('pyproject.toml') || has('Pipfile') || has('setup.py')) return 'Python'
      if (files.some((f) => f.endsWith('.csproj') || f.endsWith('.sln') || f.endsWith('.fsproj'))) return '.NET'
      if (has('Cargo.toml')) return 'Rust'
      if (has('go.mod')) return 'Go'
      if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) return 'Java'
      if (has('composer.json')) return 'PHP'
      if (has('Gemfile')) return 'Ruby'
      if (has('pubspec.yaml')) return 'Flutter'
      if (has('pubspec.lock') || has('.dart_tool')) return 'Dart'
      if (has('index.html') || has('vite.config.ts') || has('vite.config.js')) return 'Web'
    } catch {
      // ignore
    }
    return 'General'
  }

  /**
   * Get standard .gitignore template for tech stack
   */
  public getGitIgnoreTemplate(techStack: TechStack): string {
    const commonSecurity = `
# Environment variables & secrets (CRITICAL)
.env
.env.*
!.env.example
!.env.sample
*.local
credentials.json
secrets.json
client_secret*.json
*.pem
*.key
*.pfx
id_rsa*
.npmrc

# Logs & temporary files
*.log
npm-debug.log*
yarn-debug.log*
yarn-error.log*
pnpm-debug.log*
.DS_Store
Thumbs.db
`

    switch (techStack) {
      case 'Node.js':
        return `# Dependencies
node_modules/
.pnp
.pnp.js

# Build & outputs
dist/
dist-electron/
release/
build/
out/
.next/
.nuxt/
coverage/
.cache/

# Editor & IDE
.vscode/
.idea/
${commonSecurity}`

      case 'Python':
        return `# Byte-compiled / optimized / DLL files
__pycache__/
*.py[cod]
*$py.class

# Virtual environments
venv/
.venv/
env/
ENV/
build/
dist/
*.egg-info/
.pytest_cache/
.mypy_cache/
${commonSecurity}`

      case '.NET':
        return `# User-specific files & build artifacts
bin/
obj/
*.user
*.suo
*.userosscache
.vs/
${commonSecurity}`

      case 'Rust':
        return `# Cargo build artifacts
/target/
${commonSecurity}`

      case 'Go':
        return `# Binaries
*.exe
*.exe~
*.dll
*.so
*.dylib
bin/
${commonSecurity}`

      case 'Java':
        return `# Build outputs
target/
build/
out/
*.class
*.jar
!.mvn/wrapper/maven-wrapper.jar
.gradle/
${commonSecurity}`

      case 'PHP':
        return `# Dependencies & framework
/vendor/
node_modules/
composer.phar

# Laravel / Symfony
/storage/
/public/build/
.env
.phpunit.result.cache
${commonSecurity}`

      case 'Web':
        return `# Dependencies
node_modules/
bower_components/

# Build outputs
dist/
build/
.cache/
*.map

# Editor
.vscode/
.idea/
${commonSecurity}`

      default:
        return `# Common build & temp files
dist/
dist-electron/
release/
build/
node_modules/
target/
__pycache__/
*.class
.vscode/
.idea/
${commonSecurity}`
    }
  }

  /**
   * Create .gitignore.
   * Var olan .gitignore ASLA üzerine yazılmaz; mevcut içerik korunur.
   */
  public writeGitIgnore(projectPath: string, content: string, force = false): boolean {
    const gitIgnorePath = path.join(projectPath, '.gitignore')

    if (fs.existsSync(gitIgnorePath) && !force) {
      const existing = fs.readFileSync(gitIgnorePath, 'utf8')
      // Sadece eksik olan güvenlik kurallarını ekle, kullanıcı içeriğine dokunma
      const additions = this.getMissingSecurityRules(existing)
      if (additions.length > 0) {
        const base = existing.endsWith('\n') || existing.length === 0 ? existing : `${existing}\n`
        fs.writeFileSync(gitIgnorePath, `${base}\n# GitHub Push Manager - güvenlik kuralları\n${additions.join('\n')}\n`, 'utf8')
      }
      return false
    }

    fs.writeFileSync(gitIgnorePath, content.trim() + '\n', 'utf8')
    return true
  }

  /**
   * .gitignore içinde eksik olan hassas dosya kurallarını döndürür
   */
  private getMissingSecurityRules(existing: string): string[] {
    const required = ['.env', '.env.*', 'credentials.json', 'secrets.json']
    return required.filter((rule) => !existing.split(/\r?\n/).some((line) => line.trim() === rule))
  }

  /**
   * Append .env rules to existing .gitignore safely
   */
  public addEnvToGitIgnore(projectPath: string): boolean {
    const gitIgnorePath = path.join(projectPath, '.gitignore')
    const envRule = `\n# Secrets & Environment\n.env\n.env.*\ncredentials.json\nsecrets.json\n`

    if (fs.existsSync(gitIgnorePath)) {
      const existing = fs.readFileSync(gitIgnorePath, 'utf8')
      const lines = existing.split(/\r?\n/).map((l) => l.trim())
      if (lines.includes('.env') && lines.includes('credentials.json')) {
        return false
      }
      const base = existing.endsWith('\n') || existing.length === 0 ? existing : `${existing}\n`
      fs.writeFileSync(gitIgnorePath, base + envRule, 'utf8')
    } else {
      fs.writeFileSync(gitIgnorePath, envRule.trim() + '\n', 'utf8')
    }
    return true
  }

  /**
   * Initialize git in folder.
   * Var olan commit'li bir branch asla yeniden adlandırılmaz.
   */
  public async initRepo(projectPath: string): Promise<void> {
    try {
      await this.exec(['init', '-b', 'main'], projectPath)
    } catch {
      // Git < 2.28: -b desteklenmiyor
      await this.exec(['init'], projectPath)
    }
  }

  /**
   * Ensure the current branch is named `main` - ONLY when the repo has no commits
   * (yoksa kullanıcının `develop`/`master` dalı sessizce yeniden adlandırılıyordu)
   */
  public async ensureMainBranch(projectPath: string): Promise<void> {
    try {
      const hasCommits = await this.hasAnyCommits(projectPath)
      if (hasCommits) return

      const current = await this.getBranch(projectPath)
      if (!current || current === 'main') return
      await this.exec(['branch', '-M', 'main'], projectPath)
    } catch {
      // yok sayılabilir
    }
  }

  /**
   * Check if repository has at least one commit
   */
  public async hasAnyCommits(projectPath: string): Promise<boolean> {
    try {
      await this.exec(['rev-parse', '--verify', 'HEAD'], projectPath)
      return true
    } catch {
      return false
    }
  }

  /**
   * Ensure user.name and user.email are available for git commit.
   * Returns git -c arguments if global/local config is missing.
   */
  public async ensureAuthorConfig(
    projectPath: string,
    author?: { name?: string; email?: string }
  ): Promise<string[]> {
    const readConfig = async (key: string): Promise<string> => {
      try {
        const { stdout } = await this.exec(['config', '--get', key], projectPath)
        return stdout.trim()
      } catch {
        return ''
      }
    }

    const [name, email] = await Promise.all([readConfig('user.name'), readConfig('user.email')])
    if (name && email) return []

    const authorName = author?.name?.trim() || 'GitHub Push Manager'
    const authorEmail = author?.email?.trim() || 'push-manager@users.noreply.github.com'
    return ['-c', `user.name=${authorName}`, '-c', `user.email=${authorEmail}`]
  }

  /**
   * Add remote origin (idempotent)
   */
  public async addRemote(projectPath: string, name: string = 'origin', url: string): Promise<void> {
    const cleanUrl = url.trim()
    if (!cleanUrl) throw new Error('Remote URL boş olamaz.')
    try {
      await this.exec(['remote', 'add', name, cleanUrl], projectPath)
    } catch {
      await this.exec(['remote', 'set-url', name, cleanUrl], projectPath)
    }
  }

  /**
   * Build transient authenticated git arguments.
   * Token NE argv'a NE de .git/config'e yazılır; sadece Authorization header'ı üzerinden
   * git'e geçici olarak verilir (GIT_CONFIG_* ortam değişkenleri ile).
   */
  public buildAuthArgs(authToken?: string, username?: string | null): string[] {
    const token = authToken?.trim()
    if (!token) return []

    // GitHub: PAT/OAuth token için herhangi bir kullanıcı adı + token şifre olarak kabul edilir.
    const user = username?.trim() || 'x-access-token'
    const basic = Buffer.from(`${user}:${token}`, 'utf8').toString('base64')

    // Git 2.31+ ortam tabanlı config; token komut satırında görünmez.
    return [
      '-c',
      'credential.helper=',
      '-c',
      `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
    ]
  }

  /**
   * Push to remote with upstream tracking.
   * - Uzak depo yoksa anlaşılır Türkçe hata verir
   * - Fast-forward reddedilirse güvenli rebase + tekrar deneme
   */
  public async push(
    projectPath: string,
    remote: string = 'origin',
    /** Geriye dönük API uyumluluğu; push her zaman checked-out dalı kullanır. */
    _branch: string = 'main',
    authToken?: string,
    username?: string | null,
    onProgress?: (message: string, percent?: number) => void
  ): Promise<string> {
    if (!this.isGitRepo(projectPath)) {
      throw new Error('Proje klasörü geçerli bir Git deposu değil.')
    }

    // 1) Remote var mı?
    const remotes = await this.exec(['remote'], projectPath).catch(() => ({ stdout: '', stderr: '' }))
    const remoteNames = remotes.stdout.split(/\r?\n/).map((r) => r.trim()).filter(Boolean)
    if (!remoteNames.includes(remote)) {
      throw new Error(
        `Bu projede "${remote}" remote'u tanımlı değil. Önce projeyi bir GitHub deposuna bağlayın.`
      )
    }

    // 2) Hedef branch belirle (detached HEAD durumunda uzak dalın üzerine yazılmasını engelle)
    const currentBranch = await this.getBranch(projectPath)
    const hasCommits = await this.hasAnyCommits(projectPath)

    if (!hasCommits) {
      throw new Error('Depoda henüz hiç commit yok. Önce dosyaları commit edin.')
    }
    if (!currentBranch) {
      throw new Error(
        'Proje şu anda Detached HEAD (bağımsız commit) durumunda. Uzak dalın üzerine yanlışlıkla yazılmasını önlemek için önce bir dala (branch) geçiş yapın.'
      )
    }
    const localBranch = currentBranch

    // Yarım kalmış rebase/merge veya çözülmemiş çakışma varsa push etme.
    const syncBlockReason = await this.getSyncBlockReason(projectPath, 'push')
    if (syncBlockReason) throw new Error(syncBlockReason)

    // Dalın upstream'i varsa uzakta AYNI ada değil, upstream'in dalına pushla.
    // Örn. yerel `main` -> `origin/master` takip ediyorsa master güncellenir.
    const upstream = await this.getUpstreamInfo(projectPath, localBranch)
    let targetRemoteBranch =
      upstream && upstream.remote === remote ? upstream.branch : localBranch
    const buildRefspec = () => `${localBranch}:refs/heads/${targetRemoteBranch}`

    // Remote URL'ini tespit et (SSH vs HTTPS)
    const remoteUrlRes = await this.exec(['remote', 'get-url', remote], projectPath).catch(() => ({
      stdout: '',
      stderr: '',
    }))
    const remoteUrl = remoteUrlRes.stdout.trim()
    const isSsh = remoteUrl.startsWith('git@') || remoteUrl.startsWith('ssh://')

    const authArgs = isSsh ? [] : this.buildAuthArgs(authToken, username)
    const extraEnv: Record<string, string> = {}
    if (isSsh) {
      extraEnv.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'
    }

    const doPush = async (pushRefspec: string) => {
      const pushArgs = [...authArgs, 'push', '-u', remote, pushRefspec]
      const { stdout } = await this.exec(pushArgs, projectPath, extraEnv, undefined, {
        timeoutMs: NETWORK_TIMEOUT_MS,
        onStderr: (line) => {
          if (!onProgress) return
          const writeMatch = line.match(/Writing objects:\s+(\d+)%/i)
          if (writeMatch) {
            const gitPct = parseInt(writeMatch[1], 10)
            const scaledPct = Math.min(98, Math.max(82, Math.round(80 + gitPct * 0.18)))
            onProgress(`GitHub'a veri yükleniyor (%${gitPct})...`, scaledPct)
          } else if (line.includes('Compressing objects:')) {
            onProgress('Nesneler sıkıştırılıyor...', 75)
          } else if (line.includes('Counting objects:')) {
            onProgress('Değişiklikler taranıyor...', 70)
          } else if (line.includes('Resolving deltas:')) {
            onProgress('GitHub değişiklikleri işliyor...', 96)
          } else if (line.includes('Everything up-to-date') || line.includes('up to date')) {
            onProgress('Depo zaten güncel...', 95)
          } else if (line.includes('To https://') || line.includes('To git@') || line.includes('->')) {
            onProgress('GitHub değişiklikleri kaydediyor...', 95)
          } else {
            const clean = line.replace(/https?:\/\/[^\s/@]+@/g, '').trim()
            if (clean && clean.length < 60) {
              onProgress(clean, 85)
            }
          }
        },
      })
      return stdout
    }

    try {
      return await doPush(buildRefspec())
    } catch (err: any) {
      const raw = `${err.stderr || ''}\n${err.stdout || ''}\n${err.message || ''}`.toLowerCase()

      // Fast-forward reddi -> güvenli rebase + tekrar dene
      const isNonFastForward =
        raw.includes('non-fast-forward') ||
        raw.includes('fetch first') ||
        raw.includes('updates were rejected') ||
        raw.includes('contains work that you do not have locally')

      if (!isNonFastForward) throw err

      onProgress?.('Uzak depodaki değişiklikler senkronize ediliyor...', 88)
      // Push içindeki otomatik senkronizasyon da pull ile aynı güvenli akışı kullanır:
      // force-prefix fetch, doğru uzak dal, autostash ve çakışma koruması.
      await this.pull(projectPath, remote, localBranch, authToken, username, (message, percent) => {
        onProgress?.(message, percent ?? 88)
      })

      // Pull upstream'i değiştirmiş olabilir; hedef dalı yeniden oku.
      const refreshedUpstream = await this.getUpstreamInfo(projectPath, localBranch)
      if (refreshedUpstream && refreshedUpstream.remote === remote) {
        targetRemoteBranch = refreshedUpstream.branch
      }

      onProgress?.("Yeniden GitHub'a gönderiliyor...", 92)
      return await doPush(buildRefspec())
    }
  }

  /**
   * Remote'dan son değişiklikleri çeker (git pull).
   * - Uzak referansları günceller
   * - `--autostash` kullanarak yerel değiştirilmiş dosyaları korur
   * - Fast-forward veya rebase ile temiz birleştirir
   */
  public async pull(
    projectPath: string,
    remote: string = 'origin',
    branch?: string | null,
    authToken?: string,
    username?: string | null,
    onProgress?: (message: string, percent?: number) => void
  ): Promise<{ success: boolean; message: string; rawOutput: string }> {
    if (!this.isGitRepo(projectPath)) {
      throw new Error('Proje klasörü geçerli bir Git deposu değil.')
    }

    const remotes = await this.exec(['remote'], projectPath).catch(() => ({ stdout: '', stderr: '' }))
    const remoteNames = remotes.stdout.split(/\r?\n/).map((r) => r.trim()).filter(Boolean)
    if (!remoteNames.includes(remote)) {
      throw new Error(
        `Bu projede "${remote}" remote'u tanımlı değil. Önce projeyi bir GitHub deposuna bağlayın.`
      )
    }

    // Detached HEAD'de "pull" sessizce başarılı görünüp hiçbir şey yapmamalı.
    const currentBranch = await this.getBranch(projectPath)
    if (!currentBranch) {
      throw new Error(
        'Proje şu anda Detached HEAD (bağımsız commit) durumunda. Uzak dalın üzerine yanlışlıkla yazılmasını önlemek için önce bir dala (branch) geçiş yapın.'
      )
    }
    // Yerel işlemler her zaman CHECKED-OUT dal üzerinde yapılır. `branch`
    // parametresi yalnızca hangi uzak dalın tercih edileceğini belirler; böylece
    // eski bir UI durumundan gelen dal adı yanlışlıkla başka dala merge etmez.
    const requestedBranch = branch?.trim() || currentBranch

    // Yarım kalmış rebase/merge veya çözülmemiş çakışma varsa başlamadan dur.
    const syncBlockReason = await this.getSyncBlockReason(projectPath, 'pull')
    if (syncBlockReason) throw new Error(syncBlockReason)

    // Remote protokolü kontrolü (SSH vs HTTPS)
    const remoteUrlRes = await this.exec(['remote', 'get-url', remote], projectPath).catch(() => ({
      stdout: '',
      stderr: '',
    }))
    const remoteUrl = remoteUrlRes.stdout.trim()
    const isSsh = remoteUrl.startsWith('git@') || remoteUrl.startsWith('ssh://')

    const authArgs = isSsh ? [] : this.buildAuthArgs(authToken, username)
    const extraEnv: Record<string, string> = {}
    if (isSsh) {
      extraEnv.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'
    }

    // Upstream varsa (ve aynı remote'taysa) onun dalını, yoksa istenen/yerel
    // dal adını kullan. Örn. yerel `main` -> `origin/master` takip ediyorsa
    // doğrudan origin/master çekilir.
    const upstream = await this.getUpstreamInfo(projectPath, currentBranch)
    const preferredRemoteBranch =
      upstream && upstream.remote === remote ? upstream.branch : requestedBranch

    onProgress?.('Uzak referanslar kontrol ediliyor...', 25)

    // 1) Fetch: Uzak dalı yerel izleme dalına indir.
    // + prefix: uzak geçmiş yeniden yazılmış (force-push) olsa bile güncellenir.
    const fetchResult = await this.resolveAndFetchRemoteBranch(
      projectPath,
      remote,
      preferredRemoteBranch,
      authArgs,
      extraEnv,
      (line) => {
        if (line.includes('Counting objects') || line.includes('Compressing objects')) {
          onProgress?.('Değişiklikler taranıyor...', 40)
        } else if (line.includes('Total') || line.includes('Receiving objects')) {
          onProgress?.('Uzak nesneler indiriliyor...', 60)
        }
      }
    )

    // Uzak depo tamamen boş: hata değil, çekilecek bir şey de yok.
    if (!fetchResult.branch) {
      onProgress?.('Uzak depo boş. Çekilecek değişiklik yok.', 100)
      return {
        success: true,
        message: 'Uzak depo henüz boş. Çekilecek bir değişiklik bulunmuyor.',
        rawOutput: '',
      }
    }

    const remoteBranch = fetchResult.branch
    const trackingRef = `${remote}/${remoteBranch}`
    const branchNote = remoteBranch !== currentBranch ? ` (${trackingRef})` : ''

    // Upstream yoksa veya eksik upstream varsayılan dala düştüyse bağlantıyı düzelt.
    const ensureUpstream = async () => {
      if (upstream && upstream.remote !== remote) return
      if (upstream && upstream.remote === remote && !fetchResult.usedFallback) return

      // Uzakta aynı adlı dal yoksa varsayılan dala düşülür. Bu durumda upstream
      // yalnızca main <-> master ad farkıysa kurulur. Keyfi bir dal (örn. feature)
      // uzak varsayılana bağlanırsa sonraki push, feature commit'lerini main'e yazar.
      if (fetchResult.usedFallback) {
        const isDefaultBranchPair =
          (currentBranch === 'main' && remoteBranch === 'master') ||
          (currentBranch === 'master' && remoteBranch === 'main')
        if (!isDefaultBranchPair) return
      }

      try {
        await this.exec(
          ['branch', `--set-upstream-to=${trackingRef}`, currentBranch],
          projectPath,
          extraEnv,
          undefined,
          { timeoutMs: 5000 }
        )
      } catch {
        // Upstream kurulamazsa pull yine de başarılıdır.
      }
    }

    const hasCommits = await this.hasAnyCommits(projectPath)

    // 2a) Yerelde hiç commit yoksa rebase mümkün değildir; fast-forward merge
    // uzak commitleri ve dosyaları güvenle getirir (yerel dosyalar korunur).
    if (!hasCommits) {
      onProgress?.('Uzak depodaki ilk commitler alınıyor...', 75)
      try {
        await this.exec(['merge', '--ff-only', trackingRef], projectPath, extraEnv, undefined, {
          timeoutMs: NETWORK_TIMEOUT_MS,
        })
      } catch (mergeErr: any) {
        const mergeRaw = `${mergeErr.stderr || ''}\n${mergeErr.message || ''}`
        if (this.isWorkingTreeOverwriteError(mergeRaw)) {
          const overwrite = new Error(
            'Uzak depodaki dosyalar, yerel takip edilmeyen dosyalarınızla çakışıyor. ' +
              'Veri kaybını önlemek için işlem durduruldu. Çakışan yerel dosyaları taşıyıp yeniden deneyin.'
          )
          ;(overwrite as any).stderr = mergeErr.stderr
          ;(overwrite as any).stdout = mergeErr.stdout
          throw overwrite
        }
        throw mergeErr
      }

      await ensureUpstream()
      onProgress?.('Tamamlandı!', 100)
      return {
        success: true,
        message: `Uzak depodaki ilk commitler yerel projeye başarıyla alındı${branchNote}.`,
        rawOutput: '',
      }
    }

    onProgress?.('Uzak değişiklikler birleştiriliyor (git rebase)...', 75)

    // 2b) Normal durum: Rebase + Autostash.
    // FETCH_HEAD'deki çoklu dal karmaşasını önlemek için doğrudan izleme referansına rebase edilir.
    try {
      const { stdout, stderr } = await this.exec(
        ['rebase', '--autostash', trackingRef],
        projectPath,
        extraEnv,
        undefined,
        {
          timeoutMs: NETWORK_TIMEOUT_MS,
          onStderr: (line) => {
            onProgress?.(line, 85)
          },
        }
      )

      const combined = `${stdout}\n${stderr}`.trim()
      await ensureUpstream()

      // Rebase "başarılı" görünse bile autostash geri uygulanırken çakışabilir.
      // Bazı Git sürümleri bu durumda exit code 0 döner; mutlaka kontrol edilir.
      const hasUnmerged = await this.hasUnmergedFiles(projectPath)

      if (this.isAutostashConflict(combined) || hasUnmerged) {
        throw this.autostashConflictError(combined)
      }

      const lowerCombined = combined.toLowerCase()
      const isAlreadyUpToDate =
        lowerCombined.includes('already up to date') ||
        lowerCombined.includes('already up-to-date') ||
        lowerCombined.includes('is up to date')

      onProgress?.('Tamamlandı!', 100)

      const message = isAlreadyUpToDate
        ? 'Depo zaten güncel. Uzak depoda yeni bir değişiklik bulunmuyor.'
        : `Uzak depodaki son versiyon ve değişiklikler başarıyla çekildi${branchNote}.`

      return {
        success: true,
        message,
        rawOutput: combined,
      }
    } catch (err: any) {
      const raw = `${err.stderr || ''}\n${err.stdout || ''}\n${err.message || ''}`.toLowerCase()

      if (this.isWorkingTreeOverwriteError(raw)) {
        const overwrite = new Error(
          'Uzak depodaki dosyalar, yerel takip edilmeyen dosyalarınızla çakışıyor. ' +
            'Veri kaybını önlemek için işlem durduruldu. Çakışan yerel dosyaları taşıyıp yeniden deneyin.'
        )
        ;(overwrite as any).stderr = err.stderr
        ;(overwrite as any).stdout = err.stdout
        throw overwrite
      }

      // Autostash uygulanırken çakışma: rebase tamamlanmış olabilir; abort etme,
      // kullanıcının stash'ini koru ve özel mesaj göster.
      if (this.isAutostashConflict(raw)) {
        throw this.autostashConflictError(
          `${err.stderr || ''}\n${err.stdout || ''}`.trim() || err.message || raw
        )
      }

      const isConflict =
        raw.includes('conflict') ||
        raw.includes('could not apply') ||
        raw.includes('rebase in progress') ||
        raw.includes('cannot autostash') ||
        raw.includes('needs merge') ||
        raw.includes('unmerged')

      if (isConflict) {
        // Sadece gerçekten bizim başlattığımız bir rebase varsa abort et.
        const op = await this.getInProgressOperation(projectPath)
        let abortOutput = ''
        if (op === 'rebase') {
          try {
            const aborted = await this.exec(['rebase', '--abort'], projectPath, extraEnv)
            abortOutput = `${aborted.stdout}\n${aborted.stderr}`.trim()
          } catch (abortErr: any) {
            abortOutput = `${abortErr?.stderr || ''}\n${abortErr?.message || ''}`.trim()
          }
        }

        // Rebase iptal edilirken autostash geri uygulanırken de çakışabilir.
        if (this.isAutostashConflict(abortOutput)) {
          throw this.autostashConflictError(abortOutput)
        }

        const conflict = new Error(
          'Uzak depodaki değişiklikler ile yerel değişiklikleriniz arasında çakışma (conflict) var. ' +
            'Veri kaybını önlemek için işlem durduruldu. Terminali açarak çakışmaları çözebilirsiniz.'
        )
        ;(conflict as any).stderr = err.stderr
        ;(conflict as any).stdout = err.stdout
        throw conflict
      }

      throw err
    }
  }

  /** Autostash geri uygulanırken oluşan çakışmayı yakalar (Git sürümüne göre exit code 0 veya != 0). */
  private isAutostashConflict(raw: string): boolean {
    const lower = String(raw || '').toLowerCase()
    return (
      /autostash[^\n]*conflict|conflict[^\n]*autostash/i.test(String(raw || '')) ||
      lower.includes('cannot autostash') ||
      (lower.includes('autostash') && lower.includes('applying them')) ||
      (lower.includes('stashed') && lower.includes('resulted in conflicts'))
    )
  }

  private autostashConflictError(raw: string): Error {
    const conflict = new Error(
      'Uzak depodaki değişiklikler çekildi, ancak yerel kaydedilmemiş değişiklikleriniz (autostash) bu değişikliklerle çakıştı. ' +
        'Değişiklikleriniz `git stash list` içinde güvende. Çakışan dosyaları düzenleyip `git add` ile çözdükten sonra `git stash drop` çalıştırabilirsiniz.'
    )
    ;(conflict as any).stderr = raw
    ;(conflict as any).stdout = ''
    return conflict
  }

  /** Git'in "untracked working tree files would be overwritten" hatasını yakalar */
  private isWorkingTreeOverwriteError(raw: string): boolean {
    const lower = String(raw || '').toLowerCase()
    return (
      lower.includes('untracked working tree files would be overwritten') ||
      lower.includes('would be overwritten by') ||
      lower.includes('would be overwritten by merge') ||
      lower.includes('would be overwritten by checkout')
    )
  }

  /**
   * Uzak depoda olup yerelde henüz bulunmayan commit'leri listeler (HEAD..origin/<branch>).
   */
  public async getIncomingCommits(
    projectPath: string,
    remote: string = 'origin',
    branch?: string | null,
    authToken?: string,
    username?: string | null
  ): Promise<IncomingCommit[]> {
    if (!this.isGitRepo(projectPath)) return []

    const currentBranch = await this.getBranch(projectPath)
    if (!currentBranch) return []

    const requestedBranch = branch?.trim() || currentBranch
    const upstream = await this.getUpstreamInfo(projectPath, currentBranch)
    let remoteBranch =
      upstream && upstream.remote === remote ? upstream.branch : requestedBranch

    // Fetch başarısız olsa bile mevcut uzak izleme referansıyla listelemeyi dene.
    try {
      const remoteUrlRes = await this.exec(['remote', 'get-url', remote], projectPath).catch(() => ({
        stdout: '',
        stderr: '',
      }))
      const remoteUrl = remoteUrlRes.stdout.trim()
      const isSsh = remoteUrl.startsWith('git@') || remoteUrl.startsWith('ssh://')
      const authArgs = isSsh ? [] : this.buildAuthArgs(authToken, username)
      const extraEnv: Record<string, string> = {}
      if (isSsh) {
        extraEnv.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'
      }

      const fetched = await this.resolveAndFetchRemoteBranch(
        projectPath,
        remote,
        remoteBranch,
        authArgs,
        extraEnv,
        undefined,
        15_000
      )
      // Uzak depo boş.
      if (!fetched.branch) return []
      remoteBranch = fetched.branch
    } catch {
      // Ağ hatası: aşağıdaki log mevcut tracking ref ile denenir.
    }

    try {
      const hasCommits = await this.hasAnyCommits(projectPath)
      const range = hasCommits
        ? `HEAD..${remote}/${remoteBranch}`
        : `${remote}/${remoteBranch}`

      const { stdout } = await this.exec(
        [
          'log',
          range,
          `--format=%h${SEP}%s${SEP}%an${SEP}%cr${SEP}%cI`,
          '-n',
          '50',
        ],
        projectPath
      )
      if (!stdout) return []
      const lines = stdout.split(/\r?\n/).filter(Boolean)
      const commits: IncomingCommit[] = []
      for (const line of lines) {
        const parts = line.split(SEP)
        if (parts.length >= 5) {
          commits.push({
            hash: parts[0].trim(),
            message: parts[1],
            author: parts[2].trim(),
            relativeTime: parts[3].trim(),
            date: parts[4].trim(),
          })
        }
      }
      return commits
    } catch {
      return []
    }
  }

  /**
   * Remote depoyu hedef klasöre klonlar (git clone).
   */
  public async cloneRepo(
    cloneUrl: string,
    targetDirectory: string,
    authToken?: string,
    username?: string | null,
    onProgress?: (message: string, percent?: number) => void
  ): Promise<{ success: boolean; message: string; rawOutput: string }> {
    const cleanUrl = String(cloneUrl || '').trim()
    if (!cleanUrl) {
      throw new Error('Geçerli bir Clone URL belirtilmedi.')
    }

    if (fs.existsSync(targetDirectory)) {
      const files = fs.readdirSync(targetDirectory)
      if (files.length > 0) {
        throw new Error(
          `Hedef klasör ("${targetDirectory}") zaten mevcut ve boş değil. Lütfen farklı bir klasör adı belirleyin.`
        )
      }
    }

    const parentDir = path.dirname(targetDirectory)
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true })
    }

    const authArgs = this.buildAuthArgs(authToken, username)

    onProgress?.('GitHub ile bağlantı kuruluyor ve depo hazırlanıyor...', 15)

    const cloneArgs = [...authArgs, 'clone', '--progress', cleanUrl, targetDirectory]

    try {
      const { stdout, stderr } = await this.exec(cloneArgs, parentDir, undefined, undefined, {
        timeoutMs: NETWORK_TIMEOUT_MS,
        onStderr: (line) => {
          if (line.includes('Cloning into')) {
            onProgress?.('Depo oluşturuluyor...', 25)
          } else if (line.includes('Counting objects')) {
            onProgress?.('Nesneler taranıyor...', 40)
          } else if (line.includes('Compressing objects')) {
            onProgress?.('Nesneler sıkıştırılıyor...', 55)
          } else if (line.includes('Receiving objects')) {
            const match = line.match(/Receiving objects:\s+(\d+)%/i)
            if (match) {
              const pct = parseInt(match[1], 10)
              onProgress?.(`Dosyalar indiriliyor (%${pct})...`, Math.round(55 + pct * 0.35))
            } else {
              onProgress?.('Dosyalar indiriliyor...', 75)
            }
          } else if (line.includes('Resolving deltas')) {
            onProgress?.('Veriler işleniyor...', 92)
          } else if (line.includes('Updating files')) {
            onProgress?.('Çalışma alanı dosyaları hazırlanıyor...', 98)
          }
        },
      })

      onProgress?.('Tamamlandı!', 100)

      return {
        success: true,
        message: 'Depo başarıyla bilgisayarınıza indirildi.',
        rawOutput: `${stdout}\n${stderr}`.trim(),
      }
    } catch (err: any) {
      try {
        if (fs.existsSync(targetDirectory)) {
          const files = fs.readdirSync(targetDirectory)
          if (files.length <= 1 && (files.length === 0 || files[0] === '.git')) {
            fs.rmSync(targetDirectory, { recursive: true, force: true })
          }
        }
      } catch {
        // ignore
      }
      throw err
    }
  }

  /**
   * Translate raw git errors into helpful Turkish explanations
   */
  public formatGitError(error: any): {
    title: string
    message: string
    suggestions: string[]
    rawStderr: string
  } {
    const raw = `${error?.stderr || ''}\n${error?.stdout || ''}\n${error?.message || String(error)}`.trim()
    const lower = raw.toLowerCase()

    if (
      lower.includes('large files detected') ||
      lower.includes('exceeds github\'s file size limit') ||
      lower.includes('gh001') ||
      lower.includes('100 mb') ||
      lower.includes('büyük dosya') ||
      lower.includes('oversized')
    ) {
      return {
        title: 'GitHub Dosya Boyutu Sınırı Aşıldı (100 MB)',
        message: error?.message || 'GitHub 100 MB\'dan büyük tekil dosyaları standart push ile kabul etmez ve işlemi durdurur.',
        suggestions: [
          '100 MB üzeri büyük dosyaları (örn. .exe derleme çıktıları, release klasörü, node_modules) .gitignore içine ekleyin.',
          'Büyük dosyalar daha önce commit edildiyse "Büyük Dosyaları Temizle" butonuyla Git geçmişinden çıkarın.',
          'Büyük dosyaları saklamak istiyorsanız Git LFS (Large File Storage) yapılandırabilirsiniz.',
        ],
        rawStderr: raw,
      }
    }

    if (
      lower.includes('authentication failed') ||
      lower.includes('could not read username') ||
      lower.includes('permission to') ||
      lower.includes('terminal prompts disabled') ||
      lower.includes('403 forbidden') ||
      lower.includes('401 unauthorized')
    ) {
      return {
        title: 'GitHub Yetkilendirme Hatası',
        message: 'GitHub hesabınıza erişim reddedildi veya token geçersiz/süresi dolmuş.',
        suggestions: [
          'Ayarlar bölümünden GitHub hesabınızı yeniden bağlayın veya geçerli bir Personal Access Token girin.',
          'Token yetkilerinde "repo" (klasik token) veya ilgili repository erişimi (fine-grained token) aktif olmalı.',
          'Repository üzerindeki push (yazma) yetkinizi kontrol edin.',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('author identity unknown') || lower.includes('please tell me who you are')) {
      return {
        title: 'Git Yazar Kimliği Eksik',
        message: 'Git kullanıcı adı veya e-posta adresi sisteminizde tanımlı değil.',
        suggestions: [
          'GitHub hesabınıza bağlandığınızda kimlik bilgileri otomatik olarak sağlanır.',
          'Terminalden: `git config --global user.name "Adınız"` ve `git config --global user.email "mail@example.com"`',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('src refspec') || lower.includes('does not match any')) {
      return {
        title: 'Gönderilecek Dal veya Commit Bulunamadı',
        message: 'Depoda push edilebilir bir commit bulunamadı.',
        suggestions: [
          'Proje dosyalarınızın tamamı .gitignore içinde filtrelenmiş olabilir.',
          'Proje klasörünün boş olmadığından emin olun.',
          'Dosyalarınız commit edildikten sonra push işlemini tekrar deneyin.',
        ],
        rawStderr: raw,
      }
    }

    if (this.isAutostashConflict(raw)) {
      return {
        title: 'Autostash Çakışması',
        message:
          typeof error?.message === 'string' && error.message.trim()
            ? error.message
            : 'Uzak depodaki değişiklikler çekildi, ancak yerel kaydedilmemiş değişiklikleriniz (autostash) bu değişikliklerle çakıştı.',
        suggestions: [
          'Değişiklikleriniz `git stash list` içinde güvende; veri kaybı olmadı.',
          'Çakışan dosyaları editörünüzde açıp <<<<<<< ve >>>>>>> işaretli satırları düzenleyin, ardından `git add` çalıştırın.',
          'Çakışmaları çözdükten sonra `git stash drop` ile yedek stash kaydını temizleyebilirsiniz.',
        ],
        rawStderr: raw,
      }
    }

    if (
      lower.includes('conflict') ||
      lower.includes('cannot rebase onto multiple branches') ||
      lower.includes('cannot autostash') ||
      lower.includes('unmerged') ||
      lower.includes('needs merge')
    ) {
      return {
        title: 'Çakışma Tespit Edildi (Merge Conflict)',
        message: 'Uzak depodaki değişiklikler ile yerel dosyalarınız arasında çakışma oluştu.',
        suggestions: [
          'Değişikliklerinizi korumak için terminalde `git stash` yapıp pull işlemini tekrarlayabilirsiniz.',
          'Çakışan dosyaları VS Code veya editörünüzde açarak <<<<<<< ve >>>>>>> işaretli satırları düzenleyin.',
          'İşlemi iptal etmek için terminalde `git rebase --abort` veya `git merge --abort` çalıştırabilirsiniz.',
        ],
        rawStderr: raw,
      }
    }

    if (
      lower.includes('updates were rejected') ||
      lower.includes('fetch first') ||
      lower.includes('non-fast-forward')
    ) {
      return {
        title: 'Uzak Depoda Çakışma Var',
        message: 'GitHub üzerindeki repositoryde yerel projede bulunmayan yeni commitler mevcut.',
        suggestions: [
          'Önce GitHub\'daki son değişiklikleri çekmeniz gerekebilir (`git pull --rebase`).',
          'Uygulama veri kaybını önlemek için force-push yapmaz.',
          'Terminali açarak çakışmaları gözden geçirebilirsiniz.',
        ],
        rawStderr: raw,
      }
    }

    if (
      lower.includes('could not resolve host') ||
      lower.includes('network is down') ||
      lower.includes('failed to connect') ||
      lower.includes('unable to access')
    ) {
      return {
        title: 'İnternet Bağlantısı Hatası',
        message: 'GitHub sunucularına erişilemiyor. İnternet bağlantınızı kontrol edin.',
        suggestions: [
          'İnternet bağlantınızı ve DNS ayarlarınızı kontrol edin.',
          'VPN veya güvenlik duvarı ayarlarınızı kontrol edin.',
          'GitHub Status (githubstatus.com) durumunu kontrol edin.',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('repository not found') || lower.includes('remote repository not found')) {
      return {
        title: 'Repository Bulunamadı',
        message:
          'GitHub\'da belirtilen repository mevcut değil veya gizli (private) bir depoya erişim izniniz yok.',
        suggestions: [
          'GitHub hesabınıza bağlı olduğunuzdan emin olun.',
          'Repository henüz oluşturulmamışsa "GITHUB REPOSITORY OLUŞTUR" butonunu kullanın.',
          'Remote URL adresinin doğruluğunu kontrol edin.',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('dubious ownership')) {
      return {
        title: 'Güvenlik: Şüpheli Klasör Sahipliği',
        message: 'Git bu klasörün güvenli sahiplikte olmadığını düşünüyor ve işlemi reddetti.',
        suggestions: [
          'Klasörün sahibi ile Windows kullanıcınızın aynı olduğundan emin olun.',
          'Ayarlar bölümündeki Git yolunu kontrol edin.',
          'Terminalde: `git config --global --add safe.directory "<klasör yolu>"`',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('index.lock') || lower.includes('unable to create')) {
      return {
        title: 'Git Kilit Dosyası Bulundu',
        message: '`.git/index.lock` dosyası mevcut olduğu için Git işlemi yapamadı.',
        suggestions: [
          'Başka bir Git işlemi çalışıyor olabilir, kapatıp tekrar deneyin.',
          'Terminalden: `rm .git/index.lock`',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('does not appear to be a git repository')) {
      return {
        title: 'Remote Bulunamadı',
        message: 'Bu projede tanımlı bir GitHub remote\'u yok.',
        suggestions: [
          '"Bağla" butonu ile projeyi bir GitHub deposuna bağlayın.',
          '"GITHUB REPOSITORY OLUŞTUR" ile yeni bir depo oluşturabilirsiniz.',
        ],
        rawStderr: raw,
      }
    }

    const fallbackMessage =
      typeof error?.message === 'string' &&
      error.message.trim() &&
      !error.message.startsWith('Command failed') &&
      !error.message.startsWith('spawn')
        ? error.message.trim()
        : 'Git komutu çalıştırılırken beklenmeyen bir hata oluştu.'

    return {
      title: 'Git İşlemi Başarısız Oldu',
      message: fallbackMessage,
      suggestions: [
        'Teknik Git çıktısını inceleyin.',
        'Proje klasöründe açık bir Git kilit dosyası (.git/index.lock) olup olmadığını kontrol edin.',
        'Terminali bu klasörde açarak durumu kontrol edin.',
      ],
      rawStderr: raw,
    }
  }

  /**
   * Get existing git tags in repository (highest version first)
   */
  public async getTags(projectPath: string): Promise<string[]> {
    try {
      const { stdout } = await this.exec(['tag', '-l', '--sort=-v:refname'], projectPath)
      if (!stdout) return []
      return stdout
        .split(/\r?\n/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 200)
    } catch {
      return []
    }
  }

  /**
   * Get recent commit messages to help compose release notes (delimiter-safe)
   */
  public async getRecentCommits(
    projectPath: string,
    count: number = 10
  ): Promise<{ hash: string; message: string }[]> {
    const safeCount = Math.min(Math.max(Math.floor(Number(count) || 10), 1), 100)
    try {
      const { stdout } = await this.exec(['log', `-${safeCount}`, `--format=%h${SEP}%s`], projectPath)
      if (!stdout) return []
      return stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, ...rest] = line.split(SEP)
          return { hash: hash || '', message: rest.join(SEP) || '' }
        })
    } catch {
      return []
    }
  }
}
