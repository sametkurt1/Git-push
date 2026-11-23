package main

import (
	"path/filepath"
	"testing"
)

func TestResolveTargetDir(t *testing.T) {
	dir, err := resolveTargetDir("C:\\Users\\Test\\Projeler", "C:\\Other")
	if err != nil {
		t.Fatalf("resolveTargetDir failed: %v", err)
	}
	if dir != filepath.Clean("C:\\Users\\Test\\Projeler") {
		t.Errorf("unexpected dir: %q", dir)
	}

	dir2, err := resolveTargetDir("", "C:\\Last")
	if err != nil {
		t.Fatalf("resolveTargetDir fallback failed: %v", err)
	}
	if dir2 != filepath.Clean("C:\\Last") {
		t.Errorf("unexpected fallback dir: %q", dir2)
	}

	dir3, err := resolveTargetDir("", "")
	if err != nil {
		t.Fatalf("resolveTargetDir cwd failed: %v", err)
	}
	if !filepath.IsAbs(dir3) {
		t.Errorf("expected absolute cwd path, got %q", dir3)
	}

	dir4, err := resolveTargetDir(".", "")
	if err != nil {
		t.Fatalf("resolveTargetDir dot failed: %v", err)
	}
	if !filepath.IsAbs(dir4) || filepath.Base(dir4) == "." {
		t.Errorf("expected resolved absolute path for '.', got %q", dir4)
	}
}
