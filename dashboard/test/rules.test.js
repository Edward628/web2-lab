import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ruleParts,
  addRule,
  removeRule,
  moveRule,
  parseRuleForm,
  serveOptions,
  parseRollout,
  confirmCopy,
  successCopy,
  writeErrorCopy,
  undoOf,
  fallthroughText,
  rolloutRestParts,
  allocationParts,
  addHint,
  offNoticeParts,
  notFoundTitleParts,
  footerText,
  MAX_RULES,
} from '../src/rules.js';

// The copy and the rule list of DS-web2-flag-detail (approved 2026-12-03), as pure
// functions. Copy is a list of parts: a string is text, {code} goes into <code>, {op} is
// the operator (muted). `text` flattens it with backticks around code, like the mock.
const text = (parts) =>
  (Array.isArray(parts) ? parts : [parts]).map((p) => (typeof p === 'string' ? p : p.op ?? `\`${p.code}\``)).join('');

const KEY = 'new-checkout';
const bool = { key: KEY, type: 'boolean', enabled: true, default: false, variants: [{ value: true, from: 0, to: 30 }], rollout: 30 };
const multi = {
  key: 'reserve-button-color',
  type: 'multivariate',
  enabled: true,
  default: 'blue',
  variants: [{ value: 'blue', from: 0, to: 50 }, { value: 'green', from: 50, to: 100 }],
  rollout: null,
};
const email = { attribute: 'email', operator: 'endsWith', value: '@firma.ro', serve: true };
const country = { attribute: 'country', operator: 'in', values: ['RO', 'MD'], serve: false };
const plan = { attribute: 'plan', operator: 'equals', value: 'premium', serve: true };

test('a rule reads as a sentence: attribute, operator, value(s), served value', () => {
  assert.equal(text(ruleParts(email)), '`email` se termină cu `"@firma.ro"` → servește `true`');
  assert.equal(text(ruleParts(country)), '`country` este în listă `"RO"`, `"MD"` → servește `false`');
  assert.equal(text(ruleParts(plan)), '`plan` este egal cu `"premium"` → servește `true`');
  assert.equal(text(ruleParts({ ...plan, serve: 'green' })), '`plan` este egal cu `"premium"` → servește `"green"`');
});

test('add puts the rule at the end (D-023); remove and move return new lists', () => {
  const rules = [email, country];
  assert.deepEqual(addRule(rules, plan), [email, country, plan]);
  assert.deepEqual(removeRule(rules, 0), [country]);
  assert.deepEqual(removeRule([plan], 0), []);
  assert.deepEqual(moveRule([email, country, plan], 2, -1), [email, plan, country]);
  assert.deepEqual(moveRule([email, country, plan], 0, 1), [country, email, plan]);
  assert.deepEqual(rules, [email, country], 'the list given is not changed');
});

test('move past either end is refused (the arrows are disabled there)', () => {
  assert.equal(moveRule([email, country], 0, -1), null);
  assert.equal(moveRule([email, country], 1, 1), null);
  assert.equal(moveRule([email], 0, 1), null);
});

test('the form: equals and endsWith take one value, in takes one value per line; text kept as typed', () => {
  assert.deepEqual(parseRuleForm({ attribute: 'email', operator: 'endsWith', value: '@Firma.ro ', values: '', serve: true }, 0), {
    ok: true,
    rule: { attribute: 'email', operator: 'endsWith', value: '@Firma.ro ', serve: true },
  });
  assert.deepEqual(parseRuleForm({ attribute: 'plan', operator: 'equals', value: '', values: '', serve: false }, 3), {
    ok: true,
    rule: { attribute: 'plan', operator: 'equals', value: '', serve: false },
  });
  assert.deepEqual(parseRuleForm({ attribute: 'country', operator: 'in', value: '', values: 'RO\r\nMD\n\nHU\n', serve: 'green' }, 0), {
    ok: true,
    rule: { attribute: 'country', operator: 'in', values: ['RO', 'MD', 'HU'], serve: 'green' },
  });
});

test('the form errors (mock: Formular cu erori), checked before any request', () => {
  assert.deepEqual(parseRuleForm({ attribute: '', operator: 'endsWith', value: '', values: '', serve: true }, 0), {
    ok: false,
    errors: {
      attribute: 'Scrie numele atributului.',
      value: 'Scrie sfârșitul căutat; o valoare goală s-ar potrivi cu orice text.',
    },
  });
  assert.deepEqual(parseRuleForm({ attribute: 'country', operator: 'in', value: '', values: '\n\n', serve: true }, 0).errors, {
    values: 'Scrie cel puțin o valoare, una pe rând.',
  });
  const long = 'x'.repeat(257);
  assert.deepEqual(parseRuleForm({ attribute: long, operator: 'equals', value: long, values: '', serve: true }, 0).errors, {
    attribute: 'Cel mult 256 de caractere.',
    value: 'Cel mult 256 de caractere.',
  });
  assert.deepEqual(parseRuleForm({ attribute: 'a', operator: 'in', value: '', values: `ok\n${long}`, serve: true }, 0).errors, {
    values: 'Fiecare valoare are cel mult 256 de caractere.',
  });
  const many = Array.from({ length: 101 }, (_, i) => `v${i}`).join('\n');
  assert.deepEqual(parseRuleForm({ attribute: 'a', operator: 'in', value: '', values: many, serve: true }, 0).errors, {
    values: 'Cel mult 100 de valori.',
  });
  assert.equal(parseRuleForm({ attribute: 'a', operator: 'in', value: '', values: many.split('\n').slice(0, 100).join('\n'), serve: true }, 0).ok, true);
  assert.deepEqual(parseRuleForm({ attribute: 'a\u0000', operator: 'equals', value: 'b\u0000', values: '', serve: true }, 0).errors, {
    attribute: 'Fără caracterul NUL.',
    value: 'Fără caracterul NUL.',
  });
});

test('at most 20 rules: the form says so', () => {
  assert.equal(MAX_RULES, 20);
  assert.equal(parseRuleForm({ attribute: 'a', operator: 'equals', value: 'b', values: '', serve: true }, 19).ok, true);
  assert.deepEqual(parseRuleForm({ attribute: 'a', operator: 'equals', value: 'b', values: '', serve: true }, 20).errors, {
    form: 'Un flag are cel mult 20 de reguli. Șterge una ca să adaugi alta.',
  });
});

test('served values: true and false on a boolean flag; the default first, then the variants, on a multivariate one', () => {
  assert.deepEqual(serveOptions(bool), [{ value: true, label: 'true' }, { value: false, label: 'false' }]);
  assert.deepEqual(serveOptions(multi), [{ value: 'blue', label: '"blue" (implicită)' }, { value: 'green', label: '"green"' }]);
});

test('rollout input: a whole number 0–100, else null', () => {
  for (const [input, value] of [['0', 0], ['30', 30], ['100', 100], [' 50 ', 50]]) assert.equal(parseRollout(input), value, input);
  for (const input of ['', '-1', '101', '12.5', 'abc', '1e2', '0x10']) assert.equal(parseRollout(input), null, input);
});

test('confirm in prod (every change): remove, add, move, rollout, undo', () => {
  const rules = [email, country, plan];
  const remove = confirmCopy({ kind: 'remove', index: 2, rule: plan, rules: removeRule(rules, 2) }, bool, 'prod');
  assert.equal(text(remove.title), 'Ștergi regula 3 în prod?');
  assert.equal(
    text(remove.body),
    'Utilizatorii cu `plan` egal cu `"premium"` nu mai primesc `true` din această regulă; trec la regulile următoare și la rollout. Schimbarea apare în jurnalul de audit și poate fi anulată.',
  );
  assert.equal(remove.action, 'Șterge regula');
  assert.equal(remove.danger, true);

  const removeIn = confirmCopy({ kind: 'remove', index: 0, rule: { ...country, serve: 'green' }, rules: [] }, multi, 'prod');
  assert.equal(
    text(removeIn.body),
    'Utilizatorii cu `country` în lista `"RO"`, `"MD"` nu mai primesc `"green"` din această regulă; trec la regulile următoare și la alocarea pe variante. Schimbarea apare în jurnalul de audit și poate fi anulată.',
  );
  const removeEnds = confirmCopy({ kind: 'remove', index: 0, rule: email, rules: [] }, bool, 'prod');
  assert.match(text(removeEnds.body), /^Utilizatorii cu `email` terminat în `"@firma.ro"` nu mai primesc `true`/);

  const add = confirmCopy({ kind: 'add', rule: plan, rules: addRule([email], plan) }, bool, 'prod');
  assert.equal(text(add.title), 'Adaugi regula 2 în prod?');
  assert.equal(
    text(add.body),
    '`plan` este egal cu `"premium"` → servește `true`. Se verifică după celelalte reguli. Schimbarea apare în jurnalul de audit și poate fi anulată.',
  );
  assert.equal(add.action, 'Adaugă regula');
  assert.equal(add.danger, false);

  const move = confirmCopy({ kind: 'move', index: 2, to: 1, rules: moveRule(rules, 2, -1) }, bool, 'prod');
  assert.equal(text(move.title), 'Muți regula 3 mai sus în prod?');
  assert.equal(text(move.body), 'Devine regula 2; prima regulă potrivită decide valoarea. Schimbarea apare în jurnalul de audit și poate fi anulată.');
  assert.equal(move.action, 'Mută regula');
  assert.equal(text(confirmCopy({ kind: 'move', index: 0, to: 1, rules }, bool, 'prod').title), 'Muți regula 1 mai jos în prod?');

  const up = confirmCopy({ kind: 'rollout', from: 30, to: 50 }, bool, 'prod');
  assert.equal(text(up.title), 'Schimbi rollout-ul din 30% în 50% în prod?');
  assert.equal(
    text(up.body),
    'Utilizatorii care nu se potrivesc cu nicio regulă: 50% primesc `true`. Cei deja incluși rămân incluși. Schimbarea apare în jurnalul de audit și poate fi anulată.',
  );
  assert.equal(up.action, 'Salvează rollout-ul');
  assert.equal(up.danger, false);
  const down = confirmCopy({ kind: 'rollout', from: 50, to: 10 }, bool, 'prod');
  assert.equal(
    text(down.body),
    'Utilizatorii care nu se potrivesc cu nicio regulă: 10% primesc `true`. O parte din cei incluși acum ies din rollout. Schimbarea apare în jurnalul de audit și poate fi anulată.',
  );
  assert.equal(text(confirmCopy({ kind: 'rollout', from: null, to: 10 }, bool, 'prod').title), 'Schimbi rollout-ul în 10% în prod?');

  const undo = confirmCopy({ kind: 'undo', rules: [email] }, bool, 'prod');
  assert.equal(text(undo.title), 'Anulezi ultima schimbare în prod?');
  assert.equal(text(undo.body), 'Regulile revin la cele de dinainte (1 regulă). Schimbarea apare în jurnalul de audit.');
  assert.equal(undo.action, 'Anulează schimbarea');
});

test('success notice: what changed, the rule count or rollout, and the version', () => {
  const tail = 'Aplicațiile conectate o primesc în câteva secunde; celelalte, la următoarea încărcare.';
  for (const [kind, title, rules] of [
    ['remove', 'Regulă ștearsă.', [email, country]],
    ['add', 'Regulă adăugată.', [email]],
    ['move', 'Regulă mutată.', Array(20).fill(email)],
    ['undo', 'Schimbare anulată.', []],
  ]) {
    const copy = successCopy({ kind, rules }, bool, 'prod', 48);
    assert.equal(copy.title, title, kind);
    const count = { 0: '0 reguli', 1: '1 regulă', 2: '2 reguli', 20: '20 de reguli' }[rules.length];
    assert.equal(text(copy.body), `\`new-checkout\` are ${count} în prod, în configurația v48. ${tail}`, kind);
  }
  const rollout = successCopy({ kind: 'rollout', from: 30, to: 50 }, bool, 'dev', 9);
  assert.equal(rollout.title, 'Rollout salvat.');
  assert.equal(text(rollout.body), `\`new-checkout\` are rollout 50% în dev, în configurația v9. ${tail}`);
});

test('write error: nothing changed, try again', () => {
  const rules = [email, country, plan];
  for (const [change, title] of [
    [{ kind: 'remove', index: 2, rule: plan, rules }, 'Nu am putut șterge regula 3.'],
    [{ kind: 'add', rule: plan, rules }, 'Nu am putut adăuga regula.'],
    [{ kind: 'move', index: 1, to: 0, rules }, 'Nu am putut muta regula 2.'],
    [{ kind: 'undo', rules }, 'Nu am putut anula schimbarea.'],
  ]) {
    const copy = writeErrorCopy(change, bool, 'prod');
    assert.equal(text(copy.title), title);
    assert.equal(copy.body, 'Serverul nu a răspuns, deci regulile au rămas neschimbate în prod. Încearcă din nou.');
  }
  const rollout = writeErrorCopy({ kind: 'rollout', from: 30, to: 50 }, bool, 'prod');
  assert.equal(text(rollout.title), 'Nu am putut salva rollout-ul.');
  assert.equal(rollout.body, 'Serverul nu a răspuns, deci rollout-ul a rămas 30% în prod. Încearcă din nou.');
});

test('undo is the reverse change: the rule list before, or the rollout before', () => {
  assert.deepEqual(undoOf({ kind: 'remove', index: 0, rule: email, rules: [] }, [email]), { kind: 'undo', rules: [email] });
  assert.deepEqual(undoOf({ kind: 'add', rule: plan, rules: [plan] }, []), { kind: 'undo', rules: [] });
  assert.deepEqual(undoOf({ kind: 'rollout', from: 30, to: 50 }), { kind: 'rollout', from: 50, to: 30 });
  assert.equal(undoOf({ kind: 'rollout', from: null, to: 50 }), null, 'custom ranges cannot be restored from here');
});

test('the rest of the screen: fallthrough, rollout rest, allocation, add hint, off notice, not found, footer', () => {
  assert.equal(fallthroughText(bool), 'Ceilalți utilizatori: rollout-ul de mai jos.');
  assert.equal(
    fallthroughText(multi),
    'Ceilalți utilizatori: alocarea pe variante de mai jos. Cei serviți de o regulă nu intră în rezultatele experimentului.',
  );
  assert.equal(text(rolloutRestParts(bool, 30)), 'Restul (70%) primesc valoarea implicită, `false`.');
  assert.equal(text(rolloutRestParts(bool, 100)), 'Restul (0%) primesc valoarea implicită, `false`.');
  assert.deepEqual(allocationParts(multi).map(text), ['`"blue"` 0–50', '`"green"` 50–100']);
  assert.equal(addHint(3), 'Se adaugă la final, ca regula 4. O poți muta după aceea.');
  assert.equal(addHint(0), 'Se adaugă la final, ca regula 1. O poți muta după aceea.');
  assert.equal(
    text(offNoticeParts(bool, 'prod')),
    'Toți utilizatorii primesc valoarea implicită (`false`). Regulile și rollout-ul de mai jos se aplică după ce îl pornești din lista flag-urilor.',
  );
  assert.equal(text(notFoundTitleParts(KEY, 'dev')), 'Flag-ul `new-checkout` nu există în dev');
  assert.equal(footerText('prod', 47), 'prod · configurația v47');
});
