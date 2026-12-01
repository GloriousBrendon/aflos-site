// Pure helpers for the quote form, kept free of Workers APIs so `node --test` can check them.

// Mail services can read {{ }} and {% %} in an email as template code. Put a space between the
// two characters of each pair, repeating until none are left ("{{{" would otherwise
// leave a fresh "{{" behind after one pass).
const PAIR = /\{\{|\}\}|\{%|%\}/;
const PAIRS = new RegExp(PAIR.source, 'g');
export function untemplate(s) {
  s = String(s);
  while (PAIR.test(s)) s = s.replace(PAIRS, m => `${m[0]} ${m[1]}`);
  return s;
}

// The form sends t = milliseconds since the page loaded. Anything that isn't a finite
// number of at least 3000 (missing, a string, NaN, Infinity, too small) counts as a bot.
export const tooFast = t => !(typeof t === 'number' && Number.isFinite(t) && t >= 3000);
