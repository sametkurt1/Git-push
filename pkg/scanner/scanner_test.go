package scanner

import (
	"testing"
)

func TestParseRemoteURL(t *testing.T) {
	tests := []struct {
		url       string
		wantOwner string
		wantRepo  string
	}{
		{
			url:       "https://github.com/torvalds/linux.git",
			wantOwner: "torvalds",
			wantRepo:  "linux",
		},
		{
			url:       "https://github.com/charmbracelet/bubbletea",
			wantOwner: "charmbracelet",
			wantRepo:  "bubbletea",
		},
		{
			url:       "git@github.com:samet/git-push.git",
			wantOwner: "samet",
			wantRepo:  "git-push",
		},
		{
			url:       "",
			wantOwner: "",
			wantRepo:  "",
		},
	}

	for _, tc := range tests {
		owner, repo := parseRemoteURL(tc.url)
		if owner != tc.wantOwner || repo != tc.wantRepo {
			t.Errorf("parseRemoteURL(%q) = (%q, %q); want (%q, %q)",
				tc.url, owner, repo, tc.wantOwner, tc.wantRepo)
		}
	}
}
