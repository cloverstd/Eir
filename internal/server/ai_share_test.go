package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"

	"eir/internal/store"
)

func TestAIKeyBoundToServiceURL(t *testing.T) {
	saved := aiService{BaseURL: "https://example.test/v1", Key: "test-secret", Model: "first"}
	for _, addr := range []string{"https://other.test/v1", "https://example.test/other", "file:///tmp/file", "https://someone@example.test/v1"} {
		if _, e := mergeAIConfig(saved, aiService{BaseURL: addr}); e == nil {
			t.Fatalf("accepted %s", addr)
		}
	}
	cfg, e := mergeAIConfig(saved, aiService{BaseURL: saved.BaseURL + "/", Model: "second"})
	if e != nil || cfg.Key != saved.Key || cfg.Model != "second" {
		t.Fatal("same service update failed")
	}
}
func TestAIPosterIntegration(t *testing.T) {
	dsn := os.Getenv("EIR_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated postgres")
	}
	u, err := url.Parse(dsn)
	if err != nil || u.Hostname() != "127.0.0.1" || !strings.HasPrefix(u.Path, "/eir_test_") {
		t.Fatal("requires loopback eir_test_* database")
	}
	ctx := context.Background()
	db, e := store.Open(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer db.DB.Close()
	if e = db.Migrate(ctx); e != nil {
		t.Fatal(e)
	}
	member, other := ID(), ID()
	insert := func(sql string, args ...any) {
		t.Helper()
		if _, e := db.DB.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	insert("INSERT INTO members(id,name) VALUES($1,'分享甲'),($2,'分享乙')", member, other)
	defer db.DB.Exec(ctx, "DELETE FROM members WHERE id IN ($1,$2)", member, other)
	insert("UPDATE members SET sex='female', birth_month='1990-02' WHERE id=$1", member)
	insert(`INSERT INTO manual_observations(member_id,kind,value,unit,measured_at,notes)
 SELECT $1,'waist',80+n/100.0,'cm','2026-01-01T16:00Z'::timestamptz+n*interval '1 minute','private note' FROM generate_series(0,101)n`, member)
	insert(`INSERT INTO manual_observations(member_id,kind,value,unit,measured_at) VALUES ($1,'waist',999,'cm','2026-01-01T15:59Z'),($1,'waist',999,'cm','2026-01-02T16:00Z'),($2,'waist',999,'cm','2026-01-01T16:00Z'),($1,'weight',999,'kg','2026-01-01T16:00Z')`, member, other)
	var chats, profiles, images, readings atomic.Int32
	var failNext atomic.Bool
	png := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9S8AAAAASUVORK5CYII="
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer synthetic" {
			t.Error("missing test credential")
		}
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"mock-model"}]}`)
		case "/v1/chat/completions", "/v1/images/generations":
			var payload struct {
				Model, Prompt string
				Reasoning     string `json:"reasoning_effort"`
				Temperature   *float64
				TopP          *float64 `json:"top_p"`
				Messages      []struct{ Content string }
			}
			if e := json.NewDecoder(r.Body).Decode(&payload); e != nil {
				t.Error(e)
				return
			}
			text := payload.Prompt
			if len(payload.Messages) > 0 {
				text = payload.Messages[1].Content
			}
			if strings.Contains(text, "private note") || strings.Contains(text, member) || strings.Contains(text, "分享甲") {
				t.Error("identifying data disclosed")
			}
			if payload.Model == "override" && (strings.Contains(text, "999") || strings.Contains(text, " kg")) {
				t.Error("selection leaked")
			}
			if len(payload.Messages) > 0 {
				if payload.Reasoning != "high" || payload.Temperature == nil || *payload.Temperature != 0 || payload.TopP == nil || *payload.TopP != 0.8 || !strings.Contains(payload.Messages[0].Content, "分析偏好") {
					t.Error("missing analysis options")
				}
				if strings.Contains(text, "性别：") {
					if !strings.Contains(text, "female；年龄：约35") || strings.Contains(text, "1990") {
						t.Error("incorrect private age context")
					}
					profiles.Add(1)
					respond(w, 200, map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": "waist"}}}})
					return
				}
				if !strings.Contains(text, "重点解读指标：waist") {
					t.Error("missing profile focus")
				}
				chats.Add(1)
				readings.Add(int32(strings.Count(text, " waist ")))
				respond(w, 200, map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": `{"positive":"区间内有持续记录。","attention":"请结合更多记录观察。","prompt":"清晨的水彩花园"}`}}}})
			} else {
				if !strings.Contains(text, "插画偏好") || strings.Contains(text, "分析偏好") || strings.Contains(text, "female") || strings.Contains(text, "约35") || strings.Contains(text, "1990") || payload.Temperature != nil || payload.TopP != nil || payload.Reasoning != "" {
					t.Error("incorrect image context")
				}
				images.Add(1)
				if payload.Model == "override" && strings.Count(text, " waist ") != 102 {
					t.Error("incomplete image prompt")
				}
				if failNext.Swap(false) {
					w.WriteHeader(503)
					return
				}
				respond(w, 200, map[string]any{"data": []any{map[string]string{"b64_json": png}}})
			}
		default:
			t.Error("wrong provider path")
			w.WriteHeader(404)
		}
	}))
	defer mock.Close()
	app := New(db, "http://localhost", t.TempDir(), "../../web/dist")
	handler := app.Handler()
	request := func(method, path string, body any, status int) []byte {
		t.Helper()
		b, _ := json.Marshal(body)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(method, "/api/v1/ai/"+path, bytes.NewReader(b)))
		if w.Code != status {
			t.Fatalf("%s got %d: %s", path, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	// Restore any settings from other fixtures sharing this isolated database.
	for _, role := range []string{"text", "image"} {
		prev, e := app.savedAI(ctx, role)
		if e != nil {
			t.Fatal(e)
		}
		defer db.DB.Exec(ctx, "UPDATE ai_services SET base_url=$2,api_key=$3,model=$4,extra_prompt=$5,reasoning_effort=$6,temperature=$7,top_p=$8 WHERE role=$1", role, prev.BaseURL, prev.Key, prev.Model, prev.ExtraPrompt, prev.Reasoning, prev.Temperature, prev.TopP)
		cfg := aiService{BaseURL: mock.URL + "/v1", Key: "synthetic", Model: "mock-model"}
		if role == "text" {
			temp, topP := 0.0, 0.8
			cfg.Reasoning = "high"
			cfg.Temperature = &temp
			cfg.TopP = &topP
			cfg.ExtraPrompt = "分析偏好"
		} else {
			cfg.ExtraPrompt = "插画偏好"
		}
		request("POST", "services/"+role+"/models", cfg, 200)
		request("PUT", "services/"+role, cfg, 204)
	}
	if strings.Contains(string(request("GET", "services", nil, 200)), "synthetic") {
		t.Fatal("key returned")
	}
	input := map[string]any{"size": "phone", "style": "清透水彩", "metrics": []string{"waist", "bmi"}, "from": "2026-01-02T00:00:00+08:00", "to": "2026-01-03T00:00:00+08:00", "text_model": "override", "image_model": "override"}
	request("POST", "analysis", input, 400)
	input["member_id"] = ID()
	request("POST", "analysis", input, 400)
	input["member_id"] = member
	var result struct {
		ID     string `json:"draft_id"`
		Latest map[string]posterReading
	}
	if e = json.Unmarshal(request("POST", "analysis", input, 200), &result); e != nil || len(result.Latest) != 1 || result.Latest["waist"].Value != "81.01" {
		t.Fatal("incorrect latest readings", e)
	}
	failNext.Store(true)
	draft := map[string]string{"draft_id": result.ID}
	request("POST", "image", draft, 400)
	request("POST", "image", draft, 200)
	if profiles.Load() != 1 || chats.Load() != 3 || images.Load() != 2 || readings.Load() != 102 {
		t.Fatalf("unexpected call counts: %d %d %d", chats.Load(), images.Load(), readings.Load())
	}
	// Add a valid body record, a later invalid estimate and a cuff reading.
	device := ID()
	insert("INSERT INTO devices(id,name,address) VALUES($1,'synthetic device',$2)", device, device)
	defer db.DB.Exec(ctx, "DELETE FROM devices WHERE id=$1", device)
	for _, kind := range []string{"valid", "invalid", "cuff"} {
		id := ID()
		raw := "ac298069117002000540000a000000000029d51b"
		measurementKind := "body_composition"
		if kind == "cuff" {
			measurementKind = "blood_pressure"
		}
		if kind == "invalid" {
			raw = "ac290069117002000540000a000000000029d51b"
		}
		insert(`INSERT INTO measurements(id,fingerprint,device_id,user_slot,kind,device_time,measured_at,timezone,member_id,raw_data,parser_version,raw_flags)
   VALUES($1::uuid,$1::text,$2,1,$3,'fixture','2026-01-02T02:00Z','Asia/Shanghai',$4,decode($5,'hex'),'fixture',0)`, id, device, measurementKind, member, raw)
		defer db.DB.Exec(ctx, "DELETE FROM measurements WHERE id=$1", id)
		if kind == "cuff" {
			insert("INSERT INTO blood_pressure VALUES($1,118,76,64)", id)
			defer db.DB.Exec(ctx, "DELETE FROM blood_pressure WHERE measurement_id=$1", id)
		} else {
			fat := 21
			if kind == "invalid" {
				fat = 99
			}
			insert("INSERT INTO body_composition(measurement_id,measurement_session_id,weight_grams,adc_index,bmi,body_fat_pct,body_fat_status) VALUES($1::uuid,$1::text,68000,0,22.2,$2,'estimated')", id, fat)
			defer db.DB.Exec(ctx, "DELETE FROM body_composition WHERE measurement_id=$1", id)
		}
	}
	input["metrics"] = shareMetrics
	input["text_model"] = "mock-model"
	input["image_model"] = "mock-model"
	if e = json.Unmarshal(request("POST", "analysis", input, 200), &result); e != nil || len(result.Latest) != 6 || result.Latest["blood_pressure"].Value != "118/76" || result.Latest["heart_rate"].Value != "64" || result.Latest["body_fat"].Value != "21" {
		t.Fatal("six-metric reading selection failed", e)
	}
	if os.Getenv("EIR_TEST_SHARE_UI") == "1" {
		server := httptest.NewServer(handler)
		defer server.Close()
		cmd := exec.Command("node", "../../scripts/ai_share_ui_test.cjs", server.URL, member)
		if b, e := cmd.CombinedOutput(); e != nil {
			t.Fatalf("browser: %s %v", b, e)
		} else {
			t.Log(string(b))
		}
	}
}

func TestAnalyzePosterAgeReferences(t *testing.T) {
	for _, tc := range []struct {
		name, observation, prompt string
		recoverOnRetry, wantError bool
		wantCalls                 int32
	}{
		{"composition restriction", "连续记录腰围", "不标注年龄，背景为花园", false, false, 1},
		{"explicit age in composition", "连续记录腰围", "35岁的跑者", false, false, 1},
		{"ordinary place name", "连续记录腰围", "Tokyo skyline", false, false, 1},
		{"retry observation", "成员35岁", "花园", true, false, 2},
		{"persistent age", "成员35yo", "花园", false, true, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				observation := tc.observation
				if calls.Add(1) == 2 && tc.recoverOnRetry {
					observation = "连续记录腰围"
				}
				b, _ := json.Marshal(posterAnalysis{observation, "继续观察", tc.prompt})
				respond(w, 200, map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": string(b)}}}})
			}))
			defer mock.Close()
			result, err := (aiService{BaseURL: mock.URL}).analyze(context.Background(), "腰围 80 cm")
			if (err != nil) != tc.wantError || calls.Load() != tc.wantCalls {
				t.Fatalf("calls=%d err=%v", calls.Load(), err)
			}
			if !tc.wantError && (result.Positive != "连续记录腰围" || result.Prompt == "" || ageReference.MatchString(result.Prompt) || (tc.prompt == "Tokyo skyline" && result.Prompt != tc.prompt)) {
				t.Fatalf("unexpected report: %+v", result)
			}
		})
	}
}
