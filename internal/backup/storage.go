// Package backup implements Eir's encrypted, append-only backup repositories.
package backup

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type Storage struct {
	Type      string `json:"type" yaml:"type"`
	Endpoint  string `json:"endpoint" yaml:"endpoint"`
	Prefix    string `json:"prefix" yaml:"prefix"`
	Username  string `json:"username" yaml:"username"`
	Bucket    string `json:"bucket" yaml:"bucket"`
	Region    string `json:"region" yaml:"region"`
	PathStyle bool   `json:"path_style" yaml:"path_style"`
	AllowHTTP bool   `json:"allow_http" yaml:"allow_http"`
}

type reader interface {
	get(context.Context, string) ([]byte, error)
	list(context.Context, string) ([]string, error)
}
type remote interface {
	reader
	put(context.Context, string, []byte) error
	present(context.Context, object) (bool, error)
}

const maxObject = 64 << 20

func limited(r io.ReadCloser) ([]byte, error) {
	defer r.Close()
	data, e := io.ReadAll(io.LimitReader(r, maxObject+1))
	if len(data) > maxObject {
		return nil, UserError("远端对象过大")
	}
	return data, e
}

func allowedIP(ip netip.Addr, httpOnly bool) bool {
	ip = ip.Unmap()
	// Exclude loopback, link local, special-use service addresses and scoped IPs.
	return ip.Zone() == "" && ip.IsGlobalUnicast() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() &&
		!netip.MustParsePrefix("0.0.0.0/8").Contains(ip) && !netip.MustParsePrefix("100.64.0.0/10").Contains(ip) &&
		ip.String() != "168.63.129.16" && ip.String() != "fd00:ec2::254" && (!httpOnly || ip.IsPrivate())
}

var storageClient = client

func client(plain bool) (*http.Client, error) {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil
	t.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, e := net.SplitHostPort(addr)
		if e != nil {
			return nil, e
		}
		ips, e := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if e != nil {
			return nil, e
		}
		d := net.Dialer{Timeout: 10 * time.Second}
		for _, ip := range ips {
			if !allowedIP(ip, plain) {
				continue
			}
			conn, err := d.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
		}
		return nil, UserError("目标不可达或地址不允许")
	}
	if ca := os.Getenv("EIR_BACKUP_CA_FILE"); ca != "" {
		pem, e := os.ReadFile(ca)
		if e != nil {
			return nil, e
		}
		pool, e := x509.SystemCertPool()
		if e != nil {
			return nil, e
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, UserError("无效的 CA")
		}
		t.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	return &http.Client{Transport: t, Timeout: 2 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, nil
}

func (s Storage) open(secret string) (remote, error) {
	u, e := url.Parse(s.Endpoint)
	if e != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(u.Scheme == "http" && s.AllowHTTP)) {
		return nil, UserError("请检查 HTTPS 地址或启用内网 HTTP")
	}
	s.Prefix = strings.Trim(s.Prefix, "/")
	if s.Prefix != "" && (path.Clean(s.Prefix) != s.Prefix || strings.Contains(s.Prefix, "\\") || strings.HasPrefix(s.Prefix, "..") || s.Prefix == ".") {
		return nil, UserError("无效的目录前缀")
	}
	c, e := storageClient(u.Scheme == "http")
	if e != nil {
		return nil, e
	}
	switch s.Type {
	case "webdav":
		return &dav{c, u, s.Username, secret, s.Prefix, map[string]bool{}}, nil
	case "s3":
		if s.Bucket == "" || strings.ContainsAny(s.Bucket, "/\\") || s.Username == "" || secret == "" {
			return nil, UserError("缺少 S3 凭据或桶名")
		}
		if s.Region == "" {
			s.Region = "us-east-1"
		}
		sdk := s3.New(s3.Options{Region: s.Region, BaseEndpoint: aws.String(s.Endpoint), UsePathStyle: s.PathStyle, HTTPClient: c,
			Credentials:                credentials.NewStaticCredentialsProvider(s.Username, secret, ""),
			RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired, RetryMaxAttempts: 1})
		return &bucket{sdk, s.Bucket, s.Prefix}, nil
	}
	return nil, UserError("无效存储类型")
}

type bucket struct {
	c            *s3.Client
	name, prefix string
}

func (b *bucket) put(ctx context.Context, k string, v []byte) error {
	_, e := b.c.PutObject(ctx, &s3.PutObjectInput{Bucket: &b.name, Key: aws.String(path.Join(b.prefix, k)), Body: bytes.NewReader(v)})
	return e
}
func (b *bucket) get(ctx context.Context, k string) ([]byte, error) {
	out, e := b.c.GetObject(ctx, &s3.GetObjectInput{Bucket: &b.name, Key: aws.String(path.Join(b.prefix, k))})
	if e != nil {
		return nil, e
	}
	return limited(out.Body)
}
func (b *bucket) present(ctx context.Context, o object) (bool, error) {
	out, e := b.c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: &b.name, Key: aws.String(path.Join(b.prefix, o.key()))})
	if e != nil {
		var httpErr interface{ HTTPStatusCode() int }
		if errors.As(e, &httpErr) && httpErr.HTTPStatusCode() == 404 {
			return false, nil
		}
		return false, e
	}
	return aws.ToInt64(out.ContentLength) == o.Size, nil
}
func (b *bucket) list(ctx context.Context, dir string) ([]string, error) {
	var keys []string
	p := s3.NewListObjectsV2Paginator(b.c, &s3.ListObjectsV2Input{Bucket: &b.name, Prefix: aws.String(path.Join(b.prefix, dir) + "/")})
	for p.HasMorePages() {
		page, e := p.NextPage(ctx)
		if e != nil {
			return nil, e
		}
		for _, obj := range page.Contents {
			keys = append(keys, path.Base(aws.ToString(obj.Key)))
		}
	}
	return keys, nil
}

type dav struct {
	c                      *http.Client
	base                   *url.URL
	user, password, prefix string
	dirs                   map[string]bool
}

func (d *dav) request(ctx context.Context, method, k string, data []byte) ([]byte, error) {
	u := *d.base
	u.Path = path.Join("/", u.Path, k)
	u.RawPath = ""
	if method == "MKCOL" || method == "PROPFIND" {
		u.Path += "/"
	}
	req, e := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	if d.user != "" {
		req.SetBasicAuth(d.user, d.password)
	}
	if method == "PROPFIND" {
		req.Header.Set("Depth", "1")
		req.Header.Set("Content-Type", "application/xml")
	}
	resp, e := d.c.Do(req)
	if e != nil {
		return nil, e
	}
	if method == "HEAD" {
		defer resp.Body.Close()
		switch resp.StatusCode {
		case 404:
			return nil, nil
		case 200:
			if resp.ContentLength >= 0 {
				return []byte(strconv.FormatInt(resp.ContentLength, 10)), nil
			}
		}
		return nil, errNoHead
	}
	if !(resp.StatusCode >= 200 && resp.StatusCode < 300 || method == "MKCOL" && resp.StatusCode == 405) {
		resp.Body.Close()
		return nil, fmt.Errorf("WebDAV HTTP %d", resp.StatusCode)
	}
	return limited(resp.Body)
}

var errNoHead = errors.New("WebDAV 无 HEAD 支持")

func (d *dav) present(ctx context.Context, o object) (bool, error) {
	size, e := d.request(ctx, "HEAD", path.Join(d.prefix, o.key()), nil)
	if errors.Is(e, errNoHead) {
		v, e := d.get(ctx, o.key())
		return o.check(v), e
	}
	return string(size) == strconv.FormatInt(o.Size, 10), e
}
func (d *dav) put(ctx context.Context, k string, v []byte) error {
	name := path.Join(d.prefix, k)
	dir := ""
	for _, part := range strings.Split(path.Dir(name), "/") {
		dir = path.Join(dir, part)
		if !d.dirs[dir] {
			if _, e := d.request(ctx, "MKCOL", dir, nil); e != nil {
				return e
			}
			d.dirs[dir] = true
		}
	}
	_, e := d.request(ctx, "PUT", name, v)
	return e
}
func (d *dav) get(ctx context.Context, k string) ([]byte, error) {
	return d.request(ctx, "GET", path.Join(d.prefix, k), nil)
}
func (d *dav) list(ctx context.Context, dir string) ([]string, error) {
	data, e := d.request(ctx, "PROPFIND", path.Join(d.prefix, dir), []byte(`<propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>`))
	if e != nil {
		return nil, e
	}
	var result struct {
		Paths []string `xml:"response>href"`
	}
	if e = xml.Unmarshal(data, &result); e != nil {
		return nil, e
	}
	var keys []string
	for _, name := range result.Paths {
		u, e := url.Parse(name)
		if e != nil {
			return nil, e
		}
		keys = append(keys, path.Base(u.Path))
	}
	return keys, nil
}
