package server

import (
	"eir/internal/backup"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBackupAuthorization(t *testing.T) {
	app := New(nil, "", "", "")
	h := app.Handler()
	send := func(path, body, token, origin string, want int) string {
		t.Helper()
		req := httptest.NewRequest("POST", "http://localhost/api/v1/backups/"+path, strings.NewReader(body))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(path, w.Code, w.Body.String())
		}
		if strings.Contains(w.Body.String(), "test-password") {
			t.Fatal("secret in response")
		}
		return w.Body.String()
	}
	login := `{"password":"test-password"}`
	send("unlock", login, "", "", 503)
	app.Backup = &backup.Service{}
	app.BackupPassword = "test-password"
	h = app.Handler()
	send("unlock", login, "", "http://other.invalid", 403)
	send("targets", "{}", "", "", 401)
	send("unlock", "{}", "", "", 401)
	var session struct{ Token string }
	if json.Unmarshal([]byte(send("unlock", login, "", "", 200)), &session) != nil || session.Token == "" {
		t.Fatal("no token")
	}
	send("preview", `{"mode":"daily","zone":"Asia/Shanghai","cron":"0 3 * * *"}`, session.Token, "", 200)
	send("run", "{}", session.Token, "http://other.invalid", 403)
	send("lock", "{}", session.Token, "", 204)
	send("run", "{}", session.Token, "", 401)
	for range 3 {
		send("unlock", "{}", "", "", 401)
	}
	send("unlock", "{}", "", "", 429)
}
