import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AiSprintPlanSchema, AI_SPRINT_PLAN_JSON_SCHEMA, type AiSprintPlan } from '@sprintflow/shared';
import { planToImport, mentions, type PlanFacts } from './plan';

const facts: PlanFacts = {
  projectId: 'p1',
  members: [
    { projectMemberId: 'pm-asha', userId: 'u-asha', name: 'Asha Kumar', hoursPerDay: 6 },
    { projectMemberId: 'pm-ravi', userId: 'u-ravi', name: 'Ravi', hoursPerDay: 2 },
  ],
  workspaceUsers: [{ userId: 'u-riya', name: 'Riya' }],
  existingEpics: [
    { name: 'Auth', projectId: 'other-project' },
    { name: 'Auth (AI)', projectId: 'other-project' },
    { name: 'Billing', projectId: 'p1' },
  ],
  daysPerSprint: 5,
  releaseDate: '2027-01-10',
  context: 'Team: Asha does backend, Ravi UI. New hire Meera joins for QA. Deadline mid Jan.',
};

const plan: AiSprintPlan = AiSprintPlanSchema.parse({
  sprints: [
    { name: 'Sprint 1', goal: 'Auth', startDate: '2027-01-01', endDate: '2027-01-07' },
    { name: 'Sprint 2', goal: '', startDate: '2027-01-08', endDate: '2027-01-14' },
  ],
  tasks: [
    { title: 'Login API', epicName: 'Auth', sprintName: 'sprint 1', ownerName: 'asha kumar', priority: 'P0', hours: 8, description: 'JWT login', acceptanceCriteria: ['returns token'] },
    { title: 'Login screen', epicName: 'Billing', sprintName: 'Sprint 1', ownerName: 'Ravi', priority: 'P1', hours: 12, description: '', acceptanceCriteria: [] },
    { title: 'Test plan', sprintName: 'Sprint 2', ownerName: 'Meera', priority: 'P1', hours: 4, description: '', acceptanceCriteria: [] },
    { title: 'Invoices', sprintName: 'Sprint 2', ownerName: 'Riya', priority: 'P2', hours: 3, description: '', acceptanceCriteria: [] },
    { title: 'Ghost work', sprintName: 'Sprint 9', ownerName: 'Bob', priority: 'P2', hours: 5, description: '', acceptanceCriteria: [] },
  ],
  newMembers: [{ name: 'Meera' }, { name: 'Bob' }, { name: 'Asha K' }],
});

test('owner resolution: member, workspace user, new member from context, unknown', () => {
  const out = planToImport(plan, facts);
  const [login, screen, testPlan, invoices, ghost] = out.rows.map((r) => r.normalized);

  assert.equal(login!.projectMemberId, 'pm-asha');
  assert.equal(login!.ownerName, 'Asha Kumar');
  assert.equal(screen!.projectMemberId, 'pm-ravi');
  assert.equal(invoices!.userId, 'u-riya');
  assert.equal(testPlan!.newMember, true);
  assert.equal(testPlan!.ownerName, 'Meera');

  // "Bob" isn't in the context: not created, task unassigned, hours dropped
  assert.equal(ghost!.ownerName, null);
  assert.equal(ghost!.hoursTotal, null);
  assert.deepEqual(out.newMembers, ['Meera']);
  assert.deepEqual(out.addedMembers, ['Riya']);
  assert.ok(out.importWarnings.some((w) => w.includes('"Bob"')));
  // "Asha K" isn't named in context either
  assert.ok(out.importWarnings.some((w) => w.includes('"Asha K"')));
});

test('sprints, epics, capacity, deadline', () => {
  const out = planToImport(plan, facts);
  const [login, screen, , , ghost] = out.rows;

  assert.equal(login!.normalized.sprintName, 'Sprint 1');
  assert.equal(login!.normalized.externalId, null);
  assert.equal(login!.normalized.epicName, 'Auth (AI 2)'); // "Auth" and "Auth (AI)" belong elsewhere
  assert.equal(screen!.normalized.epicName, 'Billing'); // same project: adopt
  assert.equal(ghost!.normalized.sprintName, null);
  assert.ok(login!.normalized.notes?.includes('- returns token'));
  assert.deepEqual(out.sprintMeta['sprint 1'], { goal: 'Auth', startDate: '2027-01-01', endDate: '2027-01-07' });

  // Ravi: 2h/day * 5 days = 10h < 12h planned
  assert.equal(screen!.status, 'WARNING');
  assert.ok(screen!.messages.some((m) => m.message.includes('over capacity')));
  assert.ok(out.importWarnings.some((w) => w.includes('release date')));
});

test('mentions matches whole words only', () => {
  assert.ok(mentions('new hire Meera, QA', 'meera'));
  assert.ok(!mentions('Meeran does QA', 'Meera'));
  assert.ok(mentions('José leads', 'josé'));
});

test('JSON schema and zod schema describe the same fields', () => {
  const keys = (o: object) => Object.keys(o).sort();
  const shape = AiSprintPlanSchema.shape;
  const js = AI_SPRINT_PLAN_JSON_SCHEMA.properties;
  assert.deepEqual(keys(js), keys(shape));
  assert.deepEqual(keys(js.tasks.items.properties), keys(shape.tasks.element.shape));
  assert.deepEqual(keys(js.sprints.items.properties), keys(shape.sprints.element.shape));
  assert.deepEqual(keys(js.newMembers.items.properties), keys(shape.newMembers.removeDefault().element.shape));
});
