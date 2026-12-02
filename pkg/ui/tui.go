package ui

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/samet/github-push-manager/pkg/config"
	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/github"
	"github.com/samet/github-push-manager/pkg/models"
	"github.com/samet/github-push-manager/pkg/platform"
	"github.com/samet/github-push-manager/pkg/scanner"
)

// ansiStyle is a minimal Windows-VT100 style and rounded-box renderer (replaces lipgloss/termenv).
type ansiStyle struct {
	fg          string
	bg          string
	bold        bool
	reverse     bool
	padH        int
	width       int
	border      bool
	borderColor string
}

func (s ansiStyle) Width(w int) ansiStyle {
	s.width = w
	return s
}

func (s ansiStyle) sgrPrefix() string {
	var codes []string
	if s.bold {
		codes = append(codes, "1")
	}
	if s.reverse {
		codes = append(codes, "7")
	}
	if s.fg != "" {
		codes = append(codes, colorANSI(s.fg, false))
	}
	if s.bg != "" {
		codes = append(codes, colorANSI(s.bg, true))
	}
	if len(codes) == 0 {
		return ""
	}
	return "\x1b[" + strings.Join(codes, ";") + "m"
}

func colorANSI(c string, bg bool) string {
	base := "38"
	if bg {
		base = "48"
	}
	if strings.HasPrefix(c, "#") && len(c) == 7 {
		r, err1 := strconv.ParseUint(c[1:3], 16, 8)
		g, err2 := strconv.ParseUint(c[3:5], 16, 8)
		b, err3 := strconv.ParseUint(c[5:7], 16, 8)
		if err1 == nil && err2 == nil && err3 == nil {
			return fmt.Sprintf("%s;2;%d;%d;%d", base, r, g, b)
		}
	}
	return fmt.Sprintf("%s;5;%s", base, c)
}

func (s ansiStyle) Render(text string) string {
	if s.border {
		return s.renderBox(text)
	}

	prefix := s.sgrPrefix()
	pad := strings.Repeat(" ", s.padH)
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		content := pad + line + pad
		if s.width > 0 {
			content = padRight(content, s.width)
		}
		if prefix != "" {
			if s.bg != "" && strings.Contains(content, "\x1b[0m") {
				content = strings.ReplaceAll(content, "\x1b[0m", "\x1b[0m"+prefix)
			}
			lines[i] = prefix + content + "\x1b[0m"
		} else {
			lines[i] = content
		}
	}
	return strings.Join(lines, "\n")
}

func (s ansiStyle) renderBox(text string) string {
	rawLines := strings.Split(text, "\n")
	innerWidth := 0
	for _, l := range rawLines {
		if w := visualWidth(l); w > innerWidth {
			innerWidth = w
		}
	}
	if s.width > 0 {
		targetInner := s.width - 2 - 2*s.padH
		if targetInner > 0 {
			innerWidth = targetInner
		}
	}
	if innerWidth < 1 {
		innerWidth = 1
	}

	bPre, bPost := "", ""
	if s.borderColor != "" {
		bPre = "\x1b[" + colorANSI(s.borderColor, false) + "m"
		bPost = "\x1b[0m"
	}

	totalInner := innerWidth + 2*s.padH
	hBar := strings.Repeat("─", totalInner)
	pad := strings.Repeat(" ", s.padH)

	var sb strings.Builder
	sb.WriteString(bPre + "╭" + hBar + "╮" + bPost + "\n")
	for _, line := range rawLines {
		clipped := clipVisual(line, innerWidth)
		sb.WriteString(bPre + "│" + bPost + pad + padRight(clipped, innerWidth) + pad + bPre + "│" + bPost + "\n")
	}
	sb.WriteString(bPre + "╰" + hBar + "╯" + bPost)
	return sb.String()
}

func joinHorizontal(left, gap, right string) string {
	leftLines := strings.Split(left, "\n")
	rightLines := strings.Split(right, "\n")

	leftWidth := 0
	for _, l := range leftLines {
		if w := visualWidth(l); w > leftWidth {
			leftWidth = w
		}
	}

	total := maxInt(len(leftLines), len(rightLines))
	out := make([]string, total)
	for i := 0; i < total; i++ {
		l := ""
		if i < len(leftLines) {
			l = leftLines[i]
		}
		r := ""
		if i < len(rightLines) {
			r = rightLines[i]
		}
		out[i] = padRight(l, leftWidth) + gap + r
	}
	return strings.Join(out, "\n")
}

func visualWidth(s string) int {
	w := 0
	inEsc := false
	for _, r := range s {
		if inEsc {
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
				inEsc = false
			}
			continue
		}
		if r == '\x1b' {
			inEsc = true
			continue
		}
		w += runeDisplayWidth(r)
	}
	return w
}

func clipVisual(s string, maxW int) string {
	if maxW <= 0 || visualWidth(s) <= maxW {
		return s
	}
	var sb strings.Builder
	w := 0
	inEsc := false
	hasEsc := false
	for _, r := range s {
		if inEsc {
			sb.WriteRune(r)
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
				inEsc = false
			}
			continue
		}
		if r == '\x1b' {
			inEsc = true
			hasEsc = true
			sb.WriteRune(r)
			continue
		}
		rw := runeDisplayWidth(r)
		if w+rw > maxW {
			break
		}
		sb.WriteRune(r)
		w += rw
	}
	if hasEsc {
		sb.WriteString("\x1b[0m")
	}
	return sb.String()
}

// wrapVisual soft-wraps ANSI-styled text to maxW visual columns while preserving active SGR color codes across line breaks.
func wrapVisual(s string, maxW int) string {
	if maxW < 8 {
		return s
	}
	inLines := strings.Split(s, "\n")
	var outLines []string
	for _, rawLine := range inLines {
		if visualWidth(rawLine) <= maxW {
			outLines = append(outLines, rawLine)
			continue
		}
		var cur strings.Builder
		var escBuf strings.Builder
		activeSGR := ""
		inEsc := false
		w := 0

		for _, r := range rawLine {
			if inEsc {
				escBuf.WriteRune(r)
				cur.WriteRune(r)
				if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
					inEsc = false
					seq := escBuf.String()
					if seq == "\x1b[0m" || seq == "\x1b[m" {
						activeSGR = ""
					} else if strings.HasSuffix(seq, "m") {
						activeSGR = seq
					}
					escBuf.Reset()
				}
				continue
			}
			if r == '\x1b' {
				inEsc = true
				escBuf.Reset()
				escBuf.WriteRune(r)
				cur.WriteRune(r)
				continue
			}

			rw := runeDisplayWidth(r)
			if w+rw > maxW && w > 0 {
				if activeSGR != "" {
					cur.WriteString("\x1b[0m")
				}
				outLines = append(outLines, cur.String())
				cur.Reset()
				w = 0
				if activeSGR != "" {
					cur.WriteString(activeSGR)
				}
				if r == ' ' {
					continue
				}
			}
			cur.WriteRune(r)
			w += rw
		}
		if cur.Len() > 0 {
			if activeSGR != "" && !strings.HasSuffix(cur.String(), "\x1b[0m") {
				cur.WriteString("\x1b[0m")
			}
			outLines = append(outLines, cur.String())
		}
	}
	return strings.Join(outLines, "\n")
}

func runeDisplayWidth(r rune) int {
	if r == 0 || r == 0x200D || r == 0xFE0E || r == 0xFE0F || unicode.Is(unicode.Mn, r) || unicode.Is(unicode.Me, r) {
		return 0
	}
	if r >= 0x1F300 && r <= 0x1FAFF || r == 0x274C || (r >= 0x1100 && r <= 0x115F) ||
		(r >= 0x2E80 && r <= 0xA4CF) || (r >= 0xAC00 && r <= 0xD7A3) ||
		(r >= 0xF900 && r <= 0xFAFF) || (r >= 0xFF00 && r <= 0xFF60) {
		return 2
	}
	return 1
}

// UI Color Palette & Styles
var (
	subtleStyle       = ansiStyle{fg: "241"}
	titleStyle        = ansiStyle{fg: "#7D56F4", bold: true, padH: 1}
	projectTitleStyle = ansiStyle{fg: "#00FFAA", bold: true}
	badgeStyle        = ansiStyle{fg: "#FFFFFF", bg: "#5A4FCF", bold: true, padH: 1}
	selectedStyle     = ansiStyle{fg: "#00FFAA", bg: "#20223A", bold: true}
	normalStyle       = ansiStyle{fg: "#E0E0E0"}
	warnStyle         = ansiStyle{fg: "#FF5555", bg: "#3A1515", bold: true, padH: 1}
	dangerTextStyle   = ansiStyle{fg: "#FF5555", bold: true}
	changedStyle      = ansiStyle{fg: "#F1FA8C"}
	behindStyle       = ansiStyle{fg: "#FFB86C"}
	successStyle      = ansiStyle{fg: "#50FA7B", bold: true}
	infoStyle         = ansiStyle{fg: "#8BE9FD"}
	cursorStyle       = ansiStyle{reverse: true}
	boxBorder         = ansiStyle{border: true, borderColor: "#44475A", padH: 1}
	activeBox         = ansiStyle{border: true, borderColor: "#7D56F4", padH: 1}

	spinnerFrames = []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}
)

type tuiSpinner struct{ frame int }
type spinnerTickMsg struct{}

func (s tuiSpinner) Tick() tea.Cmd {
	return tea.Tick(100*time.Millisecond, func(time.Time) tea.Msg { return spinnerTickMsg{} })
}

func (s *tuiSpinner) Next()       { s.frame = (s.frame + 1) % len(spinnerFrames) }
func (s tuiSpinner) View() string { return projectTitleStyle.Render(spinnerFrames[s.frame]) }

// tuiInput is a lightweight UTF-8 text input with password masking and horizontal scrolling.
type tuiInput struct {
	runes       []rune
	cursor      int
	placeholder string
	width       int
	password    bool
}

func (t *tuiInput) Value() string { return string(t.runes) }

func sanitizeInputRunes(in []rune) []rune {
	clean := make([]rune, 0, len(in))
	for _, r := range in {
		// Drop NUL (emitted by Windows coninput on Ctrl/Alt/CapsLock/modifier keys),
		// control characters (\r, \n, \t, ESC, DEL, etc.), and invisible BOM/zero-width paste artifacts.
		if r == 0 || unicode.IsControl(r) || r == '\uFEFF' || r == '\u200B' || r == '\u200C' || r == '\u200D' {
			continue
		}
		clean = append(clean, r)
	}
	return clean
}

func sanitizeTokenInput(raw string) string {
	var sb strings.Builder
	sb.Grow(len(raw))
	for _, r := range raw {
		if r == 0 || unicode.IsControl(r) || unicode.IsSpace(r) ||
			r == '\uFEFF' || r == '\u200B' || r == '\u200C' || r == '\u200D' {
			continue
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

func (t *tuiInput) SetValue(s string) {
	t.runes = sanitizeInputRunes([]rune(s))
	t.cursor = len(t.runes)
}

func (t *tuiInput) Configure(placeholder, value string, password bool, width int) {
	t.placeholder = placeholder
	t.runes = sanitizeInputRunes([]rune(value))
	t.cursor = len(t.runes)
	t.password = password
	t.width = width
}

func (t *tuiInput) Update(msg tea.KeyMsg) {
	switch msg.Type {
	case tea.KeyBackspace:
		if t.cursor > 0 {
			t.runes = append(t.runes[:t.cursor-1], t.runes[t.cursor:]...)
			t.cursor--
		}
	case tea.KeyDelete:
		if t.cursor < len(t.runes) {
			t.runes = append(t.runes[:t.cursor], t.runes[t.cursor+1:]...)
		}
	case tea.KeyLeft:
		if t.cursor > 0 {
			t.cursor--
		}
	case tea.KeyRight:
		if t.cursor < len(t.runes) {
			t.cursor++
		}
	case tea.KeyHome, tea.KeyCtrlA:
		t.cursor = 0
	case tea.KeyEnd, tea.KeyCtrlE:
		t.cursor = len(t.runes)
	case tea.KeyCtrlU:
		t.runes = t.runes[t.cursor:]
		t.cursor = 0
	case tea.KeyCtrlK:
		t.runes = t.runes[:t.cursor]
	case tea.KeyCtrlW:
		for t.cursor > 0 && unicode.IsSpace(t.runes[t.cursor-1]) {
			t.runes = append(t.runes[:t.cursor-1], t.runes[t.cursor:]...)
			t.cursor--
		}
		for t.cursor > 0 && !unicode.IsSpace(t.runes[t.cursor-1]) {
			t.runes = append(t.runes[:t.cursor-1], t.runes[t.cursor:]...)
			t.cursor--
		}
	case tea.KeyCtrlV:
		if clip, err := platform.ReadClipboardText(); err == nil && clip != "" {
			t.insertRunes([]rune(clip))
		}
	case tea.KeySpace:
		t.insertRunes([]rune{' '})
	case tea.KeyRunes:
		t.insertRunes(msg.Runes)
	}
}

func (t *tuiInput) insertRunes(in []rune) {
	clean := sanitizeInputRunes(in)
	if len(clean) == 0 {
		return
	}
	next := make([]rune, 0, len(t.runes)+len(clean))
	next = append(next, t.runes[:t.cursor]...)
	next = append(next, clean...)
	next = append(next, t.runes[t.cursor:]...)
	t.runes = next
	t.cursor += len(clean)
}

func (t tuiInput) View() string {
	if len(t.runes) == 0 {
		return "> " + cursorStyle.Render(" ") + subtleStyle.Render(t.placeholder)
	}

	display := make([]rune, len(t.runes))
	if t.password {
		for i := range display {
			display[i] = '•'
		}
	} else {
		copy(display, t.runes)
	}

	viewWidth := t.width
	if viewWidth < 20 {
		viewWidth = 50
	}

	start := 0
	if t.cursor >= viewWidth {
		start = t.cursor - viewWidth + 1
	}
	end := minInt(len(display), start+viewWidth)

	var sb strings.Builder
	sb.WriteString("> ")
	for i := start; i < end; i++ {
		if i == t.cursor {
			sb.WriteString(cursorStyle.Render(string(display[i])))
		} else {
			sb.WriteRune(display[i])
		}
	}
	if t.cursor >= len(display) {
		sb.WriteString(cursorStyle.Render(" "))
	}
	return sb.String()
}

type stateMode int

const (
	modeNormal stateMode = iota
	modeInputCommit
	modeInputToken
	modeInputDir
	modeInputRemoteURL
	modeActionBusy
	modeSelectMissingRepos
	modeSelectLinkRepo
	modeDirtyPullChoice
	modeConfirmSyncRemote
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

type linkReposFoundMsg struct {
	repos []models.RemoteRepo
	err   error
}

type dirtyPullPromptMsg struct {
	project *models.Project
	reason  string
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

	textInput   tuiInput
	spinner     tuiSpinner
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

	// Link existing GitHub repository & dirty pull flow state
	linkRepos        []models.RemoteRepo
	linkCursorIndex  int
	linkScrollOffset int
	dirtyPullProject *models.Project
}

// NewModel instantiates the UI state model.
func NewModel(
	gitService *git.Service,
	githubClient *github.Client,
	configMgr *config.Manager,
	initialDir string,
) Model {
	settings := configMgr.GetSettings()
	dir := platform.ResolveInitialScanDir(initialDir, settings.LastScannedDir)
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
		textInput:           tuiInput{width: 50},
		currentDir:          dir,
		token:               settings.GitHubToken,
		autoScanOnStartup:   settings.AutoScanOnStartup,
		defaultCommitPrefix: settings.DefaultCommitPrefix,
		statusText:          "Ready. Press 's' to scan.",
		selectedMissing:     make(map[int]bool),
	}
}

// Init triggers startup verification/scan through Update.
func (m Model) Init() tea.Cmd {
	return tea.Batch(
		m.spinner.Tick(),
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
	user, token := m.currentUser, m.token
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		projects, err := m.scanner.ScanDirectory(ctx, dir, user, token, refreshRemote)
		return scanResultMsg{projects: projects, err: err, preserveStatus: preserveStatus}
	}
}

// Update processes Bubble Tea events and key presses.
func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case startupMsg:
		if strings.TrimSpace(m.token) != "" {
			m.mode = modeActionBusy
			m.statusText = "Verifying GitHub token..."
			return m, tea.Batch(m.spinner.Tick(), m.verifyTokenCmd(m.token))
		}
		if m.autoScanOnStartup && m.currentDir != "" {
			m.mode = modeActionBusy
			m.isScanning = true
			m.statusText = "Scanning directory: " + m.currentDir
			return m, tea.Batch(m.spinner.Tick(), m.scanProjectsCmd(m.currentDir, true, false))
		}
		return m, nil

	case tea.WindowSizeMsg:
		m.width = msg.Width
		m.height = msg.Height
		m.ensureProjectVisible()
		m.ensureMissingVisible()
		m.ensureLinkVisible()
		m.syncInputWidth()
		return m, nil

	case spinnerTickMsg:
		if m.mode == modeActionBusy || m.isScanning {
			m.spinner.Next()
			return m, m.spinner.Tick()
		}
		return m, nil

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

		if shouldScan && (m.mode == modeNormal || (m.mode == modeActionBusy && !m.isCloningSync)) {
			m.isScanning = true
			m.mode = modeActionBusy
			return m, tea.Batch(m.spinner.Tick(), m.scanProjectsCmd(m.currentDir, true, msg.err != nil))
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
		return m, tea.Batch(m.spinner.Tick(), m.scanProjectsCmd(m.currentDir, msg.refreshRemote, true))

	case cloneStreamMsg:
		if msg.message != "" {
			symbol := "•"
			switch msg.status {
			case "success":
				symbol = "✔"
			case "error":
				symbol = "✖"
			case "started":
				symbol = "▸"
			}
			m.syncLogs = append(m.syncLogs, fmt.Sprintf("[%s] %s %s", time.Now().Format("15:04:05"), symbol, msg.message))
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
			return m, tea.Batch(m.spinner.Tick(), m.scanProjectsCmd(m.currentDir, false, true))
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

	case linkReposFoundMsg:
		m.mode = modeNormal
		if msg.err != nil {
			m.statusText = warnStyle.Render("GitHub depoları alınamadı: " + msg.err.Error())
			return m, nil
		}
		if len(msg.repos) == 0 {
			m.mode = modeInputRemoteURL
			m.configureInput("https://github.com/owner/repo.git", "", false)
			m.statusText = "GitHub hesabında depo bulunamadı. Uzak depo URL'sini manuel girebilirsiniz."
			return m, nil
		}
		sortedRepos := sortReposForProject(msg.repos, m.getSelectedProject())
		m.mode = modeSelectLinkRepo
		m.linkRepos = sortedRepos
		m.linkCursorIndex = 0
		m.linkScrollOffset = 0
		m.showSyncLogs = false
		m.statusText = fmt.Sprintf("%d GitHub deposu listelendi. [↑/↓] Seç, [Enter] Bağla, [u] Manuel URL, [Esc] İptal", len(sortedRepos))
		return m, nil

	case dirtyPullPromptMsg:
		m.dirtyPullProject = msg.project
		m.mode = modeDirtyPullChoice
		m.statusText = msg.reason
		return m, nil

	case tea.KeyMsg:
		return m.handleKeyMsg(msg)
	}

	return m, nil
}

func (m Model) handleKeyMsg(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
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
			return m, tea.Batch(m.spinner.Tick(), m.executePushCmd(selectedProject, commitMsg))
		case tea.KeyEsc:
			m.mode = modeNormal
			m.statusText = "Push cancelled."
			return m, nil
		}
		m.textInput.Update(msg)
		return m, nil

	case modeInputToken:
		switch msg.Type {
		case tea.KeyEnter:
			tok := sanitizeTokenInput(m.textInput.Value())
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
			return m, tea.Batch(m.spinner.Tick(), m.verifyTokenCmd(tok))
		case tea.KeyEsc:
			m.mode = modeNormal
			return m, nil
		}
		m.textInput.Update(msg)
		return m, nil

	case modeInputDir:
		switch msg.Type {
		case tea.KeyEnter:
			dir := strings.TrimSpace(m.textInput.Value())
			if dir == "" {
				m.mode = modeNormal
				return m, nil
			}
			cleanDir, expandErr := platform.ExpandPath(dir)
			if expandErr != nil || cleanDir == "" {
				m.mode = modeNormal
				m.statusText = warnStyle.Render(fmt.Sprintf("Dizin yolu çözümlenemedi: %s", dir))
				return m, nil
			}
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
			return m, tea.Batch(m.spinner.Tick(), m.scanProjectsCmd(cleanDir, true, false))
		case tea.KeyEsc:
			m.mode = modeNormal
			return m, nil
		}
		m.textInput.Update(msg)
		return m, nil

	case modeInputRemoteURL:
		switch msg.Type {
		case tea.KeyEnter:
			proj := m.getSelectedProject()
			if proj == nil {
				m.mode = modeNormal
				return m, nil
			}
			rawURL := strings.TrimSpace(m.textInput.Value())
			if rawURL == "" {
				m.mode = modeNormal
				m.statusText = "Remote bağlantısı iptal edildi."
				return m, nil
			}
			m.mode = modeActionBusy
			m.statusText = fmt.Sprintf("'%s' uzak depoya bağlanıyor...", proj.Name)
			return m, tea.Batch(m.spinner.Tick(), m.executeLinkRepoCmd(proj, rawURL, proj.GitHubDefaultBranch))
		case tea.KeyEsc:
			m.mode = modeNormal
			m.statusText = "Remote bağlantısı iptal edildi."
			return m, nil
		}
		m.textInput.Update(msg)
		return m, nil

	case modeSelectMissingRepos:
		return m.handleMissingSelectorKey(msg)

	case modeSelectLinkRepo:
		return m.handleLinkSelectorKey(msg)

	case modeDirtyPullChoice:
		return m.handleDirtyPullChoiceKey(msg)

	case modeConfirmSyncRemote:
		return m.handleConfirmSyncRemoteKey(msg)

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
	case "up", "k":
		if m.missingCursorIndex > 0 {
			m.missingCursorIndex--
			m.ensureMissingVisible()
		}
	case "down", "j":
		if m.missingCursorIndex < len(m.missingRepos)-1 {
			m.missingCursorIndex++
			m.ensureMissingVisible()
		}
	case "pgup":
		m.missingCursorIndex = maxInt(0, m.missingCursorIndex-m.getMissingVisibleCount())
		m.ensureMissingVisible()
	case "pgdown":
		if len(m.missingRepos) > 0 {
			m.missingCursorIndex = minInt(len(m.missingRepos)-1, m.missingCursorIndex+m.getMissingVisibleCount())
			m.ensureMissingVisible()
		}
	case "home", "g":
		m.missingCursorIndex = 0
		m.missingScrollOffset = 0
	case "end", "G":
		if len(m.missingRepos) > 0 {
			m.missingCursorIndex = len(m.missingRepos) - 1
			m.ensureMissingVisible()
		}
	case " ", "x":
		if len(m.missingRepos) > 0 {
			m.selectedMissing[m.missingCursorIndex] = !m.selectedMissing[m.missingCursorIndex]
			m.statusText = fmt.Sprintf("Selected %d of %d repositories. [Enter] Clone, [Esc] Cancel", m.countSelectedMissing(), len(m.missingRepos))
		}
	case "a":
		allSelected := len(m.missingRepos) > 0 && m.countSelectedMissing() == len(m.missingRepos)
		for i := range m.missingRepos {
			m.selectedMissing[i] = !allSelected
		}
		m.statusText = fmt.Sprintf("Selected %d of %d repositories. [Enter] Clone, [Esc] Cancel", m.countSelectedMissing(), len(m.missingRepos))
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
		return m, tea.Batch(m.spinner.Tick(), waitForCloneStream(ch))
	}
	return m, nil
}

func (m Model) handleLinkSelectorKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "ctrl+c":
		if m.cloneCancel != nil {
			m.cloneCancel()
		}
		return m, tea.Quit
	case "esc", "q":
		m.mode = modeNormal
		m.linkRepos = nil
		m.statusText = "Depo bağlama iptal edildi."
	case "up", "k":
		if m.linkCursorIndex > 0 {
			m.linkCursorIndex--
			m.ensureLinkVisible()
		}
	case "down", "j":
		if m.linkCursorIndex < len(m.linkRepos)-1 {
			m.linkCursorIndex++
			m.ensureLinkVisible()
		}
	case "pgup":
		m.linkCursorIndex = maxInt(0, m.linkCursorIndex-m.getMissingVisibleCount())
		m.ensureLinkVisible()
	case "pgdown":
		if len(m.linkRepos) > 0 {
			m.linkCursorIndex = minInt(len(m.linkRepos)-1, m.linkCursorIndex+m.getMissingVisibleCount())
			m.ensureLinkVisible()
		}
	case "home", "g":
		m.linkCursorIndex = 0
		m.linkScrollOffset = 0
	case "end", "G":
		if len(m.linkRepos) > 0 {
			m.linkCursorIndex = len(m.linkRepos) - 1
			m.ensureLinkVisible()
		}
	case "u":
		m.mode = modeInputRemoteURL
		existing := ""
		if proj := m.getSelectedProject(); proj != nil {
			existing = proj.RemoteURL
		}
		m.configureInput("https://github.com/owner/repo.git", existing, false)
	case "enter":
		proj := m.getSelectedProject()
		if proj == nil || len(m.linkRepos) == 0 || m.linkCursorIndex < 0 || m.linkCursorIndex >= len(m.linkRepos) {
			m.mode = modeNormal
			return m, nil
		}
		chosen := m.linkRepos[m.linkCursorIndex]
		cloneURL := chosen.CloneURL
		if cloneURL == "" && chosen.Owner != "" && chosen.Name != "" {
			cloneURL = fmt.Sprintf("https://github.com/%s/%s.git", chosen.Owner, chosen.Name)
		}
		m.linkRepos = nil
		m.mode = modeActionBusy
		m.statusText = fmt.Sprintf("'%s' -> '%s' GitHub deposuna bağlanıyor...", proj.Name, chosen.FullName)
		return m, tea.Batch(m.spinner.Tick(), m.executeLinkRepoCmd(proj, cloneURL, chosen.DefaultBranch))
	}
	return m, nil
}

func (m Model) handleDirtyPullChoiceKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	proj := m.dirtyPullProject
	if proj == nil {
		proj = m.getSelectedProject()
	}
	switch msg.String() {
	case "ctrl+c":
		if m.cloneCancel != nil {
			m.cloneCancel()
		}
		return m, tea.Quit
	case "esc", "q", "n":
		m.mode = modeNormal
		m.dirtyPullProject = nil
		m.statusText = "Pull iptal edildi."
	case "1":
		if proj == nil {
			m.mode = modeNormal
			return m, nil
		}
		m.dirtyPullProject = nil
		m.mode = modeActionBusy
		m.statusText = fmt.Sprintf("'%s' yerel değişiklikler korunarak pull (--autostash) yapılıyor...", proj.Name)
		return m, tea.Batch(m.spinner.Tick(), m.executePullAutoStashCmd(proj))
	case "2":
		if proj == nil {
			m.mode = modeNormal
			return m, nil
		}
		m.dirtyPullProject = nil
		m.mode = modeActionBusy
		m.statusText = fmt.Sprintf("'%s' yerel farkları stash'e yedeklenip GitHub son sürümü çekiliyor...", proj.Name)
		return m, tea.Batch(m.spinner.Tick(), m.executeSyncFromRemoteCmd(proj))
	}
	return m, nil
}

func (m Model) handleConfirmSyncRemoteKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	switch msg.String() {
	case "ctrl+c":
		if m.cloneCancel != nil {
			m.cloneCancel()
		}
		return m, tea.Quit
	case "esc", "n", "q":
		m.mode = modeNormal
		m.statusText = "Uzak depo eşitleme iptal edildi."
	case "enter", "y":
		proj := m.getSelectedProject()
		if proj == nil {
			m.mode = modeNormal
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = fmt.Sprintf("'%s' yerel farkları stash'e yedeklenip GitHub sürümü çekiliyor...", proj.Name)
		return m, tea.Batch(m.spinner.Tick(), m.executeSyncFromRemoteCmd(proj))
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
		return m, tea.Batch(m.spinner.Tick(), m.fetchMissingReposCmd())
	case "s", "r":
		m.mode = modeActionBusy
		m.isScanning = true
		m.statusText = "Rescanning repositories (live GitHub check)..."
		m.githubClient.ClearCache()
		return m, tea.Batch(m.spinner.Tick(), m.scanProjectsCmd(m.currentDir, true, false))
	case "o":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		if strings.TrimSpace(m.token) != "" {
			m.mode = modeActionBusy
			m.statusText = fmt.Sprintf("'%s' için GitHub depolarınız listeleniyor...", proj.Name)
			return m, tea.Batch(m.spinner.Tick(), m.fetchLinkReposCmd())
		}
		m.mode = modeInputRemoteURL
		m.configureInput("https://github.com/owner/repo.git", proj.RemoteURL, false)
	case "c":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		if proj.GitHubExists != nil && *proj.GitHubExists {
			if proj.HasRemote {
				m.statusText = infoStyle.Render(fmt.Sprintf("'%s' already exists on GitHub. Press 'p' to push.", proj.GitHubRepo))
			} else {
				m.statusText = warnStyle.Render(fmt.Sprintf("'%s' GitHub'da zaten mevcut! Mevcut depoya bağlamak için 'o' tuşuna basın.", proj.GitHubRepo))
			}
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = fmt.Sprintf("Creating '%s' on GitHub and pushing...", proj.GitHubRepo)
		return m, tea.Batch(m.spinner.Tick(), m.executeCreateRepoCmd(proj))
	case "p":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		canAutoLink := proj.GitHubExists != nil && *proj.GitHubExists && strings.TrimSpace(proj.GitHubCloneURL) != ""
		if !proj.IsGitRepo && !canAutoLink {
			m.statusText = warnStyle.Render("Git deposu değil. Mevcut GitHub deposuna bağlamak için 'o', yeni başlatmak için 'i' veya 'c' basın.")
			return m, nil
		}
		if proj.IsGitRepo && !proj.HasRemote && !canAutoLink {
			m.statusText = warnStyle.Render("Uzak depo bağlı değil. Mevcut GitHub deposuna bağlamak için 'o', GitHub'da oluşturmak için 'c' basın.")
			return m, nil
		}
		if proj.GitHubExists != nil && !*proj.GitHubExists {
			m.statusText = warnStyle.Render(fmt.Sprintf("Repository '%s' not found on GitHub. Press 'o' to link an existing repo or 'c' to create new.", proj.GitHubRepo))
			return m, nil
		}
		m.mode = modeInputCommit
		m.configureInput(fmt.Sprintf("Enter commit message (default: %s)", m.defaultCommitMessage()), "", false)
	case "l":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		if !proj.IsGitRepo || !proj.HasRemote {
			if proj.GitHubExists != nil && *proj.GitHubExists && strings.TrimSpace(proj.GitHubCloneURL) != "" {
				m.mode = modeActionBusy
				m.statusText = fmt.Sprintf("'%s' GitHub deposuna bağlanıyor...", proj.Name)
				return m, tea.Batch(m.spinner.Tick(), m.executeLinkRepoCmd(proj, proj.GitHubCloneURL, proj.GitHubDefaultBranch))
			}
			m.statusText = warnStyle.Render("Uzak depo bağlı değil. Mevcut GitHub deposuna bağlamak için 'o' tuşuna basın.")
			return m, nil
		}
		if proj.ChangesCount > 0 {
			m.dirtyPullProject = proj
			m.mode = modeDirtyPullChoice
			m.statusText = fmt.Sprintf("'%s' klasöründe %d commit'lenmemiş değişiklik var.", proj.Name, proj.ChangesCount)
			return m, nil
		}
		m.mode = modeActionBusy
		m.statusText = "Pulling latest changes from remote..."
		return m, tea.Batch(m.spinner.Tick(), m.executePullCmd(proj))
	case "L":
		proj := m.getSelectedProject()
		if proj == nil {
			return m, nil
		}
		canAutoLink := proj.GitHubExists != nil && *proj.GitHubExists && strings.TrimSpace(proj.GitHubCloneURL) != ""
		if (!proj.IsGitRepo || !proj.HasRemote) && !canAutoLink {
			m.statusText = warnStyle.Render("Uzak depo bağlı değil. Önce 'o' ile GitHub deposuna bağlayın.")
			return m, nil
		}
		m.mode = modeConfirmSyncRemote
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
		return m, tea.Batch(m.spinner.Tick(), m.executeProtectSecretsCmd(proj))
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
		return m, tea.Batch(m.spinner.Tick(), m.executeInitCmd(proj))
	case "d":
		m.mode = modeInputDir
		m.configureInput("Enter directory path...", m.currentDir, false)
	case "t":
		m.mode = modeInputToken
		m.configureInput("ghp_... or github_pat_... (empty to clear)", m.token, true)
	}
	return m, nil
}

func (m *Model) configureInput(placeholder, value string, password bool) {
	m.syncInputWidth()
	m.textInput.Configure(placeholder, value, password, m.textInput.width)
}

func (m *Model) syncInputWidth() {
	if m.width > 12 {
		m.textInput.width = minInt(80, m.width-10)
	} else {
		m.textInput.width = 50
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

func (m Model) currentLogin() string {
	if m.currentUser != nil {
		return m.currentUser.Login
	}
	return ""
}

func (m Model) executePushCmd(proj *models.Project, commitMsg string) tea.Cmd {
	userLogin, token := m.currentLogin(), m.token
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		if proj.GitHubExists != nil && !*proj.GitHubExists {
			return actionResultMsg{
				success: false,
				message: fmt.Sprintf("Repository '%s' not found on GitHub. Press 'o' to link an existing repo or 'c' to create new.", proj.GitHubRepo),
			}
		}

		// Auto-link verified GitHub repo if local folder has no .git or no remote yet (preserving local files).
		if (!proj.IsGitRepo || !proj.HasRemote) && proj.GitHubExists != nil && *proj.GitHubExists && strings.TrimSpace(proj.GitHubCloneURL) != "" {
			if _, linkErr := m.gitService.ConnectExistingRemote(ctx, proj.Path, proj.GitHubCloneURL, proj.GitHubDefaultBranch, token, userLogin); linkErr != nil {
				m.configMgr.LogActivity("link_repo", proj.Path, proj.Name, "failed", linkErr.Error())
				return actionResultMsg{success: false, message: fmt.Sprintf("Uzak depo bağlanamadı: %v", linkErr)}
			}
			m.configMgr.LogActivity("link_repo", proj.Path, proj.Name, "success", proj.GitHubCloneURL)
		}

		if err := m.gitService.StageCommitAndPush(ctx, proj.Path, "origin", commitMsg, token, userLogin, nil); err != nil {
			m.configMgr.LogActivity("push", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Push failed: %v", err), refreshRemote: true}
		}
		m.configMgr.LogActivity("push", proj.Path, proj.Name, "success", commitMsg)
		return actionResultMsg{success: true, message: fmt.Sprintf("Pushed '%s' successfully!", proj.Name), refreshRemote: true}
	}
}

func (m Model) executeCreateRepoCmd(proj *models.Project) tea.Cmd {
	userLogin, token := m.currentLogin(), m.token
	isPrivate := !strings.EqualFold(m.configMgr.GetSettings().DefaultVisibility, "public")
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

		repo, err := m.githubClient.CreateRepository(ctx, token, github.CreateRepoRequest{
			Name: repoName, Private: isPrivate, AutoInit: false,
		})
		if err != nil {
			m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Failed to create GitHub repo: %v", err)}
		}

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

		if err := m.gitService.AddRemote(ctx, proj.Path, "origin", repo.CloneURL); err != nil {
			m.configMgr.LogActivity("create_repo", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("remote bağlantısı eklenemedi: %v", err), refreshRemote: true}
		}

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
	userLogin, token := m.currentLogin(), m.token
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()

		if err := m.gitService.Pull(ctx, proj.Path, "origin", token, userLogin, nil); err != nil {
			if errors.Is(err, git.ErrDirtyWorkingTree) {
				return dirtyPullPromptMsg{
					project: proj,
					reason:  err.Error(),
				}
			}
			m.configMgr.LogActivity("pull", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Pull failed: %v", err)}
		}
		m.configMgr.LogActivity("pull", proj.Path, proj.Name, "success", "Synced with remote")
		return actionResultMsg{success: true, message: fmt.Sprintf("Pull complete for '%s'", proj.Name)}
	}
}

func (m Model) executePullAutoStashCmd(proj *models.Project) tea.Cmd {
	userLogin, token := m.currentLogin(), m.token
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()

		if err := m.gitService.PullWithAutoStash(ctx, proj.Path, "origin", token, userLogin, nil); err != nil {
			m.configMgr.LogActivity("pull", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Pull (--autostash) failed: %v", err)}
		}
		m.configMgr.LogActivity("pull", proj.Path, proj.Name, "success", "Pulled with --autostash")
		return actionResultMsg{success: true, message: fmt.Sprintf("'%s' yerel değişiklikler korunarak güncellendi!", proj.Name)}
	}
}

func (m Model) fetchLinkReposCmd() tea.Cmd {
	token := m.token
	return func() tea.Msg {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		repos, err := m.githubClient.ListUserRepos(ctx, token)
		return linkReposFoundMsg{repos: repos, err: err}
	}
}

func (m Model) executeLinkRepoCmd(proj *models.Project, remoteURL, preferredBranch string) tea.Cmd {
	userLogin, token := m.currentLogin(), m.token
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		res, err := m.gitService.ConnectExistingRemote(ctx, proj.Path, remoteURL, preferredBranch, token, userLogin)
		if err != nil {
			m.configMgr.LogActivity("link_repo", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("Bağlantı başarısız: %v", err)}
		}

		m.githubClient.ClearCache()
		m.configMgr.LogActivity("link_repo", proj.Path, proj.Name, "success", res.RemoteURL)

		var msg string
		switch {
		case res.RemoteEmpty:
			msg = fmt.Sprintf("'%s' uzak depoya bağlandı (%s boş). İlk push için 'p' basın.", proj.Name, res.Branch)
		case res.DiffCount == 0:
			msg = fmt.Sprintf("'%s' GitHub'a (%s) bağlandı ve tamamen güncel!", proj.Name, res.Branch)
		default:
			msg = fmt.Sprintf("'%s' GitHub'a (%s) bağlandı (%d yerel fark). Göndermek için 'p', GitHub sürümünü çekmek için 'l' basın.", proj.Name, res.Branch, res.DiffCount)
		}
		return actionResultMsg{success: true, message: msg, refreshRemote: true}
	}
}

func (m Model) executeSyncFromRemoteCmd(proj *models.Project) tea.Cmd {
	userLogin, token := m.currentLogin(), m.token
	return func() tea.Msg {
		if proj == nil {
			return actionResultMsg{success: false, message: "No project selected."}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		if (!proj.IsGitRepo || !proj.HasRemote) && proj.GitHubExists != nil && *proj.GitHubExists && strings.TrimSpace(proj.GitHubCloneURL) != "" {
			if _, linkErr := m.gitService.ConnectExistingRemote(ctx, proj.Path, proj.GitHubCloneURL, proj.GitHubDefaultBranch, token, userLogin); linkErr != nil {
				m.configMgr.LogActivity("sync_remote", proj.Path, proj.Name, "failed", linkErr.Error())
				return actionResultMsg{success: false, message: fmt.Sprintf("Uzak depo bağlanamadı: %v", linkErr)}
			}
		}

		res, err := m.gitService.SyncFromRemote(ctx, proj.Path, "origin", proj.GitHubDefaultBranch, token, userLogin)
		if err != nil {
			m.configMgr.LogActivity("sync_remote", proj.Path, proj.Name, "failed", err.Error())
			return actionResultMsg{success: false, message: fmt.Sprintf("GitHub'dan eşitleme başarısız: %v", err)}
		}

		m.configMgr.LogActivity("sync_remote", proj.Path, proj.Name, "success", fmt.Sprintf("Synced to origin/%s (stashed=%v)", res.Branch, res.Stashed))
		if res.Stashed {
			return actionResultMsg{
				success:       true,
				message:       fmt.Sprintf("'%s' GitHub (%s) son sürümüne eşitlendi! Eski yerel farklar git stash içine yedeklendi.", proj.Name, res.Branch),
				refreshRemote: true,
			}
		}
		return actionResultMsg{
			success:       true,
			message:       fmt.Sprintf("'%s' GitHub (%s) son sürümüne eşitlendi!", proj.Name, res.Branch),
			refreshRemote: true,
		}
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

	userBadge := subtleStyle.Render("No GitHub account")
	if m.currentUser != nil {
		userBadge = badgeStyle.Render("@" + m.currentUser.Login)
	}
	portableTag := ""
	if m.configMgr != nil && m.configMgr.IsPortable() {
		portableTag = " " + infoStyle.Render("[PORTABLE]")
	}

	sb.WriteString(fmt.Sprintf("%s %s%s %s\n\n",
		titleStyle.Render("🚀 GITHUB PUSH MANAGER"),
		userBadge,
		portableTag,
		subtleStyle.Render("Dir: "+m.currentDir),
	))

	if m.mode == modeSelectMissingRepos {
		sb.WriteString(m.renderMissingRepoSelector(maxInt(60, m.width-4)) + "\n\n")
	} else if m.mode == modeSelectLinkRepo {
		sb.WriteString(m.renderLinkRepoSelector(maxInt(60, m.width-4)) + "\n\n")
	} else {
		leftWidth, rightWidth := m.paneWidths()
		sb.WriteString(joinHorizontal(m.renderProjectList(leftWidth), "  ", m.renderProjectDetails(rightWidth)) + "\n\n")
	}

	statusBoxWidth := maxInt(56, m.width-2)
	statusInnerWidth := maxInt(48, statusBoxWidth-4)

	switch m.mode {
	case modeInputCommit:
		projName := "Project"
		secretWarn := ""
		if sel := m.getSelectedProject(); sel != nil {
			projName = sel.Name
			if len(sel.SensitiveFilesFound) > 0 {
				secretWarn = "\n" + warnStyle.Render(fmt.Sprintf("⚠ %d sensitive file(s) unignored (%s) — press Esc then 'g' first!",
					len(sel.SensitiveFilesFound), strings.Join(sel.SensitiveFilesFound, ", ")))
			}
		}
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(fmt.Sprintf("📝 Commit & Push: %s%s\n%s", projName, secretWarn, m.textInput.View())) + "\n")
	case modeInputToken:
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(fmt.Sprintf("🔑 GitHub Personal Access Token:\n%s", m.textInput.View())) + "\n")
	case modeInputDir:
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(fmt.Sprintf("📁 Change Directory:\n%s", m.textInput.View())) + "\n")
	case modeInputRemoteURL:
		projName := "Project"
		if sel := m.getSelectedProject(); sel != nil {
			projName = sel.Name
		}
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(fmt.Sprintf("🔗 Connect Remote URL (%s):\n%s", projName, m.textInput.View())) + "\n")
	case modeDirtyPullChoice:
		projName := "Project"
		changesCount := 0
		target := m.dirtyPullProject
		if target == nil {
			target = m.getSelectedProject()
		}
		if target != nil {
			projName = target.Name
			changesCount = target.ChangesCount
		}
		prompt := fmt.Sprintf(
			"⚠ '%s' klasöründe commit'lenmemiş yerel değişiklikler var (%d dosya).\n"+
				"  [1] Stash + Pull (--autostash)   → Yerel düzenlemeleri koruyarak uzak güncellemeleri çek\n"+
				"  [2] GitHub Son Sürümüne Eşitle   → Yerel farkları 'git stash'e yedekle ve GitHub sürümünü indir\n"+
				"  [Esc] İptal",
			projName, changesCount,
		)
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(wrapVisual(prompt, statusInnerWidth)) + "\n")
	case modeConfirmSyncRemote:
		projName := "Project"
		if sel := m.getSelectedProject(); sel != nil {
			projName = sel.Name
		}
		prompt := fmt.Sprintf(
			"⬇ GitHub'dan Eşitle (%s): Yerel farklar 'git stash'e yedeklenecek ve klasör GitHub'daki son sürüme çekilecek.\n  [Enter / y] Onayla   [Esc / n] İptal",
			projName,
		)
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(wrapVisual(prompt, statusInnerWidth)) + "\n")
	case modeSelectMissingRepos:
		statusMsg := m.statusText
		if statusMsg == "" {
			statusMsg = fmt.Sprintf("Selected %d of %d repositories. Press [Enter] to clone selected, or [Esc] to cancel.", m.countSelectedMissing(), len(m.missingRepos))
		}
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(wrapVisual(statusMsg, statusInnerWidth)) + "\n")
	case modeSelectLinkRepo:
		statusMsg := m.statusText
		if statusMsg == "" {
			statusMsg = fmt.Sprintf("%d GitHub deposu listelendi. [Enter] Bağla, [u] Manuel URL, [Esc] İptal.", len(m.linkRepos))
		}
		sb.WriteString(activeBox.Width(statusBoxWidth).Render(wrapVisual(statusMsg, statusInnerWidth)) + "\n")
	default:
		spinnerView := ""
		if m.mode == modeActionBusy || m.isScanning {
			spinnerView = m.spinner.View() + " "
		}
		sb.WriteString(boxBorder.Width(statusBoxWidth).Render(wrapVisual(spinnerView+m.statusText, statusInnerWidth)) + "\n")
	}

	switch m.mode {
	case modeSelectMissingRepos:
		sb.WriteString(subtleStyle.Render("[↑/↓] Nav  [Space] Select  [a] Toggle All  [Enter] Clone Selected  [Esc] Cancel"))
	case modeSelectLinkRepo:
		sb.WriteString(subtleStyle.Render("[↑/↓] Nav  [Enter] Link Repo  [u] Custom URL  [Esc] Cancel"))
	case modeDirtyPullChoice:
		sb.WriteString(subtleStyle.Render("[1] Stash + Pull (--autostash)  [2] Sync to GitHub Latest (stash backup)  [Esc] Cancel"))
	case modeConfirmSyncRemote:
		sb.WriteString(subtleStyle.Render("[Enter / y] Confirm Sync from GitHub  [Esc / n] Cancel"))
	default:
		sb.WriteString(subtleStyle.Render("[↑/↓] Nav  [o] Link  [p] Push  [l] Pull  [L] Sync  [m] Clone  [c] Create  [g] Secrets  [i] Init  [s] Rescan  [d] Dir  [t] Token  [q] Quit"))
	}
	return sb.String()
}

func (m Model) paneWidths() (int, int) {
	if m.width <= 0 {
		return 40, 54
	}
	leftWidth := minInt(44, maxInt(28, m.width*38/100))
	return leftWidth, maxInt(28, m.width-leftWidth-6)
}

func (m Model) renderProjectList(width int) string {
	if len(m.projects) == 0 {
		return boxBorder.Width(width).Render("No projects found in directory.\nPress 'd' to change folder or 's' to scan.")
	}

	maxVisible := m.getProjectVisibleCount()
	scrollOffset := clampScroll(m.selectedIndex, m.projectScrollOffset, maxVisible, len(m.projects))
	end := minInt(len(m.projects), scrollOffset+maxVisible)
	innerWidth := maxInt(18, width-4)
	nameColWidth := maxInt(12, innerWidth-18)

	lines := make([]string, 0, end-scrollOffset+1)
	for i := scrollOffset; i < end; i++ {
		p := m.projects[i]
		symbol, statusCol := projectSymbolAndStyle(p)
		lineText := fmt.Sprintf("%s %s [%s]", symbol, padRight(truncate(p.Name, nameColWidth), nameColWidth), p.TechStack)
		if i == m.selectedIndex {
			lines = append(lines, selectedStyle.Width(innerWidth).Render("▸ "+lineText))
		} else {
			lines = append(lines, normalStyle.Width(innerWidth).Render("  "+statusCol.Render(lineText)))
		}
	}

	if len(m.projects) > maxVisible {
		lines = append(lines, subtleStyle.Render(fmt.Sprintf("  Showing %d-%d of %d", scrollOffset+1, end, len(m.projects))))
	}

	box := boxBorder
	if m.mode == modeNormal {
		box = activeBox
	}
	return box.Width(width).Render(strings.Join(lines, "\n"))
}

func projectSymbolAndStyle(p *models.Project) (string, ansiStyle) {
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
	sb.WriteString(fmt.Sprintf("Tech: %s  |  Status: %s\n", badgeStyle.Render(string(proj.TechStack)), formatStatus(proj.Status)))

	if proj.Error != "" {
		sb.WriteString(warnStyle.Render("Error: "+proj.Error) + "\n")
	}

	branchName := proj.GitBranch
	if branchName == "" {
		branchName = "(none/detached)"
	}
	sb.WriteString(fmt.Sprintf("Branch: %s   Ahead: %d   Behind: %d\n", infoStyle.Render(branchName), proj.AheadCount, proj.BehindCount))

	if proj.RemoteURL != "" {
		sb.WriteString(fmt.Sprintf("Remote: %s\n", subtleStyle.Render(proj.RemoteURL)))
	} else {
		sb.WriteString(warnStyle.Render("No remote connected") + "\n")
	}

	switch {
	case proj.GitHubExists != nil && !*proj.GitHubExists:
		sb.WriteString(warnStyle.Render("GitHub: ❌ REPOSITORY NOT FOUND WITH THIS NAME") + "\n")
		sb.WriteString(infoStyle.Render("  💡 Press 'o' to link an existing GitHub repo, or 'c' to create a new one!") + "\n")
	case proj.GitHubExists != nil && *proj.GitHubExists:
		verifiedText := "GitHub: ✔ Repository verified on GitHub"
		if proj.IsRemoteEmpty {
			verifiedText += " (empty remote)"
		}
		sb.WriteString(successStyle.Render(verifiedText) + "\n")
		if !proj.IsGitRepo || !proj.HasRemote {
			sb.WriteString(infoStyle.Render("  💡 Press 'o' to link repo, 'p' to link & push, or 'L' to sync from GitHub!") + "\n")
		}
	case proj.GitHubMatchStatus == models.MatchDifferentRemote && proj.HasRemote:
		sb.WriteString(subtleStyle.Render("Remote: Non-GitHub or external owner remote") + "\n")
	case proj.HasRemote:
		sb.WriteString(subtleStyle.Render("GitHub: ❓ Status unverified (Press 's' to refresh check)") + "\n")
	default:
		sb.WriteString(infoStyle.Render("  💡 Press 'o' to link to an existing GitHub repo, or 'c' to create new!") + "\n")
	}

	if len(proj.SensitiveFilesFound) > 0 {
		sb.WriteString("\n" + warnStyle.Render(fmt.Sprintf("🛡 SECRET LEAK ALERT: %d sensitive file(s) unignored!", len(proj.SensitiveFilesFound))) + "\n")
		for _, sf := range proj.SensitiveFilesFound {
			sb.WriteString(dangerTextStyle.Render("  ! "+sf) + "\n")
		}
		sb.WriteString(subtleStyle.Render("Press 'g' to safely append these files to .gitignore.") + "\n")
	}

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
	dir, token := m.currentDir, m.token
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
	if maxVisible := m.height - 15; maxVisible >= 5 {
		return maxVisible
	}
	return 8
}

func (m *Model) ensureProjectVisible() {
	m.projectScrollOffset = clampScroll(m.selectedIndex, m.projectScrollOffset, m.getProjectVisibleCount(), len(m.projects))
}

func (m *Model) ensureMissingVisible() {
	m.missingScrollOffset = clampScroll(m.missingCursorIndex, m.missingScrollOffset, m.getMissingVisibleCount(), len(m.missingRepos))
}

func (m *Model) ensureLinkVisible() {
	m.linkScrollOffset = clampScroll(m.linkCursorIndex, m.linkScrollOffset, m.getMissingVisibleCount(), len(m.linkRepos))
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
	if maxOffset := maxInt(0, total-maxVisible); offset > maxOffset {
		offset = maxOffset
	}
	return maxInt(0, offset)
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
	if w := visualWidth(s); w < width {
		return s + strings.Repeat(" ", width-w)
	}
	return s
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
		start := maxInt(0, len(m.syncLogs)-14)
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
	sb.WriteString(fmt.Sprintf("Target: %s  |  Missing Repos: %d  |  Selected: %d\n",
		subtleStyle.Render(m.currentDir), len(m.missingRepos), m.countSelectedMissing()))
	sb.WriteString(subtleStyle.Render("Select repositories to clone. Use [Space] to toggle, [a] to select all, [Enter] to clone.") + "\n\n")

	if len(m.missingRepos) == 0 {
		sb.WriteString(subtleStyle.Render("No missing repositories to display.") + "\n")
		return activeBox.Width(width).Render(sb.String())
	}

	maxVisible := m.getMissingVisibleCount()
	scrollOffset := clampScroll(m.missingCursorIndex, m.missingScrollOffset, maxVisible, len(m.missingRepos))
	end := minInt(len(m.missingRepos), scrollOffset+maxVisible)
	urlMaxLen := maxInt(15, width-48)
	rowWidth := maxInt(20, width-4)

	for i := scrollOffset; i < end; i++ {
		r := m.missingRepos[i]

		checkSymbol, checkCol := "[ ]", subtleStyle
		if m.selectedMissing[i] {
			checkSymbol, checkCol = "[✔]", successStyle
		}
		visibility, visCol := padRight("Public", 7), subtleStyle
		if r.Private {
			visibility, visCol = padRight("Private", 7), dangerTextStyle
		}

		isCursor := i == m.missingCursorIndex
		cursor := "  "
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
		if isCursor {
			sb.WriteString(selectedStyle.Width(rowWidth).Render(line) + "\n")
		} else {
			sb.WriteString(normalStyle.Width(rowWidth).Render(line) + "\n")
		}
	}

	if len(m.missingRepos) > maxVisible {
		sb.WriteString(subtleStyle.Render(fmt.Sprintf("  --- Showing %d-%d of %d repositories (use [↑/↓] or [j/k] to scroll) ---",
			scrollOffset+1, end, len(m.missingRepos))) + "\n")
	}
	return activeBox.Width(width).Render(sb.String())
}

func normalizeRepoMatchKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func repoMatchScore(repo models.RemoteRepo, proj *models.Project) int {
	if proj == nil {
		return 0
	}
	rName := strings.ToLower(strings.TrimSpace(repo.Name))
	pName := strings.ToLower(strings.TrimSpace(proj.Name))
	pRepo := strings.ToLower(strings.TrimSpace(proj.GitHubRepo))

	if rName == pName || (pRepo != "" && rName == pRepo) {
		return 3
	}
	rNorm := normalizeRepoMatchKey(rName)
	pNorm := normalizeRepoMatchKey(pName)
	if rNorm != "" && rNorm == pNorm {
		return 2
	}
	if rNorm != "" && pNorm != "" && (strings.Contains(rNorm, pNorm) || strings.Contains(pNorm, rNorm)) {
		return 1
	}
	return 0
}

func sortReposForProject(repos []models.RemoteRepo, proj *models.Project) []models.RemoteRepo {
	out := append([]models.RemoteRepo(nil), repos...)
	sort.SliceStable(out, func(i, j int) bool {
		si := repoMatchScore(out[i], proj)
		sj := repoMatchScore(out[j], proj)
		if si != sj {
			return si > sj
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

func (m Model) renderLinkRepoSelector(width int) string {
	var sb strings.Builder
	projName := "Project"
	proj := m.getSelectedProject()
	if proj != nil {
		projName = proj.Name
	}

	sb.WriteString(titleStyle.Render(fmt.Sprintf("🔗 LINK '%s' TO EXISTING GITHUB REPOSITORY", projName)) + "\n")
	sb.WriteString(subtleStyle.Render("Yerel dosyalarınız korunur. Depoyu seçip [Enter] basın veya özel URL için [u] tuşuna basın.") + "\n\n")

	if len(m.linkRepos) == 0 {
		sb.WriteString(subtleStyle.Render("Gösterilecek GitHub deposu bulunamadı.") + "\n")
		return activeBox.Width(width).Render(sb.String())
	}

	maxVisible := m.getMissingVisibleCount()
	scrollOffset := clampScroll(m.linkCursorIndex, m.linkScrollOffset, maxVisible, len(m.linkRepos))
	end := minInt(len(m.linkRepos), scrollOffset+maxVisible)
	urlMaxLen := maxInt(15, width-52)
	rowWidth := maxInt(20, width-4)

	for i := scrollOffset; i < end; i++ {
		r := m.linkRepos[i]

		visibility, visCol := padRight("Public", 7), subtleStyle
		if r.Private {
			visibility, visCol = padRight("Private", 7), dangerTextStyle
		}

		matchTag := ""
		if repoMatchScore(r, proj) >= 2 {
			matchTag = successStyle.Render("[MATCH] ")
		}

		isCursor := i == m.linkCursorIndex
		cursor := "  "
		if isCursor {
			cursor = "▸ "
		}

		line := fmt.Sprintf("%s%s%s [%s] %s",
			cursor,
			matchTag,
			padRight(truncate(r.Name, 22), 22),
			visCol.Render(visibility),
			subtleStyle.Render(truncate(r.CloneURL, urlMaxLen)),
		)
		if isCursor {
			sb.WriteString(selectedStyle.Width(rowWidth).Render(line) + "\n")
		} else {
			sb.WriteString(normalStyle.Width(rowWidth).Render(line) + "\n")
		}
	}

	if len(m.linkRepos) > maxVisible {
		sb.WriteString(subtleStyle.Render(fmt.Sprintf("  --- Showing %d-%d of %d repositories (use [↑/↓] or [j/k] to scroll) ---",
			scrollOffset+1, end, len(m.linkRepos))) + "\n")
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
		send(cloneStreamMsg{status: "info", message: "No repositories selected to clone.", done: true, summary: "No repositories cloned (0 selected)"})
		return
	}

	if !send(cloneStreamMsg{status: "info", message: fmt.Sprintf("Found %d repositories to clone. Starting concurrent clone workers...", len(repos))}) {
		return
	}
	for _, r := range repos {
		if !send(cloneStreamMsg{status: "info", message: fmt.Sprintf("Queued: %s (%s)", r.Name, r.CloneURL)}) {
			return
		}
	}

	results := m.scanner.CloneMissingRepos(ctx, m.currentDir, repos, m.token, m.currentLogin(), 3, func(repoName, status, message string, pct int, err error) {
		send(cloneStreamMsg{repoName: repoName, status: status, message: message, err: err})
	})

	succeeded, failed := 0, 0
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
	send(cloneStreamMsg{status: "info", message: summary, done: true, summary: summary})
}
