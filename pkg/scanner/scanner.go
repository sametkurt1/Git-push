package scanner

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/github"
	"github.com/samet/github-push-manager/pkg/models"
)

var ignoredDirs = map[string]bool{
	"node_modules":              true,
	"$recycle.bin":              true,
	"system volume information": true,
	"dist":                      true,
	"build":                     true,
	"out":                       true,
	"target":                    true,
	"__pycache__":               true,
	".venv":                     true,
	"venv":                      true,
	"env":                       true,
	".next":                     true,
	".nuxt":                     true,
	".cache":                    true,
	"coverage":                  true,
	"vendor":                    true,
	"obj":                       true,
	"bin":                       true,
	".git":                      true,
}

var reGitHubRemoteFallback = regexp.MustCompile(`(?i)github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?/?$`)

// Scanner scans local directories and coordinates Git and GitHub verification concurrently.
type Scanner struct {
	gitService       *git.Service
	githubClient     *github.Client
	scanLimit        int
	remoteCheckLimit int
}

// NewScanner creates a new Scanner instance.
func NewScanner(gitService *git.Service, githubClient *github.Client) *Scanner {
	return &Scanner{
		gitService:       gitService,
		githubClient:     githubClient,
		scanLimit:        6, // Max 6 concurrent disk/git scans
		remoteCheckLimit: 3, // Max 3 concurrent remote network requests
	}
}

// ScanSingleProject inspects a single directory and evaluates its Git and GitHub status.
func (s *Scanner) ScanSingleProject(
	ctx context.Context,
	projectPath string,
	currentUser *models.GitHubUser,
	token string,
	refreshRemote bool,
) *models.Project {
	cleanPath := filepath.Clean(projectPath)
	name := filepath.Base(cleanPath)
	if name == "" || name == "." {
		name = "project"
	}
	cleanRepoName := s.gitService.SanitizeRepoName(name)

	info, err := os.Stat(cleanPath)
	if err != nil || !info.IsDir() {
		return &models.Project{
			Path:              cleanPath,
			Name:              name,
			IsGitRepo:         false,
			TechStack:         models.StackGeneral,
			Status:            models.StatusError,
			GitHubMatchStatus: models.MatchUnknown,
			Error:             "Dizin bulunamadı veya erişilemiyor",
			UpdatedAt:         time.Now(),
		}
	}

	isGit := s.gitService.IsGitRepo(cleanPath)
	techStack := s.gitService.DetectTechStack(cleanPath)
	hasGitIgnore := false
	if _, err := os.Stat(filepath.Join(cleanPath, ".gitignore")); err == nil {
		hasGitIgnore = true
	}

	project := &models.Project{
		Path:              cleanPath,
		Name:              name,
		IsGitRepo:         isGit,
		TechStack:         techStack,
		HasGitIgnore:      hasGitIgnore,
		GitHubRepo:        cleanRepoName,
		GitHubMatchStatus: models.MatchUnknown,
		Status:            models.StatusClean,
		UpdatedAt:         time.Now(),
	}

	if currentUser != nil {
		project.GitHubOwner = currentUser.Login
	}

	// Non-git project
	if !isGit {
		project.Status = models.StatusNotGit
		project.GitHubMatchStatus = models.MatchNotGit
		project.SensitiveFilesFound = s.gitService.DetectSensitiveFiles(ctx, cleanPath, nil)

		if currentUser != nil && token != "" && refreshRemote && s.githubClient != nil {
			res := s.githubClient.CheckRepoExists(ctx, token, currentUser.Login, cleanRepoName)
			project.GitHubExists = res.Exists
			project.GitHubHTMLURL = res.HTMLURL
			if res.Exists != nil && !*res.Exists {
				project.GitHubMatchStatus = models.MatchNotOnGitHub
			}
		}
		return project
	}

	// Git status v2 parsing
	statusV2, statusErr := s.gitService.GetStatusV2(ctx, cleanPath)
	if statusErr != nil {
		project.Error = statusErr.Error()
	} else if statusV2 != nil {
		project.GitBranch = statusV2.Branch
		project.AheadCount = statusV2.Ahead
		project.BehindCount = statusV2.Behind
		project.HasUpstream = statusV2.HasUpstream
		project.ChangedFiles = statusV2.Files
		project.ChangesCount = len(statusV2.Files)
	}

	// Remote info
	remoteURL, hasRemote, _ := s.gitService.GetRemoteInfo(ctx, cleanPath, "origin")
	project.RemoteURL = remoteURL
	project.HasRemote = hasRemote

	// Parse owner/repo from GitHub remote URL
	isGitHubRemote := false
	if hasRemote {
		owner, repo := parseRemoteURL(remoteURL)
		if owner != "" && repo != "" {
			isGitHubRemote = true
			project.GitHubOwner = owner
			project.GitHubRepo = repo
		}
	}

	// Last commit
	if lastCommit, err := s.gitService.GetLastCommit(ctx, cleanPath); err == nil {
		project.LastCommit = lastCommit
	}

	// Sensitive files detection
	project.SensitiveFilesFound = s.gitService.DetectSensitiveFiles(ctx, cleanPath, project.ChangedFiles)

	// Oversized files check (>100MB)
	project.OversizedFiles = s.gitService.CheckOversizedFiles(cleanPath, git.DefaultFileLimitBytes)

	// Verify GitHub remote status if credentials are present or GitHub remote is configured
	if refreshRemote && s.githubClient != nil && (token != "" || isGitHubRemote) {
		owner := project.GitHubOwner
		repo := project.GitHubRepo
		if owner == "" && currentUser != nil {
			owner = currentUser.Login
		}
		if repo == "" {
			repo = cleanRepoName
		}

		if owner != "" && repo != "" && (!hasRemote || isGitHubRemote) {
			res := s.githubClient.CheckRepoExists(ctx, token, owner, repo)
			project.GitHubExists = res.Exists
			project.GitHubHTMLURL = res.HTMLURL
			project.IsRemoteEmpty = res.IsEmpty

			if !project.HasRemote {
				project.GitHubMatchStatus = models.MatchNoRemote
			} else if res.Exists != nil && *res.Exists {
				if currentUser != nil && !strings.EqualFold(owner, currentUser.Login) {
					project.GitHubMatchStatus = models.MatchDifferentRemote
				} else {
					project.GitHubMatchStatus = models.MatchMatched
				}
			} else if res.Exists != nil && !*res.Exists {
				project.GitHubMatchStatus = models.MatchNotOnGitHub
			} else {
				project.GitHubMatchStatus = models.MatchUnverified
			}
		} else if !project.HasRemote {
			project.GitHubMatchStatus = models.MatchNoRemote
		}
	} else if !project.HasRemote {
		project.GitHubMatchStatus = models.MatchNoRemote
	}

	// Determine final project status
	if project.Error != "" {
		project.Status = models.StatusError
	} else if project.GitHubMatchStatus == models.MatchNotOnGitHub || (project.GitHubExists != nil && !*project.GitHubExists) {
		project.Status = models.StatusNotOnGitHub
	} else if project.ChangesCount > 0 {
		project.Status = models.StatusHasChanges
	} else if project.AheadCount > 0 && project.BehindCount > 0 {
		project.Status = models.StatusDiverged
	} else if project.AheadCount > 0 {
		project.Status = models.StatusAhead
	} else if project.BehindCount > 0 {
		project.Status = models.StatusBehind
	} else if !project.HasRemote {
		project.Status = models.StatusNoRemote
	} else {
		project.Status = models.StatusClean
	}

	return project
}

// ScanDirectory scans immediate subdirectories concurrently.
func (s *Scanner) ScanDirectory(
	ctx context.Context,
	rootDir string,
	currentUser *models.GitHubUser,
	token string,
	refreshRemote bool,
) ([]*models.Project, error) {
	if ctx == nil {
		ctx = context.Background()
	}

	cleanRoot := filepath.Clean(rootDir)
	entries, err := os.ReadDir(cleanRoot)
	if err != nil {
		return nil, fmt.Errorf("dizin okunamadı (%s): %w", cleanRoot, err)
	}

	var targets []string
	rootIsGit := s.gitService.IsGitRepo(cleanRoot)
	if rootIsGit {
		targets = append(targets, cleanRoot)
	}

	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		if ignoredDirs[strings.ToLower(name)] {
			continue
		}

		full := filepath.Join(cleanRoot, name)
		fi, err := os.Stat(full)
		if err != nil || !fi.IsDir() {
			continue
		}

		// If root itself is already a git repo, only include nested sub-repositories.
		if rootIsGit && !s.gitService.IsGitRepo(full) {
			continue
		}
		targets = append(targets, full)
	}

	if len(targets) == 0 {
		return nil, nil
	}

	sem := make(chan struct{}, s.scanLimit)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var projects []*models.Project

	for _, target := range targets {
		wg.Add(1)
		go func(path string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}

			p := s.ScanSingleProject(ctx, path, currentUser, token, refreshRemote)
			if p != nil {
				mu.Lock()
				projects = append(projects, p)
				mu.Unlock()
			}
		}(target)
	}

	wg.Wait()

	// Sort prioritized: urgency first, then alphabetically by name.
	priority := func(p *models.Project) int {
		if len(p.SensitiveFilesFound) > 0 {
			return 0
		}
		if p.Status == models.StatusError {
			return 1
		}
		if !p.IsGitRepo {
			return 2
		}
		if !p.HasRemote || p.GitHubMatchStatus == models.MatchNotOnGitHub {
			return 3
		}
		if p.Status == models.StatusDiverged || p.Status == models.StatusBehind {
			return 4
		}
		if p.ChangesCount > 0 || p.AheadCount > 0 {
			return 5
		}
		return 6
	}

	sort.Slice(projects, func(i, j int) bool {
		pi := priority(projects[i])
		pj := priority(projects[j])
		if pi != pj {
			return pi < pj
		}
		return strings.ToLower(projects[i].Name) < strings.ToLower(projects[j].Name)
	})

	return projects, nil
}

// parseRemoteURL parses a GitHub remote URL (SSH or HTTPS) into owner and repo.
func parseRemoteURL(remoteURL string) (string, string) {
	raw := strings.TrimSpace(remoteURL)
	if raw == "" || !strings.Contains(strings.ToLower(raw), "github.com") {
		return "", ""
	}

	// SSH format: git@github.com:owner/repo.git
	if strings.HasPrefix(raw, "git@") {
		parts := strings.SplitN(raw, ":", 2)
		if len(parts) == 2 {
			pathPart := strings.TrimSuffix(strings.Trim(parts[1], "/"), ".git")
			sub := strings.Split(pathPart, "/")
			if len(sub) == 2 && sub[0] != "" && sub[1] != "" {
				return sub[0], sub[1]
			}
		}
	}

	// HTTPS / SSH-scheme format: https://github.com/owner/repo.git or ssh://git@github.com/owner/repo.git
	if u, err := url.Parse(raw); err == nil && strings.Contains(strings.ToLower(u.Host), "github.com") {
		pathPart := strings.TrimSuffix(strings.Trim(u.Path, "/"), ".git")
		parts := strings.Split(pathPart, "/")
		if len(parts) >= 2 && parts[len(parts)-2] != "" && parts[len(parts)-1] != "" {
			return parts[len(parts)-2], parts[len(parts)-1]
		}
	}

	// Fallback regex
	m := reGitHubRemoteFallback.FindStringSubmatch(raw)
	if len(m) >= 3 {
		return m[1], m[2]
	}

	return "", ""
}

// FilterMissingRepos identifies remote repositories that do not have a corresponding subfolder
// inside the target directory.
func (s *Scanner) FilterMissingRepos(rootDir string, remoteRepos []models.RemoteRepo) []models.RemoteRepo {
	cleanRoot := filepath.Clean(rootDir)
	entries, err := os.ReadDir(cleanRoot)
	if err != nil {
		return remoteRepos
	}

	localDirs := make(map[string]bool)
	for _, e := range entries {
		if e.IsDir() {
			localDirs[strings.ToLower(e.Name())] = true
		}
	}

	var missing []models.RemoteRepo
	for _, repo := range remoteRepos {
		name := strings.TrimSpace(repo.Name)
		if name == "" {
			continue
		}
		if !localDirs[strings.ToLower(name)] {
			targetPath := filepath.Join(cleanRoot, name)
			if fi, err := os.Stat(targetPath); os.IsNotExist(err) || (err == nil && !fi.IsDir()) {
				missing = append(missing, repo)
			}
		}
	}
	return missing
}

// FindMissingRepos fetches all repositories owned by the user from GitHub API
// and identifies those missing from rootDir.
func (s *Scanner) FindMissingRepos(ctx context.Context, rootDir string, token string) ([]models.RemoteRepo, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("uzak depoları getirmek için GitHub token gereklidir")
	}

	remoteRepos, err := s.githubClient.ListUserRepos(ctx, token)
	if err != nil {
		return nil, fmt.Errorf("GitHub depoları alınamadı: %w", err)
	}

	return s.FilterMissingRepos(rootDir, remoteRepos), nil
}

// CloneProgressCallback receives real-time progress events for repository clones.
type CloneProgressCallback func(repoName, status, message string, percent int, err error)

// CloneResult captures the outcome of an individual repository clone.
type CloneResult struct {
	RepoName string
	Path     string
	Success  bool
	Error    error
}

// CloneMissingRepos clones missing repositories into rootDir concurrently with a worker limit.
func (s *Scanner) CloneMissingRepos(
	ctx context.Context,
	rootDir string,
	missingRepos []models.RemoteRepo,
	token string,
	username string,
	concurrency int,
	onProgress CloneProgressCallback,
) []CloneResult {
	if ctx == nil {
		ctx = context.Background()
	}
	if concurrency <= 0 {
		concurrency = 3
	}

	cleanRoot := filepath.Clean(rootDir)
	if err := os.MkdirAll(cleanRoot, 0755); err != nil {
		results := make([]CloneResult, len(missingRepos))
		for i, r := range missingRepos {
			results[i] = CloneResult{
				RepoName: r.Name,
				Path:     cleanRoot,
				Success:  false,
				Error:    fmt.Errorf("hedef dizin oluşturulamadı: %w", err),
			}
		}
		return results
	}

	results := make([]CloneResult, len(missingRepos))
	if len(missingRepos) == 0 {
		return results
	}

	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup

	for i, repo := range missingRepos {
		wg.Add(1)
		go func(idx int, r models.RemoteRepo) {
			defer wg.Done()

			safeName := strings.TrimSpace(r.Name)
			if safeName == "" || safeName == "." || safeName == ".." || strings.ContainsAny(safeName, `/\`) {
				err := fmt.Errorf("geçersiz depo adı: %q", r.Name)
				results[idx] = CloneResult{RepoName: r.Name, Success: false, Error: err}
				if onProgress != nil {
					onProgress(r.Name, "error", fmt.Sprintf("Geçersiz depo adı [%s]: %v", r.Name, err), 0, err)
				}
				return
			}

			targetDir := filepath.Join(cleanRoot, safeName)

			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				results[idx] = CloneResult{
					RepoName: r.Name,
					Path:     targetDir,
					Success:  false,
					Error:    ctx.Err(),
				}
				if onProgress != nil {
					onProgress(r.Name, "error", fmt.Sprintf("Klonlama iptal edildi [%s]: %v", r.Name, ctx.Err()), 0, ctx.Err())
				}
				return
			}

			if onProgress != nil {
				onProgress(r.Name, "started", fmt.Sprintf("Klonlanıyor [%s]...", r.Name), 0, nil)
			}

			cloneURL := r.CloneURL
			if cloneURL == "" {
				cloneURL = fmt.Sprintf("https://github.com/%s/%s.git", r.Owner, safeName)
			}

			cloneCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
			defer cancel()

			err := s.gitService.Clone(cloneCtx, cloneURL, targetDir, token, username, func(msg string, pct int) {
				if onProgress != nil {
					onProgress(r.Name, "progress", fmt.Sprintf("Klonlanıyor [%s]: %s", r.Name, msg), pct, nil)
				}
			})

			if err != nil {
				results[idx] = CloneResult{
					RepoName: r.Name,
					Path:     targetDir,
					Success:  false,
					Error:    err,
				}
				if onProgress != nil {
					onProgress(r.Name, "error", fmt.Sprintf("Klonlama başarısız [%s]: %v", r.Name, err), 0, err)
				}
			} else {
				results[idx] = CloneResult{
					RepoName: r.Name,
					Path:     targetDir,
					Success:  true,
				}
				if onProgress != nil {
					onProgress(r.Name, "success", fmt.Sprintf("Başarıyla klonlandı [%s]", r.Name), 100, nil)
				}
			}
		}(i, repo)
	}

	wg.Wait()
	return results
}
