const fs = require('fs')
const path = require('path')
const os = require('os')
const { execFileSync } = require('child_process')

/**
 * Testler GERÇEK kodu test eder: `dist-electron/test-entry.cjs` içindeki
 * GitService/ProjectScanner sınıfları yüklenir.
 * (Eskiden mantık test dosyasına kopyalanıyordu - kaynak bozulsa bile testler geçiyordu.)
 * Giriş noktası `npm run build` sırasında vite tarafından derlenir.
 */

const ROOT = path.join(__dirname, '..')
const ENTRY = path.join(ROOT, 'dist-electron', 'test-entry.cjs')
const FIXTURE_DIR = path.join(os.tmpdir(), `gpm-test-${process.pid}`)

// Global git kimliği olmayan makinelerde commit'ler başarısız olurdu.
// Tüm test komutlarına bu kimliği zorla enjekte ediyoruz.
const GIT_IDENTITY = [
  '-c',
  'user.name=GitHub Push Manager Test',
  '-c',
  'user.email=test@gpm.local',
  '-c',
  'commit.gpgsign=false',
]

function git(args, cwd) {
  return execFileSync('git', [...GIT_IDENTITY, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function gitFails(args, cwd) {
  try {
    git(args, cwd)
    return false
  } catch {
    return true
  }
}

function loadAppCode() {
  if (!fs.existsSync(ENTRY)) {
    console.error(`\nTest giriş noktası bulunamadı: ${ENTRY}`)
    console.error('Lütfen önce `npm run build` çalıştırın.\n')
    process.exit(1)
  }
  return require(ENTRY)
}

let passed = 0
let failed = 0
const failures = []

function assert(condition, message) {
  if (condition) {
    console.log(`  [OK] ${message}`)
    passed++
  } else {
    console.error(`  [FAIL] ${message}`)
    failed++
    failures.push(message)
  }
}

function section(title) {
  console.log(`\n--- ${title} ---`)
}

async function runTests() {
  console.log('====================================================')
  console.log('GITHUB PUSH MANAGER - TEST SUITE')
  console.log('====================================================')

  const { GitService } = loadAppCode()
  const svc = new GitService()

  // ------------------------------------------------------------------
  section('TEST 1: Ortam')
  const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()
  assert(gitVersion.includes('git version'), `Git bulundu: ${gitVersion}`)

  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true })
  fs.mkdirSync(FIXTURE_DIR, { recursive: true })

  // ------------------------------------------------------------------
  section('TEST 2: sanitizeRepoName (gerçek kod)')
  assert(svc.sanitizeRepoName('Game Hub') === 'Game-Hub', 'Boşluk -> tire')
  assert(svc.sanitizeRepoName('Game%20Hub') === 'Game-Hub', 'URL encoded boşluk çözülür')
  assert(svc.sanitizeRepoName('My Awesome Project!!!') === 'My-Awesome-Project', 'Geçersiz karakterler temizlenir')
  // Regresyon: decodeURIComponent '100% Off' gibi adlarda URIError fırlatıyordu ve taramayı çökertiyordu
  let threw = false
  try {
    svc.sanitizeRepoName('100% Off')
  } catch {
    threw = true
  }
  assert(!threw, "'100% Off' adı URIError fırlatmıyor (regresyon)")
  assert(svc.sanitizeRepoName('100% Off') === '100-Off', "'100% Off' -> '100-Off'")
  assert(svc.sanitizeRepoName('   ') === 'project', 'Boş ad -> "project"')
  assert(svc.sanitizeRepoName('...') === 'project', 'Sadece nokta -> "project"')
  assert(svc.sanitizeRepoName('repo.git') === 'repo', '.git son eki temizlenir')
  assert(svc.sanitizeRepoName('a'.repeat(200)).length === 100, '100 karakter ile sınırlanır')

  // ------------------------------------------------------------------
  section('TEST 3: parseGitHubUrl (gerçek kod)')
  assert(
    svc.parseGitHubUrl('https://github.com/sametkurt1/Game-Hub.git')?.owner === 'sametkurt1',
    'HTTPS URL parse'
  )
  assert(
    svc.parseGitHubUrl('git@github.com:sametkurt1/Game-Hub.git')?.repo === 'Game-Hub',
    'SSH URL parse'
  )
  assert(svc.parseGitHubUrl('https://gitlab.com/a/b.git') === null, 'GitLab URL reddedilir')
  threw = false
  try {
    svc.parseGitHubUrl('https://github.com/user/100%25repo.git')
  } catch {
    threw = true
  }
  assert(!threw, ' Bozuk yüzde içeren URL parse edilirken çökmez')

  // ------------------------------------------------------------------
  section('TEST 4: isSensitivePath')
  assert(svc.isSensitivePath('.env'), '.env hassas')
  assert(svc.isSensitivePath('backend/.env.production'), 'Alt klasördeki .env.production hassas')
  assert(svc.isSensitivePath('certs/server.pem'), '.pem hassas')
  assert(svc.isSensitivePath('keys/id_rsa'), 'id_rsa hassas')
  assert(!svc.isSensitivePath('src/index.ts'), 'Normal kaynak dosyası hassas değil')
  assert(!svc.isSensitivePath('README.md'), 'README hassas değil')

  // ------------------------------------------------------------------
  section('TEST 5: Git repo algılama (worktree dahil)')
  const repoDir = path.join(FIXTURE_DIR, 'Repo')
  fs.mkdirSync(repoDir)
  fs.writeFileSync(path.join(repoDir, 'app.js'), 'console.log(1)')
  git(['init'], repoDir)
  assert(svc.isGitRepo(repoDir) === true, '.git klasörü olan dizin repo olarak algılanır')
  assert(svc.isGitRepo(path.join(FIXTURE_DIR, 'yok-boyle-bir-klasor')) === false, 'Var olmayan yol repo değil')

  // Worktree'lerde .git bir DOSYADIR
  const worktreeDir = path.join(FIXTURE_DIR, 'worktree')
  git(['-c', 'user.name=T', '-c', 'user.email=t@e.com', 'commit', '--allow-empty', '-m', 'base'], repoDir)
  git(['worktree', 'add', '-f', worktreeDir], repoDir)
  const gitEntry = path.join(worktreeDir, '.git')
  const isFile = fs.existsSync(gitEntry) && fs.statSync(gitEntry).isFile()
  assert(isFile, 'Worktree .git dosyası (test ön koşulu)')
  assert(svc.isGitRepo(worktreeDir) === true, 'Worktree (.git dosya) repo olarak algılanır (regresyon)')

  // ------------------------------------------------------------------
  section('TEST 6: getStatus - Türkçe ve boşluklu dosya yolları')
  const turkishDir = path.join(FIXTURE_DIR, 'Turkce')
  fs.mkdirSync(turkishDir)
  git(['init'], turkishDir)
  fs.mkdirSync(path.join(turkishDir, 'Şeyler'))
  fs.writeFileSync(path.join(turkishDir, 'Şeyler', 'günlük şey.txt'), 'veri')
  fs.writeFileSync(path.join(turkishDir, 'index.js'), 'x')
  git(['add', '.'], turkishDir)
  git(['commit', '-m', 'ilk'], turkishDir)
  fs.writeFileSync(path.join(turkishDir, 'Şeyler', 'günlük şey.txt'), 'değişti')

  const status = await svc.getStatus(turkishDir)
  const turkishFile = status.find((f) => f.path.includes('günlük'))
  assert(!!turkishFile, 'Türkçe karakterli dosya status çıktısında bulundu (regresyon)')
  assert(
    turkishFile && !turkishFile.path.includes('\\305'),
    'Dosya yolunda octal kaçış dizisi yok'
  )
  assert(
    turkishFile && turkishFile.path.includes('Şeyler'),
    'Türkçe klasör adı doğru okundu'
  )
  assert(turkishFile && turkishFile.status === 'M', 'Değişiklik durumu M olarak işaretlendi')

  fs.writeFileSync(path.join(turkishDir, 'yeni dosya.txt'), 'yeni')
  const status2 = await svc.getStatus(turkishDir)
  const untracked = status2.find((f) => f.path === 'yeni dosya.txt')
  assert(!!untracked, 'Boşluklu yeni dosya bulundu')
  assert(untracked && untracked.status === '??', 'Takip edilmeyen dosya ?? olarak işaretlendi')
  assert(untracked && untracked.staged === false, 'Takip edilmeyen dosya staged değil')

  // ------------------------------------------------------------------
  section('TEST 7: getLastCommit / getRecentCommits - "|" içeren mesajlar')
  const pipeDir = path.join(FIXTURE_DIR, 'Pipe')
  fs.mkdirSync(pipeDir)
  git(['init'], pipeDir)
  fs.writeFileSync(path.join(pipeDir, 'a.txt'), 'x')
  git(['add', '.'], pipeDir)
  git(['commit', '-m', 'fix | pipe | test'], pipeDir)

  const lastCommit = await svc.getLastCommit(pipeDir)
  assert(lastCommit !== null, 'getLastCommit nesne döndürdü')
  assert(
    lastCommit && lastCommit.message === 'fix | pipe | test',
    `"fix | pipe | test" mesajı bozulmadan okundu (regresyon), alınan: "${lastCommit?.message}"`
  )
  assert(
    lastCommit && lastCommit.author === 'GitHub Push Manager Test',
    `Yazar alanı doğru: "${lastCommit?.author}"`
  )

  const recent = await svc.getRecentCommits(pipeDir, 5)
  assert(recent.length === 1, 'getRecentCommits 1 kayıt döndürdü')
  assert(recent[0]?.message === 'fix | pipe | test', 'getRecentCommits mesajı bozulmadan okudu')

  // ------------------------------------------------------------------
  section('TEST 8: getAheadBehind - upstream yokken')
  const aheadDir = path.join(FIXTURE_DIR, 'Ahead')
  fs.mkdirSync(aheadDir)
  git(['init'], aheadDir)
  git(['checkout', '-b', 'main'], aheadDir)
  git(['commit', '--allow-empty', '-m', 'c1'], aheadDir)
  git(['commit', '--allow-empty', '-m', 'c2'], aheadDir)
  git(['commit', '--allow-empty', '-m', 'c3'], aheadDir)

  // Upstream YOK: eski kod 0/0 dönüyordu, "Güncel" gibi görünüyordu (regresyon)
  const noUpstream = await svc.getAheadBehind(aheadDir)
  assert(noUpstream.ahead === 3, `Upstream yokken ahead=3 (regresyon), alınan: ${noUpstream.ahead}`)
  assert(noUpstream.hasUpstream === false, 'hasUpstream=false döndü')

  // Push sonrası upstream var: 0/0 olmalı
  const bareDir = path.join(FIXTURE_DIR, 'bare.git')
  git(['init', '--bare', bareDir], FIXTURE_DIR)
  git(['remote', 'add', 'origin', bareDir], aheadDir)
  await svc.push(aheadDir, 'origin', 'main')
  const withUpstream = await svc.getAheadBehind(aheadDir)
  assert(withUpstream.ahead === 0, `Push sonrası ahead=0, alınan: ${withUpstream.ahead}`)
  assert(withUpstream.behind === 0, 'Push sonrası behind=0')
  assert(withUpstream.hasUpstream === true, 'Push sonrası hasUpstream=true')

  // ------------------------------------------------------------------
  section('TEST 9: push - refspec, upstream, çakışma senaryoları')
  const pushDir = path.join(FIXTURE_DIR, 'PushTest')
  fs.mkdirSync(pushDir)
  git(['init'], pushDir)
  git(['checkout', '-b', 'main'], pushDir)
  fs.writeFileSync(path.join(pushDir, 'x.txt'), 'x')
  git(['add', '.'], pushDir)
  git(['commit', '-m', 'ilk'], pushDir)

  // Remote olmadan push: anlaşılır hata vermeli (eski kod cryptic "does not appear to be")
  let noRemoteMsg = ''
  try {
    await svc.push(pushDir, 'origin', 'main')
  } catch (e) {
    noRemoteMsg = e.message
  }
  assert(noRemoteMsg.includes('remote'), `Remote yokken açıklayıcı hata verir (regresyon): "${noRemoteMsg}"`)

  const pushBare = path.join(FIXTURE_DIR, 'push.git')
  git(['init', '--bare', pushBare], FIXTURE_DIR)
  await svc.addRemote(pushDir, 'origin', pushBare)
  await svc.push(pushDir, 'origin', 'main')

  const remoteBranches = execFileSync('git', ['--git-dir', pushBare, 'branch', '--format=%(refname:short)'], {
    encoding: 'utf8',
  })
  assert(
    remoteBranches.includes('main'),
    `Push sonrası remote'da "main" dalı var (regresyon), remote dalları: ${remoteBranches.trim()}`
  )
  assert(
    !remoteBranches.includes('HEAD'),
    'Push sonrası remote\'da "HEAD" adlı sahte dal oluşmadı (regresyon)'
  )

  // Uzak depoda yeni commit -> push reddedilir, otomatik rebase ile çözülür
  // Boş bare repo'nun HEAD'i `master` gösteriyor ama içinde `main` var;
  // klonlayabilmek için açıkça `-b main` ile belirtiyoruz.
  const cloneDir = path.join(FIXTURE_DIR, 'clone')
  execFileSync('git', ['clone', '-b', 'main', pushBare, cloneDir], { encoding: 'utf8', stdio: 'pipe' })
  git(['-c', 'user.name=R', '-c', 'user.email=r@e.com', 'commit', '--allow-empty', '-m', 'uzak commit'], cloneDir)
  git(['push', 'origin', 'main'], cloneDir)

  git(['commit', '--allow-empty', '-m', 'yerel commit'], pushDir)
  // "behind" sayısı yerel origin/main referansına göre hesaplanır; o referans
  // ancak fetch sonrası güncellenir (regresyon: fetch'siz behind hep 0 görünüyordu)
  await svc.fetchRemote(pushDir, 'origin')
  const divergent = await svc.getAheadBehind(pushDir)
  assert(
    divergent.ahead === 1 && divergent.behind === 1,
    `diverged durumu doğru hesaplandı (regresyon): ${JSON.stringify(divergent)}`
  )

  await svc.push(pushDir, 'origin', 'main')
  const afterRebase = await svc.getAheadBehind(pushDir)
  assert(
    afterRebase.ahead === 0 && afterRebase.behind === 0,
    `Non-fast-forward sonrası otomatik rebase ile senkronlandı (regresyon): ${JSON.stringify(afterRebase)}`
  )

  // ------------------------------------------------------------------
  section('TEST 10: getStatus - node_modules kalabalığı')
  const heavyDir = path.join(FIXTURE_DIR, 'Heavy')
  fs.mkdirSync(heavyDir)
  git(['init'], heavyDir)
  fs.writeFileSync(path.join(heavyDir, 'a.txt'), 'x')
  git(['add', '.'], heavyDir)
  git(['commit', '-m', 'ilk'], heavyDir)
  // 300 dosyalık takip edilmeyen klasör
  for (let i = 0; i < 300; i++) {
    fs.mkdirSync(path.join(heavyDir, 'node_modules', `pkg${i}`), { recursive: true })
    fs.writeFileSync(path.join(heavyDir, 'node_modules', `pkg${i}`, 'index.js'), 'x')
  }
  // Güvenlik regresyonu: takip edilmeyen bir klasörün İÇİNDEKİ .env
  // görünmezse uygulamanın ana özelliği bozulur.
  fs.mkdirSync(path.join(heavyDir, 'node_modules', 'pkg0', 'config'), { recursive: true })
  fs.writeFileSync(path.join(heavyDir, 'node_modules', 'pkg0', 'config', '.env'), 'SECRET=1')

  const heavyStatus = await svc.getStatus(heavyDir)
  const nestedSecret = heavyStatus.find((f) => f.path.replace(/\\/g, '/').endsWith('pkg0/config/.env'))
  assert(!!nestedSecret, 'Takip edilmeyen klasörün içindeki .env de status çıktısında')
  assert(nestedSecret && nestedSecret.isSensitive, 'İç içe .env hassas olarak işaretlendi')
  assert(
    (await svc.scanSensitiveFiles(heavyDir)).some((f) => f.includes('config')),
    'scanSensitiveFiles iç içe .env dosyasını buldu (regresyon)'
  )

  // ------------------------------------------------------------------
  section('TEST 11: .gitignore güvenliği')
  const ignoreDir = path.join(FIXTURE_DIR, 'Ignore')
  fs.mkdirSync(ignoreDir)
  git(['init'], ignoreDir)
  fs.writeFileSync(path.join(ignoreDir, 'app.js'), 'x')

  // Mevcut .gitignore ÜZERİNE yazılmamalı
  const existingGitignore = '# projelerim\ndist/\n'
  fs.writeFileSync(path.join(ignoreDir, '.gitignore'), existingGitignore)
  const created = svc.writeGitIgnore(ignoreDir, svc.getGitIgnoreTemplate('Node.js'), false)
  const afterWrite = fs.readFileSync(path.join(ignoreDir, '.gitignore'), 'utf8')
  assert(created === false, 'Var olan .gitignore için "created=false" döndü')
  assert(afterWrite.includes('dist/'), 'Mevcut .gitignore içeriği korundu (regresyon)')
  assert(afterWrite.includes('.env'), 'Eksik güvenlik kuralları (.env) eklendi')
  assert(
    !afterWrite.includes('node_modules/'),
    'Şablonun tamamı mevcut dosyanın üstüne yazılmadı'
  )

  // addEnvToGitIgnore tekrar çalıştırılınca çoğaltmamalı
  svc.addEnvToGitIgnore(ignoreDir)
  const afterEnv = fs.readFileSync(path.join(ignoreDir, '.gitignore'), 'utf8')
  svc.addEnvToGitIgnore(ignoreDir)
  const afterEnv2 = fs.readFileSync(path.join(ignoreDir, '.gitignore'), 'utf8')
  assert(afterEnv === afterEnv2, 'addEnvToGitIgnore idempotent (regresyon)')
  assert(
    afterEnv2.split('\n').filter((l) => l.trim() === '.env').length === 1,
    '.env kuralı yalnızca bir kez yazıldı'
  )

  // check-ignore gerçekten ignore ediyor mu?
  fs.writeFileSync(path.join(ignoreDir, '.env'), 'SECRET=1')
  assert(!gitFails(['check-ignore', '.env'], ignoreDir), 'Git .env dosyasını gerçekten ignore ediyor')

  // ------------------------------------------------------------------
  section('TEST 12: scanSensitiveFiles')
  const sensDir = path.join(FIXTURE_DIR, 'Sens')
  fs.mkdirSync(path.join(sensDir, 'backend'), { recursive: true })
  git(['init'], sensDir)
  fs.writeFileSync(path.join(sensDir, '.env'), 'SECRET=1')
  fs.writeFileSync(path.join(sensDir, 'backend', '.env'), 'SECRET=2')
  fs.writeFileSync(path.join(sensDir, 'app.js'), 'x')

  const sensitive = await svc.scanSensitiveFiles(sensDir)
  assert(
    sensitive.some((f) => f === '.env'),
    'Kök dizindeki .env bulundu'
  )
  // Not: alt klasördeki .env "git add ." sonrası "status"ta görünmez
  // (artık takip edilen dosya). Tarama commit ÖNCESİ çalışır; o senaryo:
  const sensFresh = path.join(FIXTURE_DIR, 'SensFresh')
  fs.mkdirSync(path.join(sensFresh, 'backend'), { recursive: true })
  git(['init'], sensFresh)
  fs.writeFileSync(path.join(sensFresh, '.env'), 'SECRET=1')
  fs.writeFileSync(path.join(sensFresh, 'backend', '.env'), 'SECRET=2')
  fs.writeFileSync(path.join(sensFresh, 'app.js'), 'x')
  const sensitiveFresh = await svc.scanSensitiveFiles(sensFresh)
  assert(
    sensitiveFresh.some((f) => f === '.env'),
    'Commit öncesi kök .env bulundu'
  )
  assert(
    sensitiveFresh.some((f) => f.replace(/\\/g, '/').includes('backend')),
    'Commit öncesi alt klasördeki .env de bulundu (regresyon: eski kod yalnızca kökü tarıyordu)'
  )

  // .gitignore'a eklenince uyarı kalkmalı
  svc.addEnvToGitIgnore(sensDir)
  const sensitiveAfter = await svc.scanSensitiveFiles(sensDir)
  assert(
    !sensitiveAfter.some((f) => f === '.env'),
    'Ignore edilen .env artık raporlanmıyor'
  )

  // Git olmayan klasörde de çalışmalı
  const noGitDir = path.join(FIXTURE_DIR, 'NoGitSens')
  fs.mkdirSync(noGitDir)
  fs.writeFileSync(path.join(noGitDir, '.env'), 'SECRET=1')
  const nonGitSvc = new GitService()
  const nonGitStatus = await nonGitSvc.scanSensitiveFiles(noGitDir)
  assert(nonGitStatus.includes('.env'), 'Git olmayan klasörde de hassas dosya tespit ediliyor')

  // ------------------------------------------------------------------
  section('TEST 13: formatGitError (gerçek kod)')
  const errorCases = [
    {
      stderr: 'fatal: could not read Username for "https://github.com": terminal prompts disabled\nremote: Repository not found.',
      expected: 'GitHub Yetkilendirme Hatası',
    },
    {
      stderr: 'fatal: unable to access "https://github.com/u/r.git": Could not resolve host: github.com',
      expected: 'İnternet Bağlantısı Hatası',
    },
    {
      stderr:
        'To https://github.com/u/r.git\n ! [rejected] main -> main (non-fast-forward)\nUpdates were rejected because the remote contains work that you do not have locally',
      expected: 'Uzak Depoda Çakışma Var',
    },
    { stderr: 'error: src refspec main does not match any', expected: 'Gönderilecek Dal veya Commit Bulunamadı' },
    { stderr: 'fatal: Author identity unknown\n*** Please tell me who you are.', expected: 'Git Yazar Kimliği Eksik' },
    { stderr: 'fatal: detected dubious ownership in repository at "C:/x"', expected: 'Güvenlik: Şüpheli Klasör Sahipliği' },
    { stderr: "fatal: Unable to create 'C:/x/.git/index.lock': File exists.", expected: 'Git Kilit Dosyası Bulundu' },
    { stderr: "fatal: 'origin' does not appear to be a git repository", expected: 'Remote Bulunamadı' },
    { stderr: 'random unrelated failure', expected: 'Git İşlemi Başarısız Oldu' },
  ]

  for (const { stderr, expected } of errorCases) {
    const formatted = svc.formatGitError({ stderr })
    assert(formatted.title === expected, `"${expected}" (alınan: "${formatted.title}")`)
    assert(
      Array.isArray(formatted.suggestions) && formatted.suggestions.length > 0,
      `"${expected}" için öneri döndü`
    )
  }

  // ------------------------------------------------------------------
  section('TEST 14: Token redaction')
  const fakeToken = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const sanitized = await svc
    .exec(['version'], process.cwd())
    .then(() => null)
    .catch(() => null)
  void sanitized
  // sanitizeOutput doğrudan test edilemiyor (private) ama push hata çıktısı üzerinden dolaylı test:
  const tokenArgs = svc.buildAuthArgs(fakeToken, 'testuser')
  assert(tokenArgs.length > 0, 'buildAuthArgs token ile argüman üretiyor')
  assert(
    !tokenArgs.some((a) => a.includes(fakeToken)),
    'Token argv içine düz metin olarak girmiyor (regresyon)'
  )
  assert(
    tokenArgs.some((a) => a.includes('extraheader')),
    'Token Authorization header üzerinden iletiliyor'
  )
  assert(svc.buildAuthArgs('', 'x').length === 0, 'Boş token ile argüman üretilmiyor')
  assert(svc.buildAuthArgs(undefined, null).length === 0, 'undefined token ile argüman üretilmiyor')

  // ------------------------------------------------------------------
  section('TEST 15: detectTechStack & gitignore şablonları')
  const stackCases = [
    ['package.json', 'Node.js'],
    ['requirements.txt', 'Python'],
    ['pyproject.toml', 'Python'],
    ['Cargo.toml', 'Rust'],
    ['go.mod', 'Go'],
    ['pom.xml', 'Java'],
    ['composer.json', 'PHP'],
    ['index.html', 'Web'],
  ]
  for (const [file, expected] of stackCases) {
    const dir = path.join(FIXTURE_DIR, `stack-${file}`)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, file), '{}')
    assert(svc.detectTechStack(dir) === expected, `${file} -> ${expected}`)
  }
  const emptyStackDir = path.join(FIXTURE_DIR, 'stack-empty')
  fs.mkdirSync(emptyStackDir)
  assert(svc.detectTechStack(emptyStackDir) === 'General', 'Boş klasör -> General')

  for (const stack of ['Node.js', 'Python', '.NET', 'Rust', 'Go', 'Java', 'PHP', 'Web', 'General']) {
    const tpl = svc.getGitIgnoreTemplate(stack)
    assert(tpl.includes('.env'), `${stack} şablonu .env kuralı içeriyor`)
    assert(tpl.includes('*.pem') && tpl.includes('id_rsa*'), `${stack} şablonu anahtar kuralları içeriyor`)
  }
  assert(
    svc.getGitIgnoreTemplate('Node.js').includes('node_modules/'),
    'Node.js şablonu node_modules içeriyor'
  )
  assert(svc.getGitIgnoreTemplate('PHP').includes('/vendor/'), 'PHP şablonu vendor içeriyor')

  // ------------------------------------------------------------------
  section('TEST 16: hasAnyCommits / initRepo / ensureMainBranch')
  const emptyRepo = path.join(FIXTURE_DIR, 'EmptyRepo')
  fs.mkdirSync(emptyRepo)
  await svc.initRepo(emptyRepo)
  assert(await svc.hasAnyCommits(emptyRepo) === false, 'Yeni depoda commit yok')

  const branchAfterInit = await svc.getBranch(emptyRepo)
  assert(branchAfterInit === 'main', `git init -b main ile dal "main" (alınan: ${branchAfterInit})`)

  // Var olan develop dalı main'e ÇEVRİLMEMELİ (regresyon)
  const devRepo = path.join(FIXTURE_DIR, 'DevRepo')
  fs.mkdirSync(devRepo)
  git(['init'], devRepo)
  git(['checkout', '-b', 'develop'], devRepo)
  git(['commit', '--allow-empty', '-m', 'x'], devRepo)
  await svc.ensureMainBranch(devRepo)
  const devBranch = await svc.getBranch(devRepo)
  assert(devBranch === 'develop', `Commit'li develop dalı korundu (regresyon), alınan: ${devBranch}`)

  // Commit yokken main'e çevrilmeli
  await svc.ensureMainBranch(emptyRepo)
  assert((await svc.getBranch(emptyRepo)) === 'main', 'Commit yokken dal main yapıldı')

  // Detached HEAD -> null dönmeli (eski kod yanlışlıkla 'main' diyordu)
  const headSha = git(['rev-parse', 'HEAD'], devRepo).trim()
  git(['checkout', '--detach', headSha], devRepo)
  assert(
    (await svc.getBranch(devRepo)) === null,
    `Detached HEAD -> null (regresyon), alınan: ${await svc.getBranch(devRepo)}`
  )

  // ------------------------------------------------------------------
  section('TEST 17: ensureAuthorConfig')
  const noIdDir = path.join(FIXTURE_DIR, 'NoId')
  fs.mkdirSync(noIdDir)
  git(['init'], noIdDir)
  // Kimlik bu makinede global olarak tanımlıysa test ön koşulu sağlanmaz.
  const identityLeaked =
    !gitFails(['config', '--get', 'user.name'], noIdDir) ||
    !gitFails(['config', '--get', 'user.email'], noIdDir)

  const flags = await svc.ensureAuthorConfig(noIdDir, { name: 'X', email: 'x@e.com' })
  if (identityLeaked) {
    console.log('  [SKIP] Sistemde global git kimliği tanımlı - ensureAuthorConfig testi atlandı')
  } else {
    assert(flags.length === 4, `Kimlik yoksa 4 argüman döner (alınan ${flags.length})`)
    assert(flags.includes('user.name=X'), 'user.name argümanı üretildi')
    assert(flags.includes('user.email=x@e.com'), 'user.email argümanı üretildi')
  }

  const withIdDir = path.join(FIXTURE_DIR, 'WithId')
  fs.mkdirSync(withIdDir)
  git(['init'], withIdDir)
  git(['config', 'user.name', 'Yerel'], withIdDir)
  git(['config', 'user.email', 'yerel@e.com'], withIdDir)
  const flags2 = await svc.ensureAuthorConfig(withIdDir)
  assert(flags2.length === 0, 'Kimlik varsa argüman üretilmiyor')

  // ------------------------------------------------------------------
  section('TEST 18: getTags')
  const tagRepo = path.join(FIXTURE_DIR, 'Tags')
  fs.mkdirSync(tagRepo)
  git(['init'], tagRepo)
  git(['commit', '--allow-empty', '-m', 'x'], tagRepo)
  git(['tag', 'v1.0.9'], tagRepo)
  git(['tag', 'v1.0.10'], tagRepo)
  git(['tag', 'v2.0.0'], tagRepo)
  const tags = await svc.getTags(tagRepo)
  assert(tags[0] === 'v2.0.0', `En yüksek sürüm başta (alınan: ${tags[0]})`)
  assert(tags.includes('v1.0.10'), 'v1.0.10 da bulundu')

  // ------------------------------------------------------------------
  section('TEST 19: getRemoteInfo')
  const remoteRepo = path.join(FIXTURE_DIR, 'RemoteInfo')
  fs.mkdirSync(remoteRepo)
  git(['init'], remoteRepo)
  let info = await svc.getRemoteInfo(remoteRepo)
  assert(info.hasRemote === false && info.remoteUrl === null, 'Remote yokken doğru bilgi')

  // Bozuk (boşluklu) remote URL - taramada DEĞİŞTİRİLMEMELİ (veri kaybı riski, regresyon)
  const brokenUrl = 'https://github.com/sametkurt1/Game Hub.git'
  git(['remote', 'add', 'origin', brokenUrl], remoteRepo)
  info = await svc.getRemoteInfo(remoteRepo)
  assert(info.hasRemote === true, 'Remote tespit edildi')
  assert(info.githubOwner === 'sametkurt1', `Owner parse edildi: ${info.githubOwner}`)
  assert(
    info.remoteUrl === brokenUrl,
    `Bozuk remote URL tarama sırasında değiştirilmedi (regresyon): ${info.remoteUrl}`
  )
  const persisted = git(['remote', 'get-url', 'origin'], remoteRepo).trim()
  assert(persisted === brokenUrl, 'Bozuk remote URL .git/config içinde aynen duruyor')

  // ------------------------------------------------------------------
  section('TEST 20: exec hata biçimi')
  const errRepo = path.join(FIXTURE_DIR, 'ErrRepo')
  fs.mkdirSync(errRepo)
  git(['init'], errRepo)
  let execError = null
  try {
    await svc.exec(['cat-file', '-p', 'deadbeefdeadbeef'], errRepo)
  } catch (e) {
    execError = e
  }
  assert(execError !== null, 'Hatalı git komutu reddedildi')
  assert(
    execError && typeof execError.stderr === 'string' && execError.stderr.length > 0,
    'Hata nesnesi stderr taşıyor'
  )
  assert(
    execError && !JSON.stringify(execError).includes('ghp_'),
    'Hata nesnesinde token sızıntısı yok'
  )

  // ------------------------------------------------------------------
  section('TEST 21: ProjectScanner uçtan uca')
  const { ProjectScanner, GitHubService } = loadAppCode()
  const scanner = new ProjectScanner(svc, new GitHubService())

  const sc = path.join(FIXTURE_DIR, 'scan')
  fs.mkdirSync(sc)

  const mkProj = (name, files) => {
    const dir = path.join(sc, name)
    fs.mkdirSync(dir, { recursive: true })
    for (const [f, c] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
      fs.writeFileSync(path.join(dir, f), c)
    }
    return dir
  }

  // Git olmayan + hassas dosya
  mkProj('NoGit1', { '.env': 'S=1', 'app.js': 'x' })
  // Git repo, remote yok
  const pNoRemote = mkProj('NoRemote', { '.env': 'S=1', 'index.js': 'x' })
  git(['init'], pNoRemote)
  // Git + remote + temiz
  const pClean = mkProj('Clean', { 'a.js': 'x' })
  git(['init'], pClean)
  git(['remote', 'add', 'origin', 'https://github.com/x/y.git'], pClean)
  git(['add', '.'], pClean)
  git(['commit', '-m', 'c'], pClean)
  // Git + remote + çalışma alanı değişikliği
  const pDirty = mkProj('Dirty', { 'a.js': 'x' })
  git(['init'], pDirty)
  git(['remote', 'add', 'origin', 'https://github.com/x/z.git'], pDirty)
  git(['add', '.'], pDirty)
  git(['commit', '-m', 'c'], pDirty)
  fs.writeFileSync(path.join(pDirty, 'a.js'), 'degisti')
  // GitHub dışı remote
  const pGitlab = mkProj('Gitlab', { 'a.js': 'x' })
  git(['init'], pGitlab)
  git(['remote', 'add', 'origin', 'https://gitlab.com/x/z.git'], pGitlab)
  git(['add', '.'], pGitlab)
  git(['commit', '-m', 'c'], pGitlab)
  // Türkçe isimli klasör (atlanmamalı)
  mkProj('Şeyler', { 'a.js': 'x' })
  // Ağır klasörler (atlanmalı)
  mkProj('node_modules', { 'x.js': 'x' })
  mkProj('dist', { 'x.js': 'x' })
  // Worktree
  const pBase = mkProj('Base', { 'a.js': 'x' })
  git(['init'], pBase)
  git(['commit', '--allow-empty', '-m', 'c'], pBase)
  git(['worktree', 'add', '-f', path.join(sc, 'Base-wt')], pBase)

  const scanned = await scanner.scanDirectory(sc, null, undefined, { refreshRemote: false })
  const byName = (n) => scanned.find((p) => p.name === n)
  const names = scanned.map((p) => p.name)

  assert(names.includes('NoGit1'), 'Git olmayan proje listelendi')
  assert(byName('NoGit1')?.status === 'not_git', 'not_git durumu doğru')
  assert(byName('NoRemote')?.status === 'no_remote', 'no_remote durumu doğru')
  assert(byName('Clean')?.changesCount === 0, 'temiz proje 0 değişiklik')
  // Regresyon: hiç push edilmemiş repo "Güncel" görünüyordu
  assert(byName('Clean')?.aheadCount === 1, `Push edilmemiş repo ahead=1 (regresyon): ${byName('Clean')?.aheadCount}`)
  assert(byName('Clean')?.hasUpstream === false, 'upstream yok olarak işaretlendi')
  assert(byName('Dirty')?.changesCount === 1, 'çalışma alanı değişikliği sayıldı')
  assert(
    byName('Gitlab')?.githubMatchStatus === 'different_remote',
    'GitHub dışı remote "different_remote" olarak işaretlendi'
  )
  assert(names.includes('Şeyler'), 'Türkçe isimli klasör tarandı (regresyon)')
  assert(!names.includes('node_modules'), 'node_modules atlandı')
  assert(!names.includes('dist'), 'dist atlandı')
  assert(names.includes('Base-wt'), 'Worktree tarandı')
  assert(byName('Base-wt')?.isGitRepo === true, 'Worktree Git repo olarak tanındı')
  assert(
    byName('NoGit1')?.sensitiveFilesFound.includes('.env'),
    'Git olmayan projede .env tespit edildi'
  )
  assert(
    byName('NoRemote')?.sensitiveFilesFound.includes('.env'),
    'Remote olmayan projede .env tespit edildi'
  )

  // Sıralama: hassas dosyalı projeler en üstte
  const sensitiveIdx = scanned.findIndex((p) => p.sensitiveFilesFound.length > 0)
  const cleanIdx = scanned.findIndex((p) => p.name === 'Clean')
  assert(sensitiveIdx < cleanIdx, 'Hassas dosya uyarısı olan projeler üstte sıralanıyor')

  // ------------------------------------------------------------------
  section('TEST 22: GitService pull & getIncomingCommits')
  const pullTestDir = path.join(FIXTURE_DIR, 'pull-tests')
  fs.mkdirSync(pullTestDir, { recursive: true })

  const bareRemote = path.join(pullTestDir, 'remote.git')
  git(['init', '--bare', bareRemote], pullTestDir)
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'], bareRemote)

  // Local A
  const localA = path.join(pullTestDir, 'localA')
  fs.mkdirSync(localA, { recursive: true })
  git(['init', '-b', 'main'], localA)
  fs.writeFileSync(path.join(localA, 'README.md'), '# Original Project\n', 'utf8')
  git(['add', '.'], localA)
  git(['commit', '-m', 'Initial commit'], localA)
  git(['remote', 'add', 'origin', bareRemote], localA)
  git(['push', '-u', 'origin', 'main'], localA)

  // Local B (GitHub gibi simüle edilir)
  const localB = path.join(pullTestDir, 'localB')
  git(['clone', '-b', 'main', bareRemote, localB], pullTestDir)
  fs.writeFileSync(path.join(localB, 'README.md'), '# Original Project\nRemote change from GitHub\n', 'utf8')
  git(['add', '.'], localB)
  git(['commit', '-m', 'Remote change from GitHub'], localB)
  git(['push', 'origin', 'main'], localB)

  // localA'da incoming commits kontrolü
  const incoming = await svc.getIncomingCommits(localA, 'origin', 'main')
  assert(incoming.length === 1, `Incoming commits tespit edildi: ${incoming.length}`)
  assert(incoming[0]?.message === 'Remote change from GitHub', `Commit mesajı doğru: ${incoming[0]?.message}`)

  // localA'da pull işlemi
  let progressCalled = false
  const pullRes = await svc.pull(localA, 'origin', 'main', undefined, undefined, () => {
    progressCalled = true
  })
  assert(pullRes.success === true, 'Pull işlemi başarılı oldu')
  assert(progressCalled, 'Pull ilerleme geri çağrısı (progress callback) tetiklendi')

  const contentA = fs.readFileSync(path.join(localA, 'README.md'), 'utf8')
  assert(contentA.includes('Remote change from GitHub'), 'Yerel dosya uzak versiyona güncellendi')

  const abAfter = await svc.getAheadBehind(localA, 'main')
  assert(abAfter.behind === 0, `Pull sonrası behind=0 oldu (alınan: ${abAfter.behind})`)

  // İkinci değişiklik: uncommitted yerel değişiklik varken autostash testi
  fs.writeFileSync(path.join(localB, 'README.md'), '# Original Project\nSecond update from GitHub\n', 'utf8')
  git(['add', '.'], localB)
  git(['commit', '-m', 'Second update from GitHub'], localB)
  git(['push', 'origin', 'main'], localB)

  // localA'da kaydedilmemiş yerel dosya oluştur
  fs.writeFileSync(path.join(localA, 'draft.txt'), 'Yerel kaydedilmemis calisma', 'utf8')

  const pullRes2 = await svc.pull(localA, 'origin', 'main')
  assert(pullRes2.success === true, 'Autostash ile yerel değişiklik varken pull başarılı oldu')
  assert(fs.existsSync(path.join(localA, 'draft.txt')), 'Yerel kaydedilmemiş dosya autostash ile korundu')
  const contentA2 = fs.readFileSync(path.join(localA, 'README.md'), 'utf8')
  assert(contentA2.includes('Second update from GitHub'), 'İkinci güncelleme de başarıyla çekildi')

  // Zaten güncelken pull testi
  const pullResAlready = await svc.pull(localA, 'origin', 'main')
  assert(pullResAlready.success === true, 'Zaten güncelken pull başarılı döner')
  assert(pullResAlready.message.includes('zaten güncel'), 'Zaten güncel mesajı veriyor')

  // ------------------------------------------------------------------
  section('TEST 23: GitService cloneRepo')
  const cloneTargetDir = path.join(pullTestDir, 'cloned-local')
  let cloneProgressCalled = false
  const cloneRes = await svc.cloneRepo(bareRemote, cloneTargetDir, undefined, undefined, () => {
    cloneProgressCalled = true
  })
  assert(cloneRes.success === true, 'cloneRepo başarılı oldu')
  assert(cloneProgressCalled, 'cloneRepo ilerleme geri çağrısı tetiklendi')
  assert(fs.existsSync(path.join(cloneTargetDir, 'README.md')), 'Klonlanan dizinde README.md mevcut')
  assert(svc.isGitRepo(cloneTargetDir), 'Klonlanan klasör Git repo olarak tanındı')

  // Dolu klasöre klonlama engeli
  let cloneThrew = false
  try {
    await svc.cloneRepo(bareRemote, cloneTargetDir)
  } catch {
    cloneThrew = true
  }
  assert(cloneThrew, 'Dolu klasöre klonlama güvenle engellendi')

  // ------------------------------------------------------------------
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true })

  console.log('\n====================================================')
  console.log(`SONUC: ${passed} basarili, ${failed} basarisiz`)
  if (failed > 0) {
    console.log('\nBasarisiz testler:')
    failures.forEach((f) => console.log(`  - ${f}`))
  }
  console.log('====================================================\n')

  process.exit(failed > 0 ? 1 : 0)
}

runTests().catch((err) => {
  console.error('Test süreci hatası:', err)
  try {
    fs.rmSync(FIXTURE_DIR, { recursive: true, force: true })
  } catch {}
  process.exit(1)
})
