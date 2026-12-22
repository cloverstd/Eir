package backup

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"filippo.io/age"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/robfig/cron/v3"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type UserError string

func (e UserError) Error() string { return string(e) }

type Service struct {
	DB                                 *pgxpool.Pool
	DSN, DocumentDir, FirmwareDir, Dir string
	Limit                              int64
	mu                                 sync.Mutex
	wrap                               cipher.AEAD
	pending                            *pendingKey
	active                             map[string]bool
}
type pendingKey struct {
	repo, recipient, digest string
	signing                 []byte
	until                   time.Time
}
type Schedule struct {
	Mode  string `json:"mode"`
	Hours int    `json:"hours"`
	Cron  string `json:"cron"`
	Zone  string `json:"zone"`
}

func (s Schedule) Next(t time.Time) ([]time.Time, error) {
	out := []time.Time{}
	if s.Mode == "" || s.Mode == "off" {
		return out, nil
	}
	loc, e := time.LoadLocation(s.Zone)
	if e != nil || s.Zone == "" {
		return nil, UserError("无效时区")
	}
	t = t.In(loc)
	var rule cron.Schedule
	switch s.Mode {
	case "interval":
		if s.Hours < 1 || s.Hours > 8760 {
			return nil, UserError("间隔应为 1 至 8760 小时")
		}
	case "daily", "weekly", "cron":
		rule, e = cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow).Parse(s.Cron)
		if e != nil || len(strings.Fields(s.Cron)) != 5 {
			return nil, UserError("需要五段 Cron 表达式")
		}
	default:
		return nil, UserError("无效定时规则")
	}
	for range 3 {
		if rule != nil {
			t = rule.Next(t)
		} else {
			t = t.Add(time.Duration(s.Hours) * time.Hour)
		}
		if t.IsZero() {
			return nil, UserError("规则没有后续执行时间")
		}
		out = append(out, t)
	}
	return out, nil
}

type Config struct {
	Storage
	Name     string   `json:"name"`
	Enabled  bool     `json:"enabled"`
	Realtime bool     `json:"realtime"`
	Schedule Schedule `json:"schedule"`
}
type Input struct {
	Config
	ID     string `json:"id"`
	Secret string `json:"secret"`
}
type keys struct {
	repo      string
	recipient age.Recipient
	signer    ed25519.PrivateKey
}

func (s *Service) Init() error {
	if s.Limit <= 0 {
		s.Limit = 2 << 30
	}
	if e := os.MkdirAll(filepath.Join(s.Dir, "spool"), 0700); e != nil {
		return e
	}
	file := filepath.Join(s.Dir, "wrapping.key")
	raw, e := os.ReadFile(file)
	if os.IsNotExist(e) {
		raw = make([]byte, 32)
		rand.Read(raw)
		f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		defer f.Close()
		if _, err = f.Write(raw); err != nil {
			return err
		}
		if err = f.Sync(); err != nil {
			return err
		}
	} else if e != nil {
		return e
	}
	if len(raw) != 32 {
		return corrupt
	}
	block, e := aes.NewCipher(raw)
	if e != nil {
		return e
	}
	s.wrap, e = cipher.NewGCMWithRandomNonce(block)
	s.active = map[string]bool{}
	return e
}

func (s *Service) Generate(ctx context.Context) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var exists bool
	if e := s.DB.QueryRow(ctx, "SELECT EXISTS(SELECT FROM backup_keys)").Scan(&exists); e != nil {
		return nil, e
	}
	if exists {
		return nil, UserError("已配置恢复密钥")
	}
	key, e := age.GenerateHybridIdentity()
	if e != nil {
		return nil, e
	}
	pub, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		return nil, e
	}
	repo := randomID()
	data, e := json.Marshal(Recovery{repo, key.String(), pub})
	if e != nil {
		return nil, e
	}
	s.pending = &pendingKey{repo, key.Recipient().String(), hash(data), s.wrap.Seal(nil, nil, priv, []byte(repo)), time.Now().Add(10 * time.Minute)}
	return data, nil
}
func (s *Service) Activate(ctx context.Context, digest string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.pending
	if p == nil || p.digest != digest || time.Now().After(p.until) {
		return UserError("恢复文件不匹配或已过期")
	}
	_, e := s.DB.Exec(ctx, "INSERT INTO backup_keys(repository,recipient,signing) VALUES($1,$2,$3)", p.repo, p.recipient, p.signing)
	if e == nil {
		s.pending = nil
	}
	return e
}
func (s *Service) keys(ctx context.Context) (keys, error) {
	var k keys
	var recipient string
	var sealed []byte
	if e := s.DB.QueryRow(ctx, "SELECT repository,recipient,signing FROM backup_keys").Scan(&k.repo, &recipient, &sealed); e != nil {
		return k, e
	}
	raw, e := s.wrap.Open(nil, nil, sealed, []byte(k.repo))
	if e != nil || len(raw) != ed25519.PrivateKeySize {
		return k, corrupt
	}
	k.signer = raw
	k.recipient, e = age.ParseHybridRecipient(recipient)
	return k, e
}

func (s *Service) target(ctx context.Context, id string) (Input, error) {
	var in Input
	var sealed []byte
	in.ID = id
	e := s.DB.QueryRow(ctx, "SELECT config,secret FROM backup_targets WHERE id=$1", id).Scan(&in.Config, &sealed)
	if e != nil {
		return in, e
	}
	raw, e := s.wrap.Open(nil, nil, sealed, []byte(id))
	in.Secret = string(raw)
	return in, e
}
func (s *Service) prepare(ctx context.Context, in *Input) error {
	if in.ID != "" {
		old, e := s.target(ctx, in.ID)
		if e != nil {
			return e
		}
		if old.Storage != in.Storage {
			return UserError("更换存储地址或账号请新建目标")
		}
		if in.Secret == "" {
			in.Secret = old.Secret
		}
	}
	_, e := in.open(in.Secret)
	return e
}
func (s *Service) Test(ctx context.Context, in Input) error {
	if e := s.prepare(ctx, &in); e != nil {
		return e
	}
	r, e := in.open(in.Secret)
	if e != nil {
		return e
	}
	probe := []byte(randomID())
	name := "eir-backup/checks/" + randomID()
	if e = r.put(ctx, name, probe); e != nil {
		return UserError("写入失败，请检查地址、凭据和权限")
	}
	data, e := r.get(ctx, name)
	if e != nil || !bytes.Equal(probe, data) {
		return UserError("目标读取校验失败")
	}
	if _, e = r.list(ctx, "eir-backup/checks"); e != nil {
		return UserError("无法列出备份目录")
	}
	return nil
}
func (s *Service) Save(ctx context.Context, in Input) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active[in.ID] {
		return UserError("目标正在执行任务")
	}
	if _, e := s.keys(ctx); e != nil {
		return UserError("请先配置恢复密钥并确认本地密钥卷可用")
	}
	if e := s.prepare(ctx, &in); e != nil {
		return e
	}
	if strings.TrimSpace(in.Name) == "" || len(in.Name) > 240 {
		return UserError("请填写名称")
	}
	times, e := in.Schedule.Next(time.Now())
	if e != nil {
		return e
	}
	var next *time.Time
	if len(times) > 0 {
		next = &times[0]
	}
	create := in.ID == ""
	if create {
		if e = s.DB.QueryRow(ctx, "SELECT gen_random_uuid()::text").Scan(&in.ID); e != nil {
			return e
		}
	}
	secret := s.wrap.Seal(nil, nil, []byte(in.Secret), []byte(in.ID))
	if create {
		_, e = s.DB.Exec(ctx, `INSERT INTO backup_targets(id,config,secret,enabled,realtime,next_run,manual) VALUES($1,$2,$3,$4,$5,$6,$4)`, in.ID, in.Config, secret, in.Enabled, in.Realtime, next)
	} else {
		_, e = s.DB.Exec(ctx, `UPDATE backup_targets SET config=$2,secret=$3,enabled=$4,realtime=$5,
 next_run=CASE WHEN config->'schedule'=$2::jsonb->'schedule' THEN next_run ELSE $6 END,
 manual=manual OR ($4 AND NOT enabled),retry_at=NULL,failures=0 WHERE id=$1`, in.ID, in.Config, secret, in.Enabled, in.Realtime, next)
	}
	return e
}
func (s *Service) Delete(ctx context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active[id] {
		return UserError("目标正在执行任务")
	}
	_, e := s.DB.Exec(ctx, "DELETE FROM backup_targets WHERE id=$1", id)
	return e
}
func (s *Service) Queue(ctx context.Context, id string) error {
	tag, e := s.DB.Exec(ctx, `UPDATE backup_targets t SET retry_at=NULL,manual=NOT EXISTS(SELECT FROM backup_jobs j WHERE j.target=t.id AND finished IS NULL)
 WHERE enabled AND ($1='' OR t.id::text=$1)`, id)
	if e == nil && tag.RowsAffected() == 0 {
		return UserError("没有启用的目标")
	}
	return e
}
func (s *Service) lock(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active[id] {
		return false
	}
	s.active[id] = true
	return true
}
func (s *Service) unlock(id string) { s.mu.Lock(); delete(s.active, id); s.mu.Unlock() }
func (s *Service) Status(ctx context.Context) (map[string]any, error) {
	var repo, recipient string
	e := s.DB.QueryRow(ctx, "SELECT repository,recipient FROM backup_keys").Scan(&repo, &recipient)
	if e != nil && !errors.Is(e, pgx.ErrNoRows) {
		return nil, e
	}
	s.mu.Lock()
	active := maps.Clone(s.active)
	s.mu.Unlock()
	rows, e := s.DB.Query(ctx, `SELECT t.id::text,config,next_run,retry_at,error,manual OR (realtime AND dirty_since IS NOT NULL) OR EXISTS(SELECT FROM backup_jobs WHERE target=t.id AND finished IS NULL),
 (SELECT count(*) FROM backup_jobs WHERE target=t.id AND finished IS NOT NULL),
 (SELECT jsonb_build_object('at',finished,'uploaded',uploaded) FROM backup_jobs WHERE target=t.id AND finished IS NOT NULL ORDER BY finished DESC LIMIT 1)
 FROM backup_targets t ORDER BY created_at`)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	targets := []any{}
	for rows.Next() {
		var id, msg string
		var config Config
		var next, retry *time.Time
		var pending bool
		var count int
		var last json.RawMessage
		if e = rows.Scan(&id, &config, &next, &retry, &msg, &pending, &count, &last); e != nil {
			return nil, e
		}
		busy := active[id]
		targets = append(targets, map[string]any{"id": id, "config": config, "next_run": next, "retry_at": retry, "error": msg, "pending": pending, "busy": busy, "count": count, "last": last})
	}
	return map[string]any{"repository": repo, "fingerprint": hash([]byte(recipient))[:16], "targets": targets, "limit": s.Limit}, rows.Err()
}
func (s *Service) History(ctx context.Context, id string, offset int) (json.RawMessage, error) {
	var data json.RawMessage
	e := s.DB.QueryRow(ctx, `SELECT coalesce(json_agg(t),'[]') FROM (SELECT id,reason,started,finished,logical,uploaded,reused,verified,verify_error,decrypted FROM backup_jobs WHERE target=$1 AND finished IS NOT NULL ORDER BY started DESC LIMIT 30 OFFSET $2)t`, id, offset).Scan(&data)
	return data, e
}
func (s *Service) Verify(ctx context.Context, id, snapshot, proof string) error {
	if !s.lock(id) {
		return UserError("目标忙，请稍后重试")
	}
	defer s.unlock(id)
	if proof != "" {
		tag, e := s.DB.Exec(ctx, "UPDATE backup_jobs SET decrypted=now() WHERE target=$1 AND id=$2 AND proof_hash=$3 AND finished IS NOT NULL", id, snapshot, hash([]byte(proof)))
		if e != nil || tag.RowsAffected() != 1 {
			return UserError("无效的解密回执")
		}
		return nil
	}
	in, e := s.target(ctx, id)
	if e != nil {
		return e
	}
	k, e := s.keys(ctx)
	if e != nil {
		return e
	}
	r, e := in.repository(k.repo)
	if e != nil {
		return e
	}
	e = verifyCipher(ctx, r, k.repo, snapshot, k.signer.Public().(ed25519.PublicKey))
	var damaged damagedChunk
	if errors.As(e, &damaged) {
		if _, err := s.DB.Exec(ctx, "DELETE FROM backup_chunks WHERE target=$1 AND object_id=$2", id, damaged.id); err != nil {
			return err
		}
	}
	_, err := s.DB.Exec(ctx, `UPDATE backup_jobs SET verified=CASE WHEN $3 THEN now() END,verify_error=NOT $3 WHERE target=$1 AND id=$2`, id, snapshot, e == nil)
	if e != nil {
		return UserError("远端密文校验失败")
	}
	return err
}
func (i Input) repository(repo string) (remote, error) {
	i.Prefix = strings.Trim(i.Prefix, "/") + "/eir-backup/" + repo
	return i.open(i.Secret)
}
