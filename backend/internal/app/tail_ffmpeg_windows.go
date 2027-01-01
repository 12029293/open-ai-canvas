//go:build windows

package app

import (
	"context"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// runTailFfmpegDetached 以 DETACHED_PROCESS 方式启动 ffmpeg（不分配控制台）。
func runTailFfmpegDetached(ffmpegBin string, args []string, output, dir string, timeout time.Duration) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, ffmpegBin, append(args, "-an", "-update", "1", "-y", output)...)
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= 0x00000008 // DETACHED_PROCESS
	cmd.Dir = dir
	cmd.Env = os.Environ()
	return cmd.CombinedOutput()
}
