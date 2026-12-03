// The copy and the rule list of the flag detail screen (DS-web2-flag-detail, approved
// 2026-12-03), as pure functions so they can be tested without a browser. Copy is a list
// of parts: a string is text, { code } goes into a <code> element, { op } is the operator.
// A change is { kind: 'add' | 'remove' | 'move' | 'undo', rules, … } (the whole new list,
// D-024) or { kind: 'rollout', from, to }.
import { countRo } from './flags.js';

// The limits of C-007; the server checks them too.
export const MAX_RULES = 20;
const MAX_TEXT = 256;
const MAX_VALUES = 100;

const OPERATORS = { equals: 'este egal cu', in: 'este în listă', endsWith: 'se termină cu' };
// The same operators inside a sentence: "Utilizatorii cu `plan` egal cu `"premium"`".
const MATCHES = { equals: 'egal cu', in: 'în lista', endsWith: 'terminat în' };

const json = (value) => ({ code: JSON.stringify(value) });

function valueParts(rule) {
  if (rule.operator !== 'in') return [json(rule.value)];
  return rule.values.flatMap((v, i) => (i === 0 ? [json(v)] : [', ', json(v)]));
}

export const ruleParts = (rule) => [
  { code: rule.attribute }, ' ', { op: OPERATORS[rule.operator] ?? rule.operator }, ' ', ...valueParts(rule), ' → servește ', json(rule.serve),
];

// New lists; the list given is not changed. A new rule goes last (D-023).
export const addRule = (rules, rule) => [...rules, rule];
export const removeRule = (rules, index) => rules.filter((_, i) => i !== index);

// → the list with rule `index` moved by `delta` (-1 up, +1 down), or null past either end.
export function moveRule(rules, index, delta) {
  const to = index + delta;
  if (to < 0 || to >= rules.length) return null;
  const moved = [...rules];
  [moved[index], moved[to]] = [moved[to], moved[index]];
  return moved;
}

// One text field: '' when fine, else the error. `empty` = the error for an empty value, or null.
function textError(value, empty) {
  if (value === '' && empty !== null) return empty;
  if (value.length > MAX_TEXT) return 'Cel mult 256 de caractere.';
  if (value.includes('\u0000')) return 'Fără caracterul NUL.';
  return '';
}

// The add form → { ok: true, rule } or { ok: false, errors: { attribute?, value?, values?, form? } }.
// Text is kept as typed (case and spaces count); `in` takes one value per line, blank lines dropped.
// `count` = the rules the flag has now.
export function parseRuleForm({ attribute, operator, value, values, serve }, count) {
  if (count >= MAX_RULES) return { ok: false, errors: { form: 'Un flag are cel mult 20 de reguli. Șterge una ca să adaugi alta.' } };
  const errors = {};
  const attributeError = textError(attribute, 'Scrie numele atributului.');
  if (attributeError) errors.attribute = attributeError;
  let rule;
  if (operator === 'in') {
    const list = values.split(/\r?\n/).filter((line) => line !== '');
    if (list.length === 0) errors.values = 'Scrie cel puțin o valoare, una pe rând.';
    else if (list.length > MAX_VALUES) errors.values = 'Cel mult 100 de valori.';
    else if (list.some((v) => v.length > MAX_TEXT)) errors.values = 'Fiecare valoare are cel mult 256 de caractere.';
    else if (list.some((v) => v.includes('\u0000'))) errors.values = 'Fără caracterul NUL.';
    rule = { attribute, operator, values: list, serve };
  } else {
    // "" would match every string with endsWith (C-001); equals may compare with "".
    const valueError = textError(value, operator === 'endsWith' ? 'Scrie sfârșitul căutat; o valoare goală s-ar potrivi cu orice text.' : null);
    if (valueError) errors.value = valueError;
    rule = { attribute, operator, value, serve };
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, rule };
}

// The values a rule may serve (C-007): true / false, or the default first, then the other variants.
export function serveOptions(flag) {
  if (flag.type === 'boolean') return [{ value: true, label: 'true' }, { value: false, label: 'false' }];
  const options = [{ value: flag.default, label: `${JSON.stringify(flag.default)} (implicită)` }];
  for (const v of flag.variants) {
    if (!options.some((o) => JSON.stringify(o.value) === JSON.stringify(v.value))) options.push({ value: v.value, label: JSON.stringify(v.value) });
  }
  return options;
}

// → a whole number 0–100 from the input, or null.
export function parseRollout(input) {
  const trimmed = input.trim();
  return /^\d{1,3}$/.test(trimmed) && Number(trimmed) <= 100 ? Number(trimmed) : null;
}

const fallback = (flag) => (flag.type === 'boolean' ? 'rollout' : 'alocarea pe variante');
const AUDITED = 'Schimbarea apare în jurnalul de audit și poate fi anulată.';

// The confirmation of a change in prod (every change asks there, like the switch, D-004).
export function confirmCopy(change, flag, env) {
  switch (change.kind) {
    case 'remove': {
      const { rule } = change;
      return {
        title: [`Ștergi regula ${change.index + 1} în ${env}?`],
        body: ['Utilizatorii cu ', { code: rule.attribute }, ` ${MATCHES[rule.operator]} `, ...valueParts(rule), ' nu mai primesc ', json(rule.serve),
          ` din această regulă; trec la regulile următoare și la ${fallback(flag)}. ${AUDITED}`],
        action: 'Șterge regula',
        danger: true,
      };
    }
    case 'add':
      return {
        title: [`Adaugi regula ${change.rules.length} în ${env}?`],
        body: [...ruleParts(change.rule), `. Se verifică după celelalte reguli. ${AUDITED}`],
        action: 'Adaugă regula',
        danger: false,
      };
    case 'move':
      return {
        title: [`Muți regula ${change.index + 1} ${change.to < change.index ? 'mai sus' : 'mai jos'} în ${env}?`],
        body: [`Devine regula ${change.to + 1}; prima regulă potrivită decide valoarea. ${AUDITED}`],
        action: 'Mută regula',
        danger: false,
      };
    case 'rollout': {
      const from = change.from === null ? '' : `din ${change.from}% `;
      const kept = change.from === null || change.to >= change.from ? 'Cei deja incluși rămân incluși.' : 'O parte din cei incluși acum ies din rollout.';
      return {
        title: [`Schimbi rollout-ul ${from}în ${change.to}% în ${env}?`],
        body: [`Utilizatorii care nu se potrivesc cu nicio regulă: ${change.to}% primesc `, { code: 'true' }, `. ${kept} ${AUDITED}`],
        action: 'Salvează rollout-ul',
        danger: false,
      };
    }
    default: // undo
      return {
        title: [`Anulezi ultima schimbare în ${env}?`],
        body: [`Regulile revin la cele de dinainte (${countRo(change.rules.length, 'regulă', 'reguli')}). Schimbarea apare în jurnalul de audit.`],
        action: 'Anulează schimbarea',
        danger: false,
      };
  }
}

const SUCCESS = { add: 'Regulă adăugată.', remove: 'Regulă ștearsă.', move: 'Regulă mutată.', undo: 'Schimbare anulată.', rollout: 'Rollout salvat.' };
const DELIVERY = 'Aplicațiile conectate o primesc în câteva secunde; celelalte, la următoarea încărcare.';

export function successCopy(change, flag, env, version) {
  const what = change.kind === 'rollout' ? `rollout ${change.to}%` : countRo(change.rules.length, 'regulă', 'reguli');
  return { title: SUCCESS[change.kind], body: [{ code: flag.key }, ` are ${what} în ${env}, în configurația v${version}. ${DELIVERY}`] };
}

export function writeErrorCopy(change, flag, env) {
  if (change.kind === 'rollout') {
    const was = change.from === null ? 'neschimbat' : `${change.from}%`;
    return { title: ['Nu am putut salva rollout-ul.'], body: `Serverul nu a răspuns, deci rollout-ul a rămas ${was} în ${env}. Încearcă din nou.` };
  }
  const title = {
    add: 'Nu am putut adăuga regula.',
    remove: `Nu am putut șterge regula ${change.index + 1}.`,
    move: `Nu am putut muta regula ${change.index + 1}.`,
    undo: 'Nu am putut anula schimbarea.',
  }[change.kind];
  return { title: [title], body: `Serverul nu a răspuns, deci regulile au rămas neschimbate în ${env}. Încearcă din nou.` };
}

// The reverse of a change that succeeded; `before` = the rule list before it. A rollout over
// custom ranges (from null) cannot be restored from here, so it has no undo.
export function undoOf(change, before) {
  if (change.kind !== 'rollout') return { kind: 'undo', rules: before };
  return change.from === null ? null : { kind: 'rollout', from: change.to, to: change.from };
}

export const fallthroughText = (flag) =>
  flag.type === 'boolean'
    ? 'Ceilalți utilizatori: rollout-ul de mai jos.'
    : 'Ceilalți utilizatori: alocarea pe variante de mai jos. Cei serviți de o regulă nu intră în rezultatele experimentului.';

export const rolloutRestParts = (flag, rollout) => [`Restul (${100 - rollout}%) primesc valoarea implicită, `, json(flag.default), '.'];

export const allocationParts = (flag) => flag.variants.map((v) => [json(v.value), ` ${v.from}–${v.to}`]);

export const addHint = (count) => `Se adaugă la final, ca regula ${count + 1}. O poți muta după aceea.`;

export const offNoticeParts = (flag) => [
  'Toți utilizatorii primesc valoarea implicită (', json(flag.default),
  `). Regulile și ${flag.type === 'boolean' ? 'rollout-ul' : 'alocarea pe variante'} de mai jos se aplică după ce îl pornești din lista flag-urilor.`,
];

export const notFoundTitleParts = (key, env) => ['Flag-ul ', { code: key }, ` nu există în ${env}`];

export const footerText = (env, version) => `${env} · configurația v${version}`;

export const RULES_HINT = 'Se verifică în ordine, de sus în jos: prima regulă potrivită decide valoarea. Configurația e publică, deci nu scrie date personale în reguli.';
export const ROLLOUT_HINT = 'Pentru utilizatorii care nu se potrivesc cu nicio regulă. Creșterea rollout-ului îi păstrează pe cei deja incluși.';
// A boolean flag whose variants are not one range from 0 (seed or SQL): saving replaces them.
export const CUSTOM_RANGES_HINT = 'Intervalele de acum nu sunt un rollout simplu; salvarea le înlocuiește cu 0–N%.';
export const ROLLOUT_ERROR = 'Scrie un număr întreg între 0 și 100.';
export const OPERATOR_OPTIONS = Object.entries(OPERATORS).map(([value, label]) => ({ value, label }));
