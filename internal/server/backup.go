package server

import (
	"crypto/sha256"
	"crypto/subtle"
	"eir/internal/backup"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// The bearer is held only in page memory. Browsers never attach it on their
// own, so cross-origin forms cannot submit authenticated changes.
func (s *Server) backupRoutes(m *http.ServeMux) {
	const base = "/api/v1/backups/"
	var mu sync.Mutex
	sessions := map[string]time.Time{}
	attempts := rate.NewLimiter(rate.Every(12*time.Second), 5)
	b := s.Backup
	m.HandleFunc("POST "+base+"unlock", func(w http.ResponseWriter, r *http.Request) {
		if b == nil || s.BackupPassword == "" {
			respond(w, 503, map[string]string{"error": "请配置 EIR_BACKUP_ADMIN_PASSWORD 和备份卷后重启服务"})
			return
		}
		if !attempts.Allow() {
			respond(w, 429, map[string]string{"error": "尝试过于频繁，请稍后重试"})
			return
		}
		var in struct {
			Password string `json:"password"`
		}
		if !decode(w, r, &in) {
			return
		}
		a, expected := sha256.Sum256([]byte(in.Password)), sha256.Sum256([]byte(s.BackupPassword))
		if subtle.ConstantTimeCompare(a[:], expected[:]) != 1 {
			respond(w, 401, map[string]string{"error": "管理口令错误"})
			return
		}
		mu.Lock()
		defer mu.Unlock()
		for t, expiry := range sessions {
			if time.Now().After(expiry) {
				delete(sessions, t)
			}
		}
		token := ID() + ID()
		sessions[token] = time.Now().Add(15 * time.Minute)
		respond(w, 200, map[string]string{"token": token})
	})
	routes := http.NewServeMux()
	m.HandleFunc(base, func(w http.ResponseWriter, r *http.Request) {
		token, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		mu.Lock()
		valid := bearer && time.Now().Before(sessions[token])
		if valid && r.Method == "POST" && r.URL.Path == base+"lock" {
			delete(sessions, token)
			mu.Unlock()
			w.WriteHeader(204)
			return
		}
		mu.Unlock()
		if !valid {
			respond(w, 401, map[string]string{"error": "请重新解锁备份管理"})
			return
		}
		routes.ServeHTTP(w, r)
	})
	result := func(w http.ResponseWriter, v any, e error) {
		if e != nil {
			// Never expose underlying driver, network, path or credential errors.
			msg := "备份操作失败，请检查配置和服务状态"
			var safe backup.UserError
			if errors.As(e, &safe) {
				msg = safe.Error()
			}
			bad(w, msg)
			return
		}
		if v == nil {
			w.WriteHeader(204)
			return
		}
		respond(w, 200, v)
	}
	routes.HandleFunc("GET "+base+"status", func(w http.ResponseWriter, r *http.Request) { v, e := b.Status(r.Context()); result(w, v, e) })
	routes.HandleFunc("POST "+base+"key", func(w http.ResponseWriter, r *http.Request) {
		data, e := b.Generate(r.Context())
		if e != nil {
			result(w, nil, e)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="eir-recovery.key"`)
		w.Write(data)
	})
	routes.HandleFunc("POST "+base+"activate", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Digest string `json:"digest"`
		}
		if decode(w, r, &in) {
			result(w, nil, b.Activate(r.Context(), in.Digest))
		}
	})
	routes.HandleFunc("POST "+base+"preview", func(w http.ResponseWriter, r *http.Request) {
		var rule backup.Schedule
		if decode(w, r, &rule) {
			v, e := rule.Next(time.Now())
			result(w, v, e)
		}
	})
	for _, name := range []string{"test", "targets"} {
		routes.HandleFunc("POST "+base+name, func(w http.ResponseWriter, r *http.Request) {
			var in backup.Input
			if !decode(w, r, &in) {
				return
			}
			if name == "test" {
				result(w, nil, b.Test(r.Context(), in))
			} else {
				result(w, nil, b.Save(r.Context(), in))
			}
		})
	}
	routes.HandleFunc("DELETE "+base+"targets/{id}", func(w http.ResponseWriter, r *http.Request) { result(w, nil, b.Delete(r.Context(), r.PathValue("id"))) })
	routes.HandleFunc("POST "+base+"run", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			ID string `json:"id"`
		}
		if decode(w, r, &in) {
			result(w, nil, b.Queue(r.Context(), in.ID))
		}
	})
	routes.HandleFunc("GET "+base+"targets/{id}/history", func(w http.ResponseWriter, r *http.Request) {
		offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
		v, e := b.History(r.Context(), r.PathValue("id"), max(offset, 0))
		result(w, json.RawMessage(v), e)
	})
	routes.HandleFunc("POST "+base+"targets/{id}/verify", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Snapshot string `json:"snapshot"`
			Proof    string `json:"proof"`
		}
		if decode(w, r, &in) {
			result(w, nil, b.Verify(r.Context(), r.PathValue("id"), in.Snapshot, in.Proof))
		}
	})
}
