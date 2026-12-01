import { test } from 'node:test';
import assert from 'node:assert/strict';
import { untemplate, tooFast } from '../src/form.js';

const hasTemplate = s => /\{\{|\}\}|\{%|%\}/.test(s);

test('untemplate breaks every template delimiter', () => {
  assert.equal(untemplate('Acme {{test}}'), 'Acme { {test} }');
  assert.equal(untemplate('{% if x %}y{% endif %}'), '{ % if x % }y{ % endif % }');
  for (const s of ['{{{', '}}}}', '{%}', '{%%}', '{{{{contact.EMAIL}}}}', '%}}{{%', '{'.repeat(50)]) {
    assert.ok(!hasTemplate(untemplate(s)), `left a delimiter in ${JSON.stringify(untemplate(s))}`);
  }
});

test('untemplate leaves ordinary text alone', () => {
  for (const s of ['Acme (Pty) Ltd', 'a { b } c', '100% sure', '{ %', 'line\nbreak', '']) assert.equal(untemplate(s), s);
});

test('untemplate is stable across calls', () => {
  assert.equal(untemplate('{{a}}'), untemplate('{{a}}'));
});

test('tooFast: only a finite number of at least 3000 passes', () => {
  for (const t of [3000, 3001, 5000, 1e9]) assert.equal(tooFast(t), false, String(t));
  for (const t of [undefined, null, '', '5000', 'abc', true, NaN, Infinity, -Infinity, 0, 2999, -5000, [5000], { t: 5000 }]) {
    assert.equal(tooFast(t), true, JSON.stringify(t) ?? String(t));
  }
});
