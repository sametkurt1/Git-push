package ui

import (
	"errors"
	"strings"
	"testing"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/samet/github-push-manager/pkg/config"
	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/github"
	"github.com/samet/github-push-manager/pkg/models"
)

func setupTestModel(t *testing.T) Model {
	t.Helper()
	gitSvc := git.NewService("")
	ghClient := github.NewClient()
	cfgMgr, err := config.NewManagerWithDir(t.TempDir())
	if err != nil {
		t.Fatalf("NewManagerWithDir failed: %v", err)
	}
	m := NewModel(gitSvc, ghClient, cfgMgr, t.TempDir())
	m.width = 100
	m.height = 30
	m.token = "fake-token"
	return m
}

func TestCloneMissingFlow_SelectAndClone(t *testing.T) {
	m := setupTestModel(t)

	remoteRepos := []models.RemoteRepo{
		{Name: "repo-alpha", CloneURL: "https://github.com/user/repo-alpha.git", Private: false},
		{Name: "repo-beta", CloneURL: "https://github.com/user/repo-beta.git", Private: true},
		{Name: "repo-gamma", CloneURL: "https://github.com/user/repo-gamma.git", Private: false},
	}

	newM, _ := m.Update(missingReposFoundMsg{repos: remoteRepos})
	m = newM.(Model)

	if m.mode != modeSelectMissingRepos {
		t.Fatalf("expected modeSelectMissingRepos, got %v", m.mode)
	}
	if len(m.missingRepos) != 3 {
		t.Fatalf("expected 3 missing repos, got %d", len(m.missingRepos))
	}
	if m.countSelectedMissing() != 0 {
		t.Fatalf("expected 0 selected by default, got %d", m.countSelectedMissing())
	}
	if m.missingCursorIndex != 0 {
		t.Fatalf("expected cursor at 0, got %d", m.missingCursorIndex)
	}

	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{' '}})
	m = newM.(Model)
	if !m.selectedMissing[0] {
		t.Fatalf("expected repo 0 to be selected")
	}
	if m.countSelectedMissing() != 1 {
		t.Fatalf("expected 1 selected, got %d", m.countSelectedMissing())
	}

	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyDown})
	m = newM.(Model)
	if m.missingCursorIndex != 1 {
		t.Fatalf("expected cursor at 1, got %d", m.missingCursorIndex)
	}

	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyDown})
	m = newM.(Model)
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{' '}})
	m = newM.(Model)

	if !m.selectedMissing[2] {
		t.Fatalf("expected repo 2 to be selected")
	}
	if m.selectedMissing[1] {
		t.Fatalf("expected repo 1 to NOT be selected")
	}
	if m.countSelectedMissing() != 2 {
		t.Fatalf("expected 2 selected, got %d", m.countSelectedMissing())
	}

	view := m.View()
	if !strings.Contains(view, "SELECT REPOSITORIES TO CLONE") {
		t.Fatalf("expected view to contain selection header, got: %s", view)
	}
	if !strings.Contains(view, "repo-alpha") || !strings.Contains(view, "repo-beta") {
		t.Fatalf("expected view to contain repo names, got: %s", view)
	}

	newM, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = newM.(Model)
	if m.cloneCancel != nil {
		t.Cleanup(m.cloneCancel)
	}

	if m.mode != modeActionBusy {
		t.Fatalf("expected modeActionBusy after confirming clone, got %v", m.mode)
	}
	if !m.isCloningSync {
		t.Fatalf("expected isCloningSync to be true")
	}
	if cmd == nil {
		t.Fatalf("expected non-nil tea.Cmd to execute clone worker")
	}
}

func TestCloneMissingFlow_SelectAllToggle(t *testing.T) {
	m := setupTestModel(t)

	remoteRepos := []models.RemoteRepo{
		{Name: "repo-1", CloneURL: "https://github.com/user/repo-1.git"},
		{Name: "repo-2", CloneURL: "https://github.com/user/repo-2.git"},
	}

	newM, _ := m.Update(missingReposFoundMsg{repos: remoteRepos})
	m = newM.(Model)

	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'a'}})
	m = newM.(Model)
	if m.countSelectedMissing() != 2 {
		t.Fatalf("expected 2 selected after pressing 'a', got %d", m.countSelectedMissing())
	}

	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'a'}})
	m = newM.(Model)
	if m.countSelectedMissing() != 0 {
		t.Fatalf("expected 0 selected after pressing 'a' again, got %d", m.countSelectedMissing())
	}

	newM, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = newM.(Model)
	if m.mode != modeSelectMissingRepos {
		t.Fatalf("expected to stay in modeSelectMissingRepos when 0 selected, got %v", m.mode)
	}
	if cmd != nil {
		t.Fatalf("expected nil cmd when 0 selected, got %v", cmd)
	}
	if !strings.Contains(m.statusText, "No repositories selected") {
		t.Fatalf("expected statusText warning about no repos selected, got: %s", m.statusText)
	}
}

func TestCloneMissingFlow_Cancel(t *testing.T) {
	m := setupTestModel(t)

	remoteRepos := []models.RemoteRepo{
		{Name: "repo-1", CloneURL: "https://github.com/user/repo-1.git"},
	}

	newM, _ := m.Update(missingReposFoundMsg{repos: remoteRepos})
	m = newM.(Model)

	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = newM.(Model)

	if m.mode != modeNormal {
		t.Fatalf("expected modeNormal after Esc, got %v", m.mode)
	}
	if m.missingRepos != nil {
		t.Fatalf("expected missingRepos to be nil after cancel")
	}
	if !strings.Contains(m.statusText, "Clone cancelled") {
		t.Fatalf("expected statusText to mention cancelled, got: %s", m.statusText)
	}
}

func TestCloneMissingFlow_EmptyAndError(t *testing.T) {
	m := setupTestModel(t)

	newM, _ := m.Update(missingReposFoundMsg{repos: nil})
	m = newM.(Model)
	if m.mode != modeNormal {
		t.Fatalf("expected modeNormal for empty list, got %v", m.mode)
	}
	if !strings.Contains(m.statusText, "No missing repositories found") {
		t.Fatalf("expected statusText for no missing repos, got: %s", m.statusText)
	}

	newM, _ = m.Update(missingReposFoundMsg{err: errors.New("API rate limit exceeded")})
	m = newM.(Model)
	if m.mode != modeNormal {
		t.Fatalf("expected modeNormal for error, got %v", m.mode)
	}
	if !strings.Contains(m.statusText, "API rate limit exceeded") {
		t.Fatalf("expected statusText to show error, got: %s", m.statusText)
	}
}

func TestTruncateUnicode(t *testing.T) {
	got := truncate("Özel-Çalışma-Projesi-Şehir", 10)
	if !utf8.ValidString(got) {
		t.Fatalf("truncate produced invalid UTF-8: %q", got)
	}
	if len([]rune(got)) != 10 {
		t.Fatalf("expected 10 runes, got %d (%q)", len([]rune(got)), got)
	}
}

func TestView_NilSelectedProjectInCommitMode(t *testing.T) {
	m := setupTestModel(t)
	m.mode = modeInputCommit
	m.projects = nil

	view := m.View()
	if !strings.Contains(view, "Commit & Push") {
		t.Fatalf("expected commit modal view without panicking, got %s", view)
	}
}

func TestScanResultDoesNotClobberActiveModal(t *testing.T) {
	m := setupTestModel(t)
	m.mode = modeInputCommit

	newM, _ := m.Update(scanResultMsg{projects: []*models.Project{{Name: "p1"}}})
	m = newM.(Model)
	if m.mode != modeInputCommit {
		t.Fatalf("expected modeInputCommit to be preserved, got %v", m.mode)
	}
}

func TestInputDirValidation(t *testing.T) {
	m := setupTestModel(t)
	origDir := m.currentDir
	m.mode = modeInputDir
	m.textInput.SetValue(origDir + "/nonexistent-xyz-path")

	newM, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = newM.(Model)
	if cmd != nil {
		t.Fatalf("expected nil cmd for invalid directory")
	}
	if m.currentDir != origDir {
		t.Fatalf("expected currentDir to remain %q, got %q", origDir, m.currentDir)
	}
}

func TestPostActionRescanPreservesStatusAndTracksSelection(t *testing.T) {
	m := setupTestModel(t)
	m.projects = []*models.Project{
		{Path: "/p/alpha", Name: "alpha"},
		{Path: "/p/beta", Name: "beta"},
	}
	m.selectedIndex = 1

	newM, cmd := m.Update(actionResultMsg{success: false, message: "Push failed: conflict in main.go"})
	m = newM.(Model)
	if cmd == nil {
		t.Fatalf("expected background refresh cmd after actionResultMsg")
	}
	if !strings.Contains(m.statusText, "Push failed: conflict in main.go") {
		t.Fatalf("expected error statusText, got %q", m.statusText)
	}

	// Simulate background rescan where 'beta' moved to index 0 after re-sorting.
	newM, _ = m.Update(scanResultMsg{
		projects: []*models.Project{
			{Path: "/p/beta", Name: "beta"},
			{Path: "/p/alpha", Name: "alpha"},
		},
		preserveStatus: true,
	})
	m = newM.(Model)
	if !strings.Contains(m.statusText, "Push failed: conflict in main.go") {
		t.Fatalf("expected action statusText to be preserved after background rescan, got %q", m.statusText)
	}
	if m.selectedIndex != 0 || m.projects[m.selectedIndex].Path != "/p/beta" {
		t.Fatalf("expected selection to follow /p/beta to index 0, got idx=%d", m.selectedIndex)
	}
}

func TestProjectListViewportScrolling(t *testing.T) {
	m := setupTestModel(t)
	m.height = 20 // visible count = 8
	for i := 0; i < 20; i++ {
		m.projects = append(m.projects, &models.Project{
			Path:      "/p/proj",
			Name:      "proj",
			TechStack: models.StackGo,
			IsGitRepo: true,
		})
	}

	newM, _ := m.Update(tea.KeyMsg{Type: tea.KeyEnd})
	m = newM.(Model)
	if m.selectedIndex != 19 {
		t.Fatalf("expected selectedIndex 19 after End, got %d", m.selectedIndex)
	}
	if m.projectScrollOffset <= 0 {
		t.Fatalf("expected positive projectScrollOffset after scrolling to end, got %d", m.projectScrollOffset)
	}

	view := m.View()
	if !strings.Contains(view, "Showing") {
		t.Fatalf("expected scroll indicator in View() when projects exceed viewport")
	}
}

func TestTokenInputMaskedAndPushGuards(t *testing.T) {
	m := setupTestModel(t)
	m.token = "ghp_super_secret_token_999"

	newM, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'t'}})
	m = newM.(Model)
	if m.mode != modeInputToken {
		t.Fatalf("expected modeInputToken, got %v", m.mode)
	}
	view := m.View()
	if strings.Contains(view, "ghp_super_secret_token_999") {
		t.Fatalf("token must be masked in View(), never rendered in plaintext")
	}

	// Cancel token modal and test push guard on repo without remote.
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = newM.(Model)
	m.projects = []*models.Project{
		{Path: "/p/local", Name: "local", IsGitRepo: true, HasRemote: false},
	}
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'p'}})
	m = newM.(Model)
	if m.mode != modeNormal {
		t.Fatalf("expected push on no-remote repo to fail fast in modeNormal, got %v", m.mode)
	}

	// With remote & sensitive file, opening commit modal must show secret warning.
	m.projects[0].HasRemote = true
	m.projects[0].SensitiveFilesFound = []string{".env"}
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'p'}})
	m = newM.(Model)
	if m.mode != modeInputCommit {
		t.Fatalf("expected modeInputCommit, got %v", m.mode)
	}
	if !strings.Contains(m.View(), "sensitive file(s) unignored") {
		t.Fatalf("expected secret leak warning inside commit modal")
	}
}

func TestNativeInputAndANSIRenderer(t *testing.T) {
	var in tuiInput
	in.Configure("placeholder", "", false, 40)
	in.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("Şehir")})
	in.Update(tea.KeyMsg{Type: tea.KeySpace})
	in.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("Projesi")})
	if got := in.Value(); got != "Şehir Projesi" {
		t.Fatalf("unexpected input value: %q", got)
	}
	in.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	if got := in.Value(); got != "Şehir Projes" {
		t.Fatalf("unexpected value after backspace: %q", got)
	}
	in.Update(tea.KeyMsg{Type: tea.KeyHome})
	in.Update(tea.KeyMsg{Type: tea.KeyDelete})
	if got := in.Value(); got != "ehir Projes" {
		t.Fatalf("unexpected value after home+delete: %q", got)
	}
	in.Update(tea.KeyMsg{Type: tea.KeyEnd})
	in.Update(tea.KeyMsg{Type: tea.KeyCtrlU})
	if got := in.Value(); got != "" {
		t.Fatalf("expected empty value after ctrl+u, got %q", got)
	}

	if w := visualWidth(successStyle.Render("Şehir")); w != 5 {
		t.Fatalf("expected visualWidth 5 for styled Turkish word, got %d", w)
	}
	box := boxBorder.Width(24).Render("hello\nworld")
	if !strings.Contains(box, "╭") || !strings.Contains(box, "╰") {
		t.Fatalf("expected rounded box border, got %q", box)
	}
	joined := joinHorizontal("A\nB", "  ", "1")
	if len(strings.Split(joined, "\n")) != 2 {
		t.Fatalf("expected 2 joined rows, got %q", joined)
	}

	wrapped := wrapVisual(warnStyle.Render("This is a very long error message that must wrap cleanly without breaking boxes"), 30)
	if len(strings.Split(wrapped, "\n")) < 2 {
		t.Fatalf("expected wrapped output to span multiple lines, got %q", wrapped)
	}
}

func TestInputDirTildeExpansion(t *testing.T) {
	m := setupTestModel(t)
	m.mode = modeInputDir
	m.textInput.SetValue("~")

	newM, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = newM.(Model)
	if cmd == nil {
		t.Fatalf("expected scan cmd for valid '~' directory")
	}
	if m.currentDir == "~" || m.currentDir == "" {
		t.Fatalf("expected '~' to expand to home directory, got %q", m.currentDir)
	}
}

func TestLinkRepoFlow_SelectAndSortMatch(t *testing.T) {
	m := setupTestModel(t)
	m.projects = []*models.Project{
		{Name: "Tumlesik-Eklenti", Path: t.TempDir(), IsGitRepo: false, HasRemote: false},
	}

	newM, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'o'}})
	m = newM.(Model)
	if m.mode != modeActionBusy || cmd == nil {
		t.Fatalf("expected modeActionBusy and fetch cmd on 'o', got mode=%v cmd=%v", m.mode, cmd)
	}

	repos := []models.RemoteRepo{
		{Name: "alpha-tool", FullName: "samet/alpha-tool", CloneURL: "https://github.com/samet/alpha-tool.git"},
		{Name: "tumlesik_eklenti", FullName: "samet/tumlesik_eklenti", CloneURL: "https://github.com/samet/tumlesik_eklenti.git", DefaultBranch: "master"},
		{Name: "zeta-app", FullName: "samet/zeta-app", CloneURL: "https://github.com/samet/zeta-app.git"},
	}
	newM, _ = m.Update(linkReposFoundMsg{repos: repos})
	m = newM.(Model)

	if m.mode != modeSelectLinkRepo {
		t.Fatalf("expected modeSelectLinkRepo, got %v", m.mode)
	}
	if len(m.linkRepos) != 3 || m.linkRepos[0].Name != "tumlesik_eklenti" {
		t.Fatalf("expected matching repo sorted first, got %+v", m.linkRepos)
	}
	if !strings.Contains(m.View(), "[MATCH]") {
		t.Fatalf("expected [MATCH] indicator in link selector view")
	}

	newM, linkCmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = newM.(Model)
	if m.mode != modeActionBusy || linkCmd == nil {
		t.Fatalf("expected modeActionBusy and link cmd on Enter, got mode=%v cmd=%v", m.mode, linkCmd)
	}
}

func TestDirtyPullChoiceAndAutoLinkFlows(t *testing.T) {
	m := setupTestModel(t)
	existsTrue := true
	m.projects = []*models.Project{
		{
			Name:         "Tumlesik-Eklenti",
			Path:         t.TempDir(),
			IsGitRepo:    true,
			HasRemote:    true,
			ChangesCount: 24,
		},
		{
			Name:           "Git-push",
			Path:           t.TempDir(),
			IsGitRepo:      false,
			HasRemote:      false,
			GitHubExists:   &existsTrue,
			GitHubCloneURL: "https://github.com/samet/Git-push.git",
		},
		{
			Name:      "Unlinked-Folder",
			Path:      t.TempDir(),
			IsGitRepo: false,
			HasRemote: false,
		},
	}

	// 1. Pressing 'l' on dirty linked repo opens modeDirtyPullChoice instead of failing
	newM, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'l'}})
	m = newM.(Model)
	if m.mode != modeDirtyPullChoice {
		t.Fatalf("expected modeDirtyPullChoice on dirty repo pull, got %v", m.mode)
	}
	view := m.View()
	if !strings.Contains(view, "[1]") || !strings.Contains(view, "[2]") {
		t.Fatalf("expected [1] and [2] options in dirty pull choice view, got: %s", view)
	}

	// Choosing '1' starts autostash pull
	newM, cmd1 := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'1'}})
	m = newM.(Model)
	if m.mode != modeActionBusy || cmd1 == nil {
		t.Fatalf("expected autostash pull cmd on '1', got mode=%v cmd=%v", m.mode, cmd1)
	}
	m.mode = modeNormal

	// Pressing 'l' again and choosing '2' starts stash-backed GitHub sync
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'l'}})
	m = newM.(Model)
	newM, cmd2 := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'2'}})
	m = newM.(Model)
	if m.mode != modeActionBusy || cmd2 == nil {
		t.Fatalf("expected sync-from-remote cmd on '2', got mode=%v cmd=%v", m.mode, cmd2)
	}
	m.mode = modeNormal

	// 2. Verified non-git project: 'p' opens commit modal directly (auto-links on push)
	m.selectedIndex = 1
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'p'}})
	m = newM.(Model)
	if m.mode != modeInputCommit {
		t.Fatalf("expected 'p' on verified non-git project to open commit modal, got %v", m.mode)
	}
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = newM.(Model)

	// 3. Unlinked non-git project: 'l' shows clear guidance instead of silently doing nothing
	m.selectedIndex = 2
	newM, cmd3 := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'l'}})
	m = newM.(Model)
	if cmd3 != nil || !strings.Contains(m.statusText, "'o'") {
		t.Fatalf("expected guidance mentioning 'o' for unlinked project, got cmd=%v status=%q", cmd3, m.statusText)
	}
}

func TestInputStripsWindowsNullAndControlRunes(t *testing.T) {
	var in tuiInput
	in.Configure("token", "", true, 40)

	// Simulate Bubble Tea Windows coninput sending NUL runes on Ctrl/Alt/modifier keys during paste/typing.
	in.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{0}})
	in.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("ghp_abc")})
	in.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{0, '\r', '\n', '\uFEFF', '\u200B'}})
	in.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("123")})
	if got := in.Value(); got != "ghp_abc123" {
		t.Fatalf("expected NUL/control runes stripped, got %q", got)
	}

	// Turkish characters and normal spaces must remain intact in non-token inputs.
	var textIn tuiInput
	textIn.Configure("msg", "", false, 40)
	textIn.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{0, 'Ş', 'ğ', 'ü', 'ö', 'ç', 'ı', 'İ', ' ', '1', 0}})
	if got := textIn.Value(); got != "Şğüöçıİ 1" {
		t.Fatalf("expected Turkish text preserved, got %q", got)
	}

	// Token submit modal must also strip accidental spaces and control runes before saving.
	m := setupTestModel(t)
	m.token = ""
	newM, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'t'}})
	m = newM.(Model)
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{0}})
	m = newM.(Model)
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(" ghp_test_token_42 ")})
	m = newM.(Model)
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{0}})
	m = newM.(Model)
	newM, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = newM.(Model)
	if cmd == nil {
		t.Fatalf("expected verification cmd on token submit")
	}
	if m.token != "ghp_test_token_42" {
		t.Fatalf("expected clean token saved in model, got %q", m.token)
	}
	if saved := m.configMgr.GetSettings().GitHubToken; saved != "ghp_test_token_42" {
		t.Fatalf("expected clean token saved in config, got %q", saved)
	}
}
