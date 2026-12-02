package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/samet/github-push-manager/pkg/config"
	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/github"
	"github.com/samet/github-push-manager/pkg/models"
	"github.com/samet/github-push-manager/pkg/platform"
	"github.com/samet/github-push-manager/pkg/scanner"
	"github.com/samet/github-push-manager/pkg/ui"
)

const Version = "2.1.0"

func resolveTargetDir(dirFlag, lastScanned string) (string, error) {
	raw := strings.TrimSpace(dirFlag)
	if raw == "" {
		raw = strings.TrimSpace(lastScanned)
	}
	if raw == "" {
		raw = "."
	}
	expanded, err := platform.ExpandPath(raw)
	if err != nil {
		return "", fmt.Errorf("dizin yolu çözümlenemedi: %w", err)
	}
	if platform.IsForeignAbsolutePath(expanded) {
		return filepath.Clean(expanded), nil
	}
	absDir, err := filepath.Abs(expanded)
	if err != nil {
		return "", fmt.Errorf("dizin yolu çözümlenemedi: %w", err)
	}
	return filepath.Clean(absDir), nil
}

func main() {
	dirFlag := flag.String("dir", "", "Base directory to scan projects")
	scanOnly := flag.Bool("scan", false, "Scan projects and print report to console")
	pushDir := flag.String("push", "", "Path of the project to stage, commit, and push headlessly")
	commitMsg := flag.String("m", "Update project files", "Commit message for headless push")
	cloneMissing := flag.Bool("clone-missing", false, "Fetch and clone all missing remote repositories into the target directory")
	noTerminal := flag.Bool("no-terminal", false, "Disable automatic terminal emulator launch when double-clicked on Linux")
	inTerminal := flag.Bool("in-terminal", false, "Internal flag set when re-launched inside a terminal emulator")
	showVersion := flag.Bool("version", false, "Print version")
	flag.Parse()

	if *inTerminal {
		platform.SetLaunchedByDoubleClick(true)
	}

	if *showVersion {
		fmt.Printf("GitHub Push Manager v%s (Go Single-Binary - %s/%s)\n", Version, runtime.GOOS, runtime.GOARCH)
		return
	}

	modeCount := 0
	if *scanOnly {
		modeCount++
	}
	if strings.TrimSpace(*pushDir) != "" {
		modeCount++
	}
	if *cloneMissing {
		modeCount++
	}
	if modeCount > 1 {
		fmt.Fprintln(os.Stderr, "Hata: --scan, --push ve --clone-missing bayrakları aynı anda kullanılamaz.")
		os.Exit(1)
	}

	isHeadlessCLI := modeCount > 0

	// When launched in interactive TUI mode via double-click on Linux (no TTY),
	// automatically open the user's preferred terminal emulator and re-launch inside it.
	if !isHeadlessCLI && !*noTerminal {
		relaunched, termErr := platform.EnsureTerminalForTUI(os.Args[1:])
		if relaunched {
			return
		}
		if termErr != nil {
			if errors.Is(termErr, platform.ErrNoTerminal) {
				fmt.Fprintf(os.Stderr, "Hata: %v\n", termErr)
				os.Exit(1)
			}
			fmt.Fprintf(os.Stderr, "Uyarı: %v\n", termErr)
		}
	}

	cfgMgr, err := config.NewManager()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Yapılandırma başlatılamadı: %v\n", err)
		if !isHeadlessCLI {
			platform.PauseIfDoubleClicked()
		}
		os.Exit(1)
	}

	settings := cfgMgr.GetSettings()
	gitService := git.NewService(settings.GitPath)
	githubClient := github.NewClient()
	defer githubClient.Close()

	var exitCode int
	switch {
	case *scanOnly:
		exitCode = runScan(gitService, githubClient, settings, *dirFlag)
	case strings.TrimSpace(*pushDir) != "":
		exitCode = runPush(gitService, cfgMgr, settings, *pushDir, *commitMsg)
	case *cloneMissing:
		exitCode = runCloneMissing(gitService, githubClient, cfgMgr, settings, *dirFlag)
	default:
		exitCode = runTUI(gitService, githubClient, cfgMgr, *dirFlag)
	}

	if exitCode != 0 {
		if !isHeadlessCLI {
			platform.PauseIfDoubleClicked()
		}
		os.Exit(exitCode)
	}
}

func runScan(gitService *git.Service, githubClient *github.Client, settings models.AppSettings, dirFlag string) int {
	if _, err := gitService.ValidateGitBinary(); err != nil {
		fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
		return 1
	}

	targetDir, err := resolveTargetDir(dirFlag, settings.LastScannedDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
		return 1
	}

	fmt.Printf("Scanning: %s\n", targetDir)
	sc := scanner.NewScanner(gitService, githubClient)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	var currentUser *models.GitHubUser
	if settings.GitHubToken != "" {
		u, verifyErr := githubClient.VerifyToken(ctx, settings.GitHubToken)
		if verifyErr != nil {
			fmt.Fprintf(os.Stderr, "Uyarı: GitHub token doğrulanamadı: %v\n", verifyErr)
		} else if u != nil {
			currentUser = u
			fmt.Printf("Authenticated as @%s\n", u.Login)
		}
	}

	projects, err := sc.ScanDirectory(ctx, targetDir, currentUser, settings.GitHubToken, true)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Tarama başarısız: %v\n", err)
		return 1
	}

	fmt.Printf("\nFound %d projects:\n", len(projects))
	fmt.Println("--------------------------------------------------------------------------------")
	for _, p := range projects {
		fmt.Printf("%-24s [%-8s] Status: %-12s Changes: %-3d Ahead: %-2d Behind: %-2d\n",
			p.Name, p.TechStack, p.Status, p.ChangesCount, p.AheadCount, p.BehindCount)
		if p.Error != "" {
			fmt.Printf("  ✖ ERROR: %s\n", p.Error)
		}
		if !p.HasRemote && p.GitHubExists != nil && *p.GitHubExists && p.GitHubHTMLURL != "" {
			fmt.Printf("  ℹ GITHUB REPO EXISTS (%s) — yerel klasör bağlı değil (TUI'de 'o' ile bağlayın)\n", p.GitHubHTMLURL)
		}
		if len(p.SensitiveFilesFound) > 0 {
			fmt.Printf("  ⚠ SENSITIVE FILES FOUND: %v\n", p.SensitiveFilesFound)
		}
		if len(p.OversizedFiles) > 0 {
			fmt.Printf("  ⚠ OVERSIZED FILES (>100MB): %v\n", p.OversizedFiles)
		}
	}
	fmt.Println("--------------------------------------------------------------------------------")
	return 0
}

func runPush(gitService *git.Service, cfgMgr *config.Manager, settings models.AppSettings, pushDir, commitMsg string) int {
	if _, err := gitService.ValidateGitBinary(); err != nil {
		fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
		return 1
	}

	expandedPush, err := platform.ExpandPath(pushDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Proje yolu çözümlenemedi: %v\n", err)
		return 1
	}
	targetDir, err := filepath.Abs(expandedPush)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Proje yolu çözümlenemedi: %v\n", err)
		return 1
	}
	fmt.Printf("Pushing project at: %s\n", targetDir)

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	fmt.Printf("Staging, committing ('%s') & pushing to remote...\n", commitMsg)
	lastMsg, lastPct := "", -1
	err = gitService.StageCommitAndPush(ctx, targetDir, "origin", commitMsg, settings.GitHubToken, "", func(msg string, pct int) {
		if msg == lastMsg && pct == lastPct {
			return
		}
		lastMsg, lastPct = msg, pct
		fmt.Printf("  [%3d%%] %s\n", pct, msg)
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "Push başarısız: %v\n", err)
		cfgMgr.LogActivity("push", targetDir, filepath.Base(targetDir), "failed", err.Error())
		return 1
	}

	cfgMgr.LogActivity("push", targetDir, filepath.Base(targetDir), "success", commitMsg)
	fmt.Println("✔ Push completed successfully!")
	return 0
}

func runCloneMissing(
	gitService *git.Service,
	githubClient *github.Client,
	cfgMgr *config.Manager,
	settings models.AppSettings,
	dirFlag string,
) int {
	if _, err := gitService.ValidateGitBinary(); err != nil {
		fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
		return 1
	}

	targetDir, err := resolveTargetDir(dirFlag, settings.LastScannedDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
		return 1
	}

	if strings.TrimSpace(settings.GitHubToken) == "" {
		fmt.Fprintln(os.Stderr, "Hata: Eksik depoları klonlamak için GitHub Personal Access Token gereklidir.")
		return 1
	}

	fmt.Printf("Fetching remote repositories for target directory: %s\n", targetDir)
	sc := scanner.NewScanner(gitService, githubClient)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()

	currentUser, err := githubClient.VerifyToken(ctx, settings.GitHubToken)
	if err != nil {
		fmt.Fprintf(os.Stderr, "GitHub token doğrulanamadı: %v\n", err)
		return 1
	}
	fmt.Printf("Authenticated as @%s\n", currentUser.Login)

	missing, err := sc.FindMissingRepos(ctx, targetDir, settings.GitHubToken)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
		return 1
	}

	if len(missing) == 0 {
		fmt.Println("✔ No missing repositories found. All remote repositories exist locally!")
		return 0
	}

	fmt.Printf("Found %d missing repositories on GitHub:\n", len(missing))
	for _, r := range missing {
		fmt.Printf("  - %s (%s)\n", r.Name, r.CloneURL)
	}
	fmt.Println("\nStarting concurrent cloning (3 workers)...")

	results := sc.CloneMissingRepos(ctx, targetDir, missing, settings.GitHubToken, currentUser.Login, 3, func(repoName, status, message string, pct int, err error) {
		switch status {
		case "started":
			fmt.Printf("  ▸ %s\n", message)
		case "success":
			fmt.Printf("  ✔ %s\n", message)
		case "error":
			fmt.Printf("  ✖ %s\n", message)
		}
	})

	succeeded, failed := 0, 0
	for _, res := range results {
		if res.Success {
			succeeded++
			cfgMgr.LogActivity("clone", res.Path, res.RepoName, "success", "Cloned via CLI Two-Way Sync")
		} else {
			failed++
			errMsg := "unknown error"
			if res.Error != nil {
				errMsg = res.Error.Error()
			}
			cfgMgr.LogActivity("clone", res.Path, res.RepoName, "failed", errMsg)
		}
	}

	fmt.Println("--------------------------------------------------------------------------------")
	fmt.Printf("Cloning complete: %d succeeded, %d failed out of %d total.\n", succeeded, failed, len(missing))
	if failed > 0 {
		return 1
	}
	return 0
}

func runTUI(gitService *git.Service, githubClient *github.Client, cfgMgr *config.Manager, dirFlag string) int {
	model := ui.NewModel(gitService, githubClient, cfgMgr, dirFlag)
	p := tea.NewProgram(model, tea.WithAltScreen())

	if _, err := p.Run(); err != nil {
		fmt.Fprintf(os.Stderr, "TUI çalıştırılırken hata oluştu: %v\n", err)
		return 1
	}
	return 0
}
