/**
 * Test suite için giriş noktası.
 * `npm run build` sırasında `dist-electron/test-entry.cjs` olarak derlenir ve
 * `test/suite.js` tarafından gerçek uygulama kodunu test etmek için kullanılır.
 *
 * Burada mantık YOK - sadece modülleri dışa aktarırız ki testler kaynak kodu
 * doğrudan çalıştırsın (kopyalanmış/eski mantığı test etme hatasına düşmemek için).
 */
export { GitService, GITHUB_FILE_LIMIT_BYTES } from '../src/main/gitService'
export { GitHubService } from '../src/main/githubService'
export { ProjectScanner } from '../src/main/projectScanner'
export { toPortablePath, fromPortablePath } from '../src/main/portablePaths'
export * from '../src/shared/types'
