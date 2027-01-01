package localupdater

import (
	"archive/zip"
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestSyncSourcePreservesLocalOverlay(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "open-ai-canvas")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) string {
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v: %s", args, err, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	git("config", "user.email", "test@example.com")
	git("config", "user.name", "test")
	write := func(name, content string) {
		p := filepath.Join(repo, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("README.md", "upstream-old\n")
	write("removed.txt", "remove-me\n")
	git("add", "-A")
	git("commit", "-q", "-m", "base")

	write("README.md", "local-custom\n")
	write("custom.txt", "local-untracked\n")

	var buffer bytes.Buffer
	zw := zip.NewWriter(&buffer)
	add := func(name, content string) {
		entry, err := zw.Create("open-ai-canvas-1.9.4/" + name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = entry.Write([]byte(content))
	}
	add("README.md", "upstream-new\n")
	add("new.txt", "added-upstream\n")
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	archivePath := filepath.Join(root, "source.zip")
	if err := os.WriteFile(archivePath, buffer.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	manager, err := NewManager(Config{RootDir: root, RepoDir: repo, StateDir: filepath.Join(root, "state")})
	if err != nil {
		t.Fatal(err)
	}
	kept, err := manager.syncSource(archivePath, "v1.9.4")
	if err != nil {
		t.Fatalf("syncSource: %v", err)
	}
	if len(kept) != 1 || kept[0] != "README.md" {
		t.Fatalf("unexpected preserved list: %v", kept)
	}
	assertFile := func(name, want string) {
		data, err := os.ReadFile(filepath.Join(repo, name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if string(data) != want {
			t.Fatalf("%s = %q, want %q", name, string(data), want)
		}
	}
	assertFile("README.md", "local-custom\n")
	assertFile("new.txt", "added-upstream\n")
	assertFile("custom.txt", "local-untracked\n")
	if _, err := os.Stat(filepath.Join(repo, "removed.txt")); !os.IsNotExist(err) {
		t.Fatalf("removed.txt should be deleted")
	}
	if !strings.Contains(git("log", "-1", "--pretty=%s"), "v1.9.4") {
		t.Fatalf("expected update commit")
	}
}

func TestLocalUpdaterRuntimeAndArchive(t *testing.T) {
	root := `D:\影策`
	repo := filepath.Join(root, "open-ai-canvas")
	manager, err := NewManager(Config{RootDir: root, RepoDir: repo, StateDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range []string{"git", "go", "node", "bun"} {
		path, err := manager.lookPath(tool)
		if err != nil {
			t.Fatalf("lookPath(%s): %v", tool, err)
		}
		t.Logf("%s -> %s", tool, path)
	}
	if err := manager.preflight(); err != nil {
		t.Skipf("preflight skipped (services not running): %v", err)
	}
}
