package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/samet/github-push-manager/pkg/config"
	"github.com/samet/github-push-manager/pkg/git"
	"github.com/samet/github-push-manager/pkg/github"
	"github.com/samet/github-push-manager/pkg/models"
	"github.com/samet/github-push-manager/pkg/scanner"
	"github.com/samet/github-push-manager/pkg/ui"
)

const Version = "2.0.0"

func resolveTargetDir(dirFlag, lastScanned string) (string, error) {
	targetDir := strings.TrimSpace(dirFlag)
	if targetDir == "" {
		targetDir = strings.TrimSpace(lastScanned)
	}
	if targetDir == "" {
		absDir, err := filepath.Abs(".")
		if err != nil {
			return "", fmt.Errorf("çalışma dizini çözümlenemedi: %w", err)
		}
		targetDir = absDir
	}
	return filepath.Clean(targetDir), nil
}

func main() {
	dirFlag := flag.String("dir", "", "Base directory to scan projects")
	scanOnly := flag.Bool("scan", false, "Scan projects and print report to console")
	pushDir := flag.String("push", "", "Path of the project to stage, commit, and push headlessly")
	commitMsg := flag.String("m", "Update project files", "Commit message for headless push")
	cloneMissing := flag.Bool("clone-missing", false, "Fetch and clone all missing remote repositories into the target directory")
	showVersion := flag.Bool("version", false, "Print version")
	flag.Parse()

	if *showVersion {
		fmt.Printf("GitHub Push Manager v%s (Go Single-Binary)\n", Version)
		return
	}

	// 1. Initialize configuration manager
	cfgMgr, err := config.NewManager()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Yapılandırma başlatılamadı: %v\n", err)
		os.Exit(1)
	}

	settings := cfgMgr.GetSettings()

	// 2. Initialize Git Service
	gitService := git.NewService(settings.GitPath)

	// 3. Initialize GitHub Client
	githubClient := github.NewClient()

	// Handle headless scan CLI mode
	if *scanOnly {
		if _, err := gitService.ValidateGitBinary(); err != nil {
			fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
			os.Exit(1)
		}

		targetDir, err := resolveTargetDir(*dirFlag, settings.LastScannedDir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
			os.Exit(1)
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
			os.Exit(1)
		}

		fmt.Printf("\nFound %d projects:\n", len(projects))
		fmt.Println("--------------------------------------------------------------------------------")
		for _, p := range projects {
			fmt.Printf("%-24s [%-8s] Status: %-12s Changes: %-3d Ahead: %-2d Behind: %-2d\n",
				p.Name, p.TechStack, p.Status, p.ChangesCount, p.AheadCount, p.BehindCount)
			if p.Error != "" {
				fmt.Printf("  ✖ ERROR: %s\n", p.Error)
			}
			if len(p.SensitiveFilesFound) > 0 {
				fmt.Printf("  ⚠ SENSITIVE FILES FOUND: %v\n", p.SensitiveFilesFound)
			}
			if len(p.OversizedFiles) > 0 {
				fmt.Printf("  ⚠ OVERSIZED FILES (>100MB): %v\n", p.OversizedFiles)
			}
		}
		fmt.Println("--------------------------------------------------------------------------------")
		return
	}

	// Handle headless push CLI mode
	if *pushDir != "" {
		if _, err := gitService.ValidateGitBinary(); err != nil {
			fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
			os.Exit(1)
		}

		targetDir, err := filepath.Abs(*pushDir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Proje yolu çözümlenemedi: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Pushing project at: %s\n", targetDir)

		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		fmt.Printf("Staging, committing ('%s') & pushing to remote...\n", *commitMsg)
		err = gitService.StageCommitAndPush(ctx, targetDir, "origin", *commitMsg, settings.GitHubToken, "", func(msg string, pct int) {
			fmt.Printf("  [%3d%%] %s\n", pct, msg)
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "Push başarısız: %v\n", err)
			cfgMgr.LogActivity("push", targetDir, filepath.Base(targetDir), "failed", err.Error())
			os.Exit(1)
		}

		cfgMgr.LogActivity("push", targetDir, filepath.Base(targetDir), "success", *commitMsg)
		fmt.Println("✔ Push completed successfully!")
		return
	}

	// Handle headless clone-missing CLI mode
	if *cloneMissing {
		if _, err := gitService.ValidateGitBinary(); err != nil {
			fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
			os.Exit(1)
		}

		targetDir, err := resolveTargetDir(*dirFlag, settings.LastScannedDir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
			os.Exit(1)
		}

		if strings.TrimSpace(settings.GitHubToken) == "" {
			fmt.Fprintln(os.Stderr, "Hata: Eksik depoları klonlamak için GitHub Personal Access Token gereklidir.")
			os.Exit(1)
		}

		fmt.Printf("Fetching remote repositories for target directory: %s\n", targetDir)
		sc := scanner.NewScanner(gitService, githubClient)
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
		defer cancel()

		currentUser, err := githubClient.VerifyToken(ctx, settings.GitHubToken)
		if err != nil {
			fmt.Fprintf(os.Stderr, "GitHub token doğrulanamadı: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Authenticated as @%s\n", currentUser.Login)

		missing, err := sc.FindMissingRepos(ctx, targetDir, settings.GitHubToken)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Hata: %v\n", err)
			os.Exit(1)
		}

		if len(missing) == 0 {
			fmt.Println("✔ No missing repositories found. All remote repositories exist locally!")
			return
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

		succeeded := 0
		failed := 0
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
			os.Exit(1)
		}
		return
	}

	// 4. Default: Run interactive TUI (Bubble Tea)
	initialDir := *dirFlag
	if initialDir == "" {
		initialDir = settings.LastScannedDir
	}

	model := ui.NewModel(gitService, githubClient, cfgMgr, initialDir)
	p := tea.NewProgram(model, tea.WithAltScreen())

	if _, err := p.Run(); err != nil {
		fmt.Fprintf(os.Stderr, "TUI çalıştırılırken hata oluştu: %v\n", err)
		os.Exit(1)
	}
}
