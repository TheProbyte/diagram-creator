# Northpointe Room Setups

A standalone website for creating locked-to-scale room setup diagrams for
Northpointe Community Church, saving them to your account, and downloading a
standardized PNG setup sheet to attach to an event request in Rock.

Live (preview): https://northpointe-room-setups.latentdiffusionofficial.workers.dev

## How it's built

| Piece | What it does |
| --- | --- |
| **Cloudflare Worker** (`src/worker/index.ts`) | API under `/api/*`, sign-in, permissions (manager checks happen here, on the server), and serves the website |
| **Cloudflare D1** (`migrations/`) | Users, sessions, diagrams (full editable data + thumbnail), room settings, room resources, calibration snapshots |
| **Cloudflare R2** | Floor plan images (`static-maps/…` from the `maps/` folder, and `maps/<room>/…` uploaded by managers) |
| **React + TypeScript + Vite** (`src/client/`) | Dashboard, room picker, editor |
| **Canvas editor** (`src/client/editor/`) | Plain HTML canvas, no canvas library. `engine.ts` = drawing + mouse/touch, `store.ts` = data + undo/redo, `snapping.ts`, `render.ts` (shared by editor, export and thumbnails), `sheet.ts` (PNG setup sheet) |
| **Shared** (`src/shared/`) | Types, room catalog (`locations.ts`), starter furniture (`defaultResources.ts`), geometry/collisions/inventory (`geometry.ts`), area filling (`fill.ts`), table spacing (`spacing.ts`) |

Units: positions are stored in **original map pixels**; furniture sizes in **feet**.
Each room has a `pxPerFoot` scale that managers calibrate. Zoom, screen size and
optimized display images never change saved coordinates.

The website's own files are packed into the Worker at build time
(`scripts/embed-assets.mjs`) so a deploy is one upload; floor plans live in R2.

## Run it locally

Requires Node 20+.

```bash
npm install
npm run db:migrate:local
npm run dev
```

Open http://localhost:5173. Local data is stored in `.wrangler/` and is
separate from the live website.

To make map images from `maps/` show up locally, also run `npm run maps:upload:local` once.

## Deploy

```bash
npx wrangler login
npm run db:migrate:remote
npm run deploy
```

`npm run deploy` builds the site, uploads any new or changed map images to R2,
and deploys the Worker.

First-time Cloudflare setup (already done for this project):

```bash
npx wrangler d1 create northpointe-room-setups
npx wrangler r2 bucket create northpointe-room-setups
```

Put the D1 `database_id` and your `account_id` in `wrangler.jsonc`.

## Sign-in (current state)

People type their `@northpointe.org` email (`ALLOWED_EMAIL_DOMAIN`). The first
time, they also give their name. Each email has its own diagrams. "Keep me signed
in" lasts 180 days on that browser; without it, closing the browser signs out.

**The email is not verified.** Anyone with the link who types someone's email gets
into that person's account, manager rights included. Before sharing the site
widely, add proof of ownership, such as a one-time code by email or Microsoft
sign-in. Setting `AUTH_MODE` to anything other than `email` turns all sign-ins off.

Before accounts existed, everyone used one shared profile. The first person to
sign in on a browser still using it takes over its diagrams and becomes a manager.

Secrets (OAuth client secrets, etc.) go in with `npx wrangler secret put NAME`,
or in `.dev.vars` locally. Never commit them.

### Manager permissions

New accounts are regular users. Managers open **their name (top right) → People**
to see everyone who has signed in and turn manager access on or off. Nobody can
turn off their own access, so there is always at least one manager. Emails listed
in `MANAGER_EMAILS` (comma-separated) are always managers.

The trash can next to a person deletes their account with its diagrams and reports,
for good (`DELETE /api/people/:id`, managers only, never yourself or a manager set in
the site settings). With the right email they can simply sign in again.

### Reports

The **Report** button (every page) sends a bug, an idea or a wrong measurement.
Managers read them under **their name → Reports**; a red dot means there are new ones.

### Sharing a diagram

**Share** (in the editor, or a diagram's menu) makes a link with a long random
address, `/s/<token>`. Anyone who has it can see the latest version of that diagram,
its event details and notes, and download the setup sheet, **without signing in**.
The owner chooses whether people may also make their own copy; a copy belongs to
whoever made it (they sign in for that) and never changes the original. **Stop
sharing** kills the link; so does deleting the diagram. Manager-only map areas and
email addresses are never sent to someone looking at a link.

### Event name, weekly events, setup day

A diagram has one name: its event name (`diagrams.name`, copied to `event.eventName`).
Until someone names it, it is "<Room> setup". An event is on a date or every week
(`weekday`, 0 = Sunday), and can be set up some days before (`setupDaysBefore`).
**Make a copy** opens the copy straight away and leaves the original as it was.

### Ready-made setups

A manager opens a diagram → **Share → Save as a ready-made setup** (or the
diagram's menu on My Diagrams). It is offered to everyone on My Diagrams and when
they open that room empty. It is its own copy: later changes to the diagram don't
change it. Saving again with the same name replaces it. Managers rename or remove
setups from the three dots on their card.

## Rooms and maps

- **Add a map:** put the original PNG in `maps/` (don't resize it), set the room's
  `map: 'file-name.png'` in `src/shared/locations.ts`, then deploy. Rooms without
  a map show "Map coming soon". Managers can also upload a map from the editor
  (**Edit room map → Replace image**) without a deploy.
- **Add a room/building/campus:** add a node to `LOCATION_TREE` in
  `src/shared/locations.ts`. Its starter furniture list goes in `src/shared/defaultResources.ts`.
- **Calibrate a room (manager):** open any diagram for the room → **Edit map** →
  **Measure a known distance** across something like the 8-foot table in the
  map's reference section → enter its length in feet. Then drag the white crop
  handles to hide the reference sidebar, add restricted areas, and **Save Changes**.
  **Save snapshot** keeps a restorable copy of the room's calibration and furniture.
- **Furniture (manager):** select a piece → **Edit resource** to change size,
  color, quantity, etc. for that room only. **Add New Resource** creates one;
  select several pieces → **Save as room resource** makes a prebuilt
  arrangement (like a table with chairs) that counts each piece against inventory.

## Furniture that is always there

`src/shared/builtins.ts` lists it: two kids tables in every G and E classroom, and the
two South Lobby tables in Student Ministries. They are added to every diagram of the
room, old ones too, and can't be deleted or copied. Kids tables can be moved and turned
but stay on the floor (the inner walls are measured in `FLOORS`, in map pixels); the
lobby tables don't move, and things may stand on them. Their chairs are a switch,
on the table or in the side panel. If a room's map is redrawn, check its numbers there.

## Arrows

An arrow is a line shape with points (`tipStart`, `tipEnd`) and an optional bend
(`bendX`, `bendY`: where its middle is pulled to).

## Tutorial

`src/client/ui/tour.tsx`. Offered once to every account (`users.tour_at` is empty until it is
finished or skipped), and always there under **Tutorial**: at the top of My Diagrams, at the
bottom of the editor, and in the menus. A green arrow points at the real button and moves on
when the person has done it. What it says is worked out from the page they're on and what
changed in the diagram, so wandering off, reloading or deleting things doesn't break it. The
words are all in `look` and `inEditor`. To offer it to everyone again after a big change:
`UPDATE users SET tour_at = NULL`.

## Filling an area and walking space

**Fill area** (A) is the one tool for rows of anything. Choose what goes in, then drag a
box on the floor: it fills live, going around furniture and off-limits areas, up to 1,200
pieces at once (`MAX_AT_ONCE` in `editor/store.ts`). The choices (`FillPanel.tsx`) are in
the side panel on computers and along the bottom on phones, and are kept for the next box.

- **Seating sections:** straight, one angled side, both sides, or all three. One at a
  time works too: a side dragged up to straight seating leaves an aisle and lines up its
  front corner with that seating's front row (`seatingBeside` in `editor/store.ts`).
- **Angle, aisles**, and whether the edge along the aisle runs straight or slants.
- **Offset every other row**, half a place over, so nobody is right behind someone. With all
  three sections it is only the middle; angled sides are never offset.
- **Rows, seats per row and total** can be typed or stepped, before adding and any time
  after: click the section again and they are in the side panel (Edit, on phones). "Angle,
  aisles and spacing" opens the rest. The front row stays put. This works because each
  section's recipe is saved with the diagram (`fills` in `DiagramDoc`); ungrouping ends it,
  and sections added before this existed don't have one.

The layout math is in `src/shared/fill.ts`. **Spacing** (G) marks tables that are too
close, with the distance; it never prints on the setup sheet.

Distances are in `src/shared/spacing.ts`: `ARM_SPAN` (5′7″, table edge to table edge)
and `WHEELCHAIR` (6′6″: a 3 ft path between two seated people). Tables within
6 inches of each other count as pushed together on purpose. Only tables are
compared: walls and doors are part of the map picture, so to keep a doorway clear a
manager marks it as a restricted area.

## New diagrams

Opening a room (`/new/<room id>`) saves nothing. It becomes one of someone's
diagrams the first time they change something.

## The setup sheet

`src/client/editor/sheet.ts` draws the downloaded picture: event name, four fact boxes, the room,
then furniture and notes (beside the room when the map is tall). It stays under 16 million pixels,
because phones can't make bigger pictures.

Room pictures come from `scripts/build-maps.mjs`, which also draws the tables that are always in
the room (`src/shared/builtins.ts`). Run it, then `upload-maps.mjs`, if those tables change.

## When a room's map changes

Every saved diagram remembers the map it was arranged on (`doc.map`, see `src/shared/mapVersion.ts`). If the
room's picture or scale is different the next time it is opened, `editor/NewMap.tsx` shows both maps and moves
the diagram over. Nothing can be edited or downloaded from the editor on an old map. `editor/mapChange.ts`
lines the two pictures up (also when the new one is another size or has more around it) and finds what changed.

- To change an official map: replace the PNG in `maps/`, then `node scripts/build-maps.mjs`,
  `node scripts/upload-maps.mjs` and deploy, in that order. Picture addresses hold a fingerprint, so the old
  picture stays for older diagrams. Don't delete old files from R2.
- When a manager uploads a picture on the site, the scale, working area and restricted areas come along if it
  lines up with the old one.
- A manager who opens an out-of-date ready-made setup and moves it does so for everyone.

## Selecting several

On a diagram: drag a box, Shift+click, or **Select more** (phones) / **Select several** (menus),
which makes every tap add or take away (`several` in `editor/store.ts`). On My Diagrams and
Recently Deleted: the round mark on a card or **Select** (`src/client/ui/picking.tsx`).

## Deleted diagrams

Deleting a diagram moves it to **Recently Deleted** for 30 days (`TRASH_DAYS`
in `src/worker/index.ts`), where it can be restored. After that it is removed.

## Colors and spacing

Everything visual (colors for light/dark mode, spacing, corner rounding,
shadows, font, toolbar/sidebar sizes) is in **`src/client/theme.css`**.

## Back and Home

Every page remembers the one it was opened from (`src/client/router.ts`), so **Back** in a
room returns to that list, at the same place: the G rooms, the outdoor spaces, search
results or My Diagrams. **Home** always goes to My Diagrams.

## Phones

Below 820px wide the editor switches to its phone layout (`PHONE` in
`src/client/ui/touch.ts`, matched in `app.css`): tap the name to rename, tools sit
in a dock at the bottom, and panels open as sheets that close with a swipe down.
Measurements can be dragged by their line or label, on phones and computers; an end stretches them.
While turning an item with one finger, a second finger anywhere snaps to 15° steps.
Below 640px every dialog is a sheet too.

## Keyboard shortcuts

People can press **?** on any page for the list (`LIST` in `src/client/ui/keys.tsx`).
Right-clicking shows a menu that fits what was clicked. Text boxes keep the browser's own menu.

| Keys | Action |
| --- | --- |
| V / H / M / A | Select, move the map, measure, fill an area |
| T / R / C / L | Add text, rectangle, circle, line |
| E, Shift E | Add an arrow, a curved arrow |
| Z, Shift Z, F (or Ctrl/⌘ 0) | Zoom in, zoom out, fit the room |
| S / K / Q | Snapping on or off, lock, turn 90° |
| / | Find furniture, or search on My Diagrams |
| N | New diagram (on My Diagrams) |
| Ctrl/⌘ P / S / A | Download or print, save now, select all |
| Ctrl/⌘ Z, Ctrl/⌘ Shift Z | Undo, redo |
| Ctrl/⌘ C / V / D | Copy, paste, duplicate |
| Ctrl/⌘ G | Group / ungroup |
| Delete / Backspace | Delete |
| Arrows (Shift = ×10) | Nudge by one map pixel |
| Shift + drag | Move in a straight line (up/down or side to side) |
| M | Measuring tape (drag between two points; Shift keeps it straight). Measurements stay until removed with their ×, and furniture snaps to their line, ends and middle. They are not printed on the setup sheet |
| Alt + drag | Drag out a copy (add Shift to keep it in line) |
| Shift ] / Shift [ (also ] / [ or + / −) | Bring forward / send backward (past the next overlapping item) |
| Ctrl/⌘ + / − | Bring to front / send to back |
| Hold Space, or middle mouse | Pan |
| Hold Ctrl/⌘ while dragging | Place without snapping |
| Hold Ctrl/⌘ while rotating | Rotate in 15° steps |
| Esc | Deselect |
