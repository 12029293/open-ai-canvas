package capability

import "testing"

func TestVideoDurationPatchSyncsContractAndMirror(t *testing.T) {
	registry := BuiltinRegistry()
	video, ok := registry.Resolve("video")
	if !ok {
		t.Fatal("video descriptor missing")
	}
	node := map[string]any{"type": "video", "metadata": video.Metadata("走路")}
	if err := video.ApplyPatch(node, map[string]any{"durationSeconds": 7.0}); err != nil {
		t.Fatal(err)
	}
	meta := node["metadata"].(map[string]any)
	if meta["seconds"] != "7" {
		t.Fatalf("expected mirror seconds='7', got %#v", meta["seconds"])
	}
	spec := meta["generationSpec"].(map[string]any)
	options := spec["options"].(map[string]any)
	if options["durationSeconds"] != 7.0 {
		t.Fatalf("expected contract durationSeconds=7, got %#v", options["durationSeconds"])
	}
	for _, bad := range []any{0.0, -1.0, 90.0} {
		if err := video.ValidatePatch(map[string]any{"durationSeconds": bad}); err == nil {
			t.Fatalf("expected invalid duration rejected: %v", bad)
		}
	}
	image, _ := registry.Resolve("image")
	if err := image.ValidatePatch(map[string]any{"durationSeconds": 7.0}); err == nil {
		t.Fatal("image node must not accept durationSeconds")
	}
}
