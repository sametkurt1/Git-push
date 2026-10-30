const { spawn } = require('child_process')
const http = require('http')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const PORT = 9225
const EXE = path.join(ROOT, 'portable', 'GitHub Push Manager', 'GitHub Push Manager.exe')

function checkTarget() {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${PORT}/json`, (res) => {
      let data = ''
      res.on('data', (c) => { data += c })
      res.on('end', () => {
        try {
          const list = JSON.parse(data)
          resolve(list.length > 0)
        } catch {
          resolve(false)
        }
      })
    }).on('error', reject)
  })
}

async function measure() {
  const startTime = Date.now()
  const proc = spawn(EXE, [`--remote-debugging-port=${PORT}`], {
    cwd: path.dirname(EXE),
    stdio: 'ignore',
    detached: true,
  })

  let readyTime = null
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 100))
    try {
      const ready = await checkTarget()
      if (ready) {
        readyTime = Date.now() - startTime
        break
      }
    } catch {
      // connecting
    }
  }

  try {
    proc.kill()
  } catch {}

  if (readyTime !== null) {
    console.log(`[measure-startup] Application window ready in ${readyTime}ms (~${(readyTime / 1000).toFixed(2)}s)`)
  } else {
    console.log('[measure-startup] Timeout waiting for application window')
  }
}

measure().catch(console.error)
