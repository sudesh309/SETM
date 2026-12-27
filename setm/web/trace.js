// The Trace page: how two elements connect, and which of one type are covered
// by which of another.

import { elementPicker, h } from './forms.js';
import { compareElements, countOf, inSentence, plural, typesByLane, wording } from './model.js';
import { pageHead } from './views.js';

const MAX_ROWS = 200;
const MAX_COLUMNS = 100;

// ------------------------------------------------------------- connections
/**
 * @param state   {fromId, toId, result: GET /api/paths or null, shown}
 * @param actions {onPick(which, id), onSwap(), onOpen(id), onMore()}
 */
export function renderConnections(container, { ontology, nodes, nodesById, from, to, result, shown }, actions) {
  const items = () => [...nodes].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const box = (which, label, id) => {
    const picker = elementPicker({ id: `trace-${which}`, placeholder: 'Type to search…', items, onPick: (item) => actions.onPick(which, item.id) });
    if (id) picker.set(nodesById.get(id));
    return h('div', { class: 'form-field' }, [h('label', { for: `trace-${which}`, text: label }), picker.element]);
  };

  container.replaceChildren(
    pageHead('How are these connected?', 'Pick two elements to see every way one leads to the other, shortest first. Links are followed in both directions.'),
    h('div', { class: 'trace-pick' }, [
      box('from', 'From', from),
      h('button', { class: 'btn btn-icon', id: 'trace-swap', title: 'Swap', 'aria-label': 'Swap the two', text: '⇄', onClick: actions.onSwap }),
      box('to', 'To', to),
    ]),
  );
  if (!result) {
    container.append(h('div', { class: 'empty-state' }, [
      h('p', { text: from || to ? 'Now pick the other element.' : 'For example: from a requirement to a milestone, to see which gate it is proven at.' }),
    ]));
    return;
  }
  const a = nodesById.get(from);
  const b = nodesById.get(to);
  if (!result.paths.length) {
    container.append(h('div', { class: 'card', id: 'trace-none' }, [
      h('h3', { style: 'margin-top:0', text: 'Not connected' }),
      h('p', { class: 'muted', text: `Nothing leads from ${a.label} to ${b.label} within six steps.` }),
    ]));
    return;
  }

  const shortest = result.paths[0].length;
  container.append(h('p', { class: 'trace-summary', id: 'trace-summary' }, [
    h('strong', { text: shortest === 1 ? 'Directly linked.' : `Connected in ${shortest} steps.` }),
    ` ${result.truncated ? `The ${result.paths.length} shortest ways are listed; there are more.` : `${result.paths.length} way${result.paths.length === 1 ? '' : 's'} in all.`}`,
  ]));
  for (const path of result.paths.slice(0, shown)) {
    const chain = h('div', { class: 'trace-chain' });
    path.nodes.forEach((node, index) => {
      if (index) {
        const edge = path.edges[index - 1];
        const out = edge.source === path.nodes[index - 1].id;
        chain.append(h('span', { class: 'trace-verb', text: wording(ontology.edge_types[edge.type], out ? 'out' : 'in') || edge.wording }));
      }
      chain.append(h('button', {
        class: 'trace-node', style: `--card-colour:${node.color}`, title: node.type_label, onClick: () => actions.onOpen(node.id),
      }, [h('span', { class: 'trace-type', text: node.type_label }), h('span', { text: node.label })]));
    });
    container.append(h('div', { class: 'card trace-card' }, [
      h('div', { class: 'trace-steps muted', text: `${path.length} step${path.length === 1 ? '' : 's'}` }), chain,
    ]));
  }
  const rest = result.paths.length - shown;
  if (rest > 0) container.append(h('button', { class: 'btn', id: 'trace-more', text: `Show ${rest} longer way${rest === 1 ? '' : 's'}`, onClick: actions.onMore }));
}

// ---------------------------------------------------------------- coverage
/**
 * @param data    {ontology, nodesById, grid: GET /api/coverage, relation, uncoveredOnly, text}
 * @param actions {onTypes(rows, columns), onRelation(relation or ''), onUncovered(bool), onText(text),
 *                 onCell(rowId, columnId, links), onOpen(id), onList(type)}
 */
export function renderCoverage(container, { ontology, nodesById, grid, relation, uncoveredOnly, text }, actions) {
  const label = (type) => ontology.node_types[type]?.label || type;
  const typeSelect = (id, value, allowed, onChange) => h('select', { id, onChange: (event) => onChange(event.target.value) },
    typesByLane(ontology).map(({ lane, types }) => {
      const members = types.filter((t) => allowed.includes(t.name));
      return members.length ? h('optgroup', { label: lane }, members.map((t) => h('option', {
        value: t.name, text: plural(t.label), selected: t.name === value,
      }))) : null;
    }));
  const rowTypes = Object.keys(grid.choices).filter((t) => grid.choices[t].length);
  const needle = text.trim().toLowerCase();
  const matching = grid.rows.filter((r) => (!uncoveredOnly || !r.links) && (!needle || r.label.toLowerCase().includes(needle)));
  const inOrder = (items) => [...items].sort((a, b) => compareElements(ontology, nodesById.get(a.id) || a, nodesById.get(b.id) || b));
  const rows = inOrder(matching).slice(0, MAX_ROWS);
  let columns = inOrder(grid.columns);
  if (columns.length > MAX_COLUMNS) {
    // Not all fit: the ones linked to a row on show come first.
    const shown = new Set(rows.map((r) => r.id));
    const linked = new Set(grid.cells.filter((c) => shown.has(c.row)).map((c) => c.column));
    const chosen = new Set([...columns].sort((a, b) => linked.has(b.id) - linked.has(a.id)).slice(0, MAX_COLUMNS));
    columns = columns.filter((c) => chosen.has(c));
  }
  const typing = document.activeElement?.id === 'coverage-filter';

  const total = grid.rows.length;
  const percent = total ? Math.round((100 * grid.covered_rows) / total) : 0;
  const says = grid.relations.filter((r) => r.counted).map((r) => r.label);

  container.replaceChildren(
    pageHead('What is covered?', 'Each row is one element; a mark shows it is directly linked to the one above. Click an empty square to link the two, or a mark to see the link.'),
    h('div', { class: 'coverage-bar' }, [
      h('label', { class: 'coverage-pick' }, [h('span', { text: 'Rows' }),
        typeSelect('coverage-rows', grid.row_type, rowTypes, (type) => actions.onTypes(type, grid.choices[type].includes(grid.column_type) ? grid.column_type : grid.choices[type][0]))]),
      h('label', { class: 'coverage-pick' }, [h('span', { text: 'Columns' }),
        typeSelect('coverage-columns', grid.column_type, grid.choices[grid.row_type], (type) => actions.onTypes(grid.row_type, type))]),
      grid.relations.length > 1 ? h('label', { class: 'coverage-pick' }, [h('span', { text: 'Linked by' }), h('select', {
        id: 'coverage-relation', onChange: (event) => actions.onRelation(event.target.value),
      }, [
        h('option', { value: '', text: 'any link' }),
        ...[...new Map(grid.relations.map((r) => [r.type, r])).values()].map((r) => h('option', { value: r.type, text: r.label, selected: r.type === relation })),
      ])]) : null,
      h('span', { class: 'spacer' }),
      h('input', {
        type: 'search', id: 'coverage-filter', class: 'coverage-filter', placeholder: `Filter ${inSentence(plural(label(grid.row_type)))}…`, value: text,
        'aria-label': 'Filter the rows', onInput: (event) => actions.onText(event.target.value),
      }),
      h('button', {
        class: `chip${uncoveredOnly ? ' on' : ''}`, id: 'coverage-uncovered', 'aria-pressed': String(uncoveredOnly),
        text: `Only uncovered (${total - grid.covered_rows})`, onClick: () => actions.onUncovered(!uncoveredOnly),
      }),
    ]),
  );

  if (!total || !grid.columns.length) {
    const missing = !total ? grid.row_type : grid.column_type;
    container.append(h('div', { class: 'empty-state' }, [
      h('h3', { text: `No ${inSentence(plural(label(missing)))} yet` }),
      h('button', { class: 'btn', text: `Add ${inSentence(plural(label(missing)))}`, onClick: () => actions.onList(missing) }),
    ]));
    return;
  }

  container.append(h('div', { class: 'coverage-summary', id: 'coverage-summary' }, [
    h('strong', { text: `${grid.covered_rows} of ${countOf(total, label(grid.row_type))}` }),
    ` ${grid.covered_rows === 1 ? 'is' : 'are'} linked to ${inSentence(plural(label(grid.column_type)))} (${percent}%)`,
    h('span', { class: 'muted', text: ` · ${says.join(', ')}` }),
  ]));

  const cells = new Map(grid.cells.map((c) => [`${c.row}\n${c.column}`, c.links]));
  const head = h('tr', {}, [
    h('th', { class: 'coverage-corner', text: label(grid.row_type) }),
    ...columns.map((c) => h('th', { class: `coverage-col${c.links ? '' : ' none'}`, title: `${c.label} — ${countOf(c.links, 'link')}` }, [
      h('button', { onClick: () => actions.onOpen(c.id), text: c.label }),
    ])),
    h('th', { class: 'coverage-total', text: 'Links' }),
  ]);
  const body = h('tbody', {}, rows.map((r) => h('tr', { class: r.links ? '' : 'uncovered', 'data-row': r.id }, [
    h('th', { scope: 'row', title: r.label }, [h('button', { onClick: () => actions.onOpen(r.id), text: r.label })]),
    ...columns.map((c) => {
      if (r.id === c.id) return h('td', { class: 'self' });
      const links = cells.get(`${r.id}\n${c.id}`);
      const what = links ? links.map((l) => `${r.label} ${l.label} ${c.label}`).join('\n') : `Link ${r.label} to ${c.label}`;
      return h('td', { class: links ? 'filled' : 'blank' }, [h('button', {
        title: what, 'aria-label': what, 'data-column': c.id, text: links ? (links.length > 1 ? links.length : '●') : '+',
        onClick: () => actions.onCell(r.id, c.id, links || []),
      })]);
    }),
    h('td', { class: 'coverage-total', text: r.links }),
  ])));
  container.append(h('div', { class: 'coverage-scroll' }, [h('table', { class: 'coverage-table' }, [h('thead', {}, [head]), body])]));
  if (!rows.length) container.append(h('p', { class: 'muted', text: uncoveredOnly && !needle ? 'Everything is covered.' : 'Nothing matches this filter.' }));

  const cut = [
    matching.length > rows.length ? `the first ${rows.length} of ${matching.length} rows` : '',
    grid.columns.length > columns.length ? `${columns.length} of ${grid.columns.length} columns, the linked ones first` : '',
  ].filter(Boolean);
  if (cut.length) container.append(h('p', { class: 'setting-warn', id: 'coverage-cut', text: `Showing ${cut.join(' and ')}. Filter the rows to see others. The totals count everything.` }));
  if (typing) {
    const field = document.getElementById('coverage-filter');
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }
}
