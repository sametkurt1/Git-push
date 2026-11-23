package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/samet/github-push-manager/pkg/models"
)

func TestConfigLoadAndSave(t *testing.T) {
	tmpDir := t.TempDir()

	mgr, err := NewManagerWithDir(tmpDir)
	if err != nil {
		t.Fatalf("NewManagerWithDir failed: %v", err)
	}

	settings := models.AppSettings{
		GitPath:             "git",
		GitHubToken:         "ghp_sampletokentest123456",
		LastScannedDir:      tmpDir,
		DefaultCommitPrefix: "Fix",
		DefaultVisibility:   "public",
	}

	if err := mgr.SaveSettings(settings); err != nil {
		t.Fatalf("failed to save settings: %v", err)
	}

	if _, err := os.Stat(mgr.configPath); os.IsNotExist(err) {
		t.Fatalf("config file was not created")
	}

	loaded := mgr.GetSettings()
	if loaded.GitHubToken != settings.GitHubToken {
		t.Errorf("token mismatch: got %v, want %v", loaded.GitHubToken, settings.GitHubToken)
	}
	if loaded.DefaultCommitPrefix != "Fix" {
		t.Errorf("prefix mismatch: got %v, want Fix", loaded.DefaultCommitPrefix)
	}

	// Reload from disk with a fresh Manager instance
	reloadedMgr, err := NewManagerWithDir(tmpDir)
	if err != nil {
		t.Fatalf("reload failed: %v", err)
	}
	if reloadedMgr.GetSettings().DefaultVisibility != "public" {
		t.Errorf("expected persisted DefaultVisibility 'public', got %q", reloadedMgr.GetSettings().DefaultVisibility)
	}

	// Test activity logger & secret sanitization
	mgr.LogActivity("push", tmpDir, "test-proj", "success", "error with ghp_secret1234567890abcd token")
	history := mgr.GetHistory()
	if len(history) != 1 {
		t.Fatalf("expected 1 history item, got %d", len(history))
	}
	if history[0].Action != "push" {
		t.Errorf("expected action push, got %v", history[0].Action)
	}
	if strings.Contains(history[0].Details, "ghp_secret1234567890abcd") {
		t.Errorf("expected token to be sanitized in history details, got %q", history[0].Details)
	}
}

func TestConfigCorruptJSONFallback(t *testing.T) {
	tmpDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(tmpDir, ConfigFile), []byte("{corrupt json"), 0600); err != nil {
		t.Fatal(err)
	}

	mgr, err := NewManagerWithDir(tmpDir)
	if err != nil {
		t.Fatalf("NewManagerWithDir failed: %v", err)
	}
	got := mgr.GetSettings()
	if got.GitPath != "git" || got.DefaultVisibility != "private" || !got.AutoScanOnStartup {
		t.Errorf("expected default settings on corrupt json, got %+v", got)
	}
}

func TestConfigNormalizationPartialJSONAndUniqueLogIDs(t *testing.T) {
	tmpDir := t.TempDir()
	// Partial JSON omits autoScanOnStartup; default (true) must be preserved.
	if err := os.WriteFile(filepath.Join(tmpDir, ConfigFile), []byte(`{"gitPath":"","defaultVisibility":"invalid"}`), 0600); err != nil {
		t.Fatal(err)
	}

	mgr, err := NewManagerWithDir(tmpDir)
	if err != nil {
		t.Fatalf("NewManagerWithDir failed: %v", err)
	}
	got := mgr.GetSettings()
	if got.GitPath != "git" || got.DefaultVisibility != "private" || !got.AutoScanOnStartup {
		t.Fatalf("expected normalized defaults for partial JSON, got %+v", got)
	}

	// SaveSettings with empty fields must normalize in memory too.
	if err := mgr.SaveSettings(models.AppSettings{GitPath: "   ", DefaultVisibility: "PUBLIC"}); err != nil {
		t.Fatalf("SaveSettings failed: %v", err)
	}
	gotAfter := mgr.GetSettings()
	if gotAfter.GitPath != "git" || gotAfter.DefaultVisibility != "public" {
		t.Fatalf("expected normalized settings after SaveSettings, got %+v", gotAfter)
	}

	// Rapid LogActivity entries must have unique IDs and sanitize URLs & tokens.
	mgr.LogActivity("clone", tmpDir, "r1", "failed", "https://user:pass@gitlab.com/org/repo.git")
	mgr.LogActivity("clone", tmpDir, "r2", "failed", "x-access-token:ghp_secret99999999@github.com")
	history := mgr.GetHistory()
	if len(history) != 2 {
		t.Fatalf("expected 2 history items, got %d", len(history))
	}
	if history[0].ID == history[1].ID {
		t.Fatalf("expected unique activity log IDs, both were %q", history[0].ID)
	}
	if strings.Contains(history[1].Details, "pass") || strings.Contains(history[0].Details, "ghp_secret") {
		t.Fatalf("expected secrets sanitized in history, got %+v", history)
	}
}
