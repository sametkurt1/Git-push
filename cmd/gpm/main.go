package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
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

func main() {
	dirFlag := flag.String("dir", "", "Base directory to scan projects")
	scanOnly := flag.Bool("scan", false, "Scan projects and print report to console")
	pushDir := flag.String("push", "", "Path of the project to stage, commit, and push headlessly")
	commitMsg := flag.String("m", "Update project files", "Commit message for headless push")
	showVersion := flag.Bool("version", false, "Print version")
	flag.Parse()

	if *showVersion {
		fmt.Printf("GitHub Push Manager v%s (Go Single-Binary)\n", Version)
		return
	}

	// 1. Initialize configuration manager
	cfgMgr, err := config.NewManager()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error initializing config: %v\n", err)
		os.Exit(1)
	}

	settings := cfgMgr.GetSettings()

	// 2. Initialize Git Service
	gitService := git.NewService(settings.GitPath)

	// 3. Initialize GitHub Client
	githubClient := github.NewClient()

	// Handle headless scan CLI mode
	if *scanOnly {
		targetDir := *dirFlag
		if targetDir == "" {
			targetDir = settings.LastScannedDir
		}
		if targetDir == "" {
			targetDir, _ = filepath.Abs(".")
		}

		fmt.Printf("Scanning: %s\n", targetDir)
		sc := scanner.NewScanner(gitService, githubClient)
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()

		var currentUser *models.GitHubUser
		if settings.GitHubToken != "" {
			u, _ := githubClient.VerifyToken(ctx, settings.GitHubToken)
			if u != nil {
				currentUser = u
				fmt.Printf("Authenticated as @%s\n", u.Login)
			}
		}

		projects, err := sc.ScanDirectory(ctx, targetDir, currentUser, settings.GitHubToken, true)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Scan failed: %v\n", err)
			os.Exit(1)
		}

		fmt.Printf("\nFound %d projects:\n", len(projects))
		fmt.Println("--------------------------------------------------------------------------------")
		for _, p := range projects {
			fmt.Printf("%-24s [%-8s] Status: %-12s Changes: %-3d Ahead: %-2d Behind: %-2d\n",
				p.Name, p.TechStack, p.Status, p.ChangesCount, p.AheadCount, p.BehindCount)
			if len(p.SensitiveFilesFound) > 0 {
				fmt.Printf("  ⚠ SENSITIVE FILES FOUND: %v\n", p.SensitiveFilesFound)
			}
		}
		fmt.Println("--------------------------------------------------------------------------------")
		return
	}

	// Handle headless push CLI mode
	if *pushDir != "" {
		targetDir, _ := filepath.Abs(*pushDir)
		fmt.Printf("Pushing project at: %s\n", targetDir)

		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		// Stage & Commit
		fmt.Println("Staging changes...")
		_ = gitService.Add(ctx, targetDir, "-A")
		fmt.Printf("Committing: '%s'...\n", *commitMsg)
		_ = gitService.Commit(ctx, targetDir, *commitMsg)

		// Push
		fmt.Println("Pushing to remote...")
		err := gitService.Push(ctx, targetDir, "origin", settings.GitHubToken, "", func(msg string, pct int) {
			fmt.Printf("  [%3d%%] %s\n", pct, msg)
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "Push failed: %v\n", err)
			cfgMgr.LogActivity("push", targetDir, filepath.Base(targetDir), "failed", err.Error())
			os.Exit(1)
		}

		cfgMgr.LogActivity("push", targetDir, filepath.Base(targetDir), "success", *commitMsg)
		fmt.Println("✔ Push completed successfully!")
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
		fmt.Fprintf(os.Stderr, "Error running TUI: %v\n", err)
		os.Exit(1)
	}
}
