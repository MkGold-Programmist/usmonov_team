"""Builds responsive WebP variants (480w, 960w) for images in public/assets.

Run after adding images:  python3 scripts/optimize_images.py
Writes <name>.w480.webp / <name>.w960.webp next to each JPG/PNG and src/data/imageVariants.json
(the list of images that have variants; the site uses srcset only for those).
"""
import json
import pathlib
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
WIDTHS = (480, 960)
manifest = []

for path in sorted((PUBLIC / "assets").rglob("*")):
    if path.suffix.lower() not in (".jpg", ".jpeg", ".png") or ".w" in path.stem:
        continue
    with Image.open(path) as im:
        im = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
        for w in WIDTHS:
            out = path.with_name(f"{path.stem}.w{w}.webp")
            copy = im.copy()
            if copy.width > w:
                copy.thumbnail((w, w * 4), Image.LANCZOS)
            copy.save(out, "WEBP", quality=74, method=6)
    manifest.append("/" + path.relative_to(PUBLIC).as_posix())

(ROOT / "src" / "data" / "imageVariants.json").write_text(json.dumps(manifest, indent=0, ensure_ascii=False))
print(f"{len(manifest)} images -> {len(manifest) * len(WIDTHS)} variants")
