import { app, BrowserWindow, ipcMain, dialog, shell, Menu } from 'electron'
import path from 'path'
import fs from 'fs'
import { spawn, execFile } from 'child_process'
import { setupPortablePaths, getStorageStatus } from './portablePaths'
import { logger } from './logger'
import { GitService } from './gitService'
import { GitHubService } from './githubService'
import { StoreService } from './storeService'
import { ProjectScanner } from './projectScanner'
import { GitHubUser, PushStepProgress, PullStepProgress, CloneStepProgress, TechStack, CreateReleaseOptions } from '../shared/types'

// Portable paths kurulumu singleInstanceLock ve her şeyden önce çalışmalıdır
setupPortablePaths()

let mainWindow: BrowserWindow | null = null

let storeService: StoreService
let gitService: GitService
let githubService: GitHubService
let projectScanner: ProjectScanner

let currentUser: GitHubUser | null = null
let userInitPromise: Promise<boolean> | null = null

/** Mutex: Aynı repo üzerinde eşzamanlı çakışan Git işlemlerini sıralı işletir */
const repoLocks = new Map<string, Promise<unknown>>()

async function withRepoLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(repoPath).toLowerCase()
  const prev = repoLocks.get(key) || Promise.resolve()
  let resolveCurrent: () => void
  const currentPromise = new Promise<void>((r) => {
    resolveCurrent = r
  })
  const chained = prev.then(
    () => currentPromise,
    () => currentPromise
  )
  repoLocks.set(key, chained)
  await prev
  try {
    return await fn()
  } finally {
    resolveCurrent!()
    if (repoLocks.get(key) === chained) {
      repoLocks.delete(key)
    }
  }
}

/** Aynı proje için eşzamanlı push engeli */
const activePushes = new Map<string, Promise<unknown>>()
/** Aynı proje için eşzamanlı pull engeli */
const activePulls = new Map<string, Promise<unknown>>()
/** Aynı hedef klasör için eşzamanlı clone engeli */
const activeClones = new Map<string, Promise<unknown>>()

// ==========================================
// SINGLE INSTANCE (B8: İkinci örnek anında sonlandırılır)
// ==========================================
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
  process.exit(0)
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })
}

// ==========================================
// WINDOW
// ==========================================
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b0f17',
    title: 'GitHub Push Manager',
    icon: path.join(__dirname, process.platform === 'win32' ? '../assets/icon.ico' : '../assets/icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  })

  Menu.setApplicationMenu(null)
  mainWindow.once('ready-to-show', () => mainWindow?.show())

  // B9: Renderer tarafı hata/console mesajlarını log dosyasına ve terminale yaz
  mainWindow.webContents.on('console-message', (details) => {
    const rawLevel = String((details as any).level || '').toLowerCase()
    const message = (details as any).message ?? String(details)
    const line = (details as any).lineNumber
    const sourceId = (details as any).sourceId
    const isWarnOrErr = rawLevel.includes('warn') || rawLevel.includes('err') || (details as any).level >= 2
    if (isWarnOrErr) {
      logger.warn(`[renderer] ${message}${sourceId ? ` (${sourceId}:${line})` : ''}`)
    }
  })

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer çöktü:', details.reason)
  })

  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('Preload hatası:', preloadPath, error.message)
  })

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // Dış bağlantıları varsayılan tarayıcıda aç
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })

  // Uygulama penceresinde gezinmeyi engelle (güvenlik)
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL
    if (devUrl && url.startsWith(devUrl)) return
    event.preventDefault()
    openExternalSafely(url)
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

/**
 * Yalnızca http/https şemalarına izin ver - javascript:, file: vb. engellenir
 */
function openExternalSafely(rawUrl: string): boolean {
  try {
    const url = String(rawUrl || '').trim()
    if (!url) return false
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      console.warn('Engellenen dış bağlantı şeması:', parsed.protocol)
      return false
    }
    shell.openExternal(parsed.toString())
    return true
  } catch {
    return false
  }
}

/**
 * Diskte kayıtlı Git yolu çalıştırılamıyorsa varsayılana döner.
 * (Eski sürümler hatalı yolu doğrulamadığı için bu durum oluşabilirdi;
 * bozuk yol tüm Git komutlarını çökertirdi.)
 */
async function repairGitPath(): Promise<void> {
  const stored = storeService.getSettings().gitPath
  if (!stored || stored === 'git') return
  const { valid } = await gitService.validateGitPath(stored)
  if (!valid) {
    console.warn(`Kayıtlı Git yolu geçersiz ("${stored}") - varsayılana dönülüyor.`)
    gitService.setGitPath('git')
    storeService.saveSettings({ gitPath: 'git' })
  }
}

// ==========================================
// AUTH
// ==========================================
async function initGitHubUser(): Promise<boolean> {
  let token = storeService.getSettings().githubToken
  if (!token) {
    try {
      const systemToken = await gitService.getSystemGitHubToken()
      if (systemToken) {
        token = systemToken
        storeService.saveSettings({ githubToken: systemToken })
      }
    } catch {
      // ignore
    }
  }
  if (!token) {
    currentUser = null
    return false
  }
  try {
    currentUser = await githubService.verifyToken(token)
    return true
  } catch (e) {
    console.error('GitHub doğrulaması başarısız:', e)
    currentUser = null
    // Geçersiz tokenı temizle ki her taramada tekrar hata almayalım
    if (String((e as any)?.message || '').includes('Geçersiz')) {
      storeService.saveSettings({ githubToken: '' })
    }
    return false
  }
}

// ==========================================
// APP LIFECYCLE
// ==========================================
app.whenReady().then(async () => {
  logger.init()
  logger.mark('app_when_ready')

  // safeStorage hazır olduktan SONRA StoreService oluşturulur
  storeService = new StoreService()
  storeService.initializeEncryption()

  gitService = new GitService(storeService.getSettings().gitPath)
  githubService = new GitHubService(storeService.getSettings().oauthClientId)
  projectScanner = new ProjectScanner(gitService, githubService)

  registerIpcHandlers()

  // Kayıtlı Git yolu geçersizse (elle bozulmuş olabilir) varsayılana dön
  repairGitPath()

  // B6: GitHub doğrulaması paralel yapılır; yarış durumu userInitPromise ile önlenir
  userInitPromise = initGitHubUser()
  userInitPromise.then((ok) => {
    mainWindow?.webContents.send('github:user-changed', ok ? currentUser : null)
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// ==========================================
// IPC HANDLERS
// ==========================================
function registerIpcHandlers() {
  // Tüm handler'ları sarmalayıcıyla kaydet: reject yerine düzenli hata nesnesi döner,
  // böylece renderer'da modalın donmasına neden olan unhandled rejection olmaz.
  // Her handler tutarlı olarak (event: Electron.IpcMainInvokeEvent, ...args) imzasını alır.
  const handle = <T>(
    channel: string,
    fn: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => Promise<T> | T
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return await fn(event, ...args)
      } catch (err: any) {
        console.error(`[IPC] ${channel} hatası:`, err)
        return {
          __ipcError: true,
          message: err?.message || 'Beklenmeyen bir hata oluştu.',
          code: err?.code,
        }
      }
    })
  }

  // ---- Git kurulumu ----
  handle('git:check-installed', async (_event: Electron.IpcMainInvokeEvent) => await gitService.checkInstalled())

  // ---- Klasör seçimi ----
  handle('dialog:select-directory', async (_event: Electron.IpcMainInvokeEvent) => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Projeler Klasörünü Seçin',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // ---- Tarama ----
  handle('git:scan-directory', async (_event: Electron.IpcMainInvokeEvent, rootDir: string, refreshRemote?: boolean) => {
    if (!rootDir || typeof rootDir !== 'string') {
      throw new Error('Geçersiz klasör yolu.')
    }
    const token = storeService.getSettings().githubToken
    return await projectScanner.scanDirectory(rootDir, currentUser, token, { refreshRemote })
  })

  handle('git:scan-single-project', async (_event: Electron.IpcMainInvokeEvent, projectPath: string, refreshRemote?: boolean) => {
    if (!projectPath || typeof projectPath !== 'string') {
      throw new Error('Geçersiz proje yolu.')
    }
    const token = storeService.getSettings().githubToken
    return await projectScanner.scanSingleProject(projectPath, currentUser, token, { refreshRemote })
  })

  // ---- Shell entegrasyonları ----
  handle('shell:open-terminal', async (_event: Electron.IpcMainInvokeEvent, targetPath: string) => {
    return await openTerminalIn(targetPath)
  })

  handle('shell:open-folder', async (_event: Electron.IpcMainInvokeEvent, targetPath: string) => {
    if (!targetPath || !fs.existsSync(targetPath)) {
      throw new Error('Klasör bulunamadı.')
    }
    const result = await shell.openPath(targetPath)
    if (result) throw new Error(result)
    return true
  })

  handle('shell:open-external', async (_event: Electron.IpcMainInvokeEvent, url: string) => {
    return openExternalSafely(url)
  })

  // ---- .gitignore işlemleri ----
  handle('git:add-env-to-gitignore', (_event: Electron.IpcMainInvokeEvent, projectPath: string) => {
    if (!projectPath || !fs.existsSync(projectPath)) throw new Error('Proje klasörü bulunamadı.')
    const changed = gitService.addEnvToGitIgnore(projectPath)
    storeService.addHistory({
      projectName: path.basename(projectPath),
      projectPath,
      action: 'env_protected',
      status: 'success',
      details: changed
        ? 'Hassas dosya kuralları .gitignore içine eklendi.'
        : '.gitignore zaten hassas dosyaları içeriyordu.',
    })
    return true
  })

  handle('git:create-gitignore', (_event: Electron.IpcMainInvokeEvent, projectPath: string, techStack: TechStack) => {
    if (!projectPath || !fs.existsSync(projectPath)) throw new Error('Proje klasörü bulunamadı.')
    const template = gitService.getGitIgnoreTemplate(techStack || 'General')
    // Var olan .gitignore ÜZERİNE YAZILMAZ, sadece eksik güvenlik kuralları eklenir
    const created = gitService.writeGitIgnore(projectPath, template, false)
    storeService.addHistory({
      projectName: path.basename(projectPath),
      projectPath,
      action: 'gitignore_created',
      status: 'success',
      details: created
        ? `${techStack} için standart .gitignore oluşturuldu.`
        : 'Mevcut .gitignore korundu, eksik güvenlik kuralları eklendi.',
    })
    return true
  })

  handle('git:clean-oversized-files', async (_event: Electron.IpcMainInvokeEvent, projectPath: string) => {
    if (!projectPath || !fs.existsSync(projectPath)) throw new Error('Proje klasörü bulunamadı.')
    return await withRepoLock(projectPath, async () => {
      const res = await gitService.cleanOversizedFilesFromGit(projectPath)
      storeService.addHistory({
        projectName: path.basename(projectPath),
        projectPath,
        action: 'gitignore_created',
        status: 'success',
        details: '100 MB üzeri dosyalar Git indeksinden temizlendi ve .gitignore güncellendi.',
      })
      return res
    })
  })

  // ---- Push ----
  handle(
    'git:push-project',
    async (event: Electron.IpcMainInvokeEvent, projectPath: string, commitMessage: string) => {
      return await runPush(event, projectPath, commitMessage)
    }
  )

  // ---- Pull ----
  handle(
    'git:pull-project',
    async (event: Electron.IpcMainInvokeEvent, projectPath: string) => {
      return await runPull(event, projectPath)
    }
  )

  handle('git:get-incoming-commits', async (_event: Electron.IpcMainInvokeEvent, projectPath: string) => {
    const token = storeService.getSettings().githubToken
    return await gitService.getIncomingCommits(projectPath, 'origin', undefined, token, currentUser?.login)
  })

  // ---- Clone / İndir ----
  handle(
    'git:clone-repo',
    async (event: Electron.IpcMainInvokeEvent, cloneUrl: string, targetDirectory: string) => {
      return await runClone(event, cloneUrl, targetDirectory)
    }
  )

  handle('git:get-default-projects-dir', async (_event: Electron.IpcMainInvokeEvent) => {
    const settings = storeService.getSettings()
    if (settings.lastScannedDir && fs.existsSync(settings.lastScannedDir)) {
      return settings.lastScannedDir
    }
    const docs = app.getPath('documents')
    return path.join(docs, 'Projeler')
  })

  handle('app:get-storage-status', async (_event: Electron.IpcMainInvokeEvent) => {
    return getStorageStatus()
  })

  handle('github:list-user-repos', async (_event: Electron.IpcMainInvokeEvent) => {
    const token = storeService.getSettings().githubToken
    if (!token) return []
    return await githubService.listUserRepositories(token)
  })

  // ---- Repo oluştur + ilk push ----
  handle(
    'git:init-and-create-repo',
    async (
      event: Electron.IpcMainInvokeEvent,
      options: {
        projectPath: string
        repoName: string
        description: string
        isPrivate: boolean
        createGitIgnore: boolean
        techStack: TechStack
        connectIfExists?: boolean
      }
    ) => {
      return await runInitAndCreateRepo(event, options)
    }
  )

  // ---- Remote bağla ----
  handle(
    'git:connect-remote',
    async (
      event: Electron.IpcMainInvokeEvent,
      projectPath: string,
      remoteUrl: string,
      pushAfterConnect: boolean = true
    ) => {
      return await runConnectRemote(event, projectPath, remoteUrl, pushAfterConnect)
    }
  )

  // ---- GitHub auth ----
  handle('github:verify-token', async (_event: Electron.IpcMainInvokeEvent, token: string) => {
    try {
      const user = await githubService.verifyToken(token)
      currentUser = user
      storeService.saveSettings({ githubToken: token })
      githubService.clearRepoCache()
      mainWindow?.webContents.send('github:user-changed', user)
      return { success: true, user }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  handle('github:detect-system-account', async (_event: Electron.IpcMainInvokeEvent) => {
    try {
      const systemToken = await gitService.getSystemGitHubToken()
      if (!systemToken) {
        return {
          success: false,
          error:
            'Bilgisayarda kayıtlı GitHub oturumu bulunamadı (GitHub CLI "gh auth login" veya Git Credential Manager ile giriş yapın ya da Personal Access Token girin).',
        }
      }
      const user = await githubService.verifyToken(systemToken)
      currentUser = user
      storeService.saveSettings({ githubToken: systemToken })
      githubService.clearRepoCache()
      mainWindow?.webContents.send('github:user-changed', user)
      return { success: true, user }
    } catch (err: any) {
      return { success: false, error: err.message || 'Sistem hesabı doğrulanamadı.' }
    }
  })

  handle('github:start-device-flow', async (_event: Electron.IpcMainInvokeEvent) => {
    try {
      if (!githubService.hasClientId()) {
        return {
          success: false,
          error:
            'Tarayıcıyla oturum açma için OAuth Client ID gerekiyor. ' +
            'Ayarlar > GitHub > OAuth Client ID alanını doldurun veya Personal Access Token kullanın.',
        }
      }
      const result = await githubService.requestDeviceCode()
      return { success: true, ...result }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  handle('github:poll-device-flow', async (_event: Electron.IpcMainInvokeEvent, deviceCode: string) => {
    try {
      const pollResult = await githubService.pollDeviceToken(deviceCode)
      if (pollResult.status === 'success' && pollResult.token) {
        const user = await githubService.verifyToken(pollResult.token)
        currentUser = user
        storeService.saveSettings({ githubToken: pollResult.token })
        githubService.clearRepoCache()
        mainWindow?.webContents.send('github:user-changed', user)
        return { status: 'success', user }
      }
      return pollResult
    } catch (err: any) {
      return { status: 'error', error: err.message }
    }
  })

  handle('github:disconnect', async (_event: Electron.IpcMainInvokeEvent) => {
    currentUser = null
    storeService.saveSettings({ githubToken: '' })
    githubService.clearRepoCache()
    mainWindow?.webContents.send('github:user-changed', null)
    return true
  })

  handle('github:check-repo', async (_event: Electron.IpcMainInvokeEvent, owner: string, repo: string) => {
    const token = storeService.getSettings().githubToken
    return await githubService.checkRepoExistsCached(owner, repo, token)
  })

  handle('github:get-current-user', async (_event: Electron.IpcMainInvokeEvent) => {
    if (userInitPromise) {
      await userInitPromise
    }
    return currentUser
  })

  // ---- Store ----
  handle('store:get-settings', async (_event: Electron.IpcMainInvokeEvent) => storeService.getSettings())
  handle('store:get-projects-cache', async (_event: Electron.IpcMainInvokeEvent) => storeService.getProjectsCache())
  handle('store:save-projects-cache', async (_event: Electron.IpcMainInvokeEvent, projects: any) =>
    storeService.saveProjectsCache(projects)
  )

  handle('store:save-settings', async (_event: Electron.IpcMainInvokeEvent, newSettings: any) => {
    if (!newSettings || typeof newSettings !== 'object') {
      throw new Error('Geçersiz ayar verisi.')
    }
    // Token renderer'dan ASLA gönderilmez; sadece auth handler'ları yönetir
    const safe: any = { ...newSettings }
    delete safe.githubToken

    if (typeof newSettings.gitPath === 'string' && newSettings.gitPath.trim()) {
      const candidate = newSettings.gitPath.trim()
      // checkInstalled() fallback yolları denediği için burada kullanılamaz;
      // verilen yolun KENDİSİ çalışmalı.
      const validation = await gitService.validateGitPath(candidate)
      if (!validation.valid) {
        throw new Error(
          `Belirtilen Git yolu çalıştırılamıyor: "${candidate}". ` +
            'Tam yolu girin (örn. C:\\Program Files\\Git\\cmd\\git.exe) veya varsayılan için "git" yazın.'
        )
      }
      gitService.setGitPath(candidate)
    }

    if (typeof newSettings.oauthClientId === 'string') {
      githubService.setClientId(newSettings.oauthClientId)
    }

    return storeService.saveSettings(safe)
  })

  handle('store:get-history', async (_event: Electron.IpcMainInvokeEvent) => storeService.getHistory())
  handle('store:clear-history', async (_event: Electron.IpcMainInvokeEvent) => {
    storeService.clearHistory()
    return true
  })

  // ---- Release ----
  handle('github:create-release', async (_event: Electron.IpcMainInvokeEvent, options: CreateReleaseOptions) => {
    const token = storeService.getSettings().githubToken
    if (!token) {
      return { success: false, error: 'GitHub hesabınız bağlı değil. Lütfen Ayarlar\'dan giriş yapın.' }
    }
    try {
      const release = await githubService.createRelease(token, options)
      storeService.addHistory({
        projectName: options.repo,
        projectPath: options.projectPath || '',
        action: 'release',
        status: 'success',
        details: `Release oluşturuldu: ${options.tagName} (${options.releaseType})`,
      })
      return { success: true, release }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  handle('github:list-releases', async (_event: Electron.IpcMainInvokeEvent, owner: string, repo: string) => {
    const token = storeService.getSettings().githubToken
    return await githubService.listReleases(token, owner, repo)
  })

  // ---- Git bilgileri ----
  handle('git:get-tags', async (_event: Electron.IpcMainInvokeEvent, projectPath: string) => {
    return await gitService.getTags(projectPath)
  })

  handle('git:get-recent-commits', async (_event: Electron.IpcMainInvokeEvent, projectPath: string, count: number) => {
    return await gitService.getRecentCommits(projectPath, count)
  })
}

// ==========================================
// İŞ YÜKÜTLERİ
// ==========================================
async function openTerminalIn(targetPath: string): Promise<boolean> {
  if (!targetPath || !fs.existsSync(targetPath)) {
    throw new Error('Klasör bulunamadı.')
  }

  // 1) Windows Terminal (wt.exe)
  const wtAvailable = await commandExists('wt.exe')
  if (wtAvailable) {
    try {
      const child = spawn('wt.exe', ['-d', targetPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
      let spawnFailed = false
      child.on('error', () => {
        spawnFailed = true
      })
      child.unref()
      await new Promise((r) => setTimeout(r, 150))
      if (!spawnFailed) return true
    } catch {
      // PowerShell'e düş
    }
  }

  // 2) PowerShell (cmd start ile görünür pencerede açılır)
  try {
    const ps = spawn(
      'cmd.exe',
      ['/c', 'start', '""', 'powershell.exe', '-NoExit', '-Command', `Set-Location -LiteralPath ${quotePs(targetPath)}`],
      { detached: true, stdio: 'ignore', windowsHide: false }
    )
    ps.unref()
    return true
  } catch {
    throw new Error('Terminal açılamadı. Windows Terminal veya PowerShell bulunamadı.')
  }
}

function quotePs(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`
}

function commandExists(command: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile('where.exe', [command], { windowsHide: true, timeout: 4000 }, (err) => {
        resolve(!err)
      })
    } catch {
      resolve(false)
    }
  })
}

/**
 * Push işlemi. Eşzamanlı push'ları engeller ve hataları düzenli döndürür.
 */
async function runPush(
  event: Electron.IpcMainInvokeEvent,
  projectPath: string,
  commitMessage: string
) {
  if (!projectPath || !fs.existsSync(projectPath)) {
    throw new Error('Proje klasörü bulunamadı.')
  }

  // Aynı proje için eşzamanlı push veya pull engeli
  if (activePushes.has(projectPath) || activePulls.has(projectPath)) {
    return {
      success: false,
      error: {
        title: 'İşlem Zaten Devam Ediyor',
        message: 'Bu proje için zaten bir Git işlemi (Push/Pull) çalışıyor. Lütfen bekleyin.',
        suggestions: [],
        rawStderr: '',
      },
    }
  }

  return await withRepoLock(projectPath, async () => {
    const task = performPush(event, projectPath, commitMessage)
    activePushes.set(projectPath, task)
    try {
      return await task
    } finally {
      activePushes.delete(projectPath)
    }
  })
}

async function repairMalformedOriginUrl(
  projectPath: string,
  remoteInfo: { remoteUrl: string | null; githubOwner: string | null; githubRepo: string | null },
  projectName: string
): Promise<string | null> {
  // Bozuk remote URL (boşluk veya %20 içeren) pull/push'u imkânsız kılar.
  // Düzeltme yalnızca KULLANICININ push/pull eylemi sırasında yapılır -
  // tarama sırasında asla .git/config değiştirilmez.
  if (
    !remoteInfo.githubOwner ||
    !remoteInfo.githubRepo ||
    (!remoteInfo.remoteUrl?.includes(' ') && !remoteInfo.remoteUrl?.includes('%20'))
  ) {
    return null
  }

  const fixedUrl = `https://github.com/${remoteInfo.githubOwner}/${remoteInfo.githubRepo}.git`
  await gitService.addRemote(projectPath, 'origin', fixedUrl)
  storeService.addHistory({
    projectName,
    projectPath,
    action: 'connect_remote',
    status: 'success',
    details: `Hatalı remote URL düzeltildi: ${remoteInfo.remoteUrl} -> ${fixedUrl}`,
  })
  return fixedUrl
}

async function performPush(
  event: Electron.IpcMainInvokeEvent,
  projectPath: string,
  commitMessage: string
) {
  const sender = event.sender
  const sendProgress = (progress: PushStepProgress) => {
    if (!sender.isDestroyed()) {
      sender.send('push:progress', { projectPath, ...progress })
    }
  }

  const projectName = path.basename(projectPath)
  const settings = storeService.getSettings()
  const token = settings.githubToken

  try {
    sendProgress({
      step: 'validating',
      message: 'Değişiklikler ve güvenlik kontrolleri yapılıyor...',
      percent: 15,
    })

    if (!gitService.isGitRepo(projectPath)) {
      throw new Error('Klasör bir Git repository değil.')
    }

    // Detached HEAD'de commit oluşturmak/`git add .` yapmak yerine en başta dur.
    const currentBranch = await gitService.getBranch(projectPath)
    if (!currentBranch) {
      throw new Error(
        'Proje şu anda Detached HEAD (bağımsız commit) durumunda. Uzak dalın üzerine yanlışlıkla yazılmasını önlemek için önce bir dala (branch) geçiş yapın.'
      )
    }

    // 100 MB üzeri dosya kontrolü (GitHub push limit)
    const oversized = await gitService.checkOversizedFiles(projectPath)
    if (oversized.length > 0) {
      const fileList = oversized
        .slice(0, 3)
        .map((f) => `• ${f.path} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`)
        .join('\n')
      const moreCount = oversized.length > 3 ? `\n... ve ${oversized.length - 3} dosya daha` : ''
      throw new Error(
        `GitHub 100 MB üzeri dosyaları kabul etmez. Projenizde ${oversized.length} adet çok büyük dosya tespit edildi:\n${fileList}${moreCount}\n\nLütfen bu dosyaları .gitignore dosyasına ekleyin veya Git LFS kullanın.`
      )
    }

    const remoteInfo = await gitService.getRemoteInfo(projectPath)
    if (!remoteInfo.hasRemote) {
      throw new Error(
        'Bu projede GitHub bağlantısı (remote) yok. Önce "Bağla" veya "GITHUB REPOSITORY OLUŞTUR" butonunu kullanın.'
      )
    }

    // `git add .` çalıştırmadan ÖNCE yarım kalmış rebase/merge veya çözülmemiş
    // çakışma var mı kontrol et; aksi halde çakışma işaretleri commit edilebilir.
    const syncBlockReason = await gitService.getSyncBlockReason(projectPath, 'push')
    if (syncBlockReason) throw new Error(syncBlockReason)

    const repairedUrl = await repairMalformedOriginUrl(projectPath, remoteInfo, projectName)
    if (repairedUrl) {
      sendProgress({
        step: 'git_add',
        message: 'Hatalı remote URL düzeltiliyor...',
        percent: 35,
      })
    }

    // 1) Sahneleme
    sendProgress({
      step: 'git_add',
      message: 'Değişiklikler sahneleniyor (git add .)...',
      percent: 40,
    })
    await gitService.exec(['add', '.'], projectPath)

    // 2) Yazar bilgisi
    if (!currentUser && token) {
      try {
        currentUser = await githubService.verifyToken(token)
      } catch {
        // yok sayılabilir - ensureAuthorConfig yedeği devrede
      }
    }

    // 3) Commit (Dil bağımsız kontrol: yalnızca gerçekten sahnelenmiş/değişmiş dosya varsa commit çalıştır)
    sendProgress({
      step: 'git_commit',
      message: 'Commit oluşturuluyor...',
      percent: 65,
    })

    const msg = commitMessage?.trim() || `${settings.defaultCommitPrefix || 'Update'} ${projectName}`
    const authorFlags = await gitService.ensureAuthorConfig(projectPath, {
      name: currentUser?.name || currentUser?.login,
      email: currentUser?.email || (currentUser ? `${currentUser.login}@users.noreply.github.com` : undefined),
    })

    let commitCreated = false
    const stagedOrChanged = await gitService.getStatus(projectPath)
    if (stagedOrChanged.length > 0) {
      try {
        await gitService.exec([...authorFlags, 'commit', '-m', msg], projectPath)
        commitCreated = true
      } catch (commitErr: any) {
        const lower = `${commitErr.stderr || ''}\n${commitErr.message || ''}`.toLowerCase()
        const nothingToCommit =
          lower.includes('nothing to commit') ||
          lower.includes('working tree clean') ||
          lower.includes('no changes added to commit')
        if (!nothingToCommit) throw commitErr
      }
    }

    // 4) Push
    sendProgress({
      step: 'git_push',
      message: "GitHub'a gönderiliyor (git push)...",
      percent: 85,
    })

    const branch = currentBranch
    await gitService.push(
      projectPath,
      'origin',
      branch,
      token,
      currentUser?.login,
      (streamMsg, streamPct) => {
        sendProgress({
          step: 'git_push',
          message: streamMsg,
          percent: streamPct ?? 85,
        })
      }
    )

    sendProgress({
      step: 'completed',
      message: 'Başarıyla pushlandı! GitHub repository güncel.',
      percent: 100,
    })

    storeService.addHistory({
      projectName,
      projectPath,
      action: 'push',
      status: 'success',
      details: `"${msg}" commit mesajı ile pushlandı (${branch} branch).`,
    })

    if (settings.openBrowserAfterPush) {
      const info = await gitService.getRemoteInfo(projectPath)
      if (info.githubOwner && info.githubRepo) {
        openExternalSafely(`https://github.com/${info.githubOwner}/${gitService.sanitizeRepoName(info.githubRepo)}`)
      }
    }

    return { success: true, committed: commitCreated }
  } catch (err: any) {
    const formatted = gitService.formatGitError(err)
    sendProgress({
      step: 'error',
      message: formatted.message,
      percent: 0,
      rawOutput: formatted.rawStderr,
    })

    storeService.addHistory({
      projectName,
      projectPath,
      action: 'push',
      status: 'failed',
      details: formatted.message,
    })

    return { success: false, error: formatted }
  }
}

/**
 * Pull işlemi. Eşzamanlı Git işlemlerini engeller ve ilerlemeyi canlı aktarır.
 */
async function runPull(event: Electron.IpcMainInvokeEvent, projectPath: string) {
  if (!projectPath || !fs.existsSync(projectPath)) {
    throw new Error('Proje klasörü bulunamadı.')
  }

  if (activePulls.has(projectPath) || activePushes.has(projectPath)) {
    return {
      success: false,
      error: {
        title: 'İşlem Zaten Devam Ediyor',
        message: 'Bu proje için zaten bir Git işlemi (Push/Pull) çalışıyor. Lütfen bekleyin.',
        suggestions: [],
        rawStderr: '',
      },
    }
  }

  return await withRepoLock(projectPath, async () => {
    const task = performPull(event, projectPath)
    activePulls.set(projectPath, task)
    try {
      return await task
    } finally {
      activePulls.delete(projectPath)
    }
  })
}

async function performPull(event: Electron.IpcMainInvokeEvent, projectPath: string) {
  const sender = event.sender
  const sendProgress = (progress: PullStepProgress) => {
    if (!sender.isDestroyed()) {
      sender.send('pull:progress', { projectPath, ...progress })
    }
  }

  const projectName = path.basename(projectPath)
  const settings = storeService.getSettings()
  const token = settings.githubToken

  try {
    sendProgress({
      step: 'validating',
      message: 'Uzak depo ve yerel dal kontrolleri yapılıyor...',
      percent: 15,
    })

    if (!gitService.isGitRepo(projectPath)) {
      throw new Error('Klasör bir Git repository değil.')
    }

    const branch = await gitService.getBranch(projectPath)
    if (!branch) {
      throw new Error(
        'Proje şu anda Detached HEAD (bağımsız commit) durumunda. Uzak dalın üzerine yanlışlıkla yazılmasını önlemek için önce bir dala (branch) geçiş yapın.'
      )
    }

    const remoteInfo = await gitService.getRemoteInfo(projectPath)
    if (!remoteInfo.hasRemote) {
      throw new Error(
        'Bu projede GitHub bağlantısı (remote) yok. Önce "Bağla" veya "GITHUB REPOSITORY OLUŞTUR" butonunu kullanın.'
      )
    }

    const repairedUrl = await repairMalformedOriginUrl(projectPath, remoteInfo, projectName)
    if (repairedUrl) {
      sendProgress({
        step: 'git_fetch',
        message: 'Hatalı remote URL düzeltiliyor...',
        percent: 25,
      })
    }

    if (!currentUser && token) {
      try {
        currentUser = await githubService.verifyToken(token)
      } catch {
        // yok sayılabilir
      }
    }

    sendProgress({
      step: 'git_fetch',
      message: "GitHub'dan son commitler alınıyor...",
      percent: 35,
    })

    const result = await gitService.pull(
      projectPath,
      'origin',
      branch,
      token,
      currentUser?.login,
      (streamMsg, streamPct) => {
        sendProgress({
          step: 'git_pull',
          message: streamMsg,
          percent: streamPct ?? 75,
        })
      }
    )

    sendProgress({
      step: 'completed',
      message: result.message || 'Başarıyla çekildi! Yerel repository güncel.',
      percent: 100,
    })

    storeService.addHistory({
      projectName,
      projectPath,
      action: 'pull',
      status: 'success',
      details: `${result.message} (${branch} branch)`,
    })

    return { success: true, message: result.message, rawOutput: result.rawOutput }
  } catch (err: any) {
    const formatted = gitService.formatGitError(err)
    sendProgress({
      step: 'error',
      message: formatted.message,
      percent: 0,
      rawOutput: formatted.rawStderr,
    })

    storeService.addHistory({
      projectName,
      projectPath,
      action: 'pull',
      status: 'failed',
      details: formatted.message,
    })

    return { success: false, error: formatted }
  }
}

/**
 * Clone / İndir işlemi. Uzak depoyu bilgisayara indirir ve projeyi otomatik tarar.
 */
async function runClone(
  event: Electron.IpcMainInvokeEvent,
  cloneUrl: string,
  targetDirectory: string
) {
  if (!cloneUrl || !targetDirectory) {
    throw new Error('Clone URL ve hedef klasör belirtilmelidir.')
  }

  if (activeClones.has(targetDirectory)) {
    return {
      success: false,
      error: {
        title: 'İşlem Zaten Devam Ediyor',
        message: 'Bu klasör için zaten bir indirme işlemi devam ediyor. Lütfen bekleyin.',
        suggestions: [],
        rawStderr: '',
      },
    }
  }

  const task = performClone(event, cloneUrl, targetDirectory)
  activeClones.set(targetDirectory, task)
  try {
    return await task
  } finally {
    activeClones.delete(targetDirectory)
  }
}

async function performClone(
  event: Electron.IpcMainInvokeEvent,
  cloneUrl: string,
  targetDirectory: string
) {
  const sender = event.sender
  const sendProgress = (progress: CloneStepProgress) => {
    if (!sender.isDestroyed()) {
      sender.send('clone:progress', { targetDirectory, ...progress })
    }
  }

  const projectName = path.basename(targetDirectory)
  const settings = storeService.getSettings()
  const token = settings.githubToken

  try {
    sendProgress({
      step: 'validating',
      message: 'Klasör ve bağlantı kontrolleri yapılıyor...',
      percent: 10,
    })

    if (!currentUser && token) {
      try {
        currentUser = await githubService.verifyToken(token)
      } catch {
        // ignore
      }
    }

    const cloneRes = await gitService.cloneRepo(
      cloneUrl,
      targetDirectory,
      token,
      currentUser?.login,
      (streamMsg, streamPct) => {
        sendProgress({
          step: 'git_clone',
          message: streamMsg,
          percent: streamPct ?? 50,
        })
      }
    )

    sendProgress({
      step: 'completed',
      message: 'Depo başarıyla indirildi ve yerel proje listesine eklendi!',
      percent: 100,
    })

    storeService.addHistory({
      projectName,
      projectPath: targetDirectory,
      action: 'clone',
      status: 'success',
      details: `"${cloneUrl}" deposu "${targetDirectory}" klasörüne indirildi.`,
    })

    // İndirilen projeyi hemen tara ve proje nesnesiyle birlikte dön
    const project = await projectScanner.scanSingleProject(
      targetDirectory,
      currentUser,
      token,
      { refreshRemote: true }
    )

    return { success: true, project, message: cloneRes.message }
  } catch (err: any) {
    const formatted = gitService.formatGitError(err)
    sendProgress({
      step: 'error',
      message: formatted.message,
      percent: 0,
      rawOutput: formatted.rawStderr,
    })

    storeService.addHistory({
      projectName,
      projectPath: targetDirectory,
      action: 'clone',
      status: 'failed',
      details: formatted.message,
    })

    return { success: false, error: formatted }
  }
}

async function runInitAndCreateRepo(
  event: Electron.IpcMainInvokeEvent,
  options: {
    projectPath: string
    repoName: string
    description: string
    isPrivate: boolean
    createGitIgnore: boolean
    techStack: TechStack
    connectIfExists?: boolean
  }
) {
  const { projectPath, repoName, description, isPrivate, createGitIgnore, techStack, connectIfExists } = options

  if (!projectPath || !fs.existsSync(projectPath)) {
    throw new Error('Proje klasörü bulunamadı.')
  }

  const cleanRepoName = gitService.sanitizeRepoName(repoName)
  const sender = event.sender
  const sendProgress = (progress: PushStepProgress) => {
    if (!sender.isDestroyed()) {
      sender.send('push:progress', { projectPath, ...progress })
    }
  }

  const token = storeService.getSettings().githubToken
  if (!token) {
    throw new Error('GitHub hesabınız bağlı değil. Lütfen önce Ayarlar\'dan GitHub Token girin.')
  }

  if (!currentUser) {
    try {
      currentUser = await githubService.verifyToken(token)
    } catch (err: any) {
      console.error('Token doğrulanamadı:', err)
      throw new Error('GitHub tokenınız doğrulanamadı. Ayarlar\'dan tekrar bağlanın.')
    }
  }

  const userLogin = currentUser!.login

  try {
    sendProgress({
      step: 'validating',
      message: 'Yerel dosyalar ve güvenlik kontrolleri yapılıyor...',
      percent: 15,
    })

    // 1) Yerel depo ve .gitignore hazırlığı
    if (!gitService.isGitRepo(projectPath)) {
      await gitService.initRepo(projectPath)
    }
    // SADECE commit yokken branch'i main yap (kullanıcının develop/master dalı korunur)
    await gitService.ensureMainBranch(projectPath)

    if (createGitIgnore && !gitService.hasGitIgnore(projectPath)) {
      gitService.writeGitIgnore(projectPath, gitService.getGitIgnoreTemplate(techStack || 'General'), true)
    }

    // 2) 100 MB üzeri dosya kontrolü - GitHub'da boş repo açılmadan ÖNCE yakala!
    const oversized = await gitService.checkOversizedFiles(projectPath)
    if (oversized.length > 0) {
      const fileList = oversized
        .slice(0, 3)
        .map((f) => `• ${f.path} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`)
        .join('\n')
      const moreCount = oversized.length > 3 ? `\n... ve ${oversized.length - 3} dosya daha` : ''
      throw new Error(
        `GitHub 100 MB üzeri dosyaları kabul etmez. Projenizde ${oversized.length} adet çok büyük dosya tespit edildi:\n${fileList}${moreCount}\n\nLütfen bu dosyaları .gitignore dosyasına ekleyin veya Git LFS kullanın.`
      )
    }

    sendProgress({
      step: 'validating',
      message: 'GitHub repository durumu kontrol ediliyor...',
      percent: 25,
    })

    let cloneUrl = ''
    let repoHtmlUrl = ''

    const existingCheck = await githubService.checkRepoExists(userLogin, cleanRepoName, token)

    if (existingCheck.exists === true) {
      if (!connectIfExists) {
        throw new Error(`ALREADY_EXISTS:${userLogin}/${cleanRepoName}`)
      }
      cloneUrl = existingCheck.cloneUrl || `https://github.com/${userLogin}/${cleanRepoName}.git`
      repoHtmlUrl = existingCheck.htmlUrl || `https://github.com/${userLogin}/${cleanRepoName}`
    } else {
      try {
        const createdRepo = await githubService.createRepository(token, {
          name: cleanRepoName,
          description,
          private: isPrivate,
        })
        cloneUrl = createdRepo.cloneUrl || `https://github.com/${userLogin}/${cleanRepoName}.git`
        repoHtmlUrl = createdRepo.htmlUrl || `https://github.com/${userLogin}/${cleanRepoName}`
      } catch (createErr: any) {
        const errMsg = createErr.message || ''
        if (errMsg.startsWith('REPO_EXISTS')) {
          if (!connectIfExists) {
            throw new Error(`ALREADY_EXISTS:${userLogin}/${cleanRepoName}`)
          }
          cloneUrl = `https://github.com/${userLogin}/${cleanRepoName}.git`
          repoHtmlUrl = `https://github.com/${userLogin}/${cleanRepoName}`
        } else {
          throw createErr
        }
      }
    }

    // Yerel depoyu remote ile bağla
    sendProgress({
      step: 'git_add',
      message: 'Yerel Git deposu yapılandırılıyor...',
      percent: 45,
    })

    // Boş klasörde en az bir dosya olsun
    const hasCommits = await gitService.hasAnyCommits(projectPath)
    const currentStatus = await gitService.getStatus(projectPath)
    if (!hasCommits && currentStatus.length === 0) {
      const readmePath = path.join(projectPath, 'README.md')
      if (!fs.existsSync(readmePath)) {
        fs.writeFileSync(
          readmePath,
          `# ${cleanRepoName}\n\n${description || 'Created with GitHub Push Manager'}\n`,
          'utf8'
        )
      }
    }

    await gitService.addRemote(projectPath, 'origin', cloneUrl)

    sendProgress({
      step: 'git_commit',
      message: 'İlk commit oluşturuluyor...',
      percent: 65,
    })

    await gitService.exec(['add', '.'], projectPath)

    const authorFlags = await gitService.ensureAuthorConfig(projectPath, {
      name: currentUser!.name || currentUser!.login,
      email:
        currentUser!.email || `${currentUser!.login}@users.noreply.github.com`,
    })

    try {
      await gitService.exec([...authorFlags, 'commit', '-m', 'Initial commit'], projectPath)
    } catch {
      const hasCommitsAfter = await gitService.hasAnyCommits(projectPath)
      if (!hasCommitsAfter) {
        await gitService.exec([...authorFlags, 'commit', '--allow-empty', '-m', 'Initial commit'], projectPath)
      }
    }

    sendProgress({
      step: 'git_push',
      message: "GitHub'a ilk push yapılıyor...",
      percent: 80,
    })

    const branch = await gitService.getBranch(projectPath)
    if (!branch) {
      throw new Error(
        'Proje şu anda Detached HEAD (bağımsız commit) durumunda. Uzak dalın üzerine yanlışlıkla yazılmasını önlemek için önce bir dala (branch) geçiş yapın.'
      )
    }
    await gitService.push(
      projectPath,
      'origin',
      branch,
      token,
      userLogin,
      (streamMsg, streamPct) => {
        sendProgress({
          step: 'git_push',
          message: streamMsg,
          percent: streamPct ?? 80,
        })
      }
    )

    sendProgress({
      step: 'completed',
      message: 'Repository oluşturuldu ve ilk push başarıyla tamamlandı!',
      percent: 100,
    })

    storeService.addHistory({
      projectName: cleanRepoName,
      projectPath,
      action: 'create_repo',
      status: 'success',
      details: `GitHub'da ${isPrivate ? 'Private' : 'Public'} repository senkronize edildi (${repoHtmlUrl})`,
    })

    githubService.clearRepoCache()
    return { success: true, repoUrl: repoHtmlUrl }
  } catch (err: any) {
    const isAlreadyExists = String(err.message || '').startsWith('ALREADY_EXISTS:')
    const formatted = gitService.formatGitError(err)

    sendProgress({
      step: 'error',
      message: isAlreadyExists ? err.message : formatted.message,
      percent: 0,
      rawOutput: formatted.rawStderr,
    })

    storeService.addHistory({
      projectName: cleanRepoName,
      projectPath,
      action: 'create_repo',
      status: 'failed',
      details: formatted.message,
    })

    return {
      success: false,
      error: formatted,
      rawMessage: err.message,
    }
  }
}

async function runConnectRemote(
  event: Electron.IpcMainInvokeEvent,
  projectPath: string,
  remoteUrl: string,
  pushAfterConnect: boolean = true
) {
  if (!projectPath || !fs.existsSync(projectPath)) {
    throw new Error('Proje klasörü bulunamadı.')
  }

  const sender = event.sender
  const projectName = path.basename(projectPath)
  const sendProgress = (progress: PushStepProgress) => {
    if (!sender.isDestroyed()) {
      sender.send('push:progress', { projectPath, ...progress })
    }
  }

  const cleanUrl = String(remoteUrl || '').trim()
  if (!cleanUrl) {
    throw new Error('Remote URL boş olamaz.')
  }
  if (!/^(https:\/\/|git@|ssh:\/\/|git:\/\/)/i.test(cleanUrl)) {
    throw new Error(
      'Geçersiz remote URL. Beklenen format: https://github.com/kullanici/proje.git veya git@github.com:kullanici/proje.git'
    )
  }

  try {
    if (!gitService.isGitRepo(projectPath)) {
      await gitService.initRepo(projectPath)
    }
    await gitService.addRemote(projectPath, 'origin', cleanUrl)
    await gitService.ensureMainBranch(projectPath)

    if (pushAfterConnect) {
      const token = storeService.getSettings().githubToken
      if (!currentUser && token) {
        try {
          currentUser = await githubService.verifyToken(token)
        } catch {
          // ignore
        }
      }

      sendProgress({
        step: 'validating',
        message: 'Remote bağlandı, yerel değişiklikler hazırlanıyor...',
        percent: 25,
      })

      const oversized = await gitService.checkOversizedFiles(projectPath)
      if (oversized.length > 0) {
        const fileList = oversized
          .slice(0, 3)
          .map((f) => `• ${f.path} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`)
          .join('\n')
        const moreCount = oversized.length > 3 ? `\n... ve ${oversized.length - 3} dosya daha` : ''
        throw new Error(
          `GitHub 100 MB üzeri dosyaları kabul etmez. Projenizde ${oversized.length} adet çok büyük dosya tespit edildi:\n${fileList}${moreCount}\n\nLütfen bu dosyaları .gitignore dosyasına ekleyin veya Git LFS kullanın.`
        )
      }

      await gitService.exec(['add', '.'], projectPath)
      const authorFlags = await gitService.ensureAuthorConfig(projectPath, {
        name: currentUser?.name || currentUser?.login,
        email: currentUser?.email || (currentUser ? `${currentUser.login}@users.noreply.github.com` : undefined),
      })

      const message = `Initial commit for ${projectName}`
      try {
        await gitService.exec([...authorFlags, 'commit', '-m', message], projectPath)
      } catch {
        const hasCommits = await gitService.hasAnyCommits(projectPath)
        if (!hasCommits) {
          await gitService.exec([...authorFlags, 'commit', '--allow-empty', '-m', 'Initial commit'], projectPath)
        }
      }

      sendProgress({
        step: 'git_push',
        message: "GitHub'a gönderiliyor...",
        percent: 75,
      })

      const branch = await gitService.getBranch(projectPath)
      if (!branch) {
        throw new Error(
          'Proje şu anda Detached HEAD (bağımsız commit) durumunda. Uzak dalın üzerine yanlışlıkla yazılmasını önlemek için önce bir dala (branch) geçiş yapın.'
        )
      }
      await gitService.push(
        projectPath,
        'origin',
        branch,
        token,
        currentUser?.login,
        (streamMsg, streamPct) => {
          sendProgress({
            step: 'git_push',
            message: streamMsg,
            percent: streamPct ?? 75,
          })
        }
      )

      sendProgress({
        step: 'completed',
        message: 'Bağlandı ve başarıyla pushlandı!',
        percent: 100,
      })
    }

    storeService.addHistory({
      projectName,
      projectPath,
      action: 'connect_remote',
      status: 'success',
      details: `Remote bağlantısı güncellendi: ${cleanUrl}${pushAfterConnect ? ' ve pushlandı' : ''}`,
    })

    githubService.clearRepoCache()
    return { success: true, error: null }
  } catch (err: any) {
    const formatted = gitService.formatGitError(err)
    sendProgress({
      step: 'error',
      message: formatted.message,
      percent: 0,
      rawOutput: formatted.rawStderr,
    })
    storeService.addHistory({
      projectName,
      projectPath,
      action: 'connect_remote',
      status: 'failed',
      details: formatted.message,
    })
    return { success: false, error: formatted }
  }
}
