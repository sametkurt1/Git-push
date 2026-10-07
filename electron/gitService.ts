import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'
import { ChangedFile, GitInstallInfo, LastCommit, TechStack } from './types'

export class GitService {
  private gitPath: string = 'git'

  constructor(customGitPath?: string) {
    if (customGitPath) {
      this.gitPath = customGitPath
    }
  }

  public setGitPath(newPath: string) {
    this.gitPath = newPath || 'git'
  }

  public getGitPath(): string {
    return this.gitPath
  }

  /**
   * Safely execute a git command without shell string evaluation
   */
  public exec(args: string[], cwd?: string, extraEnv?: Record<string, string>): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const options: { cwd?: string; env: NodeJS.ProcessEnv; windowsHide: boolean; maxBuffer: number } = {
        cwd,
        env: {
          ...process.env,
          LC_ALL: 'en_US.UTF-8',
          GIT_TERMINAL_PROMPT: '0', // Do not hang on interactive terminal credentials prompt
          ...extraEnv,
        },
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      }

      execFile(this.gitPath, args, options, (error, stdout, stderr) => {
        if (error) {
          const formattedError = new Error(stderr || stdout || error.message)
          ;(formattedError as any).code = error.code
          ;(formattedError as any).stderr = stderr
          ;(formattedError as any).stdout = stdout
          ;(formattedError as any).rawError = error
          reject(formattedError)
        } else {
          resolve({ stdout: stdout.trim(), stderr: stderr.trim() })
        }
      })
    })
  }

  /**
   * Check if Git is installed and available
   */
  public async checkInstalled(): Promise<GitInstallInfo> {
    try {
      const { stdout } = await this.exec(['--version'])
      const match = stdout.match(/git version ([\d.]+)/i)
      const version = match ? match[1] : stdout
      return {
        installed: true,
        version,
        path: this.gitPath,
      }
    } catch (err: any) {
      // Try fallback common Windows git paths if default 'git' failed
      const fallbacks = [
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Programs\\Git\\cmd\\git.exe'),
      ]

      for (const fallback of fallbacks) {
        if (fs.existsSync(fallback)) {
          try {
            this.gitPath = fallback
            const { stdout } = await this.exec(['--version'])
            return {
              installed: true,
              version: stdout.replace(/^git version /i, ''),
              path: fallback,
            }
          } catch {
            // continue checking
          }
        }
      }

      return {
        installed: false,
        version: '',
        path: this.gitPath,
        error: err.message || 'Git bilgisayarda bulunamadı.',
      }
    }
  }

  /**
   * Check if a directory has a .git folder
   */
  public isGitRepo(projectPath: string): boolean {
    try {
      const gitDir = path.join(projectPath, '.git')
      return fs.existsSync(gitDir) && fs.statSync(gitDir).isDirectory()
    } catch {
      return false
    }
  }

  /**
   * Get porcelain changes in the working directory
   */
  public async getStatus(projectPath: string): Promise<ChangedFile[]> {
    try {
      const { stdout } = await this.exec(['status', '--porcelain=v1', '-uall'], projectPath)
      if (!stdout) return []

      const lines = stdout.split('\n').filter(Boolean)
      const files: ChangedFile[] = []

      for (const line of lines) {
        if (line.length < 3) continue
        const code = line.substring(0, 2)
        let filePath = line.substring(3).trim()

        // Handle renamed files "old -> new"
        if (filePath.includes(' -> ')) {
          filePath = filePath.split(' -> ')[1]
        }
        // Remove surrounding quotes if git printed them
        if (filePath.startsWith('"') && filePath.endsWith('"')) {
          filePath = filePath.slice(1, -1)
        }

        let status: ChangedFile['status'] = 'M'
        const staged = code[0] !== ' ' && code[0] !== '?'

        if (code === '??') {
          status = '??'
        } else if (code.includes('A')) {
          status = 'A'
        } else if (code.includes('D')) {
          status = 'D'
        } else if (code.includes('R')) {
          status = 'R'
        } else if (code.includes('C')) {
          status = 'C'
        } else if (code.includes('U')) {
          status = 'U'
        } else {
          status = 'M'
        }

        const isSensitive = this.isSensitivePath(filePath)

        files.push({
          path: filePath,
          status,
          staged,
          isSensitive,
        })
      }

      return files
    } catch (err: any) {
      console.error(`Error getting status for ${projectPath}:`, err)
      return []
    }
  }

  /**
   * Current active branch
   */
  public async getBranch(projectPath: string): Promise<string | null> {
    try {
      const { stdout } = await this.exec(['branch', '--show-current'], projectPath)
      return stdout || 'main'
    } catch {
      return null
    }
  }

  /**
   * Check ahead and behind counts relative to upstream tracking branch
   */
  public async getAheadBehind(projectPath: string): Promise<{ ahead: number; behind: number }> {
    try {
      // Check if upstream branch is configured
      const { stdout } = await this.exec(['rev-list', '--left-right', '--count', 'HEAD...@{u}'], projectPath)
      const parts = stdout.trim().split(/\s+/)
      if (parts.length >= 2) {
        return {
          ahead: parseInt(parts[0], 10) || 0,
          behind: parseInt(parts[1], 10) || 0,
        }
      }
    } catch {
      // No upstream tracking branch set
    }
    return { ahead: 0, behind: 0 }
  }

  /**
   * Get remote URL and parsed GitHub owner & repository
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
   * Parse GitHub URL into owner and repo
   */
  public parseGitHubUrl(url: string): { owner: string; repo: string } | null {
    if (!url) return null
    // Matches https://github.com/owner/repo.git or git@github.com:owner/repo.git
    const cleanUrl = url.replace(/\.git$/i, '')
    const match = cleanUrl.match(/github\.com[:/]([^/]+)\/([^/]+)$/i)
    if (match) {
      return {
        owner: match[1],
        repo: match[2],
      }
    }
    return null
  }

  /**
   * Get last commit info
   */
  public async getLastCommit(projectPath: string): Promise<LastCommit | null> {
    try {
      const { stdout } = await this.exec(['log', '-1', '--format=%h|%s|%an|%cr|%cd'], projectPath)
      if (!stdout) return null
      const [hash, message, author, relativeTime, date] = stdout.split('|')
      return {
        hash: hash || '',
        message: message || '',
        author: author || '',
        relativeTime: relativeTime || '',
        date: date || '',
      }
    } catch {
      return null
    }
  }

  /**
   * Check if a path looks sensitive (.env, credentials, secrets, etc.)
   */
  public isSensitivePath(filePath: string): boolean {
    const baseName = path.basename(filePath).toLowerCase()
    if (baseName.startsWith('.env')) return true
    if (baseName.includes('credential') || baseName.includes('secret')) return true
    if (baseName.endsWith('.pem') || baseName.endsWith('.key') || baseName === 'id_rsa' || baseName === 'id_ed25519') return true
    return false
  }

  /**
   * Scan folder for untracked sensitive files that are NOT in .gitignore
   */
  public async scanSensitiveFiles(projectPath: string): Promise<string[]> {
    const sensitiveFileCandidates = [
      '.env',
      '.env.local',
      '.env.production',
      '.env.development',
      '.env.test',
      'credentials.json',
      'secrets.json',
      'client_secret.json',
    ]

    const found: string[] = []
    for (const file of sensitiveFileCandidates) {
      const fullPath = path.join(projectPath, file)
      if (fs.existsSync(fullPath)) {
        // Check if git ignores it
        try {
          await this.exec(['check-ignore', file], projectPath)
          // Exited with 0: ignored by git, so safe!
        } catch {
          // Non-zero exit code: NOT ignored by git! Sensitive warning!
          found.push(file)
        }
      }
    }

    return found
  }

  /**
   * Check if .gitignore exists
   */
  public hasGitIgnore(projectPath: string): boolean {
    return fs.existsSync(path.join(projectPath, '.gitignore'))
  }

  /**
   * Detect tech stack based on project files
   */
  public detectTechStack(projectPath: string): TechStack {
    try {
      const files = fs.readdirSync(projectPath)
      if (files.includes('package.json')) return 'Node.js'
      if (files.includes('requirements.txt') || files.includes('pyproject.toml') || files.includes('Pipfile')) return 'Python'
      if (files.some(f => f.endsWith('.csproj') || f.endsWith('.sln'))) return '.NET'
      if (files.includes('Cargo.toml')) return 'Rust'
      if (files.includes('go.mod')) return 'Go'
      if (files.includes('pom.xml') || files.includes('build.gradle')) return 'Java'
      if (files.includes('composer.json')) return 'PHP'
      if (files.includes('index.html')) return 'Web'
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
.env.local
.env.development.local
.env.test.local
.env.production.local
.env.*
*.local
credentials.json
secrets.json
client_secret*.json
*.pem
*.key
id_rsa*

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
Cargo.lock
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

      default:
        return `# Common build & temp files
dist/
build/
node_modules/
.vscode/
.idea/
${commonSecurity}`
    }
  }

  /**
   * Create or write .gitignore file
   */
  public writeGitIgnore(projectPath: string, content: string): void {
    const gitIgnorePath = path.join(projectPath, '.gitignore')
    fs.writeFileSync(gitIgnorePath, content.trim() + '\n', 'utf8')
  }

  /**
   * Append .env rules to existing .gitignore safely
   */
  public addEnvToGitIgnore(projectPath: string): void {
    const gitIgnorePath = path.join(projectPath, '.gitignore')
    const envRule = `\n# Secrets & Environment\n.env\n.env.*\ncredentials.json\nsecrets.json\n`
    if (fs.existsSync(gitIgnorePath)) {
      const existing = fs.readFileSync(gitIgnorePath, 'utf8')
      if (!existing.includes('.env')) {
        fs.writeFileSync(gitIgnorePath, existing + envRule, 'utf8')
      }
    } else {
      fs.writeFileSync(gitIgnorePath, envRule.trim() + '\n', 'utf8')
    }
  }

  /**
   * Initialize git in folder
   */
  public async initRepo(projectPath: string): Promise<void> {
    await this.exec(['init'], projectPath)
    try {
      await this.exec(['branch', '-M', 'main'], projectPath)
    } catch {
      // older git fallback
    }
  }

  /**
   * Stage all and commit with safe message
   */
  public async addAndCommit(projectPath: string, message: string): Promise<string> {
    await this.exec(['add', '.'], projectPath)
    const trimmedMessage = message.trim() || 'Update project'
    const { stdout } = await this.exec(['commit', '-m', trimmedMessage], projectPath)
    return stdout
  }

  /**
   * Add remote origin
   */
  public async addRemote(projectPath: string, name: string = 'origin', url: string): Promise<void> {
    try {
      await this.exec(['remote', 'add', name, url], projectPath)
    } catch {
      // If remote already exists, update it
      await this.exec(['remote', 'set-url', name, url], projectPath)
    }
  }

  /**
   * Push to remote with upstream tracking
   */
  public async push(projectPath: string, remote: string = 'origin', branch: string = 'main', authToken?: string): Promise<string> {
    // If auth token is provided and remote URL is HTTPS GitHub URL, we can inject token for git push without exposing in shell command line
    const extraEnv: Record<string, string> = {}
    if (authToken) {
      // Configure git to use basic auth or token via askpass / env
      extraEnv['GIT_ASKPASS'] = 'echo'
      extraEnv['GITHUB_TOKEN'] = authToken
    }

    try {
      // First try standard push with upstream
      const { stdout } = await this.exec(['push', '-u', remote, branch], projectPath, extraEnv)
      return stdout
    } catch (err: any) {
      // If error is about upstream not existing or head matching
      try {
        const { stdout } = await this.exec(['push', remote, 'HEAD'], projectPath, extraEnv)
        return stdout
      } catch {
        throw err
      }
    }
  }

  /**
   * Translate raw git errors into helpful Turkish explanations
   */
  public formatGitError(error: any): { title: string; message: string; suggestions: string[]; rawStderr: string } {
    const raw = error.stderr || error.stdout || error.message || String(error)
    const lower = raw.toLowerCase()

    if (lower.includes('authentication failed') || lower.includes('fatal: could not read username') || lower.includes('permission to') || lower.includes('denied')) {
      return {
        title: 'GitHub Yetkilendirme Hatası',
        message: 'GitHub hesabınıza erişim reddedildi veya yetkilendirme süresi doldu.',
        suggestions: [
          'Ayarlar bölümünden GitHub hesabınızı yeniden bağlayın veya geçerli bir Personal Access Token girin.',
          'Repository üzerindeki yazma yetkinizi (push permission) kontrol edin.',
          'GitHub Token yetkilerinde "repo" izinlerinin aktif olduğundan emin olun.',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('updates were rejected because the remote contains work') || lower.includes('fetch first') || lower.includes('non-fast-forward')) {
      return {
        title: 'Uzak Depoda Çakışma Var',
        message: 'GitHub üzerindeki repositoryde yerel projede bulunmayan yeni commitler mevcut.',
        suggestions: [
          'Önce GitHub\'daki son değişiklikleri çekmeniz gerekebilir (`git pull`).',
          'Uygulama veri kaybını önlemek için force-push yapmaz.',
          'Terminali açarak çakışmaları gözden geçirebilirsiniz.',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('could not resolve host') || lower.includes('network is down') || lower.includes('failed to connect')) {
      return {
        title: 'İnternet Bağlantısı Hatası',
        message: 'GitHub sunucularına erişilemiyor. İnternet bağlantınızı kontrol edin.',
        suggestions: [
          'İnternet bağlantınızı kontrol edin.',
          'VPN veya güvenlik duvarı ayarlarınızı kontrol edin.',
          'GitHub Status (githubstatus.com) durumunu kontrol edin.',
        ],
        rawStderr: raw,
      }
    }

    if (lower.includes('repository not found')) {
      return {
        title: 'Repository Bulunamadı',
        message: 'GitHub\'da belirtilen repository mevcut değil veya gizli (private) bir depoya erişim izniniz yok.',
        suggestions: [
          'GitHub hesabınıza bağlı olduğunuzdan emin olun.',
          'Repository henüz oluşturulmamışsa "GitHub\'da Oluştur" butonunu kullanın.',
          'Remote URL adresinin doğruluğunu kontrol edin.',
        ],
        rawStderr: raw,
      }
    }

    return {
      title: 'Git İşlemi Başarısız Oldu',
      message: 'Git komutu çalıştırılırken beklenmeyen bir hata oluştu.',
      suggestions: [
        'Hata detaylarını inceleyin.',
        'Proje klasöründe açık bir Git kilit dosyası (.git/index.lock) olup olmadığını kontrol edin.',
        'Terminali bu klasörde açarak durumu kontrol edin.',
      ],
      rawStderr: raw,
    }
  }

  /**
   * Get existing git tags in repository
   */
  public async getTags(projectPath: string): Promise<string[]> {
    try {
      const { stdout } = await this.exec(['tag', '-l', '--sort=-v:refname'], projectPath)
      if (!stdout) return []
      return stdout.split('\n').map((t) => t.trim()).filter(Boolean)
    } catch {
      return []
    }
  }

  /**
   * Get recent commit messages to help compose release notes
   */
  public async getRecentCommits(projectPath: string, count: number = 10): Promise<{ hash: string; message: string }[]> {
    try {
      const { stdout } = await this.exec(['log', `-${count}`, '--format=%h|%s'], projectPath)
      if (!stdout) return []
      return stdout.split('\n').filter(Boolean).map((line) => {
        const [hash, message] = line.split('|')
        return { hash: hash || '', message: message || '' }
      })
    } catch {
      return []
    }
  }
}
