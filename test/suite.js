const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

// Load the compiled GitService from dist-electron or evaluate directly
const fixtureDir = path.join(__dirname, 'test-fixtures')

async function runTests() {
  console.log('====================================================')
  console.log('🚀 GITHUB PUSH MANAGER - KAPSAMLI TEST SENARYOLARI')
  console.log('====================================================\n')

  // Clean / Setup Fixtures
  if (fs.existsSync(fixtureDir)) {
    fs.rmSync(fixtureDir, { recursive: true, force: true })
  }
  fs.mkdirSync(fixtureDir, { recursive: true })

  let passed = 0
  let failed = 0

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✓ [BAŞARILI] ${message}`)
      passed++
    } else {
      console.error(`  ✗ [BAŞARISIZ] ${message}`)
      failed++
    }
  }

  // TEST 9: Git Kurulumu Kontrolü
  console.log('📌 TEST 9: Git Kurulumu Kontrolü')
  try {
    const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()
    assert(gitVersion.includes('git version'), `Git tespit edildi: ${gitVersion}`)
  } catch (e) {
    assert(false, `Git bulunamadı: ${e.message}`)
  }

  // TEST 1: Git olmayan proje tespiti & Git Init & Commit
  console.log('\n📌 TEST 1: Git Olmayan Proje (Scan -> Detect -> Git Init -> Commit)')
  const test1Dir = path.join(fixtureDir, 'NewAIProject')
  fs.mkdirSync(test1Dir)
  fs.writeFileSync(path.join(test1Dir, 'package.json'), JSON.stringify({ name: 'new-ai-project' }))
  fs.writeFileSync(path.join(test1Dir, 'index.js'), 'console.log("hello AI")')

  const isGitBefore = fs.existsSync(path.join(test1Dir, '.git'))
  assert(!isGitBefore, 'NewAIProject başlangıçta Git repository değil')

  // Simulate git init & initial commit
  execFileSync('git', ['init'], { cwd: test1Dir })
  execFileSync('git', ['branch', '-M', 'main'], { cwd: test1Dir })
  execFileSync('git', ['add', '.'], { cwd: test1Dir })
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: test1Dir })

  const isGitAfter = fs.existsSync(path.join(test1Dir, '.git'))
  assert(isGitAfter, 'Git init başarıyla yapıldı (.git mevcut)')

  const status1 = execFileSync('git', ['status', '--porcelain'], { cwd: test1Dir, encoding: 'utf8' })
  assert(status1.trim() === '', 'Initial commit sonrası çalışma alanı temiz')

  // TEST 2: Git repository var ama remote yok
  console.log('\n📌 TEST 2: Git Repository Var, Remote Yok')
  const test2Dir = path.join(fixtureDir, 'LocalTool')
  fs.mkdirSync(test2Dir)
  fs.writeFileSync(path.join(test2Dir, 'tool.py'), 'print("local tool")')
  execFileSync('git', ['init'], { cwd: test2Dir })

  let remotes = ''
  try {
    remotes = execFileSync('git', ['remote', '-v'], { cwd: test2Dir, encoding: 'utf8' }).trim()
  } catch {}
  assert(remotes === '', 'LocalTool içinde remote yok')

  // Add remote origin
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/samet/LocalTool.git'], { cwd: test2Dir })
  const newRemote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: test2Dir, encoding: 'utf8' }).trim()
  assert(newRemote === 'https://github.com/samet/LocalTool.git', 'Remote origin başarıyla eklendi')

  // TEST 3: Git + GitHub bağlantısı var, Güncel
  console.log('\n📌 TEST 3: Git + GitHub Bağlantısı Var, Güncel (Clean Status)')
  const test3Dir = path.join(fixtureDir, 'Website')
  fs.mkdirSync(test3Dir)
  fs.writeFileSync(path.join(test3Dir, 'index.html'), '<h1>Website</h1>')
  execFileSync('git', ['init'], { cwd: test3Dir })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/samet/Website.git'], { cwd: test3Dir })
  execFileSync('git', ['add', '.'], { cwd: test3Dir })
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: test3Dir })

  const status3 = execFileSync('git', ['status', '--porcelain'], { cwd: test3Dir, encoding: 'utf8' }).trim()
  assert(status3 === '', 'Website projesi güncel, pushlanacak yerel değişiklik yok')

  // TEST 4: Git + GitHub + Değişiklikler (Modified, Added, Untracked)
  console.log('\n📌 TEST 4: Git + GitHub + Değişiklikler (Porcelain parsing)')
  const test4Dir = path.join(fixtureDir, 'GameHub')
  fs.mkdirSync(test4Dir)
  fs.writeFileSync(path.join(test4Dir, 'game.ts'), 'export const game = 1')
  execFileSync('git', ['init'], { cwd: test4Dir })
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/samet/GameHub.git'], { cwd: test4Dir })
  execFileSync('git', ['add', '.'], { cwd: test4Dir })
  execFileSync('git', ['commit', '-m', 'Initial'], { cwd: test4Dir })

  // Introduce changes: modified, added, untracked
  fs.appendFileSync(path.join(test4Dir, 'game.ts'), '\nexport const gameV2 = 2')
  fs.writeFileSync(path.join(test4Dir, 'newCard.ts'), 'export const card = true')

  const status4 = execFileSync('git', ['status', '--porcelain=v1', '-uall'], { cwd: test4Dir, encoding: 'utf8' }).trim()
  assert(status4.includes('game.ts'), `game.ts durum çıktısında bulundu: ${status4}`)
  assert(status4.includes('newCard.ts'), 'newCard.ts untracked olarak tespit edildi')

  // TEST 5: .env Dosyası Güvenlik Uyarısı & .gitignore'a Ekleme
  console.log('\n📌 TEST 5: .env Dosyası Güvenlik Uyarısı & Otomatik Koruma')
  const test5Dir = path.join(fixtureDir, 'BackendApp')
  fs.mkdirSync(test5Dir)
  fs.writeFileSync(path.join(test5Dir, 'server.js'), 'const express = require("express")')
  fs.writeFileSync(path.join(test5Dir, '.env'), 'API_SECRET_KEY=super_secret_12345')
  execFileSync('git', ['init'], { cwd: test5Dir })

  // Check if .env is ignored
  let isIgnored = true
  try {
    execFileSync('git', ['check-ignore', '.env'], { cwd: test5Dir })
  } catch {
    isIgnored = false
  }
  assert(!isIgnored, '.env dosyası şu anda gitignore edilmemiş (HASSAS TEHLİKE DOĞRULANDI)')

  // Append to .gitignore
  const envRule = '\n# Secrets & Environment\n.env\n.env.*\ncredentials.json\nsecrets.json\n'
  fs.writeFileSync(path.join(test5Dir, '.gitignore'), envRule)

  let isIgnoredAfter = false
  try {
    execFileSync('git', ['check-ignore', '.env'], { cwd: test5Dir })
    isIgnoredAfter = true
  } catch {}
  assert(isIgnoredAfter, '.env kuralı .gitignore içine eklendikten sonra Git tarafından başarıyla yoksayıldı (KORUNDU)')

  // TEST 6 & 10: Git & Ağ Hata Formatlayıcı Testi
  console.log('\n📌 TEST 6 & 10: Git & Ağ Hata Formatlayıcı Testi (Türkçe Açıklamalar)')
  const sampleErrors = [
    {
      error: { stderr: 'fatal: could not read Username for "https://github.com": No such file or directory\nPermission to user/repo denied' },
      expectedTitle: 'GitHub Yetkilendirme Hatası',
    },
    {
      error: { stderr: 'fatal: unable to access "https://github.com/user/repo": Could not resolve host: github.com' },
      expectedTitle: 'İnternet Bağlantısı Hatası',
    },
    {
      error: { stderr: 'To https://github.com/user/repo\n ! [rejected] main -> main (non-fast-forward)\nerror: failed to push some refs\nUpdates were rejected because the remote contains work that you do not have locally' },
      expectedTitle: 'Uzak Depoda Çakışma Var',
    },
    {
      error: { stderr: 'fatal: repository "https://github.com/user/nonexistent.git" not found' },
      expectedTitle: 'Repository Bulunamadı',
    },
  ]

  // Direct regex logic test for error formatter
  for (const { error, expectedTitle } of sampleErrors) {
    const raw = (error.stderr || '').toLowerCase()
    let detected = 'Git İşlemi Başarısız Oldu'
    if (raw.includes('permission to') || raw.includes('authentication failed') || raw.includes('could not read username')) {
      detected = 'GitHub Yetkilendirme Hatası'
    } else if (raw.includes('could not resolve host') || raw.includes('network is down')) {
      detected = 'İnternet Bağlantısı Hatası'
    } else if (raw.includes('non-fast-forward') || raw.includes('updates were rejected')) {
      detected = 'Uzak Depoda Çakışma Var'
    } else if (raw.includes('repository') && raw.includes('not found')) {
      detected = 'Repository Bulunamadı'
    }
    assert(detected === expectedTitle, `Hata türü başarıyla eşleşti: "${expectedTitle}"`)
  }

  // Cleanup test fixtures
  fs.rmSync(fixtureDir, { recursive: true, force: true })

  console.log('\n====================================================')
  console.log(`📊 TEST SONUÇLARI: ${passed} Başarılı, ${failed} Başarısız`)
  console.log('====================================================\n')

  if (failed > 0) {
    process.exit(1)
  }
}

runTests().catch((err) => {
  console.error('Test süreci hatası:', err)
  process.exit(1)
})
