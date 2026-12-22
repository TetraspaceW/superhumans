# Superhumans

Find superhumans around a procedurally generated city, recruit them, and fight turn-based battles on a grid that zooms
from **1 m** (two superhumans side by side) up through 10 m, 100 m, 1 km, 10 km to the whole **100 km** region.

## Run

```sh
npm install
npm run dev          # http://localhost:5173/superhumans/
```

`npm test` runs the rules/generation tests; `npm run build` typechecks and builds to `dist/`.

Every push to `mistress` runs the tests, then builds and deploys to GitHub Pages at
<https://tetraspacew.github.io/superhumans/> (`.github/workflows/pages.yml`). If a test fails, nothing is deployed.

## How it works

- **Powers** (`src/core`): every power is a class (Mover, Shaker, Brute, Breaker, Master, Tinker, Blaster, Thinker,
  Striker, Changer, Trump, Stranger), a rating 1–10, and one of the eight trigram elements 天 澤 火 雷 風 水 山 地.
  Any element combines with any class: the element supplies flavour text and the on-hit effect (Exalt, Mire, Burn,
  Shock, Gust, Drain, Bulwark, Quake). Every element has subelements (`SUBELEMENTS` in `src/core/elements.ts`): 王
  King, 金 Metal and 玉 Jade under 天, 虫 Insect and 工 Artisan under 風, 狗 Dog under 山, 猫 Cat under 澤, 魔 Demon under 火, 冰
  Ice and 狐 Fox under 水, 龍 Dragon under 雷, 土 Soil under 地. Whenever an element is rolled, half the time it's the plain
  element and otherwise one of its subelements at random (`rollAffinity`). A subelement has its own name, colour and
  flavour text, and works just like its element in the rules. Breakers/Changers carry powers appended in their
  alternate state, Tinkers carry gadgets you can hand to teammates, Masters carry the template for their minions.
  Suppress a Master and their minions are suppressed with them, along with any they call up before it wears off.
- **Scale** (`src/core/scale.ts`): ratings are logarithmic. Damage and HP grow ×√10 per rating; movement grows
  from 25 m to 100 km, Blaster range from 10 m to 50 km. That spread is why the grid has to zoom.
- **Grid**: positions are integer metres. Movement is measured the way it's really travelled: in a straight line for
  Movers, and for walkers along the grid, where a diagonal step costs √2. Attack, sight and hearing ranges, and the
  square a Shake hits, are Chebyshev (a diagonal counts the same as a straight line). Clicking snaps to the centre
  of the cell at whatever grid level you are viewing, so you cross a city at the 1 km grid and step beside someone at the
  1 m grid. Overlapping units merge into stacks when zoomed out.
- **Battles** (`src/battle`): one move + one action per unit per turn; attacks auto-approach if in reach. Fog of war
  uses vision + the target's signature (loud powers are seen from far off; Thinkers see further, Strangers hide), and
  `FogLayer` (`src/render/fog.ts`) shades cells for the selected unit (or squad) where a tier-3 superhuman would be
  heard-only (light tint) or unseen (dark fog). Sight isn't shared over radios: a unit has full sight via direct visual,
  own Thinker pinpointing, a Master's drones/minions, Glare (team-wide), or a link to an allied Thinker who sees,
  pinpoints or analyzed the target (within 20 m shouting range, or Thinker-to-Thinker prediction within Thinker sensing
  range). Hearing through walls, loud attacks behind cover, or a non-Thinker teammate shouting within 20 m only grant
  heard-only awareness, adding a 60% blind-fire miss chance to single-target non-Heaven attacks. Enemy powers stay
  unknown until used or Analyzed. The cinematic camera (van Wijk smooth zoom) follows actions
  across scales and pulls back to show craters, which scale with the hit (a rating-10 punch leaves ~800 m).
  Movers dodge 6% of attacks a rating and Thinkers 3% (up to 60%). A shot fired from half its range or more gives
  the target time to see it coming; every ten times closer takes 60% off its chance to dodge, so a big blaster at
  what is, for it, close quarters (within a seventieth of its range) never misses.
- **Thinkers** (`canSee`, `blips`, `pinDown` in `src/battle/rules.ts`): a Thinker's power senses people through walls
  in three tiers. Out to as far as anyone could see them (vision + signature, shrunk by stealth) it knows roughly
  where they are: the map shows a dashed square marked `?` (`Blip`) as big as the Thinker can pinpoint someone quiet
  from (vision / `PINPOINT`, 83 m at Thinker 2), the smallest any Thinker on the side manages. `PINPOINT` (20) times
  closer it knows exactly where they are, as if it could see them. Closer still (vision / `LAYOUT`, 33 m at Thinker 2)
  it maps the floor plans of the buildings round it (`Battle.mapped`, kept for the rest of the fight). Anyone else
  sees rooms one at a time (`Battle.rooms`, `lookAround`): the ones they go through or stand in, the ones either
  side of a doorway or breach they stand in, and any whose floor they can see through a breach within 100 m. A Mover
  could be flying over the buildings on its way or through their walls, so it only sees the rooms it goes through
  inside the building it lands in (`roomsOnTheWay`). Zoomed
  in, what your side hasn't seen is bare hatched floor inside the outer walls (`unknownRuns`), and the reach overlay
  leaves it alone. Analyze does at a distance what the passive does close by: aimed at any spot within vision, it
  pins down everyone within pinpointing range of it (`Battle.located`, seen wherever they are until their side's next
  turn starts) and maps the buildings within layout range; aimed at someone you can see, it also reveals their powers
  and exposes them. The usual turn is the Thinker analyzing a sensed square first, so the rest of the squad can hit
  whoever turns up. The AI heads for sensed squares when it can see nobody, and analyzes one when what the rest of
  its side could then hit is worth more than acting itself.
- **AI** (`src/battle/ai.ts`): the villains, and anyone on your side you put on Auto, fight to win. A wound doesn't make
  anyone hit softer, only putting them down does, so they go for whoever does the most harm for the share of their
  health a hit takes, counting the minions and turrets that go down with them. Analyze, Suppress and Empower are
  worth what the others get out of them (an exposed target turned from hurt to down, a Brute softened up), and
  whoever has them goes first. They hit and run: whatever's left of the move after acting goes on getting out of
  reach of anyone who could hit back, further off than they can come or behind a building from a Blaster, while
  keeping someone in reach for next turn. Closing in, they stop short of where a foe could strike first if they
  can still strike from there next turn, for two turns at most. Anyone who can outrun the car gets out and runs as soon
  as it stops; everyone else gets out once it's taken them as far as it's going, or stops getting them there faster
  than their own feet would.
- **Buildings** (`src/world/city.ts`, `src/battle/structures.ts`, `src/battle/nav.ts`): every building on the map is a
  real footprint with a 1 m outer wall, doors, and a floor plan inside (`planOf`) split into rooms with interior
  doorways, load-bearing walls and plasterboard partitions, drawn in place of the roof once you zoom in close
  (`s <= 0.5`) for the rooms your side has seen or mapped. Walkers path around walls (A* on the 1 m grid) and through doors; Movers fly over; Brutes crash through walls they can break in one blow. Outer and load-bearing walls stop movement, sight
  and shots; partitions (80 HP, 20% soak) stop movement and sight, while doorways (30 HP, 20% soak)
  hide the next room (though from a doorway you can see into the rooms either side), with shots going through both at
  anyone you can see or hear. A Thinker close enough to pinpoint you still gets full sight through walls, while hearing
  someone within earshot only gives heard-only awareness. Damage to the city is a list of structural hits: a wall,
  partition or door cell is breached when the hits on it exceed its HP, and a building collapses, crushing anyone
  inside, when the hits on it exceed its structure HP. Shakers deal ×6 to structures, Brutes/Breakers ×3.
- **Cover** (`coverAt` in `src/world/city.ts`): tree canopies in parks, yards and woods, hedgerows round the fields,
  the fences and hedges between suburban back yards, and the fuselages and engines of aircraft parked at the airport
  (anyone can walk under their wings) block sight but not shots or anyone walking through. Someone
  behind a hedge can't be seen from beyond earshot, but a Blaster can shoot straight through it at anyone their side
  has spotted. The cells people stand in don't count, so from the edge of a wood you can see out, and be seen. Cover
  is decided cell by cell the way the map draws it close up, so what looks like a hedge hides people. It has a little
  HP (fence 20, hedge 40, tree 80, aircraft 100): blasts, craters and wildfire tear through it like any structural hit, and you can
  aim a punch or a shot at a cell of it to open a sight line. A shot through it, hit or miss, loses some of itself on
  the way: each metre soaks up a share of what's left of the shot (`COVER_SOAK`: tree 10%, hedge 15%, fence 20%,
  aircraft 25%) and
  takes that as damage, up to the HP it has left. A weak shot through a tree's crown loses more than half of itself;
  a heavy one loses a little and blows a hole through, opening the sight line along it.
- **City** (`src/world/terrain.ts`): the map is a pure function of (x, y) rendered into a tile pyramid by web workers,
  so the same city stays consistent from region view down to lane markings: a double yellow line down the high
  streets, the inner ring road, the A-roads and the cross-centre avenues, and dashed lines between their lanes in town
  (`arterialLaneAt` in `src/world/highways.ts`). Every junction is marked the same way, measured out from the edge of
  the road crossed: a clear box, a zebra crossing on each arm, then the lines again. A side street running into a major
  road gets the crossing, and the major road's lines run on past it; where two roads meet at under 30° the junction is
  left plain. Hospitals (`hospitals` in
  `src/world/city.ts`) stand in the inner city and each town centre, with wards, an A&E, green diamonds on the roofs
  and a green helipad. Out in open country there's an airport (`src/world/airport.ts`): a runway with curving taxiways and
  high-speed exits, an apron with airliners parked at the stands, a terminal, hangars, a fire station and a control
  tower, a car park inside a loop road, and an access road out to the nearest trunk road.
- **Motorways** (`src/world/highways.ts`): the orbital and the radial motorways each run in a corridor of their own: a
  three-lane dual carriageway with a central reservation, hard shoulders and crash barriers, a planted verge out to a
  boundary fence and, in town, a service road outside the fence. Local streets either bridge the motorway or run into
  the service road at a T-junction; high streets and A-roads cross at junctions with slip roads, and where a radial
  meets the orbital there is a cloverleaf. A block the motorway (or another curved road) cuts across is laid out
  afresh on the largest rectangle left clear of it, so houses face the service road with driveways out to it; the
  land left over is planted, a car park, or near a junction a retail park. The junctions are found once per seed by
  walking each motorway.
- **Underworld & Caseboard** (`src/campaign/underworld.ts`, `src/campaign/arcs.ts`, `src/ui/caseboard.ts`): villains are a persistent cast. Each has a record that outlives any
  fight: wounds, notoriety, which powers you've seen them use, time in custody. Alongside genuine independent gangs and
  rogues, hidden overarching organisations rolled from composable traits (Arms Patron, Cutouts, Prison Pipeline,
  Contractors, Deep Pockets, Coercive, Low Profile, Hardliners) operate through autonomous wings whose street muscle
  often doesn't know who's really paying them. Fighting crimes drops expiring leads onto the Caseboard (which starts
  switched off until you pick up your first thread); assigning roster members to analyse leads (pulling them off combat
  duty; Thinkers, detectives and vigilantes work much faster) uncovers traced operations — including false positives,
  staged ambushes, wing strongholds, and finally the distant Mastermind's HQ. Each kind of mission is fought in a
  scene of its own, which no crew ever picks for an ordinary job: a stash or a stronghold in a warehouse, a courier's
  handover at the water's edge, a cut-out's meet or a shipment out on the road, an ambush or a hired rogue's diversion
  in the street, and the Mastermind holding court in an office block. Ambushers are expecting you, so that fight starts
  with them already alert rather than busy with the job, and so does a courier drop, which is the same trap unspotted. Toppling an organisation triggers a power
  vacuum and shifts the balance of power, escalating across the city's scale while keeping lower-tier street jobs and
  recruits alive.
- **Roster & Retention** (`src/campaign/state.ts`): rosters can grow up to 16 members, and retaining everyone
  (superhumans and hired humans alike) drains renown every day scaled by rating. If reputation runs dry, members walk
  out and return to the city — you can always run a smaller outfit against lesser foes and rebuild.
- **Saves** (`src/campaign/slots.ts`, `src/ui/saves.ts`): the game in progress autosaves to localStorage. Save / load
  copies it into named slots, as many as you like, kept in IndexedDB: a save runs to tens of kilobytes, and
  localStorage's 5 MB would only hold a hundred or so. Loading a slot runs it through `parseSave`, so old slots are
  upgraded like the autosave.
- **Crime scenes** (`src/campaign/scenes.ts`, `CRIMES` in `src/core/generate.ts`): every job happens somewhere that
  suits it, found near the crew's turf: a bank or office block downtown, a house or corner shop in the suburbs, a
  warehouse for an arms deal, the waterfront, a road for a checkpoint, the open street for a mugging. There are only a
  handful of hospitals, so a crew will go up to 4 km to steal tissue samples from one. Crews only go for the jobs they
  could pull (`canPull`): hacking security systems or stealing scientific research takes a Thinker or a Tinker, a
  Tinker's workshop or tissue samples takes a Tinker, and a rampage takes a Brute, Blaster, Shaker, Breaker or Changer
  (training and kit don't count). Raiding a police evidence locker, kidnapping a city councillor or holding up the
  ferry terminal takes a superhuman of tier 4 or more, and anyone stronger than tier 4 is past petty robbery and
  shaking down corner shops (a crime's `minTier` and `maxTier`). The airport is for the big players: crews led by a superhuman of tier 6 or more
  (`AIRPORT_TIER`) come out to it from anywhere, for a fixed 3% of their jobs (`AIRPORT_SHARE`). There they steal parts
  round the hangars, or rob an airfreight shipment or smuggle supertech out on the apron among the parked airliners
  (and, 1% as often, import meat products, or enforce travel restrictions at the gates). Go after them and you catch them in the act: the crew starts inside the bank with the
  hostages huddled round a guard and goons on the doors, and your squad arrives from down the street. They get on with
  the job until they see you or hear a fight. Civilians are a third side: they can be targeted like any other NPC, and blasts, quakes,
  fire and collapsing buildings hurt them. Hostages stay put while a villain is within 12 m; bystanders, and hostages
  nobody is guarding, run for it and are safe once they're outside and clear of the villains. A security guard who gets
  clear doesn't go home: they draw their gun and come back to help, an ally with a Blaster 2 sidearm and Striker 2
  training who isn't yours to command. The AI moves your allies once you've had your turn, the villains fight them like
  anyone else on your side, and they can't win the fight for you once your squad is down. Each civilian brought out
  safe earns 10% of the job's reward, each one your side hurts costs 50%, and the ones the villains hurt make the news.
  A guard counts as brought out safe the moment they get clear, whatever happens to them after that.
  A turf war takes two gangs: it's only ever a job for a gang with a neighbour to fight, and a crew from each is there,
  squared up at either end of the street. The crews share the villains' turn but are each other's enemies (a unit's
  `crew`): until they notice you they fight each other, and once one of your squad is close enough for them to hit by
  next turn they turn on you, only hitting the other crew when it's right there. It's over once either crew is down, and
  if nobody stops it, it's settled like any other gang war.
- **Hiring** (`generateHuman` in `src/core/generate.ts`): ordinary humans come to HQ looking for work, from street
  toughs and hired guns to secret agents, assassins and masked vigilantes. They have no powers, but their training is
  rated like one (`mundane` powers), and the badasses who fight their way through a room of armed guards count as
  Brute 3–4. That gives them a Brute's HP and melee, but they run instead of leaping and use the doors.
- **Equipment** (`GEAR` in `src/core/generate.ts`, the kit section of `src/campaign/state.ts`): guns, grenades, body
  armour and goggles are bought, not built, so unlike a Tinker's gadgets they aren't tied to anyone; people you hire
  bring their own. Anyone can carry equipment, superhumans included. It is rated like a power (a shock-rifle is a
  Thunder Blaster 3) but, like training, never makes anyone leap, smash walls or count as a parahuman. Everyone carries
  up to two pieces of kit, counting other Tinkers' gadgets, or all of their own gadgets if they have more. Drones are a
  Master power that launches minions: a recon drone (Master 2) puts up one quadcopter with Mover 2 to fly ahead and
  look, a strike drone (Master 3) two that add a Striker 2 and dive on whoever you point them at. Each kit keeps its own
  drones going. They fly, have no fists, fall out of the sky when whoever flies them goes down, and are machines like
  turrets, so Trump powers can't touch them.
- **Vehicles** (`VEHICLES` in `src/core/vehicles.ts`, the garage in `src/campaign/state.ts`): a round lasts about 4 s,
  the time it takes an ordinary human to run 25 m flat out, so vehicles go at their real speeds: a car does 100 m a round
  (four times a runner), a helicopter 267 m, a VTOL jet 1 km. That's between a Mover 2 and a Mover 5, so superhumans
  with real movement powers soon leave them behind. You start with a car and buy the rest in the Garage (motorbike,
  interceptor, helicopter, VTOL jet), and the squad arrives in whichever you take. Vehicles take up their real size on
  the grid: a car covers 5 × 3 cells, an armoured car 7 × 3, a helicopter's rotor about 13 across, turned whichever way
  it faces. Nobody can stand under one, it can be hit anywhere along its body, and it only parks where all of it fits.
  Cars keep out of buildings, need a road as wide as they are, and go at half speed off it; aircraft fly over
  everything, but everyone hears them coming. Up in the air they're over the rooftops too (`skyClear` in
  `src/battle/nav.ts`): anyone out of doors can see one and shoot at it whatever buildings, trees, hedges or crags are
  in between, and its crew see them, unless they're standing under a tree, which hides them from it but doesn't stop
  a shot. Indoors the roof is in the way, so the line has to get out through a doorway or a hole in the walls, as a
  line along the ground would; mist still hides it and a gale still blows shots off course. Nobody can be hit inside a vehicle, or fight
  from one: attacking gets you out first, and once the vehicle has moved you can only step out. Nobody gets in after
  acting that turn, so a parked car is no bunker to shoot from and duck back into. A wrecked vehicle
  throws everyone out, hurt, and is gone for good; damage is patched up a quarter a day.
- **Momentum** (`src/battle/drive.ts`): vehicles keep their speed and heading from one round to the next, and in a
  4 s round they can only speed up, brake and turn so much: a car covers about 32 m in its first round from a
  standstill, 90 m in the next, then 100; a helicopter flares to a stop from full speed within two rounds; a jet takes
  five rounds to reach 900 km/h and two kilometres to stop.
  Where a vehicle can be when the round ends is simulated: every combination of brake, hold or accelerate and
  steer left, straight or right is followed in half-second steps, limited by its acceleration, braking, grip and
  steering lock, merging those that end up in the same place, heading and speed, and dropping any that hit a
  building. The movement overlay shows the result, bright where it can come to a stop; a drive arrives as slowly or
  as fast as it can (V to switch). A vehicle you don't drive carries straight on at its speed, and crashes into
  whatever is in the way; with nobody aboard a car rolls to a stop and an aircraft comes down. Nobody can get in or
  step out above 11 km/h: jumping out throws you along the road and hurts in proportion to the speed squared, about
  125 damage at 90 km/h, enough to put down anyone ordinary, though a tough enough Brute can bail out of a jet.
  A moving vehicle is hard to hit: a shot has to be aimed where it'll be when the shot gets there, which takes
  about a second at the end of a weapon's range, so it misses as often as the vehicle moves next to a 15 m margin
  in that time (45% of shots from half a rifle's range at a car doing 90 km/h, fewer from closer in). v/(v + 10)
  of blows miss, since that means stepping into its path. A Thinker cuts both by 8% a rating; Heaven attacks never
  miss. Small arms riddle a vehicle rather than wreck it: a hit takes structure off in proportion to how big it is
  next to the whole vehicle (a rifle round ~6% of a car's, a Blaster 6 wrecks it outright), and the rest shoots up
  its engine, tyres and steering, cutting its top speed, acceleration and grip (to 46% of its top speed at worst).
  A goon emptying a clip into the squad's car leaves it limping along; the garage fixes it a quarter a day. In an armoured-car hijacking the
  guard and driver are locked inside a dented armoured car that the crew keep attacking until they notice you; once
  nobody is standing over it, the driver gets it out of there.
- **Aftermath** (`src/campaign/aftermath.ts`, `src/campaign/damage.ts`): nothing resets after a fight, win or lose.
  Superhumans keep their wounds and heal 25% a day; anyone who went down is laid up for a few days. Win and the villains
  you beat go into custody; lose or retreat and the ones who went down are carried off to recover while the rest stay
  on the job, still hurt. Every structural hit and crater is kept with the day it happened and shows on the city map
  and in later battles nearby. The city repairs it over time: each hit's force fades linearly over 2 + 4·log₁₀(1 + r)
  days, so a smashed wall is patched in about 3 days and the middle of a flattened district stays rubble for weeks.

- **Tutorial** (`src/campaign/tutorial.ts`, `src/ui/tutorial.ts`): Tutorial on the title screen starts a new city with a
  coach beside whatever's on screen, ticking off each step and making the button to press next glow, so you learn where
  they are: choosing a first superhuman (at least one of the three is a Blaster, Brute or Striker 4 or better, their own
  or from a Tinker's one gadget, breaker state or changed form, and the coach says what that rating does), hiring a
  private investigator and two people trained to tier 3, putting the investigator on a gang from the Caseboard, buying
  thermal goggles for the superhuman, and a first fight. That's a job on the investigated gang's patch against the
  toughest of seven crews (a tier-3 superhuman and two goons, down to a single thug) the squad beats in all eight
  playouts, whoever goes down along the way: four battle seeds, with the squad's AI taking its turns all at once and one
  at a time, since a superhuman who has to transform first can win one way and lose the other. They're played out on a
  pool of web workers as soon as the goggles are on, and the real fight starts from the first seed. During it the coach
  explains driving there, then attacking. Until that fight it only lets you click what it counsels: the coach, whatever
  is glowing, the recommended superhumans and hires, and whatever closes a dialog. Everything else is dimmed and shakes
  the coach if clicked, only the first fight's marker can be picked on the map, the Investigate… menu offers only the
  Thinker, and the goggles' menu only whoever the coach names. The fight itself is yours. The tutorial can't get stuck:
  whoever you hire besides the Thinker counts as a fighter, anyone it still needs is put back on the hire board,
  recommended, if they've gone, and if you can't afford to finish (in a city from before it locked everything else)
  your backers make up the difference, plus a day's upkeep.
- **Text** (`src/i18n`): every word the game shows is in a string catalogue, English in `src/i18n/en/` by topic, and
  code reads it through `strings` (`strings.hud.endTurn`, `strings.battle.crashes(vehicle, speed)`). Anything with a
  name or a number in it is a function that builds the whole sentence, plurals included. Tables like `VEHICLES`,
  `CRIMES` and `FIELD_INFO` copy their text in when they load; equipment keeps its English name as its id, since
  saves use it. What the game generates (names, power descriptions, the news) is written into the save as text.

## Dev scripts

- `npm run sim -- 300 9` — simulate AI-vs-AI battles, print balance stats and one battle log.
- `bun scripts/ai-duel.ts mistress 400` — fight the sim's battles with the AI in the working tree against the AI at a
  git ref, each seed three ways (old v old, old v new, new v old), and count the fights the change turns round.
  `SCENE=1` fights them at crime scenes with the squad arriving by car; `SHOW=seed` prints one battle each way.
- `bun scripts/chronicle.ts 120 1` — run the underworld for 120 days with nobody fighting back and print the news,
  the gangs and the cast.
- `npm run terrain-preview -- /tmp/out` — render terrain PNGs at several zoom levels.
- `bun scripts/profile.ts 24` — time AI turns to catch slow pathfinding.
- `bun scripts/bench-paths.ts 60` — time route previews for someone with a 3 km move; `REF=1` also counts routes
  missed and how much dearer they are than the cheapest (slow).
- `bun scripts/tutorial-fights.ts 8` — play the tutorial through for 8 cities as it counsels and print the first fight it
  lays on for each, and how long choosing it took (one thread; the game uses several).
- `npm run playtest -- tour|punch|battle|play|ui|buildings|underworld|ruins|hire|heist|convoy|tutorial|saves` — drive the dev server in headless Chrome (needs
  `/usr/bin/google-chrome` or `CHROME=...`) and save screenshots to `/tmp/sh-shots/`.
