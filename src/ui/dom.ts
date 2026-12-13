import { strings } from '../i18n';

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> | null;

/** Minimal hyperscript: h('div', { class: 'x', onclick: fn }, 'text', child). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'style' && typeof v === 'object') {
        for (const [prop, val] of Object.entries(v as Record<string, string>)) el.style.setProperty(prop.startsWith('--') ? prop : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), val);
      }
      else if (k === 'html') el.innerHTML = String(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'number' ? String(c) : c);
  }
  return el;
}

export function clear(el: HTMLElement): HTMLElement {
  el.replaceChildren();
  return el;
}

let toastHost: HTMLElement | null = null;

export function toast(text: string, kind: 'info' | 'warn' | 'good' = 'info', ms = 2600): void {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts' });
    document.body.append(toastHost);
  }
  const t = h('div', { class: `toast ${kind}` }, text);
  toastHost.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

/** A modal dialog; resolves when closed. */
export function modal(content: HTMLElement, opts: { wide?: boolean; dismissable?: boolean } = {}): { close: () => void; el: HTMLElement } {
  const box = h('div', { class: `modal${opts.wide ? ' wide' : ''}` }, content);
  const back = h('div', { class: 'modal-back' }, box);
  const close = () => back.remove();
  if (opts.dismissable === false) back.dataset.locked = '1';
  else {
    // There's no Esc on a phone: a close button, shown on small screens (see .modal-x).
    box.prepend(h('button', { class: 'modal-x ghost', title: strings.dialogs.close, onclick: close }, '×'));
    back.addEventListener('pointerdown', (e) => {
      if (e.target === back) close();
    });
  }
  document.body.append(back);
  return { close, el: box };
}

/** Close every dialog that can be closed. */
export function closeModals(): void {
  for (const back of document.querySelectorAll<HTMLElement>('.modal-back')) if (!back.dataset.locked) back.remove();
}

/** Ask before doing something that can't be undone. */
export function ask(title: string, text: string, yes: string, act: () => void): void {
  const dlg = modal(
    h(
      'div',
      null,
      h('h2', null, title),
      h('p', null, text),
      h('div', { class: 'card-foot' }, h('button', { class: 'primary', onclick: () => { dlg.close(); act(); } }, yes), h('button', { class: 'ghost', onclick: () => dlg.close() }, strings.dialogs.cancel)),
    ),
  );
}
