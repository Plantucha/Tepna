# tepna-capture — tests/_edf_head.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# A SYNTHETIC EDF THAT HOLDS THE BODY ITS HEADER STATES. `cpap_edf.read_span_file` measures the file
# against the count (WXT-13, Shrike 855 S2), so a 256-byte header alone is now a torn file, and the
# fixtures that meant "a whole EDF of N records" build one here: one signal of one sample per record.


def edf_head(n_records: int, record_s: float, body: int | None = None, start: str = "") -> bytes:
    """Main header, one signal header and `n_records` records of 2 bytes. `body` overrides the body.

    `start` is `YYYYMMDD_HHMMSS`; without it the stamp stays blank, as in a header that states no start."""
    h = bytearray(b" " * 512)
    if start:
        stamp = f"{start[6:8]}.{start[4:6]}.{start[2:4]}{start[9:11]}.{start[11:13]}.{start[13:15]}"
        h[168:184] = stamp.encode()
    h[184:192] = b"512     "
    h[236:244] = f"{n_records:<8d}".encode()
    h[244:252] = f"{record_s:<8g}".encode()
    h[252:256] = b"1   "
    h[256 + 216 : 256 + 224] = b"1       "
    return bytes(h) + b"\0" * (max(n_records, 0) * 2 if body is None else body)
