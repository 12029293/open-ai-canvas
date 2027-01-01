//go:build !unix

package runtime

import "os"

// Unknown process liveness is treated as active; do not reclaim another owner's directory.
func runtimeProcessAlive(int) bool                 { return true }
func directoryOwnedByCurrentUser(os.FileInfo) bool { return true }

// Windows 上 Go 对目录始终报告 0777（目录权限由 ACL 控制），无法用 POSIX 位判断私有；
// 私有性由 Windows 的 ACL 与用户配置目录本身保证。
func directoryPrivate(os.FileInfo) bool { return true }
func filePrivate(os.FileInfo) bool      { return true }
