package ui

import (
	"errors"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/samet/github-push-manager/pkg/config"
	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/github"
	"github.com/samet/github-push-manager/pkg/models"
)

func setupTestModel() Model {
	gitSvc := git.NewService("")
	ghClient := github.NewClient()
	cfgMgr, _ := config.NewManager()
	m := NewModel(gitSvc, ghClient, cfgMgr, ".")
	m.width = 100
	m.height = 30
	m.token = "fake-token"
	return m
}

func TestCloneMissingFlow_SelectAndClone(t *testing.T) {
	m := setupTestModel()

	remoteRepos := []models.RemoteRepo{
		{Name: "repo-alpha", CloneURL: "https://github.com/user/repo-alpha.git", Private: false},
		{Name: "repo-beta", CloneURL: "https://github.com/user/repo-beta.git", Private: true},
		{Name: "repo-gamma", CloneURL: "https://github.com/user/repo-gamma.git", Private: false},
	}

	// 1. Simulate receiving missing repos from GitHub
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

	// 2. Press Space to select repo-alpha
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{' '}})
	m = newM.(Model)
	if !m.selectedMissing[0] {
		t.Fatalf("expected repo 0 to be selected")
	}
	if m.countSelectedMissing() != 1 {
		t.Fatalf("expected 1 selected, got %d", m.countSelectedMissing())
	}

	// 3. Move Down to repo-beta
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyDown})
	m = newM.(Model)
	if m.missingCursorIndex != 1 {
		t.Fatalf("expected cursor at 1, got %d", m.missingCursorIndex)
	}

	// 4. Move Down to repo-gamma and press Space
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

	// 5. Test View() renders selector with checkboxes
	view := m.View()
	if !strings.Contains(view, "SELECT REPOSITORIES TO CLONE") {
		t.Fatalf("expected view to contain selection header, got: %s", view)
	}
	if !strings.Contains(view, "repo-alpha") || !strings.Contains(view, "repo-beta") {
		t.Fatalf("expected view to contain repo names, got: %s", view)
	}

	// 6. Press Enter to confirm and clone selected repos
	newM, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = newM.(Model)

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
	m := setupTestModel()

	remoteRepos := []models.RemoteRepo{
		{Name: "repo-1", CloneURL: "https://github.com/user/repo-1.git"},
		{Name: "repo-2", CloneURL: "https://github.com/user/repo-2.git"},
	}

	newM, _ := m.Update(missingReposFoundMsg{repos: remoteRepos})
	m = newM.(Model)

	// Press 'a' to select all
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'a'}})
	m = newM.(Model)
	if m.countSelectedMissing() != 2 {
		t.Fatalf("expected 2 selected after pressing 'a', got %d", m.countSelectedMissing())
	}

	// Press 'a' again to deselect all
	newM, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'a'}})
	m = newM.(Model)
	if m.countSelectedMissing() != 0 {
		t.Fatalf("expected 0 selected after pressing 'a' again, got %d", m.countSelectedMissing())
	}

	// Enter with 0 selected should warn and NOT start clone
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
	m := setupTestModel()

	remoteRepos := []models.RemoteRepo{
		{Name: "repo-1", CloneURL: "https://github.com/user/repo-1.git"},
	}

	newM, _ := m.Update(missingReposFoundMsg{repos: remoteRepos})
	m = newM.(Model)

	// Press Esc to cancel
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
	m := setupTestModel()

	// Empty list
	newM, _ := m.Update(missingReposFoundMsg{repos: nil})
	m = newM.(Model)
	if m.mode != modeNormal {
		t.Fatalf("expected modeNormal for empty list, got %v", m.mode)
	}
	if !strings.Contains(m.statusText, "No missing repositories found") {
		t.Fatalf("expected statusText for no missing repos, got: %s", m.statusText)
	}

	// Error
	newM, _ = m.Update(missingReposFoundMsg{err: errors.New("API rate limit exceeded")})
	m = newM.(Model)
	if m.mode != modeNormal {
		t.Fatalf("expected modeNormal for error, got %v", m.mode)
	}
	if !strings.Contains(m.statusText, "API rate limit exceeded") {
		t.Fatalf("expected statusText to show error, got: %s", m.statusText)
	}
}
