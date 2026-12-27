package mailserver

import "testing"

func TestPublicOnly(t *testing.T) {
	for addr, want := range map[string]bool{
		"203.0.113.5:993": true, "[2001:4860:4860::8888]:993": true,
		"127.0.0.1:993": false, "10.0.0.1:993": false, "192.168.1.1:993": false, "169.254.169.254:80": false,
		"100.64.0.1:993": false, "[::1]:993": false, "[fd00::1]:993": false, "[::ffff:10.0.0.1]:993": false, "0.0.0.0:993": false,
	} {
		if got := publicOnly("tcp", addr, nil) == nil; got != want {
			t.Errorf("%s: allowed = %v, want %v", addr, got, want)
		}
	}
}
