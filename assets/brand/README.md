# Brand

The mark is a shield with a heartbeat across it: a check that reads a repository's pulse. It was
supplied as a 512px raster and is now kept as geometry, so every size is drawn rather than resampled.

## Files

| File | Use |
| --- | --- |
| `mark.svg` | The mark alone in `currentColor`, 48×48 viewBox. For anything that wants to set its own ink. |
| `icon.svg` | App icon: the mark on the brand yellow, full-bleed 512 square. |
| `icon-512.png`, `icon-192.png` | Installed app / PWA icons. |
| `apple-touch-icon.png` | 180px, iOS home screen. |
| `favicon-32.png` | 32px raster fallback. |
| `og.png` | 1200×630 social card. |
| `apps/dashboard/public/` | The same files, plus `favicon.ico` and `favicon.svg`, copied into the built dashboard. |

Regenerate the rasters from `icon.svg` rather than editing a PNG: rasterise at 1024 and downsample with
a Lanczos filter, so the stroke stays the same weight at every size.

## Colour

| Token | Value | Where |
| --- | --- | --- |
| Brand yellow | `#FBC139` | The icon tile, the rail tile, the PDF letterhead rule |
| Brand ink | `#141518` | The mark inside the tile |

The logo is the one thing the theme system does not re-tint. In the dashboard both colours are tokens
(`--brand-yellow`, `--brand-ink`); everywhere else they are the literal values above.

## Rules

- Keep the mark's own proportions: stroke `2.06` of the 48-unit box, round caps and joins.
- The tile is a rounded square at 21% radius (56 of 268 in the social card, 6 of 30 in the rail).
- Do not put the mark on a coloured field other than the brand yellow or plain paper, and do not
  stroke the tile.
- The heartbeat crosses the shield's middle. Do not move it, mirror it, or thicken it to fill space.
