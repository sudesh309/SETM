// The start page, and the new-project form.
//
// SETM opens here with nothing loaded. From here a project is created (with the
// element types and relations it needs), opened from the list, or loaded -- a
// worked example or a project file, each as a project of its own, so loading
// never overwrites anything.

import { h } from './forms.js';
import { buildTypePicker } from './configure.js';
import { elementTypeForm, relationForm } from './ontologies.js';

/**
 * @param listing   GET /api/projects
 * @param examples  GET /api/examples .examples
 * @param actions   {onCreate(), onContinue(), onOpen(project), onLoadExample(name), onImport(text, filename)}
 */
export function renderHome(container, listing, examples, actions) {
  const open = listing.projects.find((p) => p.current);
  const hero = h('div', { class: 'home-hero' }, [
    h('h1', { text: open ? 'Projects' : 'Welcome to SETM' }),
    h('p', { class: 'muted', text: open
      ? `You are working on ${open.name}. Open another, start a new one, or load an example.`
      : 'Nothing is open yet. Create a project, open one you have worked on, or load an example to explore.' }),
  ]);

  const create = h('div', { class: 'card home-card home-create' }, [
    h('h3', { text: 'Create a new project' }),
    h('p', { class: 'muted', text: 'Give it a name and pick a starting point. Everything can be changed later.' }),
    h('button', { class: 'btn btn-primary btn-large', id: 'btn-create-project', text: '+ Create new project', onClick: actions.onCreate }),
  ]);

  const exampleSelect = h('select', { id: 'home-example' }, (examples || []).map((e) => h('option', { value: e.name, text: e.label })));
  const exampleHelp = h('div', { class: 'help', text: examples?.[0]?.description || '' });
  exampleSelect.addEventListener('change', () => {
    exampleHelp.textContent = examples.find((e) => e.name === exampleSelect.value)?.description || '';
  });
  const fileInput = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none', id: 'home-import-file' });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      await actions.onImport(await file.text(), file.name);
    } finally {
      fileInput.value = '';
    }
  });
  const load = h('div', { class: 'card home-card' }, [
    h('h3', { text: 'Or start from something' }),
    h('div', { class: 'form-field' }, [
      h('label', { for: 'home-example', text: 'A worked example' }),
      h('div', { class: 'inline-row' }, [
        exampleSelect,
        h('button', { class: 'btn', id: 'btn-load-example', text: 'Load example', onClick: () => actions.onLoadExample(exampleSelect.value) }),
      ]),
      exampleHelp,
    ]),
    h('div', { class: 'form-field' }, [
      h('label', { text: 'A project file (.json exported from SETM)' }),
      h('button', { class: 'btn', id: 'btn-import-project', text: 'Import file…', onClick: () => fileInput.click() }),
      fileInput,
    ]),
    h('p', { class: 'help', text: 'Either opens as a separate project. Nothing you have is replaced.' }),
  ]);

  const list = h('div', { class: 'project-list', id: 'home-projects' });
  if (!listing.projects.length) {
    list.append(h('div', { class: 'muted', text: 'No projects yet.' }));
  }
  for (const project of listing.projects) {
    const preset = project.preset ? project.preset.charAt(0).toUpperCase() + project.preset.slice(1) : '';
    const detail = project.error
      ? `Cannot be read: ${project.error}`
      : [project.programme, `${project.elements} elements`, preset && (project.preset === 'custom' ? 'own choice of types' : `${preset} set of types`)].filter(Boolean).join(' · ');
    list.append(h('div', { class: `project-row${project.current ? ' current' : ''}`, 'data-name': project.name, title: project.storage }, [
      h('div', { class: 'project-row-main' }, [
        h('strong', { text: project.name }),
        h('div', { class: 'muted', text: detail }),
      ]),
      project.current
        ? h('button', { class: 'btn btn-primary', text: 'Continue', onClick: actions.onContinue })
        : h('button', { class: 'btn', text: 'Open', disabled: Boolean(project.error), onClick: () => actions.onOpen(project) }),
    ]));
  }

  container.replaceChildren(h('div', { class: 'home' }, [
    hero,
    h('div', { class: 'home-grid' }, [create, load]),
    h('div', { class: 'card' }, [
      h('div', { class: 'card-head' }, [
        h('h3', { text: 'Your projects' }),
        h('span', { class: 'muted', text: `kept in ${listing.projects_dir}` }),
      ]),
      list,
    ]),
  ]));
}

// --------------------------------------------------------------------------- //
// The new-project form: a name and a starting point; the rest is optional
// --------------------------------------------------------------------------- //

/** Mirrors setm.ontology.project.type_identifier, so new types can be linked before they exist. */
export function typeIdentifier(label) {
  const words = (label || '').match(/[A-Za-z0-9]+/g) || [];
  const ident = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(ident) ? ident : `T${ident}`;
}

/**
 * @param config   GET /api/ontologies/catalogue
 * @param options  {dirty, onCreate(payload) -> Promise, setError(message)}
 */
export function buildProjectForm(config, { dirty, onCreate, setError }) {
  const light = config.presets.find((p) => p.name === 'light');
  const additions = { element_types: [], relations: [] };

  const input = (name, placeholder = '') => h('input', { type: 'text', id: `np-${name}`, name, placeholder });
  const name = h('div', { class: 'form-field required' }, [
    h('label', { for: 'np-name', text: 'Project name' }), input('name', 'e.g. Cabin retrofit'),
  ]);
  const more = h('details', { class: 'more-fields', id: 'np-more' }, [
    h('summary', { text: 'More details (optional)' }),
    h('div', { class: 'np-grid' }, [
      h('div', { class: 'form-field' }, [h('label', { for: 'np-programme', text: 'Programme' }), input('programme')]),
      h('div', { class: 'form-field' }, [h('label', { for: 'np-phase', text: 'Phase' }), input('phase', 'e.g. B')]),
      h('div', { class: 'form-field' }, [h('label', { for: 'np-chief_engineer', text: 'Chief engineer' }), input('chief_engineer')]),
      h('div', { class: 'form-field' }, [
        h('label', { for: 'np-format', text: 'Saved as' }),
        h('select', { id: 'np-format', name: 'format' }, [
          h('option', { value: 'json', text: 'A file — simplest, easy to back up' }),
          h('option', { value: 'sqlite', text: 'A database — better for large projects' }),
        ]),
      ]),
    ]),
    h('div', { class: 'form-field' }, [h('label', { for: 'np-description', text: 'Description' }), h('textarea', { id: 'np-description', name: 'description', rows: 2 })]),
  ]);

  const ownList = h('div', { class: 'own-list', id: 'wizard-own-list' });
  const ownHost = h('div', { class: 'own-form' });
  const chosenTypes = () => {
    const picked = picker.value();
    const names = picked.node_types || config.catalogue.node_types.map((t) => t.name);
    const fromMasterTypes = config.catalogue.node_types.filter((t) => names.includes(t.name)).map((t) => ({ name: t.name, label: t.label }));
    return [...fromMasterTypes, ...additions.element_types.map((t) => ({ name: typeIdentifier(t.label), label: t.label }))];
  };
  const renderOwn = () => {
    ownList.replaceChildren();
    if (!additions.element_types.length && !additions.relations.length) {
      ownList.append(h('div', { class: 'muted small', text: 'None added.' }));
    }
    additions.element_types.forEach((t, i) => ownList.append(h('div', { class: 'own-item' }, [
      h('i', { class: 'status-dot', style: `background:${t.color}` }),
      h('strong', { text: t.label }), h('span', { class: 'muted', text: ` element type · ${t.category} · ${t.properties.length} extra properties` }),
      h('button', { class: 'btn btn-icon', type: 'button', text: '×', title: 'Remove', onClick: () => { additions.element_types.splice(i, 1); renderOwn(); } }),
    ])));
    additions.relations.forEach((r, i) => ownList.append(h('div', { class: 'own-item' }, [
      h('strong', { text: r.label }), h('span', { class: 'muted', text: ` relation · ${r.domain.join(', ')} → ${r.range.join(', ')}` }),
      h('button', { class: 'btn btn-icon', type: 'button', text: '×', title: 'Remove', onClick: () => { additions.relations.splice(i, 1); renderOwn(); } }),
    ])));
  };
  const openForm = (kind) => {
    setError('');
    const form = kind === 'type' ? elementTypeForm() : relationForm(chosenTypes());
    ownHost.replaceChildren(h('div', { class: 'card own-form-card' }, [
      h('h4', { text: kind === 'type' ? 'New element type' : 'New relation' }),
      form.element,
      h('div', { class: 'inline-row' }, [
        h('button', {
          class: 'btn btn-primary', type: 'button', id: 'btn-own-add', text: 'Add',
          onClick: () => {
            const data = form.read();
            if (!data.label) { setError('Give it a name'); return; }
            if (kind === 'type') {
              if (chosenTypes().some((t) => t.name === typeIdentifier(data.label))) { setError(`There is already an element type called ${data.label}`); return; }
              additions.element_types.push(data);
            } else {
              if (!data.domain.length || !data.range.length) { setError('Tick at least one element type on each side'); return; }
              additions.relations.push(data);
            }
            ownHost.replaceChildren();
            setError('');
            renderOwn();
          },
        }),
        h('button', { class: 'btn', type: 'button', text: 'Cancel', onClick: () => ownHost.replaceChildren() }),
      ]),
    ]));
  };
  const own = h('div', { class: 'own-types' }, [
    h('div', { class: 'form-group-title', text: 'Your own types' }),
    h('p', { class: 'muted small', text: 'Something this project needs that is not listed above. You can also do this later, under Types & relations.' }),
    h('div', { class: 'inline-row' }, [
      h('button', { class: 'btn', type: 'button', id: 'btn-own-type', text: '+ Element type', onClick: () => openForm('type') }),
      h('button', { class: 'btn', type: 'button', id: 'btn-own-relation', text: '+ Relation', onClick: () => openForm('relation') }),
    ]),
    ownHost,
    ownList,
  ]);
  renderOwn();

  const picker = buildTypePicker(config, { initial: light ? { ...light, preset: 'light' } : undefined, below: own });
  const value = (field) => (element.querySelector(`#np-${field}`)?.value || '').trim();

  const element = h('div', { class: 'new-project' }, [
    name,
    h('div', { class: 'form-group-title', text: 'Start with' }),
    picker.element,
    more,
    dirty ? h('p', { class: 'setting-warn', text: 'The project you are in has unsaved changes. Creating a new one discards them — save first to keep them.' }) : null,
  ]);

  return {
    element,
    async submit() {
      if (!value('name')) throw new Error('Give the project a name');
      const chosen = picker.value();
      setError('');
      await onCreate({
        name: value('name'),
        programme: value('programme'),
        phase: value('phase'),
        chief_engineer: value('chief_engineer'),
        description: value('description'),
        format: value('format') || 'json',
        ...chosen,
        // Added under "Choose types…", then switched back to Light or Full: not wanted after all.
        additions: chosen.preset === 'custom' ? additions : { element_types: [], relations: [] },
        open: true,
        force: dirty,
      });
    },
  };
}
