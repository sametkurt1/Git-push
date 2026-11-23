package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/samet/github-push-manager/pkg/models"
)

func setupTestRepoWithIdentity(t *testing.T, svc *Service, dir string) {
	t.Helper()
	ctx := context.Background()
	if err := svc.InitRepo(ctx, dir); err != nil {
		t.Fatalf("InitRepo failed: %v", err)
	}
	if _, _, err := svc.Exec(ctx, dir, []string{"config", "user.name", "Test User"}, nil); err != nil {
		t.Fatalf("config user.name failed: %v", err)
	}
	if _, _, err := svc.Exec(ctx, dir, []string{"config", "user.email", "test@example.com"}, nil); err != nil {
		t.Fatalf("config user.email failed: %v", err)
	}
}

func TestSanitizeOutput(t *testing.T) {
	svc := NewService("")

	tests := []struct {
		input    string
		expected string
	}{
		{
			input:    "fatal: remote error: https://ghp_1234567890abcdef@github.com/repo",
			expected: "fatal: remote error: https://***@github.com/repo",
		},
		{
			input:    "Using token github_pat_11AAAAAAA_testtoken123456 in session",
			expected: "Using token gith*** in session",
		},
		{
			input:    "Header AUTHORIZATION: basic dXNlcjpnaHBfdG9rZW4=",
			expected: "Header AUTHORIZATION: basic ***",
		},
		{
			input:    "Header Bearer secret_jwt_token_123",
			expected: "Header Bearer ***",
		},
		{
			input:    "Clean output without secrets",
			expected: "Clean output without secrets",
		},
	}

	for _, tc := range tests {
		got := svc.SanitizeOutput(tc.input)
		if got != tc.expected {
			t.Errorf("SanitizeOutput(%q) = %q; want %q", tc.input, got, tc.expected)
		}
	}
}

func TestIsSensitivePath(t *testing.T) {
	svc := NewService("")

	sensitive := []string{
		".env",
		".env.local",
		".env.production",
		"credentials.json",
		"secrets.json",
		"id_rsa",
		"server.key",
		"cert.pem",
		".npmrc",
	}

	for _, f := range sensitive {
		if !svc.IsSensitivePath(f) {
			t.Errorf("expected %q to be sensitive", f)
		}
	}

	nonSensitive := []string{
		"main.go",
		"package.json",
		"README.md",
		".env.example",
		"env.go",
	}

	for _, f := range nonSensitive {
		if svc.IsSensitivePath(f) {
			t.Errorf("expected %q to be non-sensitive", f)
		}
	}
}

func TestSanitizeRepoName(t *testing.T) {
	svc := NewService("")

	tests := []struct {
		input    string
		expected string
	}{
		{"My Great Project", "My-Great-Project"},
		{"proj---name", "proj-name"},
		{"...special!@#$%chars...", "specialchars"},
		{"", "project"},
	}

	for _, tc := range tests {
		got := svc.SanitizeRepoName(tc.input)
		if got != tc.expected {
			t.Errorf("SanitizeRepoName(%q) = %q; want %q", tc.input, got, tc.expected)
		}
	}
}

func TestDetectTechStack(t *testing.T) {
	svc := NewService("")
	tmp := t.TempDir()

	if err := os.WriteFile(filepath.Join(tmp, "go.mod"), []byte("module test"), 0644); err != nil {
		t.Fatal(err)
	}
	stack := svc.DetectTechStack(tmp)
	if stack != models.StackGo {
		t.Errorf("expected StackGo, got %v", stack)
	}
}

func TestSanitizeCloneURL(t *testing.T) {
	svc := NewService("")

	clean := svc.SanitizeCloneURL("https://samet:ghp_1234567890abcdef@github.com/samet/my-repo.git")
	if clean != "https://github.com/samet/my-repo.git" {
		t.Errorf("SanitizeCloneURL = %q; want https://github.com/samet/my-repo.git", clean)
	}

	// Local Windows or Unix filesystem paths must not be altered
	localPath := filepath.Join("C:", "Users", "Samet", "source-repo")
	if got := svc.SanitizeCloneURL(localPath); got != localPath {
		t.Errorf("SanitizeCloneURL altered local path: got %q, want %q", got, localPath)
	}
}

func TestValidateRepoAndBinary(t *testing.T) {
	svc := NewService("")
	ctx := context.Background()

	if _, err := svc.ValidateGitBinary(); err != nil {
		t.Fatalf("ValidateGitBinary failed: %v", err)
	}

	badSvc := NewService("nonexistent-git-binary-xyz")
	if _, err := badSvc.ValidateGitBinary(); !errors.Is(err, ErrGitNotFound) {
		t.Fatalf("expected ErrGitNotFound, got %v", err)
	}

	missingDir := filepath.Join(t.TempDir(), "does-not-exist")
	if err := svc.ValidateRepo(ctx, missingDir); err == nil {
		t.Fatal("expected error for nonexistent directory")
	}

	plainDir := t.TempDir()
	if svc.IsGitRepo(plainDir) {
		t.Fatal("plain directory must not be detected as git repo")
	}
	if err := svc.ValidateRepo(ctx, plainDir); !errors.Is(err, ErrNotGitRepo) {
		t.Fatalf("expected ErrNotGitRepo, got %v", err)
	}

	repoDir := filepath.Join(t.TempDir(), "valid-repo")
	setupTestRepoWithIdentity(t, svc, repoDir)
	if !svc.IsGitRepo(repoDir) {
		t.Fatal("initialized repo should be detected as git repo")
	}
	if err := svc.ValidateRepo(ctx, repoDir); err != nil {
		t.Fatalf("ValidateRepo failed on valid repo: %v", err)
	}
}

func TestGetStatusV2_TurkishAndRename(t *testing.T) {
	svc := NewService("")
	ctx := context.Background()
	repoDir := filepath.Join(t.TempDir(), "turkish-repo")
	setupTestRepoWithIdentity(t, svc, repoDir)

	subDir := filepath.Join(repoDir, "Şeyler")
	if err := os.MkdirAll(subDir, 0755); err != nil {
		t.Fatal(err)
	}
	turkishFile := filepath.Join(subDir, "günlük şey.txt")
	if err := os.WriteFile(turkishFile, []byte("merhaba"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "#orig.txt"), []byte("rename me"), 0644); err != nil {
		t.Fatal(err)
	}

	statusBefore, err := svc.GetStatusV2(ctx, repoDir)
	if err != nil {
		t.Fatalf("GetStatusV2 failed: %v", err)
	}
	if statusBefore.HasCommits {
		t.Errorf("expected HasCommits=false before initial commit")
	}
	foundTurkish := false
	for _, f := range statusBefore.Files {
		if filepath.ToSlash(f.Path) == "Şeyler/günlük şey.txt" {
			foundTurkish = true
		}
	}
	if !foundTurkish {
		t.Fatalf("expected unquoted Turkish file path, got files: %+v", statusBefore.Files)
	}

	if err := svc.Add(ctx, repoDir, "-A"); err != nil {
		t.Fatal(err)
	}
	if err := svc.Commit(ctx, repoDir, "initial"); err != nil {
		t.Fatal(err)
	}

	// Trigger a staged rename from "#orig.txt" (leading '#') to "yeni ad.txt"
	if _, _, err := svc.Exec(ctx, repoDir, []string{"mv", "#orig.txt", "yeni ad.txt"}, nil); err != nil {
		t.Fatal(err)
	}

	statusAfter, err := svc.GetStatusV2(ctx, repoDir)
	if err != nil {
		t.Fatalf("GetStatusV2 after rename failed: %v", err)
	}
	if len(statusAfter.Files) != 1 || statusAfter.Files[0].Status != "R" || statusAfter.Files[0].Path != "yeni ad.txt" {
		t.Fatalf("unexpected rename status: %+v", statusAfter.Files)
	}
}

func TestPush_AutoUpstream_EmptyRepo_DetachedHEAD(t *testing.T) {
	svc := NewService("")
	ctx := context.Background()
	root := t.TempDir()

	bareDir := filepath.Join(root, "remote.git")
	if _, _, err := svc.Exec(ctx, root, []string{"init", "--bare", "-b", "main", bareDir}, nil); err != nil {
		t.Fatalf("bare init failed: %v", err)
	}

	localDir := filepath.Join(root, "local")
	setupTestRepoWithIdentity(t, svc, localDir)
	if err := svc.AddRemote(ctx, localDir, "origin", bareDir); err != nil {
		t.Fatal(err)
	}

	// 1. Empty repo (0 commits) must fail with ErrNoCommits
	if err := svc.Push(ctx, localDir, "origin", "", "", nil); !errors.Is(err, ErrNoCommits) {
		t.Fatalf("expected ErrNoCommits, got %v", err)
	}

	// 2. Create first commit and push -> should automatically set upstream (-u origin main)
	if err := os.WriteFile(filepath.Join(localDir, "README.md"), []byte("hello"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := svc.StageCommitAndPush(ctx, localDir, "origin", "first commit", "", "", nil); err != nil {
		t.Fatalf("StageCommitAndPush failed: %v", err)
	}

	st, err := svc.GetStatusV2(ctx, localDir)
	if err != nil {
		t.Fatal(err)
	}
	if !st.HasUpstream {
		t.Fatalf("expected upstream to be automatically configured after Push")
	}

	// 3. Detached HEAD must fail with ErrDetachedHEAD
	if _, _, err := svc.Exec(ctx, localDir, []string{"checkout", "--detach", "HEAD"}, nil); err != nil {
		t.Fatal(err)
	}
	if err := svc.Push(ctx, localDir, "origin", "", "", nil); !errors.Is(err, ErrDetachedHEAD) {
		t.Fatalf("expected ErrDetachedHEAD, got %v", err)
	}
}

func TestPull_DirtyAndConflictHandling(t *testing.T) {
	svc := NewService("")
	ctx := context.Background()
	root := t.TempDir()

	bareDir := filepath.Join(root, "remote.git")
	if _, _, err := svc.Exec(ctx, root, []string{"init", "--bare", "-b", "main", bareDir}, nil); err != nil {
		t.Fatalf("bare init failed: %v", err)
	}

	repoA := filepath.Join(root, "repoA")
	setupTestRepoWithIdentity(t, svc, repoA)
	if err := svc.AddRemote(ctx, repoA, "origin", bareDir); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoA, "conflict.txt"), []byte("base line\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := svc.StageCommitAndPush(ctx, repoA, "origin", "base", "", "", nil); err != nil {
		t.Fatalf("initial push failed: %v", err)
	}

	repoB := filepath.Join(root, "repoB")
	if err := svc.Clone(ctx, bareDir, repoB, "", "", nil); err != nil {
		t.Fatalf("clone repoB failed: %v", err)
	}
	if _, _, err := svc.Exec(ctx, repoB, []string{"config", "user.name", "User B"}, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.Exec(ctx, repoB, []string{"config", "user.email", "b@example.com"}, nil); err != nil {
		t.Fatal(err)
	}

	// Repo B pushes conflicting change
	if err := os.WriteFile(filepath.Join(repoB, "conflict.txt"), []byte("change from B\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := svc.StageCommitAndPush(ctx, repoB, "origin", "commit B", "", "", nil); err != nil {
		t.Fatalf("push from B failed: %v", err)
	}

	// 1. Dirty tracked modification in repoA must stop Pull with ErrDirtyWorkingTree
	if err := os.WriteFile(filepath.Join(repoA, "conflict.txt"), []byte("dirty local\n"), 0644); err != nil {
		t.Fatal(err)
	}
	err := svc.Pull(ctx, repoA, "origin", "", "", nil)
	if !errors.Is(err, ErrDirtyWorkingTree) {
		t.Fatalf("expected ErrDirtyWorkingTree, got %v", err)
	}

	// 2. Commit conflicting change in repoA, then Pull -> must detect CONFLICT, report conflict.txt, and abort cleanly
	if err := svc.Add(ctx, repoA, "-A"); err != nil {
		t.Fatal(err)
	}
	if err := svc.Commit(ctx, repoA, "commit A"); err != nil {
		t.Fatal(err)
	}

	err = svc.Pull(ctx, repoA, "origin", "", "", nil)
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict, got %v", err)
	}

	var conflictErr *ConflictError
	if !errors.As(err, &conflictErr) {
		t.Fatalf("expected *ConflictError, got %T", err)
	}
	if len(conflictErr.Files) == 0 || conflictErr.Files[0] != "conflict.txt" {
		t.Fatalf("expected conflict.txt in ConflictError.Files, got %v", conflictErr.Files)
	}
	if !conflictErr.Aborted {
		t.Fatalf("expected failed rebase to be aborted safely")
	}

	// Ensure repoA is not stuck in detached rebasing HEAD
	branch, bErr := svc.GetBranch(ctx, repoA)
	if bErr != nil || branch != "main" {
		t.Fatalf("expected branch 'main' after safe abort, got %q (err=%v)", branch, bErr)
	}

	// 3. Push with remote conflict must trigger auto-rebase fallback once, detect CONFLICT, abort, and NOT retry blindly
	pushErr := svc.Push(ctx, repoA, "origin", "", "", nil)
	if !errors.Is(pushErr, ErrConflict) {
		t.Fatalf("expected Push to fail with ErrConflict on auto-rebase conflict, got %v", pushErr)
	}
	var pushConflict *ConflictError
	if !errors.As(pushErr, &pushConflict) || len(pushConflict.Files) == 0 || pushConflict.Files[0] != "conflict.txt" {
		t.Fatalf("expected conflict.txt in Push ConflictError, got %+v", pushConflict)
	}
}

func TestConcurrentRepoLocking(t *testing.T) {
	svc := NewService("")
	ctx := context.Background()
	repoDir := filepath.Join(t.TempDir(), "concurrent-repo")
	setupTestRepoWithIdentity(t, svc, repoDir)

	// Verify TryLockRepo exclusivity
	unlock, ok := svc.TryLockRepo(repoDir)
	if !ok {
		t.Fatal("expected initial TryLockRepo to succeed")
	}
	if _, ok2 := svc.TryLockRepo(repoDir); ok2 {
		t.Fatal("expected second TryLockRepo while locked to return false")
	}
	unlock()

	// Concurrent writes serialized by per-repo lock must never fail with index.lock errors
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			fname := filepath.Join(repoDir, fmt.Sprintf("file-%d.txt", idx))
			if err := os.WriteFile(fname, []byte("data"), 0644); err != nil {
				errs <- err
				return
			}
			if err := svc.Add(ctx, repoDir, filepath.Base(fname)); err != nil {
				errs <- err
				return
			}
			if _, err := svc.GetStatusV2(ctx, repoDir); err != nil {
				errs <- err
				return
			}
		}(i)
	}
	wg.Wait()
	close(errs)

	for err := range errs {
		if err != nil && strings.Contains(err.Error(), "index.lock") {
			t.Fatalf("unexpected index.lock race error: %v", err)
		}
		if err != nil {
			t.Fatalf("concurrent repo operation failed: %v", err)
		}
	}
}

func TestExec_StderrCallbackNoLeak(t *testing.T) {
	svc := NewService("")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var mu sync.Mutex
	var lines []string
	_, _, _ = svc.Exec(ctx, "", []string{"version"}, &ExecOptions{
		Timeout: 5 * time.Second,
		OnStderr: func(line string) {
			mu.Lock()
			lines = append(lines, line)
			mu.Unlock()
		},
	})
}

func TestBuildAuthConfig_ScopedToGitHubAndNoArgvSecret(t *testing.T) {
	svc := NewService("")

	args, env := svc.BuildAuthConfig("ghp_supersecret12345", "samet", "https://github.com/samet/repo.git")
	if len(args) != 2 || args[0] != "-c" || args[1] != "credential.helper=" {
		t.Fatalf("unexpected auth args: %v", args)
	}
	for _, a := range args {
		if strings.Contains(a, "ghp_supersecret12345") || strings.Contains(strings.ToLower(a), "authorization") {
			t.Fatalf("token leaked into CLI args: %q", a)
		}
	}
	if env["GIT_CONFIG_COUNT"] != "1" || env["GIT_CONFIG_KEY_0"] != "http.https://github.com/.extraHeader" {
		t.Fatalf("unexpected auth env keys: %+v", env)
	}
	if !strings.HasPrefix(env["GIT_CONFIG_VALUE_0"], "AUTHORIZATION: basic ") {
		t.Fatalf("expected AUTHORIZATION basic header in env, got %q", env["GIT_CONFIG_VALUE_0"])
	}

	// Non-GitHub hosts, SSH URLs, and local paths must NOT receive GitHub PAT.
	for _, remoteURL := range []string{
		"https://gitlab.com/org/repo.git",
		"git@github.com:samet/repo.git",
		"ssh://git@github.com/samet/repo.git",
		filepath.Join("C:", "repos", "bare.git"),
	} {
		a, e := svc.BuildAuthConfig("ghp_supersecret12345", "samet", remoteURL)
		if len(a) != 0 || len(e) != 0 {
			t.Errorf("expected no GitHub auth for %q, got args=%v env=%v", remoteURL, a, e)
		}
	}
}

func TestIsSensitivePath_NoSourceCodeFalsePositives(t *testing.T) {
	svc := NewService("")

	nonSensitive := []string{
		"pkg/auth/secret_service.go",
		"src/credentials_helper.ts",
		"secrets.example.json",
		".env.template",
		"id_rsa.pub",
	}
	for _, f := range nonSensitive {
		if svc.IsSensitivePath(f) {
			t.Errorf("expected %q NOT to be flagged as sensitive", f)
		}
	}

	if got := svc.SanitizeOutput("fatal: https://user:secretpass@gitlab.com/org/repo.git"); got != "fatal: https://***@gitlab.com/org/repo.git" {
		t.Errorf("unexpected generic URL sanitization: %q", got)
	}
}

func TestDetectSensitiveFiles_NonGitRespectsGitIgnore(t *testing.T) {
	svc := NewService("")
	dir := t.TempDir()
	ctx := context.Background()

	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("API_KEY=123"), 0644); err != nil {
		t.Fatal(err)
	}

	foundBefore := svc.DetectSensitiveFiles(ctx, dir, nil)
	if len(foundBefore) != 1 || foundBefore[0] != ".env" {
		t.Fatalf("expected .env to be detected before protection, got %v", foundBefore)
	}

	if err := svc.AddSensitiveToGitIgnore(dir, []string{".env", "./.env"}); err != nil {
		t.Fatalf("AddSensitiveToGitIgnore failed: %v", err)
	}

	foundAfter := svc.DetectSensitiveFiles(ctx, dir, nil)
	if len(foundAfter) != 0 {
		t.Fatalf("expected .env to be ignored after AddSensitiveToGitIgnore on non-git dir, got %v", foundAfter)
	}
}

func TestCheckOversizedFiles_IgnoresGitIgnoredUntracked(t *testing.T) {
	svc := NewService("")
	repoDir := filepath.Join(t.TempDir(), "oversized-repo")
	setupTestRepoWithIdentity(t, svc, repoDir)

	if err := os.WriteFile(filepath.Join(repoDir, ".gitignore"), []byte("ignored.bin\n"), 0644); err != nil {
		t.Fatal(err)
	}
	payload := make([]byte, 2048)
	if err := os.WriteFile(filepath.Join(repoDir, "ignored.bin"), payload, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "unignored.bin"), payload, 0644); err != nil {
		t.Fatal(err)
	}

	found := svc.CheckOversizedFiles(repoDir, 1024)
	if len(found) != 1 || found[0] != "unignored.bin" {
		t.Fatalf("expected only unignored.bin, got %v", found)
	}

	insp, err := svc.InspectRepo(context.Background(), repoDir)
	if err != nil {
		t.Fatalf("InspectRepo failed: %v", err)
	}
	if insp.Status == nil || insp.Status.Branch != "main" {
		t.Fatalf("expected InspectRepo branch main, got %+v", insp.Status)
	}
}

func TestStageCommitAndPush_FailFastNoMutation(t *testing.T) {
	svc := NewService("")
	ctx := context.Background()
	repoDir := filepath.Join(t.TempDir(), "no-remote-repo")
	setupTestRepoWithIdentity(t, svc, repoDir)

	if err := os.WriteFile(filepath.Join(repoDir, "hello.txt"), []byte("hi"), 0644); err != nil {
		t.Fatal(err)
	}

	// Must fail with ErrNoRemote BEFORE staging or creating any commit.
	err := svc.StageCommitAndPush(ctx, repoDir, "origin", "should not commit", "", "", nil)
	if !errors.Is(err, ErrNoRemote) {
		t.Fatalf("expected ErrNoRemote, got %v", err)
	}

	st, stErr := svc.GetStatusV2(ctx, repoDir)
	if stErr != nil {
		t.Fatal(stErr)
	}
	if st.HasCommits {
		t.Fatalf("StageCommitAndPush must not create commits when remote is missing")
	}
	if len(st.Files) != 1 || st.Files[0].Staged {
		t.Fatalf("StageCommitAndPush must not stage files when remote is missing, got %+v", st.Files)
	}

	// Whitespace path must be rejected cleanly.
	if svc.IsGitRepo("   ") {
		t.Fatalf("IsGitRepo must return false for whitespace path")
	}
	if err := svc.ValidateRepo(ctx, "   "); err == nil {
		t.Fatalf("ValidateRepo must fail for whitespace path")
	}
}

func TestDetectTechStack_FlutterVsDart(t *testing.T) {
	svc := NewService("")

	flutterDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(flutterDir, "pubspec.yaml"), []byte("name: app\ndependencies:\n  flutter:\n    sdk: flutter\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if got := svc.DetectTechStack(flutterDir); got != models.StackFlutter {
		t.Errorf("expected StackFlutter, got %v", got)
	}

	dartDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dartDir, "pubspec.yaml"), []byte("name: cli\nenvironment:\n  sdk: '>=3.0.0'\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if got := svc.DetectTechStack(dartDir); got != models.StackDart {
		t.Errorf("expected StackDart, got %v", got)
	}
}
