package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/production"
)

func TestRepairAdaptedScriptQuotesKeepsEpisodeMoving(t *testing.T) {
	const owner, chapterText = "usr-drama", "雨下了三天，青石巷的墙根泛出一层青苔味。\n\n陈砚把最后一只碗扣进棉布。「钟没坏。」陈砚说。"
	service, fake := newDramaTestService(t)
	settings := DramaSettings{EpisodeMode: DramaEpisodeModeChapter, ChaptersPerEpisode: 1, Models: fakeDramaModels, MediaMode: DramaMediaManual}
	settings.EpisodeSeconds, settings.NovelDialogueMode = 60, production.NovelDialogueAdapted
	settings.Storyboard.SegmentMode, settings.Storyboard.SegmentSeconds = production.SegmentFixed, 5
	summary, err := service.CreateDrama(owner, CreateDramaRequest{Name: "修复出处", Settings: settings, Chapters: []DramaChapterInput{{Title: "第一章", Text: chapterText}}})
	if err != nil {
		t.Fatal(err)
	}
	project := &summary.Project
	row, err := service.repo.DramaProduction(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	run := lateAssetRun(service, project, row)
	episodes, err := service.repo.DramaEpisodes(project.ID)
	if err != nil || len(episodes) != 1 {
		t.Fatalf("episodes = %d, %v", len(episodes), err)
	}
	episode := &episodes[0]
	if err := service.repo.ClearDramaEpisodeErrors(project.ID, nil); err != nil {
		t.Fatal(err)
	}
	job := &model.DramaJob{ID: newID(), ProjectID: project.ID, Kind: model.DramaJobScript, EpisodeID: episode.ID, Status: model.DramaJobFailed, TaskID: "", Attempt: 0, PayloadJSON: `{"revision":1,"novelDialogueMode":"adapted"}`}
	script := `{"shots":[{"scene":"巷口","speaker":"旁白","dialogue":"我修的每件旧物，都记得主人死前那一分钟。","action":"雨落青石","durationSeconds":5,"sourceQuote":"不存在"},{"scene":"铺内","speaker":"陈砚","dialogue":"钟没坏。","action":"扣碗","durationSeconds":5,"sourceQuote":""}]}`
	encoded, _ := json.Marshal(map[string]string{"text": script})
	task := &model.Task{ID: "task-quote", ResultJSON: string(encoded), Status: model.TaskStatusSucceeded, CreatedAt: time.Now()}
	if err := fake.db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	current, err := service.repo.DramaEpisode(project.ID, episode.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.repo.ClearDramaEpisodeErrors(project.ID, nil); err != nil {
		t.Fatal(err)
	}
	if err := fake.db.Model(&model.DramaEpisode{}).Where("id = ?", episode.ID).Update("stage", model.DramaEpisodeScript).Error; err != nil {
		t.Fatal(err)
	}
	current, err = service.repo.DramaEpisode(project.ID, episode.ID)
	if err != nil {
		t.Fatal(err)
	}
	job.PayloadJSON = `{"revision":` + jsonInt(current.Revision) + `,"novelDialogueMode":"adapted"}`
	job.Error = "database is locked"
	job.StartedAt, job.FinishedAt = nil, nil
	if err := fake.db.Create(job).Error; err != nil {
		t.Fatal(err)
	}
	// 调度器把数据库锁导致的提交失败重新排队，之后用新任务拿到模型输出并通过修复落库。
	if err := run.requeueScriptJobsWithoutTask(); err != nil {
		t.Fatal(err)
	}
	requeued, err := service.repo.DramaJob(project.ID, job.ID)
	if err != nil || requeued.Status != model.DramaJobQueued || requeued.Error != "" {
		t.Fatalf("requeued job = %+v, %v", requeued, err)
	}
	bumped, err := service.repo.DramaEpisode(project.ID, episode.ID)
	if err != nil {
		t.Fatal(err)
	}
	job.Status, job.TaskID, job.Attempt = model.DramaJobRunning, "task-quote", 1  // TaskID 非空：修复分支生效
	job.StartedAt, job.FinishedAt, job.Error = nil, nil, ""
	job.CostMicrocredits = 0
	applyErr := run.applyScript(job, task)
	if applyErr != nil {
		t.Fatalf("applyScript after repair = %v; revision=%d stage=%q mode=%q", applyErr, bumped.Revision, bumped.Stage, bumped.NovelDialogueMode)
	}
	after, err := service.repo.DramaEpisode(project.ID, episode.ID)
	if err != nil || after.Stage != model.DramaEpisodePrompts || after.Error != "" {
		t.Fatalf("episode after repair = %+v, %v", after, err)
	}
	shots, err := service.repo.DramaShots(episode.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err != nil || len(shots) != 2 {
		t.Fatalf("shots = %d, %v", len(shots), err)
	}
	for _, shot := range shots {
		if strings.TrimSpace(shot.SourceQuote) == "" || !strings.Contains(chapterText, shot.SourceQuote) {
			t.Fatalf("shot sourceQuote = %q", shot.SourceQuote)
		}
	}
	if got := shots[0].Dialogue; !strings.Contains(chapterText, got) {
		t.Fatalf("narration was not replaced by original sentence: %q", got)
	}
	if got := shots[1].Dialogue; strings.TrimSpace(got) == "" || !strings.Contains(chapterText, "钟没坏") {
		t.Fatalf("dialogue = %q", got)
	}
}

func jsonInt(value int64) string {
	encoded, _ := json.Marshal(value)
	return string(encoded)
}
