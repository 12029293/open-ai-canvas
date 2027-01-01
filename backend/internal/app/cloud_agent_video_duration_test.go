package app

import (
	"testing"

	"yingce/backend/internal/canvas/capability"
)

func TestCloudAgentCanvasOpsSetVideoDurationSeconds(t *testing.T) {
	s, _, _ := agentMediaFixture(t)
	canvas, err := s.repo.CanvasProjectForUser("user", "agent-canvas")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := creationDocument(canvas.PayloadJSON)
	if err != nil {
		t.Fatal(err)
	}
	call := cloudAgentCall{ID: "video-duration"}
	call.Function.Name = "canvas_apply_ops"
	call.Function.Arguments = `{"snapshotHash":"` + cloudAgentCanvasHash(doc) + `","ops":[` +
		`{"type":"add_node","id":"vid-1","nodeType":"video","title":"S01 · 7秒","content":"镜头向前推","patch":{"durationSeconds":7}},` +
		`{"type":"update_node","id":"vid-1","patch":{"durationSeconds":5}}` +
		`]}`
	plan, err := prepareCloudAgentCanvasMutation(s.repo, "user", "agent-canvas", call)
	if err != nil {
		t.Fatalf("prepare failed: %v", err)
	}
	nodes := creationMaps(plan.Document["nodes"])
	node := cloudAgentNodeByID(nodes, "vid-1")
	if node == nil {
		t.Fatalf("added node not found in %v", plan.Document["nodes"])
	}
	meta := node["metadata"].(map[string]any)
	if stringValue(meta["seconds"]) != "5" {
		t.Fatalf("expected metadata.seconds='5', got %#v", meta["seconds"])
	}
	spec := meta["generationSpec"].(map[string]any)
	if spec["options"].(map[string]any)["durationSeconds"] != 5.0 {
		t.Fatalf("expected options.durationSeconds=5, got %#v", spec["options"])
	}
	videoCap, _ := capability.BuiltinRegistry().Resolve("video")
	projected, err := cloudAgentProjectNodeFields(node, meta, videoCap, videoCap.DetailFields, 1000, true, 0)
	if err != nil {
		t.Fatal(err)
	}
	if projected["durationSeconds"] != 5.0 {
		t.Fatalf("expected projected durationSeconds=5, got %#v", projected["durationSeconds"])
	}
}
