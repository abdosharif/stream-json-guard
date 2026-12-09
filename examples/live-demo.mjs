import { guardStream, getFieldState } from '../dist/index.js';

async function* mockTokenStream() {
  const tokens = [
    'Sure! Here is the structured summary:\n```json\n',
    '{"title": "Q4 AI ',
    'Report", ',
    '"score": 9',
    '8, ',
    '"highlights": ["Zero ',
    'runtime deps", ',
    '"Path completeness"]',
    '}\n```',
  ];

  for (const chunk of tokens) {
    await new Promise((r) => setTimeout(r, 40));
    yield chunk;
  }
}

for await (const snap of guardStream(mockTokenStream(), { emit: 'changes' })) {
  console.log({
    status: snap.status,
    titleState: getFieldState(snap, 'title'),
    scoreState: getFieldState(snap, 'score'),
    completedFields: snap.completedFields,
    data: snap.data,
  });
}
