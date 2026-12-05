import { test } from 'node:test';
import assert from 'node:assert/strict';

// env.ts validates these at import; no DB connection is made by these tests.
process.env['DATABASE_URL'] ??= 'postgresql://unused@localhost/unused';
process.env['JWT_ACCESS_SECRET'] ??= 'test';
process.env['JWT_REFRESH_SECRET'] ??= 'test';
process.env['GEMINI_API_KEY'] = 'test-key';
process.env['LOG_LEVEL'] = 'silent';

const validPlan = {
  sprints: [{ name: 'Sprint 1', goal: '', startDate: '2027-01-04', endDate: '2027-01-08' }],
  tasks: [{ title: 'T', sprintName: 'Sprint 1', priority: 'P1', hours: 1, description: '', acceptanceCriteria: [] }],
  newMembers: [],
};

function geminiReply(body: unknown, status = 200) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}
const ok = (text: string, finishReason = 'STOP') => ({
  candidates: [{ content: { parts: [{ text }] }, finishReason }],
});

test('callGemini maps failures to clear errors', async () => {
  const { callGemini } = await import('./generate.js');

  geminiReply(ok(JSON.stringify(validPlan)));
  assert.equal((await callGemini([])).tasks.length, 1);

  geminiReply({ error: {} }, 429);
  await assert.rejects(callGemini([]), { code: 'AI_RATE_LIMITED', statusCode: 503 });

  geminiReply({ error: {} }, 404); // e.g. wrong GEMINI_MODEL
  await assert.rejects(callGemini([]), { code: 'AI_UNAVAILABLE', statusCode: 502 });

  geminiReply(ok('{"sprints": ['));
  await assert.rejects(callGemini([]), { code: 'AI_INVALID_OUTPUT' });

  geminiReply(ok(JSON.stringify({ ...validPlan, tasks: [] })));
  await assert.rejects(callGemini([]), { code: 'AI_INVALID_OUTPUT' });

  geminiReply(ok('', 'MAX_TOKENS'));
  await assert.rejects(callGemini([]), { code: 'AI_TOO_LARGE' });

  geminiReply({ promptFeedback: { blockReason: 'SAFETY' } });
  await assert.rejects(callGemini([]), { code: 'AI_BLOCKED' });

  globalThis.fetch = (async () => {
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  }) as typeof fetch;
  await assert.rejects(callGemini([]), { code: 'AI_UNAVAILABLE', message: /too long/ });
});
