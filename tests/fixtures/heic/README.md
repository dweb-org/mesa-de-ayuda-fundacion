# HEIC test fixtures

The only committed binary fixtures. Nothing in the project can encode HEVC, so
these two files were generated once, outside the project, and every malformed
HEIC in the tests is derived from `gps-64x48.heic` at test time
(`tests/fixtures/images.ts`). pillow-heif is not a project dependency.

Both images are synthetic colour gradients. The EXIF values are test values,
not anyone's data.

| File | Content | Bytes | sha256 |
|---|---|---|---|
| `gps-64x48.heic` | one 64×48 image; EXIF Make "Apple", Model "iPhone 15" and a GPS IFD (4°35′56.57″ N, 74°4′51.3″ W) | 886 | `fd7120dad7df2bcbfffae859df5179f3b9ad8ab890165fc36b5a283e87ae7913` |
| `primary-second.heic` | two images: 32×24 first, 64×48 second and primary | 1036 | `6a47544da067197bfbdb5ced58cb839df00d40ef1908e746d9d1abf8079549a5` |

Made on 2026-11-18 with pillow-heif 1.8.1 (libheif 1.23.6, x265), Pillow and
Python 3.12, `quality=60`, run once with
`uv run --with pillow-heif==1.8.1 python make.py <out-dir>` (the run used an
existing local environment with the same pillow-heif version):

```python
import sys
from PIL import Image
import pillow_heif

out = sys.argv[1]

def gradient(w, h, seed):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = ((x * 255 // max(w - 1, 1) + seed) % 256, (y * 255 // max(h - 1, 1)) % 256, (seed * 3) % 256)
    return img

exif = Image.Exif()
exif[0x010F] = "Apple"
exif[0x0110] = "iPhone 15"
exif[0x8825] = {1: "N", 2: (4.0, 35.0, 56.57), 3: "W", 4: (74.0, 4.0, 51.3)}
pillow_heif.from_pillow(gradient(64, 48, 10)).save(f"{out}/gps-64x48.heic", quality=60, exif=exif.tobytes())

two = pillow_heif.from_pillow(gradient(32, 24, 200))
two.add_from_pillow(gradient(64, 48, 90))
two.save(f"{out}/primary-second.heic", quality=60, primary_index=1)
```

Check: `sha256sum tests/fixtures/heic/*.heic`.
