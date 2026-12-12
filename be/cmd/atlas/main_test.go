package main

import "testing"

func TestCleanEnv(t *testing.T) {
	cases := map[string]string{
		"postgres://a@b/c":     "postgres://a@b/c",
		` "postgres://a@b/c" `: "postgres://a@b/c",
		"'x'":                  "x",
		`"x'`:                  `"x'`,
		`"`:                    `"`,
		"":                     "",
	}
	for in, want := range cases {
		if got := cleanEnv(in); got != want {
			t.Errorf("cleanEnv(%q) = %q, want %q", in, got, want)
		}
	}
}
