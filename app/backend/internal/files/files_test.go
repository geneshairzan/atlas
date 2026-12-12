package files

import "testing"

// Port of app/frontend/tests/engine/attachments.test.ts (attachment checks).
func TestCheckMagic(t *testing.T) {
	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0}
	zip := append([]byte{0x50, 0x4b, 0x03, 0x04}, "[Content_Types].xml word/document.xml"...)
	for _, c := range []struct {
		b    []byte
		ext  string
		want bool // ok
	}{
		{png, "png", true},
		{[]byte("%PDF-1.7"), "png", false},
		{[]byte("%PDF-1.7 ..."), "pdf", true},
		{[]byte("a,b\n1,2\n"), "csv", true},
		{[]byte{0x61, 0, 0x62}, "txt", false},
		{[]byte{0xff, 0xfe}, "txt", false},
		{zip, "docx", true},
		{zip, "xlsx", false},
	} {
		if got := CheckMagic(c.b, TypeFor(c.ext)) == ""; got != c.want {
			t.Errorf("%s %q: %v", c.ext, c.b, got)
		}
	}
	if m := CheckMagic(append(zip, "word/vbaProject.bin"...), TypeFor("docx")); m != "macro-enabled Office files are not allowed" {
		t.Fatal(m)
	}
	for _, ext := range []string{"svg", "html", "docm", "xlsm", "pptm", "exe"} {
		if TypeFor(ext) != nil {
			t.Fatal(ext)
		}
	}
}

func TestSanitizeFilename(t *testing.T) {
	for in, want := range map[string]string{
		"../../etc/passwd":      "passwd",
		`C:\x\re"po<rt>.pdf`:    "report.pdf",
		".hidden":               "file.hidden",
		"":                      "file",
		"/":                     "file",
		"dir/":                  "dir",
		"  spaced name.txt\x00": "spaced name.txt",
	} {
		if got := SanitizeFilename(in); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}

func TestBlobs(t *testing.T) {
	t.Setenv("STORAGE_DIR", t.TempDir())
	sha := "ab" + "cd" + "0123456789abcdef0123456789abcdef0123456789abcdef0123456789ab"
	key, err := PutBlob(sha, []byte("x"))
	if err != nil || key != "ab/cd/"+sha {
		t.Fatal(key, err)
	}
	if b, err := ReadBlob(key); err != nil || string(b) != "x" {
		t.Fatal(b, err)
	}
	if _, err := BlobPath("../escape"); err == nil {
		t.Fatal("escape allowed")
	}
	if err := DeleteBlob(key); err != nil || DeleteBlob(key) != nil {
		t.Fatal(err)
	}
	if _, err := BlobKeyFor("nope"); err == nil {
		t.Fatal("bad sha accepted")
	}
}
