package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"yingce/backend/internal/hostupdate"
	"yingce/backend/internal/localupdater"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) error {
	rootDir := strings.TrimSpace(os.Getenv("CANVAS_LOCAL_UPDATER_ROOT"))
	if rootDir == "" {
		return errors.New("CANVAS_LOCAL_UPDATER_ROOT 不能为空")
	}
	repoDir := env("CANVAS_LOCAL_UPDATER_REPO_DIR", filepath.Join(rootDir, "open-ai-canvas"))
	stateDir := filepath.Join(rootDir, ".runtime", "updater")
	socketPath := env("CANVAS_UPDATER_SOCKET", filepath.Join(stateDir, "updater.sock"))
	token := strings.TrimSpace(os.Getenv("CANVAS_UPDATER_TOKEN"))
	if len(token) < 32 {
		return errors.New("CANVAS_UPDATER_TOKEN 至少需要 32 个字符")
	}
	manager, err := localupdater.NewManager(localupdater.Config{
		RootDir:        rootDir,
		RepoDir:        repoDir,
		StateDir:       stateDir,
		Repository:     env("CANVAS_UPDATER_REPOSITORY", "ddcat-ai/open-ai-canvas"),
		GitHubToken:    strings.TrimSpace(os.Getenv("CANVAS_UPDATER_GITHUB_TOKEN")),
		HealthURL:      env("CANVAS_LOCAL_UPDATER_HEALTH_URL", "http://127.0.0.1:8080/api/health/ready"),
		LauncherScript: strings.TrimSpace(os.Getenv("CANVAS_LOCAL_UPDATER_LAUNCHER")),
		StopScript:     strings.TrimSpace(os.Getenv("CANVAS_LOCAL_UPDATER_STOP_SCRIPT")),
	})
	if err != nil {
		return err
	}
	server, err := hostupdate.NewServer(manager, token)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(socketPath), 0o755); err != nil {
		return err
	}
	if err := removeStaleSocket(socketPath); err != nil {
		return err
	}
	listener, err := net.Listen("unix", socketPath)
	if err != nil {
		return err
	}
	defer listener.Close()
	defer os.Remove(socketPath)
	if runtimeIsWindows() {
		_ = os.Chmod(socketPath, 0o666)
	}
	httpServer := &http.Server{Handler: server.Handler(), ReadHeaderTimeout: 5 * time.Second}
	serveErr := make(chan error, 1)
	go func() { serveErr <- httpServer.Serve(listener) }()
	log.Printf("local host updater listening on unix://%s", socketPath)
	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return httpServer.Shutdown(shutdownCtx)
	case err := <-serveErr:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("更新器服务异常：%w", err)
	}
}

func removeStaleSocket(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSocket == 0 {
		return fmt.Errorf("拒绝删除非 Socket 路径 %s", path)
	}
	return os.Remove(path)
}

func runtimeIsWindows() bool {
	return os.PathSeparator == '\\'
}

func env(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}
