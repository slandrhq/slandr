package main

import (
	"bytes"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/go-logr/logr"
	protoLogger "github.com/livekit/protocol/logger"
)

// k11e's finding 8: a LiveKit restart under a call took 36 SDK errors with their stack traces (264 lines). Now each is
// one line with no stack trace, and the same message at most once a minute, the next saying how many were held back.
func TestSDKLinesOneEachOnceAMinute(t *testing.T) {
	var buf bytes.Buffer
	now := time.Unix(1_800_000_000, 0)
	h := slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelError}).WithAttrs([]slog.Attr{slog.String("from", "livekit-sdk")})
	l := protoLogger.LogRLogger(logr.FromSlogHandler(newOnceAMinute(h, func() time.Time { return now })))
	reset := errors.New("read tcp 172.19.0.5:59510->172.17.0.1:7880: read: connection reset by peer")
	for i := 0; i < 36; i++ {
		l.Errorw("error establishing signal connection", reset, "duration", "6.6ms")
	}
	l.Warnw("a warning, below the level", nil)
	l.Errorw("another error", reset)
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("36 of one error and one other: %d lines, want 2:\n%s", len(lines), buf.String())
	}
	if strings.Contains(buf.String(), "goroutine") || strings.Contains(buf.String(), ".go:") {
		t.Fatalf("a stack trace or a caller in the lines:\n%s", buf.String())
	}
	if !strings.Contains(lines[0], "from=livekit-sdk") || !strings.Contains(lines[0], "connection reset by peer") {
		t.Fatalf("the line says where it's from and the error: %s", lines[0])
	}
	now = now.Add(61 * time.Second)
	l.Errorw("error establishing signal connection", reset)
	out := strings.TrimSpace(buf.String())
	last := out[strings.LastIndex(out, "\n")+1:]
	if !strings.Contains(last, "held_back_in_the_minute_before=35") {
		t.Fatalf("a minute on, the next one says how many were held back: %s", last)
	}
}
