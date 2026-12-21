# Official room maps

Put the original floor plan PNGs here (the 54 files from Stone's `assets/maps/`).
Keep the original file names. Do not resize or edit them.

`npm run build` reads every PNG in this folder, records its exact pixel size,
and creates optimized display copies and thumbnails in `public/maps/`.
Each room points at its file through the `map` field in `src/shared/locations.ts`.
