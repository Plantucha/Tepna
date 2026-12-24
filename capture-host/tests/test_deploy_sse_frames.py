# tepna-capture — tests/test_deploy_sse_frames.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The installer's stream check must be able to report success.

`deploy/sse-frames.sh` counts SSE frames so the Caddy installer can prove the live waveform actually
streams instead of trusting an HTTP status code. The first version of that check was written inline
and was **permanently broken**: an SSE stream never ends, so it is cut off on purpose and curl exits
28 every time; under `set -o pipefail` the whole `curl | grep -c` pipeline is therefore non-zero, and
the `|| N=0` fallback replaced every real count with zero. It ran once, against a config that had
just been fixed and was working, and reported `0 frames in 9 s`.

A second reading of the same defect: the fixed version printed `0` for a stream it never reached,
and `0` is also what an open stream carrying no data frames prints. One observable result stood
for three causes, and the caller acts on only one of them. CLAUDE.md ∅ asks a value nobody
measured to be null rather than 0, so the two unreached states now print no count and name
themselves on stderr.

A check that can only fail is worse than no check — the natural response is to stop believing it. So
these tests drive the real script against a real HTTP server and assert it reports the true count.
"""

import http.server
import json
import os
import shutil
import subprocess
import threading
import time

import pytest

BURST_FRAMES = 15

SCRIPT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "deploy", "sse-frames.sh")

pytestmark = pytest.mark.skipif(not shutil.which("curl"), reason="curl not installed")


class _SseHandler(http.server.BaseHTTPRequestHandler):
    """Emits frames forever, like the real webmon endpoint. Never sends Content-Length, never ends."""

    # ⚠️ RATE AND WINDOW SCALE TOGETHER, so the FRAME COUNTS are unchanged and only the clock shrinks.
    # Measured 2026-10-05: this file was 14.53 s of a 421.40 s suite, all of it real stream windows —
    # 3 + 2 + 2 + 5 + 2 + 2 = 16 s at 5 frames/s. The windows are not an artificial wait; they ARE the
    # measurement, so they cannot simply be shortened: `test_the_count_scales_with_the_window` discriminates
    # on 5 s out-counting 2 s, and a smaller window means fewer frames and a thinner margin.
    #
    # But the discriminating quantity is FRAMES, not seconds. At 50 frames/s a 0.2 s window counts the same
    # ~10 frames that 2 s counted at 5/s, and 0.5 s counts the same ~25 that 5 s did — identical counts,
    # identical margins, a tenth of the wall. `deploy/sse-frames.sh` takes the window as an argument and
    # passes it to `timeout` and `curl --max-time`, both of which accept fractional seconds.
    #
    # ⚠️ THE RATIO IS THE MARGIN, AND THE WINDOW IS NOT (measured 2026-11-29). The pair was 0.2 s
    # against 0.5 s, a 2.5x margin, and it tied at 25 frames each in the merge queue of #6235 — 25 is
    # the count the 0.5 s window produces, so the 0.2 s run reached it. `timeout` and `curl
    # --max-time` bound a window from BELOW: a starved runner delivers the kill late, so the SHORT run
    # is the one that overshoots, and it climbs toward the long count. The pair is now 0.2 s against
    # 2.0 s, which asks for a 10x overshoot instead and costs 1.5 s of wall. Measured on an idle rig:
    # the old pair read 10 against 25 in 20 of 20 runs, and the new pair reads 10 against 100 in 8 of
    # 8, at 0.21 s and 2.01 s elapsed.
    frames_per_sec = 50
    #: `/burst` writes exactly this many frames with no sleep between them, so the count a reached
    #: stream produces is EXACT and carries the same 3x margin over the floor of 5 that the paced
    #: fixture had at idle (20 of 20 runs read 15 on 2026-11-10, min 15, max 15).

    def do_GET(self):  # noqa: N802 - stdlib naming
        if self.path == "/deny":  # the endpoint answered, and refused the credential
            self.send_response(401)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"no\n")
            return
        if self.path == "/burst":
            # A BOUNDED BURST, AND THEN KEEPALIVES FOREVER — the count is the server's frame budget
            # and not a wall-clock rate, so neither side's starvation can shrink it. `/stream` paces
            # itself with `time.sleep(1 / 50)` and is the right fixture for the window-scaling test;
            # it is the wrong one for "was the stream counted at all", because that count then rides
            # on 15 handler wake-ups AND on curl's connect, inside the same 0.3 s budget. Both were
            # measured to fail: run 46364070731 on #6280 counted 2 of ~15 with rc 0, under CI load,
            # and it held the stale-bundle regen for over three hours.
            #
            # The stream still never ENDS, because that is the condition the test below exists to
            # reproduce: curl exits 28 on every good run, which is what the original inline
            # `|| N=0` turned into a permanent zero. Keepalive comments carry no `data:` line, so
            # they hold the connection open and add nothing to the count.
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            try:
                for i in range(BURST_FRAMES):
                    self.wfile.write(f"data: {json.dumps({'stream': 'ecg', 'fs': 130, 'v': [i]})}\n\n".encode())
                self.wfile.flush()
                while True:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
                    time.sleep(0.05)
            except (BrokenPipeError, ConnectionResetError):
                pass  # the client under test hung up — that is the scenario, not a fault
            return
        if self.path == "/empty":  # a stream that opens but carries no data
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            try:
                for _ in range(200):
                    self.wfile.write(b": keepalive\n\n")  # a comment line, not a data frame
                    self.wfile.flush()
                    time.sleep(0.1)
            except (BrokenPipeError, ConnectionResetError):
                pass  # the client under test hung up — that is the scenario, not a fault
            return
        if self.path == "/late":  # the response itself is late, as on a loaded runner
            time.sleep(0.5)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            i = 0
            while True:
                payload = json.dumps({"stream": "ecg", "fs": 130, "v": [i]})
                self.wfile.write(f"data: {payload}\n\n".encode())
                self.wfile.flush()
                i += 1
                time.sleep(1.0 / self.frames_per_sec)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the test client closing the stream is the point of this fixture, not a fault

    def log_message(self, *a):  # keep pytest output clean
        pass


@pytest.fixture()
def server():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _SseHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def _run(url, secs=3):
    r = subprocess.run(["bash", SCRIPT, url, str(secs)], capture_output=True, text=True, timeout=secs + 20)
    return r


def _reach(url, secs):
    """Run the script with a window that covers curl's connect, and return (result, window, elapsed).

    A short window has two parts: the connect, and the frames. A loaded runner can spend all of a
    0.2 s window on the connect, and the script then correctly reports status 3 for a stream it did
    not reach. That state says nothing about the property under test, so the window doubles and the
    run repeats. Only the curl timeout before a response repeats. Each other status returns at once,
    and a script that always reports status 3 still fails after the last window.
    """
    for window in (secs * 2**k for k in range(6)):
        t0 = time.monotonic()
        r = _run(url, window)
        elapsed = time.monotonic() - t0
        if not (r.returncode == 3 and "(curl exit 28)" in r.stderr):
            break
    return r, window, elapsed


# ── the defect ────────────────────────────────────────────────────────────────────────────────
def test_a_live_stream_is_counted_and_not_reported_as_zero(server):
    """THE bug. The inline version returned 0 here, on a stream that was delivering frames.

    This asks for an EXACT count, against `/burst`, whose frame budget the test sets. The question
    is whether a reached stream gets counted at all, and that question has no rate in it — so the
    old form, `>= 5` frames of a paced 50/s stream inside a 0.3 s window, was measuring the
    runner's scheduler as much as the script. The window is generous for the same reason: it has to
    cover curl's connect under load, and nothing else, because the frames are already in flight.
    `test_the_count_scales_with_the_window` is where the budget belongs, and it keeps `/stream`.
    """
    r, _, _ = _reach(server + "/burst", 1.0)
    n = int(r.stdout.strip())
    assert n == BURST_FRAMES, (
        f"a reached stream must count every frame it was sent: got {n} of {BURST_FRAMES} (rc {r.returncode}, stderr {r.stderr!r})"
    )


def test_exit_status_is_success_even_though_curl_times_out(server):
    """curl exits 28 by design here. The script must not propagate that as failure, or every caller
    that checks `$?` concludes the stream is broken."""
    r, _, _ = _reach(server + "/stream", 0.2)
    assert r.returncode == 0, f"script failed with {r.returncode}: {r.stderr!r}"


def test_the_count_scales_with_the_window(server):
    """A count that ignores its time budget would pass the test above while measuring nothing.

    The windows sit 10x apart, for the reason the `frames_per_sec` block states: a late kill lifts
    the SHORT count toward the long one, so the margin has to absorb an overshoot. The elapsed times
    ride in the message, because the next tie must name its own cause instead of needing a rerun.
    """
    short_r, short_w, short_s = _reach(server + "/stream", 0.2)
    long_r, long_w, long_s = _reach(server + "/stream", 10 * short_w)
    short, long = int(short_r.stdout.strip()), int(long_r.stdout.strip())
    assert long > short, (
        f"{long_w} s ({long} frames over {long_s:.2f} s) should out-count {short_w} s ({short} frames over "
        f"{short_s:.2f} s); an elapsed time well past its own window means the runner delivered the "
        f"kill late, and the short run then counts what the long one does"
    )


# ── it must still be able to say no ───────────────────────────────────────────────────────────
def test_a_stream_with_no_data_frames_counts_zero(server):
    """Keepalive comments are not frames. Fixing the false negative must not create a false green."""
    r, _, _ = _reach(server + "/empty", 0.2)
    assert r.stdout.strip() == "0"
    assert r.returncode == 0


def test_an_unreachable_url_REFUSES_instead_of_counting_zero(server):
    """A refused connection counted nothing, so it must print no count.

    This test replaces one that pinned the opposite. It asserted `0` and exit 0 here, which is byte
    for byte what an open stream carrying no data frames prints. The installer reads that state as
    an encoder buffering the stream, and an unreached endpoint cannot support that conclusion.
    """
    r = subprocess.run(["bash", SCRIPT, "http://127.0.0.1:1/nope", "2"], capture_output=True, text=True, timeout=30)
    assert r.returncode == 3, f"expected the no-response status, got {r.returncode}: {r.stderr!r}"
    assert r.stdout.strip() == "", f"a count was printed for a stream nobody reached: {r.stdout!r}"
    assert "no HTTP response" in r.stderr


def test_a_rejected_endpoint_is_not_reported_as_an_empty_stream(server):
    """A 401 behind the auth block answered and carried no frames. Counting 0 there blames the
    encoder for a credential fault."""
    r, _, _ = _reach(server + "/deny", 0.5)
    assert r.returncode == 4, f"expected the non-2xx status, got {r.returncode}: {r.stderr!r}"
    assert r.stdout.strip() == "", f"a count was printed for a refused endpoint: {r.stdout!r}"
    assert "401" in r.stderr


def test_the_three_absent_frame_states_are_DISTINGUISHABLE(server):
    """The defect was one observable result for three causes. Hold all three apart in one place."""
    empty, _, _ = _reach(server + "/empty", 0.2)
    denied, _, _ = _reach(server + "/deny", 0.5)
    gone = subprocess.run(["bash", SCRIPT, "http://127.0.0.1:1/nope", "2"], capture_output=True, text=True, timeout=30)
    seen = {(r.stdout.strip(), r.returncode) for r in (empty, denied, gone)}
    assert len(seen) == 3, f"three causes produced {len(seen)} distinct result(s): {seen}"
    assert (empty.stdout.strip(), empty.returncode) == ("0", 0), "only a reached stream reports a count"


def test_the_window_and_not_the_belt_ends_the_run(server):
    """`timeout` is the belt over `--max-time` and must fire later. Were it firing first it would
    SIGTERM curl before the --write-out line, and a live stream would read as no response. So the
    run ends on the window, and the belt stays well clear of it."""
    r, window, elapsed = _reach(server + "/stream", 0.3)
    assert r.returncode == 0, f"a reached stream reported status {r.returncode}: {r.stderr!r}"
    assert elapsed < window + 2.7, f"the run took {elapsed:.2f} s for a {window} s window — the belt fired first"


def test_a_stream_that_answers_late_gets_a_wider_window(server):
    """`/late` answers after 0.5 s, which stands for a connect on a loaded runner. The first window
    must report status 3, because the script reached nothing. The wider window then counts frames."""
    first = _run(server + "/late", 0.2)
    assert (first.returncode, first.stdout) == (3, ""), f"the first window reached a stream: {first!r}"
    r, window, _ = _reach(server + "/late", 0.2)
    assert r.returncode == 0, f"a late stream reported status {r.returncode}: {r.stderr!r}"
    assert window > 0.5, f"a {window} s window cannot reach a stream that answers after 0.5 s"
    assert int(r.stdout.strip()) > 0


def test_a_refused_connection_does_not_repeat():
    """Only a timeout before a response widens the window. A refusal is an answer about the target."""
    r, window, _ = _reach("http://127.0.0.1:1/nope", 0.2)
    assert (r.returncode, window) == (3, 0.2), f"status {r.returncode} after a {window} s window: {r.stderr!r}"


# ── the properties the installer depends on ───────────────────────────────────────────────────
def test_it_advertises_gzip_like_a_browser():
    """Without --compressed this check is blind to the exact bug it exists to catch: a plain curl
    does not advertise gzip, so it never sees the encoder buffering."""
    assert "--compressed" in open(SCRIPT, encoding="utf-8").read()


def test_the_installer_delegates_to_this_script_instead_of_counting_inline():
    """Inline counting under pipefail is what broke. Keep the tested path the only path."""
    inst = os.path.join(os.path.dirname(SCRIPT), "expose-monitor.sh")
    body = open(inst, encoding="utf-8").read()
    after = body.split("systemctl reload caddy")[-1]
    assert "sse-frames.sh" in after, "the installer must use the tested counter"
    assert "grep -c '^data:'" not in after, "counting frames inline in the installer reintroduces the pipefail clobber"


def test_the_installer_reads_the_counters_status_before_its_count():
    """A refusal prints no count. A caller reading only stdout turns that into `0 frames`, which is
    the buffering diagnosis — the one conclusion an unreached stream cannot support."""
    inst = os.path.join(os.path.dirname(SCRIPT), "expose-monitor.sh")
    after = open(inst, encoding="utf-8").read().split("systemctl reload caddy")[-1]
    assert "UNMEASURED" in after, "the installer must name an unmeasured stream as unmeasured"
    assert "${N:-0}" not in after, "defaulting the count to 0 restores the reading the script refuses"
