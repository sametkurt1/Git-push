import { CreateReleaseOptions, GitHubRelease, GitHubUser, RemoteGitHubRepo } from '../shared/types'

/**
 * GitHub Device Flow için OAuth App Client ID.
 * GitHub, uygulama başına benzersiz bir Client ID üretir; kayıtlı olmayan bir ID
 * device/code uç noktasında 404 döndürür. Kullanıcı Settings > GitHub > OAuth Client ID
 * ile kendi ID'sini girebilir. Boş bırakılırsa tarayıcı girişi (device flow) devre dışı kalır.
 */
const DEFAULT_CLIENT_ID = ''

const API_VERSION = '2022-11-28'

/** İstek zaman aşımı. Testlerde GPM_API_TIMEOUT_MS ile kısaltılabilir. */
const REQUEST_TIMEOUT_MS = Number(process.env.GPM_API_TIMEOUT_MS) > 0
  ? Number(process.env.GPM_API_TIMEOUT_MS)
  : 20000

export interface DeviceCodeResponse {
  device_code: string
  user_code: string
  verification_uri: string
  expires_in: number
  interval: number
}

export interface RepoCheckResult {
  /** null = belirlenemedi (ağ hatası / rate limit). undefined değil, çünkü "yok" ile "bilinmiyor" farklı. */
  exists: boolean | null
  htmlUrl?: string
  cloneUrl?: string
  isPrivate?: boolean
  error?: string
  rateLimited?: boolean
  /** Repo GitHub'da var ama henüz hiç commit pushlanmamış (size: 0) */
  isEmpty?: boolean
}

export class GitHubService {
  private apiBase = 'https://api.github.com'
  private clientId: string = DEFAULT_CLIENT_ID

  constructor(clientId?: string) {
    if (clientId && clientId.trim()) {
      this.clientId = clientId.trim()
    }
  }

  public setClientId(clientId?: string) {
    this.clientId = clientId?.trim() || ''
  }

  public hasClientId(): boolean {
    return this.clientId.length > 0
  }

  private buildHeaders(token?: string, extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': 'GitHub-Push-Manager-Desktop',
      ...extra,
    }
    if (token && token.trim()) {
      headers['Authorization'] = `Bearer ${token.trim()}`
    }
    return headers
  }

  /**
   * Zaman aşımlı fetch - takılı istekler tüm taramayı kilitlemesin.
   */
  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      return await fetch(url, { ...init, signal: controller.signal })
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error('GitHub isteği zaman aşımına uğradı. İnternet bağlantınızı kontrol edin.')
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  private static describeNetworkError(err: any): string {
    const msg = String(err?.message || err)
    if (msg.includes('fetch failed') || msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND')) {
      return 'GitHub\'a ulaşılamıyor. İnternet bağlantınızı kontrol edin.'
    }
    return msg
  }

  /**
   * Verify token and fetch user details
   */
  public async verifyToken(token: string): Promise<GitHubUser> {
    if (!token || !token.trim()) {
      throw new Error('GitHub token boş olamaz.')
    }

    let res: Response
    try {
      res = await this.request(`${this.apiBase}/user`, {
        headers: this.buildHeaders(token.trim()),
      })
    } catch (err: any) {
      throw new Error(GitHubService.describeNetworkError(err))
    }

    if (!res.ok) {
      if (res.status === 401) {
        throw new Error('Geçersiz GitHub token veya yetkilendirme süresi dolmuş.')
      }
      if (res.status === 403) {
        const remaining = res.headers.get('x-ratelimit-remaining')
        if (remaining === '0') {
          const reset = Number(res.headers.get('x-ratelimit-reset') || 0) * 1000
          const minutes = reset ? Math.max(1, Math.ceil((reset - Date.now()) / 60000)) : 60
          throw new Error(`GitHub API istek limiti aşıldı. Yaklaşık ${minutes} dakika sonra tekrar deneyin.`)
        }
        throw new Error('GitHub yetkisiz erişim döndü (403). Token\'ınızın izinlerini kontrol edin.')
      }
      throw new Error(`GitHub API hatası: ${res.status} ${res.statusText}`)
    }

    const data: any = await res.json()
    return {
      login: data.login,
      name: data.name || data.login,
      email: data.email || undefined,
      avatarUrl: data.avatar_url,
      htmlUrl: data.html_url,
      publicRepos: data.public_repos || 0,
      totalPrivateRepos: data.total_private_repos || 0,
    }
  }

  /**
   * Giriş yapmış kullanıcının tüm GitHub depolarını listeler
   */
  public async listUserRepositories(token: string): Promise<RemoteGitHubRepo[]> {
    if (!token || !token.trim()) {
      return []
    }

    const url = `${this.apiBase}/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator`
    let res: Response
    try {
      res = await this.request(url, {
        headers: this.buildHeaders(token.trim()),
      })
    } catch (err: any) {
      throw new Error(GitHubService.describeNetworkError(err))
    }

    if (!res.ok) {
      if (res.status === 401) {
        throw new Error('GitHub token geçersiz veya süresi dolmuş.')
      }
      if (res.status === 403 || res.status === 429) {
        throw new Error('GitHub API istek limiti aşıldı. Depolar alınamadı.')
      }
      throw new Error(`Depolar alınamadı (${res.status}): ${res.statusText}`)
    }

    const data: any[] = await res.json()
    return data.map((r: any) => ({
      id: r.id,
      name: r.name,
      fullName: r.full_name,
      owner: r.owner?.login || '',
      avatarUrl: r.owner?.avatar_url || '',
      description: r.description || null,
      htmlUrl: r.html_url,
      cloneUrl: r.clone_url,
      sshUrl: r.ssh_url,
      isPrivate: !!r.private,
      isFork: !!r.fork,
      language: r.language || null,
      stars: r.stargazers_count || 0,
      updatedAt: r.updated_at,
      pushedAt: r.pushed_at,
      defaultBranch: r.default_branch || 'main',
      size: r.size || 0,
    }))
  }

  /**
   * Sanitize repo name to valid GitHub format (delegates to the canonical implementation)
   */
  public sanitizeName(name: string): string {
    if (!name) return 'project'
    const raw = String(name)
    let decoded = raw
    try {
      decoded = decodeURIComponent(raw.trim())
    } catch {
      decoded = raw.trim()
    }
    return (
      decoded
        .replace(/\s+/g, '-')
        .replace(/[^a-zA-Z0-9._-]/g, '')
        .replace(/-{2,}/g, '-')
        .replace(/^[._-]+|[._-]+$/g, '')
        .slice(0, 100)
        .replace(/[._-]+$/g, '') || 'project'
    )
  }

  /**
   * Check if a repository exists on GitHub.
   * exists=null dönerse durum BİLİNEMEDİR (ağ hatası / rate limit) - "yok" demek değildir.
   */
  public async checkRepoExists(
    owner: string,
    repo: string,
    token?: string
  ): Promise<RepoCheckResult> {
    const cleanOwner = String(owner || '').trim()
    const cleanRepo = this.sanitizeName(repo)

    if (!cleanOwner || !cleanRepo) {
      return { exists: false }
    }

    try {
      const res = await this.request(`${this.apiBase}/repos/${cleanOwner}/${cleanRepo}`, {
        headers: this.buildHeaders(token),
      })

      if (res.status === 200) {
        const data: any = await res.json()
        return {
          exists: true,
          htmlUrl: data.html_url,
          cloneUrl: data.clone_url,
          isPrivate: data.private,
          isEmpty: data.size === 0,
        }
      }

      if (res.status === 404) {
        return { exists: false }
      }

      if (res.status === 403 || res.status === 429) {
        const remaining = res.headers.get('x-ratelimit-remaining')
        return {
          exists: null,
          rateLimited: remaining === '0',
          error: 'GitHub API istek limiti aşıldı - deponun durumu doğrulanamadı.',
        }
      }

      if (res.status === 401) {
        return { exists: null, error: 'GitHub token geçersiz veya süresi dolmuş.' }
      }

      return { exists: null, error: `GitHub durum kodu: ${res.status}` }
    } catch (err: any) {
      return { exists: null, error: GitHubService.describeNetworkError(err) }
    }
  }

  /**
   * Create a new repository for authenticated user
   */
  public async createRepository(
    token: string,
    options: { name: string; description?: string; private: boolean }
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

    const cleanName = this.sanitizeName(options.name)
    if (!cleanName) {
      throw new Error('Geçerli bir repository adı girin.')
    }

    let res: Response
    try {
      res = await this.request(`${this.apiBase}/user/repos`, {
        method: 'POST',
        headers: this.buildHeaders(token.trim(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          name: cleanName,
          description: options.description?.trim() || '',
          private: options.private,
          auto_init: false,
          has_issues: true,
          has_wiki: false,
        }),
      })
    } catch (err: any) {
      throw new Error(GitHubService.describeNetworkError(err))
    }

    if (!res.ok) {
      const errorJson: any = await res.json().catch(() => ({}))
      if (res.status === 422) {
        const message = errorJson.errors?.[0]?.message || errorJson.message || 'Bu isimde repository zaten mevcut.'
        throw new Error(`REPO_EXISTS: ${message}`)
      }
      if (res.status === 401) {
        throw new Error('GitHub token geçersiz veya süresi dolmuş.')
      }
      if (res.status === 403) {
        throw new Error('GitHub erişimi reddetti (403). Token izinlerini kontrol edin.')
      }
      throw new Error(
        `GitHub repository oluşturma hatası (${res.status}): ${errorJson.message || res.statusText}`
      )
    }

    const data: any = await res.json()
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
  public async requestDeviceCode(clientId?: string): Promise<DeviceCodeResponse> {
    const id = (clientId ?? this.clientId).trim()
    if (!id) {
      throw new Error(
        'Tarayıcıyla oturum açma (Device Flow) için kayıtlı bir OAuth Client ID gerekir. ' +
          'Bilgisayarınızda Git veya GitHub CLI bağlıysa "Bilgisayardaki Hesabı Bağla" seçeneğini kullanabilir ' +
          'veya Ayarlar > Personal Access Token ile bağlanabilirsiniz.'
      )
    }

    let res: Response
    try {
      res = await this.request('https://github.com/login/device/code', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'GitHub-Push-Manager-Desktop',
        },
        body: JSON.stringify({ client_id: id, scope: 'repo read:user' }),
      })
    } catch (err: any) {
      throw new Error(GitHubService.describeNetworkError(err))
    }

    if (!res.ok) {
      if (res.status === 404 || res.status === 400) {
        throw new Error(
          'Geçersiz OAuth Client ID: Girilen Client ID bulunamadı veya bu OAuth App için GitHub üzerinde "Device Flow" seçeneği etkinleştirilmemiş. ' +
            'Bilgisayarınızdaki mevcut Git oturumunu kullanmak için "Bilgisayardaki Hesabı Bağla" butonunu kullanabilir veya Personal Access Token oluşturabilirsiniz.'
        )
      }
      throw new Error(`Device code isteği başarısız (${res.status} ${res.statusText})`)
    }

    const data: any = await res.json()
    return {
      device_code: data.device_code,
      user_code: data.user_code,
      verification_uri: data.verification_uri,
      expires_in: data.expires_in || 900,
      interval: data.interval || 5,
    }
  }

  /**
   * Poll GitHub for token during device flow
   */
  public async pollDeviceToken(
    deviceCode: string,
    clientId?: string
  ): Promise<{ status: 'pending' | 'success' | 'error' | 'expired'; token?: string; error?: string }> {
    const id = (clientId ?? this.clientId).trim()
    if (!id) {
      return { status: 'error', error: 'OAuth Client ID tanımlı değil.' }
    }

    let res: Response
    try {
      res = await this.request('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'GitHub-Push-Manager-Desktop',
        },
        body: JSON.stringify({
          client_id: id,
          device_code: deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
      })
    } catch (err: any) {
      return { status: 'error', error: GitHubService.describeNetworkError(err) }
    }

    if (!res.ok) {
      return { status: 'error', error: `Bağlantı hatası: ${res.status}` }
    }

    const data: any = await res.json()

    if (data.access_token) {
      return { status: 'success', token: data.access_token }
    }
    if (data.error === 'authorization_pending' || data.error === 'slow_down') {
      return { status: 'pending' }
    }
    if (data.error === 'expired_token') {
      return { status: 'expired', error: 'Doğrulama kodunun süresi doldu. Lütfen tekrar deneyin.' }
    }
    if (data.error === 'incorrect_device_code') {
      return { status: 'error', error: 'Geçersiz doğrulama kodu. Lütfen tekrar deneyin.' }
    }

    return { status: 'error', error: data.error_description || data.error || 'Bilinmeyen bir hata oluştu.' }
  }

  /**
   * Create a GitHub Release
   */
  public async createRelease(token: string, options: CreateReleaseOptions): Promise<GitHubRelease> {
    if (!token) {
      throw new Error('GitHub hesabı bağlı değil. Lütfen önce giriş yapın.')
    }

    const tagName = String(options.tagName || '').trim()
    const releaseName = String(options.name || '').trim() || tagName
    const owner = String(options.owner || '').trim()
    const repo = this.sanitizeName(options.repo)

    if (!owner || !repo) {
      throw new Error('Repository bilgisi eksik.')
    }
    if (!tagName) {
      throw new Error('Etiket (tag) adı boş olamaz.')
    }

    const draft = options.releaseType === 'draft'
    const prerelease = options.releaseType === 'prerelease'

    let res: Response
    try {
      res = await this.request(`${this.apiBase}/repos/${owner}/${repo}/releases`, {
        method: 'POST',
        headers: this.buildHeaders(token.trim(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tag_name: tagName,
          target_commitish: options.targetCommitish?.trim() || 'main',
          name: releaseName,
          body: options.body || '',
          draft,
          prerelease,
          generate_release_notes: !!options.generateReleaseNotes,
        }),
      })
    } catch (err: any) {
      throw new Error(GitHubService.describeNetworkError(err))
    }

    if (!res.ok) {
      const err: any = await res.json().catch(() => ({}))
      if (res.status === 422) {
        throw new Error(
          `Release oluşturulamadı: "${tagName}" etiketi zaten var veya geçersiz. ` +
            'Farklı bir etiket adı deneyin.'
        )
      }
      if (res.status === 404) {
        throw new Error('Repository bulunamadı veya erişim izniniz yok.')
      }
      if (res.status === 401) {
        throw new Error('GitHub token geçersiz veya süresi dolmuş.')
      }
      throw new Error(`Release oluşturulamadı (${res.status}): ${err.message || res.statusText}`)
    }

    const data: any = await res.json()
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
  public async listReleases(token: string, owner: string, repo: string): Promise<GitHubRelease[]> {
    const cleanOwner = String(owner || '').trim()
    const cleanRepo = this.sanitizeName(repo)
    if (!cleanOwner || !cleanRepo) return []

    let res: Response
    try {
      res = await this.request(`${this.apiBase}/repos/${cleanOwner}/${cleanRepo}/releases?per_page=20`, {
        headers: this.buildHeaders(token),
      })
    } catch (err: any) {
      throw new Error(GitHubService.describeNetworkError(err))
    }

    if (!res.ok) {
      if (res.status === 404) return []
      if (res.status === 403 || res.status === 429) {
        throw new Error('GitHub API istek limiti aşıldı. Sürüm listesi alınamadı.')
      }
      throw new Error(`Release listesi alınamadı (${res.status}): ${res.statusText}`)
    }

    const list: any[] = await res.json()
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

  /**
   * Repo var mı kontrolü - kısa süreli önbellek ile rate limit'e takılmayı önler
   */
  private repoCache = new Map<string, { at: number; result: RepoCheckResult }>()
  private static readonly CACHE_TTL_MS = 60_000

  public getRepoCache(owner: string, repo: string): RepoCheckResult | undefined {
    const key = `${owner.toLowerCase()}/${this.sanitizeName(repo).toLowerCase()}`
    const cached = this.repoCache.get(key)
    const now = Date.now()
    if (cached && now - cached.at < GitHubService.CACHE_TTL_MS) {
      return cached.result
    }
    return undefined
  }

  public async checkRepoExistsCached(
    owner: string,
    repo: string,
    token?: string
  ): Promise<RepoCheckResult> {
    const key = `${owner.toLowerCase()}/${this.sanitizeName(repo).toLowerCase()}`
    const cached = this.repoCache.get(key)
    const now = Date.now()
    if (cached && now - cached.at < GitHubService.CACHE_TTL_MS) {
      return cached.result
    }

    const result = await this.checkRepoExists(owner, repo, token)
    // Sadece kesin sonuçları önbelleğe al
    if (result.exists !== null) {
      this.repoCache.set(key, { at: now, result })
    }
    return result
  }

  public clearRepoCache(): void {
    this.repoCache.clear()
  }

  /**
   * API çağrılarını sınırlı eşzamanlılıkla çalıştırır.
   * 100+ projenin aynı anda istek atıp GitHub rate limit'ine (403) takılmasını önler.
   */
  private static readonly API_CONCURRENCY = 4

  public async mapWithLimit<T, R>(
    items: T[],
    worker: (item: T, index: number) => Promise<R>
  ): Promise<R[]> {
    const results: R[] = new Array(items.length)
    let cursor = 0

    const runners = Array.from(
      { length: Math.min(GitHubService.API_CONCURRENCY, items.length) },
      async () => {
        while (cursor < items.length) {
          const index = cursor++
          try {
            results[index] = await worker(items[index], index)
          } catch {
            results[index] = undefined as unknown as R
          }
        }
      }
    )

    await Promise.all(runners)
    return results
  }
}
