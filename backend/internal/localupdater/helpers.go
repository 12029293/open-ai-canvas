package localupdater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"yingce/backend/internal/hostupdate"
)

type githubRelease struct {
	TagName     string    `json:"tag_name"`
	Name        string    `json:"name"`
	Body        string    `json:"body"`
	HTMLURL     string    `json:"html_url"`
	PublishedAt time.Time `json:"published_at"`
	Draft       bool      `json:"draft"`
	Prerelease  bool      `json:"prerelease"`
}

func (m *Manager) latestRelease(ctx context.Context, sources hostupdate.Sources) (*hostupdate.Release, error) {
	apiURL := "https://api.github.com/repos/" + m.config.Repository + "/releases?per_page=30"
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		return nil, err
	}
	response, err := m.doRequest(request, sources)
	if err != nil {
		return nil, fmt.Errorf("请求 GitHub Release：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("GitHub Release 返回 HTTP %d", response.StatusCode)
	}
	var releases []githubRelease
	if err := json.NewDecoder(io.LimitReader(response.Body, maxReleaseBytes)).Decode(&releases); err != nil {
		return nil, fmt.Errorf("解析 GitHub Release：%w", err)
	}
	candidates := make([]githubRelease, 0, len(releases))
	for _, release := range releases {
		if !release.Draft && hostupdate.IsReleaseVersion(release.TagName) {
			candidates = append(candidates, release)
		}
	}
	if len(candidates) == 0 {
		return nil, errors.New("GitHub 尚未发布可用 Release")
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		return hostupdate.CompareVersions(candidates[i].TagName, candidates[j].TagName) > 0
	})
	latest := candidates[0]
	return &hostupdate.Release{
		Version:     latest.TagName,
		Name:        latest.Name,
		Body:        latest.Body,
		URL:         latest.HTMLURL,
		PublishedAt: latest.PublishedAt,
		Prerelease:  latest.Prerelease,
	}, nil
}

func (m *Manager) archiveURL(version string) string {
	return fmt.Sprintf("https://codeload.github.com/%s/zip/refs/tags/%s", m.config.Repository, version)
}

func (m *Manager) doRequest(request *http.Request, sources hostupdate.Sources) (*http.Response, error) {
	return m.doRequestWithClient(m.http, request, sources)
}

func (m *Manager) doRequestWithClient(client *http.Client, request *http.Request, sources hostupdate.Sources) (*http.Response, error) {
	parsed := request.URL
	if parsed == nil || parsed.Scheme != "https" || parsed.Hostname() == "" {
		return nil, errors.New("无效的更新资源地址")
	}
	proxy := sources.GitHubSource == "gh_proxy"
	if proxy && parsed.Hostname() != "gh-proxy.com" {
		target := "https://gh-proxy.com/" + parsed.String()
		next, err := http.NewRequestWithContext(request.Context(), request.Method, target, request.Body)
		if err != nil {
			return nil, err
		}
		next.Header = request.Header.Clone()
		request = next
	}
	request.Header.Set("User-Agent", "open-ai-canvas-local-updater")
	if parsed.Hostname() == "api.github.com" && !proxy && m.config.GitHubToken != "" {
		request.Header.Set("Authorization", "Bearer "+m.config.GitHubToken)
	}
	return client.Do(request)
}

func (m *Manager) preflight() error {
	if _, err := os.Stat(filepath.Join(m.config.RepoDir, ".git")); err != nil {
		return errors.New("本地源码目录不是 Git 仓库，无法安全更新")
	}
	for _, tool := range []string{"git", "go", "node", "bun"} {
		if _, err := m.lookPath(tool); err != nil {
			return fmt.Errorf("缺少必需运行时 %s：%w", tool, err)
		}
	}
	viteEntry := filepath.Join(m.config.RepoDir, "web", "node_modules", "vite", "bin", "vite.js")
	if _, err := os.Stat(viteEntry); err != nil {
		return errors.New("缺少前端依赖，请先运行 bun install")
	}
	client := &http.Client{Timeout: 3 * time.Second}
	response, err := client.Get(m.config.HealthURL)
	if err != nil {
		return fmt.Errorf("当前服务未就绪：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("当前服务健康检查返回 HTTP %d", response.StatusCode)
	}
	return nil
}

func (m *Manager) lookPath(name string) (string, error) {
	runtimeDir := filepath.Join(m.config.RootDir, ".runtime")
	candidates := []string{
		filepath.Join(runtimeDir, "go", "bin", executableName(name)),
		filepath.Join(runtimeDir, "bun", executableName(name)),
		filepath.Join(runtimeDir, "gcc", "w64devkit", "bin", executableName(name)),
	}
	if resolved, err := exec.LookPath(name); err == nil {
		return resolved, nil
	}
	candidates = append(candidates, knownWindowsToolPaths(name)...)
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("%s: executable file not found in %%PATH%%", name)
}

func executableName(name string) string {
	if os.PathSeparator == '\\' && !strings.HasSuffix(strings.ToLower(name), ".exe") {
		return name + ".exe"
	}
	return name
}

func knownWindowsToolPaths(name string) []string {
	if os.PathSeparator != '\\' {
		return nil
	}
	exe := executableName(name)
	paths := []string{
		filepath.Join(os.Getenv("ProgramFiles"), "Git", "cmd", exe),
		filepath.Join(os.Getenv("ProgramFiles"), "Git", "bin", exe),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Git", "cmd", exe),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "Git", "cmd", exe),
	}
	patterns := []string{
		filepath.Join(os.Getenv("ProgramFiles"), "Git", "*", "bin", exe),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "WorkBuddy", "versions", "*", "resources", "vendor", "PortableGit", "cmd", exe),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "WorkBuddy", "versions", "*", "resources", "vendor", "PortableGit", "mingw64", "bin", exe),
	}
	for _, drive := range []string{"C:", "D:", "E:"} {
		patterns = append(patterns,
			filepath.Join(drive, `\Apps\Workbuddy\versions\*\resources\vendor\PortableGit\cmd\`, exe),
			filepath.Join(drive, `\Apps\Workbuddy\versions\*\resources\vendor\PortableGit\mingw64\bin\`, exe),
		)
	}
	for _, pattern := range patterns {
		matches, _ := filepath.Glob(pattern)
		paths = append(paths, matches...)
	}
	return paths
}

func (m *Manager) nodeExecutable() (string, error) {
	if path, err := m.lookPath("node"); err == nil {
		return path, nil
	}
	versionsDir := filepath.Join(os.Getenv("USERPROFILE"), ".workbuddy", "binaries", "node", "versions")
	entries, err := os.ReadDir(versionsDir)
	if err != nil {
		return "", errors.New("未找到 Node 运行时")
	}
	for i := len(entries) - 1; i >= 0; i-- {
		if entries[i].IsDir() {
			candidate := filepath.Join(versionsDir, entries[i].Name(), "node.exe")
			if _, err := os.Stat(candidate); err == nil {
				return candidate, nil
			}
		}
	}
	return "", errors.New("未找到 Node 运行时")
}

func (m *Manager) portInUse(port int) bool {
	address := fmt.Sprintf("127.0.0.1:%d", port)
	conn, err := net.DialTimeout("tcp", address, 300*time.Millisecond)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

func (m *Manager) stopServices() error {
	killListening := func() {
		for _, port := range []int{8080, 3000} {
			for _, pid := range m.listeningPIDs(port) {
				command := exec.Command(`C:\Windows\System32\taskkill.exe`, "/F", "/PID", pid)
				command.Env = m.buildEnv()
				_ = command.Run()
			}
		}
	}
	killListening()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		if !m.portInUse(8080) && !m.portInUse(3000) {
			return nil
		}
		killListening()
		time.Sleep(400 * time.Millisecond)
	}
	return errors.New("旧服务端口未能及时释放")
}

func (m *Manager) listeningPIDs(port int) []string {
	command := exec.Command(`C:\Windows\System32\netstat.exe`, "-ano", "-p", "TCP")
	command.Env = m.buildEnv()
	output, err := command.Output()
	if err != nil {
		return nil
	}
	needle := fmt.Sprintf(":%d", port)
	var pids []string
	seen := map[string]bool{}
	for _, line := range strings.Split(string(output), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || fields[0] != "TCP" || fields[3] != "LISTENING" {
			continue
		}
		if !strings.HasSuffix(fields[1], needle) {
			continue
		}
		pid := fields[4]
		if pid != "0" && !seen[pid] {
			seen[pid] = true
			pids = append(pids, pid)
		}
	}
	return pids
}

func (m *Manager) launchHidden(mode string) error {
	command := exec.Command(m.config.PowerShell,
		"-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden",
		"-File", m.config.LauncherScript, "-Mode", mode, "-RootDir", m.config.RootDir,
	)
	command.Env = m.buildEnv()
	command.Stdout = io.Discard
	command.Stderr = io.Discard
	return command.Start()
}

func (m *Manager) restartServices() {
	_ = m.launchHidden("backend")
	_ = m.launchHidden("web")
}

func (m *Manager) restartServicesAndWait() error {
	m.restartServices()
	client := &http.Client{Timeout: 2 * time.Second}
	deadline := time.Now().Add(90 * time.Second)
	for time.Now().Before(deadline) {
		backendOK, webOK := false, false
		if response, err := client.Get(m.config.HealthURL); err == nil {
			backendOK = response.StatusCode == http.StatusOK
			response.Body.Close()
		}
		if response, err := client.Get("http://127.0.0.1:3000/"); err == nil {
			webOK = response.StatusCode == http.StatusOK
			response.Body.Close()
		}
		if backendOK && webOK {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return errors.New("服务启动后 90 秒内未通过健康检查，请查看 .logs 目录")
}

func (m *Manager) createBackup(version, id string) (hostupdate.Backup, error) {
	backupsDir := filepath.Join(m.config.StateDir, "backups")
	if err := os.MkdirAll(backupsDir, 0o700); err != nil {
		return hostupdate.Backup{}, err
	}
	zipPath := filepath.Join(backupsDir, id+".zip")
	file, err := os.Create(zipPath)
	if err != nil {
		return hostupdate.Backup{}, err
	}
	defer file.Close()
	hasher := sha256.New()
	writer := zip.NewWriter(io.MultiWriter(file, hasher))

	putBytes := func(name string, data []byte) error {
		entry, err := writer.Create(name)
		if err != nil {
			return err
		}
		_, err = entry.Write(data)
		return err
	}
	putFile := func(zipName, diskPath string) error {
		info, err := os.Stat(diskPath)
		if err != nil || !info.Mode().IsRegular() {
			return nil
		}
		source, err := os.Open(diskPath)
		if err != nil {
			return err
		}
		defer source.Close()
		entry, err := writer.Create(zipName)
		if err != nil {
			return err
		}
		_, err = io.Copy(entry, source)
		return err
	}

	headOutput, err := m.runCommand(m.config.RepoDir, "git", "rev-parse", "HEAD")
	if err != nil {
		return hostupdate.Backup{}, fmt.Errorf("读取当前提交：%w", err)
	}
	if err := putBytes("head.txt", []byte(strings.TrimSpace(headOutput))); err != nil {
		return hostupdate.Backup{}, err
	}
	if err := putBytes("version.txt", []byte(version)); err != nil {
		return hostupdate.Backup{}, err
	}
	if diff, err := m.runCommand(m.config.RepoDir, "git", "diff"); err == nil && diff != "" {
		if err := putBytes("local.patch", []byte(diff)); err != nil {
			return hostupdate.Backup{}, err
		}
	}
	untracked, err := m.runCommand(m.config.RepoDir, "git", "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return hostupdate.Backup{}, fmt.Errorf("读取本地定制文件：%w", err)
	}
	var overlayPaths []string
	for _, raw := range strings.Split(untracked, "\x00") {
		rel := strings.TrimSpace(raw)
		if rel == "" {
			continue
		}
		overlayPaths = append(overlayPaths, filepath.FromSlash(rel))
	}
	if err := putBytes("untracked.txt", []byte(strings.Join(overlayPaths, "\n"))); err != nil {
		return hostupdate.Backup{}, err
	}
	for _, rel := range overlayPaths {
		if err := putFile("overlay/"+filepath.ToSlash(rel), filepath.Join(m.config.RepoDir, rel)); err != nil {
			return hostupdate.Backup{}, err
		}
	}

	dataDir := filepath.Join(m.config.RepoDir, ".local", "project-workbench-debug")
	if err := filepath.WalkDir(dataDir, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		if strings.Contains(entry.Name(), ".bak-") {
			return nil
		}
		rel, err := filepath.Rel(dataDir, path)
		if err != nil {
			return err
		}
		return putFile("data/"+filepath.ToSlash(rel), path)
	}); err != nil {
		return hostupdate.Backup{}, fmt.Errorf("备份本地数据目录：%w", err)
	}
	if err := writer.Close(); err != nil {
		return hostupdate.Backup{}, err
	}
	if err := file.Sync(); err != nil {
		return hostupdate.Backup{}, err
	}
	info, err := file.Stat()
	if err != nil {
		return hostupdate.Backup{}, err
	}
	backup := hostupdate.Backup{
		ID:        id,
		Path:      zipPath,
		Checksum:  hex.EncodeToString(hasher.Sum(nil)),
		Size:      info.Size(),
		CreatedAt: time.Now().UTC(),
		Version:   version,
	}
	if err := verifyZip(zipPath); err != nil {
		return hostupdate.Backup{}, fmt.Errorf("备份 ZIP 校验失败：%w", err)
	}
	return backup, nil
}

func (m *Manager) restoreBackup(backup hostupdate.Backup) error {
	reader, err := zip.OpenReader(backup.Path)
	if err != nil {
		return err
	}
	defer reader.Close()
	dataDir := filepath.Join(m.config.RepoDir, ".local", "project-workbench-debug")
	if err := os.RemoveAll(dataDir); err != nil {
		return err
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}
	var head, patch string
	type overlayFile struct {
		path string
		data []byte
	}
	var overlays []overlayFile
	for _, entry := range reader.File {
		if entry.FileInfo().IsDir() {
			continue
		}
		content, err := entry.Open()
		if err != nil {
			return err
		}
		data, err := io.ReadAll(content)
		content.Close()
		if err != nil {
			return err
		}
		switch {
		case entry.Name == "head.txt":
			head = strings.TrimSpace(string(data))
		case entry.Name == "local.patch":
			patch = string(data)
		case strings.HasPrefix(entry.Name, "data/"):
			rel := strings.TrimPrefix(entry.Name, "data/")
			target := filepath.Join(dataDir, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(target, data, 0o600); err != nil {
				return err
			}
		case strings.HasPrefix(entry.Name, "overlay/"):
			overlays = append(overlays, overlayFile{path: strings.TrimPrefix(entry.Name, "overlay/"), data: data})
		}
	}
	if head == "" {
		return errors.New("备份中缺少原始提交编号")
	}
	if _, err := m.runCommand(m.config.RepoDir, "git", "reset", "--hard", head); err != nil {
		return err
	}
	if _, err := m.runCommand(m.config.RepoDir, "git", "clean", "-fd"); err != nil {
		return err
	}
	for _, item := range overlays {
		target := filepath.Join(m.config.RepoDir, filepath.FromSlash(item.path))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(target, item.data, 0o644); err != nil {
			return err
		}
	}
	if patch != "" {
		gitExe, err := m.lookPath("git")
		if err != nil {
			return err
		}
		command := exec.Command(gitExe, "apply")
		command.Dir = m.config.RepoDir
		command.Env = m.buildEnv()
		command.Stdin = strings.NewReader(patch)
		if output, err := command.CombinedOutput(); err != nil {
			return fmt.Errorf("恢复本地补丁：%w：%s", err, strings.TrimSpace(string(output)))
		}
	}
	return nil
}

func (m *Manager) downloadArchive(version string, sources hostupdate.Sources) (string, error) {
	staging := filepath.Join(m.config.StateDir, "staging")
	if err := os.MkdirAll(staging, 0o700); err != nil {
		return "", err
	}
	cached := filepath.Join(staging, version+".zip")
	if info, err := os.Stat(cached); err == nil && info.Size() > 1<<20 {
		if archive, err := zip.OpenReader(cached); err == nil {
			count := len(archive.File)
			archive.Close()
			if count > 100 {
				return cached, nil
			}
		}
		_ = os.Remove(cached)
	}
	attempts := []hostupdate.Sources{sources}
	if sources.GitHubSource != "gh_proxy" {
		attempts = append(attempts, hostupdate.Sources{GitHubSource: "gh_proxy", ImageSource: sources.ImageSource})
	} else {
		attempts = append(attempts, hostupdate.Sources{GitHubSource: "direct", ImageSource: sources.ImageSource})
	}
	var lastErr error
	for index, attempt := range attempts {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Minute)
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, m.archiveURL(version), nil)
		if err != nil {
			cancel()
			return "", err
		}
		downloadClient := *m.http
		downloadClient.Timeout = 45 * time.Minute
		response, err := m.doRequestWithClient(&downloadClient, request, attempt)
		if err != nil {
			cancel()
			lastErr = fmt.Errorf("下载目标源码包（%s）：%w", sourcesDescription(attempt), err)
			continue
		}
		if response.StatusCode < 200 || response.StatusCode >= 300 {
			response.Body.Close()
			cancel()
			lastErr = fmt.Errorf("下载源码包（%s）返回 HTTP %d", sourcesDescription(attempt), response.StatusCode)
			continue
		}
		data, err := io.ReadAll(io.LimitReader(response.Body, maxArchiveBytes+1))
		response.Body.Close()
		cancel()
		if err != nil || len(data) == 0 || len(data) > maxArchiveBytes {
			lastErr = fmt.Errorf("读取源码包（%s）失败：%v，大小 %d 字节", sourcesDescription(attempt), err, len(data))
			continue
		}
		archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil || len(archive.File) == 0 {
			lastErr = fmt.Errorf("源码包 ZIP 校验失败（%s）：%v", sourcesDescription(attempt), err)
			continue
		}
		path := filepath.Join(staging, version+".zip")
		if err := os.WriteFile(path, data, 0o600); err != nil {
			return "", err
		}
		if index > 0 {
			m.setPhase(hostupdate.PhasePulling, fmt.Sprintf("已通过 %s 下载目标源码包", sourcesDescription(attempt)))
		}
		return path, nil
	}
	return "", lastErr
}

func (m *Manager) syncSource(archivePath, version string) ([]string, error) {
	reader, err := zip.OpenReader(archivePath)
	if err != nil {
		return nil, err
	}
	defer reader.Close()

	prefix := ""
	for _, entry := range reader.File {
		if !strings.Contains(entry.Name, "/") {
			continue
		}
		candidate := strings.SplitN(entry.Name, "/", 2)[0] + "/"
		if prefix == "" {
			prefix = candidate
		} else if prefix != candidate {
			return nil, errors.New("源码包包含多个顶层目录")
		}
	}
	if prefix == "" {
		return nil, errors.New("源码包目录结构无效")
	}

	statusOut, err := m.runCommand(m.config.RepoDir, "git", "status", "--porcelain", "-z")
	if err != nil {
		return nil, fmt.Errorf("读取本地修改清单：%w", err)
	}
	preserved := map[string]bool{}
	for _, record := range strings.Split(statusOut, "\x00") {
		if len(record) < 4 {
			continue
		}
		path := strings.TrimSpace(record[3:])
		if index := strings.Index(path, " -> "); index >= 0 {
			path = path[index+4:]
		}
		if path != "" {
			preserved[filepath.ToSlash(path)] = true
		}
	}
	headOut, err := m.runCommand(m.config.RepoDir, "git", "ls-files", "-z")
	if err != nil {
		return nil, fmt.Errorf("读取版本库文件清单：%w", err)
	}
	headFiles := map[string]bool{}
	for _, path := range strings.Split(headOut, "\x00") {
		if path != "" {
			headFiles[filepath.ToSlash(path)] = true
		}
	}

	archiveFiles := map[string]bool{}
	var stagePaths []string
	var kept []string
	for _, entry := range reader.File {
		if entry.FileInfo().IsDir() {
			continue
		}
		rel := strings.TrimPrefix(entry.Name, prefix)
		if rel == "" || strings.HasPrefix(rel, ".git/") || strings.HasPrefix(rel, ".local/") || strings.HasPrefix(rel, ".workbuddy/") {
			continue
		}
		if skipSourcePath(rel) {
			continue
		}
		archiveFiles[rel] = true
		if preserved[rel] {
			kept = append(kept, rel)
			continue
		}
		content, err := entry.Open()
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(content)
		content.Close()
		if err != nil {
			return nil, err
		}
		target := filepath.Join(m.config.RepoDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return nil, err
		}
		mode := os.FileMode(0o644)
		if entry.Mode()&0o111 != 0 {
			mode = 0o755
		}
		if err := os.WriteFile(target, data, mode); err != nil {
			return nil, err
		}
		stagePaths = append(stagePaths, rel)
	}
	for rel := range headFiles {
		if !archiveFiles[rel] && !preserved[rel] {
			target := filepath.Join(m.config.RepoDir, filepath.FromSlash(rel))
			if err := os.Remove(target); err != nil && !errors.Is(err, os.ErrNotExist) {
				return nil, err
			}
			stagePaths = append(stagePaths, rel)
		}
	}
	sort.Strings(stagePaths)
	sort.Strings(kept)
	if len(stagePaths) > 0 {
		var input bytes.Buffer
		for _, rel := range stagePaths {
			input.WriteString(rel)
			input.WriteByte(0)
		}
		command := exec.Command("git", "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul")
		command.Dir = m.config.RepoDir
		command.Env = m.buildEnv()
		command.Stdin = &input
		if output, err := command.CombinedOutput(); err != nil {
			return nil, fmt.Errorf("暂存目标版本文件：%w：%s", err, strings.TrimSpace(string(output)))
		}
	}
	if _, err := m.runCommand(m.config.RepoDir, "git", "commit", "--allow-empty", "-m", "chore: update local source to "+version+" (preserve local overlays)"); err != nil {
		return nil, fmt.Errorf("提交目标版本源码：%w", err)
	}
	return kept, nil
}

func skipSourcePath(rel string) bool {
	if rel == ".env" || rel == ".env.local" || strings.HasPrefix(rel, "node_modules/") || strings.HasSuffix(rel, "/node_modules/") {
		return true
	}
	if strings.HasPrefix(rel, ".runtime/") || strings.HasSuffix(rel, "/.runtime/") {
		return true
	}
	if strings.HasPrefix(rel, "dist/") || strings.HasSuffix(rel, "/dist/") {
		return true
	}
	return false
}

func verifyZip(path string) error {
	reader, err := zip.OpenReader(path)
	if err != nil {
		return err
	}
	defer reader.Close()
	for _, entry := range reader.File {
		if entry.FileInfo().IsDir() {
			continue
		}
		content, err := entry.Open()
		if err != nil {
			return err
		}
		_, err = io.Copy(io.Discard, content)
		content.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) buildBackend() error {
	backendDir := filepath.Join(m.config.RepoDir, "backend")
	binary := filepath.Join(m.config.RepoDir, ".local", "yingce-server.exe")
	temporary := binary + ".new"
	if err := os.Remove(temporary); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if _, err := m.runCommand(backendDir, "go", "build", "-o", temporary, "./cmd/server"); err != nil {
		return fmt.Errorf("编译 Go 后端：%w", err)
	}
	if _, err := os.Stat(binary); err == nil {
		backup := binary + "~"
		_ = os.Remove(backup)
		if err := os.Rename(binary, backup); err != nil {
			return fmt.Errorf("备份旧后端二进制：%w", err)
		}
	}
	return os.Rename(temporary, binary)
}

func (m *Manager) buildWeb() error {
	webDir := filepath.Join(m.config.RepoDir, "web")
	viteEntry := filepath.Join(webDir, "node_modules", "vite", "bin", "vite.js")
	if _, err := os.Stat(viteEntry); err != nil {
		if _, err := m.runCommand(webDir, "bun", "install", "--frozen-lockfile"); err != nil {
			return fmt.Errorf("安装前端依赖：%w", err)
		}
	}
	nodeExe, err := m.nodeExecutable()
	if err != nil {
		return err
	}
	if _, err := m.runCommand(webDir, nodeExe, viteEntry, "build"); err != nil {
		return fmt.Errorf("构建前端产物：%w", err)
	}
	return nil
}
