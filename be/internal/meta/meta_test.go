package meta

import (
	"encoding/json"
	"testing"
)

func TestEmbeddedMeta(t *testing.T) {
	if BuildID == "" || len(log.Entries) == 0 {
		t.Fatal("changelog.json must have build_id and entries")
	}
	var first struct {
		BuildID string `json:"build_id"`
	}
	_ = json.Unmarshal(log.Entries[0], &first)
	if first.BuildID != BuildID {
		t.Fatalf("newest changelog entry %q must match build_id %q", first.BuildID, BuildID)
	}
	var spec map[string]any
	if err := json.Unmarshal(OpenAPI, &spec); err != nil || spec["openapi"] != "3.1.0" {
		t.Fatalf("openapi.json invalid: %v", err)
	}
}
