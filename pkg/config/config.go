package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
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

var secretLogRegexes = []*regexp.Regexp{
	regexp.MustCompile(`(?i)https?://[^\s/@]+@github\.com`),
	regexp.MustCompile(`(?i)AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+`),
	regexp.MustCompile(`(?i)Bearer\s+[A-Za-z0-9._-]+`),
	regexp.MustCompile(`gh[pousr]_[A-Za-z0-9_]{10,}`),
	regexp.MustCompile(`github_pat_[A-Za-z0-9_]{10,}`),
}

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
	exePath, err := os.Executable()
	var baseDir string
	if err == nil {
		baseDir = filepath.Dir(exePath)
	} else {
		wd, wdErr := os.Getwd()
		if wdErr != nil {
			baseDir = "."
		} else {
			baseDir = wd
		}
	}

	portableDir := filepath.Join(baseDir, "data")
	if isWritable(portableDir) {
		return newManagerWithDir(portableDir, true)
	}

	userConfig, err := os.UserConfigDir()
	if err != nil {
		homeDir, homeErr := os.UserHomeDir()
		if homeErr != nil {
			return nil, fmt.Errorf("kullanıcı yapılandırma dizini belirlenemedi: %w", err)
		}
		userConfig = homeDir
	}

	dataDir := filepath.Join(userConfig, AppName)
	return newManagerWithDir(dataDir, false)
}

// NewManagerWithDir initializes a Manager rooted at a specific directory (useful for isolated tests).
func NewManagerWithDir(dataDir string) (*Manager, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, fmt.Errorf("veri dizini boş olamaz")
	}
	return newManagerWithDir(filepath.Clean(dataDir), false)
}

func newManagerWithDir(dataDir string, isPortable bool) (*Manager, error) {
	if err := os.MkdirAll(dataDir, 0755); err != nil {
		return nil, fmt.Errorf("yapılandırma klasörü oluşturulamadı (%s): %w", dataDir, err)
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
	if err := os.MkdirAll(dir, 0755); err != nil {
		return false
	}
	testFile := filepath.Join(dir, ".write_test")
	if err := os.WriteFile(testFile, []byte("ok"), 0644); err != nil {
		return false
	}
	if err := os.Remove(testFile); err != nil {
		return false
	}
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
	if loaded.CustomProjects == nil {
		loaded.CustomProjects = []string{}
	}

	m.settings = &loaded
}

// GetSettings returns a defensive clone of current settings.
func (m *Manager) GetSettings() models.AppSettings {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if m.settings == nil {
		return *m.getDefaultSettings()
	}
	clone := *m.settings
	if m.settings.CustomProjects != nil {
		clone.CustomProjects = append([]string(nil), m.settings.CustomProjects...)
	}
	return clone
}

// SaveSettings persists settings to disk atomically.
func (m *Manager) SaveSettings(settings models.AppSettings) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(m.configPath), 0755); err != nil {
		return fmt.Errorf("ayar dizini oluşturulamadı: %w", err)
	}

	clone := settings
	if settings.CustomProjects != nil {
		clone.CustomProjects = append([]string(nil), settings.CustomProjects...)
	}

	data, err := json.MarshalIndent(clone, "", "  ")
	if err != nil {
		return fmt.Errorf("ayarlar JSON formatına dönüştürülemedi: %w", err)
	}

	if err := atomicWriteFile(m.configPath, data, 0600); err != nil {
		return fmt.Errorf("ayarlar dosyasına yazılamadı: %w", err)
	}

	m.settings = &clone
	return nil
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
	if err := json.Unmarshal(data, &logs); err != nil {
		return nil
	}
	return logs
}

// LogActivity appends a sanitized activity log entry to history.json atomically.
func (m *Manager) LogActivity(action, projectPath, projectName, status, details string) {
	m.mu.Lock()
	defer m.mu.Unlock()

	var logs []models.ActivityLog
	if data, err := os.ReadFile(m.historyPath); err == nil {
		_ = json.Unmarshal(data, &logs)
	}

	now := time.Now()
	newEntry := models.ActivityLog{
		ID:          now.Format("20060102150405.000"),
		Timestamp:   now,
		Action:      action,
		ProjectPath: projectPath,
		ProjectName: projectName,
		Status:      status,
		Details:     sanitizeLogDetails(details),
	}

	logs = append([]models.ActivityLog{newEntry}, logs...)
	if len(logs) > MaxHistoryLog {
		logs = logs[:MaxHistoryLog]
	}

	data, err := json.MarshalIndent(logs, "", "  ")
	if err != nil {
		return
	}
	_ = atomicWriteFile(m.historyPath, data, 0600)
}

func atomicWriteFile(targetPath string, data []byte, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(targetPath), 0755); err != nil {
		return err
	}
	tmpFile := targetPath + ".tmp"
	if err := os.WriteFile(tmpFile, data, perm); err != nil {
		return err
	}
	if err := os.Rename(tmpFile, targetPath); err != nil {
		_ = os.Remove(tmpFile)
		return err
	}
	return nil
}

func sanitizeLogDetails(text string) string {
	out := text
	for _, re := range secretLogRegexes {
		out = re.ReplaceAllString(out, "***")
	}
	return out
}
