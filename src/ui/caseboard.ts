// Unified Caseboard & Underworld:
// - Interactive pannable & zoomable connection board showing only groups with
//   evidence pertaining to them (or switched off until the first lead turns up).
// - Clicking any group/organisation opens its member dossier (known powers,
//   status, turf) and lets you assign a Thinker/team member to investigate them.
// - Underworld tab lists every gang and solo villain in the city with direct
//   investigation controls.

import {
  ORG_TRAITS, assignLead, heroThinkerRating, isDistantVillain, isInvestigating,
  leadDaysRemaining, startFactionInvestigation, wingForFaction,
  type ArchivedArc, type Lead, type WingRecord,
} from '../campaign/arcs';
import { placeName } from '../campaign/places';
import { campaignRng, save, type Campaign, type ThreatSighting } from '../campaign/state';
import { hiredThinker } from '../campaign/tutorial';
import {
  factionById, factionMembers, inCustody, isLeader, laidUp, onJob, turfRadius, villainById,
  type Faction, type Villain,
} from '../campaign/underworld';
import { ELEMENT_INFO } from '../core/elements';
import { heroTier, type Hero } from '../core/generate';
import { strings } from '../i18n';
import { powerChip } from './cards';
import { clear, h, modal, toast } from './dom';

const { caseboard } = strings;

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  text?: string,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

export interface CaseboardCallbacks {
  flyTo(x: number, y: number, mpp?: number): void;
  fitBounds(x0: number, y0: number, x1: number, y1: number): void;
  selectSighting(s: ThreatSighting): void;
  onChanged(): void;
}

type Selection =
  | { kind: 'lead'; id: string }
  | { kind: 'faction'; id: string }
  | { kind: 'core' }
  | { kind: 'contractor'; id: string }
  | null;

interface LayoutBox {
  id: string;
  x: number;
  y: number;
  hw: number;
  hh: number;
  fixed?: boolean;
}

interface BoardCamera {
  tx: number;
  ty: number;
  scale: number;
  initialized: boolean;
}

function heatLabel(heat: number): { text: string; cls: string } {
  if (heat >= 65) return { text: caseboard.highAlert, cls: 'bad' };
  if (heat >= 30) return { text: caseboard.alerted, cls: 'warn' };
  return { text: caseboard.unsuspecting, cls: 'good' };
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function coldText(days: number): string {
  return caseboard.cold(days);
}

/** Deterministic AABB separation so evidence diamonds and group boxes never overlap. */
function separateBoxes(boxes: LayoutBox[], pad = 26, iterations = 110): void {
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const ox = a.hw + b.hw + pad - Math.abs(dx);
        const oy = a.hh + b.hh + pad - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        if (dx === 0 && dy === 0) {
          dx = (i + 1) * 0.7;
          dy = (j + 1) * 0.5;
        }
        let px = 0;
        let py = 0;
        if (ox < oy) px = (dx >= 0 ? 1 : -1) * (ox + 1);
        else py = (dy >= 0 ? 1 : -1) * (oy + 1);
        if (a.fixed && !b.fixed) {
          b.x += px;
          b.y += py;
        } else if (b.fixed && !a.fixed) {
          a.x -= px;
          a.y -= py;
        } else {
          a.x -= px * 0.5;
          a.y -= py * 0.5;
          b.x += px * 0.5;
          b.y += py * 0.5;
        }
      }
    }
    if (!moved) break;
  }
}

export function openCaseboard(
  c: Campaign,
  cb: CaseboardCallbacks,
  initialTab: 'board' | 'underworld' | 'archive' = 'board',
): void {
  const body = h('div', { class: 'caseboard' });
  const dlg = modal(body, { wide: true });
  let tab: 'board' | 'underworld' | 'archive' = initialTab;
  let sel: Selection = null;
  const cam: BoardCamera = { tx: 0, ty: 0, scale: 1, initialized: false };

  const selectAndDraw = (next: Selection) => {
    sel = next;
    draw();
  };

  const startInvestigatingFaction = (factionId: string, heroId: string) => {
    const f = factionById(c, factionId);
    const hero = c.roster.find((x) => x.id === heroId);
    if (!f || !hero) return;
    const lead = startFactionInvestigation(c, campaignRng(c), factionId, heroId);
    if (!lead) return;
    save(c);
    cb.onChanged();
    toast(caseboard.assignedToGang(hero.name, f.name), 'info');
    sel = { kind: 'faction', id: factionId };
    tab = 'board';
    cam.initialized = false;
    draw();
  };

  const draw = () => {
    const arc = c.arc;
    clear(body);
    const openLeads = arc ? arc.leads.filter((l) => !l.resolved) : [];
    const org = arc?.org;

    const anyOrgLink = !!org && (
      org.wings.some((w) => w.status !== 'hidden') ||
      org.contractorIds.length > 0 ||
      org.knownTraits.length > 0 ||
      org.orgNameKnown ||
      org.mastermindKnown ||
      org.hqRevealed
    );
    const hasCaseActivity = !!arc && (
      openLeads.length > 0 ||
      arc.leads.some((l) => l.resolved) ||
      anyOrgLink
    );

    if (sel?.kind === 'lead') {
      const id = sel.id;
      if (!openLeads.some((l) => l.id === id)) sel = null;
    }
    if (sel?.kind === 'faction' && !factionById(c, sel.id)) sel = null;

    const heat = org ? heatLabel(org.heat) : heatLabel(0);

    // Header
    body.append(
      h(
        'div',
        { class: 'cb-top' },
        h(
          'div',
          { class: 'cb-title-group' },
          h('h2', null, caseboard.title),
          anyOrgLink && arc?.phase === 'active'
            ? h('span', { class: `cb-heat ${heat.cls}`, title: caseboard.postureTip }, caseboard.posture(heat.text))
            : null,
        ),
        h(
          'div',
          { class: 'cb-tabs' },
          h('button', { class: tab === 'board' ? 'primary small' : 'ghost small', onclick: () => { tab = 'board'; draw(); } }, caseboard.board(openLeads.length)),
          h('button', { class: tab === 'underworld' ? 'primary small' : 'ghost small', 'data-tut': 'underworld', onclick: () => { tab = 'underworld'; draw(); } }, caseboard.underworld(c.factions.length)),
          arc?.archive.length
            ? h('button', { class: tab === 'archive' ? 'primary small' : 'ghost small', onclick: () => { tab = 'archive'; draw(); } }, caseboard.archive(arc.archive.length))
            : null,
        ),
      ),
    );

    if (tab === 'underworld') {
      body.append(
        renderUnderworldDirectory(c, {
          onFlyTurf: (f) => {
            dlg.close();
            const r = turfRadius(c, f);
            cb.fitBounds(f.x - r, f.y - r, f.x + r, f.y + r);
          },
          onInvestigate: startInvestigatingFaction,
        }),
        h('div', { class: 'card-foot' }, h('button', { style: { marginLeft: 'auto' }, 'data-tut': 'close', onclick: () => dlg.close() }, caseboard.close)),
      );
      return;
    }

    if (tab === 'archive' && arc) {
      body.append(
        renderArchive(arc.archive),
        h('div', { class: 'card-foot' }, h('button', { style: { marginLeft: 'auto' }, 'data-tut': 'close', onclick: () => dlg.close() }, caseboard.close)),
      );
      return;
    }

    if (!arc || !org) {
      body.append(
        h('div', { class: 'cb-standby' }, h('div', { class: 'cb-standby-dot' }), h('div', { class: 'cb-standby-title' }, caseboard.notStarted)),
        h('div', { class: 'card-foot' }, h('button', { style: { marginLeft: 'auto' }, 'data-tut': 'close', onclick: () => dlg.close() }, caseboard.close)),
      );
      return;
    }

    if (arc.phase === 'vacuum') {
      body.append(
        h(
          'div',
          { class: 'cb-vacuum' },
          h('div', { class: 'cb-vac-title' }, caseboard.vacuum),
          h('p', null, caseboard.collapsed(org.name)),
        ),
        ...(arc.notes.length ? [renderNotes(arc.notes)] : []),
        h('div', { class: 'card-foot' }, h('button', { style: { marginLeft: 'auto' }, 'data-tut': 'close', onclick: () => dlg.close() }, caseboard.close)),
      );
      return;
    }

    if (!hasCaseActivity) {
      body.append(
        h(
          'div',
          { class: 'cb-standby' },
          h('div', { class: 'cb-standby-dot' }),
          h('div', { class: 'cb-standby-title' }, caseboard.notStarted),
          h('div', { class: 'muted small' }, caseboard.howToStart),
          h('button', { class: 'ghost small', style: { marginTop: '6px' }, 'data-tut': 'underworld', onclick: () => { tab = 'underworld'; draw(); } }, caseboard.openUnderworld),
        ),
        h('div', { class: 'card-foot' }, h('button', { style: { marginLeft: 'auto' }, 'data-tut': 'close', onclick: () => dlg.close() }, caseboard.close)),
      );
      return;
    }

    // Interactive pannable / zoomable SVG graph
    const showCore = anyOrgLink || openLeads.some((l) => l.kind === 'mastermind-trace');
    const graphWrap = renderInteractiveBoard(c, sel, showCore, cam, {
      onSelect: selectAndDraw,
    });
    body.append(graphWrap);

    if (org.knownTraits.length) {
      body.append(
        h(
          'div',
          { class: 'cb-traits' },
          h('span', { class: 'muted small' }, caseboard.observed),
          org.knownTraits.map((tid) => {
            const t = ORG_TRAITS[tid];
            return h('span', { class: 'cb-trait-chip', title: t.desc }, t.name, h('small', null, caseboard.traitShort(t.short)));
          }),
        ),
      );
    }

    // Lower two-column panel: left shows Selected Org/Node Dossier (or Active Leads), right shows Active Leads / Log
    const lower = h('div', { class: 'cb-lower' });
    /** A dossier's mission picked: close the board and show it on the map. */
    const selectMission = (sid: string) => {
      const s = c.sightings.find((x): x is ThreatSighting => x.kind === 'threat' && x.id === sid);
      if (!s) return;
      dlg.close();
      cb.selectSighting(s);
    };
    if (sel?.kind === 'faction') {
      const f = factionById(c, sel.id);
      if (f) {
        lower.append(
          renderFactionDossier(c, f, {
            onFlyTurf: () => {
              dlg.close();
              const r = turfRadius(c, f);
              cb.fitBounds(f.x - r, f.y - r, f.x + r, f.y + r);
            },
            onSelectMission: selectMission,
            onInvestigate: (heroId) => startInvestigatingFaction(f.id, heroId),
            onLeadChanged: () => { save(c); cb.onChanged(); draw(); },
            onBackToLeads: () => selectAndDraw(null),
          }),
        );
      }
    } else if (sel?.kind === 'core') {
      lower.append(
        renderCoreDossier(c, {
          onSelectMission: selectMission,
          onSelectFaction: (fid) => selectAndDraw({ kind: 'faction', id: fid }),
          onBackToLeads: () => selectAndDraw(null),
        }),
      );
    } else if (sel?.kind === 'contractor') {
      const v = villainById(c, sel.id);
      if (v) {
        lower.append(renderContractorDossier(c, v, () => selectAndDraw(null)));
      }
    } else {
      lower.append(
        renderLeadsPanel(c, openLeads, sel?.kind === 'lead' ? sel.id : null, (id) => selectAndDraw({ kind: 'lead', id }), () => {
          save(c);
          cb.onChanged();
          draw();
        }),
      );
    }

    // If viewing an org/core/contractor dossier on the left, show Leads + Log compactly on the right; otherwise show Log.
    if (sel && sel.kind !== 'lead') {
      lower.append(
        renderLeadsPanel(c, openLeads, null, (id) => selectAndDraw({ kind: 'lead', id }), () => {
          save(c);
          cb.onChanged();
          draw();
        }),
      );
    } else {
      lower.append(renderNotes(arc.notes));
    }
    body.append(lower);

    const hqSighting = org.hqSightingId
      ? c.sightings.find((s): s is ThreatSighting => s.kind === 'threat' && s.id === org.hqSightingId)
      : undefined;
    const footer: (HTMLElement | null)[] = [
      hqSighting
        ? h('button', { class: 'primary', onclick: () => { dlg.close(); cb.selectSighting(hqSighting); } }, caseboard.locateHq(org.name))
        : null,
      h('span', { class: 'muted small' }, caseboard.boardHelp),
      h('button', { style: { marginLeft: 'auto' }, 'data-tut': 'close', onclick: () => dlg.close() }, caseboard.close),
    ];
    body.append(h('div', { class: 'card-foot' }, footer));
  };

  draw();
}

// ------------------------------------------------------------------ pannable/zoomable SVG board

function renderInteractiveBoard(
  c: Campaign,
  sel: Selection,
  showCore: boolean,
  cam: BoardCamera,
  hooks: { onSelect(next: Selection): void },
): HTMLElement {
  const arc = c.arc!;
  const org = arc.org;
  const VW = 960;
  const VH = 400;

  const wrap = h('div', { class: 'holo-wrap' });
  const svg = svgEl('svg', { viewBox: `0 0 ${VW} ${VH}`, class: 'holo-svg pannable' });

  const defs = svgEl('defs');
  const gridPat = svgEl('pattern', { id: 'holo-grid', width: 40, height: 40, patternUnits: 'userSpaceOnUse' });
  gridPat.append(svgEl('path', { d: 'M 40 0 L 0 0 0 40', fill: 'none', stroke: 'rgba(56,232,255,0.09)', 'stroke-width': 1 }));
  defs.append(gridPat);

  const glow = svgEl('filter', { id: 'holo-glow', x: '-40%', y: '-40%', width: '180%', height: '180%' });
  glow.append(svgEl('feGaussianBlur', { stdDeviation: '1.4', result: 'blur' }));
  const merge = svgEl('feMerge');
  merge.append(svgEl('feMergeNode', { in: 'blur' }), svgEl('feMergeNode', { in: 'SourceGraphic' }));
  glow.append(merge);
  defs.append(glow);
  svg.append(defs);

  // World group (panned and zoomed)
  const world = svgEl('g', { class: 'holo-world' });
  // Huge background grid inside world space so panning feels smooth and infinite
  world.append(svgEl('rect', { x: -4000, y: -4000, width: 8000, height: 8000, fill: 'url(#holo-grid)' }));
  world.append(svgEl('line', { x1: -2400, y1: 0, x2: 2400, y2: 0, stroke: 'rgba(56,232,255,0.08)', 'stroke-width': 1 }));
  world.append(svgEl('line', { x1: 0, y1: -2400, x2: 0, y2: 2400, stroke: 'rgba(56,232,255,0.08)', 'stroke-width': 1 }));

  if (showCore) {
    const hexPts = (r: number) =>
      Array.from({ length: 6 }, (_, i) => {
        const a = -Math.PI / 2 + (i * Math.PI) / 3;
        return `${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`;
      }).join(' ');
    world.append(svgEl('polygon', { points: hexPts(92), class: 'core-hex-inner' }));
    world.append(svgEl('polygon', { points: hexPts(164), class: 'core-hex' }));
    world.append(svgEl('polygon', { points: hexPts(305), class: 'core-hex' }));
    for (const r of [140, 270, 420]) {
      world.append(svgEl('circle', {
        cx: 0, cy: 0, r,
        fill: 'none', stroke: 'rgba(56,232,255,0.12)', 'stroke-width': 1, 'stroke-dasharray': '4 7',
      }));
    }
  }

  const edgesLayer = svgEl('g', { class: 'holo-edges' });
  const nodesLayer = svgEl('g', { class: 'holo-nodes' });
  world.append(edgesLayer, nodesLayer);
  svg.append(world);

  // Collect ONLY nodes that have evidence pertaining to them!
  const openLeads = arc.leads.filter((l) => !l.resolved);
  const leadFactionIds = new Set(openLeads.map((l) => l.sourceFactionId).filter((x): x is string => !!x));
  const visibleWings = org.wings.filter((w) => w.status !== 'hidden');
  const wingFactionIds = new Set(visibleWings.map((w) => w.factionId));
  const contractors = org.contractorIds
    .map((id) => villainById(c, id))
    .filter((v): v is NonNullable<typeof v> => !!v);

  // Outer gangs: ONLY gangs with an active lead pertaining to them!
  const outerGangs = c.factions.filter(
    (f) => !wingFactionIds.has(f.id) && leadFactionIds.has(f.id),
  );

  const boxes: LayoutBox[] = [];
  const boxById = new Map<string, LayoutBox>();
  const put = (b: LayoutBox) => {
    boxes.push(b);
    boxById.set(b.id, b);
  };

  if (showCore) {
    put({ id: 'core', x: 0, y: 0, hw: 102, hh: 56, fixed: true });
  }

  const innerItems: ({ kind: 'wing'; w: WingRecord } | { kind: 'contractor'; id: string; name: string })[] = [
    ...visibleWings.map((w) => ({ kind: 'wing' as const, w })),
    ...contractors.map((v) => ({ kind: 'contractor' as const, id: v.hero.id, name: v.hero.name })),
  ];

  innerItems.forEach((item, idx) => {
    const a = -Math.PI / 2 + (idx / Math.max(1, innerItems.length)) * Math.PI * 2;
    const r = 250;
    if (item.kind === 'wing') {
      put({ id: `f:${item.w.factionId}`, x: Math.cos(a) * r, y: Math.sin(a) * r * 0.72, hw: 88, hh: 34 });
    } else {
      put({ id: `v:${item.id}`, x: Math.cos(a) * r, y: Math.sin(a) * r * 0.72, hw: 74, hh: 26 });
    }
  });

  outerGangs.forEach((f, idx) => {
    const n = outerGangs.length;
    if (!showCore && innerItems.length === 0) {
      // Spread horizontally when there is no central node yet
      const spacing = 260;
      const x = (idx - (n - 1) / 2) * spacing;
      put({ id: `f:${f.id}`, x, y: 40, hw: 82, hh: 28 });
    } else {
      const a = Math.PI * 0.2 + (idx / Math.max(1, n)) * Math.PI * 1.6;
      const r = 415;
      put({ id: `f:${f.id}`, x: Math.cos(a) * r, y: Math.sin(a) * r * 0.68, hw: 82, hh: 28 });
    }
  });

  // Track how many leads share each anchor so we fan them cleanly outward
  const anchorLeadCount = new Map<string, number>();
  for (const lead of openLeads) {
    const anchorKey = (lead.sourceFactionId && boxById.has(`f:${lead.sourceFactionId}`) && `f:${lead.sourceFactionId}`)
      || (lead.sourceVillainId && boxById.has(`v:${lead.sourceVillainId}`) && `v:${lead.sourceVillainId}`)
      || '';
    const anchor = anchorKey ? boxById.get(anchorKey)! : null;
    const k = anchorLeadCount.get(anchorKey) ?? 0;
    anchorLeadCount.set(anchorKey, k + 1);

    const lbl = truncate(lead.title, 26);
    const assigned = lead.assignedHeroId ? c.roster.find((r) => r.id === lead.assignedHeroId) : undefined;
    const tag = assigned
      ? caseboard.daysLeft(assigned.name.split(' ')[0], leadDaysRemaining(lead, assigned))
      : coldText(Math.max(0, lead.expiresDay - c.day));
    const hw = Math.max(76, Math.max(lbl.length, tag.length) * 3.6 + 16);
    const hh = 42;

    let x: number;
    let y: number;
    if (anchor) {
      const baseAng = showCore ? Math.atan2(anchor.y, anchor.x) : -Math.PI / 2;
      const spread = (k === 0 ? 0 : (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 0.55);
      const ang = baseAng + spread;
      const dist = 165;
      x = anchor.x + Math.cos(ang) * dist;
      y = anchor.y + Math.sin(ang) * dist;
    } else {
      const a = -Math.PI * 0.65 + k * 0.65;
      x = Math.cos(a) * 260;
      y = Math.sin(a) * 165;
    }
    put({ id: `l:${lead.id}`, x, y, hw, hh });
  }

  // Separate all bounding boxes so nothing overlaps!
  separateBoxes(boxes, 28, 120);

  // Compute world bounds for Fit View
  const fitCamera = () => {
    if (!boxes.length) {
      cam.tx = VW / 2;
      cam.ty = VH / 2;
      cam.scale = 1;
      cam.initialized = true;
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const b of boxes) {
      minX = Math.min(minX, b.x - b.hw);
      maxX = Math.max(maxX, b.x + b.hw);
      minY = Math.min(minY, b.y - b.hh);
      maxY = Math.max(maxY, b.y + b.hh);
    }
    const bw = Math.max(260, maxX - minX + 90);
    const bh = Math.max(180, maxY - minY + 80);
    const scale = Math.min(1.15, Math.max(0.42, Math.min(VW / bw, VH / bh)));
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    cam.scale = scale;
    cam.tx = VW / 2 - midX * scale;
    cam.ty = VH / 2 - midY * scale;
    cam.initialized = true;
  };

  if (!cam.initialized) fitCamera();

  const applyTransform = () => {
    world.setAttribute('transform', `translate(${cam.tx.toFixed(1)}, ${cam.ty.toFixed(1)}) scale(${cam.scale.toFixed(4)})`);
  };
  applyTransform();

  // Draw edges
  for (const item of innerItems) {
    const key = item.kind === 'wing' ? `f:${item.w.factionId}` : `v:${item.id}`;
    const p = boxById.get(key)!;
    let cls = 'holo-edge confirmed';
    if (item.kind === 'contractor') cls = 'holo-edge contractor';
    else if (item.w.status === 'suspected') cls = 'holo-edge suspected';
    edgesLayer.append(svgEl('line', { x1: p.x, y1: p.y, x2: 0, y2: 0, class: cls }));
  }

  for (const lead of openLeads) {
    const lp = boxById.get(`l:${lead.id}`)!;
    const src = (lead.sourceFactionId && boxById.get(`f:${lead.sourceFactionId}`))
      || (lead.sourceVillainId && boxById.get(`v:${lead.sourceVillainId}`));
    const edgeCls = lead.assignedHeroId ? 'holo-edge tracing' : 'holo-edge lead-tether';
    if (src) {
      edgesLayer.append(svgEl('line', { x1: lp.x, y1: lp.y, x2: src.x, y2: src.y, class: edgeCls }));
    } else if (showCore) {
      edgesLayer.append(svgEl('line', { x1: lp.x, y1: lp.y, x2: 0, y2: 0, class: edgeCls }));
    }
  }

  // Track drag distance so panning doesn't fire node click handlers
  let dragged = false;
  const onNodeClick = (next: Selection) => (e: MouseEvent) => {
    if (dragged) return;
    e.stopPropagation();
    hooks.onSelect(next);
  };

  // Draw central Core node
  if (showCore) {
    const mastermind = villainById(c, org.mastermindId);
    const isSel = sel?.kind === 'core';
    const coreG = svgEl('g', { class: `holo-node core clickable${isSel ? ' sel' : ''}` });
    coreG.append(svgEl('circle', {
      cx: 0, cy: 0, r: 46,
      class: `core-ring${org.mastermindKnown ? ' known' : org.orgNameKnown ? ' partial' : ''}`,
      filter: 'url(#holo-glow)',
    }));
    coreG.append(svgEl('rect', {
      x: -88, y: -28, width: 176, height: 56, rx: 2,
      class: `core-inner${org.mastermindKnown ? ' known' : org.orgNameKnown ? ' partial' : ''}`,
    }));
    coreG.append(svgEl('text', { x: 0, y: -11, 'text-anchor': 'middle', class: 'node-kicker' },
      org.mastermindKnown ? caseboard.mastermind : org.orgNameKnown ? caseboard.organisation : caseboard.unknownPatronCaps));
    coreG.append(svgEl('text', { x: 0, y: 5, 'text-anchor': 'middle', class: 'node-title' },
      truncate(org.orgNameKnown ? org.name : caseboard.unknownName, 24)));
    coreG.append(svgEl('text', { x: 0, y: 20, 'text-anchor': 'middle', class: 'node-sub' },
      org.mastermindKnown ? truncate(mastermind?.hero.name ?? caseboard.located, 24) : caseboard.leadershipUnknown));
    coreG.addEventListener('click', onNodeClick({ kind: 'core' }));
    nodesLayer.append(coreG);
  }

  // Draw inner wing & contractor nodes
  for (const item of innerItems) {
    const key = item.kind === 'wing' ? `f:${item.w.factionId}` : `v:${item.id}`;
    const p = boxById.get(key)!;
    if (item.kind === 'contractor') {
      const isSel = sel?.kind === 'contractor' && sel.id === item.id;
      const g = svgEl('g', { class: `holo-node contractor clickable${isSel ? ' sel' : ''}` });
      g.append(svgEl('rect', { x: p.x - 66, y: p.y - 21, width: 132, height: 42, rx: 2, class: 'node-box contractor-box' }));
      g.append(svgEl('text', { x: p.x, y: p.y - 4, 'text-anchor': 'middle', class: 'node-kicker' }, caseboard.hiredRogueCaps));
      g.append(svgEl('text', { x: p.x, y: p.y + 11, 'text-anchor': 'middle', class: 'node-title' }, truncate(item.name, 19)));
      g.addEventListener('click', onNodeClick({ kind: 'contractor', id: item.id }));
      nodesLayer.append(g);
      continue;
    }
    const w = item.w;
    const f = factionById(c, w.factionId);
    const boss = f ? villainById(c, f.leaderId) : undefined;
    const color = f ? ELEMENT_INFO[f.element].color : '#68d5ff';
    const isSel = sel?.kind === 'faction' && sel.id === w.factionId;
    const count = f ? factionMembers(c, f).length : 0;
    const g = svgEl('g', { class: `holo-node wing clickable${isSel ? ' sel' : ''}` });
    g.append(svgEl('rect', {
      x: p.x - 78, y: p.y - 27, width: 156, height: 54, rx: 2,
      class: 'node-box',
      stroke: isSel ? '#ffffff' : w.status === 'suspected' ? '#7fd8ff' : '#5ef0ff',
    }));
    g.append(svgEl('circle', { cx: p.x - 64, cy: p.y - 12, r: 4, fill: color }));
    const badge = w.strongholdId ? caseboard.baseLocated : caseboard.superhumans(count);
    g.append(svgEl('text', { x: p.x + 4, y: p.y - 9, 'text-anchor': 'middle', class: 'node-kicker' }, badge));
    g.append(svgEl('text', { x: p.x, y: p.y + 6, 'text-anchor': 'middle', class: 'node-title' }, truncate(f?.name ?? caseboard.dissolved, 21)));
    g.append(svgEl('text', { x: p.x, y: p.y + 20, 'text-anchor': 'middle', class: 'node-sub' },
      truncate(w.status === 'exposed' || w.status === 'broken' ? w.flavour : (boss ? caseboard.boss(boss.hero.name) : caseboard.activeCrew), 24)));
    g.addEventListener('click', onNodeClick({ kind: 'faction', id: w.factionId }));
    nodesLayer.append(g);
  }

  // Draw outer evidence-bearing gangs
  for (const f of outerGangs) {
    const p = boxById.get(`f:${f.id}`)!;
    const isSel = sel?.kind === 'faction' && sel.id === f.id;
    const count = factionMembers(c, f).length;
    const g = svgEl('g', { class: `holo-node outer clickable${isSel ? ' sel' : ''}` });
    g.append(svgEl('rect', { x: p.x - 72, y: p.y - 22, width: 144, height: 44, rx: 2, class: 'node-box outer-box' }));
    g.append(svgEl('circle', { cx: p.x - 58, cy: p.y - 7, r: 3.5, fill: ELEMENT_INFO[f.element].color }));
    g.append(svgEl('text', { x: p.x + 4, y: p.y - 4, 'text-anchor': 'middle', class: 'node-kicker' },
      caseboard.superhumans(count)));
    g.append(svgEl('text', { x: p.x, y: p.y + 12, 'text-anchor': 'middle', class: 'node-title' }, truncate(f.name, 20)));
    g.addEventListener('click', onNodeClick({ kind: 'faction', id: f.id }));
    nodesLayer.append(g);
  }

  // Draw active lead diamonds ("4d until cold")
  for (const lead of openLeads) {
    const p = boxById.get(`l:${lead.id}`)!;
    const isSel = sel?.kind === 'lead' && sel.id === lead.id;
    const assigned = lead.assignedHeroId ? c.roster.find((r) => r.id === lead.assignedHeroId) : undefined;
    const g = svgEl('g', { class: `holo-node lead clickable${isSel ? ' sel' : ''}${assigned ? ' working' : ''}` });
    const d = 16;
    g.append(svgEl('polygon', {
      points: `${p.x},${p.y - d} ${p.x + d},${p.y} ${p.x},${p.y + d} ${p.x - d},${p.y}`,
      class: 'lead-diamond',
      filter: isSel || assigned ? 'url(#holo-glow)' : '',
    }));
    g.append(svgEl('text', { x: p.x, y: p.y + 4, 'text-anchor': 'middle', class: 'lead-icon' }, assigned ? '◎' : '!'));
    g.append(svgEl('text', { x: p.x, y: p.y + 30, 'text-anchor': 'middle', class: 'node-sub lead-lbl' }, truncate(lead.title, 26)));
    const tag = assigned
      ? caseboard.daysLeft(assigned.name.split(' ')[0], leadDaysRemaining(lead, assigned))
      : coldText(Math.max(0, lead.expiresDay - c.day));
    g.append(svgEl('text', { x: p.x, y: p.y - 22, 'text-anchor': 'middle', class: 'node-kicker lead-tag' }, tag));
    g.addEventListener('click', onNodeClick({ kind: 'lead', id: lead.id }));
    nodesLayer.append(g);
  }

  // Drag to pan + scroll wheel to zoom
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startTx = 0;
  let startTy = 0;

  const svgPoint = (clientX: number, clientY: number) => {
    const r = svg.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / Math.max(1, r.width)) * VW,
      y: ((clientY - r.top) / Math.max(1, r.height)) * VH,
    };
  };

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    dragged = false;
    const pt = svgPoint(e.clientX, e.clientY);
    startX = pt.x;
    startY = pt.y;
    startTx = cam.tx;
    startTy = cam.ty;
    svg.setPointerCapture(e.pointerId);
    svg.classList.add('grabbing');
  });

  svg.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const pt = svgPoint(e.clientX, e.clientY);
    const dx = pt.x - startX;
    const dy = pt.y - startY;
    if (Math.hypot(dx, dy) > 4) dragged = true;
    cam.tx = startTx + dx;
    cam.ty = startTy + dy;
    applyTransform();
  });

  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    svg.classList.remove('grabbing');
    try { svg.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  const zoomAt = (factor: number, sx: number, sy: number) => {
    const next = Math.max(0.35, Math.min(2.4, cam.scale * factor));
    const ratio = next / cam.scale;
    cam.tx = sx - (sx - cam.tx) * ratio;
    cam.ty = sy - (sy - cam.ty) * ratio;
    cam.scale = next;
    applyTransform();
  };

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const pt = svgPoint(e.clientX, e.clientY);
    const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
    zoomAt(factor, pt.x, pt.y);
  }, { passive: false });

  wrap.append(svg);

  // Corner zoom/fit controls
  wrap.append(
    h(
      'div',
      { class: 'cb-board-tools' },
      h('button', { class: 'small', title: caseboard.zoomIn, onclick: () => zoomAt(1.22, VW / 2, VH / 2) }, '+'),
      h('button', { class: 'small', title: caseboard.zoomOut, onclick: () => zoomAt(1 / 1.22, VW / 2, VH / 2) }, '−'),
      h('button', { class: 'small', title: caseboard.fitTip, onclick: () => { fitCamera(); applyTransform(); } }, caseboard.fit),
    ),
  );

  wrap.append(
    h(
      'div',
      { class: 'holo-legend small' },
      h('span', { class: 'leg leg-conf' }, caseboard.confirmedTie),
      h('span', { class: 'leg leg-susp' }, caseboard.suspectedTie),
      h('span', { class: 'leg leg-cont' }, caseboard.hiredRogueTie),
      h('span', { class: 'leg leg-lead' }, caseboard.leadKey),
    ),
  );

  return wrap;
}

// ------------------------------------------------------------------ villain rows & dossiers (merged Underworld)

function villainStatus(c: Campaign, v: Villain, busy: Set<string>): HTMLElement | null {
  if (inCustody(v)) return h('span', { class: 'cond jail' }, caseboard.inCustody(v.jailedUntil!));
  if (laidUp(v.hero, c.day)) return h('span', { class: 'cond out' }, caseboard.laidUp(v.hero.outUntil!));
  if (busy.has(v.hero.id)) return h('span', { class: 'cond job' }, caseboard.onAJob);
  if (v.hero.health !== undefined) return h('span', { class: 'cond hurt' }, caseboard.hurt(Math.round(v.hero.health * 100)));
  return null;
}

function villainRow(c: Campaign, v: Villain, busy: Set<string>): HTMLElement {
  const known = v.hero.powers.filter((p) => v.known.includes(p.id));
  return h(
    'div',
    { class: `vrow${inCustody(v) ? ' jailed' : ''}` },
    h('span', { class: 'tierchip bad' }, String(heroTier(v.hero))),
    h('b', null, isLeader(c, v) ? `♛ ${v.hero.name}` : v.hero.name),
    h(
      'span',
      { class: 'chips' },
      known.map((p) => powerChip(p)),
      known.length < v.hero.powers.length
        ? h('span', { class: 'muted small' }, caseboard.unseenPowers(known.length > 0))
        : null,
    ),
    h(
      'span',
      { class: 'vnotes' },
      villainStatus(c, v, busy),
      v.beaten ? h('span', { class: 'muted small' }, caseboard.putAway(v.beaten)) : null,
      v.notoriety ? h('span', { class: 'muted small' }, caseboard.notoriety(v.notoriety)) : null,
    ),
  );
}

function investigatorSelect(
  c: Campaign,
  opts: {
    placeholder: string;
    selectedId?: string;
    workRequired: number;
    workDone?: number;
    onPick(heroId: string): void;
  },
): HTMLSelectElement {
  const sorted = [...c.roster].sort((a, b) => heroThinkerRating(b) - heroThinkerRating(a));
  // The tutorial has you put your Thinker on the case, and nobody else.
  const counselled = c.tutorial?.step === 'investigate' ? hiredThinker(c)?.id : undefined;
  const dummyLead: Lead = {
    id: '_', title: '', detail: '', createdDay: c.day, expiresDay: c.day,
    workRequired: opts.workRequired, workDone: opts.workDone ?? 0, kind: 'wing-clue',
  };
  return h(
    'select',
    {
      class: 'cb-assign',
      'data-tut': 'investigate',
      onclick: (e: Event) => e.stopPropagation(),
      onmousedown: (e: Event) => e.stopPropagation(),
      onchange: (e: Event) => opts.onPick((e.target as HTMLSelectElement).value),
    },
    h('option', { value: '', selected: !opts.selectedId }, opts.placeholder),
    sorted.map((hero: Hero) => {
      const laid = (hero.outUntil ?? 0) > c.day;
      const busyElsewhere = isInvestigating(c, hero.id) && opts.selectedId !== hero.id;
      const tr = heroThinkerRating(hero);
      const days = leadDaysRemaining(dummyLead, hero);
      const tag = caseboard.thinker(tr);
      const note = laid ? caseboard.laidUpShort : busyElsewhere ? caseboard.otherLead : caseboard.days(days);
      return h(
        'option',
        { value: hero.id, selected: opts.selectedId === hero.id, disabled: laid || (!!counselled && hero.id !== counselled) },
        caseboard.investigator(hero.name, tag, note),
      );
    }),
  );
}

function wingStatusBadge(c: Campaign, fid: string): HTMLElement | null {
  const w = wingForFaction(c, fid);
  if (w && w.status !== 'hidden') {
    if (w.status === 'suspected') return null;
    return h('span', { class: 'cond work' }, w.flavour);
  }
  return null;
}

/** A gang's colour swatch, its name and how its wing stands, to head its row or its dossier. */
const gangTitle = (c: Campaign, f: Faction): (HTMLElement | null)[] =>
  [h('span', { class: 'swatch' }), h('b', { class: 'gang-name' }, f.name), wingStatusBadge(c, f.id)];

/** Where a gang is based, how long it's been going, how notorious it is and how many goons it has. */
const gangFacts = (c: Campaign, f: Faction): string => caseboard.gangFacts(placeName(f.x, f.y, c.worldSeed), f.founded, f.notoriety, f.goons);

function renderFactionDossier(
  c: Campaign,
  f: Faction,
  hooks: {
    onFlyTurf(): void;
    onSelectMission(sid: string): void;
    onInvestigate(heroId: string): void;
    onLeadChanged(): void;
    onBackToLeads(): void;
  },
): HTMLElement {
  const busy = onJob(c);
  const rank = (v: Villain) => (inCustody(v) ? 0 : 100) + (isLeader(c, v) ? 50 : 0) + heroTier(v.hero);
  const members = factionMembers(c, f).sort((a, b) => rank(b) - rank(a));
  const wing = wingForFaction(c, f.id);
  const activeLead = c.arc?.leads.find((l) => !l.resolved && l.sourceFactionId === f.id);

  const wrap = h('div', { class: 'cb-dossier', style: { '--c': ELEMENT_INFO[f.element].color } });
  wrap.append(
    h(
      'div',
      { class: 'gang-head' },
      gangTitle(c, f),
      h('button', { class: 'ghost small', style: { marginLeft: 'auto' }, onclick: hooks.onFlyTurf }, caseboard.turf),
      wing?.strongholdId
        ? h('button', { class: 'primary small', onclick: () => hooks.onSelectMission(wing.strongholdId!) }, caseboard.stronghold)
        : null,
      h('button', { class: 'ghost small', onclick: hooks.onBackToLeads }, caseboard.allLeads),
    ),
    h('div', { class: 'muted small', style: { marginBottom: '8px' } }, gangFacts(c, f)),
  );

  // Direct investigation control
  if (c.arc?.phase === 'active') {
    if (activeLead) {
      const assigned = activeLead.assignedHeroId ? c.roster.find((r) => r.id === activeLead.assignedHeroId) : undefined;
      const pct = Math.min(100, Math.round((activeLead.workDone / activeLead.workRequired) * 100));
      wrap.append(
        h(
          'div',
          { class: 'dossier-inv' },
          h(
            'div',
            { class: 'lead-head' },
            h('span', { class: 'small' }, h('b', null, caseboard.activeLead), activeLead.title),
            assigned
              ? h('span', { class: 'cond work' }, caseboard.daysLeft(assigned.name, leadDaysRemaining(activeLead, assigned)))
              : h('span', { class: 'cond hurt' }, coldText(Math.max(0, activeLead.expiresDay - c.day))),
          ),
          h(
            'div',
            { class: 'lead-foot' },
            h('div', { class: 'lead-bar' }, h('span', { style: { width: `${pct}%` } })),
            investigatorSelect(c, {
              placeholder: caseboard.unassigned,
              selectedId: activeLead.assignedHeroId,
              workRequired: activeLead.workRequired,
              workDone: activeLead.workDone,
              onPick: (val) => {
                assignLead(c, activeLead.id, val || undefined);
                if (val) {
                  const who = c.roster.find((x) => x.id === val);
                  if (who) toast(caseboard.assignedToLead(who.name, activeLead.title), 'info');
                }
                hooks.onLeadChanged();
              },
            }),
          ),
        ),
      );
    } else if (!wing || wing.status !== 'broken') {
      wrap.append(
        h(
          'div',
          { class: 'dossier-inv' },
          h('div', { class: 'small' }, h('b', null, caseboard.investigateGang(f.name)), h('span', { class: 'muted' }, caseboard.investigateHow)),
          h(
            'div',
            { class: 'lead-foot' },
            investigatorSelect(c, {
              placeholder: caseboard.surveillance,
              workRequired: 7,
              onPick: (val) => {
                if (val) hooks.onInvestigate(val);
              },
            }),
          ),
        ),
      );
    }
  }

  // Known members & powers
  wrap.append(
    h('div', { class: 'list-head', style: { marginTop: '10px' } }, caseboard.members(members.length)),
    ...(members.length ? members.map((v) => villainRow(c, v, busy)) : [h('div', { class: 'muted small' }, caseboard.noMembers)]),
  );

  return wrap;
}

function renderCoreDossier(
  c: Campaign,
  hooks: {
    onSelectMission(sid: string): void;
    onSelectFaction(fid: string): void;
    onBackToLeads(): void;
  },
): HTMLElement {
  const org = c.arc!.org;
  const busy = onJob(c);
  const mastermind = villainById(c, org.mastermindId);
  const inner = org.innerCircleIds.map((id) => villainById(c, id)).filter((v): v is Villain => !!v);
  const wrap = h('div', { class: 'cb-dossier' });
  wrap.append(
    h(
      'div',
      { class: 'gang-head' },
      h('b', { class: 'gang-name' }, org.orgNameKnown ? org.name : caseboard.unknownPatron),
      org.hqSightingId
        ? h('button', { class: 'primary small', style: { marginLeft: 'auto' }, onclick: () => hooks.onSelectMission(org.hqSightingId!) }, caseboard.locate)
        : null,
      h('button', { class: 'ghost small', style: org.hqSightingId ? undefined : { marginLeft: 'auto' }, onclick: hooks.onBackToLeads }, caseboard.allLeads),
    ),
  );

  if (org.knownTraits.length) {
    wrap.append(
      h('div', { class: 'list-head' }, caseboard.methods),
      ...org.knownTraits.map((tid) => {
        const t = ORG_TRAITS[tid];
        return h('div', { class: 'small', style: { marginBottom: '4px' } }, h('b', null, caseboard.trait(t.name)), h('span', { class: 'muted' }, t.desc));
      }),
    );
  }

  if (org.mastermindKnown && mastermind) {
    wrap.append(
      h('div', { class: 'list-head' }, caseboard.leadership),
      villainRow(c, mastermind, busy),
      ...inner.map((v) => villainRow(c, v, busy)),
    );
  } else {
    wrap.append(h('div', { class: 'muted small', style: { marginTop: '6px' } }, caseboard.insulated));
  }

  const visibleWings = org.wings.filter((w) => w.status !== 'hidden');
  if (visibleWings.length) {
    wrap.append(
      h('div', { class: 'list-head' }, caseboard.tiedCrews),
      h(
        'div',
        { class: 'chips' },
        visibleWings.map((w) => {
          const f = factionById(c, w.factionId);
          return h(
            'button',
            { class: 'ghost small', onclick: () => hooks.onSelectFaction(w.factionId) },
            caseboard.tiedCrew(f?.name, w.status !== 'suspected'),
          );
        }),
      ),
    );
  }
  return wrap;
}

function renderContractorDossier(c: Campaign, v: Villain, onBack: () => void): HTMLElement {
  const busy = onJob(c);
  return h(
    'div',
    { class: 'cb-dossier' },
    h(
      'div',
      { class: 'gang-head' },
      h('b', { class: 'gang-name' }, v.hero.name),
      h('span', { class: 'cond hurt' }, caseboard.hiredRogue),
      h('button', { class: 'ghost small', style: { marginLeft: 'auto' }, onclick: onBack }, caseboard.allLeads),
    ),
    h('div', { class: 'muted small', style: { marginBottom: '6px' } }, caseboard.contractor),
    villainRow(c, v, busy),
  );
}

function renderUnderworldDirectory(
  c: Campaign,
  hooks: {
    onFlyTurf(f: Faction): void;
    onInvestigate(factionId: string, heroId: string): void;
  },
): HTMLElement {
  const busy = onJob(c);
  const rank = (v: Villain) => (inCustody(v) ? 0 : 100) + (isLeader(c, v) ? 50 : 0) + heroTier(v.hero);
  const gangs = [...c.factions].sort((a, b) => b.notoriety - a.notoriety);
  const loners = c.villains
    .filter((v) => !v.factionId && (!isDistantVillain(c, v.hero.id) || c.arc?.org.mastermindKnown))
    .sort((a, b) => rank(b) - rank(a));

  return h(
    'div',
    { class: 'underworld' },
    h('div', { class: 'muted small' }),
    ...(gangs.length ? [] : [h('div', { class: 'hint' }, caseboard.noGangs)]),
    ...gangs.map((f) => {
      const wing = wingForFaction(c, f.id);
      const activeLead = c.arc?.leads.find((l) => !l.resolved && l.sourceFactionId === f.id);
      const canInvestigate = c.arc?.phase === 'active' && (!wing || wing.status !== 'broken');
      return h(
        'div',
        { class: 'gang', style: { '--c': ELEMENT_INFO[f.element].color } },
        h(
          'div',
          { class: 'gang-head' },
          gangTitle(c, f),
          h('span', { class: 'muted small' }, gangFacts(c, f)),
          canInvestigate
            ? investigatorSelect(c, {
                placeholder: activeLead ? caseboard.reassign : caseboard.investigate,
                selectedId: activeLead?.assignedHeroId,
                workRequired: activeLead?.workRequired ?? 7,
                workDone: activeLead?.workDone ?? 0,
                onPick: (val) => {
                  if (val) hooks.onInvestigate(f.id, val);
                },
              })
            : null,
          h('button', { class: 'ghost small', onclick: () => hooks.onFlyTurf(f) }, caseboard.turf),
        ),
        factionMembers(c, f).sort((a, b) => rank(b) - rank(a)).map((v) => villainRow(c, v, busy)),
      );
    }),
    ...(loners.length
      ? [h('div', { class: 'gang loners' }, h('div', { class: 'gang-head' }, h('b', { class: 'gang-name' }, caseboard.workingAlone)), loners.map((v) => villainRow(c, v, busy)))]
      : []),
  );
}

// ------------------------------------------------------------------ leads, log, archive

function renderLeadsPanel(
  c: Campaign,
  openLeads: Lead[],
  selectedLeadId: string | null,
  onSelect: (id: string) => void,
  onChanged: () => void,
): HTMLElement {
  const wrap = h('div', { class: 'cb-leads' });
  wrap.append(
    h('div', { class: 'panel-title' }, caseboard.activeLeads(openLeads.length)),
    h('div', { class: 'muted small' }, caseboard.leadsHelp),
  );
  if (!openLeads.length) {
    wrap.append(h('div', { class: 'hint' }, caseboard.noLeads));
    return wrap;
  }

  for (const lead of openLeads) {
    const assigned = lead.assignedHeroId ? c.roster.find((r) => r.id === lead.assignedHeroId) : undefined;
    const pct = Math.min(100, Math.round((lead.workDone / lead.workRequired) * 100));
    const daysCold = Math.max(0, lead.expiresDay - c.day);
    const isSel = lead.id === selectedLeadId;

    const select = investigatorSelect(c, {
      placeholder: caseboard.unassigned,
      selectedId: lead.assignedHeroId,
      workRequired: lead.workRequired,
      workDone: lead.workDone,
      onPick: (val) => {
        assignLead(c, lead.id, val || undefined);
        if (val) {
          const who = c.roster.find((x) => x.id === val);
          if (who) toast(caseboard.assignedToLead(who.name, lead.title), 'info');
        }
        onChanged();
      },
    });

    wrap.append(
      h(
        'div',
        {
          class: `lead-card${isSel ? ' sel' : ''}${assigned ? ' active' : ''}`,
          onclick: (e: Event) => {
            if ((e.target as HTMLElement).closest('select, button, option')) return;
            if (!isSel) onSelect(lead.id);
          },
        },
        h(
          'div',
          { class: 'lead-head' },
          h('b', null, lead.title),
          assigned
            ? h('span', { class: 'cond work' }, caseboard.daysLeft(assigned.name, leadDaysRemaining(lead, assigned)))
            : h('span', { class: `cond ${daysCold <= 2 ? 'out' : 'hurt'}` }, coldText(daysCold)),
        ),
        h('div', { class: 'muted small' }, lead.detail),
        h(
          'div',
          { class: 'lead-foot' },
          h('div', { class: 'lead-bar' }, h('span', { style: { width: `${pct}%` } })),
          select,
        ),
      ),
    );
  }
  return wrap;
}

function renderNotes(notes: { day: number; text: string; tone: 'good' | 'warn' | 'info' }[]): HTMLElement {
  const wrap = h('div', { class: 'cb-log' }, h('div', { class: 'panel-title' }, caseboard.log));
  if (!notes.length) {
    wrap.append(h('div', { class: 'muted small' }, caseboard.noEntries));
    return wrap;
  }
  for (const n of notes.slice(-10).reverse()) {
    wrap.append(
      h(
        'div',
        { class: `news-row tone-${n.tone === 'warn' ? 'bad' : n.tone}` },
        h('span', { class: 'news-day' }, caseboard.day(n.day)),
        h('span', null, n.text),
      ),
    );
  }
  return wrap;
}

function renderArchive(archive: ArchivedArc[]): HTMLElement {
  const wrap = h('div', { class: 'cb-archive' });
  for (const a of [...archive].reverse()) {
    wrap.append(
      h(
        'div',
        { class: 'archive-card' },
        h(
          'div',
          { class: 'archive-head' },
          h('b', null, a.orgName),
          h('span', { class: 'muted small' }, caseboard.mastermindDays(a.mastermindName, a.startedDay, a.endedDay)),
        ),
        a.shiftNote ? h('div', { class: 'muted small' }, a.shiftNote) : null,
        h(
          'div',
          { class: 'chips' },
          a.traits.map((tid) => h('span', { class: 'cb-trait-chip' }, ORG_TRAITS[tid].name)),
        ),
        h(
          'div',
          { class: 'muted small', style: { marginTop: '6px' } },
          caseboard.crews,
          caseboard.crewList(a.wings),
        ),
      ),
    );
  }
  return wrap;
}

/** Shown once when the player topples the top-tier conspiracy. */
export function showEndgameVictory(c: Campaign, onContinue: () => void): void {
  const arc = c.arc;
  if (!arc) return;
  arc.endgamePending = false;
  const body = h(
    'div',
    { class: 'result endgame' },
    h('h2', { class: 'good' }, caseboard.victoryTitle),
    h('p', null, caseboard.victory(c.day, c.victories, arc.archive[arc.archive.length - 1]?.orgName)),
    arc.archive.length ? renderArchive(arc.archive) : null,
    h('p', { class: 'muted', style: { marginTop: '12px' } }, caseboard.victoryMore),
    h('div', { class: 'card-foot center' }, h('button', { class: 'primary', onclick: () => { dlg.close(); onContinue(); } }, caseboard.keepPatrolling)),
  );
  const dlg = modal(body, { wide: true, dismissable: false });
}
