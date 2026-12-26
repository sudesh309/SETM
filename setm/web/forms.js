// Ontology-driven form generation.
//
// No element form in this application is hand-written: the widgets, their
// grouping, their help text and their validation all come from the ontology
// file. Add a property there and the dialog grows a field on the next reload.

// Builds DOM nodes. Text always goes in through textContent or text nodes, never
// innerHTML, so nothing read from the graph can be interpreted as markup.
export function h(tag, attributes = {}, children = []) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = value;
    else if (key === 'text') element.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value);
    } else element.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

function widgetFor(spec, value) {
  const name = `prop-${spec.name}`;
  const ui = spec.ui || {};

  if (spec.type === 'enum') {
    const select = h('select', { name, id: name });
    select.append(h('option', { value: '', text: spec.required ? '— choose —' : '— none —' }));
    for (const option of spec.values || []) {
      select.append(h('option', { value: option, text: option.replace(/_/g, ' '), selected: String(value) === option }));
    }
    return select;
  }
  if (spec.type === 'boolean') {
    return h('select', { name, id: name }, [
      h('option', { value: '', text: '— none —', selected: value === undefined || value === null || value === '' }),
      h('option', { value: 'true', text: 'yes', selected: value === true }),
      h('option', { value: 'false', text: 'no', selected: value === false }),
    ]);
  }
  if (spec.type === 'text' || ui.widget === 'textarea') {
    return h('textarea', { name, id: name, rows: ui.rows || 3, text: value ?? '' });
  }
  if (spec.type === 'integer' || spec.type === 'number') {
    return h('input', {
      type: 'number', name, id: name,
      step: spec.type === 'integer' ? '1' : 'any',
      min: spec.minimum, max: spec.maximum,
      value: value ?? '',
    });
  }
  if (spec.type === 'list') {
    return h('input', {
      type: 'text', name, id: name,
      value: Array.isArray(value) ? value.join(', ') : (value ?? ''),
      placeholder: 'comma separated',
    });
  }
  if (spec.type === 'date') {
    return h('input', { type: 'date', name, id: name, value: value ?? '' });
  }
  return h('input', {
    type: 'text', name, id: name, value: value ?? '',
    autofocus: ui.autofocus || false,
    pattern: spec.pattern || undefined,
  });
}

/** Which fields of a type to show straight away; the rest wait under "More fields". */
export function essentialFields(typeSpec, keyName = null) {
  return Object.values(typeSpec.properties || {})
    .filter((p) => p.required || p.name === 'name' || p.name === 'description' || p.name === keyName)
    .map((p) => p.name);
}

function fieldFor(spec, value) {
  const field = h('div', { class: `form-field${spec.required ? ' required' : ''}` });
  field.append(h('label', { for: `prop-${spec.name}`, text: spec.label + (spec.unit ? ` (${spec.unit})` : '') }));
  field.append(widgetFor(spec, value));
  if (spec.description) field.append(h('div', { class: 'help', text: spec.description }));
  return field;
}

/** A value someone chose, as opposed to the default every new element gets. */
function isFilled(spec, value) {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return false;
  return String(value) !== String(spec.default ?? '');
}

/**
 * Build the form for a node or edge type: the essentials first, everything else
 * folded away under "More fields" -- which starts open when one of them has been
 * filled in, so nothing recorded is ever hidden.
 *
 * @param options
 *   essentials  names to show at once (all, when left out)
 *   extra       more elements for the folded part
 *   fresh       a new element or link: show the defaults it will get, not blanks
 */
export function buildPropertyForm(typeSpec, given = {}, { essentials = null, extra = null, fresh = false } = {}) {
  const form = h('form', { class: 'property-form', autocomplete: 'off' });
  const specs = Object.values(typeSpec.properties || {});
  const values = Object.fromEntries(specs.map((s) => [s.name, given[s.name] ?? (fresh ? s.default : null)]));
  const first = essentials ? essentials.map((name) => specs.find((s) => s.name === name)).filter(Boolean) : [];
  // The name leads: it is what people type first.
  first.sort((a, b) => (b.name === 'name') - (a.name === 'name') || (b.required - a.required));
  for (const spec of first) form.append(fieldFor(spec, values[spec.name]));

  const rest = specs.filter((s) => !first.includes(s));
  if (!rest.length && !extra) return form;
  const groups = new Map();
  for (const spec of rest) {
    const group = spec.group || 'General';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(spec);
  }
  const ordered = [...groups.keys()].sort((a, b) => (b === 'Identity') - (a === 'Identity') || a.localeCompare(b));
  const host = first.length
    ? h('details', { class: 'more-fields', open: rest.some((s) => isFilled(s, values[s.name])) }, [
      h('summary', { text: rest.length ? `More fields (${rest.length})` : 'More' }),
    ])
    : form;
  if (extra) host.append(extra);
  for (const group of ordered) {
    host.append(h('div', { class: 'form-group-title', text: group }));
    for (const spec of groups.get(group)) host.append(fieldFor(spec, values[spec.name]));
  }
  if (host !== form) form.append(host);
  return form;
}

/** Read a generated form back into a properties object. */
export function readPropertyForm(form, typeSpec) {
  const out = {};
  for (const spec of Object.values(typeSpec.properties || {})) {
    const field = form.elements[`prop-${spec.name}`];
    if (!field) continue;
    const raw = field.value.trim();
    if (raw === '') {
      out[spec.name] = null; // explicit null clears a stored value
      continue;
    }
    if (spec.type === 'list') out[spec.name] = raw.split(',').map((v) => v.trim()).filter(Boolean);
    else if (spec.type === 'integer') out[spec.name] = parseInt(raw, 10);
    else if (spec.type === 'number') out[spec.name] = parseFloat(raw);
    else if (spec.type === 'boolean') out[spec.name] = raw === 'true';
    else out[spec.name] = raw;
  }
  return out;
}

/** Best matches first: names starting with the text, then containing it, then anything else that does. */
export function rankMatches(items, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  const scored = [];
  for (const item of items) {
    const label = item.label.toLowerCase();
    let score = -1;
    if (label.startsWith(needle)) score = 0;
    else if (label.includes(` ${needle}`)) score = 1;
    else if (label.includes(needle)) score = 2;
    else if ((item.search || '').includes(needle)) score = 3;
    if (score >= 0) scored.push([score, item]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].label.localeCompare(b[1].label)).map(([, item]) => item);
}

/**
 * Search for an element by typing, then pick it with the mouse or the arrow keys.
 *
 * @param options
 *   id, placeholder
 *   items     () => [{id, label, type_label, color, note, disabled, search}]
 *   onPick    (item) => void
 *   extras    (query) => [{text, onPick}]  rows after the matches, e.g. "Create new ..."
 *   inline    keep the list open under the box instead of floating it
 *   keepText  leave the picked name in the box (a field) rather than clearing it (a search)
 *   limit     most matches to show
 *   grouped   put the matches under their element type
 *   hint      with nothing typed, show this instead of every element
 * @returns {{element, input, set(item), refresh()}}
 */
export function elementPicker({
  id, placeholder = 'Type to search…', items, onPick, extras = () => [], inline = false, keepText = true, limit = 40,
  grouped = false, hint = '',
}) {
  const listId = `${id}-list`;
  const input = h('input', {
    type: 'search', id, placeholder, autocomplete: 'off', role: 'combobox',
    'aria-expanded': String(inline), 'aria-controls': listId, 'aria-autocomplete': 'list',
  });
  const list = h('div', { class: `pick-list${inline ? ' inline' : ' floating hidden'}`, id: listId, role: 'listbox' });
  const element = h('div', { class: 'picker' }, [input, list]);
  let rows = [];
  let active = -1;
  let picked = null;

  const setActive = (index) => {
    active = index;
    rows.forEach((row, i) => {
      row.element.classList.toggle('active', i === active);
      row.element.setAttribute('aria-selected', String(i === active));
    });
    rows[active]?.element.scrollIntoView({ block: 'nearest' });
    if (rows[active]) input.setAttribute('aria-activedescendant', rows[active].element.id);
    else input.removeAttribute('aria-activedescendant');
  };
  const close = () => {
    if (inline) return;
    list.classList.add('hidden');
    input.setAttribute('aria-expanded', 'false');
  };
  const choose = (row) => {
    if (!row || row.disabled) return;
    row.pick();
  };

  const refresh = () => {
    // A picked name is an answer, not a query: show everything around it.
    const query = picked && input.value === picked.label ? '' : input.value;
    rows = [];
    list.replaceChildren();
    if (hint && !query.trim()) {
      list.append(h('div', { class: 'pick-empty', text: hint }));
      setActive(-1);
      return;
    }
    const matches = rankMatches(items(), query);
    let visible = matches.slice(0, limit);
    if (grouped) {
      const groups = new Map();
      for (const item of visible) {
        if (!groups.has(item.type_label)) groups.set(item.type_label, []);
        groups.get(item.type_label).push(item);
      }
      visible = [...groups.values()].flat();
    }
    let heading = null;
    const add = (content, className, pick, disabled = false) => {
      const row = h('div', {
        class: `pick-row ${className}${disabled ? ' disabled' : ''}`, role: 'option', id: `${listId}-${rows.length}`,
        'aria-disabled': disabled ? 'true' : undefined,
        // mousedown, not click: the box must not lose focus first and close the list.
        onMousedown: (event) => { event.preventDefault(); if (!disabled) pick(); },
      }, content);
      list.append(row);
      rows.push({ element: row, pick, disabled });
    };
    for (const item of visible) {
      if (grouped && item.type_label !== heading) {
        heading = item.type_label;
        list.append(h('div', { class: 'pick-group', text: heading }));
      }
      add([
        h('i', { class: 'swatch', style: `background:${item.color || 'var(--text-faint)'}` }),
        h('span', { class: 'pick-label', text: item.label }),
        h('span', { class: 'pick-note', text: item.note || (grouped ? '' : item.type_label) || '' }),
      ], picked?.id === item.id ? 'picked' : '', () => {
        picked = keepText ? item : null;
        input.value = keepText ? item.label : '';
        close();
        onPick(item);
        if (inline) refresh();
      }, Boolean(item.disabled));
      list.lastChild.dataset.id = item.id;
    }
    for (const extra of extras(query.trim(), matches)) {
      add([h('span', { class: 'pick-label', text: extra.text })], 'extra', () => { close(); extra.onPick(); });
    }
    if (matches.length > limit) {
      list.append(h('div', { class: 'pick-empty', text: `${matches.length - limit} more — keep typing to narrow it down` }));
    }
    if (!rows.length) list.append(h('div', { class: 'pick-empty', text: query ? 'Nothing matches' : 'Nothing to choose from yet' }));
    setActive(query && rows.length ? 0 : -1);
  };
  const open = () => {
    refresh();
    if (inline) return;
    list.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
  };

  input.addEventListener('focus', () => { if (!inline) { input.select(); open(); } });
  input.addEventListener('input', () => { picked = null; open(); });
  input.addEventListener('blur', () => {
    close();
    if (keepText && picked) input.value = picked.label;
  });
  input.addEventListener('keydown', (event) => {
    const isOpen = inline || !list.classList.contains('hidden');
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) { open(); return; }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      let next = active + step;
      while (rows[next]?.disabled) next += step;
      if (rows[next]) setActive(next);
    } else if (event.key === 'Enter' && isOpen && rows[active]) {
      event.preventDefault();
      event.stopPropagation(); // picking must not also confirm the dialog
      choose(rows[active]);
    } else if (event.key === 'Escape' && isOpen && !inline) {
      event.stopPropagation();
      input.blur();
    }
  });
  if (inline) refresh();
  return {
    element,
    input,
    refresh,
    set(item) {
      picked = item;
      input.value = item ? item.label : '';
      if (inline) refresh();
    },
  };
}

export function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'string') return value.replace(/_/g, ' ');
  return String(value);
}
