package app

import (
	"encoding/json"
	"strconv"
	"testing"

	"yingce/backend/internal/model"
)

func TestCloudAgentBuildBoardLocksCompactSizeAndDuration(t *testing.T) {
	s, db, _ := agentMediaFixture(t)
	rows := []any{
		map[string]any{"id": "r1", "durationSeconds": float64(5), "imageGenerationPrompt": "清晨天台", "videoMotionPrompt": "镜头缓推"},
		map[string]any{"id": "r2", "durationSeconds": float64(4), "imageGenerationPrompt": "天文馆", "videoMotionPrompt": "横移"},
	}
	doc := map[string]any{"nodes": []any{
		map[string]any{"id": "sb", "type": "script", "title": "测试", "position": map[string]any{"x": 0, "y": 0}, "width": 920, "height": 360, "metadata": map[string]any{"status": "idle", "workflowKind": "script", "storyboard": map[string]any{"rows": rows, "visibleColumns": []any{}, "referenceNodeIds": []any{}}}},
	}, "connections": []any{}}
	raw, _ := json.Marshal(doc)
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "agent-canvas").Update("payload_json", string(raw)).Error; err != nil {
		t.Fatal(err)
	}
	project, _ := s.repo.CanvasProjectForUser("user", "agent-canvas")
	current, _ := creationDocument(project.PayloadJSON)
	call := cloudAgentCall{ID: "board-size-duration"}
	call.Function.Name = "canvas_build_board"
	args, _ := json.Marshal(map[string]any{
		"snapshotHash": cloudAgentCanvasHash(current), "storyboardNodeId": "sb",
		"acts": []map[string]any{{"label": "第一幕", "rowIds": []string{"r1", "r2"}}},
	})
	call.Function.Arguments = string(args)
	policy, err := s.RuntimePolicy()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := applyCloudAgentBuildBoard(s.repo, "user", "agent-canvas", call, policy); err != nil {
		t.Fatal(err)
	}
	project, _ = s.repo.CanvasProjectForUser("user", "agent-canvas")
	after, _ := creationDocument(project.PayloadJSON)
	storyboard := cloudAgentNodeByID(creationMaps(after["nodes"]), "sb")
	table := storyboard["metadata"].(map[string]any)["storyboard"].(map[string]any)
	for index, row := range creationMaps(table["rows"]) {
		video := cloudAgentNodeByID(creationMaps(after["nodes"]), stringValue(row["videoNodeId"]))
		image := cloudAgentNodeByID(creationMaps(after["nodes"]), stringValue(row["imageNodeId"]))
		if video == nil || image == nil {
			t.Fatal("board output nodes missing")
		}
		for _, media := range []map[string]any{video, image} {
			if media["metadata"].(map[string]any)["manualSize"] != true {
				t.Fatalf("board media node missing manualSize: %#v", media["metadata"])
			}
		}
		if image["width"] != cloudAgentBoardShotWidth || image["height"] != cloudAgentBoardShotHeight {
			t.Fatalf("keyframe size changed: %v x %v", image["width"], image["height"])
		}
		wantDur := []float64{5, 4}[index]
		vm := video["metadata"].(map[string]any)
		if vm["seconds"] != strconv.Itoa(int(wantDur)) {
			t.Fatalf("video seconds = %#v, want %v", vm["seconds"], wantDur)
		}
		spec := vm["generationSpec"].(map[string]any)
		if spec["options"].(map[string]any)["durationSeconds"] != wantDur {
			t.Fatalf("options.durationSeconds = %#v, want %v", spec["options"], wantDur)
		}
	}
}

func TestCloudAgentMediaBatchInheritsNodeSeconds(t *testing.T) {
	node := map[string]any{
		"id": "v1", "type": "video", "title": "S01 · 视频",
		"metadata": map[string]any{"prompt": "推镜头", "seconds": "5", "status": "idle"},
	}
	doc := map[string]any{"nodes": []any{node}, "connections": []any{}}

	parse := func(raw string) cloudAgentMediaBatchArgs {
		var args cloudAgentMediaBatchArgs
		if err := json.Unmarshal([]byte(raw), &args); err != nil {
			t.Fatal(err)
		}
		return args
	}
	a, err := cloudAgentMediaBatchItemArgs(doc, parse(`{"mode":"video","items":[{"nodeId":"v1"}]}`), 0)
	if err != nil {
		t.Fatal(err)
	}
	if a.Duration != 5 {
		t.Fatalf("expected inherited duration 5, got %d", a.Duration)
	}

	a, err = cloudAgentMediaBatchItemArgs(doc, parse(`{"mode":"video","durationSeconds":8,"items":[{"nodeId":"v1"}]}`), 0)
	if err != nil || a.Duration != 8 {
		t.Fatalf("expected batch duration override 8, got %d (err=%v)", a.Duration, err)
	}

	a, err = cloudAgentMediaBatchItemArgs(doc, parse(`{"mode":"video","durationSeconds":8,"items":[{"nodeId":"v1","durationSeconds":4}]}`), 0)
	if err != nil || a.Duration != 4 {
		t.Fatalf("expected item duration override 4, got %d (err=%v)", a.Duration, err)
	}
}
