package secret

import "testing"

func TestBox(t *testing.T) {
	const key = "0123456789abcdef0123456789abcdef"
	a, _ := NewBox(key, "one")
	b, _ := NewBox(key, "two")
	s := a.Seal([]byte("x"), "ctx")
	if p, err := a.Open(s, "ctx"); err != nil || string(p) != "x" {
		t.Fatal(p, err)
	}
	if _, err := a.Open(s, "other"); err == nil {
		t.Error("opened with another context")
	}
	if _, err := b.Open(s, "ctx"); err == nil {
		t.Error("opened with another purpose")
	}
	if _, err := a.Open("", "ctx"); err == nil {
		t.Error("opened an empty value")
	}
}
