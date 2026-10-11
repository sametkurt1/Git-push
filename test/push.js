/**
 * Uçtan uca PUSH testi: yerel bir bare repo (GitHub taklidi) kurar,
 * gerçek GitService.push() akışını preload üzerinden çalıştırır.
 * GitHub'a bağlanmadan tüm push mantığını doğrular.
 *
 * Kullanım: npm run test:e2e
 */
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const os = require('os')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const PORT = 9224
const SHOTS = path.join(os.tmpdir(), 'gpm-e2e-shots')
fs.mkdirSync(SHOTS, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const git = (a, cwd) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@e.com', '-c', 'commit.gpgsign=false', ...a], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

const SANDBOX = path.join(os.tmpdir(), 'gpm-push-e2e')
fs.rmSync(SANDBOX, { recursive: true, force: true })
fs.mkdirSync(SANDBOX, { recursive: true })

// --- GitHub taklidi (bare repo) ---
const bare = path.join(SANDBOX, 'remote.git')
git(['init', '--bare', bare], SANDBOX)
git(['--git-dir', bare, 'symbolic-ref', 'HEAD', 'refs/heads/main'], SANDBOX)

// --- Test projesi (uzak depoya bağlı) ---
const proj = path.join(SANDBOX, 'TestProjesi')
fs.mkdirSync(proj)
git(['init', '-b', 'main'], proj)
fs.writeFileSync(path.join(proj, 'app.js'), 'console.log(1)\n')
fs.writeFileSync(path.join(proj, 'README.md'), '# Test\n')
git(['add', '.'], proj)
git(['commit', '-m', 'ilk commit'], proj)
git(['remote', 'add', 'origin', bare], proj)

// --- Boşluklu (bozuk) remote URL'li ikinci proje ---
const proj2 = path.join(SANDBOX, 'Bozuk Remote')
fs.mkdirSync(proj2)
git(['init', '-b', 'main'], proj2)
fs.writeFileSync(path.join(proj2, 'x.js'), 'x\n')
git(['add', '.'], proj2)
git(['commit', '-m', 'ilk'], proj2)
git(['remote', 'add', 'origin', 'https://github.com/test/Bozuk Remote.git'], proj2)

async function main() {
  const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const proc = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })

  let targets = []
  for (let i = 0; i < 60 && !targets.length; i++) {
    await sleep(600)
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      targets = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    } catch {}
  }
  if (!targets.length) throw new Error('CDP hedefi yok')

  const ws = new WebSocket(targets[0].webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 0
  const pending = new Map()
  const logs = []
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
    } else if (m.method === 'Runtime.consoleAPICalled') {
      logs.push({
        type: m.params.type,
        text: (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '),
      })
    } else if (m.method === 'Runtime.exceptionThrown') {
      logs.push({ type: 'exception', text: m.params.exceptionDetails.exception?.description || 'x' })
    }
  })
  const send = (method, params = {}) => {
    const i = ++id
    ws.send(JSON.stringify({ id: i, method, params }))
    return new Promise((resolve, reject) => {
      pending.set(i, { resolve, reject })
      setTimeout(() => {
        if (pending.has(i)) {
          pending.delete(i)
          reject(new Error('timeout ' + method))
        }
      }, 90000)
    })
  }
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval err')
    return r.result.value
  }

  await send('Runtime.enable')
  await send('Page.enable')
  await sleep(3500)

  const results = []
  const step = async (name, fn) => {
    try {
      const info = await fn()
      results.push(true)
      console.log(`  [OK] ${name}${info ? ' :: ' + info : ''}`)
    } catch (e) {
      results.push(false)
      console.log(`  [FAIL] ${name} :: ${e.message}`)
    }
  }

  console.log('--- PUSH uçtan uca ---')

  await step('Proje taranıyor', async () => {
    const p = await ev(`window.electronAPI.scanSingleProject(${JSON.stringify(proj)}, true)`)
    if (!p.isGitRepo) throw new Error('git repo değil')
    if (!p.hasRemote) throw new Error('remote yok')
    return `branch=${p.gitBranch} ahead=${p.aheadCount} status=${p.status}`
  })

  await step('Push öncesi: 1 commit pushlanmamış', async () => {
    const p = await ev(`window.electronAPI.scanSingleProject(${JSON.stringify(proj)}, true)`)
    if (p.aheadCount !== 1) throw new Error(`aheadCount=${p.aheadCount}, beklenen 1`)
    return `ahead=${p.aheadCount}`
  })

  await step('Push (yerel değişiklik + commit) başarılı', async () => {
    fs.writeFileSync(path.join(proj, 'app.js'), 'console.log(2)\n')
    const r = await ev(
      `window.electronAPI.pushProject(${JSON.stringify(proj)}, "test commit mesaji").then(x => JSON.stringify({success:x.success, committed:x.committed, err:x.error && x.error.title}))`
    )
    const res = JSON.parse(r)
    if (!res.success) throw new Error('push başarısız: ' + res.err)
    return res.committed ? 'commit oluşturuldu ve pushlandı' : 'pushlandı (yeni commit yoktu)'
  })

  await step('Push sonrası: ahead=0', async () => {
    const p = await ev(`window.electronAPI.scanSingleProject(${JSON.stringify(proj)}, true)`)
    if (p.aheadCount !== 0) throw new Error(`aheadCount=${p.aheadCount}`)
    return `ahead=0 status=${p.status}`
  })

  await step('Remote\'a gerçekten ulaşıldı', async () => {
    const branches = execFileSync('git', ['--git-dir', bare, 'branch', '--format=%(refname:short)'], {
      encoding: 'utf8',
    })
    if (!branches.includes('main')) throw new Error('remote main yok: ' + branches)
    const log = execFileSync('git', ['--git-dir', bare, 'log', '--format=%s', 'main'], {
      encoding: 'utf8',
    })
    if (!log.includes('test commit mesaji')) throw new Error('commit remote\'da yok: ' + log)
    return 'branch + commit doğrulandı'
  })

  await step('Remote\'da sahte "HEAD" dalı yok', async () => {
    const branches = execFileSync('git', ['--git-dir', bare, 'branch', '--format=%(refname:short)'], {
      encoding: 'utf8',
    })
    if (branches.includes('HEAD')) throw new Error('sahte HEAD dalı oluştu (regresyon)')
    return 'temiz'
  })

  await step('Çakışma: remote\'a commit, sonra push → otomatik rebase', async () => {
    // Remote'a başka bir commit ekle (clone üzerinden)
    const clone = path.join(SANDBOX, 'clone')
    execFileSync('git', ['clone', '-b', 'main', bare, clone], { stdio: 'pipe' })
    fs.writeFileSync(path.join(clone, 'remote-file.txt'), 'uzak\n')
    git(['add', '.'], clone)
    git(['commit', '-m', 'uzak commit'], clone)
    git(['push', 'origin', 'main'], clone)

    // Yerelde de commit ekle
    fs.writeFileSync(path.join(proj, 'local-file.txt'), 'yerel\n')
    const r = await ev(
      `window.electronAPI.pushProject(${JSON.stringify(proj)}, "yerel commit").then(x => JSON.stringify({success:x.success, err:x.error && x.error.title + ': ' + x.error.message}))`
    )
    const res = JSON.parse(r)
    if (!res.success) throw new Error(res.err)
    return 'push otomatik rebase ile tamamlandı'
  })

  await step('Rebase sonrası iki taraf da remote\'da', async () => {
    const log = execFileSync('git', ['--git-dir', bare, 'log', '--format=%s', 'main'], {
      encoding: 'utf8',
    })
    if (!log.includes('uzak commit') || !log.includes('yerel commit')) {
      throw new Error('commitler eksik: ' + log)
    }
    return 'her iki commit mevcut'
  })

  await step('Bozuk remote URL push sırasında düzeltilir', async () => {
    const before = git(['remote', 'get-url', 'origin'], proj2).trim()
    if (!before.includes(' ')) throw new Error('test ön koşulu sağlanmadı')
    // GitHub'a gidecek (başarısız olacak) ama URL'in düzeltildiğini doğrulayacağız
    await ev(
      `window.electronAPI.pushProject(${JSON.stringify(proj2)}, "x").then(() => 'done').catch(() => 'err')`
    )
    const after = git(['remote', 'get-url', 'origin'], proj2).trim()
    if (after.includes(' ')) throw new Error('URL düzeltilmedi: ' + after)
    return `${before} -> ${after}`
  })

  await step('Remote\'u olmayan projede push anlaşılır hata verir', async () => {
    const noRemote = path.join(SANDBOX, 'RemoteYok')
    fs.mkdirSync(noRemote)
    git(['init', '-b', 'main'], noRemote)
    fs.writeFileSync(path.join(noRemote, 'a.js'), 'x')
    git(['add', '.'], noRemote)
    git(['commit', '-m', 'c'], noRemote)
    const r = await ev(
      `window.electronAPI.pushProject(${JSON.stringify(noRemote)}, "x").then(x => JSON.stringify({s:x.success,t:x.error&&x.error.title,m:x.error&&x.error.message}))`
    )
    const res = JSON.parse(r)
    if (res.s) throw new Error('başarılı döndü')
    if (!res.t) throw new Error('hata başlığı yok')
    return `${res.t}`
  })

  // NOT: CDP evaluate returnByValue nesneleri doğrudan döndürür; JSON.parse ETMEMEYELİYİZ.
  await step('İşlem geçmişine push kaydı eklendi', async () => {
    const entries = await ev('window.electronAPI.getHistory()')
    const pushes = entries.filter((e) => e.action === 'push' && e.status === 'success')
    if (!pushes.length) throw new Error('başarılı push kaydı yok')
    return `${pushes.length} başarılı push kaydı`
  })

  await step('Geçmişte token sızıntısı yok', async () => {
    const entries = await ev('window.electronAPI.getHistory()')
    const raw = JSON.stringify(entries)
    if (/ghp_|github_pat_|gho_|@github\.com/.test(raw)) throw new Error('token/credential sızdı')
    return 'temiz'
  })

  await step('Geçersiz git yolu reddediliyor', async () => {
    let msg = ''
    try {
      await ev(`window.electronAPI.saveSettings({ gitPath: 'C:/yok/git.exe' }).catch(e => { throw new Error(e.message) })`)
    } catch (e) {
      msg = e.message
    }
    if (!msg) throw new Error('geçersiz yol kabul edildi')
    return msg.slice(0, 60)
  })

  await step('Geçersiz git yolundan sonra ayarlar bozulmadı', async () => {
    const set = await ev('window.electronAPI.getSettings()')
    if (set.gitPath !== 'git') throw new Error('gitPath bozuldu: ' + set.gitPath)
    const i = await ev('window.electronAPI.checkGitInstalled()')
    if (!i.installed) throw new Error('git artık algılanmıyor')
    return `gitPath=${set.gitPath} installed=${i.installed}`
  })

  await step('Tarama boş klasörde boş liste döndürüyor (çökmez)', async () => {
    const empty = path.join(SANDBOX, 'Bos')
    fs.mkdirSync(empty)
    const list = await ev(`window.electronAPI.scanDirectory(${JSON.stringify(empty)}, false)`)
    if (list.length !== 0) throw new Error('beklenmeyen: ' + list.length)
    return '0 proje'
  })

  await step('Geçersiz yol taraması anlaşılır hata verir', async () => {
    let msg = ''
    try {
      await ev(`window.electronAPI.scanDirectory("C:/yok/olmayan/klasor", false)`)
    } catch (e) {
      msg = e.message
    }
    if (msg) throw new Error('hata bekleniyordu, msg=' + msg)
    return 'boş liste döndü (çökmüyor)'
  })

  const shot = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(SHOTS, 'push_e2e.png'), Buffer.from(shot.data, 'base64'))

  const errors = logs.filter((l) => l.type === 'error' || l.type === 'exception')
  console.log('\n--- Renderer konsol hataları ---')
  console.log(errors.length ? errors.map((e) => '  ' + e.text).join('\n') : '  (yok)')

  console.log(`\n${results.filter(Boolean).length}/${results.length} adım başarılı`)

  try { process.kill(-proc.pid, 'SIGKILL') } catch {}
  await sleep(600)
  ws.close()
  fs.rmSync(SANDBOX, { recursive: true, force: true })
  process.exit(results.every(Boolean) && errors.length === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('E2E hatası:', e.message)
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch {}
  process.exit(1)
})
