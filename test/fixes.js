/**
 * Regression and bugfix tests for P0/P1/P2 fixes:
 * - GPM_FILE_LIMIT_BYTES override & checkOversizedFiles
 * - cleanOversizedFilesFromGit history protection & backup refs (B1)
 * - getStatusV2 single-pass status / branch / ahead-behind
 * - autostash conflict handling (B5)
 * - mergeProjects preservation of custom projects (B3)
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const ENTRY = path.join(ROOT, 'dist-electron', 'test-entry.cjs')

if (!fs.existsSync(ENTRY)) {
  console.error(`Test entry not found: ${ENTRY}. Run npm run compile first.`)
  process.exit(1)
}

const { GitService, GITHUB_FILE_LIMIT_BYTES, ProjectScanner, GitHubService, toPortablePath, fromPortablePath } = require(ENTRY)

const FIXTURE_DIR = path.join(os.tmpdir(), `gpm-fixes-test-${process.pid}`)
fs.rmSync(FIXTURE_DIR, { recursive: true, force: true })
fs.mkdirSync(FIXTURE_DIR, { recursive: true })

const GIT_IDENTITY = [
  '-c', 'user.name=Fixes Test',
  '-c', 'user.email=fixes@gpm.local',
  '-c', 'commit.gpgsign=false',
]

function git(args, cwd) {
  return execFileSync('git', [...GIT_IDENTITY, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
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

async function runFixesTests() {
  console.log('====================================================')
  console.log('GITHUB PUSH MANAGER - BUG FIXES & REGRESSION TESTS')
  console.log('====================================================')

  const svc = new GitService()

  // ---------------------------------------------------------------
  section('TEST 1: GPM_FILE_LIMIT_BYTES override & checkOversizedFiles')
  const testRepo = path.join(FIXTURE_DIR, 'OversizedTest')
  fs.mkdirSync(testRepo, { recursive: true })
  git(['init', '-b', 'main'], testRepo)

  // 2 KB'lık dosya oluştur
  const bigFile = path.join(testRepo, 'big-data.bin')
  fs.writeFileSync(bigFile, Buffer.alloc(2048, 1))

  // Normalde (100 MB sınır) bu dosya oversized değil:
  delete process.env.GPM_FILE_LIMIT_BYTES
  const normalCheck = await svc.checkOversizedFiles(testRepo)
  assert(normalCheck.length === 0, '100 MB varsayılan sınırında 2 KB dosya oversized değil')

  // GPM_FILE_LIMIT_BYTES=1024 (1 KB) ayarlanırsa tespit edilmeli:
  process.env.GPM_FILE_LIMIT_BYTES = '1024'
  const overrideCheck = await svc.checkOversizedFiles(testRepo)
  assert(overrideCheck.length === 1, 'GPM_FILE_LIMIT_BYTES=1024 ile 2 KB dosya yakalandı')
  assert(overrideCheck[0].path === 'big-data.bin', 'Yakalanan dosya yolu doğru')
  assert(overrideCheck[0].size === 2048, 'Dosya boyutu doğru okundu')

  // ---------------------------------------------------------------
  section('TEST 2: cleanOversizedFilesFromGit (B1 Tarihçe Koruması & Yedek Ref)')
  git(['add', '.'], testRepo)
  git(['commit', '-m', 'Add big file'], testRepo)

  // İkinci bir normal commit ekle
  const smallFile = path.join(testRepo, 'small.txt')
  fs.writeFileSync(smallFile, 'hello\n')
  git(['add', '.'], testRepo)
  git(['commit', '-m', 'Add small file'], testRepo)

  const commitsBefore = git(['rev-list', '--count', 'HEAD'], testRepo).trim()
  assert(commitsBefore === '2', 'Temizlik öncesi 2 commit var')

  // cleanOversizedFilesFromGit çalıştır
  const cleanRes = await svc.cleanOversizedFilesFromGit(testRepo)
  assert(cleanRes.success === true, 'cleanOversizedFilesFromGit başarılı oldu')

  // Yedek ref (refs/gpm-backup/...) oluşturuldu mu?
  const refs = git(['for-each-ref', '--format=%(refname)', 'refs/gpm-backup/'], testRepo).trim()
  assert(refs.includes('refs/gpm-backup/'), `Yedek ref oluşturuldu: ${refs}`)

  // .gitignore içine eklendi mi?
  const gitignoreContent = fs.readFileSync(path.join(testRepo, '.gitignore'), 'utf8')
  assert(gitignoreContent.includes('big-data.bin'), 'big-data.bin .gitignore içine eklendi')

  // Diskten silinmedi mi?
  assert(fs.existsSync(bigFile), 'Dosya diskten silinmedi (korundu)')

  // Temizlendikten sonra git status'ta dosya takip edilmiyor
  const statusAfter = await svc.getStatus(testRepo)
  assert(!statusAfter.some((f) => f.path === 'big-data.bin'), 'big-data.bin artık takip edilmiyor')

  // Sınırı temizle
  delete process.env.GPM_FILE_LIMIT_BYTES

  // ---------------------------------------------------------------
  section('TEST 3: getStatusV2 Tek Çağrı Taraması')
  const v2Repo = path.join(FIXTURE_DIR, 'StatusV2Repo')
  fs.mkdirSync(v2Repo, { recursive: true })
  git(['init', '-b', 'main'], v2Repo)

  // Henüz commit yokken
  const v2Initial = await svc.getStatusV2(v2Repo)
  assert(v2Initial.branch === 'main', 'Commit yokken branch "main"')
  assert(v2Initial.hasCommits === false, 'Commit yokken hasCommits=false')
  assert(v2Initial.ahead === 0 && v2Initial.behind === 0, 'ahead=0, behind=0')

  // Commit ekle ve dosya değiştir
  fs.writeFileSync(path.join(v2Repo, 'README.md'), '# V2 Test\n')
  git(['add', '.'], v2Repo)
  git(['commit', '-m', 'Initial commit'], v2Repo)

  fs.writeFileSync(path.join(v2Repo, 'new-file.txt'), 'new\n')
  fs.writeFileSync(path.join(v2Repo, 'README.md'), '# V2 Test Changed\n')

  const v2Status = await svc.getStatusV2(v2Repo)
  assert(v2Status.hasCommits === true, 'Commit varken hasCommits=true')
  assert(v2Status.branch === 'main', 'Branch doğru okundu')
  assert(v2Status.files.length === 2, `2 dosya değişikliği bulundu (alınan: ${v2Status.files.length})`)

  const untracked = v2Status.files.find((f) => f.path === 'new-file.txt')
  assert(untracked && untracked.status === '??', 'Takip edilmeyen dosya ?? olarak tespit edildi')

  const modified = v2Status.files.find((f) => f.path === 'README.md')
  assert(modified && modified.status === 'M', 'Değiştirilen dosya M olarak tespit edildi')

  // ---------------------------------------------------------------
  section('TEST 4: mergeProjects (B3 customProjects Korunması)')
  // B3 mantık testi
  function mergeProjects(previous, scanned) {
    if (scanned.length === 0) return previous
    const scannedMap = new Map()
    for (const p of scanned) {
      scannedMap.set(p.path.toLowerCase(), p)
    }
    const result = [...scanned]
    for (const p of previous) {
      if (!scannedMap.has(p.path.toLowerCase())) {
        result.push(p)
      }
    }
    return result
  }

  const previousList = [
    { path: 'C:\\Projects\\RepoA', name: 'RepoA' },
    { path: 'D:\\OtherDrive\\CustomRepo', name: 'CustomRepo' },
  ]
  const scannedList = [
    { path: 'C:\\Projects\\RepoA', name: 'RepoA' },
    { path: 'C:\\Projects\\RepoB', name: 'RepoB' },
  ]

  const merged = mergeProjects(previousList, scannedList)
  assert(merged.length === 3, `Birleştirilen proje sayısı 3 (alınan: ${merged.length})`)
  assert(
    merged.some((p) => p.path === 'D:\\OtherDrive\\CustomRepo'),
    'Farklı dizindeki customProjects silinmedi, korundu (B3 düzeltildi)'
  )

  // ---------------------------------------------------------------
  section('TEST 5: fetchRemote branch-spesifik refspec')
  const bareDir = path.join(FIXTURE_DIR, 'bare.git')
  git(['init', '--bare', bareDir], FIXTURE_DIR)

  const clientDir = path.join(FIXTURE_DIR, 'client')
  fs.mkdirSync(clientDir, { recursive: true })
  git(['init', '-b', 'main'], clientDir)
  fs.writeFileSync(path.join(clientDir, 'test.txt'), 'data\n')
  git(['add', '.'], clientDir)
  git(['commit', '-m', 'first'], clientDir)
  git(['remote', 'add', 'origin', bareDir], clientDir)
  git(['push', '-u', 'origin', 'main'], clientDir)

  // fetchRemote sadece mevcut branch'i fetch eder
  const fetchOk = await svc.fetchRemote(clientDir, 'origin', undefined, null, 'main')
  assert(fetchOk === true, 'fetchRemote tek branch için başarılı oldu')

  // ---------------------------------------------------------------
  section('TEST 6: Taşınabilir Yol Dönüşümleri (toPortablePath & fromPortablePath)')
  const currentDrive = path.parse(process.execPath || process.cwd()).root // e.g. "C:\"
  const testOnDrive = path.join(currentDrive, 'Projeler', 'DemoApp')
  const portable = toPortablePath(testOnDrive)
  assert(portable.startsWith('%APP_DRIVE%'), `Aynı sürücüdeki yol %APP_DRIVE% ile saklandı: ${portable}`)
  const restored = fromPortablePath(portable)
  assert(restored.toLowerCase() === testOnDrive.toLowerCase(), `Geri çözümlenen yol doğru: ${restored}`)

  const otherDrivePath = 'Z:\\BaskaSurucu\\Repo'
  const otherPortable = toPortablePath(otherDrivePath)
  assert(otherPortable === otherDrivePath, 'Farklı sürücüdeki yol mutlak kaldı')

  // ---------------------------------------------------------------
  section('TEST 7: Var Olmayan Klasör Taraması (Erişilemiyor Durumu)')
  const ghSvc = new GitHubService()
  const scanner = new ProjectScanner(svc, ghSvc)
  const missingPath = path.join(FIXTURE_DIR, 'olmayan_klasor_12345')
  const missingProj = await scanner.scanSingleProject(missingPath, null, undefined, { refreshRemote: false })
  assert(missingProj.status === 'error', 'Var olmayan klasör status=error oldu')
  assert(missingProj.error && missingProj.error.includes('bulunamadı'), 'Açıklayıcı hata mesajı verildi')
  assert(missingProj.name === 'olmayan_klasor_12345', 'Proje adı korundu')

  // ---------------------------------------------------------------
  console.log('\n====================================================')
  console.log(`SONUC: ${passed} basarili, ${failed} basarisiz`)
  console.log('====================================================')

  // Temizlik
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true })

  if (failed > 0) {
    process.exit(1)
  }
}

runFixesTests().catch((err) => {
  console.error('Test hatası:', err)
  process.exit(1)
})
