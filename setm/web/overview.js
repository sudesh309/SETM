// Home: what to do next, and where the project stands.
//
// A new project gets a short list of next steps instead of a score, because a
// score of nothing means nothing. Once there is something to measure, each block
// answers one question -- is it healthy, what is off target, which gate is at
// risk, what are the top risks -- and the problems lead. The full set of
// measures is under Reports.

import { h } from './forms.js';
import { inSentence, plural } from './model.js';
import { bar, collectGaps, pageHead } from './views.js';

const BAND_WORD = { good: 'on track', watch: 'needs attention', poor: 'off target' };
//: Worst first. The whole point of this page is that bad news is not buried.
const BAND_RANK = { poor: 0, watch: 1, good: 2, unknown: 3 };

/**
 * What to do next in a project that is still taking shape, in the order that
 * works: say why, say what must be true, plan the work, then who and when.
 * A step for something the project's ontology does not have is left out.
 *
 * @returns [{id, title, why, done, count, total, button, type, relation}]
 */
export function nextSteps({ ontology, counts, rules, report }) {
  const roles = ontology.roles || {};
  const has = (role) => ontology.node_types[roles[role]] && roles[role];
  const steps = [];
  const add = (role, why) => {
    const type = has(role);
    if (!type) return;
    const many = inSentence(plural(ontology.node_types[type].label));
    const count = counts.get(type) || 0;
    steps.push({ id: role, title: `Add ${many}`, why, type, done: count > 0, count, button: `Add ${many}` });
  };
  add('objective', 'What the project has to achieve. Everything else is there to support one of these.');
  add('requirement', 'What must be true of the result, so you can later show that it is.');
  add('activity', 'The work itself. Each piece should support an objective or prove a requirement.');

  const kpis = new Map((report.kpis || []).map((k) => [k.id, k]));
  const link = (relationRole, kpiId, title, why, button) => {
    const rule = rules.find((r) => r.relation_role === relationRole);
    if (!rule) return;
    const kpi = kpis.get(kpiId);
    steps.push({
      id: relationRole, title, why, type: rule.type, relation: rule.relation,
      // Done at the target the KPI sets, not at perfection: a large project never has none missing.
      done: rule.total > 0 && (rule.missing === 0 || (kpi?.available && kpi.target !== null && kpi.value >= kpi.target)),
      count: rule.total - rule.missing, total: rule.total, waiting: rule.total === 0, button,
    });
  };
  link('responsible', 'activity_ownership', 'Say who is responsible', 'One named person for each activity.', 'Assign people');
  link('delivers_at', 'milestone_anchoring', 'Give each activity a milestone', 'The gate it has to be ready for.', 'Set milestones');
  return steps;
}

/**
 * @param data    {report, risks, steps, showSteps}
 * @param actions {onOpen(id), onStep(step), onHideSteps(), onReports()}
 */
export function renderOverview(container, { report, risks, steps, showSteps }, actions) {
  const empty = !report.health_score || report.health_score.value === null;
  container.replaceChildren(
    pageHead(
      report.project?.name || 'Your project',
      empty
        ? 'Nothing is in this project yet. These steps build it up in the order that works best.'
        : 'Where the project stands right now. Click anything to see what is behind it.',
    ),
  );
  const pending = steps.some((s) => !s.done);
  if (steps.length && (empty || (pending && showSteps))) container.append(stepsBlock(steps, empty, actions));
  if (empty) return;

  const measured = (report.kpis || []).filter((k) => k.available);
  const offTarget = measured
    .filter((k) => k.band === 'poor' || k.band === 'watch')
    .sort((a, b) => BAND_RANK[a.band] - BAND_RANK[b.band]);

  container.append(healthBlock(report, measured, offTarget));
  container.append(attentionBlock(offTarget, measured.length, actions));
  const milestones = report.breakdowns?.by_milestone || [];
  if (milestones.length) container.append(gateBlock(milestones, actions));
  if (risks.length) container.append(riskBlock(risks, actions));
}

function stepsBlock(steps, empty, actions) {
  const next = steps.find((s) => !s.done && !s.waiting) || steps.find((s) => !s.done);
  const done = steps.filter((s) => s.done).length;
  return h('div', { class: 'card steps', id: 'next-steps' }, [
    h('div', { class: 'card-head' }, [
      h('h3', { text: 'Next steps' }),
      h('span', { class: 'muted', text: `${done} of ${steps.length} done` }),
      empty ? null : h('button', { class: 'link', style: 'margin-left:auto', id: 'steps-hide', text: 'Hide', onClick: actions.onHideSteps }),
    ]),
    h('ol', { class: 'step-list' }, steps.map((step, index) => h('li', {
      class: `step${step.done ? ' done' : ''}${step === next ? ' next' : ''}`, 'data-step': step.id,
    }, [
      h('span', { class: 'step-mark', 'aria-hidden': 'true', text: step.done ? '✓' : index + 1 }),
      h('div', { class: 'step-main' }, [
        h('div', { class: 'step-title', text: step.title }),
        h('div', { class: 'step-why', text: step.why }),
      ]),
      h('span', { class: 'step-count muted', text: step.total === undefined ? (step.count || '') : (step.total ? `${step.count} of ${step.total}` : '') }),
      h('button', {
        class: `btn${step === next ? ' btn-primary' : ''}`, disabled: Boolean(step.waiting),
        title: step.waiting ? 'Add some activities first' : undefined,
        text: step.done ? 'Open' : step.button, onClick: () => actions.onStep(step),
      }),
    ]))),
  ]);
}

/** The headline: one number, and what it means in words. */
function healthBlock(report, measured, offTarget) {
  const score = report.health_score || {};
  const band = score.band || 'unknown';
  const verdict = offTarget.length
    ? `${offTarget.length} of ${measured.length} measures ${offTarget.length === 1 ? 'is' : 'are'} below target`
    : `All ${measured.length} measures are on target`;

  return h('div', { class: 'ov-hero' }, [
    h('div', {}, [
      h('div', { class: `score-number ${band}`, text: score.value ?? '—' }),
      h('div', { class: 'muted', style: 'font-size:11px;text-align:center', text: 'of 100' }),
    ]),
    h('div', {}, [
      h('h2', { class: 'ov-verdict', text: `Traceability health: ${BAND_WORD[band] || band}` }),
      h('p', { class: 'ov-sub', text: verdict }),
    ]),
  ]);
}

/** What is wrong, worst first, with the elements responsible one click away. */
function attentionBlock(offTarget, measuredCount, actions) {
  const card = h('div', { class: 'card' });
  card.append(h('div', { class: 'card-head' }, [h('h3', { text: 'Needs attention' })]));

  if (!offTarget.length) {
    card.append(h('p', { class: 'muted', text: 'Nothing is below target.' }));
    return card;
  }

  for (const kpi of offTarget) {
    const row = h('div', { class: `ov-row ${kpi.band}` });
    row.append(h('div', { class: 'ov-row-main' }, [
      h('div', { class: 'ov-row-name', text: kpi.name }),
      h('div', { class: 'ov-row-detail', text: kpi.description || '' }),
    ]));
    row.append(h('div', { class: 'ov-row-figure' }, [
      h('div', { class: `ov-figure ${kpi.band}`, text: `${kpi.value}${kpi.unit}` }),
      h('div', { class: 'ov-target', text: `target ${kpi.direction === 'lower_better' ? '≤' : '≥'} ${kpi.target}${kpi.unit}` }),
    ]));

    const gaps = collectGaps(kpi);
    if (gaps.length) {
      const details = h('details', { class: 'ov-gaps' }, [
        h('summary', { text: `${gaps.length} to fix` }),
      ]);
      const list = h('ul');
      for (const gap of gaps.slice(0, 25)) {
        list.append(h('li', { onClick: () => actions.onOpen(gap.id) }, [
          gap.label,
          h('span', { class: 'muted', style: 'font-size:11px', text: ` ${gap.type}` }),
        ]));
      }
      details.append(list);
      row.append(details);
    }
    card.append(row);
  }

  const onTarget = measuredCount - offTarget.length;
  if (onTarget > 0) {
    card.append(h('p', { class: 'ov-ontarget' }, [
      `${onTarget} other measure${onTarget === 1 ? ' is' : 's are'} on target. `,
      h('button', { class: 'link', text: 'See them all', onClick: actions.onReports }),
    ]));
  }
  return card;
}

/** One compact row per gate rather than five expanded activity tables. */
function gateBlock(milestones, actions) {
  const card = h('div', { class: 'card' });
  card.append(h('div', { class: 'card-head' }, [
    h('h3', { text: 'Gate readiness' }),
    h('span', { class: 'muted', text: 'share of committed activities already done' }),
  ]));

  if (!milestones.length) {
    card.append(h('p', { class: 'muted', text: 'No milestones defined yet.' }));
    return card;
  }

  for (const gate of milestones) {
    const percent = gate.readiness_percent ?? 0;
    const band = percent >= 80 ? 'good' : percent >= 40 ? 'watch' : 'poor';
    card.append(h('div', { class: 'ov-gate clickable', onClick: () => actions.onOpen(gate.id) }, [
      h('div', { class: 'ov-gate-name' }, [
        gate.label,
        gate.gate ? h('span', { class: 'tag', text: gate.gate }) : null,
      ]),
      h('div', { class: 'ov-gate-bar' }, [bar(percent, band)]),
      h('div', { class: 'ov-gate-figure', text: `${percent}%` }),
      h('div', { class: 'ov-gate-counts muted', text: `${gate.activity_count} act · ${gate.deliverable_count} del` }),
    ]));
  }
  return card;
}

/** Open risks, worst exposure first -- the question no other page answers. */
function riskBlock(risks, actions) {
  const card = h('div', { class: 'card' });
  card.append(h('div', { class: 'card-head' }, [
    h('h3', { text: 'Top risks' }),
    h('span', { class: 'muted', text: 'likelihood × severity' }),
  ]));

  for (const risk of risks) {
    card.append(h('div', { class: 'ov-risk clickable', onClick: () => actions.onOpen(risk.id) }, [
      h('div', { class: `ov-exposure ${risk.band}`, text: risk.exposure }),
      h('div', { class: 'ov-risk-name', text: risk.label }),
      h('span', { class: 'tag', text: (risk.status || 'open').replace(/_/g, ' ') }),
    ]));
  }
  return card;
}

/** Rank risks by exposure straight from the loaded graph -- no extra request. */
export function topRisks(nodes, ontology, limit = 5) {
  const riskType = ontology.roles?.risk;
  if (!riskType) return [];
  return nodes
    .filter((node) => node.type === riskType)
    .map((node) => {
      const likelihood = Number(node.properties?.likelihood) || 0;
      const severity = Number(node.properties?.severity) || 0;
      const exposure = likelihood * severity;
      return {
        id: node.id,
        label: node.label,
        status: node.properties?.risk_status,
        exposure,
        band: exposure >= 12 ? 'poor' : exposure >= 6 ? 'watch' : 'good',
      };
    })
    // A retired risk is history, not something to put in front of an executive.
    .filter((risk) => risk.status !== 'retired')
    .sort((a, b) => b.exposure - a.exposure)
    .slice(0, limit);
}
