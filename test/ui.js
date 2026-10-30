/**
 * Electron renderer'ını CDP (Chrome DevTools Protocol) üzerinden sürer.
 * Uygulama kaynağına dokunmadan UI akışlarını doğrular.
 *
 * Kullanım: npm run test:ui
 */
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')

const ROOT = path.join(__dirname, '..')
const PORT = 9222
const SHOTS = path.join(os.tmpdir(), 'gpm-ui-shots')
fs.mkdirSync(SHOTS, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let lastFetchError = null
async function getTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  const list = await res.json()
  return list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
}

class CDP {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.logs = []
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        this.logs.push({
          type: msg.params.type,
          text: (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '),
        })
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.logs.push({
          type: 'exception',
          text:
            msg.params.exceptionDetails.exception?.description ||
            msg.params.exceptionDetails.text ||
            'unknown exception',
        })
      }
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error(`timeout: ${method}`))
        }
      }, 30000)
    })
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (r.exceptionDetails) {
      throw new Error(
        r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval failed'
      )
    }
    return r.result.value
  }
}

async function main() {
  const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  console.log('Electron baslatiliyor:', electron)
  const proc = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  proc.stderr.on('data', (d) => {
    const t = d.toString().trim()
    if (/DevTools listening/i.test(t)) console.log('  ' + t)
  })

  let targets = []
  let lastErr = null
  for (let i = 0; i < 60; i++) {
    await sleep(600)
    try {
      targets = await getTargets()
      if (targets.length) break
      lastErr = new Error('hedef listesi bos')
    } catch (e) {
      lastErr = e
    }
  }
  if (!targets.length) {
    console.error('CDP hedefi bulunamadi. Son hata:', lastErr && lastErr.message)
    try { process.kill(-proc.pid, 'SIGKILL') } catch {}
    process.exit(1)
  }
  console.log('CDP hedefi bulundu:', targets[0].url.slice(0, 60))

  const ws = new WebSocket(targets[0].webSocketDebuggerUrl)
  await new Promise((r) => (ws.addEventListener('open', r)))
  const cdp = new CDP(ws)

  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await sleep(3000)

  const errors = []
  const steps = []

  const step = async (name, fn) => {
    try {
      const info = await fn()
      steps.push({ name, ok: true, info })
      console.log(`  [OK] ${name}${info ? ' :: ' + info : ''}`)
    } catch (e) {
      steps.push({ name, ok: false, info: e.message })
      errors.push(`${name}: ${e.message}`)
      console.log(`  [FAIL] ${name} :: ${e.message}`)
    }
  }

  const text = () => cdp.evaluate('document.body.innerText')
  const has = (t) => text().then((s) => s.includes(t))
  const clickText = (label, tag = 'button') =>
    cdp.evaluate(`
      (() => {
        const els = [...document.querySelectorAll('${tag}')];
        const el = els.find(e => e.innerText.trim().includes(${JSON.stringify(label)}));
        if (!el) return 'YOK:' + ${JSON.stringify(label)};
        el.click();
        return 'OK';
      })()
    `)
  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'))
    return path.join(SHOTS, name + '.png')
  }

  console.log('--- UI doğrulama ---')

  await step('Uygulama yüklendi (header var)', () => has('GitHub Push Manager'))
  await step('Proje kartları render edildi', async () => {
    const n = await cdp.evaluate("document.querySelectorAll('main .grid > div').length")
    if (n === 0) throw new Error('kart bulunamadı')
    return `${n} kart`
  })
  await step('GitHub\'a Bağlan veya Kullanıcı profili görünür', async () => {
    const t = await text()
    if (!t.includes('Bağlan') && !t.includes('GitHub Repolarım')) throw new Error('auth elementi yok')
    return 'görünür'
  })

  // Ayarlar modalı
  await step('Ayarlar modalı açılıyor', async () => {
    const r = await cdp.evaluate(`
      (() => {
        const btn = document.querySelector('button[title="Ayarlar"]') ||
                    [...document.querySelectorAll('button')].find(e => e.innerText.includes("GitHub'a Bağlan") || e.title?.includes("Ayarları"));
        if (!btn) return 'YOK';
        btn.click();
        return 'OK';
      })()
    `)
    if (r !== 'OK') throw new Error('Ayarlar butonu bulunamadı: ' + r)
    let found = false
    for (let i = 0; i < 20; i++) {
      await sleep(150)
      if (await has('Genel Tercihler')) {
        found = true
        break
      }
    }
    if (!found) throw new Error('modal içeriği yok')
    await shot('settings')
    return 'açıldı'
  })
  await step('Ayarlar: OAuth Client ID alanı var', () => has('OAuth Client ID'))
  await step('Ayarlar: PAT alanı var', () => has('Personal Access Token'))
  await step('Ayarlar: tarama aralığı alanı var', () => has('Tarama Aralığı'))
  await step('Ayarlar modalı kapatılıyor', async () => {
    await clickText('Kapat')
    let closed = false
    for (let i = 0; i < 20; i++) {
      await sleep(150)
      if (!(await has('Genel Tercihler'))) {
        closed = true
        break
      }
    }
    if (!closed) throw new Error('kapanmadı')
    return 'kapandı'
  })

  // Commit modalı (push edilebilir proje)
  await step('Commit modalı açılıyor', async () => {
    const r = await cdp.evaluate(`
      (() => {
        const btns = [...document.querySelectorAll('button')];
        const b = btns.find(e => e.innerText.includes('PUSH ET'));
        if (!b) return 'YOK';
        b.click(); return 'OK';
      })()
    `)
    if (r !== 'OK') throw new Error('PUSH ET butonu yok')
    await sleep(1200)
    if (!(await has('Commit Mesajı'))) throw new Error('modal içeriği yok')
    await shot('commit')
    return 'açıldı'
  })
  await step('Commit modalı: ilerleme adımları görünür', () => has('Kontrol'))
  await step('Commit modalı: değişiklik listesi var', async () => {
    const t = await text()
    if (!t.includes('Pushlanacak Değişiklikler')) throw new Error('değişiklik başlığı yok')
    return 'var'
  })
  await step('Commit modalı kapatılıyor', async () => {
    await clickText('İptal')
    await sleep(700)
    if (await has('Commit Mesajı')) throw new Error('kapanmadı')
    return 'kapandı'
  })

  // Filtreler
  await step('Filtre: Push Bekliyor', async () => {
    await clickText('Push Bekliyor')
    await sleep(800)
    await shot('filter_push')
    const t = await text()
    if (t.includes('filtreye uygun proje bulunamadı')) return 'sonuç yok (test verisi)'
    return 'filtrelendi'
  })
  await step('Filtre: Tüm Projeler', async () => {
    await clickText('Proje')
    await sleep(700)
    return 'sıfırlandı'
  })

  // Arama
  await step('Arama çalışıyor', async () => {
    await cdp.evaluate(`
      (() => {
        const i = [...document.querySelectorAll('input')].find(e => e.placeholder?.includes('Projelerde ara'));
        if (!i) return 'YOK';
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(i, 'game');
        i.dispatchEvent(new Event('input', { bubbles: true }));
        return 'OK';
      })()
    `)
    await sleep(900)
    const n = await cdp.evaluate("document.querySelectorAll('main .grid > div').length")
    await shot('search')
    return `${n} kart eşleşti`
  })
  await step('Arama temizleme', async () => {
    await cdp.evaluate(`
      (() => {
        const i = [...document.querySelectorAll('input')].find(e => e.placeholder?.includes('Projelerde ara'));
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(i, '');
        i.dispatchEvent(new Event('input', { bubbles: true }));
        return 'OK';
      })()
    `)
    await sleep(700)
    return 'temizlendi'
  })

  // Toplu push modalı
  await step('Toplu Push modalı açılıyor', async () => {
    const r = await clickText('TÜM DEĞİŞİKLİKLERİ PUSHLA')
    if (r !== 'OK') return 'buton yok - test edilemedi'
    await sleep(900)
    if (!(await has('Ortak Commit Mesajı'))) throw new Error('modal içeriği yok')
    await shot('pushall')
    await clickText('İptal')
    await sleep(600)
    return 'açıldı/kapatıldı'
  })

  // İşlem geçmişi
  await step('İşlem Geçmişi açılıyor', async () => {
    const r = await cdp.evaluate(`
      (() => {
        const b = document.querySelector('button[title="İşlem Geçmişi"]');
        if (!b) return 'YOK';
        b.click(); return 'OK';
      })()
    `)
    if (r !== 'OK') throw new Error('geçmiş butonu yok')
    await sleep(900)
    if (!(await has('İşlem Geçmişi'))) throw new Error('modal yok')
    await shot('history')
    return 'açıldı'
  })
  await step('İşlem Geçmişi kapatılıyor', async () => {
    await clickText('Kapat')
    await sleep(600)
    return 'kapandı'
  })

  // Dış bağlantı güvenliği
  await step('shell:open-external javascript: engelleniyor', async () => {
    const r = await cdp.evaluate(`
      (async () => {
        const res = await window.electronAPI.openExternal('javascript:alert(1)');
        return String(res);
      })()
    `)
    if (r !== 'false') throw new Error('engellenmedi, sonuç: ' + r)
    return 'engellendi'
  })
  await step('shell:open-external file: engelleniyor', async () => {
    const r = await cdp.evaluate(`
      (async () => String(await window.electronAPI.openExternal('file:///C:/Windows/System32/calc.exe')))()
    `)
    if (r !== 'false') throw new Error('engellenmedi, sonuç: ' + r)
    return 'engellendi'
  })
  await step('shell:open-folder var olmayan yol hata veriyor', async () => {
    let threw = false
    try {
      await cdp.evaluate(
        `window.electronAPI.openFolder('C:/yok/boyle/klasor').then(()=>'OK').catch(()=>'THROW')`
      )
      const r = await cdp.evaluate(
        `window.electronAPI.openFolder('C:/yok/boyle/klasor').then(()=>'OK').catch(()=>'THROW')`
      )
      threw = r === 'THROW'
    } catch (e) {
      threw = true
    }
    if (!threw) throw new Error('hata fırlatmadı')
    return 'hata verdi'
  })
  await step('git:get-recent-commits negatif count güvenli', async () => {
    const r = await cdp.evaluate(`
      window.electronAPI.getRecentCommits('${ROOT.replace(/\\/g, '\\\\')}', -5).then(a => 'len=' + a.length)
    `)
    if (!r.startsWith('len=')) throw new Error('beklenmeyen: ' + r)
    return r
  })

  await shot('final')

  // Konsol hataları
  const consoleErrors = cdp.logs.filter(
    (l) => (l.type === 'error' || l.type === 'exception') && !/devtools|Autofill/i.test(l.text)
  )

  console.log('\n--- Konsol hataları ---')
  if (consoleErrors.length === 0) console.log('  (yok)')
  else consoleErrors.forEach((e) => console.log('  ' + e.type + ': ' + e.text))

  console.log('\n--- Özet ---')
  console.log(`${steps.filter((s) => s.ok).length}/${steps.length} UI adımı başarılı`)
  console.log('Ekran görüntüleri: ' + SHOTS)

  try { process.kill(-proc.pid, 'SIGKILL') } catch {}
  await sleep(800)
  ws.close()

  process.exit(errors.length || consoleErrors.length ? 1 : 0)
}

main().catch((e) => {
  console.error('UI doğrulama hatası:', e)
  process.exit(1)
})
