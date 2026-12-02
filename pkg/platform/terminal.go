package platform

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"sync/atomic"

	"github.com/mattn/go-isatty"
)

const (
	// EnvInTerminal prevents recursive terminal spawning on Linux.
	EnvInTerminal = "GPM_IN_TERMINAL"
	// EnvDoubleClicked indicates the app was launched via double-click or a desktop entry.
	EnvDoubleClicked = "GPM_DOUBLE_CLICKED"
)

// ErrNoTerminal is returned when interactive TUI mode is started without a TTY and no GUI terminal can be spawned.
var ErrNoTerminal = errors.New("interaktif terminal bulunamadı")

var launchedByDoubleClickFlag atomic.Bool

// SetLaunchedByDoubleClick explicitly marks the current session as launched from a double-click or desktop launcher.
func SetLaunchedByDoubleClick(v bool) {
	launchedByDoubleClickFlag.Store(v)
}

// IsInteractiveTerminal reports whether both stdin and stdout are attached to a real interactive TTY/console.
// Note: checking os.ModeCharDevice alone is NOT sufficient because /dev/null (used by Linux file managers
// when double-clicking executables) is also a character device. Using isatty avoids that false positive.
func IsInteractiveTerminal() bool {
	return isRealTTY(os.Stdin) && isRealTTY(os.Stdout)
}

func isRealTTY(f *os.File) bool {
	if f == nil {
		return false
	}
	fd := f.Fd()
	return isatty.IsTerminal(fd) || isatty.IsCygwinTerminal(fd)
}

// PauseIfDoubleClicked waits for Enter before closing the terminal window if the app
// was launched by double-clicking, preventing error messages from flashing and disappearing.
func PauseIfDoubleClicked() {
	if !IsLaunchedByDoubleClick() || !IsInteractiveTerminal() {
		return
	}
	pauseForEnter(os.Stderr, os.Stdin)
}

func pauseForEnter(out io.Writer, in io.Reader) {
	if out == nil || in == nil {
		return
	}
	_, _ = fmt.Fprint(out, "\nKapatmak için Enter tuşuna basın... ")
	reader := bufio.NewReader(in)
	_, _ = reader.ReadString('\n')
}
