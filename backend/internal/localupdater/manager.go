package localupdater

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"yingce/backend/internal/hostupdate"
)

const (
	maxReleaseBytes = 4 << 20
	maxArchiveBytes = 200 << 20
)

// Config 描述 Windows 本地便携部署的更新器运行环境。
type Config struct {
	RootDir        string
	RepoDir        string
	StateDir       string
	Repository     string
	GitHubToken    string
	HealthURL      string
	LauncherScript string
	StopScript     string
	PowerShell     string
}

type persistedState struct {
	Sources         hostupdate.Sources      `json:"sources"`
	SourceProbe     *hostupdate.SourceProbe `json:"sourceProbe,omitempty"`
	LatestRelease   *hostupdate.Release     `json:"latestRelease,omitempty"`
	LastBackup      *hostupdate.Backup      `json:"lastBackup,omitempty"`
	RollbackVersion string                  `json:"rollbackVersion,omitempty"`
	Operation       hostupdate.Operation    `json:"operation"`
}

type Manager struct {
	mu     sync.Mutex
	config Config
	state  persistedState
	http   *http.Client
}

func NewManager(config Config) (*Manager, error) {
	if config.RootDir == "" || config.RepoDir == "" || config.StateDir == "" {
		return nil, errors.New("本地更新器缺少必要目录配置")
	}
	if config.Repository == "" {
		config.Repository = "ddcat-ai/open-ai-canvas"
	}
	if config.HealthURL == "" {
		config.HealthURL = "http://127.0.0.1:8080/api/health/ready"
	}
	if config.LauncherScript == "" {
		config.LauncherScript = filepath.Join(config.RootDir, "start-yingce-hidden.ps1")
	}
	if config.StopScript == "" {
		config.StopScript = filepath.Join(config.RootDir, "stop-yingce.ps1")
	}
	if config.PowerShell == "" {
		config.PowerShell = "powershell.exe"
	}
	if err := os.MkdirAll(config.StateDir, 0o700); err != nil {
		return nil, fmt.Errorf("创建更新器状态目录：%w", err)
	}
	m := &Manager{
		config: config,
		state:  persistedState{Operation: hostupdate.Operation{Phase: hostupdate.PhaseIdle, Logs: []hostupdate.LogEntry{}}},
		http:   &http.Client{Timeout: 30 * time.Second},
	}
	if err := m.loadState(); err != nil {
		return nil, err
	}
	if m.state.Sources == (hostupdate.Sources{}) {
		m.state.Sources = hostupdate.Sources{GitHubSource: "direct", ImageSource: "ghcr"}
	}
	if err := m.state.Sources.Validate(); err != nil {
		return nil, fmt.Errorf("读取更新来源配置：%w", err)
	}
	if m.state.SourceProbe != nil && m.state.SourceProbe.Status == "running" {
		now := time.Now().UTC()
		m.state.SourceProbe.Status = "failed"
		m.state.SourceProbe.FinishedAt = &now
		for i := range m.state.SourceProbe.Checks {
			if m.state.SourceProbe.Checks[i].Status == "pending" {
				m.state.SourceProbe.Checks[i].Status = "failed"
				m.state.SourceProbe.Checks[i].Detail = "更新器已重启，请重新检测"
			}
		}
		_ = m.saveStateLocked()
	}
	if m.state.Operation.Phase == hostupdate.PhaseChecking {
		m.state.Operation.Phase = hostupdate.PhaseIdle
		m.state.LatestRelease = nil
		m.appendLogLocked(hostupdate.PhaseIdle, "更新器已重启，请重新检查版本")
		_ = m.saveStateLocked()
	} else if m.state.Operation.Phase.Active() {
		m.state.Operation.Phase = hostupdate.PhaseManualIntervention
		m.state.Operation.Error = "更新器进程在操作期间退出，请检查本地服务与数据状态后手动处理"
		m.appendLogLocked(hostupdate.PhaseManualIntervention, m.state.Operation.Error)
		_ = m.saveStateLocked()
	}
	return m, nil
}

func (m *Manager) Snapshot() hostupdate.Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.snapshotLocked()
}

func (m *Manager) snapshotLocked() hostupdate.Status {
	current, currentErr := m.currentVersion()
	return hostupdate.Status{
		Sources:         cloneSources(&m.state.Sources),
		SourceProbe:     cloneProbe(m.state.SourceProbe),
		Supported:       true,
		Connected:       true,
		Repository:      m.config.Repository,
		Deployment:      "windows-portable-local-updater",
		CurrentVersion:  current,
		LatestRelease:   cloneRelease(m.state.LatestRelease),
		UpdateAvailable: m.state.LatestRelease != nil && currentErr == nil && hostupdate.CompareVersions(current, m.state.LatestRelease.Version) < 0,
		Checks:          m.checks(current, currentErr),
		LastBackup:      cloneBackup(m.state.LastBackup),
		RollbackVersion: m.state.RollbackVersion,
		Operation:       cloneOperation(m.state.Operation),
	}
}

func (m *Manager) checks(current string, currentErr error) []hostupdate.Check {
	items := []hostupdate.Check{
		{Key: "updater", Label: "本地更新器", Status: "passed", Detail: runtime.GOOS + "/" + runtime.GOARCH + " · 本地便携部署", Blocking: true},
		{Key: "version", Label: "当前版本", Status: "passed", Detail: current, Blocking: true},
		{Key: "backup", Label: "数据库备份 ZIP", Status: "pending", Detail: "开始更新后自动创建并校验", Blocking: true},
		{Key: "source", Label: "目标源码包", Status: "pending", Detail: "下载后校验 ZIP 完整性", Blocking: true},
		{Key: "build", Label: "本地重建", Status: "passed", Detail: "Go 后端 + Vite 前端", Blocking: true},
	}
	if currentErr != nil {
		items[1].Status = "failed"
		items[1].Detail = currentErr.Error()
	} else if !hostupdate.IsReleaseVersion(current) {
		items[1].Detail = current + " · 非正式版本号，可切换到正式 Release"
	}
	if m.state.LastBackup != nil {
		items[2].Status = "passed"
		items[2].Detail = m.state.LastBackup.ID + " · " + m.state.LastBackup.Checksum
	}
	return items
}

func (m *Manager) busyLocked() bool {
	return m.state.Operation.Phase.Active() || (m.state.SourceProbe != nil && m.state.SourceProbe.Status == "running")
}

func (m *Manager) SaveSources(sources hostupdate.Sources) (hostupdate.Status, error) {
	if err := sources.Validate(); err != nil {
		return m.Snapshot(), err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.busyLocked() {
		return m.snapshotLocked(), hostupdate.ErrBusy
	}
	previous := m.state
	m.state.Sources = sources
	m.state.LatestRelease = nil
	m.state.SourceProbe = nil
	if m.state.Operation.Phase != hostupdate.PhaseManualIntervention {
		m.state.Operation = hostupdate.Operation{Phase: hostupdate.PhaseIdle, Logs: []hostupdate.LogEntry{}}
	}
	m.appendLogLocked(hostupdate.PhaseIdle, "更新来源已保存，请重新检查版本："+sourcesDescription(sources))
	if err := m.saveStateLocked(); err != nil {
		m.state = previous
		return m.snapshotLocked(), fmt.Errorf("保存更新来源：%w", err)
	}
	return m.snapshotLocked(), nil
}

func (m *Manager) TestSources() (hostupdate.Status, error) {
	m.mu.Lock()
	if m.busyLocked() {
		status := m.snapshotLocked()
		m.mu.Unlock()
		return status, hostupdate.ErrBusy
	}
	sources := m.state.Sources
	now := time.Now().UTC()
	m.state.SourceProbe = &hostupdate.SourceProbe{
		ID:        randomID(),
		Status:    "running",
		Sources:   sources,
		StartedAt: now,
		Checks: []hostupdate.Check{
			{Key: "github_api", Label: "GitHub Release API", Status: "pending", Detail: "正在检测", Blocking: true},
			{Key: "source_zip", Label: "目标源码包", Status: "pending", Detail: "等待 API 检测完成", Blocking: true},
		},
	}
	m.appendLogLocked(m.state.Operation.Phase, "开始检测更新来源连通性："+sourcesDescription(sources))
	_ = m.saveStateLocked()
	m.mu.Unlock()

	go m.runSourceProbe(sources)
	return m.Snapshot(), nil
}

func (m *Manager) runSourceProbe(sources hostupdate.Sources) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	probe := func(index int, detail string, err error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.state.SourceProbe == nil {
			return
		}
		if err != nil {
			m.state.SourceProbe.Checks[index].Status = "failed"
			m.state.SourceProbe.Checks[index].Detail = err.Error()
		} else {
			m.state.SourceProbe.Checks[index].Status = "passed"
			m.state.SourceProbe.Checks[index].Detail = detail
		}
		_ = m.saveStateLocked()
	}
	release, err := m.latestRelease(ctx, sources)
	probe(0, "可读取最新 Release " + release.Version, err)
	if err != nil {
		m.finishSourceProbe()
		return
	}
	archiveURL := m.archiveURL(release.Version)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, archiveURL, nil)
	if err == nil {
		request.Header.Set("User-Agent", "open-ai-canvas-local-updater")
		var response *http.Response
		response, err = m.doRequest(request, sources)
		if err == nil {
			response.Body.Close()
			if response.StatusCode < 200 || response.StatusCode >= 300 {
				err = fmt.Errorf("源码包返回 HTTP %d", response.StatusCode)
			}
		}
	}
	if err != nil {
		probe(1, "", fmt.Errorf("读取源码包：%w", err))
	} else {
		probe(1, "源码包可下载", nil)
	}
	m.finishSourceProbe()
}

func (m *Manager) finishSourceProbe() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.SourceProbe == nil {
		return
	}
	now := time.Now().UTC()
	m.state.SourceProbe.Status = "passed"
	m.state.SourceProbe.FinishedAt = &now
	for i := range m.state.SourceProbe.Checks {
		if m.state.SourceProbe.Checks[i].Status == "pending" {
			m.state.SourceProbe.Checks[i].Status = "failed"
			m.state.SourceProbe.Checks[i].Detail = "检测未完成"
			m.state.SourceProbe.Status = "failed"
		} else if m.state.SourceProbe.Checks[i].Status == "failed" {
			m.state.SourceProbe.Status = "failed"
		}
	}
	m.appendLogLocked(m.state.Operation.Phase, "更新来源检测完成："+m.state.SourceProbe.Status)
	_ = m.saveStateLocked()
}

func (m *Manager) Check(ctx context.Context) (hostupdate.Status, error) {
	m.mu.Lock()
	if m.busyLocked() {
		status := m.snapshotLocked()
		m.mu.Unlock()
		return status, hostupdate.ErrBusy
	}
	sources := m.state.Sources
	previous := m.state
	m.state.Operation.Phase = hostupdate.PhaseChecking
	m.state.Operation.Error = ""
	m.state.LatestRelease = nil
	m.appendLogLocked(hostupdate.PhaseChecking, "正在读取 GitHub Release："+sourcesDescription(sources))
	if err := m.saveStateLocked(); err != nil {
		m.state = previous
		status := m.snapshotLocked()
		m.mu.Unlock()
		return status, fmt.Errorf("保存版本检查任务：%w", err)
	}
	m.mu.Unlock()

	release, err := m.latestRelease(ctx, sources)
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		m.state.Operation.Phase = hostupdate.PhaseFailed
		m.state.Operation.Error = err.Error()
		m.appendLogLocked(hostupdate.PhaseFailed, "检查更新失败："+err.Error())
		_ = m.saveStateLocked()
		return m.snapshotLocked(), err
	}
	m.state.LatestRelease = release
	current, currentErr := m.currentVersion()
	if currentErr != nil {
		m.state.Operation.Phase = hostupdate.PhaseFailed
		m.state.Operation.Error = currentErr.Error()
		_ = m.saveStateLocked()
		return m.snapshotLocked(), currentErr
	}
	if hostupdate.CompareVersions(current, release.Version) < 0 {
		m.state.Operation.Phase = hostupdate.PhaseReady
		m.appendLogLocked(hostupdate.PhaseReady, fmt.Sprintf("发现新版本 %s（本地当前 %s）", release.Version, current))
	} else {
		m.state.Operation.Phase = hostupdate.PhaseNoUpdate
		m.appendLogLocked(hostupdate.PhaseNoUpdate, "当前已是最新版本")
	}
	_ = m.saveStateLocked()
	return m.snapshotLocked(), nil
}

func (m *Manager) StartUpdate(targetVersion string) (hostupdate.Status, error) {
	targetVersion = strings.TrimSpace(targetVersion)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.busyLocked() {
		return m.snapshotLocked(), hostupdate.ErrBusy
	}
	if m.state.LatestRelease == nil || m.state.LatestRelease.Version != targetVersion {
		return m.snapshotLocked(), errors.New("目标版本与最近一次检查结果不一致，请重新检查更新")
	}
	current, err := m.currentVersion()
	if err != nil {
		return m.snapshotLocked(), err
	}
	if hostupdate.CompareVersions(current, targetVersion) >= 0 {
		return m.snapshotLocked(), errors.New("目标版本必须高于当前版本")
	}
	now := time.Now().UTC()
	sources := m.state.Sources
	m.state.Operation = hostupdate.Operation{
		Sources:       &sources,
		ID:            randomID(),
		Phase:         hostupdate.PhasePreflight,
		FromVersion:   current,
		TargetVersion: targetVersion,
		StartedAt:     &now,
		Logs:          []hostupdate.LogEntry{{At: now, Phase: hostupdate.PhasePreflight, Message: "开始本地更新前检查，来源：" + sourcesDescription(sources)}},
	}
	if err := m.saveStateLocked(); err != nil {
		return m.snapshotLocked(), fmt.Errorf("保存更新任务：%w", err)
	}
	go m.runUpdate(current, targetVersion, sources)
	return m.snapshotLocked(), nil
}

func (m *Manager) StartRollback(reason string) (hostupdate.Status, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.busyLocked() {
		return m.snapshotLocked(), hostupdate.ErrBusy
	}
	if m.state.RollbackVersion == "" || m.state.LastBackup == nil {
		return m.snapshotLocked(), errors.New("没有可用的回退版本或已校验备份")
	}
	current, err := m.currentVersion()
	if err != nil {
		return m.snapshotLocked(), err
	}
	now := time.Now().UTC()
	target := m.state.RollbackVersion
	m.state.Operation = hostupdate.Operation{
		ID:            randomID(),
		Phase:         hostupdate.PhaseRollingBack,
		FromVersion:   current,
		TargetVersion: target,
		StartedAt:     &now,
		Logs:          []hostupdate.LogEntry{{At: now, Phase: hostupdate.PhaseRollingBack, Message: "管理员发起人工回退：" + strings.TrimSpace(reason)}},
	}
	_ = m.saveStateLocked()
	backup := *m.state.LastBackup
	go m.runRollback(target, backup, false)
	return m.snapshotLocked(), nil
}

func (m *Manager) runUpdate(fromVersion, targetVersion string, sources hostupdate.Sources) {
	opID := m.operationID()
	if err := m.preflight(); err != nil {
		m.failWithoutRollback(hostupdate.PhaseFailed, err)
		m.restartServices()
		return
	}

	m.setPhase(hostupdate.PhaseDraining, "停止本地 Web 与 Backend，等待后台任务退出")
	if err := m.stopServices(); err != nil {
		m.failWithoutRollback(hostupdate.PhaseFailed, err)
		m.restartServices()
		return
	}

	m.setPhase(hostupdate.PhaseBackingUp, "创建停服后的数据库与本地改动 ZIP 备份")
	backup, err := m.createBackup(fromVersion, opID)
	if err != nil {
		m.failWithoutRollback(hostupdate.PhaseFailed, err)
		m.restartServices()
		return
	}
	m.mu.Lock()
	m.state.LastBackup = &backup
	m.state.RollbackVersion = fromVersion
	_ = m.saveStateLocked()
	m.mu.Unlock()

	m.setPhase(hostupdate.PhasePulling, "下载目标版本源码："+targetVersion)
	archivePath, err := m.downloadArchive(targetVersion, sources)
	if err != nil {
		m.failWithRollback(err, fromVersion, backup)
		return
	}
	defer os.Remove(archivePath)

	m.setPhase(hostupdate.PhaseSwitching, "切换源码版本并保留本地定制文件")
	preserved, err := m.syncSource(archivePath, targetVersion)
	if err != nil {
		m.failWithRollback(err, fromVersion, backup)
		return
	}
	if len(preserved) > 0 {
		m.setPhase(hostupdate.PhaseSwitching, fmt.Sprintf("已保留 %d 个本地定制文件，继续重建", len(preserved)))
	}
	if err := m.writeVersion(targetVersion); err != nil {
		m.failWithRollback(err, fromVersion, backup)
		return
	}

	m.setPhase(hostupdate.PhaseMigrating, "重建 Go 后端与 Vite 前端产物")
	if err := m.buildBackend(); err != nil {
		m.failWithRollback(err, fromVersion, backup)
		return
	}
	if err := m.buildWeb(); err != nil {
		m.failWithRollback(err, fromVersion, backup)
		return
	}

	m.setPhase(hostupdate.PhaseVerifying, "启动本地服务并验证健康状态")
	if err := m.restartServicesAndWait(); err != nil {
		m.failWithRollback(err, fromVersion, backup)
		return
	}

	m.mu.Lock()
	now := time.Now().UTC()
	m.state.Operation.Phase = hostupdate.PhaseSucceeded
	m.state.Operation.FinishedAt = &now
	m.state.Operation.Error = ""
	m.appendLogLocked(hostupdate.PhaseSucceeded, fmt.Sprintf("已成功更新到 %s，本地定制均已保留", targetVersion))
	_ = m.saveStateLocked()
	m.mu.Unlock()
}

func (m *Manager) failWithoutRollback(phase hostupdate.Phase, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC()
	m.state.Operation.Phase = phase
	m.state.Operation.Error = safeError(err)
	m.state.Operation.FinishedAt = &now
	m.appendLogLocked(phase, "更新已中止，尚未修改源码版本："+safeError(err))
	_ = m.saveStateLocked()
}

func (m *Manager) failWithRollback(cause error, fromVersion string, backup hostupdate.Backup) {
	m.mu.Lock()
	m.state.Operation.Error = safeError(cause)
	m.state.Operation.AutomaticRollback = true
	m.state.Operation.Phase = hostupdate.PhaseRollingBack
	m.appendLogLocked(hostupdate.PhaseRollingBack, "更新失败，正在自动恢复旧版本与数据库备份："+safeError(cause))
	_ = m.saveStateLocked()
	m.mu.Unlock()
	m.runRollback(fromVersion, backup, true)
}

func (m *Manager) runRollback(targetVersion string, backup hostupdate.Backup, automatic bool) {
	rollbackErr := m.restorePreviousVersion(backup, targetVersion)
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC()
	m.state.Operation.FinishedAt = &now
	m.state.Operation.AutomaticRollback = automatic
	if rollbackErr != nil {
		m.state.Operation.Phase = hostupdate.PhaseManualIntervention
		m.state.Operation.RollbackError = safeError(rollbackErr)
		m.appendLogLocked(hostupdate.PhaseManualIntervention, "自动回退未能完成，需要人工介入："+safeError(rollbackErr))
	} else {
		m.state.Operation.Phase = hostupdate.PhaseRolledBack
		m.state.Operation.RollbackError = ""
		m.appendLogLocked(hostupdate.PhaseRolledBack, fmt.Sprintf("已恢复到 %s", targetVersion))
	}
	_ = m.saveStateLocked()
}

func (m *Manager) restorePreviousVersion(backup hostupdate.Backup, targetVersion string) error {
	m.setPhase(hostupdate.PhaseRollingBack, "停止本地服务")
	if err := m.stopServices(); err != nil {
		return fmt.Errorf("停止服务：%w", err)
	}
	m.setPhase(hostupdate.PhaseRollingBack, "恢复源码版本与数据库备份")
	if err := m.restoreBackup(backup); err != nil {
		return fmt.Errorf("恢复备份：%w", err)
	}
	if err := m.writeVersion(targetVersion); err != nil {
		return err
	}
	m.setPhase(hostupdate.PhaseRollingBack, "重建旧版本服务")
	if err := m.buildBackend(); err != nil {
		return fmt.Errorf("重建后端：%w", err)
	}
	if err := m.buildWeb(); err != nil {
		return fmt.Errorf("重建前端：%w", err)
	}
	m.setPhase(hostupdate.PhaseRollingBack, "启动旧版本服务并验证健康状态")
	return m.restartServicesAndWait()
}

func (m *Manager) setPhase(phase hostupdate.Phase, message string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.state.Operation.Phase = phase
	m.appendLogLocked(phase, message)
	_ = m.saveStateLocked()
}

func (m *Manager) appendLogLocked(phase hostupdate.Phase, message string) {
	m.state.Operation.Logs = append(m.state.Operation.Logs, hostupdate.LogEntry{At: time.Now().UTC(), Phase: phase, Message: message})
	if len(m.state.Operation.Logs) > 200 {
		m.state.Operation.Logs = append([]hostupdate.LogEntry(nil), m.state.Operation.Logs[len(m.state.Operation.Logs)-200:]...)
	}
}

func (m *Manager) operationID() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.Operation.ID != "" {
		return m.state.Operation.ID
	}
	return randomID()
}

func (m *Manager) statePath() string { return filepath.Join(m.config.StateDir, "state.json") }
func (m *Manager) versionPath() string {
	return filepath.Join(m.config.StateDir, "version.json")
}

func (m *Manager) currentVersion() (string, error) {
	data, err := os.ReadFile(m.versionPath())
	if err == nil {
		var marker struct {
			Version string `json:"version"`
		}
		if json.Unmarshal(data, &marker) == nil && marker.Version != "" {
			return marker.Version, nil
		}
	}
	changelog, err := os.ReadFile(filepath.Join(m.config.RepoDir, "CHANGELOG.md"))
	if err != nil {
		return "", errors.New("无法确定本地当前版本")
	}
	for _, line := range strings.Split(string(changelog), "\n") {
		line = strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(line), "#"))
		if hostupdate.IsReleaseVersion(line) {
			if !strings.HasPrefix(line, "v") {
				line = "v" + line
			}
			return line, nil
		}
	}
	return "", errors.New("CHANGELOG.md 中未找到版本号")
}

func (m *Manager) writeVersion(version string) error {
	data, _ := json.MarshalIndent(struct {
		Version   string    `json:"version"`
		UpdatedAt time.Time `json:"updatedAt"`
	}{Version: version, UpdatedAt: time.Now().UTC()}, "", "  ")
	return os.WriteFile(m.versionPath(), data, 0o600)
}

func (m *Manager) loadState() error {
	data, err := os.ReadFile(m.statePath())
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("读取更新器状态：%w", err)
	}
	if err := json.Unmarshal(data, &m.state); err != nil {
		return fmt.Errorf("解析更新器状态：%w", err)
	}
	if m.state.Operation.Phase == "" {
		m.state.Operation.Phase = hostupdate.PhaseIdle
	}
	return nil
}

func (m *Manager) saveStateLocked() error {
	data, err := json.MarshalIndent(m.state, "", "  ")
	if err != nil {
		return err
	}
	temporary, err := os.CreateTemp(m.config.StateDir, ".state-*.json")
	if err != nil {
		return err
	}
	name := temporary.Name()
	defer os.Remove(name)
	if err := temporary.Chmod(0o600); err != nil {
		temporary.Close()
		return err
	}
	if _, err := temporary.Write(data); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Sync(); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	return os.Rename(name, m.statePath())
}

func (m *Manager) runCommand(dir, name string, args ...string) (string, error) {
	executable := name
	if !strings.ContainsAny(name, `/\`) {
		resolved, err := m.lookPath(name)
		if err != nil {
			return "", err
		}
		executable = resolved
	}
	command := exec.Command(executable, args...)
	command.Dir = dir
	command.Env = m.buildEnv()
	output, err := command.CombinedOutput()
	if err != nil {
		return string(output), fmt.Errorf("%s %s：%w：%s", name, strings.Join(args, " "), err, strings.TrimSpace(string(output)))
	}
	return string(output), nil
}

func (m *Manager) runPowerShell(script string, args ...string) error {
	parameters := []string{"-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script}
	parameters = append(parameters, args...)
	command := exec.Command(m.config.PowerShell, parameters...)
	command.Env = m.buildEnv()
	output, err := command.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s：%w：%s", filepath.Base(script), err, strings.TrimSpace(string(output)))
	}
	return nil
}

func (m *Manager) buildEnv() []string {
	runtimeDir := filepath.Join(m.config.RootDir, ".runtime")
	ffmpegDir := filepath.Join(runtimeDir, "ffmpeg")
	paths := []string{
		filepath.Join(runtimeDir, "gcc", "w64devkit", "bin"),
		filepath.Join(runtimeDir, "bun"),
		filepath.Join(runtimeDir, "go", "bin"),
		ffmpegDir,
	}
	if gitExe, err := m.lookPath("git"); err == nil {
		paths = append(paths, filepath.Dir(gitExe))
	}
	overrides := map[string]string{
		"PATH":                  strings.Join(paths, string(os.PathListSeparator)) + string(os.PathListSeparator) + os.Getenv("PATH"),
		"CGO_ENABLED":           "1",
		"GOCACHE":               filepath.Join(m.config.RepoDir, ".local", "cache", "go-build"),
		"GOMODCACHE":            filepath.Join(m.config.RepoDir, ".local", "cache", "go-mod"),
		"BUN_INSTALL_CACHE_DIR": filepath.Join(m.config.RepoDir, ".local", "cache", "bun"),
	}
	env := make([]string, 0, len(os.Environ())+len(overrides))
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		upper := strings.ToUpper(key)
		if strings.HasPrefix(upper, "CODEBUDDY_") || strings.HasPrefix(upper, "SANDBOX_") || strings.HasPrefix(upper, "GENIE_") || strings.HasPrefix(upper, "WORKBUDDY_") {
			continue
		}
		if _, replaced := overrides[upper]; !replaced {
			env = append(env, entry)
		}
	}
	for key, value := range overrides {
		env = append(env, key+"="+value)
	}
	return env
}

func sourcesDescription(sources hostupdate.Sources) string {
	github, image := "GitHub 直连", "ghcr.io"
	if sources.GitHubSource == "gh_proxy" {
		github = "gh-proxy.com"
	}
	if sources.ImageSource == "nju" {
		image = "ghcr.nju.edu.cn"
	}
	return github + " / " + image
}

func safeError(err error) string {
	if err == nil {
		return ""
	}
	message := strings.TrimSpace(err.Error())
	if len(message) > 1200 {
		message = message[:1200]
	}
	return message
}

func randomID() string {
	buffer := make([]byte, 12)
	if _, err := rand.Read(buffer); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buffer)
}

func cloneRelease(value *hostupdate.Release) *hostupdate.Release {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}
func cloneBackup(value *hostupdate.Backup) *hostupdate.Backup {
	if value == nil {
		return nil
	}
	cloned := *value
	cloned.Path = ""
	return &cloned
}
func cloneSources(value *hostupdate.Sources) *hostupdate.Sources {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}
func cloneProbe(value *hostupdate.SourceProbe) *hostupdate.SourceProbe {
	if value == nil {
		return nil
	}
	cloned := *value
	cloned.Checks = append([]hostupdate.Check(nil), value.Checks...)
	return &cloned
}
func cloneOperation(value hostupdate.Operation) hostupdate.Operation {
	value.Sources = cloneSources(value.Sources)
	value.Logs = append([]hostupdate.LogEntry(nil), value.Logs...)
	return value
}
