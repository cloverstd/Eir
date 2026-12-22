package backup

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Never put passwords in the argument list or forward application secrets.
func pgCommand(ctx context.Context, major int, tool, dsn string, args ...string) (*exec.Cmd, error) {
	if major < 17 || major > 18 {
		return nil, errors.New("需要 PostgreSQL 17 或 18 客户端")
	}
	exe := filepath.Join("/usr/libexec", "postgresql"+strconv.Itoa(major), tool)
	if override := os.Getenv(fmt.Sprintf("EIR_PG%d_BIN", major)); override != "" {
		exe = filepath.Join(override, tool)
	} else if _, e := os.Stat(exe); e != nil {
		exe = tool
	}
	v, e := exec.CommandContext(ctx, exe, "--version").Output()
	if e != nil || !strings.Contains(string(v), fmt.Sprintf(" %d.", major)) {
		return nil, errors.New("未找到对应版本的 PostgreSQL 客户端")
	}
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "LC_ALL=C"}
	if dsn != "" {
		u, e := url.Parse(dsn)
		if e != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") {
			return nil, errors.New("需要 PostgreSQL URL")
		}
		pass, _ := u.User.Password()
		if u.User != nil {
			u.User = url.User(u.User.Username())
		}
		q := u.Query()
		if q.Has("password") {
			pass = q.Get("password")
			q.Del("password")
			u.RawQuery = q.Encode()
		}
		cmd.Env = append(cmd.Env, "PGPASSWORD="+pass)
		cmd.Args = append(cmd.Args, "--dbname="+u.String())
	}
	return cmd, nil
}

func (s *Service) capture(ctx context.Context, b *batch) error {
	conn, e := s.DB.Acquire(ctx)
	if e != nil {
		return e
	}
	defer conn.Release()
	// Take the guard before creating the MVCC snapshot. Cleanup skips a cycle
	// while it is held; ingestion and ordinary writes don't acquire this lock.
	if _, e = conn.Exec(ctx, "SELECT pg_advisory_lock_shared(73473744)"); e != nil {
		return e
	}
	defer conn.Exec(context.Background(), "SELECT pg_advisory_unlock_shared(73473744)")
	tx, e := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if e != nil {
		return e
	}
	defer tx.Rollback(context.Background())
	var snapshot string
	if e = tx.QueryRow(ctx, "SELECT pg_export_snapshot(),current_setting('server_version_num')::int/10000").Scan(&snapshot, &b.major); e != nil {
		return e
	}
	cmd, e := pgCommand(ctx, b.major, "pg_dump", s.DSN, "-Fc", "-Z0", "--no-password", "--snapshot="+snapshot, "--exclude-table-data=public.backup_*")
	if e != nil {
		return e
	}
	pipe, e := cmd.StdoutPipe()
	if e != nil {
		return e
	}
	if e = cmd.Start(); e != nil {
		return e
	}
	e = b.add(ctx, "database.dump", pipe, "")
	if e != nil {
		pipe.Close()
	}
	exit := cmd.Wait()
	if e != nil {
		return e
	}
	if exit != nil {
		return errors.New("数据库快照导出失败")
	}
	rows, e := tx.Query(ctx, `SELECT 'documents/'||id::text||'/original',sha256 FROM medical_documents
 UNION ALL SELECT 'firmwares/'||sha256||'.bin',sha256 FROM firmwares ORDER BY 1`)
	if e != nil {
		return e
	}
	defer rows.Close()
	for rows.Next() {
		var name, digest string
		if e = rows.Scan(&name, &digest); e != nil {
			return e
		}
		if !validHash.MatchString(digest) {
			return corrupt
		}
		base := s.FirmwareDir
		kind, rel, _ := strings.Cut(name, "/")
		if kind == "documents" {
			base = s.DocumentDir
		}
		if e = b.file(ctx, base, kind, rel, digest); e != nil {
			return e
		}
		if kind == "documents" {
			for _, extra := range []string{"preview.jpg", "preview.png", "info.txt", "text.txt"} {
				e = b.file(ctx, base, kind, filepath.Join(filepath.Dir(rel), extra), "")
				if e != nil && !os.IsNotExist(e) {
					return e
				}
			}
		}
	}
	return rows.Err()
}
func (b *batch) file(ctx context.Context, base, kind, rel, want string) error {
	f, e := os.OpenInRoot(base, rel)
	if e != nil {
		return e
	}
	defer f.Close()
	return b.add(ctx, kind+"/"+filepath.ToSlash(rel), f, want)
}
