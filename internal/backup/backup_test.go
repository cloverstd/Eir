package backup

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"eir/internal/store"
	"filippo.io/age"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/jackc/pgx/v5"
	"golang.org/x/net/webdav"
)

func must(t *testing.T, e error) {
	t.Helper()
	if e != nil {
		t.Fatal(e)
	}
}

func TestStoragePolicy(t *testing.T) {
	for _, ip := range []string{"::1", "127.0.0.1", "::ffff:127.0.0.1", "169.254.169.254", "100.100.100.200", "fe80::1", "fd00:ec2::254", "0.0.0.0", "168.63.129.16"} {
		if allowedIP(netip.MustParseAddr(ip), false) {
			t.Fatal(ip)
		}
	}
	if allowedIP(netip.MustParseAddr("1.1.1.1"), true) || !allowedIP(netip.MustParseAddr("192.168.2.1"), true) {
		t.Fatal("HTTP policy")
	}
	for _, u := range []string{"http://nas", "file:///tmp", "https://user:secret@host"} {
		if _, e := (Storage{Type: "webdav", Endpoint: u}).open(""); e == nil {
			t.Fatal(u)
		}
	}
}
func TestSchedule(t *testing.T) {
	rule := Schedule{Mode: "daily", Zone: "Asia/Shanghai", Cron: "0 3 * * *"}
	times, e := rule.Next(time.Date(2026, 12, 21, 20, 0, 0, 0, time.UTC))
	must(t, e)
	if len(times) != 3 || times[0].Day() != 23 || times[0].Hour() != 3 {
		t.Fatal(times)
	}
	rule.Cron = "0 3 30 2 *"
	if _, e = rule.Next(time.Now()); e == nil {
		t.Fatal("impossible date")
	}
	rule.Mode = "interval"
	rule.Hours = 7
	times, e = rule.Next(time.Now())
	must(t, e)
	if times[2].Sub(times[0]) != 14*time.Hour {
		t.Fatal(times)
	}
}
func TestEncryptedFormat(t *testing.T) {
	key, e := age.GenerateHybridIdentity()
	must(t, e)
	other, e := age.GenerateHybridIdentity()
	must(t, e)
	plain := bytes.Repeat([]byte("synthetic medical data"), 1000)
	data, e := encrypt(plain, key.Recipient())
	must(t, e)
	if bytes.Contains(data, plain) {
		t.Fatal("plaintext")
	}
	v, e := decrypt(data, key)
	must(t, e)
	if !bytes.Equal(v, plain) {
		t.Fatal("round trip")
	}
	if _, e = decrypt(data, other); e == nil {
		t.Fatal("wrong identity")
	}
	data[len(data)-1] ^= 1
	if _, e = decrypt(data, key); e == nil {
		t.Fatal("tamper")
	}
	pub, priv, e := ed25519.GenerateKey(nil)
	must(t, e)
	c := commit{Format: 1, ID: randomID(), Repository: randomID()}
	raw, e := c.signed(priv)
	must(t, e)
	_, e = parseCommit(raw, c.Repository, c.ID, pub)
	must(t, e)
	if _, e = parseCommit(raw, c.Repository, randomID(), pub); e == nil {
		t.Fatal("substitution")
	}
}

// Use only an explicitly supplied loopback test cluster. Never drop an existing
// database. All objects created by this test have fresh random names.
func TestBackupIntegration(t *testing.T) {
	base := os.Getenv("EIR_TEST_BACKUP_PG")
	if base == "" {
		t.Skip("set EIR_TEST_BACKUP_PG to a disposable local PostgreSQL URI")
	}
	cfg, e := pgx.ParseConfig(base)
	must(t, e)
	if cfg.Host != "127.0.0.1" || cfg.Database != "postgres" {
		t.Fatal("use a local test cluster")
	}
	ctx := context.Background()
	admin, e := pgx.Connect(ctx, base)
	must(t, e)
	t.Cleanup(func() { admin.Close(ctx) })
	newDB := func() string {
		name := "eir_test_backup_" + randomID()
		_, e := admin.Exec(ctx, "CREATE DATABASE "+name)
		must(t, e)
		t.Cleanup(func() {
			_, e := admin.Exec(ctx, "DROP DATABASE "+name)
			if e != nil {
				t.Error(e)
			}
		})
		return strings.Replace(base, "/postgres?", "/"+name+"?", 1)
	}
	dsn := newDB()
	if dsn == base {
		t.Fatal("expected /postgres? in test DSN")
	}
	db, e := store.Open(ctx, dsn)
	must(t, e)
	t.Cleanup(db.DB.Close)
	must(t, db.Migrate(ctx))
	must(t, db.Migrate(ctx))
	root := t.TempDir()
	svc := &Service{DB: db.DB, DSN: dsn, Dir: filepath.Join(root, "spool"), DocumentDir: filepath.Join(root, "documents"), FirmwareDir: filepath.Join(root, "firmwares")}
	must(t, svc.Init())
	data, e := svc.Generate(ctx)
	must(t, e)
	if svc.Activate(ctx, "bad") == nil {
		t.Fatal("accepted wrong recovery file")
	}
	must(t, svc.Activate(ctx, hash(data)))
	var rec Recovery
	must(t, json.Unmarshal(data, &rec))
	identity := filepath.Join(root, "recovery.key")
	must(t, os.WriteFile(identity, data, 0600))
	storageClient = func(bool) (*http.Client, error) { return &http.Client{Timeout: 10 * time.Second}, nil }
	defer func() { storageClient = client }()
	remoteDir := t.TempDir()
	var fail atomic.Bool
	handler := &webdav.Handler{FileSystem: webdav.Dir(remoteDir), LockSystem: webdav.NewMemLS()}
	davServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail.Load() && strings.HasSuffix(r.URL.Path, ".age") {
			w.WriteHeader(503)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer davServer.Close()
	in := Input{Config: Config{Storage: Storage{Type: "webdav", Endpoint: davServer.URL, AllowHTTP: true, Prefix: "测试/phone"}, Name: "dav", Enabled: true, Realtime: true, Schedule: Schedule{Mode: "daily", Zone: "Asia/Shanghai", Cron: "0 3 * * *"}}, Secret: "test-only"}
	targets := []Input{in}
	if secret := os.Getenv("EIR_TEST_MINIO_SECRET"); secret != "" {
		for range 2 {
			item := in
			item.Name = "s3"
			item.Secret = secret
			item.Storage = Storage{Type: "s3", Endpoint: "http://127.0.0.1:19519", Username: "eirtest", Bucket: "eir-test-" + randomID(), PathStyle: true, AllowHTTP: true}
			r, e := item.open(secret)
			must(t, e)
			_, e = r.(*bucket).c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: &item.Bucket})
			must(t, e)
			targets = append(targets, item)
		}
	}
	for _, target := range targets {
		must(t, svc.Test(ctx, target))
		must(t, svc.Save(ctx, target))
	}
	var davID string
	must(t, db.DB.QueryRow(ctx, "SELECT id::text FROM backup_targets WHERE config->>'name'='dav'").Scan(&davID))
	in.ID = davID
	in.Secret = ""
	must(t, svc.Save(ctx, in))
	exec := func(q string, args ...any) { _, e := db.DB.Exec(ctx, q, args...); must(t, e) }
	exec("INSERT INTO collectors(id) VALUES('test')")
	exec("DELETE FROM backup_changes")
	exec("UPDATE collectors SET last_seen=now(),lifecycle_state='bound'")
	var n int
	must(t, db.DB.QueryRow(ctx, "SELECT count(*) FROM backup_changes").Scan(&n))
	if n != 0 {
		t.Fatal("heartbeat created backup")
	}
	file := bytes.Repeat([]byte("synthetic attachment"), 200)
	member := "00112233-4455-4677-8899-aabbccddeeff"
	doc := "00112233-4455-4677-8899-aabbccddee11"
	exec("INSERT INTO members(id,name) VALUES($1,'synthetic-member')", member)
	device := "00112233-4455-4677-8899-aabbccdd2222"
	reading := "00112233-4455-4677-8899-aabbccdd3333"
	exec("INSERT INTO devices(id,name,collector_id,address) VALUES($1,'test','test','00:00:00:00:00:01')", device)
	exec("INSERT INTO bindings(device_id,user_slot,member_id,effective_from) VALUES($1,1,$2,now())", device, member)
	exec("INSERT INTO measurements(id,fingerprint,device_id,collector_id,user_slot,kind,record_sequence,device_time,timezone,member_id,raw_data,parser_version,raw_flags) VALUES($1,'demo',$2,'test',1,'blood_pressure',1,'00','UTC',$3,'','test',0)", reading, device, member)
	exec("INSERT INTO blood_pressure VALUES($1,120,80,70)", reading)
	exec("INSERT INTO manual_observations(member_id,kind,value,unit,measured_at) VALUES($1,'height',170,'cm',now())", member)
	exec("UPDATE ai_services SET api_key='synthetic-AI-key'")
	exec("INSERT INTO medical_documents(id,member_id,title,filename,mime_type,size,sha256,page_count) VALUES($1,$2,'test','secret.pdf','application/pdf',$3,$4,1)", doc, member, len(file), hash(file))
	must(t, os.MkdirAll(filepath.Join(svc.DocumentDir, doc), 0700))
	must(t, os.WriteFile(filepath.Join(svc.DocumentDir, doc, "original"), file, 0600))
	firmware := []byte("synthetic firmware")
	exec("INSERT INTO firmwares(version,sha256,size) VALUES('v1',$1,$2)", hash(firmware), len(firmware))
	must(t, os.MkdirAll(svc.FirmwareDir, 0700))
	must(t, os.WriteFile(filepath.Join(svc.FirmwareDir, hash(firmware)+".bin"), firmware, 0600))
	run := func() {
		must(t, svc.tick(ctx))
		deadline := time.Now().Add(45 * time.Second)
		for {
			svc.mu.Lock()
			done := len(svc.active) == 0
			svc.mu.Unlock()
			if done {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("stuck upload")
			}
			time.Sleep(20 * time.Millisecond)
		}
		_, e := svc.Status(ctx)
		must(t, e)
	}
	fail.Store(true)
	run()
	must(t, db.DB.QueryRow(ctx, "SELECT count(*) FROM backup_jobs WHERE finished IS NOT NULL").Scan(&n))
	if n != len(targets)-1 {
		t.Fatal("other targets blocked", n)
	}
	must(t, db.DB.QueryRow(ctx, "SELECT count(*) FROM backup_jobs WHERE pending='{}' AND finished IS NULL").Scan(&n))
	if n != 1 {
		t.Fatal("upload progress was not saved")
	}
	fail.Store(false)
	must(t, svc.Init())
	must(t, svc.Queue(ctx, davID))
	run()
	// Losing a source record and attachment must not change the previous snapshot.
	exec("DELETE FROM medical_documents")
	exec("DELETE FROM manual_observations")
	must(t, os.Remove(filepath.Join(svc.DocumentDir, doc, "original")))
	for _, item := range targets {
		var target, id string
		must(t, db.DB.QueryRow(ctx, `SELECT target::text,j.id FROM backup_jobs j JOIN backup_targets t ON t.id=j.target WHERE t.config->>'bucket'=$1 AND finished IS NOT NULL`, item.Bucket).Scan(&target, &id))
		must(t, svc.Verify(ctx, target, id, ""))
		config := filepath.Join(root, "storage.yaml")
		body := "directory: " + filepath.Join(remoteDir, in.Prefix, "eir-backup", rec.Repository)
		if item.Type == "s3" {
			body = "type: s3\nendpoint: " + item.Endpoint + "\nusername: eirtest\nallow_http: true\npath_style: true\nbucket: " + item.Bucket
			t.Setenv("EIR_BACKUP_SECRET", item.Secret)
		}
		must(t, os.WriteFile(config, []byte(body), 0600))
		a, e := OpenArchive(config, identity)
		must(t, e)
		var list bytes.Buffer
		must(t, a.List(ctx, &list))
		if !strings.Contains(list.String(), id) {
			t.Fatal("list")
		}
		dest := newDB()
		out := filepath.Join(root, "restored-"+id)
		proof, e := a.Recover(ctx, id, out, dest)
		must(t, e)
		must(t, svc.Verify(ctx, target, id, proof))
		for name, want := range map[string][]byte{"documents/" + doc + "/original": file, "firmwares/" + hash(firmware) + ".bin": firmware} {
			got, e := os.ReadFile(filepath.Join(out, name))
			must(t, e)
			if !bytes.Equal(want, got) {
				t.Fatal("file mismatch")
			}
		}
		conn, e := pgx.Connect(ctx, dest)
		must(t, e)
		var good bool
		e = conn.QueryRow(ctx, `SELECT EXISTS(SELECT FROM members WHERE name='synthetic-member') AND EXISTS(SELECT FROM manual_observations WHERE value=170)
 AND EXISTS(SELECT FROM measurements m JOIN bindings b ON b.device_id=m.device_id AND b.member_id=m.member_id JOIN blood_pressure bp ON bp.measurement_id=m.id WHERE bp.systolic=120 AND bp.diastolic=80 AND bp.pulse=70)
 AND EXISTS(SELECT FROM ai_services WHERE api_key='synthetic-AI-key') AND NOT EXISTS(SELECT FROM backup_targets) AND NOT EXISTS(SELECT FROM backup_keys)`).Scan(&good)
		conn.Close(ctx)
		must(t, e)
		if !good {
			t.Fatal("database mismatch")
		}
		if _, e = a.Recover(ctx, id, out+"-again", dest); e == nil {
			t.Fatal("nonempty database accepted")
		}
	}
	exec("UPDATE members SET name='changed'")
	js, e := svc.due(ctx)
	must(t, e)
	if len(js) != 0 {
		t.Fatal("did not merge")
	}
	if os.Getenv("EIR_TEST_BACKUP_WALL_CLOCK") == "1" {
		start := time.Now()
		for time.Since(start) < 40*time.Second {
			run()
			must(t, db.DB.QueryRow(ctx, "SELECT count(*) FROM backup_jobs WHERE reason='realtime' AND finished IS NOT NULL").Scan(&n))
			if n == len(targets) {
				break
			}
			time.Sleep(time.Second)
		}
		t.Logf("real-time backup completed after %s", time.Since(start))
	} else {
		exec("UPDATE backup_targets SET dirty_since=dirty_since-interval '31 seconds'")
	}
	run()
	must(t, db.DB.QueryRow(ctx, "SELECT count(*) FROM backup_jobs WHERE reason='realtime' AND reused>0 AND finished IS NOT NULL").Scan(&n))
	if n != len(targets) {
		t.Fatal("realtime or dedup failed", n)
	}
	exec("UPDATE backup_targets SET next_run=now()-interval '2 days' WHERE id=$1", davID)
	run()
	var snap string
	must(t, db.DB.QueryRow(ctx, "SELECT id FROM backup_jobs WHERE reason='scheduled' AND finished IS NOT NULL").Scan(&snap))
	must(t, svc.Verify(ctx, davID, snap, ""))
	// An unavailable source file must block publication and keep the job pending.
	must(t, os.Remove(filepath.Join(svc.FirmwareDir, hash(firmware)+".bin")))
	must(t, svc.Queue(ctx, davID))
	run()
	must(t, db.DB.QueryRow(ctx, "SELECT count(*) FROM backup_jobs WHERE target=$1 AND finished IS NULL AND pending IS NULL", davID).Scan(&n))
	if n != 1 {
		t.Fatal("published incomplete snapshot")
	}
	must(t, os.WriteFile(filepath.Join(svc.FirmwareDir, hash(firmware)+".bin"), firmware, 0600))
	must(t, svc.Queue(ctx, davID))
	run()
	must(t, db.DB.QueryRow(ctx, "SELECT count(*) FROM backup_jobs WHERE target=$1 AND finished IS NULL", davID).Scan(&n))
	if n != 0 {
		t.Fatal("failed to retry")
	}
	must(t, filepath.Walk(remoteDir, func(p string, info os.FileInfo, e error) error {
		if e != nil || info.IsDir() {
			return e
		}
		data, e := os.ReadFile(p)
		if e != nil {
			return e
		}
		if bytes.Contains(data, []byte("synthetic")) || bytes.Contains(data, []byte("secret.pdf")) {
			t.Fatal("plaintext leaked")
		}
		if strings.Contains(p, "/chunks/") {
			return os.WriteFile(p, []byte("bad"), 0600)
		}
		return nil
	}))
	if svc.Verify(ctx, davID, snap, "") == nil {
		t.Fatal("corrupt ciphertext accepted")
	}
}
