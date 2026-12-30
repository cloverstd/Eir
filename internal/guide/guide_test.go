package guide

import (
	"testing"
	"time"
)

func TestTiming(t *testing.T) {
	for code, want := range map[byte]string{1: "before_meal", 2: "after_meal", 3: "fasting"} {
		if got := Timing(0x16, code); got == nil || *got != want {
			t.Fatalf("meal %d: %v", code, got)
		}
		if Timing(0x06, code) != nil {
			t.Fatal("unexpected timing without a context flag")
		}
	}
	for _, code := range []byte{0, 4, 5, 255} {
		if Timing(0x16, code) != nil {
			t.Fatal(code)
		}
	}
}

func TestParse(t *testing.T) {
	raw := []byte{0x17, 42, 0, 0xea, 7, 12, 22, 23, 50, 0, 30, 0, 56, 0xc0, 0x11}
	loc := time.FixedZone("east", 8*3600)
	r, e := Parse(raw, loc)
	if e != nil || r.Sequence != 42 || r.MMol != 5.6 || r.Time.Format(time.RFC3339) != "2026-12-23T00:20:00+08:00" {
		t.Fatal(r, e)
	}
	negative := append([]byte{}, raw...)
	negative[10], negative[11] = 0x24, 0xfa
	if v, err := Parse(negative, loc); err != nil || v.Time.Sub(r.Time) != -1530*time.Minute {
		t.Fatal(v, err)
	}
	for i := range raw {
		if _, e := Parse(raw[:i], loc); e == nil {
			t.Fatal(i)
		}
	}
	for i, v := range map[int]byte{0: 1, 5: 13, 6: 32, 7: 24, 8: 60, 13: 0xc8, 14: 0x1a} {
		b := append([]byte{}, raw...)
		b[i] = v
		if _, err := Parse(b, loc); err == nil {
			t.Fatal(i)
		}
	}
	b := append(append([]byte{10}, raw[1:10]...), 1, 0xd0, 0x11, 0, 0)
	if v, e := Parse(b, loc); e != nil || v.MMol != 5.6 {
		t.Fatal(v, e)
	}
	b[13] = 32
	if _, e := Parse(b, loc); e == nil {
		t.Fatal("sensor fault")
	}
}
