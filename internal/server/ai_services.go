package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

type aiService struct {
	BaseURL     string   `json:"base_url"`
	Key         string   `json:"api_key"`
	Model       string   `json:"model"`
	ExtraPrompt string   `json:"extra_prompt"`
	Reasoning   string   `json:"reasoning_effort"`
	Temperature *float64 `json:"temperature"`
	TopP        *float64 `json:"top_p"`
}

func (s *Server) aiRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/v1/ai/services", func(w http.ResponseWriter, r *http.Request) {
		s.list(w, r, "SELECT role, base_url, model, extra_prompt, reasoning_effort, temperature, top_p, api_key<>'' AS has_key FROM ai_services ORDER BY role")
	})
	m.HandleFunc("PUT /api/v1/ai/services/{role}", s.aiServiceAction)
	m.HandleFunc("POST /api/v1/ai/services/{role}/models", s.aiServiceAction)
	m.HandleFunc("POST /api/v1/ai/analysis", s.aiAnalysis)
	m.HandleFunc("POST /api/v1/ai/image", s.aiImage)
}

func mergeAIConfig(saved, edit aiService) (aiService, error) {
	edit.BaseURL = strings.TrimRight(strings.TrimSpace(edit.BaseURL), "/")
	u, e := url.Parse(edit.BaseURL)
	if e != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return edit, errors.New("请填写有效的 HTTP(S) API Base URL，包含服务所需的 /v1 路径")
	}
	if edit.Key == "" {
		if saved.BaseURL != edit.BaseURL && saved.Key != "" {
			return edit, errors.New("更改服务地址后请重新填写密钥")
		}
		edit.Key = saved.Key
	}
	edit.Model = strings.TrimSpace(edit.Model)
	return edit, nil
}

func (s *Server) aiServiceAction(w http.ResponseWriter, r *http.Request) {
	role := r.PathValue("role")
	if role != "text" && role != "image" {
		bad(w, "未知服务")
		return
	}
	var edit aiService
	if !decode(w, r, &edit) {
		return
	}
	ctx := r.Context()
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		fail(w, e)
		return
	}
	defer tx.Rollback(ctx)
	var cfg aiService
	e = tx.QueryRow(ctx, "SELECT base_url,api_key,model,extra_prompt,reasoning_effort,temperature,top_p FROM ai_services WHERE role=$1 FOR UPDATE", role).Scan(&cfg.BaseURL, &cfg.Key, &cfg.Model, &cfg.ExtraPrompt, &cfg.Reasoning, &cfg.Temperature, &cfg.TopP)
	if e != nil {
		fail(w, e)
		return
	}
	if r.Method == "PUT" || edit.BaseURL != "" {
		cfg, e = mergeAIConfig(cfg, edit)
		if e != nil {
			bad(w, e.Error())
			return
		}
	}
	if r.Method == "PUT" {
		if !slices.Contains([]string{"", "none", "minimal", "low", "medium", "high", "xhigh"}, cfg.Reasoning) || (cfg.Temperature != nil && (*cfg.Temperature < 0 || *cfg.Temperature > 2)) || (cfg.TopP != nil && (*cfg.TopP < 0 || *cfg.TopP > 1)) {
			bad(w, "请检查推理强度、温度和 Top P 范围")
			return
		}
		if role == "image" && (cfg.Reasoning != "" || cfg.Temperature != nil || cfg.TopP != nil || ageReference.MatchString(cfg.ExtraPrompt)) {
			bad(w, "生图配置仅支持不含年龄信息的额外提示词")
			return
		}
		if cfg.Model == "" {
			bad(w, "请选择默认模型")
			return
		}
		_, e = tx.Exec(ctx, "UPDATE ai_services SET base_url=$2,api_key=$3,model=$4,extra_prompt=$5,reasoning_effort=$6,temperature=$7,top_p=$8 WHERE role=$1", role, cfg.BaseURL, cfg.Key, cfg.Model, cfg.ExtraPrompt, cfg.Reasoning, cfg.Temperature, cfg.TopP)
		if e == nil {
			e = tx.Commit(ctx)
		}
		if e != nil {
			fail(w, e)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if e = tx.Commit(ctx); e != nil {
		fail(w, e)
		return
	}
	var listing struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if e = cfg.call(ctx, "models", nil, &listing); e != nil {
		bad(w, e.Error())
		return
	}
	if listing.Data == nil {
		bad(w, "模型列表缺少 data 数组，请检查 API Base URL 是否指向兼容接口")
		return
	}
	ids := []string{}
	for _, m := range listing.Data {
		if m.ID != "" {
			ids = append(ids, m.ID)
		}
	}
	slices.Sort(ids)
	respond(w, 200, slices.Compact(ids))
}

func (s *Server) savedAI(ctx context.Context, role string) (aiService, error) {
	var cfg aiService
	err := s.Store.DB.QueryRow(ctx, "SELECT base_url,api_key,model,extra_prompt,reasoning_effort,temperature,top_p FROM ai_services WHERE role=$1", role).Scan(&cfg.BaseURL, &cfg.Key, &cfg.Model, &cfg.ExtraPrompt, &cfg.Reasoning, &cfg.Temperature, &cfg.TopP)
	return cfg, err
}

// Never forward a credential or a health payload through an upstream redirect.
var aiHTTP = &http.Client{Timeout: 3 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func (cfg aiService) call(ctx context.Context, path string, payload, out any) error {
	if cfg.BaseURL == "" {
		return errors.New("请先在系统管理中配置 AI 服务")
	}
	method := http.MethodGet
	var body io.Reader
	if payload != nil {
		b, e := json.Marshal(payload)
		if e != nil {
			return errors.New("无法编码 AI 请求")
		}
		body = bytes.NewReader(b)
		method = http.MethodPost
	}
	req, e := http.NewRequestWithContext(ctx, method, cfg.BaseURL+"/"+path, body)
	if e != nil {
		return errors.New("AI 服务地址无效")
	}
	req.Header.Set("Content-Type", "application/json")
	if cfg.Key != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.Key)
	}
	resp, e := aiHTTP.Do(req)
	if e != nil {
		return errors.New("连接 AI 服务失败或超时")
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		if path == "images/generations" && (resp.StatusCode == 400 || resp.StatusCode == 413) {
			return fmt.Errorf("生图服务拒绝请求（HTTP %d），请检查模型、尺寸或缩短时间范围", resp.StatusCode)
		}
		return fmt.Errorf("AI 服务返回 HTTP %d，请检查模型、密钥和服务地址", resp.StatusCode)
	}
	const maxResponse = 32 << 20
	raw, e := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if e != nil {
		return errors.New("读取 AI 服务响应失败，请重试")
	}
	if len(raw) > maxResponse {
		return errors.New("AI 服务响应超过 32 MiB 上限")
	}
	if e = json.Unmarshal(raw, out); e != nil {
		if path == "models" {
			if bytes.HasPrefix(bytes.TrimSpace(raw), []byte("<")) {
				return errors.New("模型列表接口返回了网页，请检查 API Base URL 是否包含服务要求的路径（例如 /v1）")
			}
			return errors.New("模型列表响应格式无效，请检查 API Base URL 和服务的模型列表接口")
		}
		return fmt.Errorf("AI 接口 %s 的响应格式无效", path)
	}
	return nil
}
