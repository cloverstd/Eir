package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"eir/internal/store"
)

type shareSelection struct {
	Member     string     `json:"member_id"`
	From       *time.Time `json:"from"`
	To         *time.Time `json:"to"`
	Metrics    []string   `json:"metrics"`
	Style      string     `json:"style"`
	Size       string     `json:"size"`
	TextModel  string     `json:"text_model"`
	ImageModel string     `json:"image_model"`
}

var shareMetrics = []string{"weight", "body_fat", "bmi", "blood_pressure", "waist", "heart_rate"}
var shareStyles = []string{"日式动漫", "中国古典水墨", "清透水彩", "复古旅行海报", "运动杂志", "极简几何"}

func (sel shareSelection) valid() bool {
	if !store.UUIDPattern.MatchString(sel.Member) || len(sel.Metrics) == 0 || len(sel.Metrics) > len(shareMetrics) || !slices.Contains(shareStyles, sel.Style) || (sel.Size != "phone" && sel.Size != "square") {
		return false
	}
	if sel.From != nil && sel.To != nil && !sel.From.Before(*sel.To) {
		return false
	}
	for i, k := range sel.Metrics {
		if !slices.Contains(shareMetrics, k) || slices.Contains(sel.Metrics[:i], k) {
			return false
		}
	}
	return true
}

type posterReading struct {
	Metric string    `json:"metric"`
	At     time.Time `json:"at"`
	Value  string    `json:"value"`
	Unit   string    `json:"unit"`
}

const posterReadingsSQL = `SELECT kind, measured_at, trim_scale(value)::text ||
 CASE WHEN value_secondary IS NULL THEN '' ELSE '/' || trim_scale(value_secondary)::text END, unit
 FROM health_observations WHERE member_id=$1 AND kind=ANY($2::text[]) AND value IS NOT NULL AND measured_at IS NOT NULL
 AND (kind<>'heart_rate' OR source='device') AND (kind<>'blood_pressure' OR value_secondary IS NOT NULL)
 AND ($3::timestamptz IS NULL OR measured_at >= $3) AND ($4::timestamptz IS NULL OR measured_at < $4)
 ORDER BY measured_at,id`

type posterAnalysis struct {
	Positive  string `json:"positive"`
	Attention string `json:"attention"`
	Prompt    string `json:"prompt"`
}
type posterDraft struct {
	Prompt, Model, Size, BaseURL string
}

const analysisInstruction = "分析下方单个成员的测量记录（上海时间）。仅依据数据，引用具体日期或数值。单次测量只描述现状，证据不足就说明。不要从升降推断健康改善，不做诊断、处方或因果判断。仅返回一个 JSON 对象：positive（积极观察）和 attention（值得关注）各为最多50字的中文短句，prompt 为最多300字的无文字健康插画构图描述。"

// Reject explicit age or birth details in text intended for the shared poster.
var ageReference = regexp.MustCompile(`(?i)年龄|年齡|[岁歲]|出生|生日|生于|生於|芳龄|周龄|月龄|年生|\b(age[d]?|birthday|birth|born|dob)\b|years?[- ]old|(?:\b|[0-9])y/?o\b`)

func (cfg aiService) chat(ctx context.Context, instruction, input string) (string, error) {
	var res struct {
		Choices []struct{ Message struct{ Content string } }
	}
	payload := map[string]any{"model": cfg.Model, "messages": []map[string]string{{"role": "system", "content": strings.TrimSpace(cfg.ExtraPrompt + "\n" + instruction)}, {"role": "user", "content": input}}}
	if cfg.Reasoning != "" {
		payload["reasoning_effort"] = cfg.Reasoning
	}
	if cfg.Temperature != nil {
		payload["temperature"] = *cfg.Temperature
	}
	if cfg.TopP != nil {
		payload["top_p"] = *cfg.TopP
	}
	if err := cfg.call(ctx, "chat/completions", payload, &res); err != nil {
		return "", err
	}
	if len(res.Choices) == 0 {
		return "", errors.New("分析模型未返回内容")
	}
	content := strings.TrimSpace(res.Choices[0].Message.Content)
	return strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(content, "```json"), "```"), "```")), nil
}

func (cfg aiService) analyze(ctx context.Context, input string) (posterAnalysis, error) {
	instruction := analysisInstruction + "只写测量观察和可见景物，省略所有年龄、生日或出生年月相关内容，也不要复述这些限制。"
	for attempt := 0; attempt < 2; attempt++ {
		content, err := cfg.chat(ctx, instruction, input)
		if err != nil {
			return posterAnalysis{}, err
		}
		var result posterAnalysis
		if json.Unmarshal([]byte(content), &result) != nil || strings.TrimSpace(result.Positive) == "" || strings.TrimSpace(result.Attention) == "" || strings.TrimSpace(result.Prompt) == "" || utf8.RuneCountInString(result.Positive) > 100 || utf8.RuneCountInString(result.Attention) > 100 || utf8.RuneCountInString(result.Prompt) > 1000 {
			return posterAnalysis{}, errors.New("分析模型未返回有效的简短观察和插画提示，请重试或更换模型")
		}
		if ageReference.MatchString(result.Positive) || ageReference.MatchString(result.Attention) {
			instruction += "重新撰写两条观察，只描述记录中的测量日期和数值。"
			continue
		}
		if ageReference.MatchString(result.Prompt) {
			// The image request supplies the selected style, format and readings separately.
			result.Prompt = "以自然景物表现健康记录，主体居中，画面简洁。"
		}
		return result, nil
	}
	return posterAnalysis{}, errors.New("分析模型连续两次在观察中提及年龄相关内容，请调整分析提示词或更换模型")
}

func analyzeReadings(ctx context.Context, cfg aiService, header string, lines []string) (posterAnalysis, error) {
	// Keep every row in chronological order. Reduce only after each batch has been analyzed.
	const batch = 100
	for {
		summaries := []string{}
		for start := 0; start < len(lines); start += batch {
			part := lines[start:min(start+batch, len(lines))]
			report, e := cfg.analyze(ctx, header+"\n"+strings.Join(part, "\n"))
			if e != nil {
				return posterAnalysis{}, e
			}
			if len(lines) <= batch {
				return report, nil
			}
			summaries = append(summaries, report.Positive+"；"+report.Attention)
		}
		lines = summaries
		header = "合并各时间段的观察。" + header
	}
}
func promptLimit(model string) int {
	switch model {
	case "dall-e-2":
		return 1000
	case "dall-e-3":
		return 4000
	}
	if strings.HasPrefix(model, "gpt-image-") {
		return 32000
	}
	return 0 // Other compatible providers enforce their own limits.
}
func (s *Server) aiAnalysis(w http.ResponseWriter, r *http.Request) {
	var sel shareSelection
	if !decode(w, r, &sel) {
		return
	}
	if !sel.valid() {
		bad(w, "请选择一位成员、有效指标、风格和时间范围")
		return
	}
	ctx := r.Context()
	txt, e := s.savedAI(ctx, "text")
	if e != nil {
		fail(w, e)
		return
	}
	img, e := s.savedAI(ctx, "image")
	if e != nil {
		fail(w, e)
		return
	}
	if txt.BaseURL == "" || img.BaseURL == "" {
		bad(w, "请先在系统管理中配置两套 AI 服务")
		return
	}
	if sel.TextModel != "" {
		txt.Model = sel.TextModel
	}
	if sel.ImageModel != "" {
		img.Model = sel.ImageModel
	}
	rows, e := s.Store.DB.Query(ctx, posterReadingsSQL, sel.Member, sel.Metrics, sel.From, sel.To)
	if e != nil {
		fail(w, e)
		return
	}
	defer rows.Close()
	latest := map[string]posterReading{}
	var lines []string
	var lastAt time.Time
	zone := time.FixedZone("Asia/Shanghai", 8*3600)
	for rows.Next() {
		var p posterReading
		if e = rows.Scan(&p.Metric, &p.At, &p.Value, &p.Unit); e != nil {
			fail(w, e)
			return
		}
		lastAt = p.At
		latest[p.Metric] = p
		lines = append(lines, fmt.Sprintf("%s %s %s %s", p.At.In(zone).Format(time.RFC3339Nano), p.Metric, p.Value, p.Unit))
	}
	if e = rows.Err(); e != nil {
		fail(w, e)
		return
	}
	if len(lines) == 0 {
		bad(w, "所选成员、指标和时间范围内没有有效记录")
		return
	}
	frame := "手机竖版"
	if sel.Size == "square" {
		frame = "正方形"
	}
	header := sel.Style + "，" + frame + "；指标：" + strings.Join(sel.Metrics, ",")
	raw := header + "。创作一幅独立插画，主体居中，画面不含文字、数字或图表。\n测量记录：\n" + strings.Join(lines, "\n")
	limit := promptLimit(img.Model)
	if limit > 0 && utf8.RuneCountInString(raw) >= limit {
		bad(w, "完整记录超过当前生图模型的提示词上限，请缩短时间范围或减少指标")
		return
	}
	// Only a validated metric identifier crosses from profile-aware analysis into
	// the public report. Private free text never enters a draft or a canvas.
	var sex, age string
	e = s.Store.DB.QueryRow(ctx, `SELECT sex,coalesce(
 CASE WHEN birth_date <= $2::date THEN extract(year from age($2::date,birth_date))::int::text
 WHEN birth_date IS NULL AND birth_month <> '' AND birth_month <= to_char($2::date,'YYYY-MM') THEN '约' || extract(year from age($2::date,to_date(birth_month,'YYYY-MM')))::int::text END,'')
 FROM members WHERE id=$1`, sel.Member, lastAt.In(zone).Format("2006-01-02")).Scan(&sex, &age)
	if e != nil {
		fail(w, e)
		return
	}
	if sex != "" || age != "" {
		data, _ := json.Marshal(latest)
		focus, err := txt.chat(ctx, "结合性别、最近一次测量时的年龄及各指标最新读数，选择本次最值得关注的一个指标。只返回其英文 metric 标识符，不加标点。缺失资料不得推测。", fmt.Sprintf("性别：%s；年龄：%s\n%s", sex, age, data))
		if err != nil {
			bad(w, err.Error())
			return
		}
		if _, ok := latest[focus]; !ok {
			bad(w, "模型未返回有效的关注指标，请重试")
			return
		}
		header += "；请重点解读指标：" + focus
	}
	report, e := analyzeReadings(ctx, txt, header, lines)
	if e != nil {
		bad(w, e.Error())
		return
	}
	prompt := strings.TrimSpace(img.ExtraPrompt + "\n" + report.Prompt + "\n" + raw + "\n画面不得包含年龄、生日、出生年月或文字。")
	if limit > 0 && utf8.RuneCountInString(prompt) > limit {
		bad(w, "完整提示词超过生图模型上限，请缩短时间范围")
		return
	}
	id := ID()
	s.aiDrafts.Store(id, posterDraft{prompt, img.Model, sel.Size, img.BaseURL})
	time.AfterFunc(15*time.Minute, func() { s.aiDrafts.Delete(id) })
	respond(w, 200, map[string]any{"draft_id": id, "positive": report.Positive, "attention": report.Attention, "latest": latest})
}
func (s *Server) aiImage(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID string `json:"draft_id"`
	}
	if !decode(w, r, &in) {
		return
	}
	value, ok := s.aiDrafts.Load(in.ID)
	if !ok {
		respond(w, 410, map[string]string{"error": "本次分析已过期，请重新生成"})
		return
	}
	draft := value.(posterDraft)
	cfg, e := s.savedAI(r.Context(), "image")
	if e != nil {
		fail(w, e)
		return
	}
	if cfg.BaseURL != draft.BaseURL {
		respond(w, 410, map[string]string{"error": "生图服务地址已更改，请重新生成"})
		return
	}
	size := "1024x1024"
	if draft.Size == "phone" && draft.Model != "dall-e-2" {
		size = "1024x1536"
		if draft.Model == "dall-e-3" {
			size = "1024x1792"
		}
	}
	payload := map[string]any{"model": draft.Model, "prompt": draft.Prompt, "size": size, "n": 1}
	if draft.Model == "dall-e-2" || draft.Model == "dall-e-3" {
		payload["response_format"] = "b64_json"
	}
	var res struct {
		Data []struct {
			Base64 string `json:"b64_json"`
			URL    string `json:"url"`
		}
	}
	if e = cfg.call(r.Context(), "images/generations", payload, &res); e != nil {
		bad(w, e.Error())
		return
	}
	if len(res.Data) > 0 {
		img := res.Data[0]
		if img.Base64 != "" {
			b, e := base64.StdEncoding.DecodeString(img.Base64)
			mime := http.DetectContentType(b)
			if e == nil && (mime == "image/png" || mime == "image/jpeg" || mime == "image/webp") {
				respond(w, 200, map[string]string{"image": "data:" + mime + ";base64," + img.Base64})
				return
			}
		} else if u, e := url.Parse(img.URL); e == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil {
			respond(w, 200, map[string]string{"image": img.URL})
			return
		}
	}
	bad(w, "生图服务未返回有效图片")
}
