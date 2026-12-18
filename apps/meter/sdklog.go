package main

import (
	"context"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/go-logr/logr"
	protoLogger "github.com/livekit/protocol/logger"
)

// LiveKit's SDK's own lines (0.10.0 k11f, finding 8 of k11e): through the meter's log, one line each with no stack
// trace, and the same message at most once a minute, the next one saying how many were held back. When LiveKit
// restarted under a call the meter was in, its SDK's zap logger printed 36 errors with their stack traces (264 lines)
// at METER_LOG=warn, as it tried to resume its old listeners. Errors only, unless METER_LOG=debug (then its info too).
func sdkLogger(level string) protoLogger.Logger {
	min := slog.LevelError
	if level == "debug" {
		min = slog.LevelInfo
	}
	h := slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: min}).WithAttrs([]slog.Attr{slog.String("from", "livekit-sdk")})
	return protoLogger.LogRLogger(logr.FromSlogHandler(newOnceAMinute(h, time.Now)))
}

// onceAMinute passes a message once a minute and holds back the rest, counting them
type onceAMinute struct {
	slog.Handler
	st  *onceState
	now func() time.Time
}

type onceState struct {
	mu   sync.Mutex
	last map[string]time.Time
	held map[string]int
}

func newOnceAMinute(h slog.Handler, now func() time.Time) onceAMinute {
	return onceAMinute{Handler: h, st: &onceState{last: map[string]time.Time{}, held: map[string]int{}}, now: now}
}

func (h onceAMinute) Handle(ctx context.Context, r slog.Record) error {
	st := h.st
	st.mu.Lock()
	t := h.now()
	if at, ok := st.last[r.Message]; ok && t.Sub(at) < time.Minute {
		st.held[r.Message]++
		st.mu.Unlock()
		return nil
	}
	n := st.held[r.Message]
	st.last[r.Message] = t
	delete(st.held, r.Message)
	if len(st.last) > 256 {
		for k, at := range st.last {
			if t.Sub(at) >= time.Minute {
				delete(st.last, k)
				delete(st.held, k)
			}
		}
	}
	st.mu.Unlock()
	if n > 0 {
		r = r.Clone()
		r.AddAttrs(slog.Int("held_back_in_the_minute_before", n))
	}
	return h.Handler.Handle(ctx, r)
}

func (h onceAMinute) WithAttrs(a []slog.Attr) slog.Handler {
	return onceAMinute{Handler: h.Handler.WithAttrs(a), st: h.st, now: h.now}
}

func (h onceAMinute) WithGroup(g string) slog.Handler {
	return onceAMinute{Handler: h.Handler.WithGroup(g), st: h.st, now: h.now}
}
