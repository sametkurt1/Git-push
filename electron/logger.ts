import { app } from 'electron'
import fs from 'fs'
import path from 'path'

const MAX_LOG_SIZE = 1024 * 1024 // 1 MB

export class Logger {
  private logPath: string = ''
  private logDir: string = ''
  private initialized = false
  private marks = new Map<string, number>()
  private startTime = Date.now()

  constructor() {
    this.marks.set('app_start', this.startTime)
  }

  public init(): void {
    if (this.initialized) return
    try {
      const userData = app.getPath('userData')
      this.logDir = path.join(userData, 'logs')
      if (!fs.existsSync(this.logDir)) {
        fs.mkdirSync(this.logDir, { recursive: true })
      }
      this.logPath = path.join(this.logDir, 'main.log')
      this.initialized = true
      this.write('INFO', 'Logger initialized. App starting...')
    } catch (e) {
      console.error('Failed to initialize logger:', e)
    }
  }

  public mark(label: string): void {
    const now = Date.now()
    const diff = now - this.startTime
    this.marks.set(label, diff)
    this.write('PERF', `[Timing] ${label}: +${diff}ms`)
  }

  public sanitize(text: string): string {
    if (!text) return ''
    return String(text)
      .replace(/https?:\/\/[^\s/@]+@github\.com/gi, 'https://***@github.com')
      .replace(/x-access-token:[^@\s"']+@/g, 'x-access-token:***@')
      .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, (m) => `${m.slice(0, 4)}***`)
      .replace(/github_pat_[A-Za-z0-9_]{10,}/g, (m) => `${m.slice(0, 11)}***`)
      .replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, 'AUTHORIZATION: basic ***')
      .replace(/Bearer\s+[A-Za-z0-9_.-]+/gi, 'Bearer ***')
  }

  public write(level: string, message: string): void {
    const timestamp = new Date().toISOString()
    const cleanMessage = this.sanitize(message)
    const line = `[${timestamp}] [${level}] ${cleanMessage}\n`

    if (!this.initialized || !this.logPath) {
      return
    }

    try {
      if (fs.existsSync(this.logPath)) {
        const stat = fs.statSync(this.logPath)
        if (stat.size >= MAX_LOG_SIZE) {
          const backup = `${this.logPath}.old`
          if (fs.existsSync(backup)) {
            fs.unlinkSync(backup)
          }
          fs.renameSync(this.logPath, backup)
        }
      }
      fs.appendFileSync(this.logPath, line, 'utf8')
    } catch {
      // ignore logging errors
    }
  }

  public info(...args: any[]): void {
    const msg = args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
    this.write('INFO', msg)
  }

  public warn(...args: any[]): void {
    const msg = args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
    this.write('WARN', msg)
  }

  public error(...args: any[]): void {
    const msg = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
    this.write('ERROR', msg)
  }
}

export const logger = new Logger()
