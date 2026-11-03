package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/samet/github-push-manager/pkg/models"
)

const (
	AppName       = "github-push-manager"
	ConfigFile    = "config.json"
	HistoryFile   = "history.json"
	MaxHistoryLog = 200
)

// Manager handles cross-platform configuration and audit logging.
type Manager struct {
	mu          sync.RWMutex
	dataDir     string
	isPortable  bool
	configPath  string
	historyPath string
	settings    *models.AppSettings
}

// NewManager initializes the configuration directory based on portability rules and UserConfigDir.
func NewManager() (*Manager, error) {
	// 1. Check for portable directory (./data adjacent to the executable or current working directory)
	exePath, err := os.Executable()
	var baseDir string
	if err == nil {
		baseDir = filepath.Dir(exePath)
	} else {
		baseDir, _ = os.Getwd()
	}

	portableDir := filepath.Join(baseDir, "data")
	dataDir := portableDir
	isPortable := false

	// Test if portable dir is writable
	if isWritable(portableDir) {
		isPortable = true
	} else {
		// Fallback to standard cross-platform user config directory
		userConfig, err := os.UserConfigDir()
		if err != nil {
			userConfig, _ = os.UserHomeDir()
		}
		dataDir = filepath.Join(userConfig, AppName)
		_ = os.MkdirAll(dataDir, 0755)
	}

	mgr := &Manager{
		dataDir:     dataDir,
		isPortable:  isPortable,
		configPath:  filepath.Join(dataDir, ConfigFile),
		historyPath: filepath.Join(dataDir, HistoryFile),
	}

	mgr.loadSettings()
	return mgr, nil
}

func isWritable(dir string) bool {
	_ = os.MkdirAll(dir, 0755)
	testFile := filepath.Join(dir, ".write_test")
	err := os.WriteFile(testFile, []byte("ok"), 0644)
	if err != nil {
		return false
	}
	_ = os.Remove(testFile)
	return true
}

func (m *Manager) getDefaultSettings() *models.AppSettings {
	return &models.AppSettings{
		GitPath:             "git",
		GitHubToken:         "",
		LastScannedDir:      "",
		CustomProjects:      []string{},
		AutoScanOnStartup:   true,
		DefaultCommitPrefix: "Update",
		DefaultVisibility:   "private",
	}
}

func (m *Manager) loadSettings() {
	m.mu.Lock()
	defer m.mu.Unlock()

	defaults := m.getDefaultSettings()
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		m.settings = defaults
		return
	}

	var loaded models.AppSettings
	if err := json.Unmarshal(data, &loaded); err != nil {
		m.settings = defaults
		return
	}

	if loaded.GitPath == "" {
		loaded.GitPath = defaults.GitPath
	}
	if loaded.DefaultCommitPrefix == "" {
		loaded.DefaultCommitPrefix = defaults.DefaultCommitPrefix
	}
	if loaded.DefaultVisibility == "" {
		loaded.DefaultVisibility = defaults.DefaultVisibility
	}

	m.settings = &loaded
}

// GetSettings returns a clone of current settings.
func (m *Manager) GetSettings() models.AppSettings {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return *m.settings
}

// SaveSettings persists settings to disk.
func (m *Manager) SaveSettings(settings models.AppSettings) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	m.settings = &settings
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}

	tmpFile := m.configPath + ".tmp"
	if err := os.WriteFile(tmpFile, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmpFile, m.configPath)
}

// GetDataDir returns the active configuration data directory.
func (m *Manager) GetDataDir() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.dataDir
}

// IsPortable returns whether the application is running in portable data mode.
func (m *Manager) IsPortable() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.isPortable
}

// GetHistory returns saved activity logs.
func (m *Manager) GetHistory() []models.ActivityLog {
	m.mu.RLock()
	defer m.mu.RUnlock()

	data, err := os.ReadFile(m.historyPath)
	if err != nil {
		return nil
	}

	var logs []models.ActivityLog
	_ = json.Unmarshal(data, &logs)
	return logs
}

// LogActivity appends a new activity log to history.json.
func (m *Manager) LogActivity(action, projectPath, projectName, status, details string) {
	m.mu.Lock()
	defer m.mu.Unlock()

	var logs []models.ActivityLog
	if data, err := os.ReadFile(m.historyPath); err == nil {
		_ = json.Unmarshal(data, &logs)
	}

	newEntry := models.ActivityLog{
		ID:          time.Now().Format("20060102150405.000"),
		Timestamp:   time.Now(),
		Action:      action,
		ProjectPath: projectPath,
		ProjectName: projectName,
		Status:      status,
		Details:     details,
	}

	logs = append([]models.ActivityLog{newEntry}, logs...)
	if len(logs) > MaxHistoryLog {
		logs = logs[:MaxHistoryLog]
	}

	if data, err := json.MarshalIndent(logs, "", "  "); err == nil {
		_ = os.WriteFile(m.historyPath, data, 0644)
	}
}
