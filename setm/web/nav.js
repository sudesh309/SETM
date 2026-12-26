// The left menu: one entry per place in the app, and one list per element type.
//
// The types come from the project's own ontology and sit under the question they
// answer, so the menu doubles as an outline of the project.

import { h } from './forms.js';
import { plural, typesByLane } from './model.js';

export const REPORT_TABS = [
  ['kpi', 'Measures'], ['milestones', 'Milestones'], ['people', 'Workload'], ['tools', 'Tools'],
];

/**
 * @param data    {ontology, counts: Map(type -> n), gapCounts: Map(type -> n), view, arg, projectOpen}
 * @param onGo    (view, arg) => void
 */
export function renderNav(container, { ontology, counts, gapCounts, view, arg, projectOpen }, onGo) {
  const scroll = container.scrollTop;
  const item = (label, target, { targetArg = null, count = null, colour = null, gaps = 0, dim = false } = {}) => {
    const here = view === target && (targetArg === null || arg === targetArg);
    return h('button', {
      class: `nav-item${here ? ' active' : ''}${dim ? ' dim' : ''}`,
      'data-go': targetArg ? `${target}/${targetArg}` : target,
      'aria-current': here ? 'page' : undefined,
      title: gaps ? `${gaps} with a missing link` : undefined,
      onClick: () => onGo(target, targetArg),
    }, [
      colour ? h('i', { class: 'swatch', style: `background:${colour}` }) : null,
      h('span', { class: 'nav-label', text: label }),
      gaps ? h('i', { class: 'nav-gap', 'aria-label': `${gaps} with a missing link` }) : null,
      count === null ? null : h('span', { class: 'nav-count', text: count }),
    ]);
  };
  const group = (title, items) => h('div', { class: 'nav-group' }, [
    title ? h('div', { class: 'nav-title', text: title }) : null, ...items,
  ]);

  const groups = [];
  if (projectOpen && ontology) {
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    // The map is another way of looking at a list, so both keep the same entry lit.
    groups.push(group('', [
      item('Home', 'home'),
      item('All elements', 'list', { targetArg: 'all', count: total }),
    ]));
    for (const { lane, types } of typesByLane(ontology)) {
      groups.push(group(lane, types.map((type) => item(plural(type.label), 'list', {
        targetArg: type.name,
        count: counts.get(type.name) || 0,
        colour: type.color,
        gaps: gapCounts.get(type.name) || 0,
        dim: !counts.get(type.name),
      }))));
    }
    groups.push(group('Look across', [
      item('Trace', 'trace'),
      item('Reports', 'reports'),
    ]));
  }
  groups.push(group(projectOpen ? 'Setup' : '', [
    item('Projects', 'projects'),
    projectOpen ? item('Types & relations', 'types') : null,
    item('Settings', 'settings'),
    projectOpen ? item('System', 'system') : null,
  ].filter(Boolean)));
  container.replaceChildren(...groups);
  container.scrollTop = scroll;
}

/** Tabs across the top of a page made of several. */
export function tabRow(tabs, current, onTab) {
  return h('div', { class: 'seg-group page-tabs', role: 'tablist' }, tabs.map(([name, label]) => h('button', {
    class: `seg${name === current ? ' on' : ''}`, role: 'tab', 'aria-selected': String(name === current), 'data-tab': name,
    text: label, onClick: () => onTab(name),
  })));
}
