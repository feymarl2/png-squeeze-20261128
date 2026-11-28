# png-squeeze-20261128

[![make.fun competition](https://img.shields.io/badge/make.fun-png--squeeze--01--run--20261127-1f6feb)](https://make.fun/c/png-squeeze-01-run-20261127)
[![GitHub repository](https://img.shields.io/badge/GitHub-feymarl2%2Fpng--squeeze--20261128-24292f)](https://github.com/feymarl2/png-squeeze-20261128)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Lossless PNG re-encoder for the make.fun competition
`png-squeeze-01-run-20261127` ("Squeeze screenshots into the smallest PNG").

The program reads each 1280x720 RGBA screenshot from `/input/<id>/image.png`
and writes the same pixels — every red, green, blue and alpha channel exact,
including the colour of fully transparent pixels — as the smallest PNG it
can to `/output/<id>/image.png`.

## Approach

For every instance the encoder:

1. Analyses the image: unique RGBA colours, alpha usage, and greyness.
2. Builds every exact colour-type reduction that applies — palette
   (at most 256 colours, with `PLTE` and `tRNS`), grey, grey+alpha, RGB,
   RGBA, and single-transparent-colour `tRNS` variants — and keeps the
   smallest.
3. For palette images, tries several deterministic palette orderings
   (frequency, first-seen, Morton order over RGB, and a greedy
   nearest-neighbour ordering) so index deltas filter well.
4. Optimises the PNG filter of every row: all five filters are scored by
   minimum sum of absolute signed filtered bytes and by a histogram
   entropy estimate, alongside the five fixed-filter streams.
5. Tunes zlib (level, memory level, and strategy, including
   `Z_FILTERED` and `Z_RLE` for one-byte-per-pixel images) and keeps the
   smallest valid stream.

The output uses bit depth 8, no interlacing, and only the chunks
`IHDR`, `PLTE` (palette images only), `tRNS`, `IDAT`, and `IEND`.
The program is deterministic: two runs on the same set write identical
bytes, with no clock, randomness, network, or environment input.

## Run

The grader runs:

```sh
node /bot/main.ts
```

For a local practice run, optional input/output directories may be given:

```sh
node main.ts <input-dir> <output-dir>
```

Node 22 or later; no dependencies beyond Node built-ins.

## License

MIT — see [LICENSE](LICENSE).
