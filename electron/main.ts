import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron'
import path from 'path'
import { spawn } from 'child_process'
import { GitService } from './gitService'
import { GitHubService } from './githubService'
import { StoreService } from './storeService'
import { ProjectScanner } from './projectScanner'
import { GitHubUser, PushStepProgress, TechStack, CreateReleaseOptions } from './types'

let mainWindow: BrowserWindow | null = null

const storeService = new StoreService()
const gitService = new GitService(storeService.getSettings().gitPath)
const githubService = new GitHubService()
const projectScanner = new ProjectScanner(gitService, githubService)

let currentUser: GitHubUser | null = null

async function initGitHubUser() {
  const token = storeService.getSettings().githubToken
  if (token) {
    try {
      currentUser = await githubService.verifyToken(token)
    } catch (e) {
      console.error('Initial GitHub verify failed:', e)
      currentUser = null
    }
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b0f17',
    title: 'GitHub Push Manager',
    frame: true, // Standard native Windows window with system title bar
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  })

  // In development, load vite dev server or dist in production
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // Open external links in default OS browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

app.whenReady().then(async () => {
  await initGitHubUser()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// ==========================================
// IPC HANDLERS
// ==========================================

// 1. Git Installation Check
ipcMain.handle('git:check-installed', async () => {
  return await gitService.checkInstalled()
})

// 2. Select directory dialog
ipcMain.handle('dialog:select-directory', async () => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Projeler Klasörünü Seçin',
    properties: ['openDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  return result.filePaths[0]
})

// 3. Scan directory
ipcMain.handle('git:scan-directory', async (_, rootDir: string) => {
  const token = storeService.getSettings().githubToken
  return await projectScanner.scanDirectory(rootDir, currentUser, token)
})

// 4. Scan single project
ipcMain.handle('git:scan-single-project', async (_, projectPath: string) => {
  const token = storeService.getSettings().githubToken
  return await projectScanner.scanSingleProject(projectPath, currentUser, token)
})

// 5. Open Terminal in directory
ipcMain.handle('shell:open-terminal', async (_, targetPath: string) => {
  try {
    // Attempt Windows Terminal (wt.exe) first
    const wt = spawn('wt.exe', ['-d', targetPath], { detached: true, stdio: 'ignore' })
    wt.unref()
    wt.on('error', () => {
      // Fallback to PowerShell
      const ps = spawn('powershell.exe', ['-NoExit', '-Command', `Set-Location -LiteralPath '${targetPath.replace(/'/g, "''")}'`], {
        detached: true,
        stdio: 'ignore',
      })
      ps.unref()
    })
    return true
  } catch (err) {
    const ps = spawn('powershell.exe', ['-NoExit', '-Command', `Set-Location -LiteralPath '${targetPath.replace(/'/g, "''")}'`], {
      detached: true,
      stdio: 'ignore',
    })
    ps.unref()
    return true
  }
})

// 6. Open Folder in Explorer
ipcMain.handle('shell:open-folder', async (_, targetPath: string) => {
  return await shell.openPath(targetPath)
})

// 7. Open external URL
ipcMain.handle('shell:open-external', async (_, url: string) => {
  return await shell.openExternal(url)
})

// 8. Add .env to .gitignore
ipcMain.handle('git:add-env-to-gitignore', async (_, projectPath: string) => {
  gitService.addEnvToGitIgnore(projectPath)
  storeService.addHistory({
    projectName: path.basename(projectPath),
    projectPath,
    action: 'env_protected',
    status: 'success',
    details: '.env dosyaları .gitignore içine güvenli şekilde eklendi.',
  })
  return true
})

// 9. Create standard .gitignore
ipcMain.handle('git:create-gitignore', async (_, projectPath: string, techStack: TechStack) => {
  const template = gitService.getGitIgnoreTemplate(techStack)
  gitService.writeGitIgnore(projectPath, template)
  storeService.addHistory({
    projectName: path.basename(projectPath),
    projectPath,
    action: 'gitignore_created',
    status: 'success',
    details: `${techStack} için standart .gitignore oluşturuldu.`,
  })
  return true
})

// 10. Push Project with Real-time Progress
ipcMain.handle('git:push-project', async (event, projectPath: string, commitMessage: string) => {
  const sender = event.sender
  const sendProgress = (progress: PushStepProgress) => {
    sender.send('push:progress', { projectPath, ...progress })
  }

  const projectName = path.basename(projectPath)
  const token = storeService.getSettings().githubToken

  try {
    sendProgress({
      step: 'validating',
      message: 'Değişiklikler ve güvenlik kontrolleri yapılıyor...',
      percent: 15,
    })

    // 1. Check if git repo
    if (!gitService.isGitRepo(projectPath)) {
      throw new Error('Klasör bir Git repository değil.')
    }

    // 2. Stage changes (git add .)
    sendProgress({
      step: 'git_add',
      message: 'Değişiklikler sahneleniyor (git add .)...',
      percent: 40,
    })
    await gitService.exec(['add', '.'], projectPath)

    // 3. Commit
    sendProgress({
      step: 'git_commit',
      message: 'Commit oluşturuluyor...',
      percent: 65,
    })
    const msg = commitMessage?.trim() || `Update ${projectName}`
    try {
      await gitService.exec(['commit', '-m', msg], projectPath)
    } catch (commitErr: any) {
      // If nothing to commit, that's okay, maybe already committed and ahead of remote
      if (!commitErr.message.includes('nothing to commit')) {
        throw commitErr
      }
    }

    // 4. Push
    sendProgress({
      step: 'git_push',
      message: 'GitHub\'a gönderiliyor (git push)...',
      percent: 85,
    })

    const branch = (await gitService.getBranch(projectPath)) || 'main'
    await gitService.push(projectPath, 'origin', branch, token)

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

    // If setting enabled, open browser
    const settings = storeService.getSettings()
    if (settings.openBrowserAfterPush) {
      const remoteInfo = await gitService.getRemoteInfo(projectPath)
      if (remoteInfo.githubOwner && remoteInfo.githubRepo) {
        shell.openExternal(`https://github.com/${remoteInfo.githubOwner}/${remoteInfo.githubRepo}`)
      }
    }

    return { success: true }
  } catch (err: any) {
    const formatted = gitService.formatGitError(err)
    sendProgress({
      step: 'error',
      message: formatted.message,
      percent: 100,
      rawOutput: formatted.rawStderr,
    })

    storeService.addHistory({
      projectName,
      projectPath,
      action: 'push',
      status: 'failed',
      details: formatted.message,
    })

    return {
      success: false,
      error: formatted,
    }
  }
})

// 11. Init and Create Repository on GitHub (Scenario 13 & 15)
ipcMain.handle(
  'git:init-and-create-repo',
  async (
    event,
    options: {
      projectPath: string
      repoName: string
      description: string
      isPrivate: boolean
      createGitIgnore: boolean
      techStack: TechStack
    }
  ) => {
    const { projectPath, repoName, description, isPrivate, createGitIgnore, techStack } = options
    const sender = event.sender
    const sendProgress = (progress: PushStepProgress) => {
      sender.send('push:progress', { projectPath, ...progress })
    }

    const token = storeService.getSettings().githubToken
    if (!token) {
      throw new Error('GitHub hesabınız bağlı değil. Lütfen önce Ayarlar\'dan GitHub Token girin.')
    }

    try {
      sendProgress({
        step: 'validating',
        message: 'GitHub repository oluşturuluyor...',
        percent: 20,
      })

      // 1. Check if repo already exists on GitHub
      if (currentUser) {
        const existCheck = await githubService.checkRepoExists(currentUser.login, repoName, token)
        if (existCheck.exists) {
          throw new Error(`ALREADY_EXISTS:${currentUser.login}/${repoName}`)
        }
      }

      // 2. Create repo on GitHub
      const createdRepo = await githubService.createRepository(token, {
        name: repoName,
        description,
        private: isPrivate,
      })

      // 3. Initialize Git locally if not already git repo
      sendProgress({
        step: 'git_add',
        message: 'Yerel Git deposu hazırlanıyor...',
        percent: 45,
      })

      if (!gitService.isGitRepo(projectPath)) {
        await gitService.initRepo(projectPath)
      }

      // 4. Create .gitignore if requested and missing
      if (createGitIgnore && !gitService.hasGitIgnore(projectPath)) {
        const template = gitService.getGitIgnoreTemplate(techStack)
        gitService.writeGitIgnore(projectPath, template)
      }

      // 5. Add remote origin
      await gitService.addRemote(projectPath, 'origin', createdRepo.cloneUrl)

      // 6. Stage and commit
      sendProgress({
        step: 'git_commit',
        message: 'İlk commit oluşturuluyor...',
        percent: 70,
      })
      await gitService.exec(['add', '.'], projectPath)
      try {
        await gitService.exec(['commit', '-m', 'Initial commit'], projectPath)
      } catch {
        // May already have commits if it was an existing local repo without remote
      }

      // 7. Push to GitHub
      sendProgress({
        step: 'git_push',
        message: 'GitHub\'a ilk push yapılıyor...',
        percent: 85,
      })
      await gitService.exec(['branch', '-M', 'main'], projectPath)
      await gitService.push(projectPath, 'origin', 'main', token)

      sendProgress({
        step: 'completed',
        message: 'Repository oluşturuldu ve ilk push başarıyla tamamlandı!',
        percent: 100,
      })

      storeService.addHistory({
        projectName: repoName,
        projectPath,
        action: 'create_repo',
        status: 'success',
        details: `GitHub'da ${isPrivate ? 'Private' : 'Public'} repository oluşturuldu (${createdRepo.htmlUrl})`,
      })

      return { success: true, repoUrl: createdRepo.htmlUrl }
    } catch (err: any) {
      const formatted = gitService.formatGitError(err)
      sendProgress({
        step: 'error',
        message: err.message.startsWith('ALREADY_EXISTS:') ? err.message : formatted.message,
        percent: 100,
        rawOutput: formatted.rawStderr,
      })

      storeService.addHistory({
        projectName: repoName,
        projectPath,
        action: 'create_repo',
        status: 'failed',
        details: err.message,
      })

      return {
        success: false,
        error: formatted,
        rawMessage: err.message,
      }
    }
  }
)

// 12. Connect Remote to Existing Repo (Scenario 18 & 20)
ipcMain.handle('git:connect-remote', async (_, projectPath: string, remoteUrl: string) => {
  await gitService.addRemote(projectPath, 'origin', remoteUrl)
  storeService.addHistory({
    projectName: path.basename(projectPath),
    projectPath,
    action: 'connect_remote',
    status: 'success',
    details: `Remote bağlantısı güncellendi: ${remoteUrl}`,
  })
  return true
})

// 13. GitHub Auth Token Verification
ipcMain.handle('github:verify-token', async (_, token: string) => {
  try {
    const user = await githubService.verifyToken(token)
    currentUser = user
    storeService.saveSettings({ githubToken: token })
    return { success: true, user }
  } catch (err: any) {
    return { success: false, error: err.message }
  }
})

// 14. GitHub Device Flow: Start
ipcMain.handle('github:start-device-flow', async () => {
  try {
    const result = await githubService.requestDeviceCode()
    return { success: true, ...result }
  } catch (err: any) {
    return { success: false, error: err.message }
  }
})

// 15. GitHub Device Flow: Poll
ipcMain.handle('github:poll-device-flow', async (_, deviceCode: string) => {
  try {
    const pollResult = await githubService.pollDeviceToken(deviceCode)
    if (pollResult.status === 'success' && pollResult.token) {
      const user = await githubService.verifyToken(pollResult.token)
      currentUser = user
      storeService.saveSettings({ githubToken: pollResult.token })
      return { status: 'success', user }
    }
    return pollResult
  } catch (err: any) {
    return { status: 'error', error: err.message }
  }
})

// 16. GitHub Disconnect
ipcMain.handle('github:disconnect', async () => {
  currentUser = null
  storeService.saveSettings({ githubToken: '' })
  return true
})

// 17. GitHub Check Repo Exists
ipcMain.handle('github:check-repo', async (_, owner: string, repo: string) => {
  const token = storeService.getSettings().githubToken
  return await githubService.checkRepoExists(owner, repo, token)
})

// 18. App Settings & History
ipcMain.handle('store:get-settings', async () => {
  return storeService.getSettings()
})

ipcMain.handle('store:save-settings', async (_, newSettings) => {
  if (newSettings.gitPath) {
    gitService.setGitPath(newSettings.gitPath)
  }
  return storeService.saveSettings(newSettings)
})

ipcMain.handle('store:get-history', async () => {
  return storeService.getHistory()
})

ipcMain.handle('store:clear-history', async () => {
  storeService.clearHistory()
  return true
})

// 19. Create GitHub Release
ipcMain.handle('github:create-release', async (_, options: CreateReleaseOptions) => {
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

// 20. List GitHub Releases
ipcMain.handle('github:list-releases', async (_, owner: string, repo: string) => {
  const token = storeService.getSettings().githubToken
  return await githubService.listReleases(token, owner, repo)
})

// 21. Get Git Tags
ipcMain.handle('git:get-tags', async (_, projectPath: string) => {
  return await gitService.getTags(projectPath)
})

// 22. Get Recent Commits
ipcMain.handle('git:get-recent-commits', async (_, projectPath: string, count: number) => {
  return await gitService.getRecentCommits(projectPath, count)
})
