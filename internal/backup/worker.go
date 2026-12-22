package backup

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"github.com/jackc/pgx/v5"
)

type job struct {
	target, id, batch, reason string
	next                      *time.Time
	pending                   map[string]object
}

func (s *Service) Run(ctx context.Context) {
	for ctx.Err() == nil {
		if e := s.worker(ctx); e != nil && ctx.Err() == nil {
			slog.Error("backup scheduler unavailable")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Second):
		}
	}
}
func (s *Service) worker(ctx context.Context) error {
	// Dedicated session prevents duplicate schedulers without taking a pool slot.
	conn, e := pgx.Connect(ctx, s.DSN)
	if e != nil {
		return e
	}
	defer conn.Close(context.Background())
	var leader bool
	if e = conn.QueryRow(ctx, "SELECT pg_try_advisory_lock(73473743)").Scan(&leader); e != nil || !leader {
		return e
	}
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		if e = conn.Ping(ctx); e != nil {
			return e
		}
		if e = s.tick(ctx); e != nil {
			return e
		}
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
	}
}

func (s *Service) due(ctx context.Context) ([]job, error) {
	// Deleting and distributing in the same statement also covers commits
	// racing a snapshot. An in-flight job never clears the next dirty bit.
	_, e := s.DB.Exec(ctx, `WITH changes AS (DELETE FROM backup_changes RETURNING changed_at),
 first_change AS (SELECT min(changed_at) AS at FROM changes)
 UPDATE backup_targets SET dirty_since=first_change.at FROM first_change
 WHERE enabled AND realtime AND dirty_since IS NULL AND first_change.at IS NOT NULL`)
	if e != nil {
		return nil, e
	}
	rows, e := s.DB.Query(ctx, `SELECT t.id::text,t.config,t.next_run,t.manual,
 j.id,j.batch,j.reason,j.pending
 FROM backup_targets t LEFT JOIN backup_jobs j ON t.id=j.target AND j.finished IS NULL
 WHERE t.enabled AND (retry_at IS NULL OR retry_at<=now()) AND
 (j.id IS NOT NULL OR manual OR next_run<=now() OR realtime AND dirty_since<=now()-interval '30 seconds')`)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	var jobs []job
	for rows.Next() {
		var j job
		var c Config
		var manual bool
		var id, batch, reason *string
		if e = rows.Scan(&j.target, &c, &j.next, &manual, &id, &batch, &reason, &j.pending); e != nil {
			return nil, e
		}
		if id != nil {
			j.id = *id
			j.batch = *batch
			j.reason = *reason
		} else {
			j.id = randomID()
			j.reason = "realtime"
			if j.next != nil && !j.next.After(time.Now()) {
				j.reason = "scheduled"
				t := time.Now()
				if c.Schedule.Mode == "interval" {
					interval := time.Duration(c.Schedule.Hours) * time.Hour
					t = j.next.Add(t.Sub(*j.next) / interval * interval)
				}
				times, err := c.Schedule.Next(t)
				if err != nil || len(times) == 0 {
					return nil, corrupt
				}
				j.next = &times[0]
			}
			if manual {
				j.reason = "manual"
			}
		}
		jobs = append(jobs, j)
	}
	return jobs, rows.Err()
}

func (s *Service) tick(ctx context.Context) error {
	jobs, e := s.due(ctx)
	if e != nil {
		return e
	}
	available, e := s.space(ctx)
	if e != nil {
		return e
	}
	if len(jobs) == 0 {
		return nil
	}
	k, e := s.keys(ctx)
	if e != nil {
		for _, j := range jobs {
			s.failed(ctx, j, "本地密钥卷不可用")
		}
		return nil
	}
	var batchJobs []job
	for _, j := range jobs {
		if !s.lock(j.target) {
			continue
		}
		if j.pending != nil {
			go s.send(ctx, j, k)
			continue
		}
		batchJobs = append(batchJobs, j)
	}
	if len(batchJobs) == 0 {
		return nil
	}
	e = s.stage(ctx, batchJobs, k, available)
	for _, j := range batchJobs {
		if e != nil {
			msg := "快照失败，请检查数据库版本、客户端和文件"
			if errors.Is(e, full) {
				msg = full.Error()
			}
			s.failed(ctx, j, msg)
			s.unlock(j.target)
		} else {
			go s.send(ctx, j, k)
		}
	}
	return nil
}

func (s *Service) space(ctx context.Context) (int64, error) {
	entries, e := os.ReadDir(filepath.Join(s.Dir, "spool"))
	if e != nil {
		return 0, e
	}
	left := s.Limit
	for _, entry := range entries {
		if !entry.IsDir() || !validID.MatchString(entry.Name()) {
			continue
		}
		dir := filepath.Join(s.Dir, "spool", entry.Name())
		var needed bool
		if e = s.DB.QueryRow(ctx, "SELECT EXISTS(SELECT FROM backup_jobs WHERE batch=$1 AND finished IS NULL AND pending IS NOT NULL)", entry.Name()).Scan(&needed); e != nil {
			return 0, e
		}
		if !needed {
			if e = os.RemoveAll(dir); e != nil {
				return 0, e
			}
			continue
		}
		files, e := os.ReadDir(dir)
		if e != nil {
			return 0, e
		}
		for _, f := range files {
			info, e := f.Info()
			if e != nil {
				return 0, e
			}
			left -= info.Size()
		}
	}
	return left, nil
}
func (s *Service) failed(ctx context.Context, j job, msg string) {
	_, _ = s.DB.Exec(ctx, `UPDATE backup_targets SET error=$2,retry_at=now()+least(3600,30*power(2,least(7,failures))) * interval '1 second',failures=failures+1 WHERE id=$1`, j.target, msg)
}
func (s *Service) stage(ctx context.Context, jobs []job, k keys, available int64) error {
	id := randomID()
	b := batch{dir: filepath.Join(s.Dir, "spool", id), recipient: k.recipient, remaining: available, fresh: map[string]object{}}
	tx, e := s.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(context.Background())
	for i, j := range jobs {
		if j.batch == "" {
			if _, e = tx.Exec(ctx, "INSERT INTO backup_jobs(target,id,batch,reason) VALUES($1,$2,$3,$4)", j.target, j.id, id, j.reason); e != nil {
				return e
			}
			if _, e = tx.Exec(ctx, "UPDATE backup_targets SET dirty_since=NULL,manual=false,next_run=$2 WHERE id=$1", j.target, j.next); e != nil {
				return e
			}
		} else {
			if _, e = tx.Exec(ctx, "UPDATE backup_jobs SET batch=$3,started=now() WHERE target=$1 AND id=$2", j.target, j.id, id); e != nil {
				return e
			}
		}
		jobs[i].batch = id
	}
	if e = tx.Commit(ctx); e != nil {
		return e
	}
	if e = os.Mkdir(b.dir, 0700); e != nil {
		return e
	}
	for _, j := range jobs {
		rows, e := s.DB.Query(ctx, "SELECT digest,object_id,bytes FROM backup_chunks WHERE target=$1", j.target)
		if e != nil {
			return e
		}
		p := &plan{ID: j.id, Known: map[string]object{}, Index: map[string]object{}}
		for rows.Next() {
			var digest string
			var o object
			if e = rows.Scan(&digest, &o.ID, &o.Size); e != nil {
				rows.Close()
				return e
			}
			if !validHash.MatchString(o.ID) {
				rows.Close()
				return corrupt
			}
			p.Known[digest] = o
		}
		if e = rows.Err(); e != nil {
			return e
		}
		b.plans = append(b.plans, p)
	}
	if e = s.capture(ctx, &b); e != nil {
		return e
	}
	persist, e := s.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer persist.Rollback(context.Background())
	for i, p := range b.plans {
		proof, e := b.finish(p, k.repo, k.signer)
		if e != nil {
			return e
		}
		j := &jobs[i]
		j.pending = map[string]object{}
		for digest, o := range p.Index {
			if _, known := p.Known[digest]; !known {
				j.pending[digest] = o
			}
		}
		if _, e = persist.Exec(ctx, `UPDATE backup_jobs SET logical=$3,reused=$4,pending=$5,proof_hash=$6 WHERE target=$1 AND id=$2`, j.target, j.id, b.logical, p.Reused, j.pending, proof); e != nil {
			return e
		}
	}
	return persist.Commit(ctx)
}

func (s *Service) send(ctx context.Context, j job, k keys) {
	defer s.unlock(j.target)
	if e := s.upload(ctx, j, k); e != nil {
		msg := "上传或回读失败，将自动重试"
		if os.IsNotExist(e) || errors.Is(e, missingChunk) || errors.Is(e, corrupt) {
			// Recapture missing or damaged content under a fresh snapshot ID.
			_, _ = s.DB.Exec(ctx, "UPDATE backup_jobs SET pending=NULL,uploaded=0,id=$3 WHERE target=$1 AND id=$2", j.target, j.id, randomID())
			msg = "文件缺失或校验失败，将重新创建快照"
		}
		s.failed(ctx, j, msg)
	}
}

var missingChunk = errors.New("远端数据块缺失")

func checkedPut(ctx context.Context, r remote, key string, data []byte) error {
	if e := r.put(ctx, key, data); e != nil {
		return e
	}
	v, e := r.get(ctx, key)
	if e != nil {
		return e
	}
	if !bytes.Equal(v, data) {
		return corrupt
	}
	return nil
}
func (s *Service) upload(ctx context.Context, j job, k keys) error {
	in, e := s.target(ctx, j.target)
	if e != nil {
		return e
	}
	r, e := in.repository(k.repo)
	if e != nil {
		return e
	}
	if !validID.MatchString(j.batch) || !validID.MatchString(j.id) {
		return corrupt
	}
	dir := filepath.Join(s.Dir, "spool", j.batch)
	signed, e := os.ReadFile(filepath.Join(dir, j.id+".commit"))
	if e != nil {
		return e
	}
	c, e := parseCommit(signed, k.repo, j.id, k.signer.Public().(ed25519.PublicKey))
	if e != nil {
		return e
	}
	manifest, e := os.ReadFile(filepath.Join(dir, j.id+".age"))
	if e != nil {
		return e
	}
	if !c.Manifest.check(manifest) {
		return corrupt
	}
	meta, _ := json.Marshal(map[string]any{"format": 1, "repository": k.repo})
	if e = checkedPut(ctx, r, "repository.json", meta); e != nil {
		return e
	}
	// A previous upload is not proof that a shared object still exists.
	fresh := make(map[string]bool, len(j.pending))
	for _, o := range j.pending {
		fresh[o.ID] = true
	}
	var missing []string
	for _, o := range c.Chunks {
		if fresh[o.ID] {
			continue
		}
		ok, e := r.present(ctx, o)
		if e != nil {
			return e
		}
		if !ok {
			missing = append(missing, o.ID)
		}
	}
	if len(missing) > 0 {
		if _, e = s.DB.Exec(ctx, "DELETE FROM backup_chunks WHERE target=$1 AND object_id=ANY($2)", j.target, missing); e != nil {
			return e
		}
		return missingChunk
	}
	for digest, o := range j.pending {
		if !validHash.MatchString(o.ID) {
			return corrupt
		}
		data, e := os.ReadFile(filepath.Join(dir, o.ID))
		if e != nil {
			return e
		}
		if !o.check(data) {
			return corrupt
		}
		if e = checkedPut(ctx, r, o.key(), data); e != nil {
			return e
		}
		_, e = s.DB.Exec(ctx, `WITH remembered AS (
 INSERT INTO backup_chunks(target,digest,object_id,bytes) VALUES($1,$3,$4,$5)
 ON CONFLICT(target,digest) DO UPDATE SET object_id=$4,bytes=$5)
 UPDATE backup_jobs SET pending=pending-$3::text,uploaded=uploaded+$5 WHERE target=$1 AND id=$2`, j.target, j.id, digest, o.ID, o.Size)
		if e != nil {
			return e
		}
	}
	base := "snapshots/" + j.id
	if e = checkedPut(ctx, r, base+".age", manifest); e != nil {
		return e
	}
	if e = checkedPut(ctx, r, base+".commit", signed); e != nil {
		return e
	}
	_, e = s.DB.Exec(ctx, `WITH done AS (UPDATE backup_jobs SET finished=now(),pending=NULL,uploaded=uploaded+$3 WHERE target=$1 AND id=$2)
 UPDATE backup_targets SET retry_at=NULL,failures=0,error='' WHERE id=$1`, j.target, j.id, int64(len(manifest)+len(signed)))
	return e
}
