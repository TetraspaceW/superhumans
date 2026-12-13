// English, by topic. Each file's exports are a part of the catalogue: strings.battle, strings.hud, ...
import * as arcs from './arcs';
import * as battle from './battle';
import * as campaign from './campaign';
import * as hq from './hq';
import * as hud from './hud';
import * as menu from './menu';
import * as people from './people';
import * as powers from './powers';
import * as tutorial from './tutorial';
import * as ui from './ui';
import * as vehicles from './vehicles';
import * as world from './world';

export const en = { ...powers, ...people, ...vehicles, ...world, ...ui, ...menu, ...battle, ...campaign, ...arcs, ...hud, ...hq, ...tutorial };
