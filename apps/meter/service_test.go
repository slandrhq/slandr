package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"strings"
	"testing"
	"time"
)

// The server checks the same HMAC (apps/server/src/lib/meter.ts meterSignature): a vector made by Node's crypto
func TestSignatureMatchesTheServers(t *testing.T) {
	mac := hmac.New(sha256.New, []byte("0123456789abcdef0123456789abcdef"))
	mac.Write([]byte("1794350000000.nonce-nonce-nonce-1." + `{"in":[]}`))
	if got := hex.EncodeToString(mac.Sum(nil)); got != nodeVector {
		t.Fatalf("hmac %s, Node's %s", got, nodeVector)
	}
	ts, nonce, sig := sign("0123456789abcdef0123456789abcdef", []byte(`{"in":[]}`), time.UnixMilli(1794350000000))
	if ts != "1794350000000" || len(nonce) != 32 || strings.ContainsAny(nonce, "+/=") || len(sig) != 64 {
		t.Fatalf("headers %q %q %q", ts, nonce, sig)
	}
	mac = hmac.New(sha256.New, []byte("0123456789abcdef0123456789abcdef"))
	mac.Write([]byte(ts + "." + nonce + "." + `{"in":[]}`))
	if hex.EncodeToString(mac.Sum(nil)) != sig {
		t.Fatal("sign() doesn't sign time.nonce.body")
	}
}

func TestSettings(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	good := map[string]string{"VIDEO_METER_SECRET": strings.Repeat("x", 32), "METER_LIVEKIT_URL": "ws://172.17.0.1:7880"}
	s, err := settingsFromEnv(env(good))
	if err != nil || s.api != "http://server:3000" || s.lookEvery != 20*time.Second || s.logLevel != "warn" {
		t.Fatalf("defaults: %+v %v", s, err)
	}
	for name, m := range map[string]map[string]string{
		"a short secret": {"VIDEO_METER_SECRET": "short", "METER_LIVEKIT_URL": "ws://x"},
		"no LiveKit":     {"VIDEO_METER_SECRET": strings.Repeat("x", 32)},
		"turns too fast": {"VIDEO_METER_SECRET": strings.Repeat("x", 32), "METER_LIVEKIT_URL": "ws://x", "VIDEO_METER_LOOK_EVERY": "1s"},
		"turns nonsense": {"VIDEO_METER_SECRET": strings.Repeat("x", 32), "METER_LIVEKIT_URL": "ws://x", "VIDEO_METER_LOOK_EVERY": "soon"},
	} {
		if _, err := settingsFromEnv(env(m)); err == nil {
			t.Errorf("%s: taken", name)
		}
	}
	// The secret from a file (CasaOS), its line's end trimmed; the variable wins when both are set
	readFile = func(name string) ([]byte, error) {
		if name == "/run/slandr/video_meter_secret" {
			return []byte(strings.Repeat("f", 40) + "\n"), nil
		}
		return nil, os.ErrNotExist
	}
	defer func() { readFile = os.ReadFile }()
	if s, err := settingsFromEnv(env(map[string]string{"VIDEO_METER_SECRET_FILE": "/run/slandr/video_meter_secret", "METER_LIVEKIT_URL": "ws://x"})); err != nil || s.secret != strings.Repeat("f", 40) {
		t.Errorf("from a file: %q %v", s.secret, err)
	}
	if _, err := settingsFromEnv(env(map[string]string{"VIDEO_METER_SECRET_FILE": "/nowhere", "METER_LIVEKIT_URL": "ws://x"})); err == nil {
		t.Error("a file that isn't there: taken")
	}
	good["VIDEO_METER_LOOK_EVERY"] = "30"
	if s, _ := settingsFromEnv(env(good)); s.lookEvery != 30*time.Second {
		t.Errorf("30 (seconds): %v", s.lookEvery)
	}
}

const nodeVector = "e3afd6f8a89e7ef3508ff98a36d65af1d73c391a85637f0d2a192847dd4e7e32"
