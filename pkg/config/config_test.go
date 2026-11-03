package config

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/samet/github-push-manager/pkg/models"
)

func TestConfigLoadAndSave(t *testing.T) {
	tmpDir := t.TempDir()

	mgr := &Manager{
		dataDir:     tmpDir,
		configPath:  filepath.Join(tmpDir, ConfigFile),
		historyPath: filepath.Join(tmpDir, HistoryFile),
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

	// Test activity logger
	mgr.LogActivity("push", tmpDir, "test-proj", "success", "Initial commit")
	history := mgr.GetHistory()
	if len(history) != 1 {
		t.Errorf("expected 1 history item, got %d", len(history))
	}
	if history[0].Action != "push" {
		t.Errorf("expected action push, got %v", history[0].Action)
	}
}
