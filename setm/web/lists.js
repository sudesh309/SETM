// The lists: one per element type, plus one of everything.
//
// This is where the everyday work happens, so the common jobs need no dialog:
// type a name and press Enter to add, change a status in its row, click a
// missing link to make it. Clicking a row opens its details beside the list.

import { h } from './forms.js';
import { compareElements, countOf, inSentence, keyProperty, orderOf, plural } from './model.js';

const PAGE = 200;

/** How each list was left -- sorting, filter, how far down -- so coming back finds it that way. */
const remembered = new Map();

/** The list where a name is being edited in its row, and the redraw waiting for that to finish. */
let renaming = null;

export function listState(name) {
  if (!remembered.has(name)) remembered.set(name, { draft: '', text: '', gapsOnly: false, sort: '', descending: false, shown: PAGE });
  return remembered.get(name);
}

export function forgetLists() { remembered.clear(); }

function words(value) { return String(value).replace(/_/g, ' '); }

/**
 * @param data
 *   name       'all' or a type name
 *   ontology, nodes, selectedId
 *   links      Map(node id -> number of relations)
 *   gaps       Map(node id -> [rule])
 *   justAdded  id of an element to point out, or null
 * @param actions
 *   {onOpen(id), onQuickAdd(name), onAddForm(typeName, values), onSet(id, property, value), onDelete(id),
 *    onFixGap(id, rule), onMap(name)}
 */
export function renderList(container, data, actions) {
  const { name, ontology, nodes, links, gaps, selectedId, justAdded } = data;
  // Never pull a row out from under someone typing in it: redraw when they are done.
  if (renaming?.list === name) { renaming.redraw = () => renderList(container, data, actions); return; }
  const view = listState(name);
  const spec = name === 'all' ? null : ontology.node_types[name];
  const mine = spec ? nodes.filter((n) => n.type === name) : nodes;
  const typing = document.activeElement?.closest?.('#work-list') && document.activeElement.id
    ? { id: document.activeElement.id, at: document.activeElement.selectionStart } : null;
  const scroll = container.querySelector('.list-scroll')?.scrollTop || 0;

  const needle = view.text.trim().toLowerCase();
  const flagged = mine.filter((n) => gaps.has(n.id));
  if (view.gapsOnly && !flagged.length) view.gapsOnly = false;
  const rows = (view.gapsOnly ? flagged : mine)
    .filter((n) => !needle || `${n.label} ${n.id} ${Object.values(n.properties || {}).join(' ')}`.toLowerCase().includes(needle));

  // A type's own list shows whatever choice sorts it (a role, a gate). Among all
  // types only a real status compares like with like.
  const keyOf = (node) => {
    const property = keyProperty(ontology, ontology.node_types[node.type]);
    return spec || /status$/.test(property?.name || '') ? property : null;
  };
  const sorters = {
    name: (n) => n.label.toLowerCase(),
    type: (n) => (ontology.node_types[n.type]?.label || n.type).toLowerCase(),
    key: (n) => {
      const property = keyOf(n);
      const position = property ? property.values.indexOf(n.properties?.[property.name]) : -1;
      return position === -1 ? 999 : position; // in the order the choices are declared, not A to Z
    },
    links: (n) => links.get(n.id) || 0,
  };
  // Gates start out in programme order, everything else by name.
  if (!view.sort && !(spec && mine.some((n) => orderOf(ontology, n) !== null))) view.sort = 'name';
  const value = sorters[view.sort];
  const byName = (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true });
  rows.sort(!value ? (a, b) => compareElements(ontology, a, b) : (a, b) => {
    const [x, y] = [value(a), value(b)];
    const order = view.sort === 'name' ? byName(a, b) : (x > y) - (x < y);
    return (view.descending ? -order : order) || byName(a, b);
  });

  if (view.mustShow) {
    // Someone asked for this one: go far enough down the list to include it.
    view.shown = Math.max(view.shown, rows.findIndex((n) => n.id === view.mustShow) + 1);
    view.mustShow = null;
  }

  const again = () => renderList(container, { ...data, justAdded: null }, actions);

  // ---- adding
  const adder = spec ? quickAdd(spec, view, actions) : null;

  // ---- finding
  const filter = h('input', {
    type: 'search', id: 'list-filter', placeholder: `Filter ${spec ? inSentence(plural(spec.label)) : 'elements'}…`,
    'aria-label': 'Filter this list', value: view.text, autocomplete: 'off',
    onInput: (event) => { view.text = event.target.value; view.shown = PAGE; again(); },
  });
  const bar = h('div', { class: 'list-bar' }, [
    filter,
    flagged.length ? h('button', {
      class: `chip${view.gapsOnly ? ' on' : ''}`, id: 'list-gaps', 'aria-pressed': String(view.gapsOnly),
      text: `Missing links (${flagged.length})`,
      onClick: () => { view.gapsOnly = !view.gapsOnly; view.shown = PAGE; again(); },
    }) : null,
    h('span', { class: 'spacer' }),
    h('span', { class: 'muted list-count', id: 'list-count', text: rows.length === mine.length
      ? countOf(mine.length, spec?.label || 'Element') : `${rows.length} of ${countOf(mine.length, spec?.label || 'Element')}` }),
  ]);

  // ---- the table
  const keySpec = spec ? keyProperty(ontology, spec) : null;
  const columns = [
    ['name', 'Name'],
    spec ? null : ['type', 'Type'],
    !spec || keySpec ? ['key', spec ? keySpec.label : 'Status'] : null,
    ['links', 'Links'],
  ].filter(Boolean);
  const head = h('tr', {}, [
    ...columns.map(([key, label]) => h('th', {
      class: `col-${key}`,
      'aria-sort': view.sort === key ? (view.descending ? 'descending' : 'ascending') : undefined,
    }, [h('button', {
      class: 'sort', 'data-sort': key,
      onClick: () => {
        if (view.sort === key) view.descending = !view.descending;
        else { view.sort = key; view.descending = false; }
        again();
      },
    }, [label, h('span', { class: 'sort-mark', text: view.sort === key ? (view.descending ? ' ▼' : ' ▲') : '' })])])),
    h('th', { class: 'col-actions' }, [h('span', { class: 'visually-hidden', text: 'Actions' })]),
  ]);
  const body = h('tbody', {}, rows.slice(0, view.shown).map((node) => row(node)));

  function row(node) {
    const type = ontology.node_types[node.type];
    const missing = gaps.get(node.id) || [];
    const count = links.get(node.id) || 0;
    const nameCell = h('div', { class: 'name-cell' });
    const showName = () => nameCell.replaceChildren(
      h('i', { class: 'swatch', style: `background:${type?.color || node.color}` }),
      h('span', { class: 'row-name', text: node.label }),
      h('button', {
        class: 'row-rename', title: 'Rename (F2)', 'aria-label': `Rename ${node.label}`, text: '✎', tabindex: '-1',
        onClick: (event) => { event.stopPropagation(); rename(); },
      }),
    );
    const rename = () => {
      const input = h('input', { type: 'text', class: 'row-input', value: node.label, 'aria-label': 'Name' });
      let finished = false;
      const finish = async (save) => {
        if (finished) return;
        finished = true;
        const redraw = renaming?.redraw;
        renaming = null;
        const next = input.value.trim();
        if (save && next && next !== node.label) { await actions.onSet(node.id, 'name', next); return; }
        const byKey = document.activeElement === input;
        if (redraw) redraw(); else showName();
        // Back to the row, unless they clicked away to something else.
        if (byKey) container.querySelector(`tr[data-id="${CSS.escape(node.id)}"]`)?.focus();
      };
      input.addEventListener('click', (event) => event.stopPropagation());
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') finish(false);
      });
      renaming = { list: name, redraw: null };
      nameCell.replaceChildren(input);
      input.focus();
      input.select();
    };
    showName();

    const element = h('tr', {
      class: `list-row${node.id === selectedId ? ' selected' : ''}${node.id === justAdded ? ' added' : ''}`, 'data-id': node.id, tabindex: '0',
      onClick: () => actions.onOpen(node.id),
      onKeydown: (event) => {
        if (event.target !== element) return;
        if (event.key === 'Enter') actions.onOpen(node.id);
        else if (event.key === 'F2') { event.preventDefault(); rename(); }
        else if (event.key === 'Delete') actions.onDelete(node.id);
        else if (event.key === 'ArrowDown') { event.preventDefault(); element.nextElementSibling?.focus(); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); element.previousElementSibling?.focus(); }
      },
    }, [
      h('td', { class: 'col-name' }, [nameCell]),
      spec ? null : h('td', { class: 'muted col-type', text: type?.label || node.type }),
      !spec || keySpec ? h('td', { class: 'col-key' }, [choice(node, keyOf(node))]) : null,
      h('td', { class: 'col-links' }, [
        h('span', { class: `link-count${count ? '' : ' none'}`, text: count, title: countOf(count, 'link') }),
        ...missing.map((rule) => h('button', {
          class: 'gap-chip', 'data-relation': rule.relation, text: rule.message, title: 'Click to add this link',
          onClick: (event) => { event.stopPropagation(); actions.onFixGap(node.id, rule); },
        })),
      ]),
      h('td', { class: 'col-actions' }, [h('button', {
        class: 'row-delete', title: 'Delete', 'aria-label': `Delete ${node.label}`, text: '×', tabindex: '-1',
        onClick: (event) => { event.stopPropagation(); actions.onDelete(node.id); },
      })]),
    ]);
    return element;
  }

  function choice(node, property) {
    if (!property) return h('span', { class: 'faint', text: '—' });
    const current = node.properties?.[property.name] ?? '';
    return h('select', {
      class: `row-select${current ? '' : ' unset'}`, 'aria-label': `${property.label} of ${node.label}`, 'data-value': current,
      onClick: (event) => event.stopPropagation(),
      onChange: (event) => actions.onSet(node.id, property.name, event.target.value || null),
    }, [
      current && property.required ? null : h('option', { value: '', text: '—' }),
      ...property.values.map((v) => h('option', { value: v, text: words(v), selected: v === current })),
    ]);
  }

  const table = h('table', { class: 'list-table' }, [h('thead', {}, [head]), body]);
  const rest = rows.length - view.shown;
  container.replaceChildren(
    ...[adder, mine.length ? bar : null].filter(Boolean),
    h('div', { class: 'list-scroll' }, [
      mine.length ? table : emptyList(spec),
      mine.length && !rows.length ? h('p', { class: 'list-empty muted', text: 'Nothing matches this filter.' }) : null,
      rest > 0 ? h('button', {
        class: 'btn list-more', text: `Show ${Math.min(rest, PAGE)} more (${rest} not shown)`,
        onClick: () => { view.shown += PAGE; again(); },
      }) : null,
    ]),
  );
  container.querySelector('.list-scroll').scrollTop = scroll;
  if (justAdded) container.querySelector('.list-row.added')?.scrollIntoView({ block: 'nearest' });
  if (typing) {
    // Re-drawn under someone's hands: put the cursor back where it was.
    const field = document.getElementById(typing.id);
    field?.focus();
    if (typeof typing.at === 'number' && field?.setSelectionRange) field.setSelectionRange(typing.at, typing.at);
  }
}

/** One box: a name and Enter makes the element, and the box is ready for the next. */
function quickAdd(spec, view, actions) {
  const needsMore = Object.values(spec.properties || {}).filter((p) => p.required && p.name !== 'name' && (p.default ?? '') === '');
  const hasName = Boolean(spec.properties?.name);
  const input = h('input', {
    type: 'text', id: 'quick-add', autocomplete: 'off', maxlength: 400,
    placeholder: `Add ${inSentence(plural(spec.label))}: type a name and press Enter`,
    'aria-label': `Name of a new ${inSentence(spec.label)}`,
    // Kept with the list, so a redraw or a look at another page does not lose half a name.
    value: view.draft,
    onInput: () => { view.draft = input.value; },
  });
  const submit = async () => {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    if (needsMore.length || !hasName) { actions.onAddForm(spec.name, { name }); return; }
    // Emptied at once: the next name can be typed while this one is being saved.
    input.value = '';
    view.draft = '';
    input.focus();
    if (await actions.onQuickAdd(name) || view.draft) return;
    view.draft = name; // refused: give the name back
    const box = document.getElementById('quick-add');
    if (box) box.value = name;
  };
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); submit(); } });
  return h('div', { class: 'quick-add' }, [
    h('span', { class: 'quick-plus', 'aria-hidden': 'true', text: '+' }),
    input,
    h('button', { class: 'btn', id: 'quick-add-go', text: 'Add', onClick: submit }),
    h('button', { class: 'btn subtle', id: 'quick-add-form', text: 'With details…', onClick: () => actions.onAddForm(spec.name, { name: input.value.trim() }) }),
  ]);
}

function emptyList(spec) {
  if (!spec) return h('div', { class: 'empty-state' }, [h('h3', { text: 'Nothing here yet' }), h('p', { text: 'Pick a type on the left to add the first one.' })]);
  return h('div', { class: 'empty-state' }, [
    h('h3', { text: `No ${inSentence(plural(spec.label))} yet` }),
    spec.description ? h('p', { text: spec.description }) : null,
    h('p', { text: 'Type a name above and press Enter. Everything else can be filled in later.' }),
  ]);
}
