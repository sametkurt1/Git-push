/**
 * GitHub API katmanı testi: fetch yerine sahte yanıtlar verilir,
 * böylece rate-limit / 404 / 403 ayrımının doğru yapılıp yapılmadığı
 * ve "bilinmiyor" durumunun "yok" gibi gösterilmediği doğrulanır.
 *
 * Gerçek ağ kullanılmaz; testler deterministik ve hızlıdır.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const OUT = path.join(ROOT, 'dist-electron', 'test-entry.cjs')
if (!fs.existsSync(OUT)) {
  console.error('Test giriş noktası bulunamadı. Önce `npm run build` çalıştırın.')
  process.exit(1)
}
const { GitHubService } = require(OUT)

let passed = 0
let failed = 0
const ok = (c, m) => (c ? (passed++, console.log('  [OK] ' + m)) : (failed++, console.log('  [FAIL] ' + m)))

// fetch mock
const originalFetch = global.fetch
let lastUrl = null
let lastHeaders = null

function mock(handler) {
  global.fetch = async (url, init) => {
    lastUrl = url
    lastHeaders = init && init.headers
    return handler(url, init)
  }
}

function json(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'mock',
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => body,
  }
}

async function main() {
  console.log('--- GitHubService testleri ---')
  const gh = new GitHubService()

  // ---- checkRepoExists: gerçek repo ----
  mock(() => json(200, { html_url: 'https://github.com/u/r', clone_url: 'https://github.com/u/r.git', private: false }))
  let r = await gh.checkRepoExists('u', 'r', 'tok')
  ok(r.exists === true && r.isPrivate === false, '200 -> exists=true')
  ok(lastHeaders['Authorization'] === 'Bearer tok', 'Authorization header gönderiliyor')
  ok(lastHeaders['X-GitHub-Api-Version'] === '2022-11-28', 'API version header gönderiliyor')

  // ---- 404: gerçekten yok ----
  mock(() => json(404, {}))
  r = await gh.checkRepoExists('u', 'yok', 'tok')
  ok(r.exists === false, '404 -> exists=false (kesin sonuç)')

  // ---- 403 rate limit: BİLİNEMEZ olmalı, "yok" DEĞİL ----
  mock(() => json(403, {}, { 'x-ratelimit-remaining': '0' }))
  r = await gh.checkRepoExists('u', 'x', 'tok')
  ok(r.exists === null, '403 rate limit -> exists=null (regresyon: false idi)')
  ok(r.rateLimited === true, 'rate limit bayrağı ayarlandı')

  // ---- 401: bilinmiyor ----
  mock(() => json(401, {}))
  r = await gh.checkRepoExists('u', 'x', 'tok')
  ok(r.exists === null, '401 -> exists=null')

  // ---- ağ hatası: bilinmiyor ----
  mock(() => { throw new Error('fetch failed') })
  r = await gh.checkRepoExists('u', 'x', 'tok')
  ok(r.exists === null, 'ağ hatası -> exists=null (regresyon: false idi)')
  ok(/ulaşılamıyor/i.test(r.error || ''), 'ağ hatası anlaşılır mesaj veriyor')

  // ---- timeout: checkRepoExists yakalar ve exists=null döner (throw ETMEZ) ----
  global.fetch = async (url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const e = new Error('aborted')
        e.name = 'AbortError'
        reject(e)
      })
    })
  const timedOut = await gh.checkRepoExists('u', 'timeout-test', 'tok')
  ok(timedOut.exists === null, 'timeout -> exists=null (çökme yok)')
  ok(
    /zaman aşım/i.test(timedOut.error || ''),
    `timeout anlaşılır mesaj veriyor: "${timedOut.error}"`
  )

  // ---- cache ----
  mock(() => json(200, { html_url: 'h', clone_url: 'c', private: true }))
  let calls = 0
  global.fetch = async (url, init) => {
    calls++
    lastUrl = url
    lastHeaders = init && init.headers
    return json(200, { html_url: 'h', clone_url: 'c', private: true })
  }
  await gh.checkRepoExistsCached('u', 'cache-test', 'tok')
  await gh.checkRepoExistsCached('u', 'cache-test', 'tok')
  await gh.checkRepoExistsCached('u', 'cache-test', 'tok')
  ok(calls === 1, `Önbellek çalışıyor (3 çağrı -> ${calls} istek)`)
  gh.clearRepoCache()
  await gh.checkRepoExistsCached('u', 'cache-test', 'tok')
  ok(calls === 2, 'clearRepoCache sonrası yeniden istek atıyor')

  // ---- sanitizeName regresyonları ----
  ok(gh.sanitizeName('100% Off') === '100-Off', "'100% Off' URIError fırlatmıyor")
  ok(gh.sanitizeName('Game Hub') === 'Game-Hub', 'boşluk -> tire')
  ok(gh.sanitizeName('  ') === 'project', 'boş -> project')
  ok(gh.sanitizeName('x'.repeat(200)).length === 100, '100 karakter sınırı')

  // ---- createRepository ----
  mock(() => json(422, { errors: [{ message: 'name already exists' }] }))
  let msg = ''
  try {
    await gh.createRepository('tok', { name: 'var', private: true })
  } catch (e) {
    msg = e.message
  }
  ok(msg.startsWith('REPO_EXISTS:'), '422 -> REPO_EXISTS prefix (modal akışı bunu kullanıyor)')

  mock(() => json(201, { id: 1, name: 'yeni', full_name: 'u/yeni', html_url: 'h', clone_url: 'c', ssh_url: 's' }))
  const created = await gh.createRepository('tok', { name: 'yeni', private: true })
  ok(created.cloneUrl === 'c', 'repository oluşturuldu')

  // ---- device flow ----
  gh.setClientId('')
  ok(gh.hasClientId() === false, 'Client ID boşken hasClientId=false')
  msg = ''
  try {
    await gh.requestDeviceCode()
  } catch (e) {
    msg = e.message
  }
  ok(/OAuth Client ID/i.test(msg), 'Client ID yoksa anlaşılır hata (regresyon: 404 fırlatıyordu)')

  gh.setClientId('test-client-id')
  mock(() => json(404, {}))
  msg = ''
  try {
    await gh.requestDeviceCode()
  } catch (e) {
    msg = e.message
  }
  ok(/Geçersiz OAuth Client ID/i.test(msg), 'Geçersiz Client ID -> anlaşılır hata')

  mock(() => json(200, { device_code: 'dc', user_code: 'UC-1234', verification_uri: 'https://github.com/login/device', interval: 5 }))
  const dc = await gh.requestDeviceCode()
  ok(dc.user_code === 'UC-1234' && dc.interval === 5, 'Device code alındı')

  // ---- pollDeviceToken ----
  mock(() => json(200, { error: 'authorization_pending' }))
  ok((await gh.pollDeviceToken('dc')).status === 'pending', 'pending doğru işlendi')
  mock(() => json(200, { error: 'slow_down' }))
  ok((await gh.pollDeviceToken('dc')).status === 'pending', 'slow_down pending sayılıyor')
  mock(() => json(200, { error: 'expired_token' }))
  ok((await gh.pollDeviceToken('dc')).status === 'expired', 'expired doğru işlendi')
  mock(() => json(200, { error: 'incorrect_device_code' }))
  ok((await gh.pollDeviceToken('dc')).status === 'error', 'incorrect_device_code -> error')
  mock(() => json(200, { access_token: 'gho_secret' }))
  const poll = await gh.pollDeviceToken('dc')
  ok(poll.status === 'success' && poll.token === 'gho_secret', 'token alındı')

  // ---- verifyToken ----
  mock(() => json(200, { login: 'samet', name: 'Samet', email: null, avatar_url: 'a', html_url: 'h', public_repos: 3, total_private_repos: 7 }))
  const user = await gh.verifyToken('tok')
  ok(user.login === 'samet' && user.name === 'Samet', 'kullanıcı bilgisi okundu')
  ok(user.email === undefined, 'gizli email undefined (noreply fallback kullanılacak)')

  mock(() => json(401, {}))
  msg = ''
  try {
    await gh.verifyToken('bad')
  } catch (e) {
    msg = e.message
  }
  ok(/Geçersiz/i.test(msg), '401 -> anlaşılır hata')

  mock(() => json(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 300) }))
  msg = ''
  try {
    await gh.verifyToken('tok')
  } catch (e) {
    msg = e.message
  }
  ok(/limit/i.test(msg), '403 rate limit -> kullanıcıya süre bilgisi veriyor')

  // ---- createRelease ----
  mock(() => json(422, {}))
  msg = ''
  try {
    await gh.createRelease('tok', { owner: 'u', repo: 'r', tagName: 'v1.0.0', name: 'R', releaseType: 'stable' })
  } catch (e) {
    msg = e.message
  }
  ok(/zaten var/i.test(msg), '422 release -> etiket çakışması mesajı')

  mock(() =>
    json(201, {
      id: 5, tag_name: 'v1.0.0', name: 'R', body: 'b', draft: false, prerelease: false,
      html_url: 'h', created_at: 'c', published_at: 'p',
    })
  )
  const rel = await gh.createRelease('tok', { owner: 'u', repo: 'r', tagName: 'v1.0.0', name: 'R', releaseType: 'stable' })
  ok(rel.tagName === 'v1.0.0', 'release oluşturuldu')

  // draft/prerelease bayrakları
  mock((url, init) => {
    const body = JSON.parse(init.body)
    lastHeaders = body
    return json(201, { id: 6, tag_name: body.tag_name, name: body.name, body: '', draft: body.draft, prerelease: body.prerelease, html_url: 'h', created_at: 'c', published_at: 'p' })
  })
  const draft = await gh.createRelease('tok', { owner: 'u', repo: 'r', tagName: 'v2', name: 'D', releaseType: 'draft' })
  ok(draft.draft === true && draft.prerelease === false, 'draft: true, prerelease: false')
  const pre = await gh.createRelease('tok', { owner: 'u', repo: 'r', tagName: 'v3', name: 'P', releaseType: 'prerelease' })
  ok(pre.draft === false && pre.prerelease === true, 'draft: false, prerelease: true')

  // ---- listReleases ----
  mock(() => json(404, {}))
  ok((await gh.listReleases('tok', 'u', 'yok')).length === 0, '404 -> boş liste (çökmüyor)')

  // ---- listUserRepositories ----
  mock(() =>
    json(200, [
      {
        id: 101,
        name: 'my-web-app',
        full_name: 'samet/my-web-app',
        owner: { login: 'samet', avatar_url: 'https://avatar' },
        description: 'Awesome web app',
        html_url: 'https://github.com/samet/my-web-app',
        clone_url: 'https://github.com/samet/my-web-app.git',
        ssh_url: 'git@github.com:samet/my-web-app.git',
        private: false,
        fork: false,
        language: 'TypeScript',
        stargazers_count: 7,
        updated_at: '2026-10-24T20:00:00Z',
        pushed_at: '2026-10-24T20:00:00Z',
        default_branch: 'main',
        size: 1024,
      },
    ])
  )
  const repos = await gh.listUserRepositories('tok')
  ok(repos.length === 1, 'listUserRepositories 1 repo döndürdü')
  ok(repos[0].name === 'my-web-app', 'repo adı doğru')
  ok(repos[0].language === 'TypeScript', 'dil bilgisi doğru')

  // Boş token ile boş dizi
  ok((await gh.listUserRepositories('')).length === 0, 'boş token -> boş liste döner')

  global.fetch = originalFetch
  console.log(`\n${passed} başarılı, ${failed} başarısız`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error('Test hatası:', e)
  process.exit(1)
})
