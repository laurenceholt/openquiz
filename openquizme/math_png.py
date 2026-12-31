"""A small, bounded, static PNG profile for question stimuli.

Strip ancillary chunks before decoding to avoid expanding compressed metadata.
Pillow alone handles pixels. Normalized storage contains only re-encoded pixels.
"""

import base64
import binascii
import struct
from io import BytesIO

from PIL import Image

SIGNATURE = b"\x89PNG\r\n\x1a\n"
MAX_BYTES = 65536
MAX_ENCODED = 4 * ((MAX_BYTES + 2) // 3)
MAX_PIXELS = 1024 * 1024
MAX_EDGE = 1600
INVALID = "Use a complete, static PNG of at most 64 KiB, 1600 pixels per side and 1 megapixel."


def _strip(data):
    if not data.startswith(SIGNATURE) or len(data) > MAX_BYTES:
        raise ValueError(INVALID)
    clean = bytearray(SIGNATURE)
    start = len(SIGNATURE)
    for _ in range(256):
        if start + 12 > len(data):
            raise ValueError(INVALID)
        size, tag = struct.unpack_from(">I4s", data, start)
        end = start + 12 + size
        if end > len(data) or not tag.isalpha():
            raise ValueError(INVALID)
        crc = struct.unpack_from(">I", data, end - 4)[0]
        if crc != binascii.crc32(data[start + 4 : end - 4]):
            raise ValueError(INVALID)
        if start == len(SIGNATURE):
            if tag != b"IHDR" or size != 13:
                raise ValueError(INVALID)
            w, h, depth = struct.unpack_from(">IIB", data, start + 8)
            if not w or not h or max(w, h) > MAX_EDGE or w * h > MAX_PIXELS or depth > 8:
                raise ValueError(INVALID)
        elif tag in {b"IHDR", b"acTL", b"fcTL", b"fdAT"}:
            raise ValueError(INVALID)
        if tag in {b"IHDR", b"IDAT", b"PLTE", b"tRNS", b"IEND"}:
            clean.extend(data[start:end])
        elif tag[:1].isupper():
            raise ValueError(INVALID)
        if tag == b"IEND":
            if size or end != len(data):
                raise ValueError(INVALID)
            return clean
        start = end
    raise ValueError(INVALID)


def canonical_png(encoded: str) -> str:
    """Validate before storing, including JSON imports and question revisions."""
    if len(encoded) > MAX_ENCODED:
        raise ValueError(INVALID)
    try:
        data = _strip(base64.b64decode(encoded, validate=True))
        with Image.open(BytesIO(data), formats=["PNG"]) as source:
            image = source.convert("RGBA")
            image.info.clear()
            out = BytesIO()
            image.save(out, "PNG")
    except (ValueError, OSError, SyntaxError, OverflowError, struct.error, IndexError):
        raise ValueError(INVALID) from None
    if out.tell() > MAX_BYTES:
        raise ValueError("Re-encoded PNG exceeds 64 KiB. Reduce the dimensions or detail.")
    return base64.b64encode(out.getvalue()).decode("ascii")


def natural_width(encoded):
    """Read just the validated PNG header."""
    return struct.unpack_from(">I", base64.b64decode(encoded[:28]), 16)[0]
