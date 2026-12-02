"""Compare two specified raster panels after explicit crops and lossless alignment."""
import argparse
import hashlib
import json
from pathlib import Path
import warnings

from PIL import Image, ImageChops, ImageStat


TRANSFORMS = {
    "flip-x": Image.Transpose.FLIP_LEFT_RIGHT,
    "flip-y": Image.Transpose.FLIP_TOP_BOTTOM,
    "rotate-90": Image.Transpose.ROTATE_90,
    "rotate-180": Image.Transpose.ROTATE_180,
    "rotate-270": Image.Transpose.ROTATE_270,
}


def read_panel(path, crop):
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
        stream.seek(0)
        with Image.open(stream) as image:
            if getattr(image, "n_frames", 1) != 1:
                raise ValueError(f"{path}: export a single frame for comparison")
            if image.mode not in ("L", "LA", "RGB", "RGBA", "P"):
                raise ValueError(f"{path}: export a display panel first (source mode {image.mode})")
            w, h = image.size
            left, top, right, bottom = box = crop or (0, 0, w, h)
            if not (0 <= left < right <= w and 0 <= top < bottom <= h):
                raise ValueError(f"{path}: crop {box} is outside {image.size} or empty")
            info = {"path": str(path), "sha256": digest.hexdigest(), "size": [w, h],
                    "source_mode": image.mode, "crop_ltrb": box}
            rgba = image.crop(box).convert("RGBA")
            rgb = Image.new("RGB", rgba.size, "white")
            rgb.paste(rgba, mask=rgba.getchannel("A"))
            return rgb, info


def compare(args):
    a, info_a = read_panel(args.a, args.crop_a)
    b, info_b = read_panel(args.b, args.crop_b)
    for operation in args.transform_b:
        b = b.transpose(TRANSFORMS[operation])
    if a.size != b.size:
        raise ValueError(f"aligned sizes differ ({a.size} vs {b.size}); specify matching crops")
    red, green, blue = difference = ImageChops.difference(a, b).split()
    worst = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    mask = worst.point(lambda v: 255 if v > args.tolerance else 0)
    count = mask.histogram()[255]
    pixels = a.width * a.height
    return {"a": info_a, "b": info_b, "transform_b_in_order": args.transform_b,
            "space": "8-bit RGB display values over white", "aligned_size": a.size,
            "tolerance_per_channel": args.tolerance, "total_pixels": pixels,
            "pixels_over_tolerance": count, "fraction_over_tolerance": count / pixels,
            "bbox_over_tolerance_in_a_crop": mask.getbbox(),
            "max_absolute_channel_error": worst.getextrema()[1],
            "mean_absolute_channel_error": sum(ImageStat.Stat(channel).mean[0]
                                               for channel in difference) / 3}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("a", type=Path)
    parser.add_argument("b", type=Path)
    for side in ("a", "b"):
        parser.add_argument(f"--crop-{side}", type=int, nargs=4, metavar=("L", "T", "R", "B"))
    parser.add_argument("--transform-b", choices=TRANSFORMS, action="append", default=[],
                        help="apply to cropped B in listed order; rotations are counterclockwise")
    parser.add_argument("--tolerance", type=int, default=0, help="maximum allowed channel difference, 0–255")
    args = parser.parse_args()
    if not 0 <= args.tolerance <= 255:
        parser.error("tolerance must be 0–255")
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    try:
        print(json.dumps(compare(args), indent=2))
    except (OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning) as err:
        parser.exit(2, f"{err}\n")


if __name__ == "__main__":
    main()
