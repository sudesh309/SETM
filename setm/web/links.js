// Making and changing links, as a sentence: this element -- "is verified by" -- that one.
//
// The dialog starts from one element and offers what can be said about it in
// either direction, so nobody has to know which way an arrow points. If the
// other element does not exist yet it is created from the same box.

import { buildPropertyForm, elementPicker, h, readPropertyForm } from './forms.js';
import { inSentence, linkOptions, uniqueEnds, wording } from './model.js';

const HEADINGS = { why: 'Why', what: 'What', how: 'How', who: 'Who', when: 'When' };

/** The link that must give way if ``typeName`` is to run from source to target, or null. */
export function blockingEdge(ontology, edges, { relation, source, target, exceptId = null }) {
  const unique = uniqueEnds(ontology.edge_types[relation]);
  return edges.find((e) => e.type === relation && e.id !== exceptId
    && !(e.source === source && e.target === target)
    && ((unique.source && e.source === source) || (unique.target && e.target === target))) || null;
}

/**
 * Build the dialog's content.
 *
 * @param context  {ontology, nodes, edges, nodesById}
 * @param start    {fromId, relation, direction, toId, edge}  edge: change this one instead of adding
 * @returns {{element, title, confirmLabel, submit() => {kind, ...}}}
 *   submit says what to do, and leaves doing it to the caller:
 *   {kind: 'create', body} | {kind: 'update', id, body, replaced} | {kind: 'create-node', body}
 */
export function buildLinkDialog({ ontology, nodes, edges, nodesById }, start) {
  const from = nodesById.get(start.fromId);
  const editing = start.edge || null;
  const fixedOther = start.toId ? nodesById.get(start.toId) : null;
  const options = linkOptions(ontology, from.type, fixedOther?.type);
  let other = null; // {id} for an existing element, {create, type} for a new one

  let initial = options[0];
  if (editing) {
    const direction = editing.source === from.id ? 'out' : 'in';
    initial = options.find((o) => o.relation === editing.type && o.direction === direction)
      || options.find((o) => o.relation === editing.type) || initial;
    other = { id: direction === 'out' ? editing.target : editing.source };
  } else if (start.relation) {
    initial = options.find((o) => o.relation === start.relation && (!start.direction || o.direction === start.direction))
      || options.find((o) => o.relation === start.relation) || initial;
  }
  if (fixedOther) other = { id: fixedOther.id };

  if (!options.length) {
    return {
      element: h('p', { text: `${from.label} cannot be linked to anything yet: this project has no relation for ${inSentence(from.type_label)} elements. Add one under Types & relations.` }),
      title: 'Add a link', confirmLabel: 'Close', submit: () => null,
    };
  }

  // ---- "is verified by"
  const verb = h('select', { id: 'link-verb', 'aria-label': 'How they are linked' });
  const groups = new Map();
  for (const option of options) {
    if (!groups.has(option.question)) groups.set(option.question, []);
    groups.get(option.question).push(option);
  }
  for (const [question, members] of groups) {
    verb.append(h('optgroup', { label: HEADINGS[question] || 'Other' }, members.map((option) => h('option', {
      value: option.key, selected: option === initial,
      text: `${option.wording} (${typeNames(option.otherTypes)})`,
    }))));
  }
  const current = () => options.find((o) => o.key === verb.value);
  function typeNames(names) {
    const labels = names.map((n) => inSentence(ontology.node_types[n].label));
    return labels.length > 3 ? `${labels.slice(0, 3).join(', ')}…` : labels.join(' or ');
  }

  // ---- the other element
  const chosen = h('div', { class: 'link-chosen', id: 'link-chosen' });
  const note = h('p', { class: 'help link-note', id: 'link-note' });
  const help = h('p', { class: 'help' });
  const fieldHost = h('div', { class: 'link-fields' });

  const ends = (option, otherId) => (option.direction === 'out'
    ? { source: from.id, target: otherId } : { source: otherId, target: from.id });
  const already = (option, otherId) => edges.some((e) => {
    const pair = ends(option, otherId);
    return e.type === option.relation && e.source === pair.source && e.target === pair.target && e.id !== editing?.id;
  });

  const picker = elementPicker({
    id: 'link-other', inline: true, placeholder: 'Search, or type a new name…',
    items: () => {
      const option = current();
      return nodes.filter((n) => n.id !== from.id && option.otherTypes.includes(n.type)).map((n) => {
        const linked = already(option, n.id);
        return { ...n, disabled: linked, note: linked ? 'already linked' : n.type_label };
      }).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    },
    extras: (query, matches) => {
      if (!query || editing || matches.some((m) => m.label.toLowerCase() === query.toLowerCase())) return [];
      return current().otherTypes.slice(0, 4).map((type) => ({
        text: `+ Create ${inSentence(ontology.node_types[type].label)} “${query}”`,
        onPick: () => { other = { create: query, type }; update(); },
      }));
    },
    onPick: (item) => { other = { id: item.id }; update(); },
  });

  function update() {
    const option = current();
    const spec = ontology.edge_types[option.relation];
    if (other?.id && !option.otherTypes.includes(nodesById.get(other.id)?.type)) other = null;
    if (other?.create && !option.otherTypes.includes(other.type)) other = null;
    help.textContent = spec.description || '';

    const target = other?.id ? nodesById.get(other.id) : null;
    chosen.replaceChildren(...(other ? [
      h('span', { class: 'link-from', text: from.label }), ' ', h('em', { text: option.wording }), ' ',
      h('strong', { text: target ? target.label : `${other.create} (new)` }),
    ] : [h('span', { class: 'muted', text: 'Choose what to link to.' })]));

    const blocking = other?.id && !editing
      ? blockingEdge(ontology, edges, { relation: option.relation, ...ends(option, other.id) })
      : !editing && blockingEdge(ontology, edges, { relation: option.relation, ...ends(option, '') });
    if (blocking && other) {
      const [a, b] = [nodesById.get(blocking.source), nodesById.get(blocking.target)];
      note.textContent = `Only one is allowed, so this replaces: ${a?.label} ${spec.label} ${b?.label}.`;
    } else if (blocking) {
      const has = blocking.source === from.id ? blocking.target : blocking.source;
      note.textContent = `Now: ${nodesById.get(has)?.label}. Choosing another replaces it.`;
    } else note.textContent = '';

    if (fieldHost.dataset.relation !== option.relation) {
      fieldHost.dataset.relation = option.relation;
      const values = editing && editing.type === option.relation ? editing.properties : {};
      const count = Object.keys(spec.properties || {}).length;
      fieldHost.replaceChildren(count ? h('details', { class: 'more-fields', open: Boolean(editing) }, [
        h('summary', { text: `About this link (${count})` }), buildPropertyForm({ properties: spec.properties }, values, { fresh: !editing || editing.type !== option.relation }),
      ]) : '');
    }
  }
  verb.addEventListener('change', () => { update(); picker.refresh(); });

  const element = h('div', { class: 'link-dialog' }, [
    h('div', { class: 'link-sentence' }, [h('strong', { text: from.label }), verb]),
    help,
    fixedOther && !editing ? null : picker.element,
    chosen,
    note,
    fieldHost,
  ]);
  if (other?.id) picker.set(nodesById.get(other.id));
  update();

  return {
    element,
    title: editing ? 'Change this link' : 'Add a link',
    confirmLabel: editing ? 'Save' : 'Link',
    focus: fixedOther ? verb : picker.input,
    submit() {
      if (!other) throw new Error('Choose an element to link to');
      const option = current();
      const spec = ontology.edge_types[option.relation];
      const form = fieldHost.querySelector('form');
      const properties = form ? readPropertyForm(form, { properties: spec.properties }) : {};
      if (other.create) {
        // The new element is the other end; the API fills in its id.
        const mine = option.direction === 'out' ? { source: from.id } : { target: from.id };
        const blocking = blockingEdge(ontology, edges, { relation: option.relation, ...ends(option, '') });
        const link = { type: option.relation, ...mine, properties, replaces: blocking?.id };
        return { kind: 'create-node', body: { type: other.type, properties: { name: other.create }, link } };
      }
      const pair = ends(option, other.id);
      if (editing) return { kind: 'update', id: editing.id, body: { type: option.relation, ...pair, properties } };
      const blocking = blockingEdge(ontology, edges, { relation: option.relation, ...pair });
      if (blocking) return { kind: 'update', id: blocking.id, body: { ...pair, properties }, replaced: true };
      return { kind: 'create', body: { type: option.relation, ...pair, properties } };
    },
  };
}

/** Every link between two elements, to look at, change or remove. */
export function linksBetween({ ontology, edges, nodesById }, aId, bId, actions) {
  const between = edges.filter((e) => (e.source === aId && e.target === bId) || (e.source === bId && e.target === aId));
  const a = nodesById.get(aId);
  const b = nodesById.get(bId);
  return h('div', {}, [
    ...between.map((edge) => h('div', { class: 'own-item' }, [
      h('span', {}, [`${a.label} `, h('em', { text: wording(ontology.edge_types[edge.type], edge.source === aId ? 'out' : 'in') }), ` ${b.label}`]),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-small', text: 'Change', onClick: () => actions.onEdit(edge) }),
      h('button', { class: 'btn btn-small btn-danger', text: 'Remove', onClick: () => actions.onRemove(edge) }),
    ])),
    h('div', { class: 'inline-row', style: 'margin-top:12px' }, [
      h('button', { class: 'btn', text: `Open “${a.label}”`, onClick: () => actions.onOpen(aId) }),
      h('button', { class: 'btn', text: `Open “${b.label}”`, onClick: () => actions.onOpen(bId) }),
    ]),
  ]);
}
