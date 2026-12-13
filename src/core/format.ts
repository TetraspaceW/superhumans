// How distances and big numbers read: "250 m", "1.5 km", "12k". Apart from scale.ts so that the tile workers, which
// use scale.ts but never show text, don't load the string catalogue.

import { strings } from '../i18n';

export function formatMeters(m: number): string {
  const { units } = strings;
  const a = Math.abs(m);
  if (a >= 10_000) return units.km(Math.round(m / 1000));
  if (a >= 1_000) return units.km((m / 1000).toFixed(1).replace(/\.0$/, ''));
  if (a >= 10) return units.m(Math.round(m));
  if (a >= 1) return units.m(m.toFixed(1).replace(/\.0$/, ''));
  return units.cm(Math.round(m * 100));
}

export function formatNum(n: number): string {
  const { units } = strings;
  const a = Math.abs(n);
  if (a >= 1e9) return units.billions((n / 1e9).toFixed(a >= 1e10 ? 0 : 1));
  if (a >= 1e6) return units.millions((n / 1e6).toFixed(a >= 1e7 ? 0 : 1));
  if (a >= 1e4) return units.thousands(Math.round(n / 1e3));
  if (a >= 1e3) return units.thousands((n / 1e3).toFixed(1));
  return `${Math.round(n)}`;
}
