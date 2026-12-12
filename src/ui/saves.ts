import { deleteSlot, listSlots, loadSlot, saveSlot, type SlotInfo } from '../campaign/slots';
import type { Campaign } from '../campaign/state';
import { ask, clear, h, modal, toast } from './dom';

export interface SavesOpts {
  /** The game in progress, if it can be saved from here. */
  current?: Campaign;
  /** Loading would throw away a game in progress, so ask first. */
  replaces: boolean;
  /** Switch to a campaign loaded from a slot. */
  load(c: Campaign): void;
  /** Start over instead, if that's offered here. */
  newGame?(): void;
}

const when = (t: number): string => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** "Day 12 · ◆ 340 · Ironclad, Wisp and 3 more" */
function details(s: SlotInfo): string {
  const who = s.roster.length > 3 ? `${s.roster.slice(0, 2).join(', ')} and ${s.roster.length - 2} more` : s.roster.join(', ');
  return [`Day ${s.day}`, `◆ ${s.renown}`, who].filter(Boolean).join(' · ');
}

const reason = (e: unknown): string => (e instanceof Error && e.message ? e.message : String(e));

/** The saved games: load or delete one, and with a game in progress, save it in a new slot or over an old one. */
export function openSaves(opts: SavesOpts): void {
  const { current } = opts;
  const list = h('div', { class: 'slots' }, h('p', { class: 'muted' }, 'Loading…'));
  const body = h('div');
  const dlg = modal(body);
  let busy = false;

  const write = (name: string, id?: string) => {
    if (busy) return;
    busy = true;
    saveSlot(current!, name, id).then(
      (s) => {
        dlg.close();
        toast(`Saved "${s.name}".`, 'good');
      },
      (e) => {
        busy = false;
        toast(`Couldn't save the game: ${reason(e)}`, 'warn', 6000);
      },
    );
  };
  const load = (s: SlotInfo) => {
    const go = () =>
      loadSlot(s.id).then(
        (c) => {
          if (!c) return toast(`"${s.name}" can't be read.`, 'warn');
          dlg.close();
          opts.load(c);
          toast(`Loaded "${s.name}".`, 'good');
        },
        (e) => toast(`Couldn't load the game: ${reason(e)}`, 'warn', 6000),
      );
    if (opts.replaces) ask(`Load "${s.name}"?`, "It replaces the game you're playing: anything you haven't saved to a slot will be lost.", 'Load', go);
    else go();
  };
  const overwrite = (s: SlotInfo) => ask(`Save over "${s.name}"?`, `The day ${s.day} game saved there will be lost.`, 'Save', () => write(s.name, s.id));
  const remove = (s: SlotInfo) =>
    ask(`Delete "${s.name}"?`, "There's no getting it back.", 'Delete', () => {
      deleteSlot(s.id).then(draw, (e) => toast(`Couldn't delete it: ${reason(e)}`, 'warn', 6000));
    });

  const row = (s: SlotInfo) =>
    h(
      'div',
      { class: 'slot' },
      h('div', { class: 'slot-main' }, h('b', null, s.name), h('div', { class: 'muted small' }, details(s)), h('div', { class: 'muted small' }, `Saved ${when(s.savedAt)}`)),
      h(
        'div',
        { class: 'slot-acts' },
        current ? h('button', { class: 'small', onclick: () => overwrite(s) }, 'Save here') : null,
        h('button', { class: 'small primary', onclick: () => load(s) }, 'Load'),
        h('button', { class: 'small ghost', onclick: () => remove(s) }, 'Delete'),
      ),
    );
  function draw(): void {
    listSlots().then(
      (slots) => clear(list).append(...(slots.length ? slots.map(row) : [h('p', { class: 'muted' }, 'No saved games yet.')])),
      (e) => clear(list).append(h('p', { class: 'bad' }, `Couldn't read the saved games: ${reason(e)}`)),
    );
  }

  if (current) {
    const fallback = `Day ${current.day}`;
    const input = h('input', { type: 'text', value: fallback, maxlength: 80, placeholder: 'Name this save', 'aria-label': 'Name for the save' });
    const submit = () => write(input.value.trim() || fallback);
    input.addEventListener('keydown', (e) => {
      // Game shortcuts ignore what's typed here, Esc to close the dialog included.
      if (e.key === 'Enter') submit();
      else if (e.key === 'Escape') dlg.close();
    });
    body.append(h('h2', null, 'Save or load'), h('div', { class: 'slot-new' }, input, h('button', { class: 'primary', onclick: submit }, 'Save')));
    input.focus();
    input.select();
  } else {
    body.append(h('h2', null, 'Load a game'));
  }
  const { newGame } = opts;
  body.append(
    list,
    h(
      'div',
      { class: 'card-foot' },
      h('button', { onclick: () => dlg.close() }, 'Close'),
      newGame ? h('button', { class: 'ghost', style: { marginLeft: 'auto' }, onclick: () => { dlg.close(); newGame(); } }, 'New game…') : null,
    ),
  );
  draw();
}
