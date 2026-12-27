package config

import "testing"

func TestUserAllowed(t *testing.T) {
	c := &Config{AllowedUsers: []string{"alice", "bob@example.jp", "example.com"}}
	for _, tt := range []struct {
		user, email string
		want        bool
	}{
		{"alice", "", true}, {"Alice", "x@other.jp", true}, {"x", "Bob@example.jp", true}, {"x", "any@example.com", true},
		{"bob", "", false}, {"bob@example.jp", "", false}, {"example.com", "", false}, {"x", "x@example.jp", false}, {"", "", false},
	} {
		if got := c.UserAllowed(tt.user, tt.email); got != tt.want {
			t.Errorf("%q %q: got %v", tt.user, tt.email, got)
		}
	}
	if !(&Config{}).UserAllowed("anyone", "") {
		t.Error("an empty list must allow everyone")
	}
}
