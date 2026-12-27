// What the project's ontology means for the screens: names in the plural, how a
// relation reads from either end, which types can be linked to which.
//
// Everything here is worked out from the ontology the API sends, so a type a
// project adds for itself gets a menu entry, a list and links like any other.

/** The five questions, in the order every screen shows them. */
export const LANES = ['Why', 'What', 'How', 'Who', 'When'];

export function concreteTypes(ontology) {
  return Object.values(ontology.node_types).filter((t) => !t.abstract);
}

/** [{lane, types}] in reading order; anything outside the five goes last. */
export function typesByLane(ontology) {
  const lanes = new Map(LANES.map((lane) => [lane, []]));
  for (const type of concreteTypes(ontology)) {
    const lane = LANES.includes(type.category) ? type.category : 'Other';
    if (!lanes.has(lane)) lanes.set(lane, []);
    lanes.get(lane).push(type);
  }
  return [...lanes].filter(([, types]) => types.length).map(([lane, types]) => ({ lane, types }));
}

const IRREGULAR = { person: 'people', criterion: 'criteria', analysis: 'analyses', hypothesis: 'hypotheses' };

/** "SE activity" -> "SE activities". Only the last word changes. */
export function plural(label) {
  const words = String(label).split(' ');
  const last = words.pop();
  const lower = last.toLowerCase();
  let many;
  if (IRREGULAR[lower]) many = last[0] + IRREGULAR[lower].slice(1);
  else if (/[^aeiou]y$/i.test(last)) many = `${last.slice(0, -1)}ies`;
  else if (/(s|x|z|ch|sh)$/i.test(last)) many = `${last}es`;
  else many = `${last}s`;
  return [...words, many].join(' ');
}

/** A label inside a sentence: "Requirement" -> "requirement", "SE activity" stays. */
export function inSentence(label) {
  const text = String(label);
  return /^[A-Z][A-Z0-9]/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

export function countOf(count, label) {
  return `${count} ${inSentence(count === 1 ? label : plural(label))}`;
}

/** The property a list shows beside the name: a status if there is one. */
export function keyProperty(ontology, spec) {
  const properties = spec?.properties || {};
  const own = properties[`${spec?.name?.toLowerCase()}_status`];
  const general = properties[ontology.roles?.status_property || 'status'];
  const other = Object.values(properties).find((p) => p.type === 'enum' && p.name !== (ontology.roles?.weight_property || 'weight'));
  return [own, general, other].find((p) => p?.type === 'enum') || null;
}

/** Does a relation end that allows ``allowed`` accept this type (or a parent of it)? */
export function accepts(ontology, allowed, typeName) {
  if (!allowed?.length || allowed.includes('*')) return true;
  const seen = new Set();
  let current = typeName;
  while (current && !seen.has(current)) {
    if (allowed.includes(current)) return true;
    seen.add(current);
    current = ontology.node_types[current]?.extends;
  }
  return false;
}

/**
 * How a relation reads starting from one end. A relation with no reverse
 * wording of its own reads "... mitigates this", which is still a sentence.
 */
export function wording(spec, direction) {
  if (!spec) return '';
  if (direction === 'out') return spec.label;
  return spec.inverse_label || `… ${spec.label} this`;
}

const QUESTION_ORDER = ['why', 'what', 'how', 'who', 'when'];

export function questionRank(question) {
  const index = QUESTION_ORDER.indexOf(question);
  return index === -1 ? QUESTION_ORDER.length : index;
}

/**
 * Every way an element of this type can be linked, from its own side:
 * [{key, relation, direction, wording, question, otherTypes}].
 */
export function linkOptions(ontology, typeName, otherType = null) {
  const types = concreteTypes(ontology);
  const options = [];
  for (const spec of Object.values(ontology.edge_types)) {
    const symmetric = wording(spec, 'out') === wording(spec, 'in');
    for (const direction of ['out', 'in']) {
      const [mine, other] = direction === 'out' ? [spec.domain, spec.range] : [spec.range, spec.domain];
      if (!accepts(ontology, mine, typeName)) continue;
      // "Exchanges data with" says the same from both sides: offer it once.
      if (symmetric && direction === 'in' && accepts(ontology, spec.domain, typeName)) continue;
      const otherTypes = types.filter((t) => accepts(ontology, other, t.name)).map((t) => t.name);
      if (!otherTypes.length || (otherType && !otherTypes.includes(otherType))) continue;
      options.push({
        key: `${spec.name}|${direction}`,
        relation: spec.name,
        direction,
        wording: wording(spec, direction),
        question: spec.question || 'other',
        otherTypes,
      });
    }
  }
  return options.sort((a, b) => questionRank(a.question) - questionRank(b.question));
}

/** Can each end of this relation take part only once? */
export function uniqueEnds(spec) {
  const cardinality = spec?.cardinality || '';
  return {
    source: cardinality === 'one_to_one' || cardinality === 'many_to_one',
    target: cardinality === 'one_to_one' || cardinality === 'one_to_many',
  };
}

/** Where an element stands in the programme's own order (its gate number), or null. */
export function orderOf(ontology, node) {
  const value = node?.properties?.[ontology.roles?.sequence_property || 'sequence'];
  return typeof value === 'number' ? value : null;
}

/** In programme order where there is one, otherwise by name -- with 2 before 10. */
export function compareElements(ontology, a, b) {
  const [x, y] = [orderOf(ontology, a) ?? Infinity, orderOf(ontology, b) ?? Infinity];
  return (x === y ? 0 : x - y) || a.label.localeCompare(b.label, undefined, { numeric: true });
}
