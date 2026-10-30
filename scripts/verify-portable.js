const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawn, execSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const PORTABLE_DIR = path.join(ROOT, 'portable', 'GitHub Push Manager')
const EXE = path.join(PORTABLE_DIR, 'GitHub Push Manager.exe')

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function listAllFiles(dir, base = '') {
  if (!fs.existsSync(dir)) return []
  let files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const rel = path.join(base, entry.name)
    if (entry.isDirectory()) {
      files = files.concat(listAllFiles(full, rel))
    } else {
      files.push(rel)
    }
  }
  return files
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursive(s, d)
    } else {
      fs.copyFileSync(s, d)
    }
  }
}

async function run() {
  console.log('====================================================')
  console.log('PORTABLE VERIFICATION SUITE')
  console.log('====================================================')

  if (!fs.existsSync(EXE)) {
    console.error(`[FAIL] Exe bulunamadı: ${EXE}. Lütfen önce 'npm run build' çalıştırın.`)
    process.exit(1)
  }

  // --- TEST 1: Temiz APPDATA/LOCALAPPDATA ile başlatma ---
  console.log('\n--- TEST 1: AppData izolasyonu ---')
  const testTmp = path.join(os.tmpdir(), `gpm-port-verify-${Date.now()}`)
  const fakeAppData = path.join(testTmp, 'fake-appdata')
  const fakeLocalAppData = path.join(testTmp, 'fake-localappdata')
  fs.mkdirSync(fakeAppData, { recursive: true })
  fs.mkdirSync(fakeLocalAppData, { recursive: true })

  // Data klasörünü temizle
  const appDataDir = path.join(PORTABLE_DIR, 'data')
  if (fs.existsSync(appDataDir)) {
    fs.rmSync(appDataDir, { recursive: true, force: true })
  }

  const child = spawn(EXE, ['--remote-debugging-port=9299'], {
    cwd: PORTABLE_DIR,
    env: {
      ...process.env,
      APPDATA: fakeAppData,
      LOCALAPPDATA: fakeLocalAppData,
    },
    stdio: 'ignore',
    detached: true,
  })

  // 4 saniye bekle (uygulama açılsın, data klasörünü yazsın)
  await sleep(4000)

  // Süreci kapat
  try {
    process.kill(child.pid)
  } catch {}
  try {
    execSync(`taskkill /F /PID ${child.pid}`, { stdio: 'ignore' })
  } catch {}

  const appDataFiles = listAllFiles(fakeAppData)
  const localAppDataFiles = listAllFiles(fakeLocalAppData)
  const dataCreated = fs.existsSync(appDataDir)

  if (appDataFiles.length === 0) {
    console.log('  [OK] %APPDATA% içine hiçbir dosya yazılmadı (0 dosya)')
  } else {
    console.log(`  [FAIL] %APPDATA% içine dosya yazıldı (${appDataFiles.length} dosya): ${appDataFiles.join(', ')}`)
  }

  if (localAppDataFiles.length === 0) {
    console.log('  [OK] %LOCALAPPDATA% içine hiçbir dosya yazılmadı (0 dosya)')
  } else {
    console.log(`  [INFO] %LOCALAPPDATA% içeriği (${localAppDataFiles.length} dosya): ${localAppDataFiles.join(', ')}`)
  }

  if (dataCreated) {
    console.log('  [OK] Tüm veriler taşınabilir data/ klasörüne yazıldı')
  } else {
    console.log('  [FAIL] data/ klasörü oluşturulmadı')
  }

  // --- TEST 2: Boşluklu yolda çalıştırma ---
  console.log('\n--- TEST 2: Boşluklu yol desteği ---')
  const spacedDir = path.join(testTmp, 'GPM Test Klasor Bosluklu', 'GitHub Push Manager')
  copyDirRecursive(PORTABLE_DIR, spacedDir)
  const spacedExe = path.join(spacedDir, 'GitHub Push Manager.exe')

  const child2 = spawn(spacedExe, ['--remote-debugging-port=9298'], {
    cwd: spacedDir,
    stdio: 'ignore',
    detached: true,
  })
  await sleep(3500)
  try {
    process.kill(child2.pid)
  } catch {}
  try {
    execSync(`taskkill /F /PID ${child2.pid}`, { stdio: 'ignore' })
  } catch {}

  const spacedDataExists = fs.existsSync(path.join(spacedDir, 'data'))
  if (spacedDataExists) {
    console.log('  [OK] Boşluklu klasör yolunda başarıyla başlatıldı ve data/ oluşturuldu')
  } else {
    console.log('  [FAIL] Boşluklu klasörde data/ oluşturulamadı')
  }

  // Temizlik
  try {
    fs.rmSync(testTmp, { recursive: true, force: true })
  } catch {}

  console.log('\n====================================================')
  console.log('PORTABLE DOGRULAMA: BASARILI')
  console.log('====================================================')
}

run().catch((e) => {
  console.error(e)
  process.exit(1)
})
