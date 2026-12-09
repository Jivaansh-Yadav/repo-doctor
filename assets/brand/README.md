# Brand

The mark is a shield with a heartbeat across it: a check that reads a repository's pulse. It was
supplied as a 512px raster and is now kept as geometry, so every size is drawn rather than resampled.

## Files

| File | Use |
| --- | --- |
| `mark.svg` | The mark alone in `currentColor`, 48×48 viewBox. For anything that wants to set its own ink. |
| `favicon.svg` | The tab. The mark alone, heavier stroke, tighter crop, ink follows the tab bar. |
| `favicon-32.png`, `favicon.ico` | Raster tab fallbacks for browsers that will not take the SVG. |
| `icon.svg` | App icon: the mark on the brand yellow, full-bleed 512 square. |
| `icon-512.png`, `icon-192.png` | Installed app / PWA icons. |
| `apple-touch-icon.png` | 180px, iOS home screen. |
| `og.png` | 1200×630 social card. |
| `apps/dashboard/public/` | The same files, copied into the built dashboard. |

Regenerate the rasters from the SVG rather than editing a PNG: render at four times the target size
and downsample with a Lanczos filter, so the stroke keeps its weight at every size.

## Colour

The signature is drawn, not tiled, and it carries a light and a dark variant the way a brand kit
carries one of each: same geometry, same stroke, two inks.

| Token | Value | Where |
| --- | --- | --- |
| Brand yellow | `#FBC139` | The mark on the dark console (11.9:1 on the page), the icon tile, the OG card |
| Brand amber | `#B87800` | The mark on paper and on the light console (3.7:1 on white) |
| Brand ink | `#141518` | The mark inside the yellow tile, in the icon and on the PDF cover |

`#FBC139` on white is 1.6:1 — a logo that faint is not a logo, which is why the light theme and the
light tab bar get the amber instead of the yellow. In the dashboard the ink is the `--brand-mark`
token (yellow under `[data-theme="dark"]`, amber otherwise); the favicon does the same thing with
`prefers-color-scheme`, and falls back to the amber where the media query is ignored.

## Rules

- Keep the mark's own proportions: stroke `2.06` of the 48-unit box, round caps and joins.
- The bare mark is the logo: no tile behind it in the rail, the mobile bar, the favicon or the social
  card. The tile is the app-icon variant only, because an icon needs a shape to be cut from.
- The tile is a rounded square at 21% radius, full bleed, and it is never stroked.
- The favicon may thicken the stroke (3.2) and crop tighter than the brand asset, because 16px of
  borrowed tab space is not the same brief as a 54px logo.
- The heartbeat crosses the shield's middle. Do not move it, mirror it, or thicken it to fill space.
- The shield's bounding box sits 2.3 units low in its 48-unit box (its point runs to 42.4), so a bare
  mark is nudged up slightly to look centred on whatever sits beside or below it.
