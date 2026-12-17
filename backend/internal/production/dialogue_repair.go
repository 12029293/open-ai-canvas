package production

import (
	"strings"
	"unicode/utf8"
)

// RepairAdaptedScriptQuotes 在改编台词只是“出处对不上原文”或“旁白写了原文没有的句子”时，保留模型已写好的镜头：
// 旁白（以及改写得过头的台词）换成原文里的句子，每个镜头的 sourceQuote 对到最相近的原文片段上。
// 返回修复后的镜头与修复数量；没有任何镜头需要修复时返回 false。
func RepairAdaptedScriptQuotes(chapters []string, shots []ScriptShot) ([]ScriptShot, int) {
	segments := dialogueSegments(chapters)
	if len(segments) == 0 {
		return shots, 0
	}
	repaired := append([]ScriptShot(nil), shots...)
	changed := 0
	for index := range repaired {
		shot := &repaired[index]
		quote := strings.TrimSpace(shot.SourceQuote)
		if dialogueKey(shot.Dialogue) != "" && dialogueKey(quote) != "" && utf8.RuneCountInString(quote) <= 300 && quoteInChapters(chapters, quote) {
			continue
		}
		best := bestDialogueSegment(segments, shot.Dialogue)
		original := shot.Dialogue
		if IsNarrator(shot.Speaker) {
			shot.Dialogue = best.Text
		} else if _, _, ok := strings.Cut(best.Key, dialogueKey(original)); !ok {
			shot.Dialogue = best.Text
		}
		shot.SourceQuote = best.Quote
		if shot.Dialogue != original || shot.SourceQuote != quote {
			changed++
		}
	}
	return repaired, changed
}

func quoteInChapters(chapters []string, quote string) bool {
	for _, chapter := range chapters {
		if strings.Contains(chapter, quote) {
			return true
		}
	}
	return false
}

type dialogueSegment struct {
	Quote string // 原文中可定位的连续片段
	Text  string
	Key   string
}

// dialogueSegments 按原文顺序切出所有可说的句子：引号内的话，以及引号外按句读切分的叙述。
func dialogueSegments(chapters []string) []dialogueSegment {
	var segments []dialogueSegment
	add := func(quote, text string) {
		quote = strings.TrimSpace(quote)
		text = strings.TrimSpace(text)
		if key := dialogueKey(text); key != "" && utf8.RuneCountInString(quote) > 0 && utf8.RuneCountInString(quote) <= 300 {
			segments = append(segments, dialogueSegment{Quote: quote, Text: text, Key: key})
		}
	}
	for _, chapter := range chapters {
		position := 0
		for _, span := range novelQuotes.FindAllStringIndex(chapter, -1) {
			for _, sentence := range splitNarration(chapter[position:span[0]]) {
				add(sentence, trimNarrationPunct(sentence))
			}
			quoted := chapter[span[0]:span[1]]
			inner := quoted
			if runes := []rune(quoted); len(runes) >= 2 {
				inner = string(runes[1 : len(runes)-1])
			}
			add(inner, inner)
			position = span[1]
		}
		for _, sentence := range splitNarration(chapter[position:]) {
			add(sentence, trimNarrationPunct(sentence))
		}
	}
	return segments
}

func splitNarration(text string) []string {
	var out []string
	var current strings.Builder
	flush := func() {
		if sentence := strings.TrimSpace(current.String()); sentence != "" {
			out = append(out, sentence)
		}
		current.Reset()
	}
	current.Reset()
	for _, line := range strings.Split(text, "\n") {
		for _, r := range line {
			if r == '。' || r == '！' || r == '？' || r == '!' || r == '?' || r == '…' || r == '；' || r == ';' {
				if r == '…' && strings.HasSuffix(strings.TrimSpace(current.String()), "…") {
					continue
				}
				current.WriteRune(r)
				flush()
				continue
			}
			current.WriteRune(r)
		}
		flush()
	}
	return out
}

func trimNarrationPunct(text string) string {
	return strings.Trim(strings.TrimSpace(text), "，。、；;：: ")
}

func bestDialogueSegment(segments []dialogueSegment, dialogue string) dialogueSegment {
	key := dialogueKey(dialogue)
	runes := []rune(key)
	best, bestScore := segments[0], -1.0
	for _, segment := range segments {
		score := diceScore(runes, []rune(segment.Key))
		if score > bestScore {
			best, bestScore = segment, score
		}
	}
	return best
}

func diceScore(a, b []rune) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	if len(a) < 2 || len(b) < 2 {
		for _, x := range a {
			for _, y := range b {
				if x == y {
					return 1
				}
			}
		}
		return 0
	}
	counts := map[[2]rune]int{}
	for i := 0; i+1 < len(a); i++ {
		counts[[2]rune{a[i], a[i+1]}]++
	}
	common := 0
	for i := 0; i+1 < len(b); i++ {
		pair := [2]rune{b[i], b[i+1]}
		if counts[pair] > 0 {
			counts[pair]--
			common++
		}
	}
	return 2 * float64(common) / float64(len(a)+len(b)-2)
}
