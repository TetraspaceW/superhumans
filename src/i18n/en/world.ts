/** Distances and big numbers. `n` comes already rounded. */
export const units = {
  km: (n: number | string) => `${n} km`,
  m: (n: number | string) => `${n} m`,
  cm: (n: number | string) => `${n} cm`,
  kmh: (n: number) => `${n} km/h`,
  thousands: (n: number | string) => `${n}k`,
  millions: (n: number | string) => `${n}M`,
  billions: (n: number | string) => `${n}B`,
};

/** The grid levels, from 1 m cells up to 100 km. */
export const gridLevels = ["Arm's reach", 'Street', 'Block', 'District', 'City', 'Region'];

/** What the news calls parts of the city: "downtown", "the northern suburbs", "the south-western outskirts". */
export const places = {
  downtown: 'downtown',
  /** Directions, anticlockwise from east. */
  dirs: ['eastern', 'north-eastern', 'northern', 'north-western', 'western', 'south-western', 'southern', 'south-eastern'],
  innerCity: 'inner city',
  suburbs: 'suburbs',
  outskirts: 'outskirts',
  area: (dir: string, zone: string) => `the ${dir} ${zone}`,
  airport: 'the airport',
};

/** Landmarks labelled on the city map. A city has a hospital for each name at most. */
export const landmarks = {
  hospitals: [
    'Royal Infirmary', "St Jude's Hospital", 'Memorial Hospital', "St Agnes' Hospital", 'Mercy General',
    'Queen Anne Hospital', 'Holy Cross Hospital', 'Lister Hospital', 'Victoria Hospital', "St Cuthbert's Hospital",
    'Princess Royal Hospital', 'Nightingale Hospital',
  ],
  airport: 'Airport',
};

/** The map's scale bar and zoom buttons. */
export const map = {
  grid: (size: string, level: string) => `grid ${size} · ${level}`,
  zoomTo: (level: string, key: number) => `${level} grid (key ${key})`,
};
