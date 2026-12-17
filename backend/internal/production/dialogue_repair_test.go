package production

import (
	"strings"
	"testing"
)

func TestRepairAdaptedScriptQuotesFixesMissingQuotes(t *testing.T) {
	chapters := []string{"雨下了三天，青石巷的墙根泛出一层青苔味。\n\n陈砚说：「钟没坏，是有人把它停下的。」\n\n老太太凑近玻璃门：「别修。等老二回来。」"}
	shots := []ScriptShot{
		{Speaker: "旁白", Dialogue: "我修的每件旧物，都记得主人死前那一分钟。", SourceQuote: "原文没有的一句", Action: "镜头推近"},
		{Speaker: "陈砚", Dialogue: "钟没坏，是有人把它停下的。", SourceQuote: "", Action: "放下钟"},
		{Speaker: "瓷片行家", Dialogue: "一万二，你转手，净赚一万一千九百五。", SourceQuote: "瞎写的出处", Action: "掏钱"},
	}
	repaired, changed := RepairAdaptedScriptQuotes(chapters, shots)
	if changed != 3 {
		t.Fatalf("changed = %d, want 3", changed)
	}
	if got := repaired[0].SourceQuote; !strings.Contains(chapters[0], got) || got != "雨下了三天，青石巷的墙根泛出一层青苔味。" {
		t.Fatalf("narration quote = %q", got)
	}
	if got := repaired[1].SourceQuote; got != "钟没坏，是有人把它停下的。" {
		t.Fatalf("dialogue quote = %q", got)
	}
	if got := repaired[1].Dialogue; got != "钟没坏，是有人把它停下的。" {
		t.Fatalf("matching dialogue should be kept, got %q", got)
	}
	if got := repaired[2].SourceQuote; got == "" || !strings.Contains(strings.Join(chapters, "\n"), got) {
		t.Fatalf("invented line quote = %q", got)
	}
	selected, missing := CheckAdaptedDialogueSources(chapters, repaired)
	if missing != nil || selected != 3 {
		t.Fatalf("selected = %d, missing = %v", selected, missing)
	}
}
