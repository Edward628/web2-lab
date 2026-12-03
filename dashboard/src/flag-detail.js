// DS-web2-flag-detail: one flag in one environment (C-007 GET /admin/flags/<key>), its
// targeting rules (add at the end, remove, move up / down; each change sends the whole list,
// D-023, D-024) and the rollout of a boolean flag. Every change in prod asks first (like the
// switch, D-004); a change that succeeded can be undone. The copy comes from rules.js;
// everything is built with DOM nodes and textContent, never from HTML strings, so a flag key
// or a rule value cannot inject markup.
import { createApi } from './api.js';
import { typeLabel, needsConfirm } from './flags.js';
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
  RULES_HINT,
  ROLLOUT_HINT,
  CUSTOM_RANGES_HINT,
  ROLLOUT_ERROR,
  OPERATOR_OPTIONS,
} from './rules.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const key = params.get('key');
let env = params.get('env') === 'dev' ? 'dev' : 'prod'; // the list opens on prod too
let flag = null; // as the server returned it, with `rules`
let version = null;
let busy = false; // a write is on its way: every control waits
let form = null; // the add form: { attribute, operator, value, values, serve (index), errors }
let rolloutInput = ''; // the rollout field, as typed
let rolloutError = '';
let loadedOnce = false;
let view = 0; // bumped at every load, so a late answer for another environment is dropped

// A 401 on the first load means "not logged in"; later, the session expired.
const api = createApi({
  onUnauthorized: () => location.assign(loadedOnce ? 'login.html?expired=1' : 'login.html'),
});

// el('li', { class: 'x' }, …); children are nodes or strings.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue;
    if (name === 'onclick') node.addEventListener('click', value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

// Copy parts (rules.js): strings, { code } in <code>, { op } the operator.
const parts = (list) =>
  (Array.isArray(list) ? list : [list]).map((p) => {
    if (typeof p === 'string') return p;
    if (p.op !== undefined) return el('span', { class: 'op' }, p.op);
    return el('code', {}, p.code);
  });

const setNotice = (node = null) => $('notice').replaceChildren(...(node ? [node] : []));
const closeConfirm = () => $('confirm').replaceChildren();

function errorNotice(title, body, retry) {
  return el('div', { class: 'notice error', role: 'alert' },
    el('span', { class: 'icon', 'aria-hidden': 'true' }, '!'),
    el('div', {}, el('strong', {}, ...parts(title)), ' ', body,
      el('div', { class: 'notice-actions' }, el('button', { class: 'btn', type: 'button', onclick: retry }, 'Încearcă din nou'))));
}

// --- load states ----------------------------------------------------------------------

function showTitle() {
  $('title').replaceChildren(el('code', {}, key));
  document.title = `${key} · Flag-uri`;
}

function showLoading() {
  $('meta').replaceChildren();
  const bone = (width) => el('div', { class: 'bone', style: `width:${width}%` });
  $('content').replaceChildren(
    el('div', { 'aria-busy': 'true', 'aria-label': 'Se încarcă flag-ul' },
      el('div', { class: 'card panel skeleton' }, bone(30), bone(90), bone(85), bone(80)),
      el('div', { class: 'card panel skeleton' }, bone(20), bone(50))));
  $('footer').hidden = true;
}

function showLoadError() {
  $('meta').replaceChildren();
  $('content').replaceChildren(el('div', { class: 'notice error', role: 'alert' },
    el('span', { class: 'icon', 'aria-hidden': 'true' }, '!'),
    el('div', {}, el('strong', {}, 'Nu am putut încărca flag-ul.'), ' Serverul nu răspunde. Verifică conexiunea și încearcă din nou.',
      el('div', { class: 'notice-actions' }, el('button', { class: 'btn', type: 'button', onclick: load }, 'Încearcă din nou')))));
  $('footer').hidden = true;
}

function showNotFound() {
  $('meta').replaceChildren();
  $('content').replaceChildren(el('div', { class: 'card empty' },
    el('h2', {}, ...parts(notFoundTitleParts(key, env))),
    el('p', { class: 'muted' }, 'Fiecare mediu are flag-urile lui. Alege alt mediu sau întoarce-te la listă.'),
    el('a', { class: 'btn link-btn', href: './' }, 'Înapoi la flag-uri')));
  $('footer').hidden = true;
}

// --- the flag -------------------------------------------------------------------------

function showMeta(project) {
  $('meta').replaceChildren(
    el('span', {}, `Proiect: ${project.name}`),
    el('span', {}, typeLabel(flag)),
    el('span', {}, 'Valoarea implicită: ', el('code', {}, JSON.stringify(flag.default))),
    el('span', {}, flag.enabled ? 'Pornit' : 'Oprit'));
}

function ruleItem(rule, index, count) {
  const move = (delta) => requestChange({ kind: 'move', index, to: index + delta, rules: moveRule(flag.rules, index, delta) });
  const n = index + 1;
  return el('li', {},
    el('span', { class: 'num', 'aria-hidden': 'true' }, String(n)),
    el('span', { class: 'rule-text' }, ...parts(ruleParts(rule))),
    el('span', { class: 'rule-actions' },
      el('button', { class: 'btn icon-btn', type: 'button', 'data-focus': `up-${index}`, 'aria-label': `Mută regula ${n} mai sus`, disabled: busy || index === 0, onclick: () => move(-1) }, '↑'),
      el('button', { class: 'btn icon-btn', type: 'button', 'data-focus': `down-${index}`, 'aria-label': `Mută regula ${n} mai jos`, disabled: busy || index === count - 1, onclick: () => move(1) }, '↓'),
      el('button', { class: 'btn', type: 'button', 'data-focus': `remove-${index}`, 'aria-label': `Șterge regula ${n}`, disabled: busy,
        onclick: () => requestChange({ kind: 'remove', index, rule, rules: removeRule(flag.rules, index) }) }, 'Șterge')));
}

function rulesList() {
  if (flag.rules.length === 0) {
    return el('div', { class: 'empty-rules' },
      el('p', {}, el('strong', {}, 'Nicio regulă de targetare.')),
      el('p', { class: 'sm muted' },
        `Toți utilizatorii trec prin ${flag.type === 'boolean' ? 'rollout' : 'alocarea pe variante'}. Adaugă o regulă ca să servești o valoare anumitor utilizatori, după un atribut (de exemplu `,
        el('code', {}, 'plan'), ' egal cu ', el('code', {}, '"premium"'), ').'));
  }
  return el('ol', { class: 'rules', 'aria-label': 'Reguli, în ordinea evaluării' },
    ...flag.rules.map((rule, i) => ruleItem(rule, i, flag.rules.length)),
    el('li', { class: 'fallthrough' }, fallthroughText(flag)));
}

function field(label, control, { hint = null, error = '', id }) {
  if (error) {
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('aria-describedby', `${id}-error`);
  }
  return el('label', { class: 'form-field' }, label, control,
    error ? el('span', { id: `${id}-error`, class: 'field-error' }, error) : hint !== null ? el('span', { class: 'hint' }, ...parts(hint)) : null);
}

// Reads the form's fields into `form`, so a re-render keeps what was typed.
function readForm() {
  if (form === null || !$('rule-attribute')) return;
  form.attribute = $('rule-attribute').value;
  form.operator = $('rule-operator').value;
  if (form.operator === 'in' && $('rule-values')) form.values = $('rule-values').value;
  if (form.operator !== 'in' && $('rule-value')) form.value = $('rule-value').value;
  form.serve = Number($('rule-serve').value);
}

function addForm() {
  const errors = form.errors ?? {};
  const operator = el('select', { id: 'rule-operator' }, ...OPERATOR_OPTIONS.map((o) => el('option', { value: o.value, selected: o.value === form.operator }, o.label)));
  operator.addEventListener('change', () => {
    readForm();
    form.errors = {};
    render({ focus: 'rule-operator' });
  });
  const valueControl = form.operator === 'in'
    ? field('Valori', el('textarea', { id: 'rule-values', rows: '3' }, form.values), { hint: 'O valoare pe rând', error: errors.values, id: 'rule-values' })
    : field('Valoare', el('input', { id: 'rule-value', type: 'text', autocomplete: 'off', value: form.value }),
      { hint: 'Text; majusculele contează', error: errors.value, id: 'rule-value' });
  const submit = (event) => {
    event.preventDefault();
    readForm();
    const result = parseRuleForm({ ...form, serve: serveOptions(flag)[form.serve].value }, flag.rules.length);
    if (!result.ok) {
      form.errors = result.errors;
      const first = ['attribute', 'value', 'values'].find((k) => result.errors[k]);
      render({ focus: first ? `rule-${first}` : 'rule-add' });
      return;
    }
    form.errors = {};
    requestChange({ kind: 'add', rule: result.rule, rules: addRule(flag.rules, result.rule) });
  };
  const node = el('form', { class: 'addform', 'aria-labelledby': 'add-h', novalidate: true },
    el('h2', { id: 'add-h' }, 'Regulă nouă'),
    el('p', { class: 'sm muted form-lead' }, addHint(flag.rules.length)),
    errors.form ? el('p', { class: 'field-error', role: 'alert' }, errors.form) : null,
    el('div', { class: 'grid' },
      field('Atribut', el('input', { id: 'rule-attribute', type: 'text', autocomplete: 'off', value: form.attribute }),
        { hint: ['Numele din ', { code: 'identify(userId, attributes)' }], error: errors.attribute, id: 'rule-attribute' }),
      field('Operator', operator, { id: 'rule-operator' }),
      valueControl,
      field('Servește', el('select', { id: 'rule-serve' }, ...serveOptions(flag).map((o, i) => el('option', { value: String(i), selected: i === form.serve }, o.label))), { id: 'rule-serve' })),
    el('div', { class: 'row' },
      el('button', { id: 'rule-add', class: 'btn btn-primary', type: 'submit', disabled: busy }, 'Adaugă regula'),
      el('button', { class: 'btn', type: 'button', onclick: () => { form = null; render({ focus: 'open-form' }); } }, 'Renunță')));
  node.addEventListener('submit', submit);
  return node;
}

function rulesCard() {
  const open = el('button', { id: 'open-form', class: 'btn btn-primary', type: 'button', disabled: busy,
    onclick: () => {
      form = { attribute: '', operator: 'equals', value: '', values: '', serve: 0, errors: {} };
      setNotice();
      render({ focus: 'rule-attribute' });
    } }, 'Adaugă o regulă');
  return el('section', { class: 'card panel', 'aria-labelledby': 'rules-h' },
    el('div', { class: 'card-head' },
      el('div', {}, el('h2', { id: 'rules-h' }, 'Reguli de targetare'), el('p', { class: 'sm muted' }, RULES_HINT)),
      form === null ? open : null),
    rulesList(),
    form === null ? null : addForm());
}

function rolloutCard() {
  if (flag.type !== 'boolean') {
    return el('section', { class: 'card panel', 'aria-labelledby': 'alloc-h' },
      el('h2', { id: 'alloc-h' }, 'Alocarea pe variante'),
      el('div', { class: 'tags alloc' }, ...allocationParts(flag).map((p) => el('span', { class: 'tag' }, ...parts(p)))),
      el('p', { class: 'sm muted' }, 'Alocarea unui flag multivariat nu se poate schimba încă din dashboard.'));
  }
  const input = el('input', { id: 'rollout', type: 'number', min: '0', max: '100', step: '1', inputmode: 'numeric', value: rolloutInput });
  input.addEventListener('input', () => {
    rolloutInput = input.value;
    const n = parseRollout(rolloutInput);
    $('rollout-rest').replaceChildren(...(n === null ? [] : parts(rolloutRestParts(flag, n))));
  });
  const save = () => {
    rolloutInput = input.value;
    const to = parseRollout(rolloutInput);
    rolloutError = to === null ? ROLLOUT_ERROR : '';
    if (to === null) return render({ focus: 'rollout' });
    if (to === flag.rollout) return render({ focus: 'rollout' }); // already so: nothing to save
    requestChange({ kind: 'rollout', from: flag.rollout, to });
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') save();
  });
  const current = parseRollout(rolloutInput);
  return el('section', { class: 'card panel', 'aria-labelledby': 'ro-h' },
    el('h2', { id: 'ro-h' }, 'Rollout'),
    el('p', { class: 'sm muted section-lead' }, ROLLOUT_HINT),
    flag.rollout === null ? el('p', { class: 'sm muted section-lead' }, CUSTOM_RANGES_HINT) : null,
    el('div', { class: 'rollout' },
      field(el('span', {}, 'Procentul care primește ', el('code', {}, 'true')), input, { error: rolloutError, id: 'rollout' }),
      el('button', { id: 'rollout-save', class: 'btn btn-primary', type: 'button', disabled: busy, onclick: save }, 'Salvează rollout-ul')),
    el('p', { id: 'rollout-rest', class: 'sm muted rollout-rest' }, ...(current === null ? [] : parts(rolloutRestParts(flag, current)))));
}

// Draws the flag from the state; `focus` = the id (or data-focus) to focus after, or a list:
// the first one that is enabled.
function render({ focus = null } = {}) {
  // replaceChildren would write a null as the text "null", so the off notice is left out instead.
  const off = flag.enabled ? [] : [el('div', { class: 'notice warn', role: 'status' },
    el('span', { class: 'icon', 'aria-hidden': 'true' }, '⚠'),
    el('div', {}, el('strong', {}, `Flag-ul e oprit în ${env}.`), ' ', ...parts(offNoticeParts(flag))))];
  $('content').replaceChildren(...off, rulesCard(), rolloutCard());
  $('footer').textContent = footerText(env, version);
  $('footer').hidden = false;
  for (const name of focus === null ? [] : [focus].flat()) {
    const node = document.getElementById(name) ?? document.querySelector(`[data-focus="${name}"]`);
    if (node && !node.disabled) return node.focus();
  }
}

// --- load -----------------------------------------------------------------------------

async function load() {
  const current = ++view;
  showLoading();
  const result = await api.getFlag(key, env);
  if (current !== view) return; // the admin switched environment meanwhile
  if (!result.ok) {
    if (result.error === 'not-found') {
      loadedOnce = true;
      showNotFound();
    } else if (result.error !== 'unauthorized') showLoadError();
    return;
  }
  loadedOnce = true;
  flag = result.data.flag;
  version = result.data.version;
  form = null;
  rolloutInput = flag.rollout === null ? '' : String(flag.rollout);
  rolloutError = '';
  showMeta(result.data.project);
  render();
}

// --- changes --------------------------------------------------------------------------

// Where the focus goes once a change is done (or cancelled).
function focusOf(change) {
  if (change.kind === 'rollout') return 'rollout';
  if (change.kind === 'add') return 'open-form';
  // The same arrow on the moved rule, or the other one once it reached an end.
  if (change.kind === 'move') return [`${change.to < change.index ? 'up' : 'down'}-${change.to}`, `${change.to < change.index ? 'down' : 'up'}-${change.to}`];
  return 'open-form';
}

// The control that asked for a change, to focus again when the admin cancels it.
function triggerOf(change) {
  if (change.kind === 'rollout') return 'rollout-save';
  if (change.kind === 'add') return 'rule-add';
  if (change.kind === 'remove') return `remove-${change.index}`;
  if (change.kind === 'move') return `${change.to < change.index ? 'up' : 'down'}-${change.index}`;
  return 'open-form';
}

function requestChange(change) {
  readForm();
  if (!needsConfirm(env)) return apply(change);
  setNotice();
  const copy = confirmCopy(change, flag, env);
  const cancel = () => {
    closeConfirm();
    render({ focus: triggerOf(change) });
  };
  const cancelButton = el('button', { class: 'btn', type: 'button', onclick: cancel }, 'Renunță');
  const dialog = el('div', { class: `confirm${copy.danger ? '' : ' neutral'}`, role: 'alertdialog', 'aria-labelledby': 'confirm-title', 'aria-describedby': 'confirm-body' },
    el('h2', { id: 'confirm-title' }, ...parts(copy.title)),
    el('p', { id: 'confirm-body' }, ...parts(copy.body)),
    el('div', { class: 'row' },
      el('button', { class: `btn ${copy.danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', onclick: () => { closeConfirm(); apply(change); } }, copy.action),
      cancelButton));
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') cancel();
  });
  $('confirm').replaceChildren(dialog);
  cancelButton.focus(); // the safe choice has the focus
}

async function apply(change) {
  const current = view;
  const before = flag.rules;
  setNotice();
  busy = true;
  render();
  const result = change.kind === 'rollout'
    ? await api.setRollout(key, env, change.to)
    : await api.setRules(key, env, change.rules);
  busy = false;
  if (result.error === 'unauthorized' || current !== view) return;
  if (!result.ok) {
    render();
    const copy = writeErrorCopy(change, flag, env);
    setNotice(errorNotice(copy.title, copy.body, () => requestChange(change)));
    return;
  }
  // The PATCH answer is the list item, without rules: the server stored the list sent (C-007).
  flag = { ...result.data.flag, rules: change.kind === 'rollout' ? before : change.rules };
  version = result.data.version;
  if (change.kind === 'add') form = null;
  if (change.kind === 'rollout') {
    rolloutInput = String(change.to);
    rolloutError = '';
  }
  render({ focus: focusOf(change) });
  const copy = successCopy(change, flag, env, version);
  const undo = undoOf(change, before);
  setNotice(el('div', { class: 'notice success', role: 'status' },
    el('span', { class: 'icon', 'aria-hidden': 'true' }, '✓'),
    el('div', {}, el('strong', {}, copy.title), ' ', ...parts(copy.body),
      undo === null ? null : el('button', { class: 'btn undo', type: 'button', onclick: () => requestChange(undo) }, 'Anulează'))));
}

// --- environment and logout -----------------------------------------------------------

function selectEnv() {
  for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.env === env));
}

for (const button of document.querySelectorAll('.seg button')) {
  button.addEventListener('click', () => {
    if (button.dataset.env === env) return;
    env = button.dataset.env;
    selectEnv();
    history.replaceState(null, '', `?key=${encodeURIComponent(key)}&env=${env}`);
    setNotice();
    closeConfirm();
    load();
  });
}

$('logout').addEventListener('click', async () => {
  await api.logout();
  location.assign('login.html');
});

if (key === null || key === '') {
  location.replace('./'); // no flag to show: back to the list
} else {
  selectEnv();
  showTitle();
  load();
}
