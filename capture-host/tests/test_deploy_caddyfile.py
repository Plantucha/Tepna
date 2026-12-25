# tepna-capture — tests/test_deploy_caddyfile.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The reverse proxy must not compress the live stream.

Caddy's encoder buffers until a deflate block fills. An SSE stream never ends, so a bare
`encode gzip` — whose default match includes `text/*`, and `text/event-stream` is a `text/*` —
holds the waveform hostage indefinitely. Measured on the box 2026-07-26 before the fix:
`/api/stream/ecg` delivered **0 frames in 30 s** to a gzip-capable client while delivering 15 in
8 s to one that did not advertise gzip, and `/api/stream/_all` arrived in 26-second clumps.

Two things made this survive review for a day:

* `flush_interval -1` was already set, with a comment saying it exists so the scope paints. It
  unbuffers the *proxy*. Nothing unbuffered the *encoder*. A half-fix reads exactly like a fix.
* Every post-install check was an HTTP status code, and the broken config returned 200 on every
  path. `curl` without `--compressed` does not advertise gzip, so the one tool used to verify it
  was the one client on the network immune to the bug. Browsers always advertise gzip.

So this test asserts the property directly against the config the deploy script generates.
"""

import fnmatch
import os
import re
import subprocess
import sys

import pytest

DEPLOY = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "deploy")
SCRIPT = os.path.join(DEPLOY, "expose-monitor.sh")

# Content types Caddy would be asked to encode. The stream is the one that must never be in the set.
SSE = "text/event-stream"
MUST_COMPRESS = [
    "text/html; charset=utf-8",
    "application/json; charset=utf-8",
    "text/css; charset=utf-8",
    "text/plain; charset=utf-8",
    "text/javascript; charset=utf-8",
]


def _generate(auth=""):
    """Run the deploy script's own config generator — not a copy of it.

    Asserting against a re-typed config would only prove the test agrees with the test. The
    generator is a python heredoc inside the shell script; extract and execute that.
    """
    src = open(SCRIPT, encoding="utf-8").read()
    m = re.search(r"<<'PY'\n(.*?)\nPY\n", src, re.S)
    assert m, "could not find the python config generator in expose-monitor.sh"
    out = os.path.join(os.environ.get("PYTEST_TMP", "/tmp"), "Caddyfile.gen.test")
    subprocess.run([sys.executable, "-c", m.group(1), out], env={**os.environ, "AUTH": auth}, check=True)
    return open(out, encoding="utf-8").read()


# What Caddy compresses when `encode` carries no `match` block. Empirically confirmed against the
# box's Caddy 2.6.2 on 2026-07-26: a bare `encode gzip` returned `Content-Encoding: gzip` on a
# `text/event-stream` response. `text/*` is the entry that swallows the stream.
CADDY_DEFAULT_MATCH = [
    "text/*",
    "application/json*",
    "application/javascript*",
    "application/xhtml+xml*",
    "application/atom+xml*",
    "application/rss+xml*",
    "image/svg+xml*",
    "application/wasm*",
]


def _has_explicit_match(cfg):
    m = re.search(r"\n\tencode\s+\S+\s*\{(.*?)\n\t\}\n", cfg, re.S)
    return bool(m) and "match" in m.group(1)


def _encode_patterns(cfg):
    """The Content-Type globs the encoder will actually apply.

    With no explicit `match`, Caddy applies its own default — so returning that default here (rather
    than None) keeps every downstream assertion meaningful, and makes a bare `encode gzip` fail on
    the property that matters instead of on a TypeError.
    """
    m = re.search(r"\n\tencode\s+\S+\s*\{(.*?)\n\t\}\n", cfg, re.S)
    if not m or "match" not in m.group(1):
        return list(CADDY_DEFAULT_MATCH)
    return re.findall(r"header\s+Content-Type\s+(\S+)", m.group(1))


def _matches(patterns, ctype):
    """Caddy header matching is case-insensitive with `*` wildcards."""
    return any(fnmatch.fnmatch(ctype.lower(), p.lower()) for p in patterns)


# ── the property that broke ───────────────────────────────────────────────────────────────────
def test_encode_has_an_explicit_match_block():
    """A bare `encode gzip` takes Caddy's default match, and that default includes text/*."""
    assert _has_explicit_match(_generate()), (
        "encode must carry an explicit `match` — the default one compresses text/event-stream"
    )


def test_the_event_stream_is_never_compressed():
    """THE bug. `text/event-stream` reaching the encoder means a frozen waveform in every browser."""
    pats = _encode_patterns(_generate())
    assert not _matches(pats, SSE), (
        f"{SSE} matches {[p for p in pats if fnmatch.fnmatch(SSE, p.lower())]} — "
        "the live stream will be buffered until a deflate block fills, i.e. never"
    )


def test_no_bare_text_wildcard():
    """`text/*` is the specific glob that swallowed the stream. Name the subtypes instead."""
    pats = _encode_patterns(_generate())
    assert "text/*" not in [p.lower() for p in pats], (
        "text/* includes text/event-stream; list text/html*, text/css*, ... explicitly"
    )


def test_compression_is_still_applied_to_what_should_be_compressed():
    """Excluding the stream must not turn into excluding everything — this is served over wifi to a
    phone, and monitor.html is not small. A fix that silently disables gzip is a different bug."""
    pats = _encode_patterns(_generate())
    for ct in MUST_COMPRESS:
        assert _matches(pats, ct), f"{ct} should still be gzipped, no pattern in {pats} matches it"


def test_javascript_is_matched_under_the_content_type_go_actually_sends():
    """Go's mime table maps .js to text/javascript, not application/javascript. Listing only the
    application/ form would quietly stop compressing every Dex bundle's scripts."""
    assert _matches(_encode_patterns(_generate()), "text/javascript; charset=utf-8")


# ── the other half of the same fix ────────────────────────────────────────────────────────────
def test_both_proxy_routes_disable_buffering():
    """flush_interval -1 unbuffers the proxy; the encode match unbuffers the encoder. The bug was
    live for a day *because* one of the two was present and commented as the fix."""
    # Count the directive, not the word: the comments above discuss flush_interval by name.
    cfg = "\n".join(l for l in _generate().splitlines() if not l.lstrip().startswith("#"))
    blocks = re.findall(r"reverse_proxy[^\n]*\{(.*?)\}", cfg, re.S)
    # A FLOOR, NOT AN EXACT COUNT. The property this test exists for is the loop below — EVERY proxy
    # to the SSE origin must unbuffer. `== 2` also pinned how many routes there happen to be, so
    # adding the bare-IP /monitor + /api routes (so the monitor is reachable from a phone, which
    # cannot resolve mDNS) failed a test about buffering for a reason that had nothing to do with
    # buffering. The floor is still needed: with zero blocks the loop passes vacuously, which is the
    # failure mode this file exists to prevent.
    assert len(blocks) >= 2, f"expected at least the /api/* and /monitor* proxies, found {len(blocks)}"
    for b in blocks:
        assert re.search(r"flush_interval\s+-1", b), "every proxy to the SSE origin needs flush_interval -1"


def test_the_installer_verifies_the_stream_and_not_just_a_status_code():
    """The broken config answered 200 on every path. Checking status codes could never catch it."""
    src = open(SCRIPT, encoding="utf-8").read()
    assert "--compressed" in src, (
        "post-install verification must advertise gzip like a browser does; a plain curl was "
        "immune to the exact bug being checked for"
    )
    assert "/api/stream/" in src.split("systemctl reload caddy")[-1], (
        "the installer must count frames off a live stream after installing"
    )


# ── the generator itself ──────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("auth", ["", "basicauth { vigil $2a$14$abcdefghijklmnopqrstuv }"])
def test_generated_config_is_well_formed_with_and_without_auth(auth):
    """A bcrypt hash is full of `$`. It is composed in python precisely so the shell cannot expand
    it; check the braces still balance and the hash survives verbatim."""
    cfg = _generate(auth)
    assert cfg.count("{") == cfg.count("}"), "unbalanced braces in the generated Caddyfile"
    if auth:
        assert "$2a$14$abcdefghijklmnopqrstuv" in cfg, "the bcrypt hash was mangled"


def test_the_app_pages_are_revalidated_not_heuristically_cached():
    """The app root must send Cache-Control: no-cache. Without it a browser applies heuristic freshness and
    served pre-deploy bundles after the box had the new ones (2026-09-26, PAT Feasibility + sensor-trio-night)."""
    for auth in ("", "basic_auth { u $2a$14$abc }"):
        cfg = _generate(auth)
        m = re.search(r"\n\thandle \{\n(.*?)\n\t\}\n", cfg, re.S)
        assert m, "no bare `handle {` block for the app root"
        block = m.group(1)
        assert "root * /srv/tepna/app" in block
        assert re.search(r'^\t\theader Cache-Control "no-cache"$', block, re.M), block


# ── the password covers each site that serves the control API ─────────────────────────────────
HASH = "$2a$14$madeUpMadeUpMadeUpMadeUp"


def _sites(cfg):
    """{address: body} of each top-level site block, with the comment lines out."""
    cfg = "\n".join(l for l in cfg.splitlines() if not l.lstrip().startswith("#"))
    return dict(re.findall(r"^(\S[^\n]*?) \{\n(.*?)^\}$", cfg, re.S | re.M))


@pytest.mark.parametrize("word", ["basicauth", "basic_auth"])
def test_the_password_covers_every_site_that_serves_the_control_api(word):
    """Each site that serves `/api/*` holds the password block."""
    sites = _sites(_generate(f"{word} {{ u {HASH} }}"))
    assert list(sites) == ["http://vigil.local, http://vigil", ":80"]
    for name, body in sites.items():
        assert "handle /api/*" in body, name
        assert f"\n\t{word} {{\n\t\tu {HASH}\n\t}}\n" in "\n" + body, f"{name} serves the control API to everyone"


def test_no_password_writes_no_auth_block_on_either_site():
    for name, body in _sites(_generate()).items():
        assert "auth" not in body, name


CURL = r"""args="$*"; cfg=
case "$args" in *"-K -"*) cfg="$(cat)";; esac
site=ip; case "$args" in *"Host: vigil.local"*) site=name;; esac
printf 'curl %s [%s] <%s>\n' "$site" "$args" "$cfg" >> "$LOG"
out=/dev/null; while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
case "$args" in */api/stream/*) printf 'data: 1\n\ndata: 2\n\ndata: 3\n\n' > "$out";; esac
if [ -n "$cfg" ]; then printf %s "$MINE"; elif [ "$site" = ip ]; then printf %s "$OPEN_IP"; else printf %s "$OPEN_NAME"; fi
"""


def _expose(tmp_path, typed, *args, before=None, **env):
    """Run the whole script with each privileged or networked command replaced. `before` is the live file
    that the run finds. Returns (run, log, the live file after the run)."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    log, live = tmp_path / "calls.log", tmp_path / "live"
    log.write_text("")
    if before is not None:
        live.write_text(before, encoding="utf-8")
    stubs = {
        "id": "echo 0\n",
        "caddy": 'printf "caddy %s\\n" "$*" >> "$LOG"\n'
        'case "$1" in version) echo "v2.6.2 h1:x";; hash-password) cat > "$LOG.pw"; printf "%s\\n" "$HASH";;\n'
        'validate) exit "$VALID_RC";; esac\n',
        "install": '[ "$INSTALL_RC" = 0 ] || exit 1\nfor a; do from="$to"; to="$a"; done; cat "$from" > "$to"\n',
        "systemctl": 'printf "systemctl %s\\n" "$*" >> "$LOG"\n'
        'case "$1" in is-active) echo active;; *) exit "$RELOAD_RC";; esac\n',
        "sleep": "exit 0\n",
        "curl": CURL,
    }
    for name, body in stubs.items():
        f = bin_dir / name
        f.write_text("#!/bin/sh\n" + body)
        f.chmod(0o755)
    tmpdir = tmp_path / "tmp"
    if env.pop("NO_TMP", None) is None:
        tmpdir.mkdir()
    full = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "TMPDIR": str(tmpdir),
        "LOG": str(log),
        "TEPNA_CADDYFILE": str(live),
        "HASH": HASH,
        "MINE": "200",
        "OPEN_NAME": "401",
        "OPEN_IP": "401",
        "INSTALL_RC": "0",
        "VALID_RC": "0",
        "RELOAD_RC": "0",
        **env,
    }
    r = subprocess.run(["bash", SCRIPT, *args], input=typed, capture_output=True, text=True, env=full)
    return r, log.read_text(), live.read_text(encoding="utf-8") if live.exists() else None


def test_a_run_with_a_password_installs_it_on_both_sites_and_asks_both(tmp_path):
    r, calls, live = _expose(tmp_path, "ana\nmade up\n")
    assert r.returncode == 0, r.stdout + r.stderr
    assert live is not None and live.count(f"\tbasicauth {{\n\t\tana {HASH}\n\t}}") == 2
    assert re.search(r"✓ vigil\.local +no password +HTTP 401", r.stdout), r.stdout
    assert re.search(r"✓ 127\.0\.0\.1 +no password +HTTP 401", r.stdout), r.stdout
    assert r.stdout.count("3 frames in 9 s") == 2, r.stdout


@pytest.mark.parametrize(
    "env, bad, good",
    [
        ({"OPEN_IP": "200"}, "127.0.0.1", "vigil.local"),
        ({"OPEN_NAME": "200"}, "vigil.local", "127.0.0.1"),
        ({"OPEN_IP": "000"}, "127.0.0.1", "vigil.local"),
    ],
)
def test_a_site_that_does_not_refuse_an_open_request_fails_the_run(tmp_path, env, bad, good):
    """The check asked the pinned name only, so it printed "auth enforced" over an open bare IP."""
    r, _, _ = _expose(tmp_path, "\nmade up\n", **env)
    assert r.returncode == 1, r.stdout
    assert re.search(rf"✗ {re.escape(bad)} +no password", r.stdout), r.stdout
    assert re.search(rf"✓ {re.escape(good)} +no password", r.stdout), r.stdout


def test_a_password_that_caddy_refuses_fails_the_run(tmp_path):
    r, _, _ = _expose(tmp_path, "\nmade up\n", MINE="401")
    assert r.returncode == 1 and r.stdout.count("refuses the password you typed") == 2, r.stdout


def test_the_password_is_never_an_argument_of_a_command(tmp_path):
    """Every user of the box can read an argument in the process list."""
    pw = ' p"q\\r $x '
    r, calls, _ = _expose(tmp_path, f"\n{pw}\n")
    assert r.returncode == 0, r.stdout + r.stderr
    assert (tmp_path / "calls.log.pw").read_text() == pw + "\n", "caddy must hash the exact password"
    curls = [l for l in calls.splitlines() if l.startswith("curl ")]
    assert len(curls) == 10, curls
    sent = {l.rsplit("] <", 1)[1] for l in curls}
    assert sent == {">", 'user = "vigil: p\\"q\\\\r $x ">'}
    for line in calls.splitlines():
        assert 'p"q' not in line.rsplit("] <", 1)[0], line


def test_a_run_with_no_password_sends_none_and_asserts_no_401(tmp_path):
    r, calls, live = _expose(tmp_path, "\n\n", OPEN_NAME="200", OPEN_IP="200")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "NO AUTH" in r.stdout and "no password  HTTP" not in r.stdout
    assert live is not None and "basicauth" not in live
    assert "-K" not in calls and "hash-password" not in calls


@pytest.mark.parametrize("name", ["a b", "a:b", "a}b", 'a"b'])
def test_a_username_that_is_not_one_bare_word_is_refused(tmp_path, name):
    r, calls, live = _expose(tmp_path, f"{name}\nmade up\n")
    assert r.returncode == 1 and "in the username" in r.stdout
    assert live is None and "systemctl" not in calls


@pytest.mark.parametrize(
    "env, said",
    [
        ({"HASH": ""}, "no bcrypt hash"),
        ({"NO_TMP": "1"}, "mktemp failed"),
        ({"INSTALL_RC": "1"}, "install failed"),
        ({"VALID_RC": "1"}, "INVALID"),
    ],
)
def test_a_step_that_fails_before_the_install_never_reloads(tmp_path, env, said):
    r, calls, live = _expose(tmp_path, "\nmade up\n", **env)
    assert r.returncode == 1 and said in r.stdout, r.stdout + r.stderr
    assert live is None and "systemctl" not in calls
    assert "validated, then installed" not in r.stdout


def test_a_failed_reload_and_restart_fails_the_run(tmp_path):
    r, calls, _ = _expose(tmp_path, "\nmade up\n", RELOAD_RC="1")
    assert r.returncode == 1 and "did not reload or restart" in r.stdout
    assert "systemctl restart caddy" in calls and "curl" not in calls


# ── a line that somebody added by hand ────────────────────────────────────────────────────────
HAND = "\thandle_path /made-up* {\n\t\trespond ok\n\t}\n"


def _with_hand_edit(cfg):
    head, tail = cfg.split("\n:80 {", 1)
    return head + "\n:80 {" + tail.replace("\thandle {\n", HAND + "\thandle {\n", 1)


def test_a_hand_edit_is_named_and_stops_the_run(tmp_path):
    before = _with_hand_edit(_generate())
    r, calls, live = _expose(tmp_path, "\nmade up\n", before=before)
    assert r.returncode == 1, r.stdout
    assert "    handle_path /made-up* {\n    respond ok\n" in r.stdout, r.stdout
    assert "--drop-edits" in r.stdout
    assert live == before and "systemctl" not in calls
    assert not list(tmp_path.glob("live.bak.*")) and not list((tmp_path / "tmp").iterdir())


def test_the_flag_drops_the_hand_edit_and_keeps_the_old_file_beside_it(tmp_path):
    before = _with_hand_edit(_generate())
    r, _, live = _expose(tmp_path, "\nmade up\n", "--drop-edits", before=before)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "handle_path /made-up* {" in r.stdout, "the lines are named with the flag too"
    assert live is not None and "/made-up" not in live
    assert [b.read_text(encoding="utf-8") for b in tmp_path.glob("live.bak.*")] == [before]


@pytest.mark.parametrize("auth", ["", "basicauth { old $2a$14$anotherHash }"])
def test_a_file_that_the_script_wrote_needs_no_flag(tmp_path, auth):
    """A comment and a changed password are no hand edit, and no hash goes to the terminal."""
    before = "# a note\n" + _generate(auth)
    r, _, live = _expose(tmp_path, "\nmade up\n", before=before)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "does not have" not in r.stdout and "$2a$" not in r.stdout
    assert live is not None and "anotherHash" not in live


def test_the_loss_of_the_password_is_named_and_stops_the_run(tmp_path):
    """An empty answer at the prompt would otherwise open a site that asked for a password."""
    before = _generate(f"basicauth {{ u {HASH} }}")
    r, _, live = _expose(tmp_path, "\n\n", before=before)
    assert r.returncode == 1 and r.stdout.count("    (the password block)\n") == 2, r.stdout
    assert HASH not in r.stdout and live == before


def test_an_argument_that_the_script_does_not_know_changes_nothing(tmp_path):
    for i, args in enumerate((["--force"], ["--drop-edits", "x"])):
        d = tmp_path / str(i)
        d.mkdir()
        r, calls, live = _expose(d, "\nmade up\n", *args)
        assert r.returncode == 1 and "usage:" in r.stdout
        assert live is None and calls == ""


def test_a_config_that_was_not_composed_is_refused(tmp_path):
    """An empty Caddyfile is valid, so the validation alone would install a server that serves nothing."""
    (tmp_path / "bin").mkdir()
    py = tmp_path / "bin" / "python3"
    py.write_text("#!/bin/sh\nexit 1\n")
    py.chmod(0o755)
    r, calls, live = _expose(tmp_path, "\nmade up\n")
    assert r.returncode == 1 and "not composed" in r.stdout, r.stdout
    assert live is None and "systemctl" not in calls


def test_the_bare_ip_redirects_the_apps_to_the_pinned_name():
    """The apps keep their history per origin, so a second origin that SERVES them splits it."""
    sites = _sites(_generate())
    assert "redir http://vigil.local{uri} permanent" in sites[":80"]
    assert "/srv/tepna/app" not in sites[":80"]
