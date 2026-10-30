import { app, safeStorage } from 'electron'
import fs from 'fs'
import path from 'path'
import { ActivityLog, AppSettings, Project } from '../shared/types'
import { fromPortablePath, toPortablePath, markTokenDecryptionFailed } from './portablePaths'

const MAX_HISTORY = 200

export class StoreService {
  private configPath: string
  private historyPath: string
  private projectsCachePath: string
  private settings: AppSettings
  private history: ActivityLog[] = []
  private encryptionAvailable = false
  private preservedEncryptedToken?: string

  constructor() {
    const userData = app.getPath('userData')
    this.configPath = path.join(userData, 'config.json')
    this.historyPath = path.join(userData, 'history.json')
    this.projectsCachePath = path.join(userData, 'projects-cache.json')

    // safeStorage, app.whenReady() SONRASINDA kullanılabilir olur.
    // Bu yüzden sınıfı modül yüklenirken değil, whenReady içinde oluşturuyoruz.
    this.encryptionAvailable = false

    this.settings = this.loadSettings()
    this.history = this.loadHistory()
  }

  /**
   * Electron main sürecinde app.whenReady() sonrası çağrılmalıdır.
   * safeStorage'ı başlatır ve şifreli token'ı çözer.
   */
  public initializeEncryption(): void {
    try {
      this.encryptionAvailable = safeStorage.isEncryptionAvailable()
    } catch {
      this.encryptionAvailable = false
    }

    if (this.encryptionAvailable) {
      // Şifreli token yeniden okunur
      this.settings = this.loadSettings()
    }
  }

  private getDefaultSettings(): AppSettings {
    return {
      gitPath: 'git',
      githubToken: '',
      lastScannedDir: '',
      customProjects: [],
      autoScanOnStartup: true,
      autoCheckIntervalMinutes: 5,
      openBrowserAfterPush: false,
      defaultCommitPrefix: 'Update',
      defaultVisibility: 'private',
      oauthClientId: '',
      disableWindowsCredentialManager: true,
    }
  }

  private loadSettings(): AppSettings {
    try {
      if (!fs.existsSync(this.configPath)) return this.getDefaultSettings()

      const raw = fs.readFileSync(this.configPath, 'utf8')
      const data = JSON.parse(raw)

      let token = ''
      if (data.encryptedToken && this.encryptionAvailable) {
        try {
          const buffer = Buffer.from(data.encryptedToken, 'base64')
          token = safeStorage.decryptString(buffer)
        } catch (e) {
          console.error('Token çözülemedi, kullanıcıdan tekrar giriş istenecek:', e)
          token = ''
          this.preservedEncryptedToken = data.encryptedToken
          markTokenDecryptionFailed()
        }
      } else if (data.plainToken) {
        // Geriye dönük uyum: eski sürümlerden kalan düz metin token
        token = data.plainToken
      } else if (data.encryptedToken && !this.encryptionAvailable) {
        this.preservedEncryptedToken = data.encryptedToken
      }

      // encryptedToken / plainToken ASLA ayarlar nesnesine sızmamalı
      const sanitized: Partial<AppSettings> = { ...data }
      delete (sanitized as any).encryptedToken
      delete (sanitized as any).plainToken

      const rawLastScanned = sanitized.lastScannedDir || ''
      const rawCustom = Array.isArray(sanitized.customProjects) ? sanitized.customProjects : []

      return {
        ...this.getDefaultSettings(),
        ...sanitized,
        githubToken: token,
        lastScannedDir: fromPortablePath(rawLastScanned),
        customProjects: rawCustom.map(fromPortablePath),
      }
    } catch (e) {
      console.error('Ayarlar okunamadı:', e)
      return this.getDefaultSettings()
    }
  }

  public saveSettings(newSettings: Partial<AppSettings>): AppSettings {
    this.settings = { ...this.settings, ...newSettings }

    try {
      // Token'ı ASLA düz metin diske yazma
      const dataToSave: Record<string, any> = { ...this.settings }
      delete dataToSave.githubToken

      if (this.settings.githubToken) {
        if (this.encryptionAvailable) {
          const encrypted = safeStorage.encryptString(this.settings.githubToken)
          dataToSave.encryptedToken = encrypted.toString('base64')
          delete dataToSave.plainToken
          this.preservedEncryptedToken = undefined
        } else {
          // Son çare: DPAPI yoksa token saklanmaz (güvenlik > kalıcılık)
          console.warn('safeStorage kullanılamıyor - GitHub tokenı kaydedilmedi.')
          delete dataToSave.encryptedToken
          delete dataToSave.plainToken
          this.settings.githubToken = ''
        }
      } else if (this.preservedEncryptedToken) {
        // Başka bilgisayara taşındığında eski şifreli token korunur
        dataToSave.encryptedToken = this.preservedEncryptedToken
      } else {
        delete dataToSave.encryptedToken
        delete dataToSave.plainToken
      }

      if (dataToSave.lastScannedDir) {
        dataToSave.lastScannedDir = toPortablePath(dataToSave.lastScannedDir)
      }
      if (Array.isArray(dataToSave.customProjects)) {
        dataToSave.customProjects = dataToSave.customProjects.map(toPortablePath)
      }

      this.writeAtomic(this.configPath, JSON.stringify(dataToSave, null, 2))
    } catch (e) {
      console.error('Ayarlar kaydedilemedi:', e)
    }

    return this.getSettings()
  }

  private writeAtomic(filePath: string, contents: string): void {
    try {
      const tmp = `${filePath}.tmp`
      fs.writeFileSync(tmp, contents, 'utf8')
      fs.renameSync(tmp, filePath)
    } catch (e) {
      console.error(`Dosya yazılamadı (${filePath}):`, e)
    }
  }

  public getSettings(): AppSettings {
    // Shallow copy + array kopyaları
    return {
      ...this.settings,
      customProjects: [...this.settings.customProjects],
    }
  }

  private loadHistory(): ActivityLog[] {
    try {
      if (fs.existsSync(this.historyPath)) {
        const raw = fs.readFileSync(this.historyPath, 'utf8')
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed : []
      }
    } catch (e) {
      console.error('Geçmiş okunamadı:', e)
    }
    return []
  }

  public getHistory(): ActivityLog[] {
    return [...this.history]
  }

  public addHistory(log: Omit<ActivityLog, 'id' | 'timestamp'>): ActivityLog {
    const entry: ActivityLog = {
      ...log,
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
      timestamp: Date.now(),
    }

    this.history.unshift(entry)
    if (this.history.length > MAX_HISTORY) {
      this.history = this.history.slice(0, MAX_HISTORY)
    }

    this.writeAtomic(this.historyPath, JSON.stringify(this.history, null, 2))
    return entry
  }

  public clearHistory(): void {
    this.history = []
    this.writeAtomic(this.historyPath, JSON.stringify([], null, 2))
  }

  public getProjectsCache(): Project[] {
    try {
      if (fs.existsSync(this.projectsCachePath)) {
        const raw = fs.readFileSync(this.projectsCachePath, 'utf8')
        const data = JSON.parse(raw)
        if (data && data.schemaVersion === 1 && Array.isArray(data.projects)) {
          return data.projects.map((p: Project) => ({
            ...p,
            path: fromPortablePath(p.path),
          }))
        }
      }
    } catch (e) {
      console.warn('Projeler önbelleği okunamadı:', e)
    }
    return []
  }

  public saveProjectsCache(projects: Project[]): boolean {
    try {
      if (!Array.isArray(projects)) return false
      const sanitized = projects.map((p) => ({
        ...p,
        path: toPortablePath(p.path),
        changedFiles: Array.isArray(p.changedFiles) ? p.changedFiles.slice(0, 100) : [],
        error: undefined,
      }))
      const payload = {
        schemaVersion: 1,
        savedAt: Date.now(),
        projects: sanitized,
      }
      this.writeAtomic(this.projectsCachePath, JSON.stringify(payload, null, 2))
      return true
    } catch (e) {
      console.warn('Projeler önbelleği kaydedilemedi:', e)
      return false
    }
  }
}
