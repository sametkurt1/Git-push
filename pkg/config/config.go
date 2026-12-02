package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/samet/github-push-manager/pkg/models"
)

const (
	AppName       = "github-push-manager"
	ConfigFile    = "config.json"
	HistoryFile   = "history.json"
	MaxHistoryLog = 200
)

var (
	activitySeq      atomic.Uint64
	secretLogRegexes = []*regexp.Regexp{
		regexp.MustCompile(`(?i)https?://[^\s/@]+@[^\s/]+`),
		regexp.MustCompile(`x-access-token:[^@\s"']+@`),
		regexp.MustCompile(`(?i)AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+`),
		regexp.MustCompile(`(?i)Bearer\s+[A-Za-z0-9._-]+`),
		regexp.MustCompile(`gh[pousr]_[A-Za-z0-9_]{10,}`),
		regexp.MustCompile(`github_pat_[A-Za-z0-9_]{10,}`),
	}
)

// Manager handles cross-platform configuration and audit logging.
type Manager struct {
	mu          sync.RWMutex
	dataDir     string
	isPortable  bool
	configPath  string
	historyPath string
	settings    models.AppSettings
}

// NewManager initializes the configuration directory based on portability rules and UserConfigDir.
func NewManager() (*Manager, error) {
	exePath, _ := os.Executable()
	if exePath != "" {
		if resolved, err := filepath.EvalSymlinks(exePath); err == nil && resolved != "" {
			exePath = resolved
		}
	}

	dataDir, isPortable, err := resolveDataDir(
		exePath,
		os.Getenv("GPM_DATA_DIR"),
		os.Getenv("GPM_PORTABLE"),
		os.UserConfigDir,
		os.UserHomeDir,
	)
	if err != nil {
		return nil, err
	}
	return newManagerWithDir(dataDir, isPortable)
}

func resolveDataDir(
	exePath string,
	envDataDir string,
	envPortable string,
	userConfigFn func() (string, error),
	homeDirFn func() (string, error),
) (string, bool, error) {
	if custom := strings.TrimSpace(envDataDir); custom != "" {
		return filepath.Clean(custom), false, nil
	}

	baseDir := "."
	if strings.TrimSpace(exePath) != "" {
		baseDir = filepath.Dir(exePath)
	} else if wd, wdErr := os.Getwd(); wdErr == nil {
		baseDir = wd
	}

	portableDir := filepath.Join(baseDir, "data")
	portableMarker := filepath.Join(baseDir, ".portable")
	forcePortable := strings.EqualFold(strings.TrimSpace(envPortable), "true") || strings.TrimSpace(envPortable) == "1"

	if forcePortable || dirExists(portableDir) || pathExists(portableMarker) {
		if isWritable(portableDir) {
			return portableDir, true, nil
		}
	}

	userConfig, err := userConfigFn()
	if err != nil || strings.TrimSpace(userConfig) == "" {
		homeDir, homeErr := homeDirFn()
		if homeErr != nil {
			return "", false, fmt.Errorf("kullanıcı yapılandırma dizini belirlenemedi: %w", err)
		}
		userConfig = filepath.Join(homeDir, ".config")
	}

	return filepath.Clean(filepath.Join(userConfig, AppName)), false, nil
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func pathExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// NewManagerWithDir initializes a Manager rooted at a specific directory (useful for isolated tests).
func NewManagerWithDir(dataDir string) (*Manager, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, fmt.Errorf("veri dizini boş olamaz")
	}
	return newManagerWithDir(filepath.Clean(dataDir), false)
}

func newManagerWithDir(dataDir string, isPortable bool) (*Manager, error) {
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, fmt.Errorf("yapılandırma klasörü oluşturulamadı (%s): %w", dataDir, err)
	}

	mgr := &Manager{
		dataDir:     dataDir,
		isPortable:  isPortable,
		configPath:  filepath.Join(dataDir, ConfigFile),
		historyPath: filepath.Join(dataDir, HistoryFile),
		settings:    defaultSettings(),
	}

	mgr.loadSettings()
	return mgr, nil
}

func isWritable(dir string) bool {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return false
	}
	f, err := os.CreateTemp(dir, ".write_test_*")
	if err != nil {
		return false
	}
	name := f.Name()
	_, writeErr := f.WriteString("ok")
	closeErr := f.Close()
	removeErr := os.Remove(name)
	return writeErr == nil && closeErr == nil && removeErr == nil
}

func defaultSettings() models.AppSettings {
	return models.AppSettings{
		GitPath:             "git",
		GitHubToken:         "",
		LastScannedDir:      "",
		AutoScanOnStartup:   true,
		DefaultCommitPrefix: "Update",
		DefaultVisibility:   "private",
	}
}

func stripControlChars(s string) string {
	var sb strings.Builder
	sb.Grow(len(s))
	for _, r := range s {
		if r == 0 || unicode.IsControl(r) || r == '\uFEFF' || r == '\u200B' || r == '\u200C' || r == '\u200D' {
			continue
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

func sanitizeToken(s string) string {
	var sb strings.Builder
	sb.Grow(len(s))
	for _, r := range s {
		if r == 0 || unicode.IsControl(r) || unicode.IsSpace(r) ||
			r == '\uFEFF' || r == '\u200B' || r == '\u200C' || r == '\u200D' {
			continue
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

func normalizeSettings(s models.AppSettings) models.AppSettings {
	defaults := defaultSettings()
	s.GitPath = strings.TrimSpace(stripControlChars(s.GitPath))
	if s.GitPath == "" {
		s.GitPath = defaults.GitPath
	}
	s.GitHubToken = sanitizeToken(s.GitHubToken)
	s.LastScannedDir = strings.TrimSpace(stripControlChars(s.LastScannedDir))
	s.DefaultCommitPrefix = strings.TrimSpace(stripControlChars(s.DefaultCommitPrefix))
	if s.DefaultCommitPrefix == "" {
		s.DefaultCommitPrefix = defaults.DefaultCommitPrefix
	}
	if strings.EqualFold(strings.TrimSpace(s.DefaultVisibility), "public") {
		s.DefaultVisibility = "public"
	} else {
		s.DefaultVisibility = defaults.DefaultVisibility
	}
	return s
}

func (m *Manager) loadSettings() {
	m.mu.Lock()
	defer m.mu.Unlock()

	defaults := defaultSettings()
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		m.settings = defaults
		return
	}

	loaded := defaults
	if err := json.Unmarshal(data, &loaded); err != nil {
		m.settings = defaults
		return
	}

	m.settings = normalizeSettings(loaded)
}

// GetSettings returns a copy of current settings.
func (m *Manager) GetSettings() models.AppSettings {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.settings
}

// SaveSettings normalizes and persists settings to disk atomically.
func (m *Manager) SaveSettings(settings models.AppSettings) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	normalized := normalizeSettings(settings)
	data, err := json.MarshalIndent(normalized, "", "  ")
	if err != nil {
		return fmt.Errorf("ayarlar JSON formatına dönüştürülemedi: %w", err)
	}

	if err := atomicWriteFile(m.configPath, data, 0600); err != nil {
		return fmt.Errorf("ayarlar dosyasına yazılamadı: %w", err)
	}

	m.settings = normalized
	return nil
}

// DataDir returns the active directory storing config.json and history.json.
func (m *Manager) DataDir() string {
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
	seq := activitySeq.Add(1)
	newEntry := models.ActivityLog{
		ID:          fmt.Sprintf("%s-%d", now.Format("20060102150405.000"), seq),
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
	dir := filepath.Dir(targetPath)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}

	tmp, err := os.CreateTemp(dir, filepath.Base(targetPath)+".*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()

	cleanup := func(retErr error) error {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return retErr
	}

	if err := tmp.Chmod(perm); err != nil {
		return cleanup(err)
	}
	if _, err := tmp.Write(data); err != nil {
		return cleanup(err)
	}
	if err := tmp.Sync(); err != nil {
		return cleanup(err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		_ = os.Remove(tmpPath)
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
