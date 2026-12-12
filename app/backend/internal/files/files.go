// Package files is the attachment store: content-addressed blobs under STORAGE_DIR plus the
// attachments table (type allow-list, magic-byte checks, dedupe by sha256 per workspace).
package files

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
)

// ---- Blob storage ----

// StorageRoot is STORAGE_DIR (default ./storage) as an absolute path, read on every call.
func StorageRoot() string {
	dir := "./storage"
	if _, ok := os.LookupEnv("STORAGE_DIR"); ok {
		dir = httpx.Env("STORAGE_DIR")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return dir
	}
	return abs
}

var shaRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

// BlobKeyFor is "ab/cd/<sha256>".
func BlobKeyFor(sha string) (string, error) {
	if !shaRe.MatchString(sha) {
		return "", errors.New("invalid sha256")
	}
	return sha[:2] + "/" + sha[2:4] + "/" + sha, nil
}

// BlobPath resolves a key inside the storage root; keys that escape it are an error.
func BlobPath(key string) (string, error) {
	root := StorageRoot()
	full := filepath.Join(root, key)
	if !strings.HasPrefix(full, root+string(filepath.Separator)) {
		return "", errors.New("invalid blob key")
	}
	return full, nil
}

// PutBlob writes once; an existing blob with the same key is kept (same content by construction).
func PutBlob(sha string, b []byte) (string, error) {
	key, err := BlobKeyFor(sha)
	if err != nil {
		return "", err
	}
	full, err := BlobPath(key)
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(full); err == nil {
		return key, nil
	}
	if err := os.MkdirAll(filepath.Dir(full), 0o777); err != nil {
		return "", err
	}
	r := make([]byte, 6)
	_, _ = rand.Read(r)
	tmp := full + "." + hex.EncodeToString(r) + ".tmp"
	if err := os.WriteFile(tmp, b, 0o640); err != nil {
		return "", err
	}
	return key, os.Rename(tmp, full)
}

func ReadBlob(key string) ([]byte, error) {
	full, err := BlobPath(key)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(full)
}

// DeleteBlob removes a blob; a missing file is not an error.
func DeleteBlob(key string) error {
	full, err := BlobPath(key)
	if err != nil {
		return err
	}
	if err := os.Remove(full); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// ---- Types and checks ----

type TypeInfo struct {
	Ext, Mime, Kind, OOXMLDir string
}

// AllowedTypes is the upload allow-list in the Node key order (it is returned in 415 details).
// Macro-enabled formats (docm, xlsm, pptm) and SVG/HTML are not listed, so they are rejected.
var AllowedTypes = []TypeInfo{
	{"png", "image/png", "png", ""},
	{"jpg", "image/jpeg", "jpg", ""},
	{"jpeg", "image/jpeg", "jpg", ""},
	{"gif", "image/gif", "gif", ""},
	{"webp", "image/webp", "webp", ""},
	{"pdf", "application/pdf", "pdf", ""},
	{"docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "ooxml", "word/"},
	{"xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "ooxml", "xl/"},
	{"pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "ooxml", "ppt/"},
	{"doc", "application/msword", "ole", ""},
	{"xls", "application/vnd.ms-excel", "ole", ""},
	{"csv", "text/csv", "text", ""},
	{"md", "text/markdown", "text", ""},
	{"markdown", "text/markdown", "text", ""},
	{"txt", "text/plain", "text", ""},
}

// TypeFor returns the allow-list entry for an extension, or nil.
func TypeFor(ext string) *TypeInfo {
	for i := range AllowedTypes {
		if AllowedTypes[i].Ext == ext {
			return &AllowedTypes[i]
		}
	}
	return nil
}

// IsImageMime: raster image mimes that may be served inline.
func IsImageMime(mime string) bool {
	switch mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return true
	}
	return false
}

// MaxUploadBytes is MAX_UPLOAD_BYTES, default 25 MiB.
func MaxUploadBytes() float64 {
	if f, err := strconv.ParseFloat(httpx.Env("MAX_UPLOAD_BYTES"), 64); err == nil && f != 0 && !math.IsNaN(f) {
		return f
	}
	return 25 * 1024 * 1024
}

// FormatBytes prints a byte count like a JavaScript number.
func FormatBytes(n float64) string { return strconv.FormatFloat(n, 'f', -1, 64) }

// CheckMagic returns an error message or "".
func CheckMagic(b []byte, info *TypeInfo) string {
	has := func(sig string, off int) bool { return len(b) >= off+len(sig) && string(b[off:off+len(sig)]) == sig }
	switch info.Kind {
	case "png":
		if !has("\x89PNG\r\n\x1a\n", 0) {
			return "not a PNG file"
		}
	case "jpg":
		if !has("\xff\xd8\xff", 0) {
			return "not a JPEG file"
		}
	case "gif":
		if !has("GIF87a", 0) && !has("GIF89a", 0) {
			return "not a GIF file"
		}
	case "webp":
		if !has("RIFF", 0) || !has("WEBP", 8) {
			return "not a WebP file"
		}
	case "pdf":
		if !has("%PDF-", 0) {
			return "not a PDF file"
		}
	case "ole":
		if !has("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", 0) {
			return "not a legacy Office file"
		}
	case "ooxml":
		if !has("PK\x03\x04", 0) {
			return "not an Office Open XML file"
		}
		// Zip entry names are stored uncompressed, so a byte search finds them.
		if !bytes.Contains(b, []byte("[Content_Types].xml")) || (info.OOXMLDir != "" && !bytes.Contains(b, []byte(info.OOXMLDir))) {
			return "Office file structure does not match its extension"
		}
		if bytes.Contains(b, []byte("vbaProject.bin")) {
			return "macro-enabled Office files are not allowed"
		}
	case "text":
		if bytes.IndexByte(b, 0) >= 0 {
			return "text file contains binary data"
		}
		if !utf8.Valid(b) {
			return "text file is not valid UTF-8"
		}
	}
	return ""
}

var badNameChars = regexp.MustCompile("[\x00-\x1f\x7f\"<>|]")

// SanitizeFilename strips directories and control characters and keeps it readable.
func SanitizeFilename(name string) string {
	s := strings.TrimRight(strings.ReplaceAll(name, `\`, "/"), "/")
	s = s[strings.LastIndex(s, "/")+1:]
	s = strings.TrimFunc(badNameChars.ReplaceAllString(s, ""), isJSSpace)
	// slice(-200) in UTF-16 units
	if u := []rune(s); utf16Len(u) > 200 {
		for utf16Len(u) > 200 {
			u = u[1:]
		}
		s = string(u)
	}
	if s == "" {
		s = "file"
	}
	if strings.HasPrefix(s, ".") {
		s = "file" + s
	}
	return s
}

func utf16Len(rs []rune) int {
	n := 0
	for _, r := range rs {
		n++
		if r >= 0x10000 {
			n++
		}
	}
	return n
}

func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

// ScanHook is the malware scan hook; return a non-empty reason to reject.
// shortcut: no scanner is plugged in (same as Node); wire ClamAV here before loading client data.
var ScanHook = func(b []byte, filename, mime, sha string) (reason string, err error) { return "", nil }

type Attachment struct {
	ID             string     `db:"id"`
	WorkspaceID    string     `db:"workspace_id"`
	SHA256         string     `db:"sha256"`
	Filename       string     `db:"filename"`
	Mime           string     `db:"mime"`
	Size           int64      `db:"size"`
	BlobKey        string     `db:"blob_key"`
	UploadedByType string     `db:"uploaded_by_type"`
	UploadedByID   *string    `db:"uploaded_by_id"`
	FirstLinkedAt  *time.Time `db:"first_linked_at"`
	CreatedAt      time.Time  `db:"created_at"`
}

// SaveAttachment validates, stores and records an attachment; dedupes by sha256 per workspace.
// Audited as attachment.upload. Returns the row and whether it already existed.
func SaveAttachment(ctx context.Context, db store.DB, ws *store.Workspace, actor audit.Actor, name string, b []byte, meta httpx.Meta) (*Attachment, bool, error) {
	filename := SanitizeFilename(name)
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(filename), "."))
	info := TypeFor(ext)
	if info == nil {
		allowed := make([]string, len(AllowedTypes))
		for i, t := range AllowedTypes {
			allowed[i] = t.Ext
		}
		shown := ext
		if shown == "" {
			shown = "?"
		}
		return nil, false, httpx.E(415, "unsupported_type", "File type '."+shown+"' is not allowed").With(map[string]any{"allowed": allowed})
	}
	max := MaxUploadBytes()
	if len(b) == 0 {
		return nil, false, httpx.E(400, "invalid", "File is empty")
	}
	if float64(len(b)) > max {
		return nil, false, TooLarge(max)
	}
	if msg := CheckMagic(b, info); msg != "" {
		return nil, false, httpx.E(415, "type_mismatch", fmt.Sprintf("Rejected '%s': %s", filename, msg))
	}
	sum := sha256.Sum256(b)
	sha := hex.EncodeToString(sum[:])
	if reason, err := ScanHook(b, filename, info.Mime, sha); err != nil {
		return nil, false, err
	} else if reason != "" {
		return nil, false, httpx.E(422, "rejected_by_scan", "File rejected by scanner: "+reason)
	}

	find := func() (*Attachment, error) {
		return store.One[Attachment](ctx, db, `SELECT * FROM attachments WHERE workspace_id = $1 AND sha256 = $2 LIMIT 1`, ws.ID, sha)
	}
	existing, err := find()
	if err != nil {
		return nil, false, err
	}
	dedup := existing != nil
	if existing == nil {
		key, err := PutBlob(sha, b)
		if err != nil {
			return nil, false, err
		}
		var by *string
		if actor.Type != "system" {
			by = actor.ID
		}
		if existing, err = store.One[Attachment](ctx, db, `INSERT INTO attachments (workspace_id, sha256, filename, mime, size, blob_key, uploaded_by_type, uploaded_by_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING *`, ws.ID, sha, filename, info.Mime, len(b), key, actor.Type, by); err != nil {
			return nil, false, err
		}
		dedup = existing == nil
		if existing == nil {
			if existing, err = find(); err != nil {
				return nil, false, err
			}
		}
	}
	err = audit.Record(ctx, db, audit.Event{WorkspaceID: &ws.ID, Actor: actor, Action: "attachment.upload", EntityType: "attachment", EntityID: &existing.ID,
		After: map[string]any{"filename": filename, "mime": info.Mime, "size": len(b), "sha256": sha, "deduplicated": dedup}, Meta: meta})
	return existing, dedup, err
}

// TooLarge is the 413 error for uploads over max bytes.
func TooLarge(max float64) error {
	return httpx.E(413, "too_large", "File exceeds "+FormatBytes(max)+" bytes").With(map[string]any{"max_bytes": max})
}

// URL is the raw download path.
func URL(slug, id string) string { return "/api/v1/w/" + slug + "/attachments/" + id + "/raw" }

// Markdown is the snippet to embed an attachment: an image for raster images, else a link.
func Markdown(a *Attachment) string {
	name := strings.NewReplacer("[", "", "]", "").Replace(a.Filename)
	if IsImageMime(a.Mime) {
		return "![" + name + "](att:" + a.ID + ")"
	}
	return "[" + name + "](att:" + a.ID + ")"
}
