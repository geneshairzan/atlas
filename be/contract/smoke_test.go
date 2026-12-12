package contract

import "testing"

func TestHealth(t *testing.T) {
	c := newClient(t)
	res := c.do(t, "GET", "/api/health", nil, nil)
	res.status(t, 200)
	if res.json(t)["db"] != "connected" {
		t.Fatalf("db not connected: %s", res.body)
	}
}
