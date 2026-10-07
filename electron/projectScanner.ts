import fs from 'fs'
import path from 'path'
import { GitService } from './gitService'
import { GitHubService } from './githubService'
import { Project, GitHubUser } from './types'

export class ProjectScanner {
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
    githubToken?: string
  ): Promise<Project> {
    const name = path.basename(projectPath)
    const isGit = this.gitService.isGitRepo(projectPath)
    const techStack = this.gitService.detectTechStack(projectPath)
    const hasGitIgnore = this.gitService.hasGitIgnore(projectPath)
    const sensitiveFiles = await this.gitService.scanSensitiveFiles(projectPath)

    if (!isGit) {
      // Check if user has repo on GitHub with the same name
      let githubExists: boolean | null = null
      let githubHtmlUrl: string | null = null
      if (currentUser && githubToken) {
        const check = await this.githubService.checkRepoExists(currentUser.login, name, githubToken)
        githubExists = check.exists
        if (check.exists && check.htmlUrl) {
          githubHtmlUrl = check.htmlUrl
        }
      }

      return {
        path: projectPath,
        name,
        isGitRepo: false,
        techStack,
        gitBranch: null,
        remoteUrl: null,
        hasRemote: false,
        githubOwner: currentUser?.login || null,
        githubRepo: name,
        githubExists,
        githubHtmlUrl,
        githubMatchStatus: 'not_git',
        changesCount: 0,
        aheadCount: 0,
        behindCount: 0,
        status: 'not_git',
        changedFiles: [],
        lastCommit: null,
        sensitiveFilesFound: sensitiveFiles,
        hasGitIgnore,
        updatedAt: Date.now(),
      }
    }

    // Is Git Repository
    const branch = await this.gitService.getBranch(projectPath)
    const remoteInfo = await this.gitService.getRemoteInfo(projectPath)
    const changedFiles = await this.gitService.getStatus(projectPath)
    const { ahead, behind } = await this.gitService.getAheadBehind(projectPath)
    const lastCommit = await this.gitService.getLastCommit(projectPath)

    let githubExists: boolean | null = null
    let githubHtmlUrl: string | null = null
    let githubMatchStatus: Project['githubMatchStatus'] = 'unknown'
    let mismatchDetails: Project['mismatchDetails'] = undefined

    if (remoteInfo.hasRemote && remoteInfo.githubOwner && remoteInfo.githubRepo) {
      // Remote points to GitHub
      if (githubToken) {
        const check = await this.githubService.checkRepoExists(
          remoteInfo.githubOwner,
          remoteInfo.githubRepo,
          githubToken
        )
        githubExists = check.exists
        githubHtmlUrl = check.htmlUrl || `https://github.com/${remoteInfo.githubOwner}/${remoteInfo.githubRepo}`

        if (check.exists) {
          githubMatchStatus = 'matched'
        } else {
          githubMatchStatus = 'not_on_github'
        }
      } else {
        githubHtmlUrl = `https://github.com/${remoteInfo.githubOwner}/${remoteInfo.githubRepo}`
        githubMatchStatus = 'matched'
      }

      // Check if remote owner differs from current user and user also has a repo with this name
      if (currentUser && remoteInfo.githubOwner.toLowerCase() !== currentUser.login.toLowerCase()) {
        const userRepoCheck = await this.githubService.checkRepoExists(currentUser.login, name, githubToken)
        if (userRepoCheck.exists) {
          mismatchDetails = {
            localRemote: `${remoteInfo.githubOwner}/${remoteInfo.githubRepo}`,
            suggestedRepo: `${currentUser.login}/${name}`,
          }
          githubMatchStatus = 'different_remote'
        }
      }
    } else if (remoteInfo.hasRemote) {
      // Non-GitHub remote (e.g. Gitlab/Bitbucket or custom)
      githubMatchStatus = 'different_remote'
    } else {
      // No remote configured
      githubMatchStatus = 'no_remote'
      if (currentUser && githubToken) {
        // Check if user has matching repo on GitHub
        const check = await this.githubService.checkRepoExists(currentUser.login, name, githubToken)
        if (check.exists) {
          githubExists = true
          githubHtmlUrl = check.htmlUrl || null
          mismatchDetails = {
            localRemote: 'Yok',
            suggestedRepo: `${currentUser.login}/${name}`,
          }
        }
      }
    }

    // Determine high-level project status
    let status: Project['status'] = 'clean'
    if (!remoteInfo.hasRemote) {
      status = 'no_remote'
    } else if (githubMatchStatus === 'not_on_github') {
      status = 'not_on_github'
    } else if (changedFiles.length > 0 || ahead > 0) {
      status = 'has_changes'
    } else {
      status = 'clean'
    }

    return {
      path: projectPath,
      name,
      isGitRepo: true,
      techStack,
      gitBranch: branch,
      remoteUrl: remoteInfo.remoteUrl,
      hasRemote: remoteInfo.hasRemote,
      githubOwner: remoteInfo.githubOwner,
      githubRepo: remoteInfo.githubRepo,
      githubExists,
      githubHtmlUrl,
      githubMatchStatus,
      mismatchDetails,
      changesCount: changedFiles.length,
      aheadCount: ahead,
      behindCount: behind,
      status,
      changedFiles,
      lastCommit,
      sensitiveFilesFound: sensitiveFiles,
      hasGitIgnore,
      updatedAt: Date.now(),
    }
  }

  /**
   * Scan all immediate child directories inside rootDir
   */
  public async scanDirectory(
    rootDir: string,
    currentUser: GitHubUser | null,
    githubToken?: string
  ): Promise<Project[]> {
    if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
      return []
    }

    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const subDirs: string[] = []

    // If rootDir itself is a git repo, return it directly
    if (this.gitService.isGitRepo(rootDir)) {
      const proj = await this.scanSingleProject(rootDir, currentUser, githubToken)
      return [proj]
    }

    // Otherwise scan immediate child directories
    for (const entry of entries) {
      // Ignore hidden directories like .git, .idea, .vscode, node_modules, etc.
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '$RECYCLE.BIN') {
        continue
      }

      if (entry.isDirectory()) {
        subDirs.push(path.join(rootDir, entry.name))
      }
    }

    // Scan concurrently with reasonable batch size
    const projects: Project[] = []
    const promises = subDirs.map((dir) => this.scanSingleProject(dir, currentUser, githubToken))
    const results = await Promise.allSettled(promises)

    for (const res of results) {
      if (res.status === 'fulfilled') {
        projects.push(res.value)
      }
    }

    // Sort: projects with changes or actions first, then alphabetically
    projects.sort((a, b) => {
      if (a.changesCount > 0 && b.changesCount === 0) return -1
      if (b.changesCount > 0 && a.changesCount === 0) return 1
      return a.name.localeCompare(b.name)
    })

    return projects
  }
}
