package scanner

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/models"
)

func TestParseRemoteURL(t *testing.T) {
	tests := []struct {
		url       string
		wantOwner string
		wantRepo  string
	}{
		{
			url:       "https://github.com/torvalds/linux.git",
			wantOwner: "torvalds",
			wantRepo:  "linux",
		},
		{
			url:       "https://github.com/torvalds/linux.git/",
			wantOwner: "torvalds",
			wantRepo:  "linux",
		},
		{
			url:       "https://github.com/charmbracelet/bubbletea",
			wantOwner: "charmbracelet",
			wantRepo:  "bubbletea",
		},
		{
			url:       "git@github.com:samet/git-push.git",
			wantOwner: "samet",
			wantRepo:  "git-push",
		},
		{
			url:       "ssh://git@github.com/samet/git-push.git",
			wantOwner: "samet",
			wantRepo:  "git-push",
		},
		{
			url:       "https://gitlab.com/user/non-github.git",
			wantOwner: "",
			wantRepo:  "",
		},
		{
			url:       "",
			wantOwner: "",
			wantRepo:  "",
		},
	}

	for _, tc := range tests {
		owner, repo := parseRemoteURL(tc.url)
		if owner != tc.wantOwner || repo != tc.wantRepo {
			t.Errorf("parseRemoteURL(%q) = (%q, %q); want (%q, %q)",
				tc.url, owner, repo, tc.wantOwner, tc.wantRepo)
		}
	}
}

func TestFilterMissingRepos(t *testing.T) {
	tempDir := t.TempDir()

	_ = os.MkdirAll(filepath.Join(tempDir, "existing-repo-1"), 0755)
	_ = os.MkdirAll(filepath.Join(tempDir, "Existing-Repo-2"), 0755)
	_ = os.WriteFile(filepath.Join(tempDir, "file-not-folder"), []byte("hi"), 0644)

	remoteRepos := []models.RemoteRepo{
		{Name: "existing-repo-1", Owner: "user", CloneURL: "https://github.com/user/existing-repo-1.git"},
		{Name: "existing-repo-2", Owner: "user", CloneURL: "https://github.com/user/existing-repo-2.git"},
		{Name: "missing-repo-1", Owner: "user", CloneURL: "https://github.com/user/missing-repo-1.git"},
		{Name: "missing-repo-2", Owner: "user", CloneURL: "https://github.com/user/missing-repo-2.git"},
		{Name: "file-not-folder", Owner: "user", CloneURL: "https://github.com/user/file-not-folder.git"},
	}

	sc := NewScanner(nil, nil)
	missing := sc.FilterMissingRepos(tempDir, remoteRepos)

	if len(missing) != 3 {
		t.Fatalf("expected 3 missing repos, got %d: %+v", len(missing), missing)
	}

	names := make(map[string]bool)
	for _, m := range missing {
		names[m.Name] = true
	}

	if !names["missing-repo-1"] || !names["missing-repo-2"] || !names["file-not-folder"] {
		t.Errorf("unexpected missing repos: %+v", missing)
	}
}

func TestScanDirectory_RootIsGitRepo(t *testing.T) {
	root := t.TempDir()
	gitSvc := git.NewService("")
	ctx := context.Background()

	if err := gitSvc.InitRepo(ctx, root); err != nil {
		t.Fatalf("InitRepo failed: %v", err)
	}
	// Non-git source subfolder inside the repo should NOT be treated as a separate project
	_ = os.MkdirAll(filepath.Join(root, "pkg"), 0755)
	_ = os.WriteFile(filepath.Join(root, "pkg", "main.go"), []byte("package main"), 0644)

	sc := NewScanner(gitSvc, nil)
	projects, err := sc.ScanDirectory(ctx, root, nil, "", false)
	if err != nil {
		t.Fatalf("ScanDirectory failed: %v", err)
	}
	if len(projects) != 1 {
		t.Fatalf("expected exactly 1 project (root git repo), got %d: %+v", len(projects), projects)
	}
	if projects[0].Path != filepath.Clean(root) || !projects[0].IsGitRepo {
		t.Errorf("unexpected project entry: %+v", projects[0])
	}
}

func TestCloneMissingRepos(t *testing.T) {
	tempRoot := t.TempDir()
	sourceDir := filepath.Join(tempRoot, "source")
	targetDir := filepath.Join(tempRoot, "target")

	gitSvc := git.NewService("")
	ctx := context.Background()

	for i := 1; i <= 3; i++ {
		repoDir := filepath.Join(sourceDir, fmt.Sprintf("source-repo-%d", i))
		_ = os.MkdirAll(repoDir, 0755)
		if err := gitSvc.InitRepo(ctx, repoDir); err != nil {
			t.Fatalf("failed to init repo: %v", err)
		}
		_, _, _ = gitSvc.Exec(ctx, repoDir, []string{"config", "user.name", "Test User"}, nil)
		_, _, _ = gitSvc.Exec(ctx, repoDir, []string{"config", "user.email", "test@example.com"}, nil)
		_ = os.WriteFile(filepath.Join(repoDir, "README.md"), []byte(fmt.Sprintf("repo %d", i)), 0644)
		if err := gitSvc.Add(ctx, repoDir, "-A"); err != nil {
			t.Fatalf("Add failed: %v", err)
		}
		if err := gitSvc.Commit(ctx, repoDir, "initial commit"); err != nil {
			t.Fatalf("Commit failed: %v", err)
		}
	}

	sc := NewScanner(gitSvc, nil)

	missing := []models.RemoteRepo{
		{Name: "cloned-repo-1", CloneURL: filepath.Join(sourceDir, "source-repo-1")},
		{Name: "cloned-repo-2", CloneURL: filepath.Join(sourceDir, "source-repo-2")},
		{Name: "cloned-repo-3", CloneURL: filepath.Join(sourceDir, "source-repo-3")},
	}

	var progressMu sync.Mutex
	var progressEvents []string

	results := sc.CloneMissingRepos(ctx, targetDir, missing, "", "", 2, func(repoName, status, message string, pct int, err error) {
		progressMu.Lock()
		defer progressMu.Unlock()
		progressEvents = append(progressEvents, fmt.Sprintf("%s:%s", repoName, status))
	})

	if len(results) != 3 {
		t.Fatalf("expected 3 results, got %d", len(results))
	}

	for _, res := range results {
		if !res.Success {
			t.Errorf("expected success for %s, got error: %v", res.RepoName, res.Error)
		}
		if !gitSvc.IsGitRepo(res.Path) {
			t.Errorf("expected cloned path %s to be a git repository", res.Path)
		}
	}

	progressMu.Lock()
	defer progressMu.Unlock()
	if len(progressEvents) == 0 {
		t.Error("expected progress events to be emitted")
	}
}

func TestScanSingleProject_NoRemoteAndNonGitHubRemote(t *testing.T) {
	ctx := context.Background()
	gitSvc := git.NewService("")
	sc := NewScanner(gitSvc, nil)

	// 1. Local git repo with commits and NO remote must report StatusNoRemote (not StatusAhead).
	noRemoteDir := filepath.Join(t.TempDir(), "local-only")
	if err := gitSvc.InitRepo(ctx, noRemoteDir); err != nil {
		t.Fatal(err)
	}
	_, _, _ = gitSvc.Exec(ctx, noRemoteDir, []string{"config", "user.name", "Test"}, nil)
	_, _, _ = gitSvc.Exec(ctx, noRemoteDir, []string{"config", "user.email", "test@example.com"}, nil)
	if err := os.WriteFile(filepath.Join(noRemoteDir, "a.txt"), []byte("x"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := gitSvc.Add(ctx, noRemoteDir, "-A"); err != nil {
		t.Fatal(err)
	}
	if err := gitSvc.Commit(ctx, noRemoteDir, "init"); err != nil {
		t.Fatal(err)
	}

	proj := sc.ScanSingleProject(ctx, noRemoteDir, nil, "", false)
	if proj.Status != models.StatusNoRemote {
		t.Fatalf("expected StatusNoRemote for local-only repo with commits, got %v", proj.Status)
	}

	// 2. Non-GitHub remote must be classified as MatchDifferentRemote with empty GitHubOwner.
	if err := gitSvc.AddRemote(ctx, noRemoteDir, "origin", "https://gitlab.com/team/app.git"); err != nil {
		t.Fatal(err)
	}
	projGitLab := sc.ScanSingleProject(ctx, noRemoteDir, &models.GitHubUser{Login: "samet"}, "tok", false)
	if projGitLab.GitHubMatchStatus != models.MatchDifferentRemote {
		t.Fatalf("expected MatchDifferentRemote for GitLab remote, got %v", projGitLab.GitHubMatchStatus)
	}
	if projGitLab.GitHubOwner != "" {
		t.Fatalf("expected empty GitHubOwner for GitLab remote, got %q", projGitLab.GitHubOwner)
	}
}

func TestScanDirectory_ReturnsErrorOnCanceledContext(t *testing.T) {
	root := t.TempDir()
	_ = os.MkdirAll(filepath.Join(root, "sub1"), 0755)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	sc := NewScanner(git.NewService(""), nil)
	if _, err := sc.ScanDirectory(ctx, root, nil, "", false); err == nil {
		t.Fatalf("expected ScanDirectory to return error on canceled context")
	}
}
