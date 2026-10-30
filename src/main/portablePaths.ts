import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'

export interface StorageStatus {
  isFallback: boolean
  dataDir: string
  legacyAppDataDir: string
  tokenDecryptionFailed: boolean
}

let storageStatus: StorageStatus = {
  isFallback: false,
  dataDir: '',
  legacyAppDataDir: '',
  tokenDecryptionFailed: false,
}

function testWritable(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true })
    }
    const testFile = path.join(dirPath, `.write_test_${process.pid}_${Date.now()}`)
    fs.writeFileSync(testFile, 'ok', 'utf8')
    fs.rmSync(testFile, { force: true })
    return true
  } catch {
    return false
  }
}

/**
 * Main sürecinin EN BAŞINDA (herhangi bir import veya singleInstanceLock öncesi) çağrılır.
 * Chromium, safeStorage, logs ve config dosyalarını data/ altına yönlendirir.
 */
export function setupPortablePaths(): StorageStatus {
  const isPackaged = app.isPackaged
  const appRoot = isPackaged ? path.dirname(process.execPath) : process.cwd()
  const primaryDataDir = isPackaged
    ? path.join(appRoot, 'data')
    : path.join(appRoot, '.dev-data')

  const legacyAppData = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'GitHub Push Manager')
    : path.join(os.homedir(), 'AppData', 'Roaming', 'GitHub Push Manager')

  storageStatus.legacyAppDataDir = legacyAppData

  let chosenDataDir = primaryDataDir
  let isFallback = false

  if (!testWritable(primaryDataDir)) {
    // Read-only location (CD/DVD, write-protected USB, Program Files without admin)
    isFallback = true
    chosenDataDir = legacyAppData
    try {
      if (!fs.existsSync(chosenDataDir)) {
        fs.mkdirSync(chosenDataDir, { recursive: true })
      }
    } catch {}
  } else {
    // Bir kerelik geçiş (One-time migration)
    try {
      const targetConfig = path.join(chosenDataDir, 'config.json')
      const legacyConfig = path.join(legacyAppData, 'config.json')
      if (!fs.existsSync(targetConfig) && fs.existsSync(legacyConfig)) {
        fs.copyFileSync(legacyConfig, targetConfig)
        const legacyHistory = path.join(legacyAppData, 'history.json')
        const targetHistory = path.join(chosenDataDir, 'history.json')
        if (fs.existsSync(legacyHistory)) {
          fs.copyFileSync(legacyHistory, targetHistory)
        }
        console.log('[portablePaths] Bir kerelik migrasyon: config.json ve history.json AppData\'dan kopyalandı.')
      }
    } catch (migErr) {
      console.warn('[portablePaths] Migrasyon uyarısı:', migErr)
    }
  }

  storageStatus.isFallback = isFallback
  storageStatus.dataDir = chosenDataDir

  // Electron yollarını ayarla
  try {
    app.setPath('userData', chosenDataDir)
    app.setPath('sessionData', path.join(chosenDataDir, 'session'))
    app.setPath('crashDumps', path.join(chosenDataDir, 'crashDumps'))
    app.setPath('logs', path.join(chosenDataDir, 'logs'))
  } catch (err) {
    console.error('[portablePaths] app.setPath hatası:', err)
  }

  return storageStatus
}

export function getStorageStatus(): StorageStatus {
  return storageStatus
}

export function markTokenDecryptionFailed(): void {
  storageStatus.tokenDecryptionFailed = true
}

export function isTokenDecryptionFailed(): boolean {
  return storageStatus.tokenDecryptionFailed
}

/**
 * Verilen mutlak yolu, uygulamanın çalıştığı sürücüye göre göreli (%APP_DRIVE%) hale getirir.
 */
export function toPortablePath(targetPath: string): string {
  if (!targetPath) return ''
  try {
    const appDrive = path.parse(process.execPath || process.cwd()).root.toLowerCase()
    const targetDrive = path.parse(targetPath).root.toLowerCase()

    if (appDrive && targetDrive && appDrive === targetDrive) {
      const rel = targetPath.slice(path.parse(targetPath).root.length)
      return `%APP_DRIVE%\\${rel.replace(/^[\\/]+/, '')}`
    }
  } catch {}
  return targetPath
}

/**
 * %APP_DRIVE% ile saklanmış veya sürücü harfi değişmiş yolları mevcut sürücüye çözümler.
 */
export function fromPortablePath(storedPath: string): string {
  if (!storedPath) return ''
  try {
    const appDrive = path.parse(process.execPath || process.cwd()).root // e.g. "C:\" or "D:\"

    if (storedPath.startsWith('%APP_DRIVE%') || storedPath.startsWith('%DRIVE%')) {
      const stripped = storedPath.replace(/^%(APP_)?DRIVE%[\\/]*/, '')
      return path.join(appDrive, stripped)
    }

    // "\Projeler\foo" gibi sürücüsüz mutlak yol
    if (/^[\\/][^\\/]/.test(storedPath)) {
      return path.join(appDrive, storedPath.slice(1))
    }

    // Eski mutlak yol (örn: E:\Projeler) diskte yoksa ve aynı alt yol mevcut sürücüde varsa
    if (/^[A-Za-z]:[\\/]/.test(storedPath) && !fs.existsSync(storedPath)) {
      const stripped = storedPath.slice(3)
      const onCurrentDrive = path.join(appDrive, stripped)
      if (fs.existsSync(onCurrentDrive)) {
        return onCurrentDrive
      }
    }
  } catch {}
  return storedPath
}
