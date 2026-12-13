// The zoom bar over the map, in the city and in battle: a button for each grid level, the one in view lit up.
import { GRID_LEVELS, formatMeters } from '../core/scale';
import type { MapView } from '../render/mapview';
import { h } from './dom';

export class ZoomBar {
  readonly el: HTMLElement;
  private view: MapView;

  /** `extra` goes after the level buttons: Region in the city, Fit in battle. */
  constructor(view: MapView, ...extra: HTMLElement[]) {
    this.view = view;
    this.el = h(
      'div',
      { class: 'zoombar' },
      GRID_LEVELS.map((g) => h('button', { 'data-level': g.level, title: `${g.name} grid (key ${g.level + 1})`, onclick: () => void view.zoomToLevel(g.level) }, formatMeters(g.size))),
      ...extra,
    );
  }

  /** Light up the grid level in view. */
  update(): void {
    const lvl = this.view.gridLevel().level;
    for (const btn of this.el.querySelectorAll<HTMLButtonElement>('button[data-level]')) {
      btn.classList.toggle('active', Number(btn.dataset.level) === lvl);
    }
  }
}
