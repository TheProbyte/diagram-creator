# Official room maps

Put the original floor plan PNGs here (from Stone's `assets/maps/`).
Keep the original file names. Do not resize or edit them.

`npm run build` reads every PNG in this folder, records its exact pixel size,
and creates optimized display copies and thumbnails in `public/maps/`.
Each room points at its file through the `map` field in `src/shared/locations.ts`.

Each map's starting scale and crop live in `src/shared/mapSettings.json`:

- `pxPerFoot` was measured from the 8, 6 and 4 ft tables drawn in the map's own
  resource sidebar (29.4 on every sheet, 44.1 on the July 2025 one). The campus
  map has no sidebar; its building walls are exactly half the size of the
  Building E and G sheets, so it is 14.7.
- `crop` is `[x, y, width, height]` in original pixels and hides the sidebar and
  notes. Nothing is removed from the files here.

A scale or crop saved by a manager on the website wins over this file, until the
map file is replaced with one of a different pixel size.

Not used by any room: `full map [undetailed].png` and
`lobby-patio-lawn july 2025.png` (the October 2025 version is used instead).
