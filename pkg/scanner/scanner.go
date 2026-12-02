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
	"lost+found":                true,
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
		remoteCheckLimit: 3, // Max 3 concurrent GitHub API requests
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
	return s.scanSingleProject(ctx, projectPath, currentUser, token, refreshRemote, nil, nil)
}

func (s *Scanner) scanSingleProject(
	ctx context.Context,
	projectPath string,
	currentUser *models.GitHubUser,
	token string,
	refreshRemote bool,
	knownIsGit *bool,
	remoteSem chan struct{},
) *models.Project {
	if ctx == nil {
		ctx = context.Background()
	}

	trimmed := strings.TrimSpace(projectPath)
	if trimmed == "" {
		return &models.Project{
			Name:              "project",
			TechStack:         models.StackGeneral,
			Status:            models.StatusError,
			GitHubMatchStatus: models.MatchUnknown,
			Error:             "Dizin belirtilmedi",
			UpdatedAt:         time.Now(),
		}
	}

	cleanPath := filepath.Clean(trimmed)
	if absPath, absErr := filepath.Abs(cleanPath); absErr == nil {
		cleanPath = absPath
	}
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

	isGit := false
	if knownIsGit != nil {
		isGit = *knownIsGit
	} else {
		isGit = s.gitService.IsGitRepo(cleanPath)
	}

	techStack := s.gitService.DetectTechStack(cleanPath)
	_, giErr := os.Stat(filepath.Join(cleanPath, ".gitignore"))
	hasGitIgnore := giErr == nil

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

		if currentUser != nil && strings.TrimSpace(token) != "" && refreshRemote && s.githubClient != nil {
			res := s.checkRepoWithLimit(ctx, token, currentUser.Login, cleanRepoName, remoteSem)
			project.GitHubExists = res.Exists
			project.GitHubHTMLURL = res.HTMLURL
			project.GitHubCloneURL = res.CloneURL
			project.GitHubDefaultBranch = res.DefaultBranch
			project.IsRemoteEmpty = res.IsEmpty
			if res.Exists != nil && !*res.Exists {
				project.GitHubMatchStatus = models.MatchNotOnGitHub
			}
		}
		return project
	}

	// Single-lock, minimal-subprocess repository inspection
	insp, inspErr := s.gitService.InspectRepo(ctx, cleanPath)
	if inspErr != nil {
		project.Error = inspErr.Error()
		project.Status = models.StatusError
		return project
	}

	if insp.StatusErr != nil {
		project.Error = insp.StatusErr.Error()
	} else if insp.Status != nil {
		project.GitBranch = insp.Status.Branch
		project.AheadCount = insp.Status.Ahead
		project.BehindCount = insp.Status.Behind
		project.HasUpstream = insp.Status.HasUpstream
		project.ChangedFiles = insp.Status.Files
		project.ChangesCount = len(insp.Status.Files)
	}

	project.RemoteURL = insp.RemoteURL
	project.HasRemote = insp.HasRemote
	project.LastCommit = insp.LastCommit
	project.SensitiveFilesFound = insp.SensitiveFiles
	project.OversizedFiles = insp.OversizedFiles

	// Parse owner/repo from GitHub remote URL
	isGitHubRemote := false
	if project.HasRemote {
		owner, repo := parseRemoteURL(project.RemoteURL)
		if owner != "" && repo != "" {
			isGitHubRemote = true
			project.GitHubOwner = owner
			project.GitHubRepo = repo
		} else {
			project.GitHubOwner = ""
			project.GitHubMatchStatus = models.MatchDifferentRemote
		}
	}

	// Verify GitHub remote status if credentials are present or a GitHub remote is configured
	if !project.HasRemote {
		project.GitHubMatchStatus = models.MatchNoRemote
		if refreshRemote && s.githubClient != nil && strings.TrimSpace(token) != "" && project.GitHubOwner != "" && project.GitHubRepo != "" {
			res := s.checkRepoWithLimit(ctx, token, project.GitHubOwner, project.GitHubRepo, remoteSem)
			project.GitHubExists = res.Exists
			project.GitHubHTMLURL = res.HTMLURL
			project.GitHubCloneURL = res.CloneURL
			project.GitHubDefaultBranch = res.DefaultBranch
			project.IsRemoteEmpty = res.IsEmpty
		}
	} else if isGitHubRemote && refreshRemote && s.githubClient != nil {
		res := s.checkRepoWithLimit(ctx, token, project.GitHubOwner, project.GitHubRepo, remoteSem)
		project.GitHubExists = res.Exists
		project.GitHubHTMLURL = res.HTMLURL
		project.GitHubCloneURL = res.CloneURL
		project.GitHubDefaultBranch = res.DefaultBranch
		project.IsRemoteEmpty = res.IsEmpty

		switch {
		case res.Exists != nil && *res.Exists:
			if currentUser != nil && !strings.EqualFold(project.GitHubOwner, currentUser.Login) {
				project.GitHubMatchStatus = models.MatchDifferentRemote
			} else {
				project.GitHubMatchStatus = models.MatchMatched
			}
		case res.Exists != nil && !*res.Exists:
			project.GitHubMatchStatus = models.MatchNotOnGitHub
		default:
			project.GitHubMatchStatus = models.MatchUnverified
		}
	}

	// Determine final project status
	switch {
	case project.Error != "":
		project.Status = models.StatusError
	case project.GitHubMatchStatus == models.MatchNotOnGitHub || (project.GitHubExists != nil && !*project.GitHubExists):
		project.Status = models.StatusNotOnGitHub
	case project.ChangesCount > 0:
		project.Status = models.StatusHasChanges
	case !project.HasRemote:
		project.Status = models.StatusNoRemote
	case project.AheadCount > 0 && project.BehindCount > 0:
		project.Status = models.StatusDiverged
	case project.AheadCount > 0:
		project.Status = models.StatusAhead
	case project.BehindCount > 0:
		project.Status = models.StatusBehind
	default:
		project.Status = models.StatusClean
	}

	return project
}

func (s *Scanner) checkRepoWithLimit(
	ctx context.Context,
	token, owner, repo string,
	remoteSem chan struct{},
) *github.RepoCheckResult {
	if remoteSem != nil {
		select {
		case remoteSem <- struct{}{}:
			defer func() { <-remoteSem }()
		case <-ctx.Done():
			return &github.RepoCheckResult{Exists: nil, Error: ctx.Err().Error()}
		}
	}
	return s.githubClient.CheckRepoExists(ctx, token, owner, repo)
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

	trimmed := strings.TrimSpace(rootDir)
	if trimmed == "" {
		return nil, fmt.Errorf("taranacak dizin belirtilmedi")
	}

	cleanRoot := filepath.Clean(trimmed)
	if absRoot, absErr := filepath.Abs(cleanRoot); absErr == nil {
		cleanRoot = absRoot
	}
	entries, err := os.ReadDir(cleanRoot)
	if err != nil {
		return nil, fmt.Errorf("dizin okunamadı (%s): %w", cleanRoot, err)
	}

	type scanTarget struct {
		path       string
		knownIsGit *bool
	}

	var targets []scanTarget
	rootIsGit := s.gitService.IsGitRepo(cleanRoot)
	if rootIsGit {
		t := true
		targets = append(targets, scanTarget{path: cleanRoot, knownIsGit: &t})
	}

	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, ".") || ignoredDirs[strings.ToLower(name)] {
			continue
		}

		full := filepath.Join(cleanRoot, name)
		fi, err := os.Stat(full)
		if err != nil || !fi.IsDir() {
			continue
		}

		// If root itself is already a git repo, only include nested sub-repositories.
		if rootIsGit {
			if !s.gitService.IsGitRepo(full) {
				continue
			}
			t := true
			targets = append(targets, scanTarget{path: full, knownIsGit: &t})
			continue
		}

		targets = append(targets, scanTarget{path: full})
	}

	if len(targets) == 0 {
		return nil, nil
	}

	sem := make(chan struct{}, maxInt(1, s.scanLimit))
	remoteSem := make(chan struct{}, maxInt(1, s.remoteCheckLimit))
	var wg sync.WaitGroup
	var mu sync.Mutex
	projects := make([]*models.Project, 0, len(targets))

	for _, target := range targets {
		wg.Add(1)
		go func(t scanTarget) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}

			p := s.scanSingleProject(ctx, t.path, currentUser, token, refreshRemote, t.knownIsGit, remoteSem)
			if p != nil {
				mu.Lock()
				projects = append(projects, p)
				mu.Unlock()
			}
		}(target)
	}

	wg.Wait()

	if ctxErr := ctx.Err(); ctxErr != nil {
		return projects, fmt.Errorf("tarama kesildi: %w", ctxErr)
	}

	// Sort prioritized: urgency first, then alphabetically by name.
	priority := func(p *models.Project) int {
		switch {
		case len(p.SensitiveFilesFound) > 0:
			return 0
		case p.Status == models.StatusError:
			return 1
		case !p.IsGitRepo:
			return 2
		case !p.HasRemote || p.GitHubMatchStatus == models.MatchNotOnGitHub:
			return 3
		case p.Status == models.StatusDiverged || p.Status == models.StatusBehind:
			return 4
		case p.ChangesCount > 0 || p.AheadCount > 0:
			return 5
		default:
			return 6
		}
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
	if m := reGitHubRemoteFallback.FindStringSubmatch(raw); len(m) >= 3 {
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

// CloneProgressCallback receives serialized real-time progress events for repository clones.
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

	results := make([]CloneResult, len(missingRepos))
	if len(missingRepos) == 0 {
		return results
	}

	cleanRoot := filepath.Clean(rootDir)
	if err := os.MkdirAll(cleanRoot, 0755); err != nil {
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

	var progressMu sync.Mutex
	emitProgress := func(repoName, status, message string, percent int, err error) {
		if onProgress == nil {
			return
		}
		progressMu.Lock()
		defer progressMu.Unlock()
		onProgress(repoName, status, message, percent, err)
	}

	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup

	for i, repo := range missingRepos {
		wg.Add(1)
		go func(idx int, r models.RemoteRepo) {
			defer wg.Done()

			safeName := strings.TrimSpace(r.Name)
			if safeName == "" || safeName == "." || safeName == ".." || strings.ContainsAny(safeName, `/\:*?"<>|`) {
				err := fmt.Errorf("geçersiz depo adı: %q", r.Name)
				results[idx] = CloneResult{RepoName: r.Name, Success: false, Error: err}
				emitProgress(r.Name, "error", fmt.Sprintf("Geçersiz depo adı [%s]: %v", r.Name, err), 0, err)
				return
			}

			cloneURL := strings.TrimSpace(r.CloneURL)
			if cloneURL == "" {
				owner := strings.TrimSpace(r.Owner)
				if owner == "" {
					err := fmt.Errorf("klonlama URL'si ve depo sahibi eksik (%s)", r.Name)
					results[idx] = CloneResult{RepoName: r.Name, Success: false, Error: err}
					emitProgress(r.Name, "error", fmt.Sprintf("Klonlama başarısız [%s]: %v", r.Name, err), 0, err)
					return
				}
				cloneURL = fmt.Sprintf("https://github.com/%s/%s.git", owner, safeName)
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
				emitProgress(r.Name, "error", fmt.Sprintf("Klonlama iptal edildi [%s]: %v", r.Name, ctx.Err()), 0, ctx.Err())
				return
			}

			emitProgress(r.Name, "started", fmt.Sprintf("Klonlanıyor [%s]...", r.Name), 0, nil)

			cloneCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
			defer cancel()

			err := s.gitService.Clone(cloneCtx, cloneURL, targetDir, token, username, func(msg string, pct int) {
				emitProgress(r.Name, "progress", fmt.Sprintf("Klonlanıyor [%s]: %s", r.Name, msg), pct, nil)
			})

			if err != nil {
				results[idx] = CloneResult{
					RepoName: r.Name,
					Path:     targetDir,
					Success:  false,
					Error:    err,
				}
				emitProgress(r.Name, "error", fmt.Sprintf("Klonlama başarısız [%s]: %v", r.Name, err), 0, err)
				return
			}

			results[idx] = CloneResult{
				RepoName: r.Name,
				Path:     targetDir,
				Success:  true,
			}
			emitProgress(r.Name, "success", fmt.Sprintf("Başarıyla klonlandı [%s]", r.Name), 100, nil)
		}(i, repo)
	}

	wg.Wait()
	return results
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
