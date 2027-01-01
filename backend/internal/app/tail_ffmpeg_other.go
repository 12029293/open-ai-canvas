//go:build !windows

package app

import (
	"os/exec"
	"time"
)

func runTailFfmpegDetached(ffmpegBin string, args []string, output, dir string, timeout time.Duration) ([]byte, error) {
	return runTailFfmpegViaCmd(ffmpegBin, args, output, dir, timeout)
}
