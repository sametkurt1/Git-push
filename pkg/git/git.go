package git

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/samet/github-push-manager/pkg/models"
	"github.com/samet/github-push-manager/pkg/platform"
)

const (
	// DefaultFileLimitBytes is GitHub's hard file size limit (100 MB).
	DefaultFileLimitBytes int64 = 100 * 1024 * 1024
	// DefaultTimeout is the standard timeout for local git operations.
	DefaultTimeout = 60 * time.Second
	// NetworkTimeout is the extended timeout for push/fetch/clone operations.
	NetworkTimeout = 180 * time.Second
)

// Sentinel errors for clear caller inspection via errors.Is.
var (
	ErrGitNotFound      = errors.New("git aracı sistemde bulunamadı")
	ErrNotGitRepo       = errors.New("geçerli bir Git deposu değil")
	ErrDetachedHEAD     = errors.New("HEAD ayrılmış (detached HEAD) durumda")
	ErrNoCommits        = errors.New("depoda henüz hiç commit bulunmuyor")
	ErrNoRemote         = errors.New("uzak depo (remote) tanımlı değil")
	ErrConflict         = errors.New("birleştirme/rebase çakışması (conflict) tespit edildi")
	ErrDirtyWorkingTree = errors.New("çalışma dizininde commit'lenmemiş değişiklikler var")
	ErrRepoBusy         = errors.New("depo üzerinde başka bir Git işlemi devam ediyor")
)

// ConflictError provides exact conflicted file paths when merge/rebase conflicts occur.
type ConflictError struct {
	Files   []string
	Aborted bool
	Err     error
}

func (e *ConflictError) Error() string {
	fileList := "bilinmeyen dosyalar"
	if len(e.Files) > 0 {
		fileList = strings.Join(e.Files, ", ")
	}
	if e.Aborted {
		return fmt.Sprintf("çakışma (CONFLICT) nedeniyle işlem güvenli şekilde geri alınıp durduruldu; çakışan dosyalar: %s", fileList)
	}
	return fmt.Sprintf("çözümlenmemiş çakışma (CONFLICT) mevcut, işlem durduruldu; çakışan dosyalar: %s", fileList)
}

func (e *ConflictError) Unwrap() []error {
	if e.Err != nil {
		return []error{ErrConflict, e.Err}
	}
	return []error{ErrConflict}
}

var (
	reURLCreds         = regexp.MustCompile(`(?i)(https?://)[^\s/@]+@([^\s/]+)`)
	reXAccessToken     = regexp.MustCompile(`x-access-token:[^@\s"']+@`)
	reAuthBasic        = regexp.MustCompile(`(?i)AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+`)
	reBearerToken      = regexp.MustCompile(`(?i)Bearer\s+[A-Za-z0-9._-]+`)
	reGitHubToken      = regexp.MustCompile(`(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}`)
	reBranchAB         = regexp.MustCompile(`\+(\d+)\s+-(\d+)`)
	reWritingObjects   = regexp.MustCompile(`Writing objects:\s+(\d+)%`)
	reReceivingObjects = regexp.MustCompile(`Receiving objects:\s+(\d+)%`)
	reWhitespace       = regexp.MustCompile(`\s+`)
	reInvalidRepoChars = regexp.MustCompile(`[^a-zA-Z0-9._-]`)
	reMultiDash        = regexp.MustCompile(`-{2,}`)
	reConflictInFile   = regexp.MustCompile(`(?i)CONFLICT\s*\([^)]+\):\s*(?:Merge conflict in|.*?\bin)\s+(.+)$`)
	reConflictDelFile  = regexp.MustCompile(`(?i)CONFLICT\s*\([^)]+\):\s*(.+?)\s+deleted in\b`)

	oversizedSkipDirs = map[string]bool{
		".git": true, "node_modules": true, "vendor": true, "target": true,
		"bin": true, "obj": true, ".venv": true, "venv": true, "env": true,
		"dist": true, "build": true, "out": true, ".next": true, ".nuxt": true,
		".cache": true, "__pycache__": true,
	}

	sensitiveConfigExts = map[string]bool{
		"": true, ".json": true, ".yaml": true, ".yml": true, ".toml": true,
		".ini": true, ".conf": true, ".cfg": true, ".env": true, ".txt": true,
		".xml": true, ".properties": true, ".plist": true, ".csv": true, ".dat": true,
	}

	rootSensitiveCandidates = []string{
		".env", ".env.local", ".env.production", ".env.development",
		".env.test", "credentials.json", "secrets.json", "client_secret.json",
		".npmrc", "id_rsa",
	}

	stackGitIgnoreRules = map[models.TechStack]string{
		models.StackNodeJS:  "# Node.js\nnode_modules/\n.pnp\n.pnp.js\ndist/\nbuild/\nout/\n.next/\n.nuxt/\ncoverage/\n.cache/\n.vscode/\n.idea/\n",
		models.StackPython:  "# Python\n__pycache__/\n*.py[cod]\n*$py.class\nvenv/\n.venv/\nenv/\ndist/\n*.egg-info/\n.pytest_cache/\n",
		models.StackGo:      "# Go\n*.exe\n*.exe~\n*.dll\n*.so\n*.dylib\nbin/\n",
		models.StackRust:    "# Rust\n/target/\n",
		models.StackDotNet:  "# .NET\nbin/\nobj/\n*.user\n*.suo\n.vs/\n",
		models.StackJava:    "# Java\ntarget/\nbuild/\n.gradle/\n*.class\n*.jar\n*.war\n.idea/\n",
		models.StackPHP:     "# PHP\nvendor/\n.phpunit.result.cache\n",
		models.StackRuby:    "# Ruby\nvendor/bundle/\n.bundle/\n*.gem\n",
		models.StackFlutter: "# Dart / Flutter\n.dart_tool/\n.packages\nbuild/\n.flutter-plugins\n.flutter-plugins-dependencies\n",
		models.StackDart:    "# Dart / Flutter\n.dart_tool/\n.packages\nbuild/\n",
	}
)

const commonSecurityGitIgnore = `
# Environment variables & secrets (CRITICAL)
.env
.env.*
!.env.example
!.env.sample
*.local
credentials.json
secrets.json
client_secret*.json
*.pem
*.key
*.pfx
id_rsa*
.npmrc

# Logs & OS temporary files
*.log
npm-debug.log*
yarn-debug.log*
pnpm-debug.log*
.DS_Store
Thumbs.db
desktop.ini
`

// repoLock serializes operations on the same repository to prevent .git/index.lock collisions.
type repoLock struct {
	ch chan struct{}
}

func newRepoLock() *repoLock { return &repoLock{ch: make(chan struct{}, 1)} }

func (l *repoLock) TryLock() bool {
	select {
	case l.ch <- struct{}{}:
		return true
	default:
		return false
	}
}

func (l *repoLock) Lock(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	select {
	case l.ch <- struct{}{}:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("%w: %v", ErrRepoBusy, ctx.Err())
	}
}

func (l *repoLock) Unlock() {
	select {
	case <-l.ch:
	default:
	}
}

// Service encapsulates Windows Git CLI operations with safe argument isolation and per-repo locking.
type Service struct {
	gitPath     string
	binMu       sync.RWMutex
	resolvedBin string
	repoLocksMu sync.Mutex
	repoLocks   map[string]*repoLock
}

// NewService creates a new GitService.
func NewService(customGitPath string) *Service {
	p := strings.TrimSpace(customGitPath)
	if p == "" {
		p = "git"
	}
	return &Service{
		gitPath:   p,
		repoLocks: make(map[string]*repoLock),
	}
}

func (s *Service) getRepoLock(projectPath string) *repoLock {
	clean := filepath.Clean(strings.TrimSpace(projectPath))
	if abs, err := filepath.Abs(clean); err == nil {
		clean = abs
	}
	key := normalizeLockKey(clean)

	s.repoLocksMu.Lock()
	defer s.repoLocksMu.Unlock()
	lock, ok := s.repoLocks[key]
	if !ok {
		lock = newRepoLock()
		s.repoLocks[key] = lock
	}
	return lock
}

// TryLockRepo attempts a non-blocking lock on the repository path.
func (s *Service) TryLockRepo(projectPath string) (func(), bool) {
	lock := s.getRepoLock(projectPath)
	if !lock.TryLock() {
		return nil, false
	}
	return lock.Unlock, true
}

func (s *Service) lockRepo(ctx context.Context, projectPath string) (func(), error) {
	lock := s.getRepoLock(projectPath)
	if err := lock.Lock(ctx); err != nil {
		return nil, err
	}
	return lock.Unlock, nil
}

// ValidateGitBinary resolves and caches the git executable via PATH and standard OS install directories.
func (s *Service) ValidateGitBinary() (string, error) {
	s.binMu.RLock()
	cached := s.resolvedBin
	s.binMu.RUnlock()
	if cached != "" {
		return cached, nil
	}

	candidate := strings.TrimSpace(s.gitPath)
	if candidate == "" || platform.IsForeignAbsolutePath(candidate) {
		candidate = "git"
	}

	resolved, err := exec.LookPath(candidate)
	if err != nil && strings.EqualFold(candidate, "git") {
		for _, c := range fallbackGitPaths() {
			if c != "" {
				if info, stErr := os.Stat(c); stErr == nil && !info.IsDir() {
					resolved, err = c, nil
					break
				}
			}
		}
	}
	if err != nil {
		return "", fmt.Errorf("%w (%q). Lütfen Git'i yükleyin ve PATH ortam değişkenine ekleyin: %v", ErrGitNotFound, s.gitPath, err)
	}

	s.binMu.Lock()
	s.resolvedBin = resolved
	s.binMu.Unlock()
	return resolved, nil
}

// SanitizeOutput scrubs sensitive credentials from console/log output.
func (s *Service) SanitizeOutput(text string) string {
	if text == "" {
		return ""
	}
	out := reURLCreds.ReplaceAllString(text, "${1}***@${2}")
	out = reXAccessToken.ReplaceAllString(out, "x-access-token:***@")
	out = reAuthBasic.ReplaceAllString(out, "AUTHORIZATION: basic ***")
	out = reBearerToken.ReplaceAllString(out, "Bearer ***")
	out = reGitHubToken.ReplaceAllStringFunc(out, func(match string) string {
		if len(match) > 8 {
			return match[:4] + "***"
		}
		return "***"
	})
	return out
}

// BuildAuthConfig returns secret-free CLI args and environment variables that authenticate
// Git HTTPS requests to github.com without exposing tokens in argv or .git/config.
func (s *Service) BuildAuthConfig(token, username, remoteURL string) ([]string, map[string]string) {
	tok := strings.TrimSpace(token)
	if tok == "" {
		return nil, nil
	}

	u, err := url.Parse(strings.TrimSpace(remoteURL))
	if err != nil {
		return nil, nil
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "https" && scheme != "http") || !strings.EqualFold(u.Hostname(), "github.com") {
		return nil, nil
	}

	user := strings.TrimSpace(username)
	if user == "" {
		user = "x-access-token"
	}

	scopeURL := fmt.Sprintf("%s://%s/", scheme, strings.ToLower(u.Host))
	auth := base64.StdEncoding.EncodeToString([]byte(user + ":" + tok))

	return []string{"-c", "credential.helper="}, map[string]string{
		"GIT_CONFIG_COUNT":   "1",
		"GIT_CONFIG_KEY_0":   fmt.Sprintf("http.%s.extraHeader", scopeURL),
		"GIT_CONFIG_VALUE_0": "AUTHORIZATION: basic " + auth,
	}
}

// ExecOptions specifies execution controls for git commands.
type ExecOptions struct {
	Timeout   time.Duration
	Stdin     io.Reader
	OnStderr  func(line string)
	ExtraEnv  map[string]string
	RawStdout bool
}

// Exec executes a git command safely using os/exec with argument slices.
func (s *Service) Exec(ctx context.Context, dir string, args []string, opts *ExecOptions) (string, string, error) {
	return s.execUnlocked(ctx, dir, args, opts)
}

func (s *Service) execUnlocked(ctx context.Context, dir string, args []string, opts *ExecOptions) (string, string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if opts == nil {
		opts = &ExecOptions{Timeout: DefaultTimeout}
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}

	gitBin, err := s.ValidateGitBinary()
	if err != nil {
		return "", "", err
	}

	cmdCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	prefixArgs := platformGitPrefixArgs()
	fullArgs := make([]string, 0, len(prefixArgs)+len(args))
	fullArgs = append(fullArgs, prefixArgs...)
	fullArgs = append(fullArgs, args...)

	cmd := exec.CommandContext(cmdCtx, gitBin, fullArgs...)
	configureCmd(cmd)

	if strings.TrimSpace(dir) != "" {
		cmd.Dir = filepath.Clean(dir)
	}

	envOverrides := map[string]string{
		"LC_ALL":              "C",
		"GIT_TERMINAL_PROMPT": "0",
		"GIT_OPTIONAL_LOCKS":  "0",
		"GCM_INTERACTIVE":     "never",
		"GCM_MODALPROMPT":     "0",
		"GIT_ASKPASS":         "",
		"SSH_ASKPASS":         "",
		"SSH_ASKPASS_REQUIRE": "never",
		"GIT_SSH_COMMAND":     "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new",
	}
	for k, v := range opts.ExtraEnv {
		envOverrides[k] = v
	}
	cmd.Env = mergeEnv(os.Environ(), envOverrides)

	var (
		stdoutBuf bytes.Buffer
		stderrBuf bytes.Buffer
		pw        *io.PipeWriter
		pipeWg    sync.WaitGroup
	)
	cmd.Stdout = &stdoutBuf

	if opts.OnStderr != nil {
		var pr *io.PipeReader
		pr, pw = io.Pipe()
		cmd.Stderr = io.MultiWriter(&stderrBuf, pw)
		pipeWg.Add(1)
		go func() {
			defer pipeWg.Done()
			defer pr.Close()
			buf := make([]byte, 1024)
			var lineBuf bytes.Buffer
			flush := func() {
				if trimmed := strings.TrimSpace(lineBuf.String()); trimmed != "" {
					opts.OnStderr(s.SanitizeOutput(trimmed))
				}
				lineBuf.Reset()
			}
			for {
				n, readErr := pr.Read(buf)
				for _, b := range buf[:n] {
					if b == '\r' || b == '\n' {
						if lineBuf.Len() > 0 {
							flush()
						}
					} else {
						lineBuf.WriteByte(b)
					}
				}
				if readErr != nil {
					break
				}
			}
			if lineBuf.Len() > 0 {
				flush()
			}
		}()
	} else {
		cmd.Stderr = &stderrBuf
	}

	if opts.Stdin != nil {
		cmd.Stdin = opts.Stdin
	}

	runErr := cmd.Run()
	if pw != nil {
		_ = pw.Close()
		pipeWg.Wait()
	}

	cleanStdout := stdoutBuf.String()
	if !opts.RawStdout {
		cleanStdout = s.SanitizeOutput(cleanStdout)
	}
	cleanStderr := s.SanitizeOutput(stderrBuf.String())

	if errors.Is(cmdCtx.Err(), context.DeadlineExceeded) {
		return cleanStdout, cleanStderr, fmt.Errorf("git komutu %v içinde yanıt vermedi (zaman aşımı): %w", timeout, cmdCtx.Err())
	}
	if errors.Is(cmdCtx.Err(), context.Canceled) {
		return cleanStdout, cleanStderr, fmt.Errorf("git komutu iptal edildi: %w", cmdCtx.Err())
	}
	if runErr != nil {
		errMsg := strings.TrimSpace(cleanStderr)
		if errMsg == "" {
			errMsg = strings.TrimSpace(cleanStdout)
		}
		if errMsg == "" {
			return cleanStdout, cleanStderr, fmt.Errorf("git komutu başarısız oldu (%s): %w", s.SanitizeOutput(runErr.Error()), runErr)
		}
		return cleanStdout, cleanStderr, fmt.Errorf("%s: %w", errMsg, runErr)
	}
	return cleanStdout, cleanStderr, nil
}

func mergeEnv(base []string, overrides map[string]string) []string {
	overrideNorm := make(map[string]bool, len(overrides))
	for k := range overrides {
		overrideNorm[normalizeEnvKey(k)] = true
	}

	result := make([]string, 0, len(base)+len(overrides))
	for _, entry := range base {
		idx := strings.IndexByte(entry, '=')
		if idx <= 0 || !overrideNorm[normalizeEnvKey(entry[:idx])] {
			result = append(result, entry)
		}
	}
	for k, v := range overrides {
		result = append(result, k+"="+v)
	}
	return result
}

func (s *Service) validateRepoUnlocked(ctx context.Context, projectPath string) error {
	trimmed := strings.TrimSpace(projectPath)
	if trimmed == "" {
		return fmt.Errorf("hedef dizin belirtilmedi")
	}
	cleanPath := filepath.Clean(trimmed)

	info, err := os.Stat(cleanPath)
	if err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("hedef dizin bulunamadı (%s): %w", cleanPath, err)
		}
		return fmt.Errorf("hedef dizine erişilemedi (%s): %w", cleanPath, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("hedef yol bir klasör değil: %s", cleanPath)
	}
	if _, err := s.ValidateGitBinary(); err != nil {
		return err
	}

	stdout, _, err := s.execUnlocked(ctx, cleanPath, []string{"rev-parse", "--is-inside-work-tree"}, &ExecOptions{Timeout: 5 * time.Second})
	if err != nil || strings.TrimSpace(stdout) != "true" {
		if err != nil {
			return fmt.Errorf("%w (%s): %v", ErrNotGitRepo, cleanPath, err)
		}
		return fmt.Errorf("%w: %s", ErrNotGitRepo, cleanPath)
	}
	return nil
}

// ValidateRepo verifies directory existence, git binary availability, and git work-tree validity.
func (s *Service) ValidateRepo(ctx context.Context, projectPath string) error {
	return s.validateRepoUnlocked(ctx, projectPath)
}

// IsGitRepo verifies whether a directory is itself a valid Git repository root or worktree.
func (s *Service) IsGitRepo(dir string) bool {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return false
	}
	cleanPath := filepath.Clean(trimmed)
	info, err := os.Stat(cleanPath)
	if err != nil || !info.IsDir() {
		return false
	}

	gitDir := filepath.Join(cleanPath, ".git")
	gitInfo, err := os.Stat(gitDir)
	if err != nil {
		return false
	}

	// Fast path for standard .git directory (0 subprocess spawns on Windows).
	if gitInfo.IsDir() {
		headInfo, headErr := os.Stat(filepath.Join(gitDir, "HEAD"))
		objInfo, objErr := os.Stat(filepath.Join(gitDir, "objects"))
		return headErr == nil && headInfo.Mode().IsRegular() && objErr == nil && objInfo.IsDir()
	}
	if !gitInfo.Mode().IsRegular() {
		return false
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	stdout, _, err := s.execUnlocked(ctx, cleanPath, []string{"rev-parse", "--is-inside-work-tree"}, &ExecOptions{Timeout: 5 * time.Second})
	return err == nil && strings.TrimSpace(stdout) == "true"
}

// StatusV2Result captures parsed porcelain v2 status.
type StatusV2Result struct {
	Branch      string
	HasCommits  bool
	Ahead       int
	Behind      int
	HasUpstream bool
	Files       []models.ChangedFile
}

// RepoInspection bundles local repository inspection data collected under a single lock.
type RepoInspection struct {
	Status         *StatusV2Result
	RemoteURL      string
	HasRemote      bool
	LastCommit     *models.LastCommit
	SensitiveFiles []string
	OversizedFiles []string
	StatusErr      error
}

// InspectRepo gathers local repository metadata under a single lock with minimal subprocesses.
func (s *Service) InspectRepo(ctx context.Context, projectPath string) (*RepoInspection, error) {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return nil, err
	}
	defer unlock()

	out := &RepoInspection{}
	if statusV2, statusErr := s.getStatusV2Core(ctx, projectPath); statusErr != nil {
		out.StatusErr = statusErr
	} else {
		out.Status = statusV2
	}

	out.RemoteURL, out.HasRemote, _ = s.getRemoteInfoUnlocked(ctx, projectPath, "origin")

	if out.Status != nil && out.Status.HasCommits {
		if lc, err := s.getLastCommitUnlocked(ctx, projectPath); err == nil {
			out.LastCommit = lc
		}
	}

	var knownFiles []models.ChangedFile
	if out.Status != nil {
		knownFiles = out.Status.Files
	}
	out.SensitiveFiles = s.detectSensitiveFilesCore(ctx, projectPath, knownFiles, true)
	out.OversizedFiles = s.checkOversizedFilesCore(ctx, projectPath, DefaultFileLimitBytes, true)
	return out, nil
}

// GetStatusV2 parses git status with high precision using --porcelain=v2 -z.
func (s *Service) GetStatusV2(ctx context.Context, projectPath string) (*StatusV2Result, error) {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return nil, err
	}
	defer unlock()

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return nil, err
	}
	return s.getStatusV2Core(ctx, projectPath)
}

func (s *Service) getStatusV2Core(ctx context.Context, projectPath string) (*StatusV2Result, error) {
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{
		"status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all",
	}, &ExecOptions{RawStdout: true})
	if err != nil {
		return nil, fmt.Errorf("git status okunamadı: %w", err)
	}

	result := &StatusV2Result{
		HasCommits: true,
		Files:      make([]models.ChangedFile, 0),
	}
	if stdout == "" {
		return result, nil
	}

	entries := strings.Split(stdout, "\x00")
	for i := 0; i < len(entries); i++ {
		entry := entries[i]
		if entry == "" {
			continue
		}

		switch {
		case strings.HasPrefix(entry, "# branch.oid "):
			if strings.TrimSpace(entry[13:]) == "(initial)" {
				result.HasCommits = false
			}
		case strings.HasPrefix(entry, "# branch.head "):
			if head := strings.TrimSpace(entry[14:]); head != "(detached)" && head != "" {
				result.Branch = head
			}
		case strings.HasPrefix(entry, "# branch.upstream "):
			result.HasUpstream = true
		case strings.HasPrefix(entry, "# branch.ab "):
			if m := reBranchAB.FindStringSubmatch(entry[12:]); len(m) == 3 {
				result.Ahead, _ = strconv.Atoi(m[1])
				result.Behind, _ = strconv.Atoi(m[2])
			}
		case strings.HasPrefix(entry, "? "):
			relPath := entry[2:]
			result.Files = append(result.Files, models.ChangedFile{
				Path: filepath.Clean(relPath), Status: "??", IsSensitive: s.IsSensitivePath(relPath),
			})
		case strings.HasPrefix(entry, "u "):
			if parts := strings.SplitN(entry, " ", 11); len(parts) == 11 {
				result.Files = append(result.Files, models.ChangedFile{
					Path: filepath.Clean(parts[10]), Status: "U", IsSensitive: s.IsSensitivePath(parts[10]),
				})
			}
		case strings.HasPrefix(entry, "1 "):
			if parts := strings.SplitN(entry, " ", 9); len(parts) == 9 && len(parts[1]) >= 2 {
				xy := parts[1]
				staged := xy[0] != '.'
				code := xy[1]
				if staged {
					code = xy[0]
				}
				result.Files = append(result.Files, models.ChangedFile{
					Path: filepath.Clean(parts[8]), Status: string(code), Staged: staged, IsSensitive: s.IsSensitivePath(parts[8]),
				})
			}
		case strings.HasPrefix(entry, "2 "):
			if parts := strings.SplitN(entry, " ", 10); len(parts) == 10 && len(parts[1]) >= 2 {
				xy := parts[1]
				if i+1 < len(entries) {
					i++ // skip NUL-separated origPath
				}
				statusCode := "R"
				if xy[0] == 'C' || xy[1] == 'C' {
					statusCode = "C"
				}
				result.Files = append(result.Files, models.ChangedFile{
					Path: filepath.Clean(parts[9]), Status: statusCode, Staged: xy[0] != '.', IsSensitive: s.IsSensitivePath(parts[9]),
				})
			}
		}
	}

	if !result.HasUpstream && result.HasCommits {
		if revOut, _, revErr := s.execUnlocked(ctx, projectPath, []string{"rev-list", "--count", "HEAD", "--not", "--remotes"}, &ExecOptions{Timeout: 5 * time.Second}); revErr == nil {
			result.Ahead, _ = strconv.Atoi(strings.TrimSpace(revOut))
		}
	}
	return result, nil
}

// GetBranch retrieves the current branch name or returns empty string if detached.
func (s *Service) GetBranch(ctx context.Context, projectPath string) (string, error) {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return "", err
	}
	defer unlock()
	return s.getBranchUnlocked(ctx, projectPath)
}

func (s *Service) getBranchUnlocked(ctx context.Context, projectPath string) (string, error) {
	if stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"symbolic-ref", "--short", "-q", "HEAD"}, &ExecOptions{Timeout: 5 * time.Second}); err == nil && strings.TrimSpace(stdout) != "" {
		return strings.TrimSpace(stdout), nil
	}
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"rev-parse", "--abbrev-ref", "HEAD"}, &ExecOptions{Timeout: 5 * time.Second})
	if err != nil {
		return "", err
	}
	if branch := strings.TrimSpace(stdout); branch != "HEAD" {
		return branch, nil
	}
	return "", nil
}

func (s *Service) hasCommitsUnlocked(ctx context.Context, projectPath string) bool {
	_, _, err := s.execUnlocked(ctx, projectPath, []string{"rev-parse", "--verify", "--quiet", "HEAD"}, &ExecOptions{Timeout: 5 * time.Second})
	return err == nil
}

func (s *Service) hasUpstreamUnlocked(ctx context.Context, projectPath string) bool {
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"}, &ExecOptions{Timeout: 5 * time.Second})
	return err == nil && strings.TrimSpace(stdout) != ""
}

// GetRemoteInfo returns remote URL and whether remote is configured.
func (s *Service) GetRemoteInfo(ctx context.Context, projectPath, remote string) (string, bool, error) {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return "", false, err
	}
	defer unlock()
	return s.getRemoteInfoUnlocked(ctx, projectPath, remote)
}

func (s *Service) getRemoteInfoUnlocked(ctx context.Context, projectPath, remote string) (string, bool, error) {
	if remote == "" {
		remote = "origin"
	}
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"remote", "get-url", remote}, &ExecOptions{Timeout: 5 * time.Second})
	if err != nil {
		return "", false, nil
	}
	remoteURL := strings.TrimSpace(stdout)
	return remoteURL, remoteURL != "", nil
}

// GetLastCommit returns summary info of HEAD.
func (s *Service) GetLastCommit(ctx context.Context, projectPath string) (*models.LastCommit, error) {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return nil, err
	}
	defer unlock()
	return s.getLastCommitUnlocked(ctx, projectPath)
}

func (s *Service) getLastCommitUnlocked(ctx context.Context, projectPath string) (*models.LastCommit, error) {
	const sep = "\x1f"
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"log", "-1", "--format=%H\x1f%s\x1f%an\x1f%cr\x1f%ci"}, &ExecOptions{Timeout: 5 * time.Second})
	if err != nil {
		return nil, err
	}
	parts := strings.Split(strings.TrimSpace(stdout), sep)
	if len(parts) < 5 {
		return nil, nil
	}
	return &models.LastCommit{
		Hash: parts[0], Message: parts[1], Author: parts[2], RelativeTime: parts[3], Date: parts[4],
	}, nil
}

// IsSensitivePath checks if a relative file path matches known secrets and keys patterns.
func (s *Service) IsSensitivePath(relPath string) bool {
	base := strings.ToLower(filepath.Base(filepath.ToSlash(strings.TrimSpace(relPath))))

	switch base {
	case ".env.example", ".env.sample", ".env.template", ".env.dist":
		return false
	case ".env", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", ".npmrc", ".pypirc", ".netrc", ".htpasswd":
		return true
	}
	if strings.HasPrefix(base, ".env.") {
		return true
	}
	ext := strings.ToLower(filepath.Ext(base))
	switch ext {
	case ".pem", ".key", ".p12", ".pfx", ".keystore", ".jks":
		return true
	}
	if strings.Contains(base, "credential") || strings.Contains(base, "secret") {
		if strings.Contains(base, "example") || strings.Contains(base, "sample") || strings.Contains(base, "template") {
			return false
		}
		return sensitiveConfigExts[ext]
	}
	return false
}

// DetectSensitiveFiles checks modified/untracked files and candidate root files for un-ignored secrets.
func (s *Service) DetectSensitiveFiles(ctx context.Context, projectPath string, knownFiles []models.ChangedFile) []string {
	return s.detectSensitiveFilesCore(ctx, projectPath, knownFiles, s.IsGitRepo(projectPath))
}

func (s *Service) detectSensitiveFilesCore(ctx context.Context, projectPath string, knownFiles []models.ChangedFile, isGitRepo bool) []string {
	foundMap := make(map[string]bool)
	for _, f := range knownFiles {
		if f.IsSensitive {
			foundMap[f.Path] = true
		}
	}

	var present []string
	for _, c := range rootSensitiveCandidates {
		if _, err := os.Stat(filepath.Join(projectPath, c)); err == nil {
			present = append(present, c)
		}
	}

	if len(present) > 0 {
		var ignored map[string]bool
		if isGitRepo {
			ignored = s.checkIgnoredUnlocked(ctx, projectPath, present)
		} else {
			ignored = matchLocalGitIgnore(projectPath, present)
		}
		for _, p := range present {
			if !ignored[p] {
				foundMap[p] = true
			}
		}
	}

	result := make([]string, 0, len(foundMap))
	for k := range foundMap {
		result = append(result, k)
	}
	sort.Strings(result)
	return result
}

func (s *Service) checkIgnoredUnlocked(ctx context.Context, projectPath string, relPaths []string) map[string]bool {
	ignoredMap := make(map[string]bool)
	if len(relPaths) == 0 {
		return ignoredMap
	}
	slashPaths := make([]string, len(relPaths))
	for i, p := range relPaths {
		slashPaths[i] = filepath.ToSlash(p)
	}
	stdout, _, _ := s.execUnlocked(ctx, projectPath, []string{"check-ignore", "--stdin"}, &ExecOptions{
		Timeout: 5 * time.Second,
		Stdin:   strings.NewReader(strings.Join(slashPaths, "\n") + "\n"),
	})
	for _, l := range strings.Split(stdout, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			ignoredMap[filepath.ToSlash(l)] = true
			ignoredMap[filepath.Clean(l)] = true
		}
	}
	return ignoredMap
}

func matchLocalGitIgnore(projectPath string, candidates []string) map[string]bool {
	ignored := make(map[string]bool)
	data, err := os.ReadFile(filepath.Join(projectPath, ".gitignore"))
	if err != nil {
		return ignored
	}

	var rules []string
	for _, rawLine := range strings.Split(string(data), "\n") {
		if line := strings.TrimSpace(rawLine); line != "" && !strings.HasPrefix(line, "#") {
			rules = append(rules, line)
		}
	}

	for _, c := range candidates {
		matched := false
		for _, rule := range rules {
			negated := strings.HasPrefix(rule, "!")
			pattern := strings.TrimPrefix(strings.TrimPrefix(rule, "!"), "/")
			if pattern == c {
				matched = !negated
			} else if ok, err := filepath.Match(pattern, c); err == nil && ok {
				matched = !negated
			}
		}
		if matched {
			ignored[c] = true
		}
	}
	return ignored
}

// AddSensitiveToGitIgnore appends detected sensitive files to .gitignore safely.
func (s *Service) AddSensitiveToGitIgnore(projectPath string, files []string) error {
	if len(files) == 0 {
		return nil
	}
	unlock, err := s.lockRepo(context.Background(), projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	gitignorePath := filepath.Join(projectPath, ".gitignore")
	var existingContent string
	if data, err := os.ReadFile(gitignorePath); err == nil {
		existingContent = string(data)
	}

	lineMap := make(map[string]bool)
	for _, l := range strings.Split(existingContent, "\n") {
		lineMap[strings.TrimSpace(l)] = true
	}

	var toAdd []string
	for _, f := range files {
		clean := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(f)), "./")
		if clean != "" && !lineMap[clean] && !lineMap["/"+clean] {
			lineMap[clean] = true
			toAdd = append(toAdd, clean)
		}
	}
	if len(toAdd) == 0 {
		return nil
	}

	f, err := os.OpenFile(gitignorePath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		return fmt.Errorf(".gitignore dosyası açılamadı: %w", err)
	}
	defer f.Close()

	var buf bytes.Buffer
	if len(existingContent) > 0 && !strings.HasSuffix(existingContent, "\n") {
		buf.WriteByte('\n')
	}
	buf.WriteString("\n# Security Shield - Auto Protected Secrets\n")
	for _, a := range toAdd {
		buf.WriteString(a + "\n")
	}
	if _, err := f.Write(buf.Bytes()); err != nil {
		return fmt.Errorf(".gitignore dosyasına yazılamadı: %w", err)
	}
	return nil
}

// DetectTechStack inspects directory files to recognize framework/technology stack.
func (s *Service) DetectTechStack(projectPath string) models.TechStack {
	entries, err := os.ReadDir(projectPath)
	if err != nil {
		return models.StackGeneral
	}

	has := make(map[string]bool, len(entries))
	for _, e := range entries {
		name := e.Name()
		has[name] = true
		if strings.HasSuffix(name, ".csproj") || strings.HasSuffix(name, ".sln") || strings.HasSuffix(name, ".fsproj") {
			return models.StackDotNet
		}
	}

	switch {
	case has["package.json"] || has["pnpm-workspace.yaml"]:
		return models.StackNodeJS
	case has["requirements.txt"] || has["pyproject.toml"] || has["Pipfile"] || has["setup.py"]:
		return models.StackPython
	case has["Cargo.toml"]:
		return models.StackRust
	case has["go.mod"]:
		return models.StackGo
	case has["pom.xml"] || has["build.gradle"] || has["build.gradle.kts"]:
		return models.StackJava
	case has["composer.json"]:
		return models.StackPHP
	case has["Gemfile"]:
		return models.StackRuby
	case has["pubspec.yaml"]:
		if data, err := os.ReadFile(filepath.Join(projectPath, "pubspec.yaml")); err == nil &&
			strings.Contains(strings.ToLower(string(data)), "flutter:") {
			return models.StackFlutter
		}
		return models.StackDart
	case has["pubspec.lock"] || has[".dart_tool"]:
		return models.StackDart
	case has["index.html"] || has["vite.config.ts"] || has["vite.config.js"]:
		return models.StackWeb
	default:
		return models.StackGeneral
	}
}

// GetGitIgnoreTemplate returns an idiomatic .gitignore template including security protections.
func (s *Service) GetGitIgnoreTemplate(stack models.TechStack) string {
	if rules, ok := stackGitIgnoreRules[stack]; ok {
		return rules + commonSecurityGitIgnore
	}
	return "# Build outputs\ndist/\nbuild/\nout/\n" + commonSecurityGitIgnore
}

// CreateGitIgnore creates or enriches .gitignore with appropriate template rules.
func (s *Service) CreateGitIgnore(projectPath string, stack models.TechStack) error {
	unlock, err := s.lockRepo(context.Background(), projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	p := filepath.Join(projectPath, ".gitignore")
	template := s.GetGitIgnoreTemplate(stack)

	if _, err := os.Stat(p); os.IsNotExist(err) {
		if err := os.WriteFile(p, []byte(strings.TrimSpace(template)+"\n"), 0644); err != nil {
			return fmt.Errorf(".gitignore oluşturulamadı: %w", err)
		}
		return nil
	}

	existingData, err := os.ReadFile(p)
	if err != nil {
		return fmt.Errorf(".gitignore okunamadı: %w", err)
	}
	existingStr := string(existingData)
	lineMap := make(map[string]bool)
	for _, l := range strings.Split(existingStr, "\n") {
		lineMap[strings.TrimSpace(l)] = true
	}

	var toAppend []string
	for _, l := range strings.Split(template, "\n") {
		trimmed := strings.TrimSpace(l)
		if trimmed != "" && !strings.HasPrefix(trimmed, "#") && !lineMap[trimmed] {
			lineMap[trimmed] = true
			toAppend = append(toAppend, trimmed)
		}
	}
	if len(toAppend) == 0 {
		return nil
	}

	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		return fmt.Errorf(".gitignore güncelleme için açılamadı: %w", err)
	}
	defer f.Close()

	prefix := "\n# Additional Rules\n"
	if len(existingStr) > 0 && !strings.HasSuffix(existingStr, "\n") {
		prefix = "\n" + prefix
	}
	if _, err := f.WriteString(prefix + strings.Join(toAppend, "\n") + "\n"); err != nil {
		return fmt.Errorf(".gitignore dosyasına ekleme yapılamadı: %w", err)
	}
	return nil
}

// CheckOversizedFiles scans non-ignored project files exceeding the limit.
func (s *Service) CheckOversizedFiles(projectPath string, limit int64) []string {
	return s.checkOversizedFilesCore(context.Background(), projectPath, limit, s.IsGitRepo(projectPath))
}

func (s *Service) checkOversizedFilesCore(ctx context.Context, projectPath string, limit int64, isGitRepo bool) []string {
	if limit <= 0 {
		limit = DefaultFileLimitBytes
	}
	var candidates []string

	_ = filepath.WalkDir(projectPath, func(path string, d os.DirEntry, err error) error {
		if err != nil || d == nil {
			return nil
		}
		if d.IsDir() {
			if path != projectPath && oversizedSkipDirs[strings.ToLower(d.Name())] {
				return filepath.SkipDir
			}
			return nil
		}
		if info, err := d.Info(); err == nil && info.Size() > limit {
			if rel, err := filepath.Rel(projectPath, path); err == nil {
				candidates = append(candidates, rel)
			}
		}
		return nil
	})

	if len(candidates) == 0 || !isGitRepo {
		return candidates
	}

	ignored := s.checkIgnoredUnlocked(ctx, projectPath, candidates)
	oversized := make([]string, 0, len(candidates))
	for _, rel := range candidates {
		if !ignored[rel] && !ignored[filepath.ToSlash(rel)] {
			oversized = append(oversized, rel)
		}
	}
	return oversized
}

// SanitizeRepoName normalizes a string into a valid GitHub repository slug.
func (s *Service) SanitizeRepoName(name string) string {
	slug := reWhitespace.ReplaceAllString(strings.TrimSpace(name), "-")
	slug = reInvalidRepoChars.ReplaceAllString(slug, "")
	slug = reMultiDash.ReplaceAllString(slug, "-")
	slug = strings.Trim(slug, "._-")
	if len(slug) > 100 {
		slug = strings.Trim(slug[:100], "._-")
	}
	if slug == "" {
		return "project"
	}
	return slug
}

// InitRepo initializes a new Git repository and sets the default branch to 'main'.
func (s *Service) InitRepo(ctx context.Context, projectPath string) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	if err := os.MkdirAll(projectPath, 0755); err != nil {
		return fmt.Errorf("proje klasörü oluşturulamadı: %w", err)
	}
	if _, err := s.ValidateGitBinary(); err != nil {
		return err
	}
	if _, _, err := s.execUnlocked(ctx, projectPath, []string{"init"}, nil); err != nil {
		return fmt.Errorf("git init başarısız: %w", err)
	}
	if _, _, err := s.execUnlocked(ctx, projectPath, []string{"branch", "-M", "main"}, nil); err != nil {
		return fmt.Errorf("varsayılan branch 'main' olarak ayarlanamadı: %w", err)
	}
	return nil
}

// AddRemote attaches or updates a remote URL.
func (s *Service) AddRemote(ctx context.Context, projectPath, name, remoteURL string) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	return s.addRemoteUnlocked(ctx, projectPath, name, remoteURL)
}

func (s *Service) addRemoteUnlocked(ctx context.Context, projectPath, name, remoteURL string) error {
	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return err
	}
	if name == "" {
		name = "origin"
	}
	if _, _, err := s.execUnlocked(ctx, projectPath, []string{"remote", "get-url", name}, &ExecOptions{Timeout: 5 * time.Second}); err == nil {
		if _, _, err = s.execUnlocked(ctx, projectPath, []string{"remote", "set-url", name, remoteURL}, nil); err != nil {
			return fmt.Errorf("remote URL güncellenemedi (%s): %w", name, err)
		}
		return nil
	}
	if _, _, err := s.execUnlocked(ctx, projectPath, []string{"remote", "add", name, remoteURL}, nil); err != nil {
		return fmt.Errorf("remote eklenemedi (%s): %w", name, err)
	}
	return nil
}

// Add stages files.
func (s *Service) Add(ctx context.Context, projectPath string, patterns ...string) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return err
	}
	return s.addCore(ctx, projectPath, patterns...)
}

func (s *Service) addCore(ctx context.Context, projectPath string, patterns ...string) error {
	stdout, stderr, err := s.execUnlocked(ctx, projectPath, append([]string{"add"}, patterns...), nil)
	if err != nil {
		return s.translateGitError("Dosya ekleme (git add)", err, stdout, stderr)
	}
	return nil
}

// Commit creates a new commit.
func (s *Service) Commit(ctx context.Context, projectPath, message string) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return err
	}
	return s.commitCore(ctx, projectPath, message)
}

func (s *Service) commitCore(ctx context.Context, projectPath, message string) error {
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = "Update project files"
	}
	stdout, stderr, err := s.execUnlocked(ctx, projectPath, []string{"commit", "-m", msg}, nil)
	if err != nil {
		return s.translateGitError("Commit oluşturma", err, stdout, stderr)
	}
	return nil
}

func (s *Service) prepareRemoteOp(ctx context.Context, projectPath, remote, opName string) (string, string, string, error) {
	if remote == "" {
		remote = "origin"
	}
	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return "", "", "", err
	}
	remoteURL, hasRemote, _ := s.getRemoteInfoUnlocked(ctx, projectPath, remote)
	if !hasRemote {
		return "", "", "", fmt.Errorf("%w: '%s' uzak deposu tanımlı değil. Önce uzak depo bağlayın veya 'c' ile GitHub'da oluşturun", ErrNoRemote, remote)
	}
	branch, err := s.getBranchUnlocked(ctx, projectPath)
	if err != nil {
		return "", "", "", fmt.Errorf("mevcut branch okunamadı: %w", err)
	}
	if branch == "" {
		return "", "", "", fmt.Errorf("%w: %s yapabilmek için önce bir branch'e geçin (ör. git checkout main)", ErrDetachedHEAD, opName)
	}
	return remote, remoteURL, branch, nil
}

// StageCommitAndPush atomically validates, stages, commits (if needed), and pushes under a single repo lock.
func (s *Service) StageCommitAndPush(
	ctx context.Context,
	projectPath, remote, commitMsg, token, username string,
	onProgress func(message string, percent int),
) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	remote, remoteURL, branch, err := s.prepareRemoteOp(ctx, projectPath, remote, "push")
	if err != nil {
		return err
	}

	if conflicts, inProgress := s.detectExistingConflictsCore(ctx, projectPath); len(conflicts) > 0 || inProgress {
		return &ConflictError{Files: conflicts, Aborted: false}
	}

	if onProgress != nil {
		onProgress("Değişiklikler sahneleniyor (git add)...", 15)
	}
	if err := s.addCore(ctx, projectPath, "-A"); err != nil {
		return err
	}

	statusV2, err := s.getStatusV2Core(ctx, projectPath)
	if err != nil {
		return err
	}

	hasStaged := false
	for _, f := range statusV2.Files {
		if f.Staged {
			hasStaged = true
			break
		}
	}

	if hasStaged {
		if onProgress != nil {
			onProgress("Commit oluşturuluyor...", 40)
		}
		if err := s.commitCore(ctx, projectPath, commitMsg); err != nil {
			return err
		}
	} else if !statusV2.HasCommits {
		return fmt.Errorf("%w: boş klasörde commit edilecek dosya bulunamadı", ErrNoCommits)
	}

	return s.pushCore(ctx, projectPath, remote, remoteURL, branch, statusV2.HasUpstream, token, username, onProgress)
}

// Push performs an authenticated push with automatic upstream setup and safe rebase fallback.
func (s *Service) Push(
	ctx context.Context,
	projectPath, remote, token, username string,
	onProgress func(message string, percent int),
) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	remote, remoteURL, branch, err := s.prepareRemoteOp(ctx, projectPath, remote, "push")
	if err != nil {
		return err
	}
	if !s.hasCommitsUnlocked(ctx, projectPath) {
		return fmt.Errorf("%w: push yapmadan önce değişiklikleri ekleyip en az bir commit oluşturun", ErrNoCommits)
	}
	if conflicts, inProgress := s.detectExistingConflictsCore(ctx, projectPath); len(conflicts) > 0 || inProgress {
		return &ConflictError{Files: conflicts, Aborted: false}
	}

	return s.pushCore(ctx, projectPath, remote, remoteURL, branch, s.hasUpstreamUnlocked(ctx, projectPath), token, username, onProgress)
}

func (s *Service) pushCore(
	ctx context.Context,
	projectPath, remote, remoteURL, branch string,
	hasUpstream bool,
	token, username string,
	onProgress func(message string, percent int),
) error {
	authArgs, authEnv := s.BuildAuthConfig(token, username, remoteURL)

	doPush := func() (string, string, error) {
		pushArgs := append([]string(nil), authArgs...)
		if !hasUpstream {
			if onProgress != nil {
				onProgress(fmt.Sprintf("Upstream ayarlanıyor: %s/%s...", remote, branch), 65)
			}
			pushArgs = append(pushArgs, "push", "-u", "--progress", remote, branch)
		} else {
			pushArgs = append(pushArgs, "push", "--progress", remote, branch)
		}

		opts := &ExecOptions{
			Timeout:  NetworkTimeout,
			ExtraEnv: authEnv,
			OnStderr: func(line string) {
				if onProgress == nil {
					return
				}
				switch {
				case strings.Contains(line, "Writing objects:"):
					if m := reWritingObjects.FindStringSubmatch(line); len(m) == 2 {
						pct, _ := strconv.Atoi(m[1])
						onProgress(fmt.Sprintf("GitHub'a yükleniyor (%d%%)...", pct), 80+pct/5)
					}
				case strings.Contains(line, "Compressing objects:"):
					onProgress("Nesneler sıkıştırılıyor...", 75)
				case strings.Contains(line, "Counting objects:"):
					onProgress("Nesneler sayılıyor...", 70)
				case strings.Contains(line, "Everything up-to-date"):
					onProgress("Tüm değişiklikler güncel", 100)
				}
			},
		}
		return s.execUnlocked(ctx, projectPath, pushArgs, opts)
	}

	stdout, stderr, err := doPush()
	if err == nil {
		if onProgress != nil {
			onProgress("Push işlemi başarıyla tamamlandı!", 100)
		}
		return nil
	}

	rawErr := strings.ToLower(err.Error() + " " + stderr)
	if !strings.Contains(rawErr, "non-fast-forward") &&
		!strings.Contains(rawErr, "fetch first") &&
		!strings.Contains(rawErr, "updates were rejected") {
		return s.translateGitError("Push", err, stdout, stderr)
	}

	if onProgress != nil {
		onProgress("Uzak depoda yeni değişiklikler tespit edildi. Rebase ile senkronize ediliyor...", 85)
	}
	if pullErr := s.pullCore(ctx, projectPath, remote, remoteURL, branch, token, username, onProgress); pullErr != nil {
		return fmt.Errorf("push reddedildi ve otomatik rebase durduruldu: %w", pullErr)
	}
	if onProgress != nil {
		onProgress("Push yeniden deneniyor...", 90)
	}

	stdout2, stderr2, err2 := doPush()
	if err2 != nil {
		return s.translateGitError("Push", err2, stdout2, stderr2)
	}
	if onProgress != nil {
		onProgress("Push işlemi başarıyla tamamlandı!", 100)
	}
	return nil
}

// Pull performs a safe authenticated pull with pre-flight dirty/conflict checks.
func (s *Service) Pull(
	ctx context.Context,
	projectPath, remote, token, username string,
	onProgress func(message string, percent int),
) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	remote, remoteURL, branch, err := s.prepareRemoteOp(ctx, projectPath, remote, "pull")
	if err != nil {
		return err
	}
	return s.pullCore(ctx, projectPath, remote, remoteURL, branch, token, username, onProgress)
}

func (s *Service) pullCore(
	ctx context.Context,
	projectPath, remote, remoteURL, branch, token, username string,
	onProgress func(message string, percent int),
) error {
	inProgress := s.hasInProgressMergeOrRebase(projectPath)
	statusV2, statusErr := s.getStatusV2Core(ctx, projectPath)
	if statusErr != nil {
		return statusErr
	}

	var conflicts, dirtyTracked []string
	for _, f := range statusV2.Files {
		if f.Status == "U" {
			conflicts = append(conflicts, f.Path)
		} else if f.Status != "??" {
			dirtyTracked = append(dirtyTracked, f.Path)
		}
	}
	if len(conflicts) > 0 || inProgress {
		return &ConflictError{Files: conflicts, Aborted: false}
	}
	if len(dirtyTracked) > 0 {
		summary := summarizeFileList(dirtyTracked, 5)
		return fmt.Errorf("%w (%s) — pull öncesinde bu değişiklikleri commit'leyin veya stash'leyin",
			ErrDirtyWorkingTree, summary)
	}

	authArgs, authEnv := s.BuildAuthConfig(token, username, remoteURL)
	pullArgs := append([]string(nil), authArgs...)
	if statusV2.HasCommits {
		pullArgs = append(pullArgs, "pull", "--rebase", "--progress", remote, branch)
	} else {
		pullArgs = append(pullArgs, "pull", "--progress", remote, branch)
	}

	opts := &ExecOptions{
		Timeout:  NetworkTimeout,
		ExtraEnv: authEnv,
		OnStderr: func(line string) {
			if onProgress != nil {
				onProgress(line, 50)
			}
		},
	}

	stdout, stderr, pullErr := s.execUnlocked(ctx, projectPath, pullArgs, opts)
	if pullErr == nil {
		return nil
	}

	if isConflictOutput(stdout, stderr, pullErr) || s.hasInProgressMergeOrRebase(projectPath) {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		conflictFiles := s.collectConflictFilesCore(cleanupCtx, projectPath, stdout+"\n"+stderr)
		aborted := s.abortInProgressMergeOrRebase(cleanupCtx, projectPath)
		return &ConflictError{Files: conflictFiles, Aborted: aborted, Err: pullErr}
	}

	return s.translateGitError("Pull", pullErr, stdout, stderr)
}

func (s *Service) detectExistingConflictsCore(ctx context.Context, projectPath string) ([]string, bool) {
	inProgress := s.hasInProgressMergeOrRebase(projectPath)
	statusV2, err := s.getStatusV2Core(ctx, projectPath)
	if err != nil {
		return nil, inProgress
	}
	var conflicts []string
	for _, f := range statusV2.Files {
		if f.Status == "U" {
			conflicts = append(conflicts, f.Path)
		}
	}
	return conflicts, inProgress
}

func (s *Service) hasInProgressMergeOrRebase(projectPath string) bool {
	gitDir := s.resolveGitDir(projectPath)
	for _, m := range []string{"MERGE_HEAD", "REBASE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"} {
		if _, err := os.Stat(filepath.Join(gitDir, m)); err == nil {
			return true
		}
	}
	return false
}

func (s *Service) resolveGitDir(projectPath string) string {
	dotGit := filepath.Join(projectPath, ".git")
	info, err := os.Stat(dotGit)
	if err == nil && info.IsDir() {
		return dotGit
	}
	if err == nil && info.Mode().IsRegular() {
		if data, readErr := os.ReadFile(dotGit); readErr == nil {
			if line := strings.TrimSpace(string(data)); strings.HasPrefix(line, "gitdir:") {
				target := strings.TrimSpace(strings.TrimPrefix(line, "gitdir:"))
				if filepath.IsAbs(target) {
					return target
				}
				return filepath.Join(projectPath, target)
			}
		}
	}
	return dotGit
}

func (s *Service) collectConflictFilesCore(ctx context.Context, projectPath, output string) []string {
	seen := make(map[string]bool)
	var files []string
	addFile := func(p string) {
		p = filepath.Clean(strings.TrimSpace(p))
		if p != "" && p != "." && !seen[p] {
			seen[p] = true
			files = append(files, p)
		}
	}

	if statusV2, err := s.getStatusV2Core(ctx, projectPath); err == nil && statusV2 != nil {
		for _, f := range statusV2.Files {
			if f.Status == "U" {
				addFile(f.Path)
			}
		}
	}
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if m := reConflictInFile.FindStringSubmatch(line); len(m) == 2 {
			addFile(m[1])
		} else if m := reConflictDelFile.FindStringSubmatch(line); len(m) == 2 {
			addFile(m[1])
		}
	}
	sort.Strings(files)
	return files
}

func (s *Service) abortInProgressMergeOrRebase(ctx context.Context, projectPath string) bool {
	gitDir := s.resolveGitDir(projectPath)
	exists := func(name string) bool {
		_, err := os.Stat(filepath.Join(gitDir, name))
		return err == nil
	}

	switch {
	case exists("rebase-merge") || exists("rebase-apply") || exists("REBASE_HEAD"):
		_, _, err := s.execUnlocked(ctx, projectPath, []string{"rebase", "--abort"}, &ExecOptions{Timeout: 15 * time.Second})
		return err == nil
	case exists("MERGE_HEAD"):
		_, _, err := s.execUnlocked(ctx, projectPath, []string{"merge", "--abort"}, &ExecOptions{Timeout: 15 * time.Second})
		return err == nil
	case exists("CHERRY_PICK_HEAD"):
		_, _, err := s.execUnlocked(ctx, projectPath, []string{"cherry-pick", "--abort"}, &ExecOptions{Timeout: 15 * time.Second})
		return err == nil
	default:
		return false
	}
}

func isConflictOutput(stdout, stderr string, err error) bool {
	combined := strings.ToLower(stdout + "\n" + stderr)
	if err != nil {
		combined += "\n" + strings.ToLower(err.Error())
	}
	return strings.Contains(combined, "conflict") ||
		strings.Contains(combined, "unmerged files") ||
		strings.Contains(combined, "fix conflicts") ||
		strings.Contains(combined, "could not apply")
}

func (s *Service) translateGitError(action string, err error, stdout, stderr string) error {
	combined := strings.ToLower(strings.TrimSpace(stderr + "\n" + stdout + "\n" + err.Error()))
	switch {
	case strings.Contains(combined, "index.lock"):
		return fmt.Errorf("%s başarısız: .git/index.lock kilit dosyası çakışması oluştu; başka bir Git/IDE işlemi çalışmadığından emin olun: %w", action, err)
	case strings.Contains(combined, "does not have a commit checked out") || strings.Contains(combined, "unable to index file"):
		return fmt.Errorf("%s başarısız: Proje içinde boş veya bozuk bir alt '.git' klasörü tespit edildi. Bu alt klasörü silip tekrar deneyin: %w", action, err)
	case strings.Contains(combined, "exceeds github's file size limit") || strings.Contains(combined, "gh001"):
		return fmt.Errorf("%s başarısız: GitHub 100 MB dosya boyutu sınırı aşıldı. Büyük dosyayı .gitignore'a ekleyin veya Git LFS kullanın: %w", action, err)
	case strings.Contains(combined, "refusing to merge unrelated histories"):
		return fmt.Errorf("%s başarısız: Yerel ve uzak depo geçmişleri birbirinden bağımsız (unrelated histories). Manuel birleştirme gerekiyor: %w", action, err)
	case strings.Contains(combined, "couldn't find remote ref"):
		return fmt.Errorf("%s başarısız: Uzak depoda bu branch henüz bulunmuyor (uzak depo boş olabilir): %w", action, err)
	case strings.Contains(combined, "authentication failed") ||
		strings.Contains(combined, "could not read username") ||
		strings.Contains(combined, "terminal prompts disabled") ||
		strings.Contains(combined, "invalid username or token") ||
		strings.Contains(combined, "permission denied (publickey)") ||
		strings.Contains(combined, "403") ||
		strings.Contains(combined, "401"):
		return fmt.Errorf("%s başarısız: GitHub kimlik doğrulaması reddedildi. 't' tuşuyla geçerli bir Personal Access Token (PAT) girin veya SSH anahtarınızı kontrol edin: %w", action, err)
	case strings.Contains(combined, "repository not found") || strings.Contains(combined, "does not appear to be a git repository"):
		return fmt.Errorf("%s başarısız: Uzak depo bulunamadı veya erişim yetkiniz yok. Remote URL'yi kontrol edin ya da 'c' ile GitHub'da oluşturun: %w", action, err)
	case strings.Contains(combined, "could not resolve host") ||
		strings.Contains(combined, "failed to connect") ||
		strings.Contains(combined, "network is unreachable") ||
		strings.Contains(combined, "timed out") ||
		strings.Contains(combined, "connection reset"):
		return fmt.Errorf("%s başarısız: Ağ bağlantısı veya zaman aşımı hatası. İnternet bağlantınızı kontrol edip tekrar deneyin: %w", action, err)
	case strings.Contains(combined, "would be overwritten by merge") || strings.Contains(combined, "would be overwritten by checkout"):
		return fmt.Errorf("%s başarısız: Yerel değişiklikler veya takipsiz dosyalar uzak güncellemelerle çakışıyor; önce commit veya stash yapın: %w", action, err)
	case strings.Contains(combined, "author identity unknown") || strings.Contains(combined, "please tell me who you are"):
		return fmt.Errorf("%s başarısız: Git yazar kimliği (user.name / user.email) ayarlı değil. 'git config --global user.name' ve 'user.email' tanımlayın: %w", action, err)
	case strings.Contains(combined, "nothing to commit"):
		return fmt.Errorf("%s: Commit edilecek yeni değişiklik bulunmuyor: %w", action, err)
	default:
		return fmt.Errorf("%s başarısız oldu: %w", action, err)
	}
}

// SanitizeCloneURL removes embedded credentials from an HTTP/HTTPS URL while leaving local paths untouched.
func (s *Service) SanitizeCloneURL(rawURL string) string {
	raw := strings.TrimSpace(rawURL)
	lower := strings.ToLower(raw)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	u.User = nil
	return u.String()
}

// Clone clones an authenticated repository into targetDir without passing plaintext tokens in URL or argv.
func (s *Service) Clone(
	ctx context.Context,
	cloneURL, targetDir, token, username string,
	onProgress func(message string, percent int),
) error {
	if strings.TrimSpace(cloneURL) == "" {
		return fmt.Errorf("klonlanacak URL boş olamaz")
	}
	if _, err := s.ValidateGitBinary(); err != nil {
		return err
	}

	cleanDir := filepath.Clean(targetDir)
	unlock, err := s.lockRepo(ctx, cleanDir)
	if err != nil {
		return err
	}
	defer unlock()

	parent := filepath.Dir(cleanDir)
	if err := os.MkdirAll(parent, 0755); err != nil {
		return fmt.Errorf("hedef üst klasörü oluşturulamadı: %w", err)
	}

	cleanURL := s.SanitizeCloneURL(cloneURL)
	authArgs, authEnv := s.BuildAuthConfig(token, username, cleanURL)
	cloneArgs := append(authArgs, "clone", "--progress", cleanURL, cleanDir)

	opts := &ExecOptions{
		Timeout:  NetworkTimeout,
		ExtraEnv: authEnv,
		OnStderr: func(line string) {
			if onProgress == nil {
				return
			}
			if strings.Contains(line, "Receiving objects:") {
				if m := reReceivingObjects.FindStringSubmatch(line); len(m) == 2 {
					pct, _ := strconv.Atoi(m[1])
					onProgress(fmt.Sprintf("Nesneler indiriliyor (%d%%)...", pct), 40+pct/2)
					return
				}
			}
			onProgress(line, 30)
		},
	}

	_, preStatErr := os.Stat(cleanDir)
	existedBefore := preStatErr == nil

	stdout, stderr, err := s.execUnlocked(ctx, parent, cloneArgs, opts)
	if err != nil {
		if !existedBefore {
			// Remove any partially initialized broken directory left behind by a failed git clone.
			_ = os.RemoveAll(cleanDir)
		}
		return s.translateGitError("Klonlama (git clone)", err, stdout, stderr)
	}
	return nil
}

func summarizeFileList(files []string, maxShow int) string {
	if len(files) <= maxShow || maxShow <= 0 {
		return strings.Join(files, ", ")
	}
	return fmt.Sprintf("%s (+%d dosya daha)", strings.Join(files[:maxShow], ", "), len(files)-maxShow)
}

// ConnectResult summarizes the outcome of linking a local directory to an existing remote repository.
type ConnectResult struct {
	Branch      string
	RemoteURL   string
	RemoteEmpty bool
	HadCommits  bool
	DiffCount   int
}

// SyncFromRemoteResult summarizes a stash-backed synchronization with the remote branch.
type SyncFromRemoteResult struct {
	Branch  string
	Stashed bool
}

// ConnectExistingRemote initializes Git (if needed), attaches origin, fetches remote refs,
// and links the local branch to the remote default branch without overwriting any local files.
func (s *Service) ConnectExistingRemote(
	ctx context.Context,
	projectPath, remoteURL, preferredBranch, token, username string,
) (*ConnectResult, error) {
	cleanURL := s.SanitizeCloneURL(remoteURL)
	if cleanURL == "" {
		return nil, fmt.Errorf("uzak depo URL'si boş olamaz")
	}

	cleanDir := filepath.Clean(strings.TrimSpace(projectPath))
	info, err := os.Stat(cleanDir)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("hedef klasör bulunamadı: %s", cleanDir)
	}
	if _, err := s.ValidateGitBinary(); err != nil {
		return nil, err
	}

	unlock, err := s.lockRepo(ctx, cleanDir)
	if err != nil {
		return nil, err
	}
	defer unlock()

	if !s.IsGitRepo(cleanDir) {
		if _, _, err := s.execUnlocked(ctx, cleanDir, []string{"init"}, nil); err != nil {
			return nil, fmt.Errorf("git init başarısız: %w", err)
		}
		if _, _, err := s.execUnlocked(ctx, cleanDir, []string{"branch", "-M", "main"}, nil); err != nil {
			return nil, fmt.Errorf("varsayılan branch 'main' olarak ayarlanamadı: %w", err)
		}
	}

	if err := s.addRemoteUnlocked(ctx, cleanDir, "origin", cleanURL); err != nil {
		return nil, err
	}

	authArgs, authEnv := s.BuildAuthConfig(token, username, cleanURL)
	fetchArgs := append(append([]string(nil), authArgs...), "fetch", "--prune", "origin")
	stdout, stderr, err := s.execUnlocked(ctx, cleanDir, fetchArgs, &ExecOptions{
		Timeout:  NetworkTimeout,
		ExtraEnv: authEnv,
	})
	if err != nil {
		return nil, s.translateGitError("Uzak depo bağlantısı (git fetch)", err, stdout, stderr)
	}

	remoteBranch := s.detectRemoteDefaultBranchUnlocked(ctx, cleanDir, "origin", preferredBranch, authArgs, authEnv)
	hasCommits := s.hasCommitsUnlocked(ctx, cleanDir)

	if remoteBranch == "" {
		localBranch, _ := s.getBranchUnlocked(ctx, cleanDir)
		if localBranch == "" {
			localBranch = "main"
		}
		return &ConnectResult{
			Branch:      localBranch,
			RemoteURL:   cleanURL,
			RemoteEmpty: true,
			HadCommits:  hasCommits,
		}, nil
	}

	remoteRef := fmt.Sprintf("refs/remotes/origin/%s", remoteBranch)
	if !hasCommits {
		// Unborn local branch: point HEAD to remoteBranch and reset index ONLY (--mixed),
		// leaving every single file on disk untouched.
		if _, _, err := s.execUnlocked(ctx, cleanDir, []string{"symbolic-ref", "HEAD", "refs/heads/" + remoteBranch}, nil); err != nil {
			return nil, fmt.Errorf("yerel branch ayarlanamadı (%s): %w", remoteBranch, err)
		}
		if _, _, err := s.execUnlocked(ctx, cleanDir, []string{"reset", "--mixed", remoteRef}, nil); err != nil {
			return nil, fmt.Errorf("uzak depo geçmişi bağlanamadı: %w", err)
		}
		_, _, _ = s.execUnlocked(ctx, cleanDir, []string{"branch", "--set-upstream-to=origin/" + remoteBranch, remoteBranch}, nil)

		diffCount := 0
		if st, stErr := s.getStatusV2Core(ctx, cleanDir); stErr == nil && st != nil {
			diffCount = len(st.Files)
		}
		return &ConnectResult{
			Branch:      remoteBranch,
			RemoteURL:   cleanURL,
			RemoteEmpty: false,
			HadCommits:  false,
			DiffCount:   diffCount,
		}, nil
	}

	localBranch, _ := s.getBranchUnlocked(ctx, cleanDir)
	if localBranch != "" {
		_, _, _ = s.execUnlocked(ctx, cleanDir, []string{"branch", "--set-upstream-to=origin/" + remoteBranch, localBranch}, nil)
	}
	diffCount := 0
	if st, stErr := s.getStatusV2Core(ctx, cleanDir); stErr == nil && st != nil {
		diffCount = len(st.Files)
	}
	return &ConnectResult{
		Branch:      localBranch,
		RemoteURL:   cleanURL,
		RemoteEmpty: false,
		HadCommits:  true,
		DiffCount:   diffCount,
	}, nil
}

// PullWithAutoStash runs git pull --rebase --autostash so users with uncommitted local work
// can safely pull remote updates without losing edits; aborts cleanly on conflict.
func (s *Service) PullWithAutoStash(
	ctx context.Context,
	projectPath, remote, token, username string,
	onProgress func(message string, percent int),
) error {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	remote, remoteURL, branch, err := s.prepareRemoteOp(ctx, projectPath, remote, "pull")
	if err != nil {
		return err
	}

	if conflicts, inProgress := s.detectExistingConflictsCore(ctx, projectPath); len(conflicts) > 0 || inProgress {
		return &ConflictError{Files: conflicts, Aborted: false}
	}

	hasCommits := s.hasCommitsUnlocked(ctx, projectPath)
	authArgs, authEnv := s.BuildAuthConfig(token, username, remoteURL)
	pullArgs := append([]string(nil), authArgs...)
	if hasCommits {
		pullArgs = append(pullArgs, "pull", "--rebase", "--autostash", "--progress", remote, branch)
	} else {
		pullArgs = append(pullArgs, "pull", "--progress", remote, branch)
	}

	opts := &ExecOptions{
		Timeout:  NetworkTimeout,
		ExtraEnv: authEnv,
		OnStderr: func(line string) {
			if onProgress != nil {
				onProgress(line, 50)
			}
		},
	}

	stdout, stderr, pullErr := s.execUnlocked(ctx, projectPath, pullArgs, opts)
	if pullErr == nil {
		return nil
	}

	if isConflictOutput(stdout, stderr, pullErr) || s.hasInProgressMergeOrRebase(projectPath) {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		conflictFiles := s.collectConflictFilesCore(cleanupCtx, projectPath, stdout+"\n"+stderr)
		aborted := s.abortInProgressMergeOrRebase(cleanupCtx, projectPath)
		return &ConflictError{Files: conflictFiles, Aborted: aborted, Err: pullErr}
	}

	return s.translateGitError("Pull (--autostash)", pullErr, stdout, stderr)
}

// SyncFromRemote fetches the remote branch, safely backs up any local differences into git stash,
// and updates the working tree to match the remote branch.
func (s *Service) SyncFromRemote(
	ctx context.Context,
	projectPath, remote, preferredBranch, token, username string,
) (*SyncFromRemoteResult, error) {
	if remote == "" {
		remote = "origin"
	}

	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return nil, err
	}
	defer unlock()

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return nil, err
	}

	remoteURL, hasRemote, _ := s.getRemoteInfoUnlocked(ctx, projectPath, remote)
	if !hasRemote {
		return nil, fmt.Errorf("%w: '%s' uzak deposu tanımlı değil", ErrNoRemote, remote)
	}

	if conflicts, inProgress := s.detectExistingConflictsCore(ctx, projectPath); len(conflicts) > 0 || inProgress {
		return nil, &ConflictError{Files: conflicts, Aborted: false}
	}

	authArgs, authEnv := s.BuildAuthConfig(token, username, remoteURL)
	fetchArgs := append(append([]string(nil), authArgs...), "fetch", "--prune", remote)
	stdout, stderr, err := s.execUnlocked(ctx, projectPath, fetchArgs, &ExecOptions{
		Timeout:  NetworkTimeout,
		ExtraEnv: authEnv,
	})
	if err != nil {
		return nil, s.translateGitError("Uzak depo güncelleme (git fetch)", err, stdout, stderr)
	}

	localBranch, _ := s.getBranchUnlocked(ctx, projectPath)
	targetBranch := ""
	if localBranch != "" && s.hasRefUnlocked(ctx, projectPath, fmt.Sprintf("refs/remotes/%s/%s", remote, localBranch)) {
		targetBranch = localBranch
	}
	if targetBranch == "" {
		targetBranch = s.detectRemoteDefaultBranchUnlocked(ctx, projectPath, remote, preferredBranch, authArgs, authEnv)
	}
	if targetBranch == "" {
		return nil, fmt.Errorf("uzak depoda (%s) henüz indirilecek bir branch/commit bulunmuyor", remote)
	}

	remoteRef := fmt.Sprintf("refs/remotes/%s/%s", remote, targetBranch)
	if !s.hasCommitsUnlocked(ctx, projectPath) {
		if _, _, err := s.execUnlocked(ctx, projectPath, []string{"symbolic-ref", "HEAD", "refs/heads/" + targetBranch}, nil); err != nil {
			return nil, fmt.Errorf("yerel branch ayarlanamadı (%s): %w", targetBranch, err)
		}
		if _, _, err := s.execUnlocked(ctx, projectPath, []string{"reset", "--mixed", remoteRef}, nil); err != nil {
			return nil, fmt.Errorf("uzak depo geçmişi bağlanamadı: %w", err)
		}
	}

	stashed := false
	if st, stErr := s.getStatusV2Core(ctx, projectPath); stErr == nil && st != nil && len(st.Files) > 0 {
		stashMsg := "GitHub Push Manager auto-backup before remote sync"
		_, stashStderr, stashErr := s.execUnlocked(ctx, projectPath, []string{"stash", "push", "--include-untracked", "-m", stashMsg}, nil)
		if stashErr != nil {
			lowerStash := strings.ToLower(stashStderr + " " + stashErr.Error())
			if strings.Contains(lowerStash, "author identity") || strings.Contains(lowerStash, "tell me who you are") {
				_, _, stashErr = s.execUnlocked(ctx, projectPath, []string{
					"-c", "user.name=GitHub Push Manager",
					"-c", "user.email=gpm-backup@local",
					"stash", "push", "--include-untracked", "-m", stashMsg,
				}, nil)
			}
		}
		if stashErr != nil {
			return nil, fmt.Errorf("yerel değişiklikler yedeklenemedi (git stash): %w", stashErr)
		}
		stashed = true
	}

	if localBranch != targetBranch {
		if _, _, err := s.execUnlocked(ctx, projectPath, []string{"checkout", "-B", targetBranch, remoteRef}, nil); err != nil {
			return nil, fmt.Errorf("uzak branch'e geçilemedi (%s): %w", targetBranch, err)
		}
	} else {
		if _, _, err := s.execUnlocked(ctx, projectPath, []string{"reset", "--hard", remoteRef}, nil); err != nil {
			return nil, fmt.Errorf("çalışma dizini uzak sürümle eşitlenemedi: %w", err)
		}
	}
	_, _, _ = s.execUnlocked(ctx, projectPath, []string{"branch", "--set-upstream-to=" + remote + "/" + targetBranch, targetBranch}, nil)

	return &SyncFromRemoteResult{
		Branch:  targetBranch,
		Stashed: stashed,
	}, nil
}

func (s *Service) hasRefUnlocked(ctx context.Context, projectPath, ref string) bool {
	_, _, err := s.execUnlocked(ctx, projectPath, []string{"rev-parse", "--verify", "--quiet", ref}, &ExecOptions{Timeout: 5 * time.Second})
	return err == nil
}

func (s *Service) detectRemoteDefaultBranchUnlocked(
	ctx context.Context,
	projectPath, remote, preferredBranch string,
	authArgs []string,
	authEnv map[string]string,
) string {
	remotePrefix := remote + "/"

	// 1. Check refs/remotes/<remote>/HEAD if already set
	if out, _, err := s.execUnlocked(ctx, projectPath, []string{"symbolic-ref", "--short", "refs/remotes/" + remote + "/HEAD"}, &ExecOptions{Timeout: 5 * time.Second}); err == nil {
		b := strings.TrimPrefix(strings.TrimSpace(out), remotePrefix)
		if b != "" && s.hasRefUnlocked(ctx, projectPath, "refs/remotes/"+remote+"/"+b) {
			return b
		}
	}

	// 2. Ask remote directly via ls-remote --symref <remote> HEAD
	lsArgs := append(append([]string(nil), authArgs...), "ls-remote", "--symref", remote, "HEAD")
	if out, _, err := s.execUnlocked(ctx, projectPath, lsArgs, &ExecOptions{Timeout: 15 * time.Second, ExtraEnv: authEnv}); err == nil {
		for _, line := range strings.Split(out, "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "ref: refs/heads/") {
				rest := strings.TrimPrefix(line, "ref: refs/heads/")
				fields := strings.Fields(rest)
				if len(fields) > 0 && fields[0] != "" && s.hasRefUnlocked(ctx, projectPath, "refs/remotes/"+remote+"/"+fields[0]) {
					return fields[0]
				}
			}
		}
	}

	// 3. Preferred branch (from GitHub API default_branch)
	if pref := strings.TrimSpace(preferredBranch); pref != "" {
		if s.hasRefUnlocked(ctx, projectPath, "refs/remotes/"+remote+"/"+pref) {
			return pref
		}
	}

	// 4. Common default branch names
	for _, cand := range []string{"main", "master"} {
		if s.hasRefUnlocked(ctx, projectPath, "refs/remotes/"+remote+"/"+cand) {
			return cand
		}
	}

	// 5. Any fetched remote branch
	if out, _, err := s.execUnlocked(ctx, projectPath, []string{"for-each-ref", "--format=%(refname:short)", "refs/remotes/" + remote + "/"}, &ExecOptions{Timeout: 5 * time.Second}); err == nil {
		for _, line := range strings.Split(out, "\n") {
			line = strings.TrimSpace(line)
			if line == "" || line == remotePrefix+"HEAD" {
				continue
			}
			b := strings.TrimPrefix(line, remotePrefix)
			if b != "" {
				return b
			}
		}
	}

	return ""
}
