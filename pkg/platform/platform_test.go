package platform

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExpandPath(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatalf("UserHomeDir failed: %v", err)
	}

	gotHome, err := ExpandPath("~")
	if err != nil || gotHome != filepath.Clean(home) {
		t.Fatalf("ExpandPath(~) = (%q, %v); want %q", gotHome, err, filepath.Clean(home))
	}

	gotSub, err := ExpandPath("~/Belgeler/Projeler")
	wantSub := filepath.Join(home, "Belgeler", "Projeler")
	if err != nil || gotSub != wantSub {
		t.Fatalf("ExpandPath(~/Belgeler/Projeler) = (%q, %v); want %q", gotSub, err, wantSub)
	}

	gotBackslashSub, err := ExpandPath(`~\Desktop\Projects`)
	wantBackslashSub := filepath.Join(home, "Desktop", "Projects")
	if err != nil || gotBackslashSub != wantBackslashSub {
		t.Fatalf("ExpandPath(~\\Desktop\\Projects) = (%q, %v); want %q", gotBackslashSub, err, wantBackslashSub)
	}

	gotQuoted, err := ExpandPath(`  "~/Projeler"  `)
	wantQuoted := filepath.Join(home, "Projeler")
	if err != nil || gotQuoted != wantQuoted {
		t.Fatalf("ExpandPath(quoted) = (%q, %v); want %q", gotQuoted, err, wantQuoted)
	}

	gotSingleQuoted, err := ExpandPath(`'/tmp/my project'`)
	if err != nil || gotSingleQuoted != filepath.Clean("/tmp/my project") {
		t.Fatalf("ExpandPath(single quoted) = (%q, %v); want %q", gotSingleQuoted, err, filepath.Clean("/tmp/my project"))
	}

	gotFileURI, err := ExpandPath("file:///home/samet/Belgeler/Proje%201")
	if err != nil || gotFileURI != filepath.FromSlash("/home/samet/Belgeler/Proje 1") {
		t.Fatalf("ExpandPath(file://) = (%q, %v); want %q", gotFileURI, err, filepath.FromSlash("/home/samet/Belgeler/Proje 1"))
	}
}

func TestIsForeignAbsolutePathForOS(t *testing.T) {
	tests := []struct {
		path string
		goos string
		want bool
	}{
		{`C:\Users\Samet\Projeler`, "linux", true},
		{`D:/Work/Repo`, "linux", true},
		{`\\fileserver\share\repo`, "linux", true},
		{`/home/samet/Projeler`, "linux", false},
		{`./relative/path`, "linux", false},
		{`/home/samet/Projeler`, "windows", true},
		{`/usr/bin/git`, "windows", true},
		{`C:\Users\Samet\Projeler`, "windows", false},
		{`//server/share`, "windows", false},
	}

	for _, tc := range tests {
		got := isForeignAbsolutePathForOS(tc.path, tc.goos)
		if got != tc.want {
			t.Errorf("isForeignAbsolutePathForOS(%q, %q) = %v; want %v", tc.path, tc.goos, got, tc.want)
		}
	}
}

func TestIsSystemOrRootDirForOS(t *testing.T) {
	if !isSystemOrRootDirForOS("/", "linux") {
		t.Error("expected / to be system dir on linux")
	}
	if !isSystemOrRootDirForOS("/usr/bin", "linux") {
		t.Error("expected /usr/bin to be system dir on linux")
	}
	if isSystemOrRootDirForOS("/home/samet/Projeler", "linux") {
		t.Error("expected user project dir not to be system dir on linux")
	}
	if !isSystemOrRootDirForOS(`C:\`, "windows") {
		t.Error("expected C:\\ to be system dir on windows")
	}
	if !isSystemOrRootDirForOS(`C:\Windows\System32`, "windows") {
		t.Error("expected System32 to be system dir on windows")
	}
	if isSystemOrRootDirForOS(`C:\Users\Samet\Projects`, "windows") {
		t.Error("expected user project dir not to be system dir on windows")
	}
}

func TestResolveInitialScanDir(t *testing.T) {
	validDir := t.TempDir()

	if got := ResolveInitialScanDir(validDir, ""); got != filepath.Clean(validDir) {
		t.Fatalf("expected flag dir %q, got %q", validDir, got)
	}

	if got := ResolveInitialScanDir("", validDir); got != filepath.Clean(validDir) {
		t.Fatalf("expected valid lastScannedDir %q, got %q", validDir, got)
	}

	// Foreign/nonexistent lastScannedDir must fall back gracefully instead of returning broken path.
	foreignPath := `C:\Users\Samet\NonexistentWindowsDir`
	gotFallback := ResolveInitialScanDir("", foreignPath)
	if gotFallback == foreignPath || gotFallback == "" {
		t.Fatalf("expected fallback away from foreign path, got %q", gotFallback)
	}
}

func TestBuildTerminalArgs(t *testing.T) {
	exe := "/home/samet/my apps/gpm"
	wd := "/home/samet/Belgeler/Projeler"
	appArgs := []string{"--in-terminal", "--dir", "/tmp/test dir"}

	tests := []struct {
		term     string
		wantHead []string
		mustHave string
	}{
		{"/usr/bin/konsole", []string{"--separate", "--workdir", wd, "-e", exe}, "--in-terminal"},
		{"alacritty", []string{"--working-directory", wd, "-T", "GitHub Push Manager", "-e", exe}, "--dir"},
		{"kitty", []string{"--directory", wd, "--title", "GitHub Push Manager", exe}, "--in-terminal"},
		{"gnome-terminal", []string{"--working-directory=" + wd, "--title=GitHub Push Manager", "--", exe}, "--dir"},
		{"xfce4-terminal", []string{"--working-directory=" + wd, "--title=GitHub Push Manager", "-x", exe}, "--in-terminal"},
		{"wezterm", []string{"start", "--cwd", wd, "--", exe}, "--in-terminal"},
		{"ghostty", []string{"--working-directory=" + wd, "--title=GitHub Push Manager", "-e", exe}, "--in-terminal"},
		{"xterm", []string{"-T", "GitHub Push Manager", "-e", exe}, "--in-terminal"},
		{"x-terminal-emulator", []string{"-e", exe}, "--in-terminal"},
	}

	for _, tc := range tests {
		got := BuildTerminalArgs(tc.term, wd, exe, appArgs)
		if len(got) < len(tc.wantHead) {
			t.Fatalf("%s: got too few args: %v", tc.term, got)
		}
		for i, w := range tc.wantHead {
			if got[i] != w {
				t.Errorf("%s arg[%d] = %q; want %q (full: %v)", tc.term, i, got[i], w, got)
			}
		}
		found := false
		for _, a := range got {
			if a == tc.mustHave {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("%s missing expected arg %q in %v", tc.term, tc.mustHave, got)
		}
	}

	// Tilix passes shell-quoted single command string to -e
	tilixArgs := BuildTerminalArgs("tilix", wd, "/tmp/it's/gpm", []string{"--in-terminal"})
	if len(tilixArgs) != 6 || tilixArgs[4] != "-e" {
		t.Fatalf("unexpected tilix args: %v", tilixArgs)
	}
	if !strings.Contains(tilixArgs[5], `'/tmp/it'\''s/gpm'`) {
		t.Errorf("expected properly escaped single quote for tilix, got %q", tilixArgs[5])
	}
}

func TestPreferredTerminals(t *testing.T) {
	kdeList := PreferredTerminals("", "alacritty", "KDE")
	if len(kdeList) < 2 || kdeList[0] != "alacritty" || kdeList[1] != "konsole" {
		t.Fatalf("unexpected KDE terminal priority: %v", kdeList[:min(4, len(kdeList))])
	}

	envOverride := PreferredTerminals("kitty", "konsole", "KDE")
	if envOverride[0] != "kitty" {
		t.Fatalf("expected $TERMINAL override to come first, got %v", envOverride[:min(4, len(envOverride))])
	}

	gnomeList := PreferredTerminals("", "", "ubuntu:GNOME")
	if gnomeList[0] != "ptyxis" || gnomeList[1] != "kgx" || gnomeList[2] != "gnome-terminal" {
		t.Fatalf("unexpected GNOME terminal priority: %v", gnomeList[:min(5, len(gnomeList))])
	}

	// Verify no duplicates
	seen := make(map[string]bool)
	for _, item := range kdeList {
		k := strings.ToLower(item)
		if seen[k] {
			t.Errorf("duplicate terminal candidate %q", item)
		}
		seen[k] = true
	}
}

func TestPauseForEnter(t *testing.T) {
	var out bytes.Buffer
	in := strings.NewReader("\n")
	pauseForEnter(&out, in)
	if !strings.Contains(out.String(), "Enter") {
		t.Errorf("expected Enter prompt, got %q", out.String())
	}
}

func TestIsRealTTY_DevNullAndPipeAreFalse(t *testing.T) {
	devNull, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatalf("failed to open %s: %v", os.DevNull, err)
	}
	defer devNull.Close()

	if isRealTTY(devNull) {
		t.Fatalf("expected isRealTTY(%s) to be false (file managers redirect stdio to %s on double-click)", os.DevNull, os.DevNull)
	}

	r, w, err := os.Pipe()
	if err != nil {
		t.Fatalf("os.Pipe failed: %v", err)
	}
	defer r.Close()
	defer w.Close()

	if isRealTTY(r) || isRealTTY(w) {
		t.Fatalf("expected isRealTTY(pipe) to be false")
	}
}
