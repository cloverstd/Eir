package backup

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"filippo.io/age"
	"github.com/jackc/pgx/v5"
	"go.yaml.in/yaml/v3"
)

type local string

func (l local) get(_ context.Context, key string) ([]byte, error) {
	f, e := os.OpenInRoot(string(l), key)
	if e != nil {
		return nil, e
	}
	return limited(f)
}
func (l local) list(_ context.Context, dir string) ([]string, error) {
	f, e := os.OpenInRoot(string(l), dir)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	return f.Readdirnames(-1)
}

type Archive struct {
	r        reader
	repo     string
	identity age.Identity
	verify   ed25519.PublicKey
}

func OpenArchive(config, identity string) (*Archive, error) {
	var cfg struct {
		Storage    `yaml:",inline"`
		Directory  string `yaml:"directory"`
		Repository string `yaml:"repository"`
	}
	f, e := os.Open(config)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	dec := yaml.NewDecoder(f)
	dec.KnownFields(true)
	if e = dec.Decode(&cfg); e != nil {
		return nil, errors.New("storage.yaml 格式错误")
	}
	a := &Archive{repo: cfg.Repository}
	if identity != "" {
		v, e := os.ReadFile(identity)
		if e != nil {
			return nil, e
		}
		var key Recovery
		if json.Unmarshal(v, &key) != nil || len(key.VerifyKey) != ed25519.PublicKeySize || (a.repo != "" && key.Repository != a.repo) {
			return nil, corrupt
		}
		a.identity, e = age.ParseHybridIdentity(key.Identity)
		if e != nil {
			return nil, corrupt
		}
		a.repo = key.Repository
		a.verify = key.VerifyKey
	}
	if !validID.MatchString(a.repo) {
		return nil, errors.New("请指定仓库 ID 或恢复文件")
	}
	if cfg.Directory != "" {
		a.r = local(cfg.Directory)
	} else {
		if username := os.Getenv("EIR_BACKUP_USERNAME"); username != "" {
			cfg.Username = username
		}
		a.r, e = (Input{Config: Config{Storage: cfg.Storage}, Secret: os.Getenv("EIR_BACKUP_SECRET")}).repository(a.repo)
		if e != nil {
			return nil, e
		}
	}
	return a, nil
}

func (a *Archive) List(ctx context.Context, w io.Writer) error {
	names, e := a.r.list(ctx, "snapshots")
	if e != nil {
		return errors.New("无法读取远端版本列表")
	}
	sort.Strings(names)
	for _, name := range names {
		id, ok := strings.CutSuffix(name, ".commit")
		if !ok || !validID.MatchString(id) {
			continue
		}
		v, e := a.r.get(ctx, "snapshots/"+name)
		if e != nil {
			return errors.New("无法读取远端提交记录")
		}
		var c commit
		state := "未验签"
		if a.verify != nil {
			c, e = parseCommit(v, a.repo, id, a.verify)
			if e != nil {
				return e
			}
			state = "已验签"
		} else if json.Unmarshal(v, &c) != nil || c.ID != id || c.Repository != a.repo {
			continue
		}
		fmt.Fprintln(w, id, c.Created.UTC().Format("2006-01-02T15:04:05Z"), state)
	}
	return nil
}

func (a *Archive) extract(ctx context.Context, id, dir string) (manifest, error) {
	var m manifest
	if a.identity == nil {
		return m, errors.New("需要恢复文件")
	}
	c, data, e := readCommit(ctx, a.r, a.repo, id, a.verify)
	if e != nil {
		return m, e
	}
	raw, e := decrypt(data, a.identity)
	if e != nil || json.Unmarshal(raw, &m) != nil || m.ID != id || len(m.Files) == 0 || m.Files[0].Path != "database.dump" || len(m.Index) != len(c.Chunks) {
		return m, corrupt
	}
	objects := map[string]object{}
	for _, o := range c.Chunks {
		objects[o.ID] = o
	}
	for _, file := range m.Files {
		if !filepath.IsLocal(file.Path) || filepath.Clean(file.Path) != file.Path || !(file.Path == "database.dump" || strings.HasPrefix(file.Path, "documents/") || strings.HasPrefix(file.Path, "firmwares/")) {
			return m, corrupt
		}
		p := filepath.Join(dir, file.Path)
		if e = os.MkdirAll(filepath.Dir(p), 0700); e != nil {
			return m, e
		}
		f, e := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return m, e
		}
		err := a.writeFile(ctx, f, file, m.Index, objects)
		if e = f.Close(); e != nil {
			return m, e
		}
		if err != nil {
			return m, err
		}
	}
	return m, nil
}
func (a *Archive) writeFile(ctx context.Context, w io.Writer, file entry, index, objects map[string]object) error {
	h := sha256.New()
	var n int64
	for _, digest := range file.Parts {
		o, ok := index[digest]
		if !ok || !validHash.MatchString(o.ID) || objects[o.ID] != o {
			return corrupt
		}
		data, e := a.r.get(ctx, o.key())
		if e != nil || !o.check(data) {
			return corrupt
		}
		raw, e := decrypt(data, a.identity)
		if e != nil || hash(raw) != digest {
			return corrupt
		}
		h.Write(raw)
		n += int64(len(raw))
		if _, e = w.Write(raw); e != nil {
			return e
		}
	}
	if n != file.Size || hex.EncodeToString(h.Sum(nil)) != file.SHA {
		return corrupt
	}
	return nil
}

// Recover verifies in a private directory before connecting to the target.
// An empty output argument means verification only.
func (a *Archive) Recover(ctx context.Context, id, output, dsn string) (string, error) {
	parent := ""
	if output != "" {
		if dsn == "" {
			return "", errors.New("需要 EIR_RESTORE_DATABASE_URL")
		}
		if _, e := os.Lstat(output); !os.IsNotExist(e) {
			return "", errors.New("输出目录必须为新路径")
		}
		parent = filepath.Dir(output)
	}
	dir, e := os.MkdirTemp(parent, ".eir-restore-")
	if e != nil {
		return "", e
	}
	defer os.RemoveAll(dir)
	for _, name := range []string{"documents", "firmwares"} {
		if e = os.Mkdir(filepath.Join(dir, name), 0700); e != nil {
			return "", e
		}
	}
	m, e := a.extract(ctx, id, dir)
	if e != nil {
		return "", corrupt
	}
	dump := filepath.Join(dir, "database.dump")
	check, e := pgCommand(ctx, m.Postgres, "pg_restore", "", "--file="+os.DevNull, dump)
	if e != nil {
		return "", e
	}
	if check.Run() != nil {
		return "", errors.New("数据库归档校验失败")
	}
	if output != "" {
		conn, e := pgx.Connect(ctx, dsn)
		if e != nil {
			return "", errors.New("无法连接目标数据库")
		}
		defer conn.Close(context.Background())
		var empty bool
		var major int
		e = conn.QueryRow(ctx, `SELECT current_setting('server_version_num')::int/10000,
 NOT EXISTS(SELECT FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_')
 AND NOT EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
 AND NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)
 AND NOT EXISTS(SELECT FROM pg_type WHERE typnamespace='public'::regnamespace)`).Scan(&major, &empty)
		if e != nil || !empty || major < m.Postgres {
			return "", errors.New("数据库必须为空且版本不能低于备份")
		}
		restore, e := pgCommand(ctx, major, "pg_restore", dsn, "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl", "--no-password", dump)
		if e != nil {
			return "", e
		}
		if restore.Run() != nil {
			return "", errors.New("恢复失败，请检查目标数据库权限和版本")
		}
		if e = os.Remove(dump); e != nil {
			return "", e
		}
		if e = os.Rename(dir, output); e != nil {
			return "", fmt.Errorf("数据库已恢复，文件发布失败，请重新恢复到空库")
		}
	}
	return m.Proof, nil
}
