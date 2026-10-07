import { app, safeStorage } from 'electron'
import fs from 'fs'
import path from 'path'
import { ActivityLog, AppSettings } from './types'

export class StoreService {
  private configPath: string
  private historyPath: string
  private settings: AppSettings
  private history: ActivityLog[] = []

  constructor() {
    const userData = app.getPath('userData')
    this.configPath = path.join(userData, 'config.json')
    this.historyPath = path.join(userData, 'history.json')

    this.settings = this.loadSettings()
    this.history = this.loadHistory()
  }

  private getDefaultSettings(): AppSettings {
    return {
      gitPath: 'git',
      githubToken: '',
      lastScannedDir: '',
      savedDirectories: [],
      customProjects: [],
      autoScanOnStartup: true,
      autoCheckIntervalMinutes: 5,
      openBrowserAfterPush: false,
      defaultCommitPrefix: 'Update',
      defaultVisibility: 'private',
    }
  }

  private loadSettings(): AppSettings {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8')
        const data = JSON.parse(raw)
        
        let token = ''
        if (data.encryptedToken && safeStorage.isEncryptionAvailable()) {
          try {
            const buffer = Buffer.from(data.encryptedToken, 'base64')
            token = safeStorage.decryptString(buffer)
          } catch (e) {
            console.error('Failed to decrypt token:', e)
          }
        } else if (data.plainToken) {
          token = data.plainToken
        }

        return {
          ...this.getDefaultSettings(),
          ...data,
          githubToken: token,
        }
      }
    } catch (e) {
      console.error('Error loading settings:', e)
    }
    return this.getDefaultSettings()
  }

  public saveSettings(newSettings: Partial<AppSettings>): AppSettings {
    this.settings = { ...this.settings, ...newSettings }
    
    try {
      const dataToSave: any = { ...this.settings }
      
      // Encrypt token securely using Windows DPAPI via Electron safeStorage
      if (this.settings.githubToken) {
        if (safeStorage.isEncryptionAvailable()) {
          const encryptedBuffer = safeStorage.encryptString(this.settings.githubToken)
          dataToSave.encryptedToken = encryptedBuffer.toString('base64')
          delete dataToSave.githubToken
          delete dataToSave.plainToken
        } else {
          // Fallback if safeStorage not available
          dataToSave.plainToken = this.settings.githubToken
          delete dataToSave.githubToken
        }
      } else {
        delete dataToSave.encryptedToken
        delete dataToSave.plainToken
        delete dataToSave.githubToken
      }

      fs.writeFileSync(this.configPath, JSON.stringify(dataToSave, null, 2), 'utf8')
    } catch (e) {
      console.error('Error saving settings:', e)
    }

    return this.settings
  }

  public getSettings(): AppSettings {
    return { ...this.settings }
  }

  private loadHistory(): ActivityLog[] {
    try {
      if (fs.existsSync(this.historyPath)) {
        const raw = fs.readFileSync(this.historyPath, 'utf8')
        return JSON.parse(raw)
      }
    } catch (e) {
      console.error('Error loading history:', e)
    }
    return []
  }

  public getHistory(): ActivityLog[] {
    return [...this.history]
  }

  public addHistory(log: Omit<ActivityLog, 'id' | 'timestamp'>): ActivityLog {
    const entry: ActivityLog = {
      ...log,
      id: Math.random().toString(36).substring(2, 9),
      timestamp: Date.now(),
    }

    this.history.unshift(entry)
    // Keep last 100 entries
    if (this.history.length > 100) {
      this.history = this.history.slice(0, 100)
    }

    try {
      fs.writeFileSync(this.historyPath, JSON.stringify(this.history, null, 2), 'utf8')
    } catch (e) {
      console.error('Error saving history:', e)
    }

    return entry
  }

  public clearHistory(): void {
    this.history = []
    try {
      fs.writeFileSync(this.historyPath, JSON.stringify([], null, 2), 'utf8')
    } catch (e) {
      console.error('Error clearing history:', e)
    }
  }
}
