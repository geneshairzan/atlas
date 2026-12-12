package authn

import "testing"

func TestSafeNext(t *testing.T) {
	for in, want := range map[string]string{"": "/", "/a?b=1": "/a?b=1", "//evil": "/", "/\\evil": "/", "http://x": "/"} {
		if got := SafeNext(in); got != want {
			t.Errorf("SafeNext(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFailCode(t *testing.T) {
	cases := []struct {
		code   string
		status int
		want   string
	}{
		{"invalid_client", 0, "client"}, {"invalid_grant", 400, "grant"}, {"access_denied", 0, "access_denied"},
		{"access_denied", 403, "denied"}, {"x", 401, "denied"}, {"x", 500, "sentra"},
	}
	for _, c := range cases {
		if got := failCode(c.code, c.status); got != c.want {
			t.Errorf("failCode(%q,%d) = %q, want %q", c.code, c.status, got, c.want)
		}
	}
}

func TestDeriveFlags(t *testing.T) {
	if a, c := DeriveFlags([]string{"admin"}, nil); !a || !c {
		t.Error("global admin role must be platform admin")
	}
	if a, c := DeriveFlags(nil, []string{PermWorkspaceCreate}); a || !c {
		t.Error("workspace:create only")
	}
}
