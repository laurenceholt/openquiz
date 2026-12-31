"""Check image validation, storage boundaries and transfer through native JSON."""

import base64
import random
from io import BytesIO

import pytest
from PIL import Image, PngImagePlugin

from openquizme.math_render import render_widget


def encode(content):
    return base64.b64encode(content).decode("ascii")


def png(size=(48, 32), animated=False):
    image = Image.new("RGBA", size, (16, 32, 48, 128))
    info = PngImagePlugin.PngInfo()
    info.add_text("Author", "Private Author")
    info.add_text("Source", "https://example.invalid/private", zip=True)
    buffer = BytesIO()
    extra = (
        {"save_all": True, "append_images": [Image.new("RGBA", size, "red")]} if animated else {}
    )
    image.save(buffer, "PNG", pnginfo=info, **extra)
    return buffer.getvalue()


def stimulus(**changes):
    return {
        "kind": "image",
        "alt": "A blue rectangle.",
        "width": 36,
        "pngBase64": encode(png()),
        **changes,
    }


def test_png_pixels_and_transparency_survive_metadata_removal():
    tag, props, content = render_widget(stimulus())
    assert tag == "png" and props == {"alt": "A blue rectangle.", "width": 36}
    raw = base64.b64decode(content, validate=True)
    assert b"Private Author" not in raw and b"tEXt" not in raw and b"zTXt" not in raw
    with Image.open(BytesIO(raw)) as image:
        assert image.size == (48, 32) and not image.info and not image.text
        assert image.getpixel((0, 0)) == (16, 32, 48, 128)
    assert render_widget(stimulus(width=640))[1]["width"] == 48
    assert render_widget(stimulus(pngBase64=content))[2] == content


def test_png_limits_include_canonical_size():
    # Grayscale bytes fit in the initial payload but exceed the limit after RGBA conversion.
    random_pixels = random.Random(1).randbytes(250 * 250)
    image = Image.frombytes("L", (250, 250), random_pixels)
    buffer = BytesIO()
    image.save(buffer, "PNG")
    assert buffer.tell() <= 65536
    with pytest.raises(ValueError, match="Re-encoded"):
        render_widget(stimulus(pngBase64=encode(buffer.getvalue())))


@pytest.mark.parametrize(
    "fields",
    [
        {"pngBase64": "https://example.invalid/test.png"},
        {"pngBase64": "data:image/png;base64," + encode(png())},
        {"pngBase64": encode(b"<svg onload='alert()'/>")},
        {"pngBase64": encode(png()[:-4])},
        {"pngBase64": encode(png() + b"extra")},
        {"pngBase64": encode(png()[:-1] + b"\x00")},
        {"pngBase64": encode(png((1601, 1)))},
        {"pngBase64": encode(png((1200, 900)))},
        {"pngBase64": encode(png(animated=True))},
        {"pngBase64": "a" * 90000},
        {"alt": None},
        {"alt": " \t"},
        {"alt": "   "},
        {"width": 821},
        {"src": "https://example.invalid/pixel"},
    ],
)
def test_invalid_png(fields):
    with pytest.raises(ValueError):
        render_widget(stimulus(**fields))


def test_png_round_trip_and_restricted_qti(s):
    s.connect()
    widget = stimulus()
    question = {
        "subject": "Mathematics",
        "grade": "3",
        "stem": "How many sides does the figure have?",
        "widgets": [widget],
        "itemType": "ShortAnswer",
        "config": {"unit": "", "forms": ["integer"]},
        "rubric": "4",
    }
    preview = s.call("agent", "/math/preview", "POST", {"widgets": [widget]})
    # PNG encoders can use different lossless filters. Compare the entire decoded
    # image and presentation, then require byte-stable reimport below.
    (node,) = preview["body"]
    reference = render_widget(widget)
    assert node[:2] == reference[:2]
    pixels = base64.b64decode(node[2], validate=True)
    assert b"Private Author" not in pixels and b"tEXt" not in pixels and b"zTXt" not in pixels
    with (
        Image.open(BytesIO(pixels)) as actual,
        Image.open(BytesIO(base64.b64decode(reference[2]))) as expected,
    ):
        assert actual.size == expected.size and actual.mode == expected.mode
        assert actual.tobytes() == expected.tobytes()
    bad = stimulus(pngBase64="not an image")
    s.call("teacher", "/questions", "POST", {**question, "widgets": [bad]}, 422, "bad")
    s.call("agent", "/math/preview", "POST", {"widgets": [bad]}, 422)
    batch = {"title": "Shapes", "questions": [question]}
    initial = s.call("agent", "/collections/import", "POST", batch, 201, "original")
    exported = s.call("agent", "/collections/" + initial["id"] + "/export")
    source = exported["questions"][0]["widgets"][0]
    assert source["pngBase64"] != widget["pngBase64"]
    assert source["pngBase64"] == preview["body"][0][2]
    again = s.call("agent", "/collections/import", "POST", exported, 201, "copy")
    assert s.call("agent", "/collections/" + again["id"] + "/export") == exported
    item_id = again["itemIds"][0]
    s.call("teacher", "/questions/" + item_id + "/qti", status=422)
    course = "/classes/" + s.call("teacher", "/classes")["data"][0]["id"]
    assignment = s.call(
        "teacher",
        course + "/assignments",
        "POST",
        {"title": "Shapes", "itemIds": [item_id], "wholeClass": True},
        201,
        "practice",
    )
    (seen,) = s.call("student", course + "/practice/" + assignment["id"])["items"]
    assert preview["body"][0] in seen["layout"]["body"]
    assert "rubric" not in seen and widget["pngBase64"] not in str(seen)
