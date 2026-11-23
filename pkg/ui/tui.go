package ui

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/spinner"
	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/samet/github-push-manager/pkg/config"
	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/github"
	"github.com/samet/github-push-manager/pkg/models"
	"github.com/samet/github-push-manager/pkg/scanner"
)

// UI Color Palette & Lipgloss Styles (pre-allocated to avoid per-frame allocations).
var (
	subtleStyle       = lipgloss.NewStyle().Foreground(lipgloss.Color("241"))
	titleStyle        = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#7D56F4")).Padding(0, 1)
	projectTitleStyle = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#00FFAA"))
	badgeStyle        = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#FFFFFF")).Background(lipgloss.Color("#5A4FCF")).Padding(0, 1)
	selectedStyle     = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#00FFAA")).Background(lipgloss.Color("#20223A"))
	normalStyle       = lipgloss.NewStyle().Foreground(lipgloss.Color("#E0E0E0"))
	warnStyle         = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#FF5555")).Background(lipgloss.Color("#3A1515")).Padding(0, 1)
	dangerTextStyle   = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#FF5555"))
	changedStyle      = lipgloss.NewStyle().Foreground(lipgloss.Color("#F1FA8C"))
	behindStyle       = lipgloss.NewStyle().Foreground(lipgloss.Color("#FFB86C"))
	successStyle      = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("#50FA7B"))
	infoStyle         = lipgloss.NewStyle().Foreground(lipgloss.Color("#8BE9FD"))
	boxBorder         = lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(lipgloss.Color("#44475A")).Padding(0, 1)
	activeBox         = lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(lipgloss.Color("#7D56F4")).Padding(0, 1)
)

type stateMode int

const (
	modeNormal stateMode = iota
	modeInputCommit
	modeInputToken
	modeInputDir
	modeActionBusy
	modeSelectMissingRepos
)

type startupMsg struct{}

type scanResultMsg struct {
	projects       []*models.Project
	err            error
	preserveStatus bool
}

type actionResultMsg struct {
	success       bool
	message       string
	refreshRemote bool
}

type tokenVerifiedMsg struct {
	user *models.GitHubUser
	err  error
}

type cloneStreamMsg struct {
	repoName string
	status   string // "started", "progress", "success", "error", "info"
	message  string
	err      error
	done     bool
	summary  string
}

type missingReposFoundMsg struct {
	repos []models.RemoteRepo
	err   error
}

// Model defines the Bubble Tea interactive state.
type Model struct {
	gitService   *git.Service
	githubClient *github.Client
	configMgr    *config.Manager
	scanner      *scanner.Scanner

	projects            []*models.Project
	selectedIndex       int
	projectScrollOffset int
	mode                stateMode
	isScanning          bool

	textInput   textinput.Model
	spinner     spinner.Model
	statusText  string
	currentUser *models.GitHubUser

	currentDir           string
	token                string
	autoScanOnStartup    bool
	defaultCommitPrefix  string
	pendingPostTokenScan bool
	width                int
	height               int

	// Two-Way Sync / Clone Missing state
	isCloningSync       bool
	showSyncLogs        bool
	syncLogs            []string
	cloneStreamChan     chan cloneStreamMsg
	cloneCancel         context.CancelFunc
	missingRepos        []models.RemoteRepo
	selectedMissing     map[int]bool
	missingCursorIndex  int
	missingScrollOffset int
}

// NewModel instantiates the UI state model.
func NewModel(
	gitService *git.Service,
	githubClient *github.Client,
	configMgr *config.Manager,
	initialDir string,
) Model {
	ti := textinput.New()
	ti.Focus()

	sp := spinner.New()
	sp.Spinner = spinner.Dot
	sp.Style = lipgloss.NewStyle().Foreground(lipgloss.Color("#00FFAA"))

	settings := configMgr.GetSettings()
	dir := strings.TrimSpace(initialDir)
	if dir == "" && strings.TrimSpace(settings.LastScannedDir) != "" {
		if info, err := os.Stat(settings.LastScannedDir); err == nil && info.IsDir() {
			dir = settings.LastScannedDir
		}
	}
	if dir == "" {
		if absDir, err := filepath.Abs("."); err == nil {
			dir = absDir
		} else {
			dir = "."
		}
	}
	if absDir, err := filepath.Abs(dir); err == nil {
		dir = absDir
	}
	dir = filepath.Clean(dir)

	return Model{
		gitService:          gitService,
		githubClient:        githubClient,
		configMgr:           configMgr,
		scanner:             scanner.NewScanner(gitService, githubClient),
		mode:                modeNormal,
		textInput:           ti,
		spinner:             sp,
		currentDir:          dir,
		token:               settings.GitHubToken,
		autoScanOnStartup:   settings.AutoScanOnStartup,
		defaultCommitPrefix: settings.DefaultCommitPrefix,
		statusText:          "Ready. Press 's' to scan.",
		selectedMissing:     make(map[int]bool),
	}
}

// Init starts the spinner and triggers startup verification/scan through Update.
func (m Model) Init() tea.Cmd {
	return tea.Batch(
		m.spinner.Tick,
		func() tea.Msg { return startupMsg{} },
	)
}

func (m Model) verifyTokenCmd(token string) tea.Cmd {
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		user, err := m.githubClient.VerifyToken(ctx, token)
		return tokenVerifiedMsg{user: user, err: err}
	}
}

func (m Model) scanProjectsCmd(dir string, refreshRemote, preserveStatus bool) tea.Cmd {
	user := m.currentUser
	token := m.token
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		projects, err := m.scanner.ScanDirectory(ctx, dir, user, token, refreshRemote)
		return scanResultMsg{projects: projects, err: err, preserveStatus: preserveStatus}
	}
}

// Update processes Bubble Tea events and key presses.
func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	var cmd tea.Cmd

	switch msg := msg.(type) {
	case startupMsg:
		if strings.TrimSpace(m.token) != "" {
			m.mode = modeActionBusy
			m.statusText = "Verifying GitHub token..."
			return m, m.verifyTokenCmd(m.token)
		}
		if m.autoScanOnStartup && m.currentDir != "" {
			m.mode = modeActionBusy
			m.isScanning = true
			m.statusText = "Scanning directory: " + m.currentDir
			return m, m.scanProjectsCmd(m.currentDir, true, false)
		}
		return m, nil

	case tea.WindowSizeMsg:
		m.width = msg.Width
		m.height = msg.Height
		m.ensureProjectVisible()
		m.ensureMissingVisible()
		m.syncInputWidth()
		return m, nil

	case spinner.TickMsg:
		m.spinner, cmd = m.spinner.Update(msg)
		return m, cmd

	case tokenVerifiedMsg:
		shouldScan := m.autoScanOnStartup || m.pendingPostTokenScan
		m.pendingPostTokenScan = false

		if msg.err == nil && msg.user != nil {
			m.currentUser = msg.user
			m.statusText = fmt.Sprintf("Logged in as @%s (%d repos)", msg.user.Login, msg.user.PublicRepos+msg.user.TotalPrivateRepos)
			m.githubClient.ClearCache()
		} else {
			m.currentUser = nil
			if msg.err != nil {
				m.statusText = warnStyle.Render(fmt.Sprintf("GitHub token unverified: %v", msg.err))
			} else {
				m.statusText = warnStyle.Render("GitHub token invalid or unverified")
			}
		}

		// Trigger automatic scan only if configured and not inside another modal or active clone.
		if shouldScan && (m.mode == modeNormal || (m.mode == modeActionBusy && !m.isCloningSync)) {
			m.isScanning = true
			m.mode = modeActionBusy
			return m, m.scanProjectsCmd(m.currentDir, true, msg.err != nil)
		}
		if m.mode == modeActionBusy && !m.isCloningSync {
			m.mode = modeNormal
		}
		return m, nil

	case scanResultMsg:
		m.isScanning = false
		if m.mode == modeActionBusy && !m.isCloningSync {
			m.mode = modeNormal
		}
		if msg.err != nil {
			m.statusText = warnStyle.Render(fmt.Sprintf("Scan failed: %v", msg.err))
			return m, nil
		}

		prevPath := ""
		if sel := m.getSelectedProject(); sel != nil {
			prevPath = sel.Path
		}

		m.projects = msg.projects
		if prevPath != "" {
			for i, p := range m.projects {
				if p.Path == prevPath {
					m.selectedIndex = i
					break
				}
			}
		}
		if m.selectedIndex >= len(m.projects) {
			m.selectedIndex = maxInt(0, len(m.projects)-1)
		}
		m.ensureProjectVisible()

		if !msg.preserveStatus {
			m.statusText = fmt.Sprintf("Scanned %d repositories in %s", len(m.projects), m.currentDir)
		}
		return m, nil

	case actionResultMsg:
		m.mode = modeNormal
		if msg.success {
			m.statusText = successStyle.Render("✔ " + msg.message)
		} else {
			m.statusText = warnStyle.Render("✖ " + msg.message)
		}
		m.isScanning = true
		return m, m.scanProjectsCmd(m.currentDir, msg.refreshRemote, true)

	case cloneStreamMsg:
		if msg.message != "" {
			timestamp := time.Now().Format("15:04:05")
			var symbol string
			switch msg.status {
			case "success":
				symbol = "✔"
			case "error":
				symbol = "✖"
			case "started":
				symbol = "▸"
			default:
				symbol = "•"
			}
			logLine := fmt.Sprintf("[%s] %s %s", timestamp, symbol, msg.message)
			m.syncLogs = append(m.syncLogs, logLine)
			if len(m.syncLogs) > 100 {
				m.syncLogs = m.syncLogs[len(m.syncLogs)-100:]
			}
			m.statusText = msg.message
		}

		if msg.done {
			m.isCloningSync = false
			m.mode = modeNormal
			m.cloneStreamChan = nil
			m.cloneCancel = nil
			m.missingRepos = nil
			m.selectedMissing = make(map[int]bool)
			if msg.summary != "" {
				m.statusText = successStyle.Render("✔ " + msg.summary)
			}
			m.isScanning = true
			return m, m.scanProjectsCmd(m.currentDir, false, true)
		}

		return m, waitForCloneStream(m.cloneStreamChan)

	case missingReposFoundMsg:
		m.mode = modeNormal
		if msg.err != nil {
			m.statusText = warnStyle.Render("Failed to fetch missing repositories: " + msg.err.Error())
			return m, nil
		}
		if len(msg.repos) == 0 {
			m.statusText = successStyle.Render("✔ No missing repositories found. All remote repositories exist locally!")
			return m, nil
		}

		m.mode = modeSelectMissingRepos
		m.missingRepos = msg.repos
		m.selectedMissing = make(map[int]bool)
		m.missingCursorIndex = 0
		m.missingScrollOffset = 0
		m.showSyncLogs = false
		m.statusText = fmt.Sprintf("Found %d missing repositories. [Space] Select, [a] Toggle All, [Enter] Clone, [Esc] Cancel", len(msg.repos))
		return m, nil

	case tea.KeyMsg:
		return m.handleKeyMsg(msg)
	}

	return m, nil
}

func (m Model) handleKeyMsg(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	var cmd tea.Cmd

	switch m.mode {
	case modeInputCommit:
		switch msg.Type {
		case tea.KeyEnter:
			selectedProject := m.getSelectedProject()
			if selectedProject == nil {
				m.mode = modeNormal
				m.statusText = warnStyle.Render("No project selected.")
				return m, nil
			}
			commitMsg := strings.TrimSpace(m.textInput.Value())
			if commitMsg == "" {
				commitMsg = m.defaultCommitMessage()
			}
			m.mode = modeActionBusy
			m.statusText = "Pushing to GitHub..."
			return m, m.executePushCmd(selectedProject, commitMsg)

		case tea.KeyEsc:
			m.mode = modeNormal
			m.statusText = "Push cancelled."
			return m, nil
		}
		m.textInput, cmd = m.textInput.Update(msg)
		return m, cmd

	case modeInputToken:
		switch msg.Type {
		case tea.KeyEnter:
			tok := strings.TrimSpace(m.textInput.Value())
			m.token = tok
			s := m.configMgr.GetSettings()
			s.GitHubToken = tok
			if err := m.configMgr.SaveSettings(s); err != nil {
				m.mode = modeNormal
				m.statusText = warnStyle.Render(fmt.Sprintf("Token kaydedilemedi: %v", err))
				return m, nil
			}
			m.githubClient.ClearCache()
			if tok == "" {
				m.currentUser = nil
				m.mode = modeNormal
				m.statusText = "GitHub token cleared."
				return m, nil
			}
			m.mode = modeActionBusy
			m.pendingPostTokenScan = true
			m.statusText = "Token updated. Verifying with GitHub..."
			return m, m.verifyTokenCmd(tok)

		case tea.KeyEsc:
			m.mode = modeNormal
			return m, nil
		}
		m.textInput, cmd = m.textInput.Update(msg)
		return m, cmd

	case modeInputDir:
		switch msg.Type {
		case tea.KeyEnter:
			dir := strings.TrimSpace(m.textInput.Value())
			if dir == "" {
				m.mode = modeNormal
				return m, nil
			}
			cleanDir := filepath.Clean(dir)
			if absDir, absErr := filepath.Abs(cleanDir); absErr == nil {
				cleanDir = absDir
			}
			info, err := os.Stat(cleanDir)
			if err != nil || !info.IsDir() {
				m.mode = modeNormal
				m.statusText = warnStyle.Render(fmt.Sprintf("Geçersiz veya bulunamayan klasör: %s", cleanDir))
				return m, nil
			}
			m.currentDir = cleanDir
			m.selectedIndex = 0
			m.projectScrollOffset = 0
			s := m.configMgr.GetSettings()
			s.LastScannedDir = cleanDir
			if err := m.configMgr.SaveSettings(s); err != nil {
				m.statusText = warnStyle.Render(fmt.Sprintf("Dizin ayarı kaydedilemedi: %v", err))
			} else {
				m.statusText = "Scanning directory: " + cleanDir
			}
			m.mode = modeActionBusy
			m.isScanning = true
			return m, m.scanProjectsCmd(cleanDir, true, false)

		case tea.KeyEsc:
			m.mode = modeNormal
			return m, nil
		}
		m.textInput, cmd = m.textInput.Update(msg)
		return m, cmd

	case modeSelectMissingRepos:
		return m.handleMissingSelectorKey(msg)

	case modeActionBusy:
		if msg.String() == "q" || msg.String() == "ctrl+c" {
			if m.cloneCancel != nil {
				m.cloneCancel()
			}
			return m, tea.Quit
		}
		return m, nil

	default:
		return m.handleNormalKey(msg)
	}
}

func (m Model) handleMissingSelectorKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "ctrl+c":
		if m.cloneCancel != nil {
			m.cloneCancel()
		}
		return m, tea.Quit

	case "esc", "q":
		m.mode = modeNormal
		m.missingRepos = nil
		m.selectedMissing = make(map[int]bool)
		m.statusText = "Clone cancelled. No repositories were downloaded."
		return m, nil

	case "up", "k":
		if m.missingCursorIndex > 0 {
			m.missingCursorIndex--
			m.ensureMissingVisible()
		}
		return m, nil

	case "down", "j":
		if m.missingCursorIndex < len(m.missingRepos)-1 {
			m.missingCursorIndex++
			m.ensureMissingVisible()
		}
		return m, nil

	case "pgup":
		m.missingCursorIndex = maxInt(0, m.missingCursorIndex-m.getMissingVisibleCount())
		m.ensureMissingVisible()
		return m, nil

	case "pgdown":
		if len(m.missingRepos) > 0 {
			m.missingCursorIndex = minInt(len(m.missingRepos)-1, m.missingCursorIndex+m.getMissingVisibleCount())
			m.ensureMissingVisible()
		}
		return m, nil

	case "home", "g":
		m.missingCursorIndex = 0
		m.missingScrollOffset = 0
		return m, nil

	case "end", "G":
		if len(m.missingRepos) > 0 {
			m.missingCursorIndex = len(m.missingRepos) - 1
			m.ensureMissingVisible()
		}
		return m, nil

	case " ", "x":
		if len(m.missingRepos) > 0 {
			m.selectedMissing[m.missingCursorIndex] = !m.selectedMissing[m.missingCursorIndex]
			countSel := m.countSelectedMissing()
			m.statusText = fmt.Sprintf("Selected %d of %d repositories. [Enter] Clone, [Esc] Cancel", countSel, len(m.missingRepos))
		}
		return m, nil

	case "a":
		allSelected := len(m.missingRepos) > 0 && m.countSelectedMissing() == len(m.missingRepos)
		for i := range m.missingRepos {
			m.selectedMissing[i] = !allSelected
		}
		countSel := m.countSelectedMissing()
		m.statusText = fmt.Sprintf("Selected %d of %d repositories. [Enter] Clone, [Esc] Cancel", countSel, len(m.missingRepos))
		return m, nil

	case "enter":
		var toClone []models.RemoteRepo
		for i, r := range m.missingRepos {
			if m.selectedMissing[i] {
				toClone = append(toClone, r)
			}
		}
		if len(toClone) == 0 {
			m.statusText = warnStyle.Render("No repositories selected! Press [Space] to select repos, or [Esc] to cancel.")
			return m, nil
		}

		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
		m.cloneCancel = cancel
		m.isCloningSync = true
		m.showSyncLogs = true
		m.mode = modeActionBusy
		m.syncLogs = []string{
			fmt.Sprintf("[%s] Initializing clone of %d selected repositories...", time.Now().Format("15:04:05"), len(toClone)),
		}
		m.statusText = fmt.Sprintf("Cloning %d selected repositories...", len(toClone))
		ch := make(chan cloneStreamMsg, 128)
		m.cloneStreamChan = ch
		go m.runCloneSelectedWorker(ctx, cancel, ch, toClone)
		return m, waitForCloneStream(ch)
	}
	return m, nil
}

func (m Model) handleNormalKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "q", "ctrl+c":
		if m.cloneCancel != nil {
			m.cloneCancel()
		}
		return m, tea.Quit

	case "esc":
		if m.showSyncLogs && !m.isCloningSync {
			m.showSyncLogs = false
		}
		return m, nil

	case "up", "k":
		if m.showSyncLogs && !m.isCloningSync {
			m.showSyncLogs = false
		}
		if m.selectedIndex > 0 {
			m.selectedIndex--
			m.ensureProjectVisible()
		}

	case "down", "j":
		if m.showSyncLogs && !m.isCloningSync {
			m.showSyncLogs = false
		}
		if m.selectedIndex < len(m.projects)-1 {
			m.selectedIndex++
			m.ensureProjectVisible()
		}

	case "pgup":
		if len(m.projects) > 0 {
			m.selectedIndex = maxInt(0, m.selectedIndex-m.getProjectVisibleCount())
			m.ensureProjectVisible()
		}

	case "pgdown":
		if len(m.projects) > 0 {
			m.selectedIndex = minInt(len(m.projects)-1, m.selectedIndex+m.getProjectVisibleCount())
			m.ensureProjectVisible()
		}

	case "home":
		m.selectedIndex = 0
		m.projectScrollOffset = 0

	case "end", "G":
		if len(m.projects) > 0 {
			m.selectedIndex = len(m.projects) - 1
			m.ensureProjectVisible()
		}

	case "m", "y":
		if strings.TrimSpace(m.token) == "" {
			m.statusText = warnStyle.Render("GitHub Personal Access Token required to clone missing repos. Press 't' to enter token.")
			return m, nil
		}
		if m.isCloningSync {
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = "Checking GitHub for missing repositories..."
		return m, m.fetchMissingReposCmd()

	case "s", "r":
		m.mode = modeActionBusy
		m.isScanning = true
		m.statusText = "Rescanning repositories (live GitHub check)..."
		m.githubClient.ClearCache()
		return m, m.scanProjectsCmd(m.currentDir, true, false)

	case "c":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		if proj.HasRemote && proj.GitHubExists != nil && *proj.GitHubExists {
			m.statusText = infoStyle.Render(fmt.Sprintf("'%s' already exists on GitHub. Press 'p' to push.", proj.GitHubRepo))
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = fmt.Sprintf("Creating '%s' on GitHub and pushing...", proj.GitHubRepo)
		return m, m.executeCreateRepoCmd(proj)

	case "p":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		if !proj.IsGitRepo {
			m.statusText = "Not a git repo. Press 'i' to initialize."
			return m, nil
		}
		if !proj.HasRemote {
			m.statusText = warnStyle.Render("No remote configured. Press 'c' to create on GitHub and push.")
			return m, nil
		}
		if proj.GitHubExists != nil && !*proj.GitHubExists {
			m.statusText = warnStyle.Render(fmt.Sprintf("Repository '%s' not found on GitHub. Press 'c' to create it on GitHub and push.", proj.GitHubRepo))
			return m, nil
		}
		m.mode = modeInputCommit
		m.configureInput(fmt.Sprintf("Enter commit message (default: %s)", m.defaultCommitMessage()), "", false)
		return m, nil

	case "l":
		proj := m.getSelectedProject()
		if proj == nil || !proj.IsGitRepo {
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = "Pulling latest changes from remote..."
		return m, m.executePullCmd(proj)

	case "g":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		if len(proj.SensitiveFilesFound) == 0 {
			m.statusText = "No sensitive files detected in this project."
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = fmt.Sprintf("Protecting %d sensitive file(s) in .gitignore...", len(proj.SensitiveFilesFound))
		return m, m.executeProtectSecretsCmd(proj)

	case "i":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		if proj.IsGitRepo {
			m.statusText = "Already a git repository."
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = "Initializing Git repository..."
		return m, m.executeInitCmd(proj)

	case "d":
		m.mode = modeInputDir
		m.configureInput("Enter directory path...", m.currentDir, false)
		return m, nil

	case "t":
		m.mode = modeInputToken
		m.configureInput("ghp_... or github_pat_... (empty to clear)", m.token, true)
		return m, nil
	}
	return m, nil
}

func (m *Model) configureInput(placeholder, value string, password bool) {
	m.textInput.Reset()
	if password {
		m.textInput.EchoMode = textinput.EchoPassword
		m.textInput.EchoCharacter = '•'
	} else {
		m.textInput.EchoMode = textinput.EchoNormal
	}
	m.textInput.Placeholder = placeholder
	m.textInput.SetValue(value)
	m.textInput.CursorEnd()
	m.syncInputWidth()
	m.textInput.Focus()
}

func (m *Model) syncInputWidth() {
	if m.width > 12 {
		m.textInput.Width = minInt(80, m.width-10)
	} else {
		m.textInput.Width = 50
	}
}

func (m Model) defaultCommitMessage() string {
	prefix := strings.TrimSpace(m.defaultCommitPrefix)
	if prefix == "" || strings.EqualFold(prefix, "Update") {
		return "Update project files"
	}
	return fmt.Sprintf("%s: update project files", prefix)
}

func (m Model) getSelectedProject() *models.Project {
	if len(m.projects) == 0 || m.selectedIndex < 0 || m.selectedIndex >= len(m.projects) {
		return nil
	}
	return m.projects[m.selectedIndex]
}

func (m Model) executePushCmd(proj *models.Project, commitMsg string) tea.Cmd {
	userLogin := ""
	if m.currentUser != nil {
		userLogin = m.currentUser.Login
	}
	token := m.token
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}

		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		if proj.GitHubExists != nil && !*proj.GitHubExists {
			return actionResultMsg{
				success: false,
				message: fmt.Sprintf("Repository '%s' not found on GitHub. Press 'c' to create it on GitHub and push.", proj.GitHubRepo),
			}
		}

		if err := m.gitService.StageCommitAndPush(ctx, proj.Path, "origin", commitMsg, token, userLogin, nil); err != nil {
			m.configMgr.LogActivity("push", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Push failed: %v", err)}
		}

		m.configMgr.LogActivity("push", proj.Path, proj.Name, "success", commitMsg)
		return actionResultMsg{success: true, message: fmt.Sprintf("Pushed '%s' successfully!", proj.Name)}
	}
}

func (m Model) executeCreateRepoCmd(proj *models.Project) tea.Cmd {
	userLogin := ""
	if m.currentUser != nil {
		userLogin = m.currentUser.Login
	}
	token := m.token
	settings := m.configMgr.GetSettings()
	isPrivate := !strings.EqualFold(settings.DefaultVisibility, "public")

	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}

		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		if strings.TrimSpace(token) == "" {
			return actionResultMsg{success: false, message: "GitHub Personal Access Token required. Press 't' to enter token."}
		}

		repoName := proj.GitHubRepo
		if repoName == "" {
			repoName = m.gitService.SanitizeRepoName(proj.Name)
		}

		// 1. Create on GitHub
		repo, err := m.githubClient.CreateRepository(ctx, token, github.CreateRepoRequest{
			Name:     repoName,
			Private:  isPrivate,
			AutoInit: false,
		})
		if err != nil {
			m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Failed to create GitHub repo: %v", err)}
		}

		// 2. Ensure Git initialized
		if !proj.IsGitRepo {
			if err := m.gitService.InitRepo(ctx, proj.Path); err != nil {
				m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "failed", err.Error())
				return actionResultMsg{success: false, message: fmt.Sprintf("git init failed: %v", err), refreshRemote: true}
			}
			if err := m.gitService.CreateGitIgnore(proj.Path, proj.TechStack); err != nil {
				m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "failed", err.Error())
				return actionResultMsg{success: false, message: fmt.Sprintf(".gitignore failed: %v", err), refreshRemote: true}
			}
		}

		// 3. Connect remote URL
		if err := m.gitService.AddRemote(ctx, proj.Path, "origin", repo.CloneURL); err != nil {
			m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("remote bağlantısı eklenemedi: %v", err), refreshRemote: true}
		}

		// 4. Stage, commit (if staged), and push to newly created repository
		if err := m.gitService.StageCommitAndPush(ctx, proj.Path, "origin", "Initial commit via GitHub Push Manager", token, userLogin, nil); err != nil {
			m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Repo created on GitHub, but initial push failed: %v", err), refreshRemote: true}
		}

		m.githubClient.ClearCache()
		m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "success", repo.HTMLURL)
		return actionResultMsg{
			success:       true,
			message:       fmt.Sprintf("Created '%s' on GitHub & pushed code successfully!", repo.FullName),
			refreshRemote: true,
		}
	}
}

func (m Model) executePullCmd(proj *models.Project) tea.Cmd {
	userLogin := ""
	if m.currentUser != nil {
		userLogin = m.currentUser.Login
	}
	token := m.token
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}

		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()

		if err := m.gitService.Pull(ctx, proj.Path, "origin", token, userLogin, nil); err != nil {
			m.configMgr.LogActivity("pull", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Pull failed: %v", err)}
		}

		m.configMgr.LogActivity("pull", proj.Path, proj.Name, "success", "Synced with remote")
		return actionResultMsg{success: true, message: fmt.Sprintf("Pull complete for '%s'", proj.Name)}
	}
}

func (m Model) executeProtectSecretsCmd(proj *models.Project) tea.Cmd {
	files := append([]string(nil), proj.SensitiveFilesFound...)
	return func() tea.Msg {
		if err := m.gitService.AddSensitiveToGitIgnore(proj.Path, files); err != nil {
			m.configMgr.LogActivity("env_protected", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Failed to protect files: %v", err)}
		}
		m.configMgr.LogActivity("env_protected", proj.Path, proj.Name, "success", fmt.Sprintf("Protected %d files in .gitignore", len(files)))
		return actionResultMsg{success: true, message: fmt.Sprintf("Protected %d secret(s) in .gitignore!", len(files))}
	}
}

func (m Model) executeInitCmd(proj *models.Project) tea.Cmd {
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}

		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()

		if err := m.gitService.InitRepo(ctx, proj.Path); err != nil {
			m.configMgr.LogActivity("init_git", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Init failed: %v", err)}
		}
		if err := m.gitService.CreateGitIgnore(proj.Path, proj.TechStack); err != nil {
			m.configMgr.LogActivity("init_git", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Git initialized, but .gitignore creation failed: %v", err)}
		}

		m.configMgr.LogActivity("init_git", proj.Path, proj.Name, "success", "Initialized repository")
		return actionResultMsg{success: true, message: fmt.Sprintf("Initialized Git in '%s'", proj.Name)}
	}
}

// View renders the terminal interface.
func (m Model) View() string {
	var sb strings.Builder

	// 1. Header Bar
	userBadge := subtleStyle.Render("No GitHub account")
	if m.currentUser != nil {
		userBadge = badgeStyle.Render("@" + m.currentUser.Login)
	}
	portableTag := ""
	if m.configMgr != nil && m.configMgr.IsPortable() {
		portableTag = " " + infoStyle.Render("[PORTABLE]")
	}

	header := fmt.Sprintf("%s %s%s %s",
		titleStyle.Render("🚀 GITHUB PUSH MANAGER (Go)"),
		userBadge,
		portableTag,
		subtleStyle.Render("Dir: "+m.currentDir),
	)
	sb.WriteString(header + "\n\n")

	// 2. Main Content: Split Pane or Missing Repositories Selector
	if m.mode == modeSelectMissingRepos {
		selectorWidth := maxInt(60, m.width-4)
		sb.WriteString(m.renderMissingRepoSelector(selectorWidth) + "\n\n")
	} else {
		leftWidth, rightWidth := m.paneWidths()
		leftPane := m.renderProjectList(leftWidth)
		rightPane := m.renderProjectDetails(rightWidth)
		sb.WriteString(lipgloss.JoinHorizontal(lipgloss.Top, leftPane, "  ", rightPane) + "\n\n")
	}

	// 3. Input Modal or Status Bar
	switch m.mode {
	case modeInputCommit:
		projName := "Project"
		var secretWarn string
		if sel := m.getSelectedProject(); sel != nil {
			projName = sel.Name
			if len(sel.SensitiveFilesFound) > 0 {
				secretWarn = "\n" + warnStyle.Render(fmt.Sprintf("⚠ %d sensitive file(s) unignored (%s) — press Esc then 'g' first!",
					len(sel.SensitiveFilesFound), strings.Join(sel.SensitiveFilesFound, ", ")))
			}
		}
		sb.WriteString(activeBox.Render(
			fmt.Sprintf("📝 Commit & Push: %s%s\n%s", projName, secretWarn, m.textInput.View()),
		) + "\n")
	case modeInputToken:
		sb.WriteString(activeBox.Render(
			fmt.Sprintf("🔑 GitHub Personal Access Token:\n%s", m.textInput.View()),
		) + "\n")
	case modeInputDir:
		sb.WriteString(activeBox.Render(
			fmt.Sprintf("📁 Change Directory:\n%s", m.textInput.View()),
		) + "\n")
	case modeSelectMissingRepos:
		countSel := m.countSelectedMissing()
		statusMsg := fmt.Sprintf("Selected %d of %d repositories. Press [Enter] to clone selected, or [Esc] to cancel.", countSel, len(m.missingRepos))
		if m.statusText != "" {
			statusMsg = m.statusText
		}
		sb.WriteString(activeBox.Render(statusMsg) + "\n")
	default:
		spinnerView := ""
		if m.mode == modeActionBusy || m.isScanning {
			spinnerView = m.spinner.View() + " "
		}
		sb.WriteString(boxBorder.Render(spinnerView+m.statusText) + "\n")
	}

	// 4. Keyboard Shortcuts Footer
	var shortcuts string
	if m.mode == modeSelectMissingRepos {
		shortcuts = subtleStyle.Render("[↑/↓] Nav  [Space] Select  [a] Toggle All  [Enter] Clone Selected  [Esc] Cancel")
	} else {
		shortcuts = subtleStyle.Render("[↑/↓] Nav  [p] Push  [l] Pull  [m] Clone Missing  [c] Create on GitHub  [g] Secrets  [i] Init  [s] Rescan  [d] Dir  [t] Token  [q] Quit")
	}
	sb.WriteString(shortcuts)

	return sb.String()
}

func (m Model) paneWidths() (int, int) {
	total := m.width
	if total <= 0 {
		return 40, 54
	}
	leftWidth := minInt(44, maxInt(28, total*38/100))
	rightWidth := maxInt(28, total-leftWidth-6)
	return leftWidth, rightWidth
}

func (m Model) renderProjectList(width int) string {
	if len(m.projects) == 0 {
		return boxBorder.Width(width).Render("No projects found in directory.\nPress 'd' to change folder or 's' to scan.")
	}

	maxVisible := m.getProjectVisibleCount()
	scrollOffset := clampScroll(m.selectedIndex, m.projectScrollOffset, maxVisible, len(m.projects))
	end := minInt(len(m.projects), scrollOffset+maxVisible)

	innerWidth := maxInt(20, width-4)
	nameColWidth := maxInt(12, innerWidth-18)

	lines := make([]string, 0, end-scrollOffset+1)
	for i := scrollOffset; i < end; i++ {
		p := m.projects[i]
		symbol, statusCol := projectSymbolAndStyle(p)
		nameDisplay := padRight(truncate(p.Name, nameColWidth), nameColWidth)
		lineText := fmt.Sprintf("%s %s [%s]", symbol, nameDisplay, p.TechStack)

		if i == m.selectedIndex {
			lines = append(lines, selectedStyle.Width(width-2).Render(" ▸ "+lineText))
		} else {
			lines = append(lines, normalStyle.Width(width-2).Render("   "+statusCol.Render(lineText)))
		}
	}

	if len(m.projects) > maxVisible {
		lines = append(lines, subtleStyle.Render(fmt.Sprintf("   Showing %d-%d of %d", scrollOffset+1, end, len(m.projects))))
	}

	box := boxBorder
	if m.mode == modeNormal {
		box = activeBox
	}
	return box.Width(width).Render(strings.Join(lines, "\n"))
}

func projectSymbolAndStyle(p *models.Project) (string, lipgloss.Style) {
	switch {
	case len(p.SensitiveFilesFound) > 0:
		return "⚠", dangerTextStyle
	case p.Status == models.StatusError:
		return "!", dangerTextStyle
	case p.GitHubMatchStatus == models.MatchNotOnGitHub || (p.GitHubExists != nil && !*p.GitHubExists):
		return "✖", dangerTextStyle
	case !p.IsGitRepo:
		return "○", subtleStyle
	case p.ChangesCount > 0:
		return "●", changedStyle
	case p.Status == models.StatusNoRemote:
		return "⊘", behindStyle
	case p.AheadCount > 0 && p.BehindCount > 0:
		return "⇅", dangerTextStyle
	case p.AheadCount > 0:
		return "↑", infoStyle
	case p.BehindCount > 0:
		return "↓", behindStyle
	default:
		return "✔", successStyle
	}
}

func (m Model) renderProjectDetails(width int) string {
	if m.isCloningSync || m.showSyncLogs {
		return m.renderSyncLogs(width)
	}

	proj := m.getSelectedProject()
	if proj == nil {
		return boxBorder.Width(width).Render("Select a repository to view details.\nPress 'm' to clone missing repos from GitHub.")
	}

	var sb strings.Builder
	sb.WriteString(projectTitleStyle.Render(proj.Name) + "\n")
	sb.WriteString(subtleStyle.Render(proj.Path) + "\n\n")

	// Tech & Status Badges
	sb.WriteString(fmt.Sprintf("Tech: %s  |  Status: %s\n",
		badgeStyle.Render(string(proj.TechStack)),
		formatStatus(proj.Status),
	))

	if proj.Error != "" {
		sb.WriteString(warnStyle.Render("Error: "+proj.Error) + "\n")
	}

	// Branch & Remote info
	branchName := proj.GitBranch
	if branchName == "" {
		branchName = "(none/detached)"
	}
	sb.WriteString(fmt.Sprintf("Branch: %s   Ahead: %d   Behind: %d\n",
		infoStyle.Render(branchName), proj.AheadCount, proj.BehindCount))

	if proj.RemoteURL != "" {
		sb.WriteString(fmt.Sprintf("Remote: %s\n", subtleStyle.Render(proj.RemoteURL)))
	} else {
		sb.WriteString(warnStyle.Render("No remote connected") + "\n")
	}

	// Live GitHub Verification Status
	switch {
	case proj.GitHubExists != nil && !*proj.GitHubExists:
		sb.WriteString(warnStyle.Render("GitHub: ❌ REPOSITORY NOT FOUND ON GITHUB (Deleted or not created)") + "\n")
		sb.WriteString(infoStyle.Render("  💡 Press 'c' to create repo on GitHub and push code!") + "\n")
	case proj.GitHubExists != nil && *proj.GitHubExists:
		verifiedText := "GitHub: ✔ Repository verified on GitHub"
		if proj.IsRemoteEmpty {
			verifiedText += " (empty remote)"
		}
		sb.WriteString(successStyle.Render(verifiedText) + "\n")
	case proj.GitHubMatchStatus == models.MatchDifferentRemote && proj.HasRemote:
		sb.WriteString(subtleStyle.Render("Remote: Non-GitHub or external owner remote") + "\n")
	case proj.HasRemote:
		sb.WriteString(subtleStyle.Render("GitHub: ❓ Status unverified (Press 's' to refresh check)") + "\n")
	}

	// Sensitive Files Shield Alert
	if len(proj.SensitiveFilesFound) > 0 {
		sb.WriteString("\n" + warnStyle.Render(fmt.Sprintf("🛡 SECRET LEAK ALERT: %d sensitive file(s) unignored!", len(proj.SensitiveFilesFound))) + "\n")
		for _, sf := range proj.SensitiveFilesFound {
			sb.WriteString(dangerTextStyle.Render("  ! "+sf) + "\n")
		}
		sb.WriteString(subtleStyle.Render("Press 'g' to safely append these files to .gitignore.") + "\n")
	}

	// Oversized Files Alert (>100MB GitHub Limit)
	if len(proj.OversizedFiles) > 0 {
		sb.WriteString("\n" + warnStyle.Render(fmt.Sprintf("⚠ OVERSIZED FILES (>100MB): %d file(s)", len(proj.OversizedFiles))) + "\n")
		for i, f := range proj.OversizedFiles {
			if i >= 4 {
				sb.WriteString(subtleStyle.Render(fmt.Sprintf("  ...and %d more", len(proj.OversizedFiles)-4)) + "\n")
				break
			}
			sb.WriteString(dangerTextStyle.Render("  ! "+f) + "\n")
		}
	}

	// Changes list
	if len(proj.ChangedFiles) > 0 {
		sb.WriteString(fmt.Sprintf("\nUncommitted Changes (%d):\n", len(proj.ChangedFiles)))
		for i, f := range proj.ChangedFiles {
			if i >= 6 {
				sb.WriteString(subtleStyle.Render(fmt.Sprintf("  ...and %d more", len(proj.ChangedFiles)-6)) + "\n")
				break
			}
			fileColor := normalStyle
			if f.IsSensitive || f.Status == "U" {
				fileColor = dangerTextStyle
			}
			sb.WriteString(fileColor.Render(fmt.Sprintf("  [%s] %s", f.Status, f.Path)) + "\n")
		}
	} else {
		sb.WriteString("\n" + successStyle.Render("Working tree clean.") + "\n")
	}

	// Last Commit
	if proj.LastCommit != nil {
		sb.WriteString("\nLast Commit:\n")
		sb.WriteString(fmt.Sprintf("  %s - %s (%s)\n",
			subtleStyle.Render(truncate(proj.LastCommit.Hash, 7)),
			proj.LastCommit.Message,
			subtleStyle.Render(proj.LastCommit.RelativeTime),
		))
	}

	return boxBorder.Width(width).Render(sb.String())
}

func formatStatus(st models.ProjectStatus) string {
	switch st {
	case models.StatusClean:
		return successStyle.Render("Clean")
	case models.StatusHasChanges:
		return changedStyle.Render("Changes Pending")
	case models.StatusAhead:
		return infoStyle.Render("Unpushed Commits (Ahead)")
	case models.StatusBehind:
		return behindStyle.Render("Remote Updates Available (Behind)")
	case models.StatusDiverged:
		return warnStyle.Render("Diverged (Need Rebase)")
	case models.StatusNoRemote:
		return warnStyle.Render("No Remote")
	case models.StatusNotGit:
		return subtleStyle.Render("Not Git")
	case models.StatusNotOnGitHub:
		return warnStyle.Render("Deleted / Not on GitHub")
	case models.StatusError:
		return warnStyle.Render("Error")
	default:
		return string(st)
	}
}

func (m Model) fetchMissingReposCmd() tea.Cmd {
	dir := m.currentDir
	token := m.token
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		missing, err := m.scanner.FindMissingRepos(ctx, dir, token)
		return missingReposFoundMsg{repos: missing, err: err}
	}
}

func (m Model) countSelectedMissing() int {
	cnt := 0
	for _, sel := range m.selectedMissing {
		if sel {
			cnt++
		}
	}
	return cnt
}

func (m Model) getProjectVisibleCount() int {
	if m.height <= 0 {
		return 14
	}
	return maxInt(5, m.height-12)
}

func (m Model) getMissingVisibleCount() int {
	if m.height <= 0 {
		return 8
	}
	maxVisible := m.height - 15
	if maxVisible < 5 {
		return 8
	}
	return maxVisible
}

func (m *Model) ensureProjectVisible() {
	m.projectScrollOffset = clampScroll(m.selectedIndex, m.projectScrollOffset, m.getProjectVisibleCount(), len(m.projects))
}

func (m *Model) ensureMissingVisible() {
	m.missingScrollOffset = clampScroll(m.missingCursorIndex, m.missingScrollOffset, m.getMissingVisibleCount(), len(m.missingRepos))
}

func clampScroll(cursor, offset, maxVisible, total int) int {
	if total <= 0 || maxVisible <= 0 {
		return 0
	}
	if cursor < offset {
		offset = cursor
	} else if cursor >= offset+maxVisible {
		offset = cursor - maxVisible + 1
	}
	maxOffset := maxInt(0, total-maxVisible)
	if offset > maxOffset {
		offset = maxOffset
	}
	if offset < 0 {
		offset = 0
	}
	return offset
}

func truncate(s string, maxLen int) string {
	if maxLen <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxLen {
		return s
	}
	if maxLen == 1 {
		return "…"
	}
	return string(runes[:maxLen-1]) + "…"
}

func padRight(s string, width int) string {
	w := lipgloss.Width(s)
	if w >= width {
		return s
	}
	return s + strings.Repeat(" ", width-w)
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func (m Model) renderSyncLogs(width int) string {
	var sb strings.Builder
	sb.WriteString(titleStyle.Render("📥 DOWNLOAD / CLONE MISSING REPOSITORIES (Two-Way Sync)") + "\n")
	sb.WriteString(subtleStyle.Render(fmt.Sprintf("Target: %s  |  Workers: 3 parallel", m.currentDir)) + "\n\n")

	if m.isCloningSync {
		sb.WriteString(fmt.Sprintf("%s %s\n\n", m.spinner.View(), infoStyle.Render(m.statusText)))
	} else {
		sb.WriteString(successStyle.Render("✔ Sync Activity Complete.") + " " + subtleStyle.Render("[Esc or ↑/↓ to view project details]") + "\n\n")
	}

	sb.WriteString(projectTitleStyle.Render("Real-Time Activity Stream:") + "\n")
	sb.WriteString(subtleStyle.Render(strings.Repeat("─", maxInt(10, width-4))) + "\n")

	if len(m.syncLogs) == 0 {
		sb.WriteString(subtleStyle.Render("No sync activity yet. Press 'm' to clone missing repos from GitHub.") + "\n")
	} else {
		const maxLines = 14
		start := maxInt(0, len(m.syncLogs)-maxLines)
		for _, line := range m.syncLogs[start:] {
			var styledLine string
			switch {
			case strings.Contains(line, "✔"):
				styledLine = successStyle.Render(line)
			case strings.Contains(line, "✖"):
				styledLine = dangerTextStyle.Render(line)
			case strings.Contains(line, "▸"):
				styledLine = changedStyle.Render(line)
			case strings.Contains(line, "Found") || strings.Contains(line, "Queued"):
				styledLine = infoStyle.Render(line)
			default:
				styledLine = normalStyle.Render(line)
			}
			sb.WriteString(styledLine + "\n")
		}
	}

	box := boxBorder
	if m.isCloningSync {
		box = activeBox
	}
	return box.Width(width).Render(sb.String())
}

func (m Model) renderMissingRepoSelector(width int) string {
	var sb strings.Builder
	sb.WriteString(titleStyle.Render("📥 SELECT REPOSITORIES TO CLONE (Remote GitHub Repos)") + "\n")

	infoLine := fmt.Sprintf("Target: %s  |  Missing Repos: %d  |  Selected: %d",
		subtleStyle.Render(m.currentDir),
		len(m.missingRepos),
		m.countSelectedMissing(),
	)
	sb.WriteString(infoLine + "\n")
	sb.WriteString(subtleStyle.Render("Select repositories to clone. Use [Space] to toggle, [a] to select all, [Enter] to clone.") + "\n\n")

	if len(m.missingRepos) == 0 {
		sb.WriteString(subtleStyle.Render("No missing repositories to display.") + "\n")
		return activeBox.Width(width).Render(sb.String())
	}

	maxVisible := m.getMissingVisibleCount()
	scrollOffset := clampScroll(m.missingCursorIndex, m.missingScrollOffset, maxVisible, len(m.missingRepos))
	end := minInt(len(m.missingRepos), scrollOffset+maxVisible)

	urlMaxLen := maxInt(15, width-48)

	for i := scrollOffset; i < end; i++ {
		r := m.missingRepos[i]

		checkSymbol := "[ ]"
		checkCol := subtleStyle
		if m.selectedMissing[i] {
			checkSymbol = "[✔]"
			checkCol = successStyle
		}

		visibility := padRight("Public", 7)
		visCol := subtleStyle
		if r.Private {
			visibility = padRight("Private", 7)
			visCol = dangerTextStyle
		}

		cursor := "  "
		isCursor := i == m.missingCursorIndex
		if isCursor {
			cursor = "▸ "
		}

		line := fmt.Sprintf("%s%s %s [%s] %s",
			cursor,
			checkCol.Render(checkSymbol),
			padRight(truncate(r.Name, 22), 22),
			visCol.Render(visibility),
			subtleStyle.Render(truncate(r.CloneURL, urlMaxLen)),
		)

		rowWidth := maxInt(20, width-4)
		if isCursor {
			sb.WriteString(selectedStyle.Width(rowWidth).Render(line) + "\n")
		} else {
			sb.WriteString(normalStyle.Width(rowWidth).Render(line) + "\n")
		}
	}

	if len(m.missingRepos) > maxVisible {
		scrollText := fmt.Sprintf("  --- Showing %d-%d of %d repositories (use [↑/↓] or [j/k] to scroll) ---",
			scrollOffset+1, end, len(m.missingRepos))
		sb.WriteString(subtleStyle.Render(scrollText) + "\n")
	}

	return activeBox.Width(width).Render(sb.String())
}

func waitForCloneStream(ch <-chan cloneStreamMsg) tea.Cmd {
	return func() tea.Msg {
		if ch == nil {
			return cloneStreamMsg{done: true}
		}
		msg, ok := <-ch
		if !ok {
			return cloneStreamMsg{done: true}
		}
		return msg
	}
}

func (m Model) runCloneSelectedWorker(ctx context.Context, cancel context.CancelFunc, ch chan<- cloneStreamMsg, reposToClone []models.RemoteRepo) {
	defer cancel()
	defer close(ch)
	m.executeCloneRepos(ctx, ch, reposToClone)
}

func (m Model) executeCloneRepos(ctx context.Context, ch chan<- cloneStreamMsg, repos []models.RemoteRepo) {
	send := func(msg cloneStreamMsg) bool {
		select {
		case ch <- msg:
			return true
		case <-ctx.Done():
			return false
		}
	}

	if len(repos) == 0 {
		send(cloneStreamMsg{
			status:  "info",
			message: "No repositories selected to clone.",
			done:    true,
			summary: "No repositories cloned (0 selected)",
		})
		return
	}

	if !send(cloneStreamMsg{
		status:  "info",
		message: fmt.Sprintf("Found %d repositories to clone. Starting concurrent clone workers...", len(repos)),
	}) {
		return
	}

	for _, r := range repos {
		if !send(cloneStreamMsg{
			status:  "info",
			message: fmt.Sprintf("Queued: %s (%s)", r.Name, r.CloneURL),
		}) {
			return
		}
	}

	userLogin := ""
	if m.currentUser != nil {
		userLogin = m.currentUser.Login
	}

	results := m.scanner.CloneMissingRepos(ctx, m.currentDir, repos, m.token, userLogin, 3, func(repoName, status, message string, pct int, err error) {
		send(cloneStreamMsg{
			repoName: repoName,
			status:   status,
			message:  message,
			err:      err,
		})
	})

	succeeded := 0
	failed := 0
	for _, res := range results {
		if res.Success {
			succeeded++
			m.configMgr.LogActivity("clone", res.Path, res.RepoName, "success", "Cloned via Selected Missing Sync")
		} else {
			failed++
			errMsg := "unknown error"
			if res.Error != nil {
				errMsg = res.Error.Error()
			}
			m.configMgr.LogActivity("clone", res.Path, res.RepoName, "failed", errMsg)
		}
	}

	summary := fmt.Sprintf("Cloned %d repositories (%d succeeded, %d failed)", len(repos), succeeded, failed)
	send(cloneStreamMsg{
		status:  "info",
		message: summary,
		done:    true,
		summary: summary,
	})
}
