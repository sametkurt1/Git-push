const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')

function cleanDir(dirPath) {
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true })
  }
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  const entries = fs.readdirSync(src, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath)
    } else {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

console.log('[package-portable] Cleaning dist, release, and portable...')
cleanDir(path.join(ROOT, 'dist'))
cleanDir(path.join(ROOT, 'release'))
cleanDir(path.join(ROOT, 'portable'))

console.log('[package-portable] Compiling application (tsc + vite build)...')
execSync('npm run compile', { cwd: ROOT, stdio: 'inherit', shell: true })

console.log('[package-portable] Running electron-builder --win zip...')
execSync('npx electron-builder --win zip', { cwd: ROOT, stdio: 'inherit', shell: true })

const releaseDir = path.join(ROOT, 'release')
const unpackedDir = path.join(releaseDir, 'win-unpacked')
const portableDir = path.join(ROOT, 'portable')
const targetAppDir = path.join(portableDir, 'GitHub Push Manager')

if (!fs.existsSync(unpackedDir)) {
  console.error('[package-portable] Error: release/win-unpacked not found!')
  process.exit(1)
}

console.log('[package-portable] Copying win-unpacked to portable/GitHub Push Manager...')
copyDirRecursive(unpackedDir, targetAppDir)

// Remove any installer artifacts from the unpacked output
const elevateExe = path.join(targetAppDir, 'resources', 'elevate.exe')
if (fs.existsSync(elevateExe)) {
  fs.rmSync(elevateExe, { force: true })
  console.log('[package-portable] Removed installer helper: elevate.exe')
}

// Move zip files to portable/
const files = fs.readdirSync(releaseDir)
for (const file of files) {
  if (file.endsWith('.zip')) {
    const srcZip = path.join(releaseDir, file)
    const destZip = path.join(portableDir, file)
    fs.renameSync(srcZip, destZip)
    console.log(`[package-portable] Moved ${file} to portable/`)
  }
}

console.log('[package-portable] Removing release directory...')
cleanDir(releaseDir)

console.log('[package-portable] Done! Portable app is ready in portable/GitHub Push Manager')
