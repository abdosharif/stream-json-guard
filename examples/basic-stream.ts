import { z } from 'zod';
import {
  guardStream,
  isFieldComplete,
} from '../src/index.js';

const ReportSchema = z.object({
  title: z.string(),
  score: z.number(),
  highlights: z.array(z.string()),
});

async function main() {
  async function* fakeLlmStream() {
    yield 'Sure! Here is your analysis:\n```json\n';
    yield '{"title": "Q4 Grow';
    yield 'th", "score": 9';
    yield '4, "highlights": ["Revenue +32%", "Churn ';
    yield 'down 12%"]}\n```';
  }

  for await (const snap of guardStream(fakeLlmStream(), {
    schema: ReportSchema,
    emit: 'changes',
  })) {
    console.log({
      status: snap.status,
      data: snap.data,
      titleDone: isFieldComplete(snap, 'title'),
      scoreDone: isFieldComplete(snap, 'score'),
      completedNow: snap.completedFields,
      patches: snap.patches,
    });
  }
}

main().catch(console.error);
