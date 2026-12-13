import { deleteSlot, listSlots, loadSlot, saveSlot, type SlotInfo } from '../campaign/slots';
import type { Campaign } from '../campaign/state';
import { strings } from '../i18n';
import { ask, clear, h, modal, toast } from './dom';

const { saves } = strings;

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
const details = (s: SlotInfo): string => saves.details(s.day, s.renown, s.roster);

const reason = (e: unknown): string => (e instanceof Error && e.message ? e.message : String(e));

/** The saved games: load or delete one, and with a game in progress, save it in a new slot or over an old one. */
export function openSaves(opts: SavesOpts): void {
  const { current } = opts;
  const list = h('div', { class: 'slots' }, h('p', { class: 'muted' }, saves.loading));
  const body = h('div');
  const dlg = modal(body);
  let busy = false;

  const write = (name: string, id?: string) => {
    if (busy) return;
    busy = true;
    saveSlot(current!, name, id).then(
      (s) => {
        dlg.close();
        toast(saves.saved(s.name), 'good');
      },
      (e) => {
        busy = false;
        toast(saves.cantSave(reason(e)), 'warn', 6000);
      },
    );
  };
  const load = (s: SlotInfo) => {
    const go = () =>
      loadSlot(s.id).then(
        (c) => {
          if (!c) return toast(saves.unreadable(s.name), 'warn');
          dlg.close();
          opts.load(c);
          toast(saves.loaded(s.name), 'good');
        },
        (e) => toast(saves.cantLoad(reason(e)), 'warn', 6000),
      );
    if (opts.replaces) ask(saves.loadAsk(s.name), saves.loadWarning, saves.load, go);
    else go();
  };
  const overwrite = (s: SlotInfo) => ask(saves.overwriteAsk(s.name), saves.overwriteWarning(s.day), saves.save, () => write(s.name, s.id));
  const remove = (s: SlotInfo) =>
    ask(saves.deleteAsk(s.name), saves.deleteWarning, saves.delete, () => {
      deleteSlot(s.id).then(draw, (e) => toast(saves.cantDelete(reason(e)), 'warn', 6000));
    });

  const row = (s: SlotInfo) =>
    h(
      'div',
      { class: 'slot' },
      h('div', { class: 'slot-main' }, h('b', null, s.name), h('div', { class: 'muted small' }, details(s)), h('div', { class: 'muted small' }, saves.savedAt(when(s.savedAt)))),
      h(
        'div',
        { class: 'slot-acts' },
        current ? h('button', { class: 'small', onclick: () => overwrite(s) }, saves.saveHere) : null,
        h('button', { class: 'small primary', onclick: () => load(s) }, saves.load),
        h('button', { class: 'small ghost', onclick: () => remove(s) }, saves.delete),
      ),
    );
  function draw(): void {
    listSlots().then(
      (slots) => clear(list).append(...(slots.length ? slots.map(row) : [h('p', { class: 'muted' }, saves.none)])),
      (e) => clear(list).append(h('p', { class: 'bad' }, saves.cantList(reason(e)))),
    );
  }

  if (current) {
    const fallback = saves.defaultName(current.day);
    const input = h('input', { type: 'text', value: fallback, maxlength: 80, placeholder: saves.placeholder, 'aria-label': saves.nameLabel });
    const submit = () => write(input.value.trim() || fallback);
    input.addEventListener('keydown', (e) => {
      // Game shortcuts ignore what's typed here, Esc to close the dialog included.
      if (e.key === 'Enter') submit();
      else if (e.key === 'Escape') dlg.close();
    });
    body.append(h('h2', null, saves.heading), h('div', { class: 'slot-new' }, input, h('button', { class: 'primary', onclick: submit }, saves.save)));
    input.focus();
    input.select();
  } else {
    body.append(h('h2', null, saves.loadHeading));
  }
  const { newGame } = opts;
  body.append(
    list,
    h(
      'div',
      { class: 'card-foot' },
      h('button', { onclick: () => dlg.close() }, saves.close),
      newGame ? h('button', { class: 'ghost', style: { marginLeft: 'auto' }, onclick: () => { dlg.close(); newGame(); } }, saves.newGame) : null,
    ),
  );
  draw();
}
