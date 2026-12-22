package backup

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path"
	"regexp"
	"time"

	"filippo.io/age"
	"github.com/restic/chunker"
)

var validID = regexp.MustCompile("^[a-f0-9]{32}$")
var validHash = regexp.MustCompile("^[a-f0-9]{64}$")
var corrupt = errors.New("备份签名、格式或内容校验失败")

func randomID() string     { var id [16]byte; rand.Read(id[:]); return hex.EncodeToString(id[:]) }
func hash(v []byte) string { h := sha256.Sum256(v); return hex.EncodeToString(h[:]) }

type Recovery struct {
	Repository string            `json:"repository"`
	Identity   string            `json:"identity"`
	VerifyKey  ed25519.PublicKey `json:"verify_key"`
}

type object struct {
	ID   string `json:"id"` // hash of randomly encrypted bytes
	Size int64  `json:"size"`
}

func (o object) check(b []byte) bool { return int64(len(b)) == o.Size && hash(b) == o.ID }
func (o object) key() string         { return "chunks/" + o.ID[:2] + "/" + o.ID }

type entry struct {
	Path  string   `json:"path"`
	SHA   string   `json:"sha256"`
	Size  int64    `json:"bytes"`
	Parts []string `json:"parts"` // plaintext digests, inside the encrypted manifest only
}
type manifest struct {
	ID       string            `json:"id"`
	Postgres int               `json:"postgres"`
	Files    []entry           `json:"files"`
	Index    map[string]object `json:"index"`
	Proof    string            `json:"proof"`
}
type commit struct {
	Format     int       `json:"format"`
	Repository string    `json:"repository"`
	ID         string    `json:"id"`
	Created    time.Time `json:"created"`
	Manifest   object    `json:"manifest"`
	Chunks     []object  `json:"chunks"`
	Signature  []byte    `json:"signature,omitempty"`
}

func (c commit) signed(key ed25519.PrivateKey) ([]byte, error) {
	data, e := json.Marshal(c)
	if e != nil {
		return nil, e
	}
	c.Signature = ed25519.Sign(key, data)
	return json.Marshal(c)
}
func parseCommit(data []byte, repo, id string, key ed25519.PublicKey) (commit, error) {
	var c commit
	if json.Unmarshal(data, &c) != nil || c.Format != 1 || c.Repository != repo || !validID.MatchString(c.ID) || c.ID != id || len(key) != ed25519.PublicKeySize {
		return c, corrupt
	}
	sig := c.Signature
	c.Signature = nil
	msg, e := json.Marshal(c)
	if e != nil || !ed25519.Verify(key, msg, sig) {
		return c, corrupt
	}
	for _, o := range c.Chunks {
		if !validHash.MatchString(o.ID) || o.Size <= 0 || o.Size > maxObject {
			return c, corrupt
		}
	}
	return c, nil
}

func encrypt(v []byte, to age.Recipient) ([]byte, error) {
	var out bytes.Buffer
	w, e := age.Encrypt(&out, to)
	if e != nil {
		return nil, e
	}
	z := gzip.NewWriter(w)
	if _, e = z.Write(v); e != nil {
		return nil, e
	}
	if e = z.Close(); e != nil {
		return nil, e
	}
	if e = w.Close(); e != nil {
		return nil, e
	}
	if out.Len() > maxObject {
		return nil, errors.New("加密对象超出限制")
	}
	return out.Bytes(), nil
}
func decrypt(v []byte, key age.Identity) ([]byte, error) {
	r, e := age.Decrypt(bytes.NewReader(v), key)
	if e != nil {
		return nil, corrupt
	}
	z, e := gzip.NewReader(r)
	if e != nil {
		return nil, corrupt
	}
	return limited(z)
}

// A batch shares new ciphertext between all the destinations due at this
// instant. Different destinations may already have different versions of a chunk.
type plan struct {
	ID     string
	Known  map[string]object
	Index  map[string]object
	Reused int64
}
type batch struct {
	dir       string
	recipient age.Recipient
	plans     []*plan
	fresh     map[string]object
	files     []entry
	major     int
	remaining int64
	logical   int64
}

var full = errors.New("备份暂存空间不足")

func (b *batch) write(name string, v []byte) error {
	b.remaining -= int64(len(v))
	if b.remaining < 0 {
		return full
	}
	f, e := os.OpenFile(path.Join(b.dir, name), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	if _, e = f.Write(v); e != nil {
		return e
	}
	return f.Sync()
}
func (b *batch) add(ctx context.Context, name string, r io.Reader, want string) error {
	file := entry{Path: name}
	h := sha256.New()
	ch := chunker.New(io.TeeReader(r, h), chunker.Pol(0x3DA3358B4DC173))
	var buf []byte
	for {
		if e := ctx.Err(); e != nil {
			return e
		}
		part, e := ch.Next(buf[:0])
		if e == io.EOF {
			break
		}
		if e != nil {
			return e
		}
		buf = part.Data
		digest := hash(buf)
		n := int64(len(buf))
		file.Parts = append(file.Parts, digest)
		file.Size += n
		for _, p := range b.plans {
			if o, ok := p.Known[digest]; ok {
				p.Index[digest] = o
				p.Reused += n
				continue
			}
			if _, ok := p.Index[digest]; ok {
				p.Reused += n
				continue
			}
			o, ok := b.fresh[digest]
			if !ok {
				data, e := encrypt(buf, b.recipient)
				if e != nil {
					return e
				}
				o = object{hash(data), int64(len(data))}
				if e = b.write(o.ID, data); e != nil {
					return e
				}
				b.fresh[digest] = o
			}
			p.Index[digest] = o
		}
	}
	file.SHA = hex.EncodeToString(h.Sum(nil))
	if want != "" && want != file.SHA {
		return corrupt
	}
	b.logical += file.Size
	b.files = append(b.files, file)
	return nil
}
func (b *batch) finish(p *plan, repo string, key ed25519.PrivateKey) (string, error) {
	m := manifest{p.ID, b.major, b.files, p.Index, randomID()}
	raw, e := json.Marshal(m)
	if e != nil || len(raw) > maxObject {
		return "", corrupt
	}
	enc, e := encrypt(raw, b.recipient)
	if e != nil {
		return "", e
	}
	if e = b.write(p.ID+".age", enc); e != nil {
		return "", e
	}
	c := commit{Format: 1, Repository: repo, ID: p.ID, Created: time.Now().UTC(), Manifest: object{hash(enc), int64(len(enc))}}
	for _, o := range p.Index {
		c.Chunks = append(c.Chunks, o)
	}
	signed, e := c.signed(key)
	if e != nil || len(signed) > maxObject {
		return "", corrupt
	}
	if e = b.write(p.ID+".commit", signed); e != nil {
		return "", e
	}
	// Only local recovery of interrupted uploads needs the mapping. Do not
	// expose plaintext digests on the remote.
	return hash([]byte(m.Proof)), nil
}

func readCommit(ctx context.Context, r reader, repo, id string, key ed25519.PublicKey) (commit, []byte, error) {
	if !validID.MatchString(id) {
		return commit{}, nil, corrupt
	}
	v, e := r.get(ctx, "snapshots/"+id+".commit")
	if e != nil {
		return commit{}, nil, e
	}
	c, e := parseCommit(v, repo, id, key)
	if e != nil {
		return c, nil, e
	}
	data, e := r.get(ctx, "snapshots/"+id+".age")
	if e != nil {
		return c, nil, e
	}
	if !c.Manifest.check(data) {
		return c, nil, corrupt
	}
	return c, data, nil
}

// A mismatched shared block must not be used by future snapshots.
type damagedChunk struct{ id string }

func (d damagedChunk) Error() string { return "远端密文校验失败" }
func verifyCipher(ctx context.Context, r reader, repo, id string, key ed25519.PublicKey) error {
	c, _, e := readCommit(ctx, r, repo, id, key)
	if e != nil {
		return e
	}
	for _, o := range c.Chunks {
		v, e := r.get(ctx, o.key())
		if e != nil {
			return e
		}
		if !o.check(v) {
			return damagedChunk{o.ID}
		}
	}
	return nil
}
