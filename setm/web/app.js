// Application controller: what is open, where we are, and every change made.
//
// The screens live in their own files and only draw what they are given. This
// file holds the state, moves between places, sends changes to the server, and
// offers to undo them.

import { api, download, setToken } from './api.js';
import { buildPropertyForm, elementPicker, essentialFields, h, readPropertyForm } from './forms.js';
import { MapView } from './map.js';
import { renderNav, REPORT_TABS, tabRow } from './nav.js';
import { forgetLists, listState, renderList } from './lists.js';
import { renderDetails } from './detail.js';
import { buildLinkDialog, linksBetween } from './links.js';
import { renderConnections, renderCoverage } from './trace.js';
import {
  downloadLink, renderKpis, renderMilestones, renderSettings, renderSystem, renderTools, renderWorkload,
} from './views.js';
import { nextSteps, renderOverview, topRisks } from './overview.js';
import { buildProjectForm, renderHome } from './home.js';
import { elementTypeForm, relationForm, renderOntologies } from './ontologies.js';
import {
  concreteTypes, countOf, inSentence, keyProperty, orderOf, plural, questionRank, typesByLane,
} from './model.js';
import {
  closeModal, modalError, modalOpen, openModal, restoreTheme, toast, toggleTheme, withdrawUndoOffers,
} from './ui.js';

const state = {
  ontology: null,
  project: null,
  graph: { nodes: [], edges: [] },
  nodesById: new Map(),
  gaps: { rules: [], byNode: new Map() },
  selectedId: null,
  view: 'home',
  arg: null,
  dirty: false,
  projectOpen: false,
  history: { undo: null, redo: null },
  ontologyTab: 'project',
  compareShowAll: false,
  trace: null,
  mapFilter: null,
};

/** Where the Trace page and the map filter start in a freshly opened project. */
function resetWork() {
  state.selectedId = null;
  state.trace = { from: null, to: null, result: null, shown: 5, rows: '', columns: '', relation: '', uncoveredOnly: false, text: '' };
  state.mapFilter = { text: '', types: new Set(), questions: new Set(), weights: new Set(), relation: '' };
  forgetLists();
}
resetWork();

const el = (id) => document.getElementById(id);
let mapView;
let search;

/** Places that make sense with no project open. */
const WITHOUT_PROJECT = new Set(['projects', 'settings']);
const VIEWS = new Set(['projects', 'home', 'list', 'map', 'trace', 'reports', 'types', 'system', 'settings']);

// --------------------------------------------------------------------- init
async function boot() {
  restoreTheme();
  window.addEventListener('setm:error', (event) => toast(event.detail, 'error'));
  wireChrome();
  mapView = new MapView(el('map'), {
    onSelect: (id) => select(id),
    onClear: () => select(null),
  });

  try {
    const health = await refreshHeader();
    if (health.project_open) {
      await loadProject();
      const { view, arg, id } = readAddress();
      await go(view || 'home', arg, { id, record: 'replace' });
    } else {
      await go('projects', null, { record: 'replace' });
    }
  } catch (error) {
    toast(error.message, 'error');
  }
}

/** Read everything the page works from for the open project. */
async function loadProject() {
  // Nothing drawn for the last project may be clicked while this one loads.
  for (const page of ['projects', 'home', 'types', 'trace', 'reports', 'settings', 'system']) el(`${page}-body`).replaceChildren();
  state.ontology = await api.ontology();
  await refreshGraph();
}

async function refreshHeader() {
  const health = await api.health();
  state.projectOpen = Boolean(health.project_open);
  document.body.classList.toggle('no-project', !state.projectOpen);
  state.serverRevision = health.graph?.revision;
  state.history = health.history || { undo: null, redo: null };
  showHistory();
  if (!state.projectOpen) {
    state.project = null;
    el('project-name').textContent = 'No project open';
    el('project-meta').textContent = '';
    document.title = 'SETM';
    setDirty(false);
    return health;
  }
  const project = state.project = await api.project();
  el('project-name').textContent = project.name || 'Untitled project';
  el('project-meta').textContent = [project.programme, project.phase ? `phase ${project.phase}` : ''].filter(Boolean).join(' · ');
  document.title = `${project.name || 'Untitled project'} — SETM`;
  setDirty(health.unsaved_changes);
  return health;
}

async function refreshGraph() {
  const [graph] = await Promise.all([api.graph({ limit: 8000 }), refreshGaps()]);
  state.graph = graph;
  indexGraph();
}

async function refreshGaps() {
  const { rules, gaps } = await api.gaps();
  const byRelation = new Map(rules.map((rule) => [rule.relation, rule]));
  state.gaps = {
    rules,
    byNode: new Map(Object.entries(gaps).map(([id, relations]) => [id, relations.map((r) => byRelation.get(r))])),
  };
}

async function refreshAll() {
  await Promise.all([refreshGraph(), refreshHeader()]);
}

function indexGraph() {
  state.nodesById = new Map(state.graph.nodes.map((n) => [n.id, n]));
  state.links = new Map();
  for (const edge of state.graph.edges) {
    for (const end of [edge.source, edge.target]) state.links.set(end, (state.links.get(end) || 0) + 1);
  }
  state.searchText = null;
}

// ------------------------------------------------------------ getting around
// Each place has an address (#list/Requirement/req-12), so the browser's Back
// button, a reload and a bookmark all do what people expect.

function readAddress() {
  const [view, arg, id] = window.location.hash.slice(1).split('/').map(decodeURIComponent);
  return VIEWS.has(view) ? { view, arg: arg || null, id: id || null } : { view: null };
}

function writeAddress(record) {
  const parts = [state.view, state.arg, ['list', 'map'].includes(state.view) ? state.selectedId : null].filter(Boolean);
  const address = `#${parts.map(encodeURIComponent).join('/')}`;
  if (address === window.location.hash) return;
  if (record === 'push') window.history.pushState(null, '', address);
  else window.history.replaceState(null, '', address);
}

/**
 * Go somewhere.
 * @param options {id: element to open there, record: 'push' | 'replace' the browser history}
 */
async function go(view, arg = null, { id = null, record = 'push' } = {}) {
  if (!state.projectOpen && !WITHOUT_PROJECT.has(view)) [view, arg, id] = ['projects', null, null];
  if (view === 'list' || view === 'map') {
    if (arg !== 'all' && !concreteTypes(state.ontology).some((t) => t.name === arg)) arg = 'all';
  } else if (view === 'reports') arg = REPORT_TABS.some(([name]) => name === arg) ? arg : 'kpi';
  else if (view === 'trace') arg = arg === 'coverage' ? 'coverage' : 'connections';
  else arg = null;

  state.view = view;
  state.arg = arg;
  state.selectedId = id && state.nodesById.has(id) ? id : null;
  writeAddress(record);
  closeMenus();
  document.body.classList.remove('nav-open');

  const section = view === 'list' || view === 'map' ? 'work' : view;
  for (const page of document.querySelectorAll('.view')) page.classList.toggle('active', page.id === `view-${section}`);
  if (state.selectedId && view === 'list') showRow(state.selectedId);
  if (view === 'map') {
    if (state.selectedId) mapView.focusId = state.selectedId;
    else mapView.reset();
  }
  await render();
  // An empty list has one thing to do in it.
  if (view === 'list' && document.querySelector('#work-list .empty-state')) el('quick-add')?.focus();
}

/** Draw the place we are in, from what is currently known. */
async function render() {
  drawNav();
  const { view, arg } = state;
  try {
    if (view === 'projects') await showProjects();
    else if (view === 'home') await showHome();
    else if (view === 'list' || view === 'map') await showWork();
    else if (view === 'trace') await showTrace();
    else if (view === 'reports') await showReport(arg);
    else if (view === 'types') await showOntologies();
    else if (view === 'settings') await showSettings();
    else if (view === 'system') await showSystem();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function drawNav() {
  const counts = new Map();
  const gapCounts = new Map();
  for (const node of state.graph.nodes) {
    counts.set(node.type, (counts.get(node.type) || 0) + 1);
    if (state.gaps.byNode.has(node.id)) gapCounts.set(node.type, (gapCounts.get(node.type) || 0) + 1);
  }
  renderNav(el('nav'), {
    ontology: state.ontology,
    counts,
    gapCounts,
    view: state.view === 'map' ? 'list' : state.view,
    arg: state.arg,
    projectOpen: state.projectOpen,
  }, (view, arg) => go(state.view === 'map' && view === 'list' ? 'map' : view, arg));
}

/** Open an element wherever that makes sense from here: search, reports and links all use this. */
async function openElement(id) {
  const node = state.nodesById.get(id);
  if (!node) { toast('That element is no longer in the project', 'error'); return; }
  const inPlace = (state.view === 'list' && (state.arg === 'all' || state.arg === node.type))
    || (state.view === 'map' && mapView.byId?.has(id));
  if (inPlace) {
    if (state.view === 'map') mapView.focus(id);
    else if (showRow(id)) await render();
    await select(id);
    document.querySelector(`#work-list tr[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  await go(state.view === 'map' ? 'map' : 'list', node.type, { id });
  document.querySelector(`#work-list tr[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
}

/** Make sure a list's filter is not hiding this element. Says whether anything changed. */
function showRow(id) {
  if (document.querySelector(`#work-list tr[data-id="${CSS.escape(id)}"]`) && state.drawnList === state.arg) return false;
  const view = listState(state.arg);
  view.text = '';
  view.gapsOnly = false;
  view.mustShow = id;
  return true;
}

// ------------------------------------------------------ lists, map, details
async function showWork() {
  const { arg, view, ontology } = state;
  const spec = arg === 'all' ? null : ontology.node_types[arg];
  el('work-title').textContent = spec ? plural(spec.label) : 'All elements';
  el('work-help').textContent = spec?.description || (spec ? '' : 'Everything in the project, whatever its type.');
  const map = view === 'map';
  el('show-list').classList.toggle('on', !map);
  el('show-map').classList.toggle('on', map);
  el('show-list').setAttribute('aria-pressed', String(!map));
  el('show-map').setAttribute('aria-pressed', String(map));
  el('work-list').classList.toggle('hidden', map);
  el('work-map').classList.toggle('hidden', !map);
  if (map) drawMap(); else drawList();
  await drawDetails();
}

function drawList() {
  state.drawnList = state.arg;
  renderList(el('work-list'), {
    name: state.arg,
    ontology: state.ontology,
    nodes: state.graph.nodes,
    links: state.links,
    gaps: state.gaps.byNode,
    selectedId: state.selectedId,
    justAdded: state.justAdded,
  }, {
    onOpen: (id) => select(id),
    onQuickAdd: (name) => quickAdd(state.arg, name),
    onAddForm: (type, values) => openElementForm({ type, values }),
    onSet: setValue,
    onDelete: deleteNode,
    onFixGap: (id, rule) => openLink({ fromId: id, relation: rule.relation, direction: rule.direction }),
  });
  state.justAdded = null;
}

/** Open an element's details beside the list or map, or close them. */
async function select(id) {
  state.selectedId = id;
  writeAddress('replace');
  for (const row of document.querySelectorAll('#work-list tr.list-row')) row.classList.toggle('selected', row.dataset.id === id);
  await drawDetails();
}

async function drawDetails() {
  const panel = el('details');
  const id = state.selectedId;
  panel.classList.toggle('hidden', !id);
  if (!id) { panel.replaceChildren(); delete panel.dataset.id; panel.inert = false; return; }
  // Until the new element arrives the panel still shows the last one. Its buttons
  // must not work meanwhile: a quick click on Delete would hit the wrong element.
  if (panel.dataset.id !== id) panel.inert = true;
  let trace;
  try {
    trace = await api.trace(id, 2);
  } catch (error) {
    if (state.selectedId === id) { panel.replaceChildren(); delete panel.dataset.id; panel.inert = false; }
    toast(error.message, 'error');
    return;
  }
  if (state.selectedId !== id) return; // another click came first
  panel.inert = false;
  renderDetails(panel, { trace, ontology: state.ontology, gaps: state.gaps.byNode.get(id) || [] }, {
    onOpen: openElement,
    onClose: closeDetails,
    onEdit: (nodeId) => openElementForm({ id: nodeId }),
    onSet: setValue,
    onLink: (nodeId, preset = {}) => openLink({ fromId: nodeId, ...preset }),
    onEditLink: (edgeId, nodeId) => openLink({ fromId: nodeId, edge: state.graph.edges.find((e) => e.id === edgeId) }),
    onUnlink: deleteEdge,
    onTrace: (nodeId) => { Object.assign(state.trace, { from: nodeId, to: null, result: null }); go('trace', 'connections'); },
    onReport: openReportDialog,
    onDelete: deleteNode,
  });
}

function closeDetails() {
  const row = document.querySelector('#work-list tr.selected');
  select(null);
  if (state.view === 'map') mapView.clearFocus();
  row?.focus();
}

const WEIGHTS = ['high', 'medium', 'low'];

/** An element with no weight recorded counts as high: that is the ontology default. */
function weightOf(element) {
  const value = element.properties?.weight;
  return WEIGHTS.includes(value) ? value : 'high';
}

/** The map of a list is that list plus everything directly linked to it; "All elements" is the lot. */
function drawMap() {
  const { ontology, arg, mapFilter } = state;
  let scopeEdges = state.graph.edges;
  let scope = state.graph.nodes;
  if (arg !== 'all') {
    const isMine = (id) => state.nodesById.get(id)?.type === arg;
    scopeEdges = scopeEdges.filter((e) => isMine(e.source) || isMine(e.target));
    const near = new Set(scopeEdges.flatMap((e) => [e.source, e.target]));
    scope = scope.filter((n) => n.type === arg || near.has(n.id));
  }
  drawMapFilter(scope, scopeEdges);

  const needle = mapFilter.text.trim().toLowerCase();
  const visible = scope.filter((node) => !mapFilter.types.has(node.type) && !mapFilter.weights.has(weightOf(node))
    && (!needle || node.id === state.selectedId || searchTextOf(node).includes(needle)));
  const ids = new Set(visible.map((n) => n.id));
  const edges = scopeEdges.filter((e) => ids.has(e.source) && ids.has(e.target)
    && !mapFilter.questions.has(e.question || 'other') && (!mapFilter.relation || e.type === mapFilter.relation));
  mapView.setData(visible.map((node) => {
    const spec = ontology.node_types[node.type] || {};
    const key = keyProperty(ontology, spec);
    return {
      id: node.id,
      label: node.label,
      type: node.type,
      type_label: spec.label || node.type,
      category: spec.category || 'Other',
      color: spec.color || node.color,
      status: /status$/.test(key?.name || '') ? node.properties?.[key.name] || '' : '',
      order: orderOf(ontology, node),
    };
  }), edges.map((edge) => ({
    id: edge.id, source: edge.source, target: edge.target, label: edge.label, color: ontology.edge_types[edge.type]?.color,
  })), { total: scope.length, whole: arg === 'all' });
}

function drawMapFilter(scope, edges) {
  const filter = state.mapFilter;
  const chip = (label, set, value, className = '') => h('button', {
    class: `chip ${className}${set.has(value) ? '' : ' on'}`, 'aria-pressed': String(!set.has(value)), text: label,
    onClick: () => { if (set.has(value)) set.delete(value); else set.add(value); drawMap(); },
  });
  const present = new Map();
  for (const node of scope) present.set(node.type, (present.get(node.type) || 0) + 1);
  const relations = [...new Set(edges.map((e) => e.type))]
    .map((name) => state.ontology.edge_types[name]).filter(Boolean).sort((a, b) => a.label.localeCompare(b.label));
  const questions = [...new Set(edges.map((e) => e.question || 'other'))].sort((a, b) => questionRank(a) - questionRank(b));
  const hidden = [filter.types, filter.questions, filter.weights].some((s) => s.size) || filter.relation || filter.text;
  el('map-filter-note').textContent = hidden ? '— some elements or links are hidden' : '';

  const typing = document.activeElement?.id === 'map-find';
  const find = h('input', {
    type: 'search', id: 'map-find', placeholder: 'Name, ID or any value…', value: filter.text, 'aria-label': 'Find on the map',
    onInput: (event) => { filter.text = event.target.value; drawMap(); },
  });
  const line = (label, children) => [h('span', { class: 'field-label', text: label }), h('div', { class: 'chip-row' }, children)];
  el('map-filter-body').replaceChildren(
    ...line('Find', [find]),
    ...line('Show', typesByLane(state.ontology).flatMap(({ types }) => types).filter((t) => present.has(t.name))
      .map((t) => chip(`${plural(t.label)} ${present.get(t.name)}`, filter.types, t.name))),
    ...line('Links about', questions.map((q) => chip(q, filter.questions, q))),
    ...line('Only links that say', [h('select', {
      id: 'map-relation', onChange: (event) => { filter.relation = event.target.value; drawMap(); },
    }, [h('option', { value: '', text: 'anything' }), ...relations.map((r) => h('option', { value: r.name, text: r.label, selected: r.name === filter.relation }))])]),
    ...line('Weight', WEIGHTS.map((w) => chip(w, filter.weights, w, `weight-${w}`))),
    h('span'),
    h('button', {
      class: 'btn btn-small', id: 'map-filter-reset', text: 'Show everything', disabled: !hidden,
      onClick: () => { Object.assign(filter, { text: '', types: new Set(), questions: new Set(), weights: new Set(), relation: '' }); drawMap(); },
    }),
  );
  if (typing) { find.focus(); find.setSelectionRange(find.value.length, find.value.length); }
}

/** Everything about an element, lower-cased, for searching. Built on first use after a change. */
function searchTextOf(node) {
  if (!state.searchText) state.searchText = new Map();
  let text = state.searchText.get(node.id);
  if (text === undefined) {
    text = `${node.id} ${node.label} ${Object.values(node.properties || {}).join(' ')}`.toLowerCase();
    state.searchText.set(node.id, text);
  }
  return text;
}

// ------------------------------------------------------------- making changes
// After a single change the server has already said exactly what it did, so the
// local copy is patched instead of re-downloading the whole graph. The header
// refresh that follows reports the server's revision: if it is not the one this
// change should have produced -- another tab or person wrote in between -- the
// graph is fetched again, so the page can never fall out of step.

/** Mirrors Node.label on the server: the first non-empty naming property. */
function labelOf(properties, id) {
  for (const key of ['name', 'title', 'label', 'text']) {
    const value = properties?.[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return id;
}

function nodeBrief(node) {
  const spec = state.ontology.node_types[node.type] || {};
  return {
    id: node.id,
    type: node.type,
    type_label: spec.label || node.type,
    label: labelOf(node.properties, node.id),
    color: spec.color || '#6b7fd7',
    properties: node.properties || {},
  };
}

function edgeBrief(edge) {
  const spec = state.ontology.edge_types[edge.type] || {};
  return {
    id: edge.id,
    type: edge.type,
    label: spec.label || edge.type,
    question: spec.question || '',
    source: edge.source,
    target: edge.target,
    properties: edge.properties || {},
  };
}

function upsert(list, item) {
  const index = list.findIndex((existing) => existing.id === item.id);
  if (index >= 0) list[index] = item; else list.push(item);
}

/** Apply one change's result to the local copy, then redraw where we are. */
async function applyChange({ node, edge, deletedNode, deletedEdges = [] }) {
  const expected = (state.graph.revision ?? 0) + 1;
  if (node) upsert(state.graph.nodes, nodeBrief(node));
  if (edge) upsert(state.graph.edges, edgeBrief(edge));
  if (deletedNode) state.graph.nodes = state.graph.nodes.filter((n) => n.id !== deletedNode);
  if (deletedEdges.length) {
    const gone = new Set(deletedEdges);
    state.graph.edges = state.graph.edges.filter((e) => !gone.has(e.id));
  }
  state.graph.revision = expected;
  indexGraph();
  withdrawUndoOffers();
  await Promise.all([refreshHeader(), refreshGaps()]);
  if (state.serverRevision !== expected) await refreshGraph();
  if (state.selectedId && !state.nodesById.has(state.selectedId)) state.selectedId = null;
  writeAddress('replace');
  await render();
}

/** Say what happened and offer to take it back. */
function changed(message, change) {
  toast(message, 'success', change ? { label: 'Undo', change, onClick: () => stepHistory('undo', change) } : null);
}

async function stepHistory(direction, change = null) {
  try {
    const result = await api[direction](change);
    withdrawUndoOffers();
    await refreshAll();
    if (state.selectedId && !state.nodesById.has(state.selectedId)) state.selectedId = null;
    writeAddress('replace');
    await render();
    toast(`${direction === 'undo' ? 'Undone' : 'Done again'}: ${result.change.label}`, 'success');
  } catch (error) {
    toast(error.message, 'error');
    await refreshHeader();
  }
}

function showHistory() {
  for (const [name, word] of [['undo', 'Undo'], ['redo', 'Redo']]) {
    const next = state.history[name];
    const button = el(`btn-${name}`);
    button.disabled = !next;
    button.title = next ? `${word}: ${next.label}` : `Nothing to ${name}`;
  }
  withdrawUndoOffers(state.history.undo?.id);
}

/** Says whether it worked, so the list can give the name back when it did not. */
async function quickAdd(type, name) {
  try {
    const created = await api.createNode({ type, properties: { name } });
    Object.assign(listState(type), { text: '', gapsOnly: false, mustShow: created.id });
    state.justAdded = created.id;
    await applyChange({ node: created });
    return true;
  } catch (error) {
    toast(error.message, 'error');
    return false;
  }
}

/** Change one value in place. A refused change puts the old value back on screen. */
async function setValue(id, property, value) {
  try {
    const node = await api.updateNode(id, { properties: { [property]: value } });
    await applyChange({ node });
  } catch (error) {
    toast(error.message, 'error');
    await render();
  }
}

/**
 * The form for a new element or an existing one.
 * @param options {id} to edit, or {type, values} for a new one (no type: it is asked for)
 */
function openElementForm({ id = null, type = null, values = {} } = {}) {
  const existing = id ? state.nodesById.get(id) : null;
  const types = typesByLane(state.ontology);
  const typeSelect = h('select', { id: 'node-type' }, types.map(({ lane, types: members }) => h('optgroup', { label: lane },
    members.map((t) => h('option', { value: t.name, text: t.label, selected: t.name === (existing?.type || type) })))));
  const typeHelp = h('div', { class: 'help' });
  const typeField = h('div', { class: 'form-field' }, [h('label', { for: 'node-type', text: 'Type' }), typeSelect, typeHelp]);
  const host = h('div');
  // Asked first only when it is not known yet; otherwise it is a rare change, kept with the other fields.
  const askType = !existing && !type;
  const spec = () => state.ontology.node_types[typeSelect.value];

  const draw = () => {
    const form = host.querySelector('form');
    const kept = form ? readPropertyForm(form, state.ontology.node_types[form.dataset.type]) : (existing?.properties || values);
    const next = buildPropertyForm(spec(), kept, {
      essentials: essentialFields(spec(), keyProperty(state.ontology, spec())?.name),
      extra: askType ? null : typeField,
      fresh: !existing,
    });
    next.dataset.type = spec().name;
    typeHelp.textContent = spec().description || '';
    host.replaceChildren(next);
  };
  typeSelect.addEventListener('change', () => { draw(); if (!askType) host.querySelector('.more-fields')?.setAttribute('open', ''); });
  draw();

  openModal(existing ? `Edit ${existing.label}` : askType ? 'New element' : `New ${inSentence(spec().label)}`, h('div', {}, [askType ? typeField : null, host]), async () => {
    const properties = readPropertyForm(host.querySelector('form'), spec());
    const name = spec().properties?.name;
    if (name?.required && !properties.name) throw new Error('Give it a name');
    if (existing) {
      const node = await api.updateNode(id, { type: typeSelect.value, properties });
      closeModal();
      await applyChange({ node });
      changed(`Saved ${node.properties.name || node.id}`, node.change);
      return;
    }
    const node = await api.createNode({ type: typeSelect.value, properties });
    if (type) listState(type).draft = '';
    closeModal();
    await applyChange({ node });
    await openElement(node.id);
    changed(`Added ${node.properties.name || node.id}`, node.change);
  }, { confirmLabel: existing ? 'Save' : 'Add', focus: askType ? typeSelect : host.querySelector('[name="prop-name"]') });
}

/** Add a link, or change one. See links.js for what ``start`` may hold. */
function openLink(start) {
  const { ontology, nodesById } = state;
  const dialog = buildLinkDialog({ ontology, nodes: state.graph.nodes, edges: state.graph.edges, nodesById }, start);
  openModal(dialog.title, dialog.element, async () => {
    const wanted = dialog.submit();
    if (!wanted) return;
    if (wanted.kind === 'create-node') {
      const node = await api.createNode(wanted.body);
      closeModal();
      await applyChange({ node, edge: node.link });
      changed(`Added ${node.properties.name} and linked it`, node.change);
      return;
    }
    const edge = wanted.kind === 'create' ? await api.createEdge(wanted.body) : await api.updateEdge(wanted.id, wanted.body);
    closeModal();
    await applyChange({ edge });
    const [a, b] = [edge.source, edge.target].map((end) => nodesById.get(end)?.label);
    changed(`${a} ${ontology.edge_types[edge.type].label} ${b}`, edge.change);
  }, { confirmLabel: dialog.confirmLabel, focus: dialog.focus });
}

async function deleteNode(id) {
  const label = state.nodesById.get(id)?.label || id;
  try {
    const result = await api.deleteNode(id);
    const links = result.deleted_edges.length;
    await applyChange({ deletedNode: result.deleted_node, deletedEdges: result.deleted_edges });
    changed(`Deleted ${label}${links ? ` and its ${countOf(links, 'link')}` : ''}`, result.change);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function deleteEdge(edgeId) {
  try {
    const result = await api.deleteEdge(edgeId);
    await applyChange({ deletedEdges: [result.deleted_edge] });
    changed('Link removed', result.change);
  } catch (error) {
    toast(error.message, 'error');
  }
}

/** Choose a format and either preview the report or download it. */
function openReportDialog(nodeId) {
  const node = state.nodesById.get(nodeId);
  const formats = [
    ['html', 'Web page', 'Self-contained and styled for printing — the one to put in a review pack.'],
    ['md', 'Markdown', 'Plain text to paste into a minute, a wiki or a merge request.'],
    ['json', 'JSON', 'The same content as data, for a downstream script.'],
  ];

  const body = h('div');
  body.append(h('p', { class: 'muted', style: 'margin-top:0;font-size:12.5px;line-height:1.6' }, [
    `Everything recorded about “${node?.label || nodeId}”: its details, its links grouped by question, `
    + 'what is missing, what depends on it, and its history.',
  ]));

  for (const [value, label, help] of formats) {
    body.append(h('div', { class: 'form-field' }, [
      h('label', { class: 'inline' }, [
        h('input', { type: 'radio', name: 'report-format', value, checked: value === 'html' }),
        h('span', {}, [h('strong', { text: label })]),
      ]),
      h('div', { class: 'help', style: 'margin-left:24px', text: help }),
    ]));
  }

  body.append(h('div', { class: 'form-field' }, [
    h('label', { for: 'report-depth', text: 'How far to follow links' }),
    h('input', { type: 'number', id: 'report-depth', name: 'report-depth', value: '2', min: '1', max: '6' }),
    h('div', { class: 'help', text: 'Steps in each direction. 2 lists what it links to, and what those link to.' }),
  ]));

  const chosen = () => body.querySelector('input[name="report-format"]:checked').value;
  const depth = () => body.querySelector('#report-depth').value || '2';
  const url = (download) =>
    `/api/nodes/${encodeURIComponent(nodeId)}/report?format=${chosen()}&depth=${depth()}`
    + (download ? '&download=1' : '');

  // Secondary action lives in the body: openModal owns the footer, and anything
  // appended there would survive into the next dialog.
  body.append(h('div', { style: 'margin-top:4px' }, [
    h('button', {
      class: 'btn',
      type: 'button',
      text: 'Open preview in a new tab',
      onClick: () => download(url(false), { newTab: true }).catch((error) => toast(error.message, 'error')),
    }),
  ]));

  openModal(`Report — ${node?.label || nodeId}`, body, async () => {
    // Fetched with the token header, then saved under the server's filename.
    await download(url(true));
    toast('Report downloaded', 'success');
  }, { confirmLabel: 'Download' });
}

// ------------------------------------------------------------ home, reports
async function showHome() {
  const report = await api.kpi('report');
  const counts = new Map();
  for (const node of state.graph.nodes) counts.set(node.type, (counts.get(node.type) || 0) + 1);
  const hideKey = `setm.steps-hidden.${state.project?.id}`;
  renderOverview(el('home-body'), {
    report,
    risks: topRisks(state.graph.nodes, state.ontology),
    steps: nextSteps({ ontology: state.ontology, counts, rules: state.gaps.rules, report }),
    showSteps: localStorage.getItem(hideKey) !== '1',
  }, {
    onOpen: openElement,
    onReports: () => go('reports', 'kpi'),
    onHideSteps: () => { localStorage.setItem(hideKey, '1'); render(); },
    onStep: async (step) => {
      Object.assign(listState(step.type), { text: '', gapsOnly: Boolean(step.relation) && !step.done });
      await go('list', step.type);
      if (!step.relation) el('quick-add')?.focus();
    },
  });
}

/** What the report pages can do with an element. */
function pageActions(typeName) {
  return {
    onOpen: openElement,
    onNew: () => openElementForm({ type: typeName }),
    onEdit: (id) => openElementForm({ id }),
    onDelete: deleteNode,
  };
}

async function showReport(tab) {
  el('reports-tabs').replaceChildren(tabRow(REPORT_TABS, tab, (name) => go('reports', name)));
  const body = el('reports-body');
  const roles = state.ontology.roles || {};
  if (tab === 'milestones') renderMilestones(body, (await api.kpi('milestone_load')).items || [], pageActions(roles.milestone));
  else if (tab === 'people') renderWorkload(body, (await api.kpi('workload')).items || [], pageActions(roles.person));
  else if (tab === 'tools') renderTools(body, (await api.kpi('tool_usage')).items || [], pageActions(roles.tool));
  else renderKpis(body, await api.kpi('report'), pageActions(null));
}

async function showSystem() {
  const [health, appKpi, validation] = await Promise.all([api.health(), api.appKpi(), api.validate()]);
  renderSystem(el('system-body'), { health, appKpi, validation }, {
    onSave: save,
    onReloadStorage: () => withUnsavedCheck('Reload the saved version?', 'This reads the project again as it was last saved.', async () => {
      await api.reload();
      await refreshAll();
      await render();
      toast('Reloaded the saved version', 'success');
    }),
  });
}

// -------------------------------------------------------- trace and coverage
const TRACE_TABS = [['connections', 'Connections'], ['coverage', 'Coverage']];

async function showTrace() {
  const { trace } = state;
  el('trace-tabs').replaceChildren(tabRow(TRACE_TABS, state.arg, (name) => go('trace', name)));
  if (state.arg === 'coverage') { await showCoverage(); return; }

  for (const end of ['from', 'to']) if (trace[end] && !state.nodesById.has(trace[end])) trace[end] = null;
  trace.result = trace.from && trace.to && trace.from !== trace.to
    ? await api.paths({ source: trace.from, target: trace.to, directed: false, max_depth: 6 }) : null;
  renderConnections(el('trace-body'), {
    ontology: state.ontology, nodes: state.graph.nodes, nodesById: state.nodesById, ...trace,
  }, {
    onPick: async (which, id) => {
      Object.assign(trace, { [which]: id, shown: 5 });
      await render();
      if (!trace[which === 'from' ? 'to' : 'from']) el(which === 'from' ? 'trace-to' : 'trace-from').focus();
    },
    onSwap: () => { Object.assign(trace, { from: trace.to, to: trace.from, shown: 5 }); render(); },
    onMore: () => { trace.shown = Infinity; render(); },
    onOpen: openElement,
  });
}

async function showCoverage() {
  const { trace } = state;
  // The types it was left on may have been removed from the project since.
  const known = (name) => (concreteTypes(state.ontology).some((t) => t.name === name) ? name : '');
  const query = { rows: known(trace.rows), columns: known(trace.columns), relation: trace.relation };
  const grid = await api.coverage(query);
  const draw = () => renderCoverage(el('trace-body'), { ontology: state.ontology, nodesById: state.nodesById, grid, ...trace }, {
    onTypes: (rows, columns) => { Object.assign(trace, { rows, columns, relation: '', text: '' }); render(); },
    onRelation: (relation) => { trace.relation = relation; render(); },
    // What is shown changes, not what is known: no need to ask the server again.
    onUncovered: (value) => { trace.uncoveredOnly = value; draw(); },
    onText: (text) => { trace.text = text; draw(); },
    onOpen: openElement,
    onList: (type) => go('list', type),
    onCell: (row, column, links) => {
      if (links.length) showLinksBetween(row, column);
      else openLink({ fromId: row, toId: column, relation: trace.relation || undefined });
    },
  });
  draw();
}

function showLinksBetween(a, b) {
  const body = linksBetween({ ontology: state.ontology, edges: state.graph.edges, nodesById: state.nodesById }, a, b, {
    onEdit: (edge) => openLink({ fromId: a, edge }),
    onRemove: async (edge) => { closeModal(); await deleteEdge(edge.id); },
    onOpen: (id) => { closeModal(); openElement(id); },
  });
  openModal('How these are linked', body, async () => { closeModal(); openLink({ fromId: a, toId: b }); }, { confirmLabel: 'Add another link' });
}

// ----------------------------------------------------------------- projects
// Create, open or load a project. Every path ends the same way -- the project
// (and its own types) changes, so everything is read again.

async function afterProjectChange(message) {
  resetWork();
  await refreshHeader();
  await loadProject();
  await go('home');
  toast(message, 'success');
}

async function showProjects() {
  const [listing, examples] = await Promise.all([api.projects(), api.examples()]);
  renderHome(el('projects-body'), listing, examples.examples, {
    onCreate: openNewProject,
    onContinue: () => go('home'),
    onOpen: confirmOpenProject,
    onLoadExample: (name) => withUnsavedCheck('Load example?', 'The example opens as a new project.', async (force) => {
      const result = await api.loadExample(name, force);
      await afterProjectChange(`Opened ${result.created.name}`);
    }),
    onImport: (text, filename) => {
      let document;
      try {
        document = JSON.parse(text);
      } catch (error) {
        toast(`${filename} is not valid JSON: ${error.message}`, 'error');
        return undefined;
      }
      const name = document?.project?.name && document.project.name !== 'Untitled project'
        ? document.project.name : filename.replace(/\.json$/i, '');
      return withUnsavedCheck('Import project?', `${filename} becomes a new project.`, async (force) => {
        const result = await api.createProject({ name, document, open: true, force });
        await afterProjectChange(`Imported ${result.created.name} as a new project`);
      });
    },
  });
}

/** Run an action that switches project, asking first if unsaved work would be lost. */
async function withUnsavedCheck(title, text, action) {
  if (!state.projectOpen || !state.dirty) {
    try {
      await action(false);
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }
  const body = h('div', {}, [
    h('p', { text }),
    h('p', { class: 'setting-warn', text: 'The project you are in has unsaved changes. Continuing discards them — press Save first to keep them.' }),
  ]);
  openModal(title, body, () => action(true), { confirmLabel: 'Continue, discard changes' });
}

function confirmOpenProject(project) {
  return withUnsavedCheck('Open project?', `Open ${project.name}?`, async (force) => {
    await api.openProject(project.storage, force);
    await afterProjectChange(`Opened ${project.name}`);
  });
}

async function openNewProject() {
  const config = await api.catalogue();
  const form = buildProjectForm(config, {
    dirty: state.projectOpen && state.dirty,
    setError: modalError,
    onCreate: async (payload) => {
      const result = await api.createProject(payload);
      closeModal();
      await afterProjectChange(`Created ${result.created.name}`);
    },
  });
  openModal('New project', form.element, () => form.submit(), { wide: true, confirmLabel: 'Create project' });
}

function openProjectDetails() {
  const { project } = state;
  const fields = [
    ['name', 'Project name'], ['programme', 'Programme'], ['phase', 'Phase'], ['chief_engineer', 'Chief engineer'],
  ];
  const body = h('div', {}, [
    ...fields.map(([name, label]) => h('div', { class: `form-field${name === 'name' ? ' required' : ''}` }, [
      h('label', { for: `project-${name}`, text: label }),
      h('input', { type: 'text', id: `project-${name}`, value: project[name] || '' }),
    ])),
    h('div', { class: 'form-field' }, [
      h('label', { for: 'project-description', text: 'Description' }),
      h('textarea', { id: 'project-description', rows: 3, text: project.description || '' }),
    ]),
  ]);
  openModal('Project details', body, async () => {
    const values = Object.fromEntries([...fields.map(([name]) => name), 'description']
      .map((name) => [name, body.querySelector(`#project-${name}`).value.trim()]));
    const saved = await api.updateProject(values);
    closeModal();
    await applyChange({});
    changed('Project details saved', saved.change);
  });
}

// --------------------------------------------------------------- ontologies
// The project's own ontology, the master, and copying between them.

async function showOntologies() {
  const [summary, compare] = await Promise.all([api.ontologies(), api.compareOntologies()]);
  await renderOntologies(el('types-body'), { summary, compare, project: state.ontology }, {
    tab: state.ontologyTab,
    compareShowAll: state.compareShowAll,
    onTab: (tab) => { state.ontologyTab = tab; showOntologies(); },
    onCompareShowAll: (value) => { state.compareShowAll = value; showOntologies(); },
    loadMaster: () => api.masterOntology(),
    downloadLink,
    onReloadMaster: async () => {
      const result = await api.reloadMaster();
      toast(`Library reloaded (v${result.version})`, 'success');
      showOntologies();
    },
    onAddType: () => editTypeDialog(null),
    onEditType: (name) => editTypeDialog(name),
    onAddRelation: () => editRelationDialog(null),
    onEditRelation: (name) => editRelationDialog(name),
    onRemove: (kind, name, label) => {
      const body = h('div', {}, [
        h('p', { text: `Remove “${label}” from this project's types?` }),
        h('p', { class: 'help', text: 'Only possible when nothing in the project uses it. The shared library is not affected.' }),
      ]);
      openModal('Remove from project', body, async () => {
        await api.removeProjectType(kind, name);
        await afterOntologyChange(`Removed ${label}`);
      }, { confirmLabel: 'Remove' });
    },
    onAddFromMaster: addFromMasterDialog,
    onMerge: mergeDialog,
  });
}

/** The project's ontology changed: forms, filters and the map follow. */
async function afterOntologyChange(message) {
  state.ontology = await api.ontology();
  await Promise.all([refreshGraph(), refreshHeader()]);
  drawNav();
  await showOntologies();
  toast(message, 'success');
}

function editTypeDialog(name) {
  const existing = name ? state.ontology.node_types[name] : null;
  const form = elementTypeForm(existing);
  openModal(existing ? `Edit ${existing.label}` : 'New element type (this project only)', form.element, async () => {
    const data = form.read();
    if (!existing && !data.label) throw new Error('Give the element type a name');
    await (existing ? api.editProjectType('element-types', name, data) : api.addProjectType('element-types', data));
    await afterOntologyChange(existing ? `Updated ${existing.label}` : `Added element type ${data.label}`);
  }, { confirmLabel: existing ? 'Save' : 'Add', wide: true });
}

function editRelationDialog(name) {
  const existing = name ? state.ontology.edge_types[name] : null;
  const types = Object.values(state.ontology.node_types).filter((t) => !t.abstract)
    .sort((a, b) => a.label.localeCompare(b.label)).map((t) => ({ name: t.name, label: t.label }));
  const form = relationForm(types, existing);
  openModal(existing ? `Edit ${existing.label}` : 'New relation (this project only)', form.element, async () => {
    const data = form.read();
    if (!existing && !data.label) throw new Error('Give the relation a name');
    await (existing ? api.editProjectType('relations', name, data) : api.addProjectType('relations', data));
    await afterOntologyChange(existing ? `Updated ${existing.label}` : `Added relation ${data.label}`);
  }, { confirmLabel: existing ? 'Save' : 'Add', wide: true });
}

async function addFromMasterDialog() {
  const compare = await api.compareOntologies();
  const available = compare.items.filter((i) => i.status === 'master_only' && !i.abstract);
  if (!available.length) {
    toast('This project already has everything in the library', 'info');
    return;
  }
  const list = h('div', { class: 'check-columns' });
  for (const kind of ['element_type', 'relation']) {
    const items = available.filter((i) => i.kind === kind).sort((a, b) => a.label.localeCompare(b.label));
    if (!items.length) continue;
    list.append(h('fieldset', { class: 'picker-group' }, [
      h('legend', { text: kind === 'relation' ? 'Relations' : 'Element types' }),
      ...items.map((item) => h('label', { class: 'picker-item' }, [
        h('input', { type: 'checkbox', name: 'master-item', value: `${item.kind}:${item.name}` }),
        h('span', { text: item.label }),
        item.kind === 'relation' ? h('span', { class: 'muted picker-ends', text: `${item.domain.join('/')} → ${item.range.join('/')}` }) : null,
      ])),
    ]));
  }
  const body = h('div', {}, [
    h('p', { class: 'help', text: 'Copy types and relations from the shared library into this project. A relation brings the types it needs.' }),
    list,
  ]);
  openModal('Add from the library', body, async () => {
    const items = [...body.querySelectorAll('input[name="master-item"]:checked')].map((box) => {
      const [kind, ...rest] = box.value.split(':');
      return { kind, name: rest.join(':') };
    });
    if (!items.length) throw new Error('Tick at least one');
    const result = await api.mergeOntologies('to_project', items, false);
    await afterOntologyChange(`Added ${describeMerge(result, labeller(compare))} from the library`);
  }, { confirmLabel: 'Add to project', wide: true });
}

/** How a type or relation is called on screen, from GET /api/ontologies/compare. */
function labeller(compare) {
  const labels = new Map(compare.items.map((i) => [`${i.kind}:${i.name}`, i.label]));
  return (i) => labels.get(`${i.kind}:${i.name}`) || i.name;
}

function describeMerge(result, label) {
  const items = [...result.copied, ...result.dependencies];
  return items.length === 1 ? label(items[0]) : `${items.length} items`;
}

/** Preview a merge (what comes with it, what is kept), then apply it. */
async function mergeDialog(direction, items) {
  let preview;
  let label;
  try {
    const [plan, compare] = await Promise.all([api.mergeOntologies(direction, items, true), api.compareOntologies()]);
    preview = plan;
    label = labeller(compare);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  const where = direction === 'to_master' ? 'the shared library' : 'this project';
  const body = h('div', { class: 'merge-preview' }, [
    h('p', { text: `Copy into ${where}:` }),
    h('ul', {}, preview.copied.map((i) => h('li', { text: `${label(i)} (${i.kind.replace('_', ' ')})` }))),
    preview.dependencies.length ? h('p', { text: 'Also brings, because they are needed:' }) : null,
    preview.dependencies.length ? h('ul', {}, preview.dependencies.map((i) => h('li', { text: `${label(i)} (${i.kind.replace('_', ' ')})` }))) : null,
    ...preview.notes.map((note) => h('p', { class: 'help', text: note })),
    ...preview.skipped.map((s) => h('p', { class: 'setting-warn', text: `Skipped ${label(s)}: ${s.reason}` })),
    direction === 'to_master'
      ? h('p', { class: 'help', text: 'The library is saved with a new version number. Other projects take the change only when they copy it themselves.' })
      : h('p', { class: 'help', text: 'Properties this project already uses are kept.' }),
  ]);
  if (!preview.copied.length && !preview.dependencies.length) {
    toast('Nothing to copy: both sides already agree on these', 'info');
    return;
  }
  openModal(direction === 'to_master' ? 'Copy to the library' : 'Copy to this project', body, async () => {
    const result = await api.mergeOntologies(direction, items, false);
    if (direction === 'to_project') {
      await afterOntologyChange(`Copied ${describeMerge(result, label)} into this project`);
    } else {
      await showOntologies();
      toast(`Copied ${describeMerge(result, label)} to the library (now v${result.master_version})`, 'success');
    }
  }, { confirmLabel: 'Copy' });
}

// ----------------------------------------------------------------- settings
async function showSettings(status = '') {
  const [data, examples] = await Promise.all([api.settings(), api.examples()]);
  data.examples = examples.examples;
  renderSettings(el('settings-body'), data, {
    onSave: async (payload) => {
      const result = await api.updateSettings(payload);
      // An API token set here would lock this page out on the next request,
      // so the browser adopts it immediately.
      const token = payload.values?.api_token;
      if (result.changed.includes('api_token') && token && token !== '********') setToken(token);
      if (result.changed.length) toast(result.saved_to ? 'Settings saved' : 'Settings applied', 'success');
      return result;
    },
    onReload: async (message) => { if (state.projectOpen) await refreshAll(); await showSettings(message); },
    onTestStorage: (payload) => api.testStorage(payload),
    onOfferReopen: (result) => confirmReopen(result),
    onLoadJson: (text, merge, filename) => confirmLoadJson(text, merge, filename),
  }, status);
}

/** Switching storage or ontology rebuilds the workspace, which may lose work. */
function confirmReopen(result) {
  const fields = result.needs_reopen.join(', ');
  const body = h('div');
  body.append(h('p', { text: `Changing ${fields} means re-opening the project against the new settings.` }));

  if (result.unsaved_changes) {
    body.append(h('p', { class: 'setting-warn' }, [
      'There are unsaved changes in the current project. Save them first, or they are lost.',
    ]));
    body.append(h('div', { style: 'display:flex;gap:8px;margin-top:8px' }, [
      h('button', {
        class: 'btn',
        type: 'button',
        text: 'Save the current project first',
        onClick: async () => {
          try {
            await api.save('saved before switching storage');
            toast('Saved', 'success');
            body.querySelector('.setting-warn').textContent = 'Saved. Safe to re-open now.';
          } catch (error) {
            toast(error.message, 'error');
          }
        },
      }),
    ]));
  } else {
    body.append(h('p', { class: 'setting-help', text: 'Nothing is unsaved, so this is safe.' }));
  }

  openModal('Re-open the project?', body, async () => {
    const outcome = await api.reopenWorkspace(result.unsaved_changes);
    toast(`Opened ${outcome.storage.scheme}:${outcome.storage.target} — ${outcome.graph.nodes} elements`, 'success');
    resetWork();
    await refreshHeader();
    if (state.projectOpen) await loadProject();
    drawNav();
    await showSettings();
  }, { confirmLabel: 'Re-open' });
}

/** Load a JSON graph file the user picked in Settings. */
async function confirmLoadJson(text, merge, filename) {
  let document;
  try {
    document = JSON.parse(text);
  } catch (error) {
    toast(`${filename} is not valid JSON: ${error.message}`, 'error');
    return;
  }

  const proceed = async () => {
    try {
      const result = await api.importDocument(document, merge);
      toast(`Loaded ${filename}: ${result.nodes} elements, ${result.edges} relations`, 'success');
      await refreshAll();
      resetWork();
      await go('home');
    } catch (error) {
      toast(error.message, 'error');
    }
  };

  // Merging keeps what is already there, so only a replace needs the warning.
  if (merge || !state.dirty) {
    await proceed();
    return;
  }

  const body = h('div', {}, [
    h('p', { text: `Loading ${filename} replaces everything in the current project.` }),
    h('p', { class: 'setting-warn', text: 'There are unsaved changes that will be lost.' }),
  ]);
  openModal('Load project file?', body, proceed, { confirmLabel: 'Load, discard changes' });
}

// ------------------------------------------------------------------- chrome
function wireChrome() {
  search = elementPicker({
    id: 'search', placeholder: 'Search everything…  ( / )', keepText: false, limit: 12, grouped: true,
    hint: 'Type a name, an ID, or anything written in an element.',
    items: () => state.graph.nodes.map((n) => ({ ...n, search: searchTextOf(n) })),
    onPick: (item) => { search.input.blur(); openElement(item.id); },
    extras: (query, matches) => (matches.length > 12 ? [{
      text: `See all ${matches.length} matches`,
      onPick: () => {
        search.input.value = '';
        search.input.blur();
        Object.assign(listState('all'), { text: query, gapsOnly: false });
        go('list', 'all');
      },
    }] : []),
  });
  search.input.setAttribute('aria-label', 'Search everything');
  el('search-host').append(search.element);

  el('btn-nav').addEventListener('click', () => {
    const open = document.body.classList.toggle('nav-open');
    el('btn-nav').setAttribute('aria-expanded', String(open));
  });
  el('btn-project').addEventListener('click', (event) => {
    event.stopPropagation();
    if (!state.projectOpen) { go('projects'); return; }
    const opening = el('project-menu').classList.contains('hidden');
    el('project-menu').classList.toggle('hidden', !opening);
    el('btn-project').setAttribute('aria-expanded', String(opening));
  });
  el('menu-details').addEventListener('click', () => { closeMenus(); openProjectDetails(); });
  el('menu-projects').addEventListener('click', () => go('projects'));
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.menu-wrap')) closeMenus();
    if (!event.target.closest('#nav, #btn-nav')) document.body.classList.remove('nav-open');
  });

  // Switching how the same things are shown keeps the element that is open.
  el('show-list').addEventListener('click', () => go('list', state.arg, { id: state.selectedId }));
  el('show-map').addEventListener('click', () => go('map', state.arg, { id: state.selectedId }));

  el('btn-undo').addEventListener('click', () => stepHistory('undo'));
  el('btn-redo').addEventListener('click', () => stepHistory('redo'));
  el('btn-save').addEventListener('click', save);
  el('btn-theme').addEventListener('click', () => { toggleTheme(); mapView._drawLinks(); });
  el('modal-close').addEventListener('click', closeModal);
  el('modal-cancel').addEventListener('click', closeModal);

  window.addEventListener('popstate', () => {
    if (modalOpen()) closeModal();
    const { view, arg, id } = readAddress();
    go(view || (state.projectOpen ? 'home' : 'projects'), arg, { id, record: 'replace' });
  });

  document.addEventListener('keydown', (event) => {
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (command && key === 's') { event.preventDefault(); if (state.projectOpen) save(); return; }
    if (event.key === 'Escape') {
      if (modalOpen()) closeModal();
      else if (state.selectedId) closeDetails();
      return;
    }
    // In a text field Ctrl+Z belongs to the text; single letters are typing.
    if (modalOpen() || event.target.matches('input, textarea, select') || !state.projectOpen) return;
    if (command) {
      if (key === 'z') { event.preventDefault(); stepHistory(event.shiftKey ? 'redo' : 'undo'); }
      if (key === 'y') { event.preventDefault(); stepHistory('redo'); }
      return;
    }
    if (event.altKey) return;
    if (key === '/') { event.preventDefault(); search.input.focus(); }
    if (key === 'n') {
      event.preventDefault();
      if (state.view === 'list' && el('quick-add')) el('quick-add').focus();
      else openElementForm({ type: state.arg && state.view === 'map' && state.arg !== 'all' ? state.arg : null });
    }
    if (key === 'l' && state.selectedId) { event.preventDefault(); openLink({ fromId: state.selectedId }); }
    if (key === 'e' && state.selectedId) { event.preventDefault(); openElementForm({ id: state.selectedId }); }
  });
}

function closeMenus() {
  el('project-menu').classList.add('hidden');
  el('btn-project').setAttribute('aria-expanded', 'false');
}

async function save() {
  try {
    const result = await api.save('saved from the web interface');
    setDirty(false);
    toast(result.message === 'no changes' ? 'Nothing to save' : 'Saved', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function setDirty(value) {
  state.dirty = value;
  el('dirty-flag').classList.toggle('hidden', !value);
}

boot();
