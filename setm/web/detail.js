// The details panel: one element, what it is linked to, and what is missing.
// The same panel opens beside a list and beside the map.

import { formatValue, h } from './forms.js';
import { accepts, countOf, keyProperty, questionRank, wording } from './model.js';

const HEADINGS = { why: 'Why', what: 'What', how: 'How', who: 'Who', when: 'When', where: 'Where', other: 'Other links' };

/**
 * @param data     {trace: GET /api/nodes/{id}/trace, ontology, gaps: [rule]}
 * @param actions  {onOpen, onClose, onEdit, onSet, onLink(id, preset), onEditLink(edgeId, id), onUnlink(edgeId),
 *                  onTrace, onReport, onDelete}
 */
export function renderDetails(container, { trace, ontology, gaps }, actions) {
  const { node } = trace;
  const spec = ontology.node_types[node.type] || { label: node.type, properties: {} };
  const key = keyProperty(ontology, spec);
  const samePage = container.dataset.id === node.id;
  const scroll = samePage ? container.scrollTop : 0;
  const opened = samePage
    ? new Set([...container.querySelectorAll('details[open]')].map((d) => d.dataset.part)) : new Set();
  container.dataset.id = node.id;
  const folded = (part, title, children) => h('details', { class: 'fold', 'data-part': part, open: opened.has(part) }, [
    h('summary', { text: title }), ...children,
  ]);

  /** Links that say the same go together, and only the first of them says it out loud. */
  const said = (items) => {
    const lines = items.map((item) => ({
      item, says: wording(ontology.edge_types[item.relation], item.direction === 'outgoing' ? 'out' : 'in') || item.relation_label,
    })).sort((a, b) => a.says.localeCompare(b.says) || a.item.node.label.localeCompare(b.item.node.label, undefined, { numeric: true }));
    lines.forEach((line, i) => { line.again = i > 0 && lines[i - 1].says === line.says; });
    return lines;
  };

  const head = h('div', { class: 'det-head' }, [
    h('div', { class: 'det-top' }, [
      h('span', { class: 'insp-type' }, [h('i', { class: 'swatch', style: `background:${spec.color}` }), spec.label]),
      h('button', { class: 'btn btn-icon subtle', id: 'details-close', title: 'Close (Esc)', 'aria-label': 'Close details', text: '×', onClick: actions.onClose }),
    ]),
    h('h2', { class: 'det-name', text: node.label }),
    node.properties.description ? h('p', { class: 'det-desc', text: node.properties.description }) : null,
    key ? h('label', { class: 'det-key' }, [
      h('span', { text: key.label }),
      h('select', { id: 'details-key', onChange: (event) => actions.onSet(node.id, key.name, event.target.value || null) }, [
        h('option', { value: '', text: '—' }),
        ...key.values.map((v) => h('option', { value: v, text: v.replace(/_/g, ' '), selected: v === node.properties[key.name] })),
      ]),
    ]) : null,
    h('div', { class: 'insp-actions' }, [
      h('button', { class: 'btn btn-primary', id: 'details-link', text: '+ Add link', onClick: () => actions.onLink(node.id) }),
      h('button', { class: 'btn', id: 'details-edit', text: 'Edit', onClick: () => actions.onEdit(node.id) }),
      h('button', { class: 'btn', id: 'details-trace', text: 'Trace to…', title: 'See how this connects to another element', onClick: () => actions.onTrace(node.id) }),
      h('button', { class: 'btn', id: 'details-report', text: 'Report…', onClick: () => actions.onReport(node.id) }),
      h('button', { class: 'btn btn-danger', id: 'details-delete', text: 'Delete', onClick: () => actions.onDelete(node.id) }),
    ]),
  ]);

  const parts = [head];
  if (gaps.length) {
    parts.push(h('div', { class: 'det-gaps' }, [
      h('div', { class: 'section-title', text: 'Missing' }),
      ...gaps.map((rule) => h('button', {
        class: 'gap-row', 'data-relation': rule.relation,
        onClick: () => actions.onLink(node.id, { relation: rule.relation, direction: rule.direction }),
      }, [h('span', { text: sentenceCase(rule.message) }), h('span', { class: 'gap-fix', text: 'Add' })])),
    ]));
  }

  const groups = Object.entries(trace.questions || {}).sort((a, b) => questionRank(a[0]) - questionRank(b[0]));
  const total = groups.reduce((sum, [, items]) => sum + items.length, 0);
  parts.push(h('div', { class: 'section-title', text: total ? `Links (${total})` : 'Links' }));
  if (!total) parts.push(h('p', { class: 'muted small', text: 'Not linked to anything yet.' }));
  for (const [question, items] of groups) {
    parts.push(h('div', { class: 'rel-group' }, [
      h('div', { class: 'rel-question', text: HEADINGS[question] || question }),
      ...said(items).map(({ item, says, again }) => {
        return h('div', { class: 'rel-item', 'data-edge': item.edge_id }, [
          h('span', { class: `rel-verb${again ? ' again' : ''}`, text: says }),
          h('button', { class: 'rel-target', text: item.node.label, title: item.node.type_label, onClick: () => actions.onOpen(item.node.id) }),
          h('span', { class: 'rel-acts' }, [
            h('button', { class: 'rel-act rel-edit', text: '✎', title: 'Change this link', 'aria-label': `Change the link to ${item.node.label}`, onClick: () => actions.onEditLink(item.edge_id, node.id) }),
            h('button', { class: 'rel-act rel-del', text: '×', title: 'Remove this link', 'aria-label': `Remove the link to ${item.node.label}`, onClick: () => actions.onUnlink(item.edge_id) }),
          ]),
        ]);
      }),
    ]));
  }

  const ideas = suggestions(trace, ontology, spec, new Set(gaps.map((g) => g.relation)));
  if (ideas.length) {
    parts.push(folded('ideas', 'Other links you could add', [
      h('p', { class: 'muted small', text: 'Optional: questions this kind of element can also answer.' }),
      h('div', { class: 'chip-row' }, ideas.map((idea) => h('button', {
        class: 'chip', text: idea.wording,
        onClick: () => actions.onLink(node.id, { relation: idea.relation, direction: idea.direction }),
      }))),
    ]));
  }

  const properties = h('dl', { class: 'prop-grid' });
  for (const property of Object.values(spec.properties || {})) {
    const value = node.properties[property.name];
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) continue;
    if (['name', 'description', key?.name].includes(property.name)) continue; // already above
    properties.append(h('dt', { text: property.label }), h('dd', { text: formatValue(value) }));
  }
  if (properties.children.length) parts.push(h('div', { class: 'section-title', text: 'Details' }), properties);

  parts.push(folded('impact', 'If this changes', [
    h('p', { class: 'muted small', text: `${countOf(trace.downstream.length, 'Element')} within two steps follow from it; it builds on ${trace.upstream.length}.` }),
  ]));
  const provenance = trace.provenance || {};
  const when = (stamp) => (stamp ? new Date(stamp).toLocaleString() : '—');
  parts.push(folded('history', 'History', [
    h('dl', { class: 'prop-grid' }, [
      h('dt', { text: 'Created' }), h('dd', { text: `${when(provenance.created_at)} by ${provenance.created_by}` }),
      h('dt', { text: 'Last changed' }), h('dd', { text: `${when(provenance.updated_at)} by ${provenance.updated_by}` }),
      h('dt', { text: 'Times saved' }), h('dd', { text: provenance.revision }),
      h('dt', { text: 'Came from' }), h('dd', { text: provenance.source }),
      h('dt', { text: 'ID' }), h('dd', { class: 'mono', text: node.id }),
    ]),
  ]));

  container.replaceChildren(...parts);
  container.scrollTop = scroll;
}

/** Links the ontology would allow for a question nothing answers yet, apart from the ones already flagged. */
function suggestions(trace, ontology, spec, flagged) {
  const ideas = [];
  for (const relations of Object.values(trace.completeness?.missing || {})) {
    for (const relation of relations) {
      if (flagged.has(relation)) continue;
      const edge = ontology.edge_types[relation];
      if (!edge) continue;
      const direction = accepts(ontology, edge.domain, spec.name) ? 'out' : 'in';
      ideas.push({ relation, direction, wording: wording(edge, direction) });
    }
  }
  return ideas;
}

function sentenceCase(text) { return text.charAt(0).toUpperCase() + text.slice(1); }
