package app

import (
	"strings"
	"testing"

	"yingce/backend/internal/protocol"
)

func TestFreePixelImageSizeInfersRatioWhenPresetMissing(t *testing.T) {
	profile := DefaultModelCapabilityConfigForModel("openai-image", "free-pixel-model").Image
	profile.Parameters = []protocol.ImageParameter{
		{Name: "size", Label: "尺寸", Type: "string", Default: "auto", Encoding: "pixels"},
		{Name: "imageResolution", Label: "分辨率", Type: "string", Values: []any{"1k"}, Default: "1k"},
	}
	profile.Size = ImageSizeConfig{
		Parameter: "size", Values: []string{}, Default: "auto",
		Presets: []ImageSizePreset{{Tier: "1k", Ratio: "16:9", Size: "1792x1008", Width: 1792, Height: 1008}},
	}
	config := providerConfig{
		InterfaceType:   "openai-image",
		Size:            "21:9",
		ImageResolution: "1k",
		ImageParameters: map[string]any{"size": "21:9", "imageResolution": "1k"},
	}
	if err := applyImageParameterValues(&config, profile); err != nil {
		t.Fatalf("free pixel ratio should infer pixel size instead of failing: %v", err)
	}
	if strings.Contains(config.Size, ":") || !strings.Contains(config.Size, "x") {
		t.Fatalf("expected WxH pixel size, got %q", config.Size)
	}
	if config.ImageParameters["size"] != config.Size {
		t.Fatalf("expected encoded pixel size in ImageParameters, got %#v", config.ImageParameters["size"])
	}
}

func TestFixedPixelEnumStillRejectsUndeclaredRatio(t *testing.T) {
	profile := DefaultModelCapabilityConfigForModel("openai-image", "enum-pixel-model").Image
	profile.Parameters = []protocol.ImageParameter{
		{Name: "size", Label: "尺寸", Type: "string", Values: []any{"16:9"}, Default: "16:9", Encoding: "pixels"},
		{Name: "imageResolution", Label: "分辨率", Type: "string", Values: []any{"1k"}, Default: "1k"},
	}
	profile.Size = ImageSizeConfig{
		Parameter: "size", Values: []string{"16:9"}, Default: "16:9",
		Presets: []ImageSizePreset{{Tier: "1k", Ratio: "16:9", Size: "1792x1008", Width: 1792, Height: 1008}},
	}
	config := providerConfig{
		InterfaceType:   "openai-image",
		Size:            "3:2",
		ImageResolution: "1k",
		ImageParameters: map[string]any{"size": "3:2", "imageResolution": "1k"},
	}
	err := applyImageParameterValues(&config, profile)
	if err == nil {
		t.Fatal("fixed enum field must not accept inferred pixels outside its declared values")
	}
}
