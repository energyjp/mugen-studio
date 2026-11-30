package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// THE HANDOFF, WITH STAND-INS FOR THE WINDOW (updating.go afterCloseForUpdate).
//
// "window" stands in for the launcher whose webview processes hold
// app/webview-data: it keeps a file open inside dir/app, starts "swapper" with
// a stdin pipe the way afterCloseForUpdate does, waits a moment and exits.
// "swapper" first checks that the open file really blocks renaming app/ (else
// the test proves nothing), then waits with waitWriterGone and renames it.
// It does not prove the real WebView2 processes leave with their host: only
// the real MugenStudio.exe can.

const handoffRole = "MUGENSTUDIO_HANDOFF_ROLE"

// handoffRoleMain runs from TestMain (server_test.go) when this test binary
// was started as one of the stand-ins. They never return.
func handoffRoleMain() {
	switch os.Getenv(handoffRole) {
	case "window":
		handoffWindow(os.Getenv("HANDOFF_DIR"))
	case "swapper":
		handoffSwapper(os.Getenv("HANDOFF_DIR"))
	}
}

func handoffWindow(dir string) {
	f, err := os.Open(filepath.Join(dir, "app", "held.txt"))
	if err != nil {
		os.Exit(3)
	}
	_ = f // held until this process ends
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(os.Environ(), handoffRole+"=swapper")
	w, err := cmd.StdinPipe()
	if err == nil {
		err = cmd.Start()
	}
	if err != nil {
		os.Exit(4)
	}
	handoffPipe = w
	time.Sleep(1500 * time.Millisecond)
	_ = os.WriteFile(filepath.Join(dir, "window-exit.txt"), []byte(stamp()), 0o644)
	os.Exit(0)
}

func handoffSwapper(dir string) {
	report := func(s string) {
		_ = os.WriteFile(filepath.Join(dir, "result.txt"), []byte(s), 0o644)
		os.Exit(0)
	}
	app, moved := filepath.Join(dir, "app"), filepath.Join(dir, "backup-app")
	if err := os.Rename(app, moved); err == nil {
		report("CONTROL FAILED: app/ was renamed while the window held a file in it")
	}
	if !waitWriterGone(os.Stdin, 15*time.Second) {
		report("TIMEOUT: the pipe never closed")
	}
	woke := stamp()
	var err error
	for i := 0; i < 20; i++ { // renameRetry's job in the real swap
		if err = os.Rename(app, moved); err == nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		report("RENAME FAILED after the window ended: " + err.Error())
	}
	report("OK " + woke)
}

func stamp() string { return fmt.Sprint(time.Now().UnixNano()) }

func TestHandoffWaitsForTheWindowThenSwaps(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "app"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "app", "held.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(os.Environ(), handoffRole+"=window", "HANDOFF_DIR="+dir)
	if err := cmd.Run(); err != nil {
		t.Fatalf("window: %v", err)
	}
	var res string
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		if b, err := os.ReadFile(filepath.Join(dir, "result.txt")); err == nil && len(b) > 0 {
			res = string(b)
			break
		}
	}
	if !strings.HasPrefix(res, "OK ") {
		t.Fatalf("swapper: %q", res)
	}
	exit, _ := os.ReadFile(filepath.Join(dir, "window-exit.txt"))
	var woke, exited int64
	fmt.Sscan(strings.TrimPrefix(res, "OK "), &woke)
	fmt.Sscan(string(exit), &exited)
	if exited == 0 || woke < exited {
		t.Fatalf("the swapper woke (%d) before the window was done (%d)", woke, exited)
	}
	if _, err := os.Stat(filepath.Join(dir, "backup-app", "held.txt")); err != nil {
		t.Fatalf("app/ was not moved: %v", err)
	}
}
