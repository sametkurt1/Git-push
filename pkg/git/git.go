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
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/samet/github-push-manager/pkg/models"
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
		".git":         true,
		"node_modules": true,
		"vendor":       true,
		"target":       true,
		"bin":          true,
		"obj":          true,
		".venv":        true,
		"venv":         true,
		"env":          true,
		"dist":         true,
		"build":        true,
		"out":          true,
		".next":        true,
		".nuxt":        true,
		".cache":       true,
		"__pycache__":  true,
	}

	sensitiveConfigExts = map[string]bool{
		"":            true,
		".json":       true,
		".yaml":       true,
		".yml":        true,
		".toml":       true,
		".ini":        true,
		".conf":       true,
		".cfg":        true,
		".env":        true,
		".txt":        true,
		".xml":        true,
		".properties": true,
		".plist":      true,
		".csv":        true,
		".dat":        true,
	}

	rootSensitiveCandidates = []string{
		".env", ".env.local", ".env.production", ".env.development",
		".env.test", "credentials.json", "secrets.json", "client_secret.json",
		".npmrc", "id_rsa",
	}
)

// repoLock serializes operations on the same repository to prevent .git/index.lock collisions
// while supporting context-aware cancellation and non-blocking TryLock.
type repoLock struct {
	ch chan struct{}
}

func newRepoLock() *repoLock {
	return &repoLock{ch: make(chan struct{}, 1)}
}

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

// Service encapsulates Git CLI operations with safe argument isolation and per-repo locking.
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
	key := repoLockKey(projectPath)
	s.repoLocksMu.Lock()
	defer s.repoLocksMu.Unlock()
	lock, ok := s.repoLocks[key]
	if !ok {
		lock = newRepoLock()
		s.repoLocks[key] = lock
	}
	return lock
}

func repoLockKey(projectPath string) string {
	clean := filepath.Clean(strings.TrimSpace(projectPath))
	if abs, err := filepath.Abs(clean); err == nil {
		clean = abs
	}
	if runtime.GOOS == "windows" {
		clean = strings.ToLower(clean)
	}
	return clean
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

// ValidateGitBinary resolves and caches the git executable path via exec.LookPath.
func (s *Service) ValidateGitBinary() (string, error) {
	s.binMu.RLock()
	cached := s.resolvedBin
	s.binMu.RUnlock()
	if cached != "" {
		return cached, nil
	}

	resolved, err := exec.LookPath(s.gitPath)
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

	rawURL := strings.TrimSpace(remoteURL)
	u, err := url.Parse(rawURL)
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
	auth := base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("%s:%s", user, tok)))

	args := []string{"-c", "credential.helper="}
	extraEnv := map[string]string{
		"GIT_CONFIG_COUNT":   "1",
		"GIT_CONFIG_KEY_0":   fmt.Sprintf("http.%s.extraHeader", scopeURL),
		"GIT_CONFIG_VALUE_0": fmt.Sprintf("AUTHORIZATION: basic %s", auth),
	}
	return args, extraEnv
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

	// Prepend core.quotePath=false so Turkish/Unicode filenames are never octal-escaped.
	fullArgs := make([]string, 0, len(args)+2)
	fullArgs = append(fullArgs, "-c", "core.quotePath=false")
	fullArgs = append(fullArgs, args...)

	cmd := exec.CommandContext(cmdCtx, gitBin, fullArgs...)
	cmd.WaitDelay = 3 * time.Second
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
			flushSegment := func(seg string) {
				trimmed := strings.TrimSpace(seg)
				if trimmed != "" {
					opts.OnStderr(s.SanitizeOutput(trimmed))
				}
			}
			for {
				n, readErr := pr.Read(buf)
				for _, b := range buf[:n] {
					if b == '\r' || b == '\n' {
						if lineBuf.Len() > 0 {
							flushSegment(lineBuf.String())
							lineBuf.Reset()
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
				flushSegment(lineBuf.String())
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

	stdout := stdoutBuf.String()
	stderr := stderrBuf.String()

	cleanStdout := stdout
	if !opts.RawStdout {
		cleanStdout = s.SanitizeOutput(stdout)
	}
	cleanStderr := s.SanitizeOutput(stderr)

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
			errMsg = s.SanitizeOutput(runErr.Error())
			return cleanStdout, cleanStderr, fmt.Errorf("git komutu başarısız oldu (%s): %w", errMsg, runErr)
		}
		return cleanStdout, cleanStderr, fmt.Errorf("%s: %w", errMsg, runErr)
	}

	return cleanStdout, cleanStderr, nil
}

func mergeEnv(base []string, overrides map[string]string) []string {
	normalizeKey := func(k string) string {
		if runtime.GOOS == "windows" {
			return strings.ToUpper(k)
		}
		return k
	}

	overrideNormalized := make(map[string]bool, len(overrides))
	for k := range overrides {
		overrideNormalized[normalizeKey(k)] = true
	}

	result := make([]string, 0, len(base)+len(overrides))
	for _, entry := range base {
		idx := strings.IndexByte(entry, '=')
		if idx <= 0 {
			result = append(result, entry)
			continue
		}
		if !overrideNormalized[normalizeKey(entry[:idx])] {
			result = append(result, entry)
		}
	}
	for k, v := range overrides {
		result = append(result, fmt.Sprintf("%s=%s", k, v))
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

	// Fast path for standard .git directory (avoids spawning a subprocess per directory).
	if gitInfo.IsDir() {
		headInfo, headErr := os.Stat(filepath.Join(gitDir, "HEAD"))
		objInfo, objErr := os.Stat(filepath.Join(gitDir, "objects"))
		return headErr == nil && headInfo.Mode().IsRegular() && objErr == nil && objInfo.IsDir()
	}

	// .git regular file indicates a git worktree or submodule pointer; verify with git.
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

// InspectRepo gathers status, remote URL, last commit, sensitive files, and oversized files
// under a single repository lock with minimal Git subprocess invocations.
func (s *Service) InspectRepo(ctx context.Context, projectPath string) (*RepoInspection, error) {
	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return nil, err
	}
	defer unlock()

	out := &RepoInspection{}

	statusV2, statusErr := s.getStatusV2Core(ctx, projectPath)
	if statusErr != nil {
		out.StatusErr = statusErr
	} else {
		out.Status = statusV2
	}

	remoteURL, hasRemote, _ := s.getRemoteInfoUnlocked(ctx, projectPath, "origin")
	out.RemoteURL = remoteURL
	out.HasRemote = hasRemote

	if statusV2 != nil && statusV2.HasCommits {
		if lc, err := s.getLastCommitUnlocked(ctx, projectPath); err == nil {
			out.LastCommit = lc
		}
	}

	var knownFiles []models.ChangedFile
	if statusV2 != nil {
		knownFiles = statusV2.Files
	}
	out.SensitiveFiles = s.detectSensitiveFilesCore(ctx, projectPath, knownFiles, true)
	out.OversizedFiles = s.checkOversizedFilesCore(ctx, projectPath, DefaultFileLimitBytes, true)

	return out, nil
}

// GetStatusV2 parses git status with high precision using --porcelain=v2 -z.
// -z ensures NUL byte delimiters, preserving Turkish/Unicode characters and spaces in filenames.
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
	args := []string{
		"status",
		"--porcelain=v2",
		"--branch",
		"-z",
		"--untracked-files=all",
	}

	stdout, _, err := s.execUnlocked(ctx, projectPath, args, &ExecOptions{RawStdout: true})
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
			head := strings.TrimSpace(entry[14:])
			if head != "(detached)" && head != "" {
				result.Branch = head
			}
		case strings.HasPrefix(entry, "# branch.upstream "):
			result.HasUpstream = true
		case strings.HasPrefix(entry, "# branch.ab "):
			matches := reBranchAB.FindStringSubmatch(entry[12:])
			if len(matches) == 3 {
				result.Ahead, _ = strconv.Atoi(matches[1])
				result.Behind, _ = strconv.Atoi(matches[2])
			}
		case strings.HasPrefix(entry, "? "):
			relPath := entry[2:]
			result.Files = append(result.Files, models.ChangedFile{
				Path:        filepath.Clean(relPath),
				Status:      "??",
				Staged:      false,
				IsSensitive: s.IsSensitivePath(relPath),
			})
		case strings.HasPrefix(entry, "u "):
			parts := strings.SplitN(entry, " ", 11)
			if len(parts) < 11 {
				continue
			}
			relPath := parts[10]
			result.Files = append(result.Files, models.ChangedFile{
				Path:        filepath.Clean(relPath),
				Status:      "U",
				Staged:      false,
				IsSensitive: s.IsSensitivePath(relPath),
			})
		case strings.HasPrefix(entry, "1 "):
			parts := strings.SplitN(entry, " ", 9)
			if len(parts) < 9 || len(parts[1]) < 2 {
				continue
			}
			xy := parts[1]
			relPath := parts[8]
			staged := xy[0] != '.'
			code := xy[1]
			if staged {
				code = xy[0]
			}
			result.Files = append(result.Files, models.ChangedFile{
				Path:        filepath.Clean(relPath),
				Status:      string(code),
				Staged:      staged,
				IsSensitive: s.IsSensitivePath(relPath),
			})
		case strings.HasPrefix(entry, "2 "):
			parts := strings.SplitN(entry, " ", 10)
			if len(parts) < 10 || len(parts[1]) < 2 {
				continue
			}
			xy := parts[1]
			relPath := parts[9]
			// In -z mode, rename/copy entry is always followed by NUL-separated origPath.
			if i+1 < len(entries) {
				i++
			}
			staged := xy[0] != '.'
			statusCode := "R"
			if xy[0] == 'C' || xy[1] == 'C' {
				statusCode = "C"
			}
			result.Files = append(result.Files, models.ChangedFile{
				Path:        filepath.Clean(relPath),
				Status:      statusCode,
				Staged:      staged,
				IsSensitive: s.IsSensitivePath(relPath),
			})
		}
	}

	// Calculate ahead count if no upstream branch is configured.
	if !result.HasUpstream && result.HasCommits {
		revOut, _, revErr := s.execUnlocked(ctx, projectPath, []string{"rev-list", "--count", "HEAD", "--not", "--remotes"}, &ExecOptions{Timeout: 5 * time.Second})
		if revErr == nil {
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
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"symbolic-ref", "--short", "-q", "HEAD"}, &ExecOptions{Timeout: 5 * time.Second})
	if err == nil && strings.TrimSpace(stdout) != "" {
		return strings.TrimSpace(stdout), nil
	}
	stdout, _, err = s.execUnlocked(ctx, projectPath, []string{"rev-parse", "--abbrev-ref", "HEAD"}, &ExecOptions{Timeout: 5 * time.Second})
	if err != nil {
		return "", err
	}
	branch := strings.TrimSpace(stdout)
	if branch == "HEAD" {
		return "", nil // Detached HEAD
	}
	return branch, nil
}

func (s *Service) hasCommitsUnlocked(ctx context.Context, projectPath string) (bool, error) {
	_, _, err := s.execUnlocked(ctx, projectPath, []string{"rev-parse", "--verify", "--quiet", "HEAD"}, &ExecOptions{Timeout: 5 * time.Second})
	return err == nil, nil
}

func (s *Service) hasUpstreamUnlocked(ctx context.Context, projectPath string) (bool, error) {
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"}, &ExecOptions{Timeout: 5 * time.Second})
	return err == nil && strings.TrimSpace(stdout) != "", nil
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
	sep := "\x1f"
	format := fmt.Sprintf("%%H%s%%s%s%%an%s%%cr%s%%ci", sep, sep, sep, sep)
	stdout, _, err := s.execUnlocked(ctx, projectPath, []string{"log", "-1", fmt.Sprintf("--format=%s", format)}, &ExecOptions{Timeout: 5 * time.Second})
	if err != nil {
		return nil, err
	}
	parts := strings.Split(strings.TrimSpace(stdout), sep)
	if len(parts) < 5 {
		return nil, nil
	}
	return &models.LastCommit{
		Hash:         parts[0],
		Message:      parts[1],
		Author:       parts[2],
		RelativeTime: parts[3],
		Date:         parts[4],
	}, nil
}

// IsSensitivePath checks if a relative file path matches known secrets and keys patterns.
func (s *Service) IsSensitivePath(relPath string) bool {
	normalized := filepath.ToSlash(strings.TrimSpace(relPath))
	base := strings.ToLower(filepath.Base(normalized))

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
		if !isGitRepo {
			ignored := matchLocalGitIgnore(projectPath, present)
			for _, p := range present {
				if !ignored[p] {
					foundMap[p] = true
				}
			}
		} else {
			ignored := s.checkIgnoredUnlocked(ctx, projectPath, present)
			for _, p := range present {
				if !ignored[p] {
					foundMap[p] = true
				}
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
	input := strings.Join(slashPaths, "\n") + "\n"
	stdout, _, _ := s.execUnlocked(ctx, projectPath, []string{"check-ignore", "--stdin"}, &ExecOptions{
		Timeout: 5 * time.Second,
		Stdin:   strings.NewReader(input),
	})
	for _, l := range strings.Split(stdout, "\n") {
		l = strings.TrimSpace(l)
		if l != "" {
			ignoredMap[filepath.ToSlash(l)] = true
			ignoredMap[filepath.Clean(l)] = true
		}
	}
	return ignoredMap
}

// matchLocalGitIgnore provides best-effort .gitignore matching for non-git directories.
func matchLocalGitIgnore(projectPath string, candidates []string) map[string]bool {
	ignored := make(map[string]bool)
	data, err := os.ReadFile(filepath.Join(projectPath, ".gitignore"))
	if err != nil {
		return ignored
	}

	var rules []string
	for _, rawLine := range strings.Split(string(data), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		rules = append(rules, line)
	}

	for _, c := range candidates {
		matched := false
		for _, rule := range rules {
			negated := strings.HasPrefix(rule, "!")
			pattern := strings.TrimPrefix(rule, "!")
			pattern = strings.TrimPrefix(pattern, "/")
			if pattern == c {
				matched = !negated
				continue
			}
			if ok, err := filepath.Match(pattern, c); err == nil && ok {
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
		if clean == "" {
			continue
		}
		if !lineMap[clean] && !lineMap["/"+clean] {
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
		buf.WriteString("\n")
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
	const commonSecurity = `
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

# Logs & temporary files
*.log
npm-debug.log*
yarn-debug.log*
pnpm-debug.log*
.DS_Store
Thumbs.db
`
	switch stack {
	case models.StackNodeJS:
		return `# Dependencies
node_modules/
.pnp
.pnp.js

# Build outputs
dist/
build/
out/
.next/
.nuxt/
coverage/
.cache/

# IDE
.vscode/
.idea/
` + commonSecurity

	case models.StackPython:
		return `# Byte-compiled
__pycache__/
*.py[cod]
*$py.class

# Virtual environments
venv/
.venv/
env/
dist/
*.egg-info/
.pytest_cache/
` + commonSecurity

	case models.StackGo:
		return `# Binaries
*.exe
*.exe~
*.dll
*.so
*.dylib
bin/
` + commonSecurity

	case models.StackRust:
		return `# Cargo
/target/
` + commonSecurity

	case models.StackDotNet:
		return `# Build
bin/
obj/
*.user
*.suo
.vs/
` + commonSecurity

	case models.StackJava:
		return `# Java / Gradle / Maven
target/
build/
.gradle/
*.class
*.jar
*.war
.idea/
` + commonSecurity

	case models.StackPHP:
		return `# PHP / Composer
vendor/
.phpunit.result.cache
` + commonSecurity

	case models.StackRuby:
		return `# Ruby / Bundler
vendor/bundle/
.bundle/
*.gem
` + commonSecurity

	case models.StackFlutter, models.StackDart:
		return `# Dart / Flutter
.dart_tool/
.packages
build/
.flutter-plugins
.flutter-plugins-dependencies
` + commonSecurity

	default:
		return `# Build outputs
dist/
build/
out/
` + commonSecurity
	}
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

	if len(toAppend) > 0 {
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
		info, err := d.Info()
		if err == nil && info.Size() > limit {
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
	raw := strings.TrimSpace(name)
	slug := reWhitespace.ReplaceAllString(raw, "-")
	slug = reInvalidRepoChars.ReplaceAllString(slug, "")
	slug = reMultiDash.ReplaceAllString(slug, "-")
	slug = strings.Trim(slug, "._-")
	if len(slug) > 100 {
		slug = slug[:100]
	}
	slug = strings.Trim(slug, "._-")
	if slug == "" {
		slug = "project"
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

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return err
	}
	return s.addRemoteCore(ctx, projectPath, name, remoteURL)
}

func (s *Service) addRemoteCore(ctx context.Context, projectPath, name, remoteURL string) error {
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
	args := append([]string{"add"}, patterns...)
	stdout, stderr, err := s.execUnlocked(ctx, projectPath, args, nil)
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

// StageCommitAndPush atomically validates, stages, commits (if needed), and pushes under a single repo lock.
func (s *Service) StageCommitAndPush(
	ctx context.Context,
	projectPath string,
	remote string,
	commitMsg string,
	token string,
	username string,
	onProgress func(message string, percent int),
) error {
	if remote == "" {
		remote = "origin"
	}

	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return err
	}

	// Fail fast before mutating the index or creating a commit.
	remoteURL, hasRemote, _ := s.getRemoteInfoUnlocked(ctx, projectPath, remote)
	if !hasRemote {
		return fmt.Errorf("%w: '%s' uzak deposu tanımlı değil. Önce uzak depo bağlayın veya 'c' ile GitHub'da oluşturun", ErrNoRemote, remote)
	}

	branch, err := s.getBranchUnlocked(ctx, projectPath)
	if err != nil {
		return fmt.Errorf("mevcut branch okunamadı: %w", err)
	}
	if branch == "" {
		return fmt.Errorf("%w: push yapabilmek için önce bir branch'e geçin (ör. git checkout main)", ErrDetachedHEAD)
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
	projectPath string,
	remote string,
	token string,
	username string,
	onProgress func(message string, percent int),
) error {
	if remote == "" {
		remote = "origin"
	}

	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return err
	}

	remoteURL, hasRemote, _ := s.getRemoteInfoUnlocked(ctx, projectPath, remote)
	if !hasRemote {
		return fmt.Errorf("%w: '%s' uzak deposu tanımlı değil. Önce uzak depo bağlayın veya 'c' ile GitHub'da oluşturun", ErrNoRemote, remote)
	}

	branch, err := s.getBranchUnlocked(ctx, projectPath)
	if err != nil {
		return fmt.Errorf("mevcut branch okunamadı: %w", err)
	}
	if branch == "" {
		return fmt.Errorf("%w: push yapabilmek için önce bir branch'e geçin (ör. git checkout main)", ErrDetachedHEAD)
	}

	hasCommits, _ := s.hasCommitsUnlocked(ctx, projectPath)
	if !hasCommits {
		return fmt.Errorf("%w: push yapmadan önce değişiklikleri ekleyip en az bir commit oluşturun", ErrNoCommits)
	}

	if conflicts, inProgress := s.detectExistingConflictsCore(ctx, projectPath); len(conflicts) > 0 || inProgress {
		return &ConflictError{Files: conflicts, Aborted: false}
	}

	hasUpstream, _ := s.hasUpstreamUnlocked(ctx, projectPath)
	return s.pushCore(ctx, projectPath, remote, remoteURL, branch, hasUpstream, token, username, onProgress)
}

func (s *Service) pushCore(
	ctx context.Context,
	projectPath string,
	remote string,
	remoteURL string,
	branch string,
	hasUpstream bool,
	token string,
	username string,
	onProgress func(message string, percent int),
) error {
	authArgs, authEnv := s.BuildAuthConfig(token, username, remoteURL)

	doPush := func() (string, string, error) {
		var pushArgs []string
		pushArgs = append(pushArgs, authArgs...)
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
	isNonFastForward := strings.Contains(rawErr, "non-fast-forward") ||
		strings.Contains(rawErr, "fetch first") ||
		strings.Contains(rawErr, "updates were rejected")

	if !isNonFastForward {
		return s.translateGitError("Push", err, stdout, stderr)
	}

	// Automatic safe pull --rebase fallback (single attempt; stops cleanly on conflict).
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
	projectPath string,
	remote string,
	token string,
	username string,
	onProgress func(message string, percent int),
) error {
	if remote == "" {
		remote = "origin"
	}

	unlock, err := s.lockRepo(ctx, projectPath)
	if err != nil {
		return err
	}
	defer unlock()

	if err := s.validateRepoUnlocked(ctx, projectPath); err != nil {
		return err
	}

	remoteURL, hasRemote, _ := s.getRemoteInfoUnlocked(ctx, projectPath, remote)
	if !hasRemote {
		return fmt.Errorf("%w: '%s' uzak deposu tanımlı değil", ErrNoRemote, remote)
	}

	branch, err := s.getBranchUnlocked(ctx, projectPath)
	if err != nil {
		return fmt.Errorf("mevcut branch okunamadı: %w", err)
	}
	if branch == "" {
		return fmt.Errorf("%w: pull yapabilmek için önce bir branch'e geçin", ErrDetachedHEAD)
	}

	return s.pullCore(ctx, projectPath, remote, remoteURL, branch, token, username, onProgress)
}

func (s *Service) pullCore(
	ctx context.Context,
	projectPath string,
	remote string,
	remoteURL string,
	branch string,
	token string,
	username string,
	onProgress func(message string, percent int),
) error {
	// Single-pass pre-flight check for active merge/rebase, unmerged conflicts, and dirty tracked files.
	inProgress := s.hasInProgressMergeOrRebase(projectPath)
	statusV2, statusErr := s.getStatusV2Core(ctx, projectPath)
	if statusErr != nil {
		return statusErr
	}

	var conflicts []string
	var dirtyTracked []string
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
		return fmt.Errorf("%w (%s) — pull öncesinde bu değişiklikleri commit'leyin veya stash'leyin",
			ErrDirtyWorkingTree, strings.Join(dirtyTracked, ", "))
	}

	authArgs, authEnv := s.BuildAuthConfig(token, username, remoteURL)
	var pullArgs []string
	pullArgs = append(pullArgs, authArgs...)
	if statusV2.HasCommits {
		pullArgs = append(pullArgs, "pull", "--rebase", "--progress", remote, branch)
	} else {
		// Unborn branch (0 commits) does not support --rebase.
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

	// Detect merge/rebase conflicts, capture exact conflicted files, and abort safely even if ctx canceled.
	if isConflictOutput(stdout, stderr, pullErr) || s.hasInProgressMergeOrRebase(projectPath) {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		conflictFiles := s.collectConflictFilesCore(cleanupCtx, projectPath, stdout+"\n"+stderr)
		aborted := s.abortInProgressMergeOrRebase(cleanupCtx, projectPath)
		return &ConflictError{
			Files:   conflictFiles,
			Aborted: aborted,
			Err:     pullErr,
		}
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
	markers := []string{"MERGE_HEAD", "REBASE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"}
	for _, m := range markers {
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
			line := strings.TrimSpace(string(data))
			if strings.HasPrefix(line, "gitdir:") {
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
	case strings.Contains(combined, "exceeds github's file size limit") ||
		strings.Contains(combined, "gh001"):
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
	case strings.Contains(combined, "repository not found") ||
		strings.Contains(combined, "does not appear to be a git repository"):
		return fmt.Errorf("%s başarısız: Uzak depo bulunamadı veya erişim yetkiniz yok. Remote URL'yi kontrol edin ya da 'c' ile GitHub'da oluşturun: %w", action, err)
	case strings.Contains(combined, "could not resolve host") ||
		strings.Contains(combined, "failed to connect") ||
		strings.Contains(combined, "network is unreachable") ||
		strings.Contains(combined, "timed out") ||
		strings.Contains(combined, "connection reset"):
		return fmt.Errorf("%s başarısız: Ağ bağlantısı veya zaman aşımı hatası. İnternet bağlantınızı kontrol edip tekrar deneyin: %w", action, err)
	case strings.Contains(combined, "would be overwritten by merge") ||
		strings.Contains(combined, "would be overwritten by checkout"):
		return fmt.Errorf("%s başarısız: Yerel değişiklikler veya takipsiz dosyalar uzak güncellemelerle çakışıyor; önce commit veya stash yapın: %w", action, err)
	case strings.Contains(combined, "author identity unknown") ||
		strings.Contains(combined, "please tell me who you are"):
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
	if raw == "" {
		return ""
	}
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
	cloneURL string,
	targetDir string,
	token string,
	username string,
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

	stdout, stderr, err := s.execUnlocked(ctx, parent, cloneArgs, opts)
	if err != nil {
		return s.translateGitError("Klonlama (git clone)", err, stdout, stderr)
	}
	return nil
}
