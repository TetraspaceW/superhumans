# Superhumans

Find capes around a procedurally generated city, recruit them, and fight turn-based battles on a grid that zooms
from **1 m** (two capes side by side) up through 10 m, 100 m, 1 km, 10 km to the whole **100 km** region.

## Run

```sh
npm install
npm run dev          # http://localhost:5173
```

`npm test` runs the rules/generation tests; `npm run build` typechecks and builds to `dist/`.

## How it works

- **Powers** (`src/core`): every power is a class (Mover, Shaker, Brute, Breaker, Master, Tinker, Blaster, Thinker,
  Striker, Changer, Trump, Stranger), a rating 1–10, and one of the eight trigram elements 天 澤 火 雷 風 水 山 地.
  Any element combines with any class: the element supplies flavour text and the on-hit effect (Exalt, Mire, Burn,
  Shock, Gust, Drain, Bulwark, Quake). Breakers/Changers carry powers appended in their alternate state, Tinkers
  carry gadgets you can hand to teammates, Masters carry the template for their minions.
- **Scale** (`src/core/scale.ts`): ratings are logarithmic. Damage and HP grow ×√10 per rating; movement grows
  from 25 m to 100 km, Blaster range from 10 m to 50 km. That spread is why the grid has to zoom.
- **Grid**: positions are integer metres and distances are Chebyshev (diagonals cost the same). Clicking snaps to the
  centre of the cell at whatever grid level you are viewing, so you cross a city at the 1 km grid and step beside
  someone at the 1 m grid. Overlapping units merge into stacks when zoomed out.
- **Battles** (`src/battle`): one move + one action per unit per turn; attacks auto-approach if in reach. Fog of war
  uses vision + the target's signature (loud powers are seen from far off; Thinkers see further, Strangers hide).
  Enemy powers stay unknown until used or Analyzed. The cinematic camera (van Wijk smooth zoom) follows actions
  across scales and pulls back to show craters, which scale with the hit (a rating-10 punch leaves ~800 m).
- **Buildings** (`src/world/city.ts`, `src/battle/structures.ts`, `src/battle/nav.ts`): every building on the map is a
  real footprint with a 1 m wall ring, doors and a walkable interior, generated from the same functions the renderer
  draws. Walkers path around walls (A* on the 1 m grid) or in through doors; Movers fly over; Brutes and Breakers in
  breaker state crash through walls they can break in one blow. Walls block sight (Thinkers and anyone within
  earshot still notice you) and Blasters need a clear line of fire. Damage to the city is a list of structural hits:
  a wall cell is breached when the hits on it exceed its wall HP, and a building collapses, crushing anyone inside,
  when the hits on it exceed its structure HP. Shakers deal ×6 to structures, Brutes/Breakers ×3.
- **City** (`src/world/terrain.ts`): the map is a pure function of (x, y) rendered into a tile pyramid by web workers,
  so the same city stays consistent from region view down to lane markings.

## Dev scripts

- `npm run sim -- 300 9` — simulate AI-vs-AI battles, print balance stats and one battle log.
- `npm run terrain-preview -- /tmp/out` — render terrain PNGs at several zoom levels.
- `bun scripts/profile.ts 24` — time AI turns to catch slow pathfinding.
- `npm run playtest -- tour|punch|battle|play|ui|buildings` — drive the dev server in headless Chrome (needs
  `/usr/bin/google-chrome` or `CHROME=...`) and save screenshots to `/tmp/sh-shots/`.
