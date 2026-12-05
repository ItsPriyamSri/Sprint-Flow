import { z } from 'zod';

export const UpdateMappingSchema = z.object({
  columnMap: z.record(z.string(), z.string()), // { excelHeader: fieldName }
});
export type UpdateMappingInput = z.infer<typeof UpdateMappingSchema>;

export const CommitImportSchema = z.object({
  createSprints: z.boolean().default(true),
  createEpics: z.boolean().default(true),
});
export type CommitImportInput = z.infer<typeof CommitImportSchema>;

// The normalized row shape produced by the import pipeline
export const NormalizedRowSchema = z.object({
  externalId: z.string().optional(),
  title: z.string(),
  sprintName: z.string().optional(),
  epicName: z.string().optional(),
  ownerName: z.string().optional(),
  priority: z.enum(['P0', 'P1', 'P2']).optional(),
  status: z.string().optional(), // maps to column key
  notes: z.string().optional(),
  hoursN: z.number().optional(),
  hoursI: z.number().optional(),
  hoursTotal: z.number().optional(),
});
export type NormalizedRow = z.infer<typeof NormalizedRowSchema>;

// ─── AI sprint generation ────────────────────────────────────────────────────
// Model output contract. Gemini ignores length/count keywords in JSON Schema,
// so this zod schema is the real enforcement; AI_SPRINT_PLAN_JSON_SCHEMA below
// must describe the same shape (checked in ai-plan.test.ts).

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

export const AiSprintPlanSchema = z.object({
  sprints: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        goal: z.string().trim().max(500).default(''),
        startDate: isoDate,
        endDate: isoDate,
      }),
    )
    .min(1)
    .max(26),
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(300),
        epicName: z.string().trim().max(100).nullish(),
        sprintName: z.string().trim().min(1).max(100),
        ownerName: z.string().trim().max(100).nullish(),
        priority: z.enum(['P0', 'P1', 'P2']),
        hours: z.number().min(0).max(500),
        description: z.string().max(4000).default(''),
        acceptanceCriteria: z.array(z.string().max(500)).max(20).default([]),
      }),
    )
    .min(1)
    .max(300),
  newMembers: z
    .array(z.object({ name: z.string().trim().min(1).max(100), roleNote: z.string().max(200).nullish() }))
    .max(30)
    .default([]),
  notes: z.string().max(4000).nullish(),
});
export type AiSprintPlan = z.infer<typeof AiSprintPlanSchema>;

export const AI_SPRINT_PLAN_JSON_SCHEMA = {
  type: 'object',
  properties: {
    sprints: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          goal: { type: 'string' },
          startDate: { type: 'string', description: 'YYYY-MM-DD' },
          endDate: { type: 'string', description: 'YYYY-MM-DD' },
        },
        required: ['name', 'goal', 'startDate', 'endDate'],
      },
    },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          epicName: { type: 'string' },
          sprintName: { type: 'string', description: 'Must equal one of sprints[].name' },
          ownerName: {
            type: 'string',
            description: 'Exact name from the member list or from newMembers; omit if unassigned',
          },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          hours: { type: 'number', description: 'Estimated effort in hours' },
          description: { type: 'string' },
          acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'sprintName', 'priority', 'hours', 'description', 'acceptanceCriteria'],
      },
    },
    newMembers: {
      type: 'array',
      description: 'People the user named in their context who are not in the member list',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, roleNote: { type: 'string' } },
        required: ['name'],
      },
    },
    notes: { type: 'string', description: 'Assumptions you made, for the user to review' },
  },
  required: ['sprints', 'tasks', 'newMembers'],
} as const;
