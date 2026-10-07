import { CreateReleaseOptions, GitHubRelease, GitHubUser } from './types'

// Default GitHub Client ID for desktop Device Flow (or users can use Personal Access Token)
const DEFAULT_CLIENT_ID = 'Ov23liO2wYc5xSrqR7Gf' // Configurable or standard GitHub OAuth App

export interface DeviceCodeResponse {
  device_code: string
  user_code: string
  verification_uri: string
  expires_in: number
  interval: number
}

export class GitHubService {
  private apiBase = 'https://api.github.com'

  /**
   * Verify token and fetch user details
   */
  public async verifyToken(token: string): Promise<GitHubUser> {
    if (!token || !token.trim()) {
      throw new Error('GitHub token boş olamaz.')
    }

    const res = await fetch(`${this.apiBase}/user`, {
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'GitHub-Push-Manager-Desktop',
      },
    })

    if (!res.ok) {
      if (res.status === 401) {
        throw new Error('Geçersiz GitHub token veya yetkilendirme süresi dolmuş.')
      }
      if (res.status === 403) {
        throw new Error('GitHub API istek limiti aşıldı veya yetkisiz erişim (403).')
      }
      throw new Error(`GitHub API hatası: ${res.status} ${res.statusText}`)
    }

    const data = await res.json()
    return {
      login: data.login,
      name: data.name || data.login,
      avatarUrl: data.avatar_url,
      htmlUrl: data.html_url,
      publicRepos: data.public_repos || 0,
      totalPrivateRepos: data.total_private_repos || 0,
    }
  }

  /**
   * Check if a repository exists on GitHub
   */
  public async checkRepoExists(
    owner: string,
    repo: string,
    token?: string
  ): Promise<{ exists: boolean; htmlUrl?: string; cloneUrl?: string; isPrivate?: boolean; error?: string }> {
    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'GitHub-Push-Manager-Desktop',
      }
      if (token) {
        headers['Authorization'] = `Bearer ${token.trim()}`
      }

      const res = await fetch(`${this.apiBase}/repos/${owner}/${repo}`, { headers })

      if (res.status === 200) {
        const data = await res.json()
        return {
          exists: true,
          htmlUrl: data.html_url,
          cloneUrl: data.clone_url,
          isPrivate: data.private,
        }
      }

      if (res.status === 404) {
        return { exists: false }
      }

      return { exists: false, error: `Durum kodu: ${res.status}` }
    } catch (err: any) {
      return { exists: false, error: err.message }
    }
  }

  /**
   * Create a new repository for authenticated user
   */
  public async createRepository(
    token: string,
    options: {
      name: string
      description?: string
      private: boolean
    }
  ): Promise<{
    id: number
    name: string
    fullName: string
    htmlUrl: string
    cloneUrl: string
    sshUrl: string
  }> {
    if (!token) {
      throw new Error('GitHub ile bağlantı kurulmamış. Lütfen önce giriş yapın.')
    }

    const res = await fetch(`${this.apiBase}/user/repos`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
        'User-Agent': 'GitHub-Push-Manager-Desktop',
      },
      body: JSON.stringify({
        name: options.name.trim(),
        description: options.description?.trim() || '',
        private: options.private,
        auto_init: false, // Don't auto-create README because we push existing local project
      }),
    })

    if (!res.ok) {
      const errorJson = await res.json().catch(() => ({}))
      if (res.status === 422) {
        const message = errorJson.errors?.[0]?.message || errorJson.message || 'Bu isimde repository zaten mevcut.'
        throw new Error(`Repository oluşturulamadı: ${message}`)
      }
      throw new Error(`GitHub repository oluşturma hatası (${res.status}): ${errorJson.message || res.statusText}`)
    }

    const data = await res.json()
    return {
      id: data.id,
      name: data.name,
      fullName: data.full_name,
      htmlUrl: data.html_url,
      cloneUrl: data.clone_url,
      sshUrl: data.ssh_url,
    }
  }

  /**
   * Start GitHub Device Flow for browser-based authorization
   */
  public async requestDeviceCode(clientId: string = DEFAULT_CLIENT_ID): Promise<DeviceCodeResponse> {
    const res = await fetch('https://github.com/login/device/code', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'GitHub-Push-Manager-Desktop',
      },
      body: JSON.stringify({
        client_id: clientId,
        scope: 'repo user read:user',
      }),
    })

    if (!res.ok) {
      throw new Error(`Device code isteği başarısız (${res.status})`)
    }

    return await res.json()
  }

  /**
   * Poll GitHub for token during device flow
   */
  public async pollDeviceToken(
    deviceCode: string,
    clientId: string = DEFAULT_CLIENT_ID
  ): Promise<{ status: 'pending' | 'success' | 'expired' | 'error'; token?: string; error?: string }> {
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'GitHub-Push-Manager-Desktop',
      },
      body: JSON.stringify({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    })

    if (!res.ok) {
      return { status: 'error', error: `Bağlantı hatası: ${res.status}` }
    }

    const data = await res.json()

    if (data.access_token) {
      return { status: 'success', token: data.access_token }
    }

    if (data.error === 'authorization_pending') {
      return { status: 'pending' }
    }

    if (data.error === 'slow_down') {
      return { status: 'pending' }
    }

    if (data.error === 'expired_token') {
      return { status: 'expired', error: 'Doğrulama kodunun süresi doldu. Lütfen tekrar deneyin.' }
    }

    return { status: 'error', error: data.error_description || data.error }
  }

  /**
   * Create a GitHub Release
   */
  public async createRelease(
    token: string,
    options: CreateReleaseOptions
  ): Promise<GitHubRelease> {
    if (!token) {
      throw new Error('GitHub hesabı bağlı değil. Lütfen önce giriş yapın.')
    }

    const draft = options.releaseType === 'draft'
    const prerelease = options.releaseType === 'prerelease'

    const res = await fetch(`${this.apiBase}/repos/${options.owner}/${options.repo}/releases`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
        'User-Agent': 'GitHub-Push-Manager-Desktop',
      },
      body: JSON.stringify({
        tag_name: options.tagName.trim(),
        target_commitish: options.targetCommitish || 'main',
        name: options.name.trim(),
        body: options.body || '',
        draft,
        prerelease,
        generate_release_notes: !!options.generateReleaseNotes,
      }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(`Release oluşturulamadı (${res.status}): ${err.message || res.statusText}`)
    }

    const data = await res.json()
    return {
      id: data.id,
      tagName: data.tag_name,
      name: data.name,
      body: data.body,
      draft: data.draft,
      prerelease: data.prerelease,
      htmlUrl: data.html_url,
      createdAt: data.created_at,
      publishedAt: data.published_at,
    }
  }

  /**
   * List recent releases for a repository
   */
  public async listReleases(
    token: string,
    owner: string,
    repo: string
  ): Promise<GitHubRelease[]> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'GitHub-Push-Manager-Desktop',
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token.trim()}`
    }

    const res = await fetch(`${this.apiBase}/repos/${owner}/${repo}/releases?per_page=20`, {
      headers,
    })

    if (!res.ok) {
      if (res.status === 404) return []
      throw new Error(`Release listesi alınamadı (${res.status}): ${res.statusText}`)
    }

    const list = await res.json()
    return list.map((item: any) => ({
      id: item.id,
      tagName: item.tag_name,
      name: item.name || item.tag_name,
      body: item.body || '',
      draft: item.draft,
      prerelease: item.prerelease,
      htmlUrl: item.html_url,
      createdAt: item.created_at,
      publishedAt: item.published_at,
    }))
  }
}
