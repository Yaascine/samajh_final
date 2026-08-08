"""Render a synthetic evidence crop for wiring tests.

This exists so the transport and parser can be exercised on a machine
that has no photographed ticket yet. It is emphatically **not** a substitute
for real handwriting: a rendered font tells you the HTTP call, the schema and
the JSON parser work. It tells you nothing about handwriting accuracy.

Real-camera validation is tracked separately in docs/TESTING.md.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

# macOS ships these; the first that exists wins. A casual/handwriting-ish face
# is preferred so the crop is at least not perfectly typeset.
FONT_CANDIDATES = [
    "/System/Library/Fonts/Supplemental/Bradley Hand Bold.ttf",
    "/System/Library/Fonts/Supplemental/Noteworthy.ttc",
    "/System/Library/Fonts/Supplemental/Chalkduster.ttf",
    "/System/Library/Fonts/Supplemental/Marker Felt.ttc",
    "/System/Library/Fonts/Helvetica.ttc",
]


def _load_font(size: int) -> ImageFont.FreeTypeFont:
    for candidate in FONT_CANDIDATES:
        if Path(candidate).is_file():
            try:
                return ImageFont.truetype(candidate, size)
            except OSError:
                continue
    return ImageFont.load_default(size)


def render_crop(text: str, out_path: Path, width: int = 840, height: int = 180) -> Path:
    """Draw ``text`` as dark strokes on off-white paper and save a PNG."""
    image = Image.new("RGB", (width, height), (250, 249, 245))
    draw = ImageDraw.Draw(image)

    font = _load_font(72)
    bbox = draw.textbbox((0, 0), text, font=font)
    x = (width - (bbox[2] - bbox[0])) // 2 - bbox[0]
    y = (height - (bbox[3] - bbox[1])) // 2 - bbox[1]
    draw.text((x, y), text, font=font, fill=(28, 32, 46))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    image.save(out_path)
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--text",
        default="1/2 + 1/4 = 2/6",
        help="Student work to render (default: the known parser test case).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("data/demo/synthetic-q1-crop.png"),
        help="Destination PNG path.",
    )
    args = parser.parse_args()

    path = render_crop(args.text, args.out)
    print(f"Wrote synthetic crop: {path}")
    print("NOTE: synthetic render, not real handwriting. See docs/TESTING.md.")


if __name__ == "__main__":
    main()
