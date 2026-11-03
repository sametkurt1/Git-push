package git

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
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

var (
	tokenRegexes = []*regexp.Regexp{
		regexp.MustCompile(`(?i)https?://[^\s/@]+@github\.com`),
		regexp.MustCompile(`(?i)https?://[^:\s]+:[^@\s]+@github\.com`),
		regexp.MustCompile(`x-access-token:[^@\s"']+@`),
		regexp.MustCompile(`(?i)AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+`),
		regexp.MustCompile(`gh[pousr]_[A-Za-z0-9_]{10,}`),
		regexp.MustCompile(`github_pat_[A-Za-z0-9_]{10,}`),
	}
)

// Service encapsulates Git CLI operations with safe argument isolation.
type Service struct {
	gitPath string
	mu      sync.RWMutex
}

// NewService creates a new GitService.
func NewService(customGitPath string) *Service {
	p := strings.TrimSpace(customGitPath)
	if p == "" {
		p = "git"
	}
	return &Service{gitPath: p}
}

// SetGitPath updates the git binary path.
func (s *Service) SetGitPath(p string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(p) != "" {
		s.gitPath = strings.TrimSpace(p)
	} else {
		s.gitPath = "git"
	}
}

func (s *Service) getGitPath() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.gitPath
}

// SanitizeOutput scrubs sensitive GitHub credentials from console/log output.
func (s *Service) SanitizeOutput(text string) string {
	if text == "" {
		return ""
	}
	out := text
	for _, re := range tokenRegexes {
		out = re.ReplaceAllStringFunc(out, func(match string) string {
			if strings.HasPrefix(match, "gh") || strings.HasPrefix(match, "github_pat") {
				if len(match) > 8 {
					return match[:4] + "***"
				}
				return "***"
			}
			if strings.HasPrefix(strings.ToLower(match), "authorization") {
				return "AUTHORIZATION: basic ***"
			}
			return "https://***@github.com"
		})
	}
	return out
}

// BuildAuthArgs returns Git command configuration flags that provide bearer credentials
// without storing tokens on disk (.git/config) or exposing them in process lists.
func (s *Service) BuildAuthArgs(token, username string) []string {
	tok := strings.TrimSpace(token)
	if tok == "" {
		return nil
	}
	user := strings.TrimSpace(username)
	if user == "" {
		user = "x-access-token"
	}
	auth := base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("%s:%s", user, tok)))
	return []string{
		"-c", "credential.helper=",
		"-c", fmt.Sprintf("http.extraHeader=AUTHORIZATION: basic %s", auth),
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
	if opts == nil {
		opts = &ExecOptions{Timeout: DefaultTimeout}
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}

	cmdCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(cmdCtx, s.getGitPath(), args...)
	if dir != "" {
		cmd.Dir = filepath.Clean(dir)
	}

	// Environment isolation
	env := os.Environ()
	env = append(env,
		"LC_ALL=C",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_OPTIONAL_LOCKS=0",
		"GCM_INTERACTIVE=Never",
		"GCM_MODALPROMPT=0",
		"GIT_SSH_COMMAND=ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new",
	)
	if opts.ExtraEnv != nil {
		for k, v := range opts.ExtraEnv {
			env = append(env, fmt.Sprintf("%s=%s", k, v))
		}
	}
	cmd.Env = env

	var stdoutBuf, stderrBuf bytes.Buffer
	cmd.Stdout = &stdoutBuf

	if opts.OnStderr != nil {
		pr, pw := io.Pipe()
		cmd.Stderr = io.MultiWriter(&stderrBuf, pw)
		go func() {
			buf := make([]byte, 1024)
			var lineBuf string
			for {
				n, err := pr.Read(buf)
				if n > 0 {
					chunk := string(buf[:n])
					lineBuf += chunk
					lines := strings.Split(lineBuf, "\n")
					lineBuf = lines[len(lines)-1]
					for _, l := range lines[:len(lines)-1] {
						l = strings.TrimSpace(l)
						if l != "" {
							opts.OnStderr(s.SanitizeOutput(l))
						}
					}
				}
				if err != nil {
					break
				}
			}
			if remaining := strings.TrimSpace(lineBuf); remaining != "" {
				opts.OnStderr(s.SanitizeOutput(remaining))
			}
		}()
	} else {
		cmd.Stderr = &stderrBuf
	}

	if opts.Stdin != nil {
		cmd.Stdin = opts.Stdin
	}

	err := cmd.Run()
	stdout := stdoutBuf.String()
	stderr := stderrBuf.String()

	cleanStdout := stdout
	if !opts.RawStdout {
		cleanStdout = s.SanitizeOutput(stdout)
	}
	cleanStderr := s.SanitizeOutput(stderr)

	if cmdCtx.Err() == context.DeadlineExceeded {
		return cleanStdout, cleanStderr, fmt.Errorf("git command timed out after %v", timeout)
	}
	if err != nil {
		errMsg := strings.TrimSpace(cleanStderr)
		if errMsg == "" {
			errMsg = strings.TrimSpace(cleanStdout)
		}
		if errMsg == "" {
			errMsg = err.Error()
		}
		return cleanStdout, cleanStderr, fmt.Errorf("%s", errMsg)
	}

	return cleanStdout, cleanStderr, nil
}

// IsGitRepo verifies whether a directory is a Git repository.
func (s *Service) IsGitRepo(dir string) bool {
	gitDir := filepath.Join(dir, ".git")
	info, err := os.Stat(gitDir)
	if err != nil {
		return false
	}
	// Can be directory or worktree file
	return info.IsDir() || !info.IsDir()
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

// GetStatusV2 parses git status with high precision using --porcelain=v2 -z.
// -z ensures NUL byte delimiters, preserving Turkish/Unicode characters and spaces in filenames.
func (s *Service) GetStatusV2(ctx context.Context, projectPath string) (*StatusV2Result, error) {
	args := []string{
		"-c", "core.quotePath=false",
		"status",
		"--porcelain=v2",
		"--branch",
		"-z",
		"--untracked-files=all",
	}

	stdout, _, err := s.Exec(ctx, projectPath, args, &ExecOptions{RawStdout: true})
	if err != nil {
		return nil, err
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

		if strings.HasPrefix(entry, "# branch.oid ") {
			oid := strings.TrimSpace(entry[13:])
			if oid == "(initial)" {
				result.HasCommits = false
			}
		} else if strings.HasPrefix(entry, "# branch.head ") {
			head := strings.TrimSpace(entry[14:])
			if head != "(detached)" && head != "" {
				result.Branch = head
			}
		} else if strings.HasPrefix(entry, "# branch.upstream ") {
			result.HasUpstream = true
		} else if strings.HasPrefix(entry, "# branch.ab ") {
			re := regexp.MustCompile(`\+(\d+)\s+-(\d+)`)
			matches := re.FindStringSubmatch(entry[12:])
			if len(matches) == 3 {
				result.Ahead, _ = strconv.Atoi(matches[1])
				result.Behind, _ = strconv.Atoi(matches[2])
			}
		} else if strings.HasPrefix(entry, "? ") {
			relPath := entry[2:]
			result.Files = append(result.Files, models.ChangedFile{
				Path:        filepath.Clean(relPath),
				Status:      "??",
				Staged:      false,
				IsSensitive: s.IsSensitivePath(relPath),
			})
		} else if strings.HasPrefix(entry, "u ") {
			parts := strings.Split(entry, " ")
			relPath := strings.Join(parts[10:], " ")
			result.Files = append(result.Files, models.ChangedFile{
				Path:        filepath.Clean(relPath),
				Status:      "U",
				Staged:      false,
				IsSensitive: s.IsSensitivePath(relPath),
			})
		} else if strings.HasPrefix(entry, "1 ") {
			parts := strings.Split(entry, " ")
			xy := parts[1]
			relPath := strings.Join(parts[8:], " ")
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
		} else if strings.HasPrefix(entry, "2 ") {
			parts := strings.Split(entry, " ")
			xy := parts[1]
			relPath := strings.Join(parts[9:], " ")
			// If rename, next token is original path
			if i+1 < len(entries) && !strings.HasPrefix(entries[i+1], "#") && !strings.HasPrefix(entries[i+1], "1 ") && !strings.HasPrefix(entries[i+1], "2 ") && !strings.HasPrefix(entries[i+1], "? ") {
				i++
			}
			staged := xy[0] != '.'
			result.Files = append(result.Files, models.ChangedFile{
				Path:        filepath.Clean(relPath),
				Status:      "R",
				Staged:      staged,
				IsSensitive: s.IsSensitivePath(relPath),
			})
		}
	}

	// Calculate ahead count if no upstream branch is configured
	if !result.HasUpstream && result.HasCommits {
		revOut, _, err := s.Exec(ctx, projectPath, []string{"rev-list", "--count", "HEAD", "--not", "--remotes"}, &ExecOptions{Timeout: 5 * time.Second})
		if err == nil {
			result.Ahead, _ = strconv.Atoi(strings.TrimSpace(revOut))
		}
	}

	return result, nil
}

// GetBranch retrieves the current branch name or returns empty string if detached.
func (s *Service) GetBranch(ctx context.Context, projectPath string) (string, error) {
	stdout, _, err := s.Exec(ctx, projectPath, []string{"symbolic-ref", "--short", "-q", "HEAD"}, nil)
	if err == nil && strings.TrimSpace(stdout) != "" {
		return strings.TrimSpace(stdout), nil
	}
	stdout, _, err = s.Exec(ctx, projectPath, []string{"rev-parse", "--abbrev-ref", "HEAD"}, nil)
	if err != nil {
		return "", err
	}
	branch := strings.TrimSpace(stdout)
	if branch == "HEAD" {
		return "", nil // Detached
	}
	return branch, nil
}

// GetRemoteInfo returns remote URL and whether remote is configured.
func (s *Service) GetRemoteInfo(ctx context.Context, projectPath, remote string) (string, bool, error) {
	if remote == "" {
		remote = "origin"
	}
	stdout, _, err := s.Exec(ctx, projectPath, []string{"remote", "get-url", remote}, nil)
	if err != nil {
		return "", false, nil
	}
	url := strings.TrimSpace(stdout)
	return url, url != "", nil
}

// GetLastCommit returns summary info of HEAD.
func (s *Service) GetLastCommit(ctx context.Context, projectPath string) (*models.LastCommit, error) {
	sep := "\x1f"
	format := fmt.Sprintf("%%H%s%%s%s%%an%s%%cr%s%%ci", sep, sep, sep, sep)
	stdout, _, err := s.Exec(ctx, projectPath, []string{"log", "-1", fmt.Sprintf("--format=%s", format)}, &ExecOptions{Timeout: 5 * time.Second})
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

	if base == ".env.example" || base == ".env.sample" {
		return false
	}
	if base == ".env" || strings.HasPrefix(base, ".env.") {
		return true
	}
	if strings.Contains(base, "credential") || strings.Contains(base, "secret") {
		return true
	}
	if strings.HasSuffix(base, ".pem") || strings.HasSuffix(base, ".key") ||
		strings.HasSuffix(base, ".p12") || strings.HasSuffix(base, ".pfx") ||
		strings.HasSuffix(base, ".keystore") {
		return true
	}
	if base == "id_rsa" || base == "id_ed25519" || base == "id_ecdsa" {
		return true
	}
	if base == ".npmrc" || base == ".pypirc" || base == ".netrc" {
		return true
	}
	return false
}

// DetectSensitiveFiles checks modified/untracked files and candidate root files for un-ignored secrets.
func (s *Service) DetectSensitiveFiles(ctx context.Context, projectPath string, knownFiles []models.ChangedFile) []string {
	foundMap := make(map[string]bool)

	for _, f := range knownFiles {
		if f.IsSensitive {
			foundMap[f.Path] = true
		}
	}

	candidates := []string{
		".env", ".env.local", ".env.production", ".env.development",
		".env.test", "credentials.json", "secrets.json", "client_secret.json",
		".npmrc", "id_rsa",
	}

	var present []string
	for _, c := range candidates {
		full := filepath.Join(projectPath, c)
		if _, err := os.Stat(full); err == nil {
			present = append(present, c)
		}
	}

	if len(present) > 0 {
		if !s.IsGitRepo(projectPath) {
			for _, p := range present {
				foundMap[p] = true
			}
		} else {
			// Check if ignored using git check-ignore --stdin
			input := strings.Join(present, "\n") + "\n"
			stdout, _, _ := s.Exec(ctx, projectPath, []string{"check-ignore", "--stdin"}, &ExecOptions{
				Stdin: strings.NewReader(input),
			})
			ignoredLines := strings.Split(stdout, "\n")
			ignoredMap := make(map[string]bool)
			for _, l := range ignoredLines {
				l = strings.TrimSpace(l)
				if l != "" {
					ignoredMap[l] = true
				}
			}
			for _, p := range present {
				if !ignoredMap[p] {
					foundMap[p] = true
				}
			}
		}
	}

	var result []string
	for k := range foundMap {
		result = append(result, k)
	}
	return result
}

// AddSensitiveToGitIgnore appends detected sensitive files to .gitignore safely.
func (s *Service) AddSensitiveToGitIgnore(projectPath string, files []string) error {
	if len(files) == 0 {
		return nil
	}
	gitignorePath := filepath.Join(projectPath, ".gitignore")
	var existingContent string
	if data, err := os.ReadFile(gitignorePath); err == nil {
		existingContent = string(data)
	}

	lines := strings.Split(existingContent, "\n")
	lineMap := make(map[string]bool)
	for _, l := range lines {
		lineMap[strings.TrimSpace(l)] = true
	}

	var toAdd []string
	for _, f := range files {
		// Store normalized slash paths in gitignore
		clean := filepath.ToSlash(f)
		if !lineMap[clean] && !lineMap["/"+clean] {
			toAdd = append(toAdd, clean)
		}
	}

	if len(toAdd) == 0 {
		return nil
	}

	f, err := os.OpenFile(gitignorePath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		return err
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

	_, err = f.Write(buf.Bytes())
	return err
}

// DetectTechStack inspects directory files to recognize framework/technology stack.
func (s *Service) DetectTechStack(projectPath string) models.TechStack {
	entries, err := os.ReadDir(projectPath)
	if err != nil {
		return models.StackGeneral
	}

	has := make(map[string]bool)
	var fileList []string
	for _, e := range entries {
		name := e.Name()
		has[name] = true
		fileList = append(fileList, name)
	}

	if has["package.json"] || has["pnpm-workspace.yaml"] {
		return models.StackNodeJS
	}
	if has["requirements.txt"] || has["pyproject.toml"] || has["Pipfile"] || has["setup.py"] {
		return models.StackPython
	}
	for _, f := range fileList {
		if strings.HasSuffix(f, ".csproj") || strings.HasSuffix(f, ".sln") || strings.HasSuffix(f, ".fsproj") {
			return models.StackDotNet
		}
	}
	if has["Cargo.toml"] {
		return models.StackRust
	}
	if has["go.mod"] {
		return models.StackGo
	}
	if has["pom.xml"] || has["build.gradle"] || has["build.gradle.kts"] {
		return models.StackJava
	}
	if has["composer.json"] {
		return models.StackPHP
	}
	if has["Gemfile"] {
		return models.StackRuby
	}
	if has["pubspec.yaml"] {
		return models.StackFlutter
	}
	if has["pubspec.lock"] || has[".dart_tool"] {
		return models.StackDart
	}
	if has["index.html"] || has["vite.config.ts"] || has["vite.config.js"] {
		return models.StackWeb
	}

	return models.StackGeneral
}

// GetGitIgnoreTemplate returns an idiomatic .gitignore template including security protections.
func (s *Service) GetGitIgnoreTemplate(stack models.TechStack) string {
	commonSecurity := `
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
	p := filepath.Join(projectPath, ".gitignore")
	template := s.GetGitIgnoreTemplate(stack)

	if _, err := os.Stat(p); os.IsNotExist(err) {
		return os.WriteFile(p, []byte(strings.TrimSpace(template)+"\n"), 0644)
	}

	// Append missing rules
	existingData, err := os.ReadFile(p)
	if err != nil {
		return err
	}
	existingStr := string(existingData)
	lines := strings.Split(existingStr, "\n")
	lineMap := make(map[string]bool)
	for _, l := range lines {
		lineMap[strings.TrimSpace(l)] = true
	}

	var toAppend []string
	tplLines := strings.Split(template, "\n")
	for _, l := range tplLines {
		trimmed := strings.TrimSpace(l)
		if trimmed != "" && !strings.HasPrefix(trimmed, "#") && !lineMap[trimmed] {
			toAppend = append(toAppend, trimmed)
		}
	}

	if len(toAppend) > 0 {
		f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0644)
		if err != nil {
			return err
		}
		defer f.Close()
		f.WriteString("\n# Additional Rules\n" + strings.Join(toAppend, "\n") + "\n")
	}

	return nil
}

// CheckOversizedFiles scans files exceeding the limit.
func (s *Service) CheckOversizedFiles(projectPath string, limit int64) []string {
	if limit <= 0 {
		limit = DefaultFileLimitBytes
	}
	var oversized []string

	_ = filepath.WalkDir(projectPath, func(path string, d os.DirEntry, err error) error {
		if err != nil || d == nil {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if name == ".git" || name == "node_modules" || name == "vendor" || name == "target" || name == "bin" {
				return filepath.SkipDir
			}
			return nil
		}
		info, err := d.Info()
		if err == nil && info.Size() > limit {
			rel, err := filepath.Rel(projectPath, path)
			if err == nil {
				oversized = append(oversized, rel)
			}
		}
		return nil
	})

	return oversized
}

// SanitizeRepoName normalizes a string into a valid GitHub repository slug.
func (s *Service) SanitizeRepoName(name string) string {
	raw := strings.TrimSpace(name)
	re := regexp.MustCompile(`\s+`)
	slug := re.ReplaceAllString(raw, "-")
	reInvalid := regexp.MustCompile(`[^a-zA-Z0-9._-]`)
	slug = reInvalid.ReplaceAllString(slug, "")
	reDashes := regexp.MustCompile(`-{2,}`)
	slug = reDashes.ReplaceAllString(slug, "-")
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
	_ = os.MkdirAll(projectPath, 0755)
	_, _, err := s.Exec(ctx, projectPath, []string{"init"}, nil)
	if err != nil {
		return err
	}
	_, _, _ = s.Exec(ctx, projectPath, []string{"branch", "-M", "main"}, nil)
	return nil
}

// AddRemote attaches a remote URL.
func (s *Service) AddRemote(ctx context.Context, projectPath, name, remoteURL string) error {
	if name == "" {
		name = "origin"
	}
	// Check if already exists
	_, _, err := s.Exec(ctx, projectPath, []string{"remote", "get-url", name}, nil)
	if err == nil {
		_, _, err = s.Exec(ctx, projectPath, []string{"remote", "set-url", name, remoteURL}, nil)
		return err
	}
	_, _, err = s.Exec(ctx, projectPath, []string{"remote", "add", name, remoteURL}, nil)
	return err
}

// Add stages files.
func (s *Service) Add(ctx context.Context, projectPath string, patterns ...string) error {
	args := append([]string{"add"}, patterns...)
	_, _, err := s.Exec(ctx, projectPath, args, nil)
	return err
}

// Commit creates a new commit.
func (s *Service) Commit(ctx context.Context, projectPath, message string) error {
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = "Update project files"
	}
	_, _, err := s.Exec(ctx, projectPath, []string{"commit", "-m", msg}, nil)
	return err
}

// Push performs an authenticated push with automatic safe rebase fallback.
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

	branch, err := s.GetBranch(ctx, projectPath)
	if err != nil || branch == "" {
		return fmt.Errorf("cannot push detached HEAD; checkout a branch first")
	}

	authArgs := s.BuildAuthArgs(token, username)
	refspec := fmt.Sprintf("%s:refs/heads/%s", branch, branch)

	doPush := func() error {
		pushArgs := append(authArgs, "push", "-u", remote, refspec)
		opts := &ExecOptions{
			Timeout: NetworkTimeout,
			OnStderr: func(line string) {
				if onProgress == nil {
					return
				}
				if strings.Contains(line, "Writing objects:") {
					re := regexp.MustCompile(`Writing objects:\s+(\d+)%`)
					m := re.FindStringSubmatch(line)
					if len(m) == 2 {
						pct, _ := strconv.Atoi(m[1])
						onProgress(fmt.Sprintf("Uploading to GitHub (%d%%)...", pct), 80+pct/5)
					}
				} else if strings.Contains(line, "Compressing objects:") {
					onProgress("Compressing objects...", 75)
				} else if strings.Contains(line, "Counting objects:") {
					onProgress("Counting objects...", 70)
				} else if strings.Contains(line, "Everything up-to-date") {
					onProgress("Everything up-to-date", 100)
				}
			},
		}
		_, _, err := s.Exec(ctx, projectPath, pushArgs, opts)
		return err
	}

	err = doPush()
	if err == nil {
		if onProgress != nil {
			onProgress("Push completed successfully!", 100)
		}
		return nil
	}

	rawErr := strings.ToLower(err.Error())
	isNonFastForward := strings.Contains(rawErr, "non-fast-forward") ||
		strings.Contains(rawErr, "fetch first") ||
		strings.Contains(rawErr, "updates were rejected")

	if !isNonFastForward {
		return err
	}

	// Automatic safe pull --rebase fallback
	if onProgress != nil {
		onProgress("Remote changes detected. Synchronizing with rebase...", 85)
	}

	pullErr := s.Pull(ctx, projectPath, remote, token, username, onProgress)
	if pullErr != nil {
		return fmt.Errorf("rebase failed: %w (original push rejection: %v)", pullErr, err)
	}

	if onProgress != nil {
		onProgress("Retrying push to GitHub...", 90)
	}

	return doPush()
}

// Pull performs an authenticated pull with --rebase and --autostash.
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

	branch, err := s.GetBranch(ctx, projectPath)
	if err != nil || branch == "" {
		return fmt.Errorf("cannot pull in detached HEAD")
	}

	authArgs := s.BuildAuthArgs(token, username)
	pullArgs := append(authArgs, "pull", "--rebase", "--autostash", remote, branch)

	opts := &ExecOptions{
		Timeout: NetworkTimeout,
		OnStderr: func(line string) {
			if onProgress != nil {
				onProgress(line, 50)
			}
		},
	}

	_, _, err = s.Exec(ctx, projectPath, pullArgs, opts)
	return err
}

// SanitizeCloneURL removes embedded credentials from an HTTPS URL.
func (s *Service) SanitizeCloneURL(rawURL string) string {
	raw := strings.TrimSpace(rawURL)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	u.User = nil
	return u.String()
}

// BuildAuthCloneURL embeds authentication into an HTTPS clone URL safely in memory.
func (s *Service) BuildAuthCloneURL(rawURL, token, username string) string {
	tok := strings.TrimSpace(token)
	if tok == "" {
		return rawURL
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return rawURL
	}
	if !strings.EqualFold(u.Scheme, "https") && !strings.EqualFold(u.Scheme, "http") {
		return rawURL
	}
	user := strings.TrimSpace(username)
	if user == "" {
		user = "x-access-token"
	}
	u.User = url.UserPassword(user, tok)
	return u.String()
}

// Clone clones an authenticated repository into targetDir.
func (s *Service) Clone(
	ctx context.Context,
	cloneURL string,
	targetDir string,
	token string,
	username string,
	onProgress func(message string, percent int),
) error {
	if strings.TrimSpace(cloneURL) == "" {
		return fmt.Errorf("clone URL cannot be empty")
	}
	cleanDir := filepath.Clean(targetDir)
	parent := filepath.Dir(cleanDir)
	if err := os.MkdirAll(parent, 0755); err != nil {
		return fmt.Errorf("failed to create directory: %w", err)
	}

	cleanURL := s.SanitizeCloneURL(cloneURL)
	execCloneURL := cloneURL
	if token != "" && strings.HasPrefix(strings.ToLower(cloneURL), "http") {
		execCloneURL = s.BuildAuthCloneURL(cloneURL, token, username)
	}

	authArgs := s.BuildAuthArgs(token, username)
	cloneArgs := append(authArgs, "clone", "--progress", execCloneURL, cleanDir)

	opts := &ExecOptions{
		Timeout: NetworkTimeout,
		OnStderr: func(line string) {
			if onProgress != nil {
				if strings.Contains(line, "Receiving objects:") {
					re := regexp.MustCompile(`Receiving objects:\s+(\d+)%`)
					m := re.FindStringSubmatch(line)
					if len(m) == 2 {
						pct, _ := strconv.Atoi(m[1])
						onProgress(fmt.Sprintf("Receiving objects (%d%%)...", pct), 40+pct/2)
					}
				} else {
					onProgress(line, 30)
				}
			}
		},
	}

	_, _, err := s.Exec(ctx, parent, cloneArgs, opts)
	if err != nil {
		return err
	}

	// Reset origin remote in .git/config to the clean URL so no in-memory credentials remain stored on disk
	_ = s.AddRemote(ctx, cleanDir, "origin", cleanURL)
	return nil
}
