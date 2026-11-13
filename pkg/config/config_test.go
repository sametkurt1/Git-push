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
	if got.GitPath != "git" || got.DefaultVisibility != "private" {
		t.Errorf("expected default settings on corrupt json, got %+v", got)
	}
}
