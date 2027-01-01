package builtin

import "embed"

// FS contains the built-in skill packages shipped with the backend.
//
// The Markdown packages live outside internal Go packages so they are easy to
// review and maintain as product content while remaining embedded in binaries.
//
//go:embed all:影策短剧制作工作流 all:curated all:导演大脑 all:烁皓短剧工厂 all:开放影视技能 all:影策制作技能
var FS embed.FS
