package git

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/samet/github-push-manager/pkg/models"
)

func TestSanitizeOutput(t *testing.T) {
	svc := NewService("")

	tests := []struct {
		input    string
		expected string
	}{
		{
			input:    "fatal: remote error: https://ghp_1234567890abcdef@github.com/repo",
			expected: "fatal: remote error: https://***@github.com/repo",
		},
		{
			input:    "Using token github_pat_11AAAAAAA_testtoken123456 in session",
			expected: "Using token gith*** in session",
		},
		{
			input:    "Clean output without secrets",
			expected: "Clean output without secrets",
		},
	}

	for _, tc := range tests {
		got := svc.SanitizeOutput(tc.input)
		if got != tc.expected {
			t.Errorf("SanitizeOutput(%q) = %q; want %q", tc.input, got, tc.expected)
		}
	}
}

func TestIsSensitivePath(t *testing.T) {
	svc := NewService("")

	sensitive := []string{
		".env",
		".env.local",
		".env.production",
		"credentials.json",
		"secrets.json",
		"id_rsa",
		"server.key",
		"cert.pem",
		".npmrc",
	}

	for _, f := range sensitive {
		if !svc.IsSensitivePath(f) {
			t.Errorf("expected %q to be sensitive", f)
		}
	}

	nonSensitive := []string{
		"main.go",
		"package.json",
		"README.md",
		".env.example",
		"env.go",
	}

	for _, f := range nonSensitive {
		if svc.IsSensitivePath(f) {
			t.Errorf("expected %q to be non-sensitive", f)
		}
	}
}

func TestSanitizeRepoName(t *testing.T) {
	svc := NewService("")

	tests := []struct {
		input    string
		expected string
	}{
		{"My Great Project", "My-Great-Project"},
		{"proj---name", "proj-name"},
		{"...special!@#$%chars...", "specialchars"},
		{"", "project"},
	}

	for _, tc := range tests {
		got := svc.SanitizeRepoName(tc.input)
		if got != tc.expected {
			t.Errorf("SanitizeRepoName(%q) = %q; want %q", tc.input, got, tc.expected)
		}
	}
}

func TestDetectTechStack(t *testing.T) {
	svc := NewService("")
	tmp := t.TempDir()

	_ = os.WriteFile(filepath.Join(tmp, "go.mod"), []byte("module test"), 0644)
	stack := svc.DetectTechStack(tmp)
	if stack != models.StackGo {
		t.Errorf("expected StackGo, got %v", stack)
	}
}

func TestBuildAuthCloneURL(t *testing.T) {
	svc := NewService("")

	raw := "https://github.com/samet/my-repo.git"
	token := "ghp_1234567890abcdef"
	authURL := svc.BuildAuthCloneURL(raw, token, "samet")

	expected := "https://samet:ghp_1234567890abcdef@github.com/samet/my-repo.git"
	if authURL != expected {
		t.Errorf("BuildAuthCloneURL = %q; want %q", authURL, expected)
	}

	clean := svc.SanitizeCloneURL(authURL)
	if clean != raw {
		t.Errorf("SanitizeCloneURL = %q; want %q", clean, raw)
	}

	// Sanitizing output must scrub the embedded token
	scrubbed := svc.SanitizeOutput(authURL)
	if scrubbed != "https://***@github.com/samet/my-repo.git" {
		t.Errorf("SanitizeOutput = %q; want https://***@github.com/samet/my-repo.git", scrubbed)
	}
}
