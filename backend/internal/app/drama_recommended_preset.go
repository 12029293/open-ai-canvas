package app

import (
	"slices"

	"yingce/backend/internal/model"
	"yingce/backend/internal/production"
)

type DramaRecommendedSettingsPreset struct {
	ID          string                   `json:"id"`
	Name        string                   `json:"name"`
	Description string                   `json:"description"`
	Settings    DramaRecommendedSettings `json:"settings"`
}

type DramaRecommendedSettings struct {
	EpisodeSeconds     int                           `json:"episodeSeconds"`
	NovelDialogueMode  string                        `json:"novelDialogueMode"`
	EpisodeMode        string                        `json:"episodeMode"`
	ChaptersPerEpisode int                           `json:"chaptersPerEpisode"`
	MediaMode          string                        `json:"mediaMode"`
	ReviewMode         string                        `json:"reviewMode"`
	SoundMode          string                        `json:"soundMode"`
	VideoContinuity    string                        `json:"videoContinuity"`
	Storyboard         production.StoryboardSettings `json:"storyboard"`
	BibleSkill         *DramaSkillRef                `json:"bibleSkill,omitempty"`
	PlanSkill          *DramaSkillRef                `json:"planSkill,omitempty"`
	ScriptSkill        *DramaSkillRef                `json:"scriptSkill,omitempty"`
	PromptSkill        *DramaSkillRef                `json:"promptSkill,omitempty"`
}

const (
	RecommendedPlanSkillID          = "shuohao-drama-factory"
	RecommendedBibleSkillID         = "shuohao-drama-factory"
	RecommendedScriptSkillID        = "cinematic-director-kit"
	RecommendedPromptSkillID        = "yingce-production-kit"
	RecommendedDirectorAgentSkillID = "cinematic-director-kit"
	recommendedPromptSkillPath      = "muse/muse-video-prompt-spec-v2.md"
)

func (s *Service) RecommendedDramaSettingsPreset(userID string) (DramaRecommendedSettingsPreset, error) {
	catalog := s.skillDomain()
	if err := catalog.RequireSkillAccess(userID); err != nil {
		return DramaRecommendedSettingsPreset{}, err
	}
	preset := defaultDramaSettingsPreset()
	ref := func(skillID, path string) *DramaSkillRef {
		skill, err := s.repo.Skill(skillID)
		if err != nil || skill.Status != model.SkillStatusEnabled || (skill.IsPrivate && skill.OwnerID != userID) {
			return nil
		}
		reader, err := catalog.OpenWritingSkill(userID, skillID, skill.CurrentVersionID)
		if err != nil || !slices.Contains(reader.Paths, path) {
			return nil
		}
		return &DramaSkillRef{SkillID: skillID, SkillName: skill.Name, Path: path}
	}
	preset.Settings.PlanSkill = ref(RecommendedPlanSkillID, "references/outline-pass.md")
	preset.Settings.BibleSkill = ref(RecommendedBibleSkillID, "references/characters-pass.md")
	preset.Settings.ScriptSkill = ref(RecommendedScriptSkillID, "references/blocking-and-staging.md")
	preset.Settings.PromptSkill = ref(RecommendedPromptSkillID, recommendedPromptSkillPath)
	return preset, nil
}

func defaultDramaSettingsPreset() DramaRecommendedSettingsPreset {
	return DramaRecommendedSettingsPreset{
		ID:          "dialogue-driven",
		Name:        "自然叙事 · 智能分段",
		Description: "按行动和结果推进剧情，给关键反应留出时间。换场另起一段，同场按完整镜头和模型可用时长分段。",
		Settings: DramaRecommendedSettings{
			EpisodeSeconds:     85,
			NovelDialogueMode:  production.NovelDialogueAdapted,
			EpisodeMode:        DramaEpisodeModeChapter,
			ChaptersPerEpisode: 1,
			MediaMode:          DramaMediaManual,
			ReviewMode:         DramaReviewEvery,
			SoundMode:          production.SoundOnSet,
			VideoContinuity:    DramaContinuityScene,
			Storyboard: production.StoryboardSettings{
				SegmentMode:  production.SegmentAuto,
				Pacing:       production.PacingStandard,
				Dialogue:     production.DialogueCustom,
				SpeechRate:   4,
				LineSeconds:  4.5,
				LineMaxRunes: 16,
				LinePauseMs:  500,
				Performance:  5,
				CameraMotion: 3,
			}.Normalized(),
		},
	}
}

func (preset DramaRecommendedSettingsPreset) NewCreationRequest() CreateDramaRequest {
	settings := preset.Settings
	return CreateDramaRequest{
		EpisodeMode: settings.EpisodeMode,
		Settings: DramaSettings{
			Settings: production.Settings{
				EpisodeSeconds:    settings.EpisodeSeconds,
				NovelDialogueMode: settings.NovelDialogueMode,
				Storyboard:        settings.Storyboard,
			},
			ChaptersPerEpisode: settings.ChaptersPerEpisode,
			MediaMode:          settings.MediaMode,
			ReviewMode:         settings.ReviewMode,
			SoundMode:          settings.SoundMode,
			VideoContinuity:    settings.VideoContinuity,
			BibleSkill:         settings.BibleSkill,
			PlanSkill:          settings.PlanSkill,
			ScriptSkill:        settings.ScriptSkill,
			PromptSkill:        settings.PromptSkill,
		},
	}
}

func NewDramaEstimateRequest() DramaEstimateRequest {
	defaults := defaultDramaSettingsPreset().NewCreationRequest()
	return DramaEstimateRequest{EpisodeMode: defaults.EpisodeMode, Settings: defaults.Settings}
}
