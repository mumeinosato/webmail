package auth

import "testing"

func TestSafeReturn(t *testing.T) {
	for in, want := range map[string]string{
		"/?a=1": "/?a=1", "": "/", "https://evil.example": "/", "//evil.example": "/", `/\evil.example`: "/", "evil": "/",
	} {
		if got := safeReturn(in); got != want {
			t.Errorf("safeReturn(%q) = %q, want %q", in, got, want)
		}
	}
}
