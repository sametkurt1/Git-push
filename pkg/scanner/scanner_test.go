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

	// Create local folders
	_ = os.MkdirAll(filepath.Join(tempDir, "existing-repo-1"), 0755)
	_ = os.MkdirAll(filepath.Join(tempDir, "Existing-Repo-2"), 0755)
	// Create a file with same name as a repo (should still count as missing or handle safely)
	_ = os.WriteFile(filepath.Join(tempDir, "file-not-folder"), []byte("hi"), 0644)

	remoteRepos := []models.RemoteRepo{
		{Name: "existing-repo-1", Owner: "user", CloneURL: "https://github.com/user/existing-repo-1.git"},
		{Name: "existing-repo-2", Owner: "user", CloneURL: "https://github.com/user/existing-repo-2.git"}, // Case difference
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

func TestCloneMissingRepos(t *testing.T) {
	tempRoot := t.TempDir()
	sourceDir := filepath.Join(tempRoot, "source")
	targetDir := filepath.Join(tempRoot, "target")

	gitSvc := git.NewService("")
	ctx := context.Background()

	// Initialize source git repos
	for i := 1; i <= 3; i++ {
		repoDir := filepath.Join(sourceDir, fmt.Sprintf("source-repo-%d", i))
		_ = os.MkdirAll(repoDir, 0755)
		if err := gitSvc.InitRepo(ctx, repoDir); err != nil {
			t.Fatalf("failed to init repo: %v", err)
		}
		_ = os.WriteFile(filepath.Join(repoDir, "README.md"), []byte(fmt.Sprintf("repo %d", i)), 0644)
		_ = gitSvc.Add(ctx, repoDir, "-A")
		_ = gitSvc.Commit(ctx, repoDir, "initial commit")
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
