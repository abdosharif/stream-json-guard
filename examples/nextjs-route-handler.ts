import { z } from 'zod';
import { streamSseJson } from '../src/sse.js';

const InvoiceExtractSchema = z.object({
  vendor: z.string(),
  currency: z.string(),
  total: z.number(),
  items: z.array(
    z.object({
      name: z.string(),
      qty: z.number(),
    }),
  ),
});

/**
 * Example Next.js App Router / Cloudflare Worker / Edge handler
 * proxying an upstream LLM SSE stream and emitting typed partial snapshots as NDJSON.
 */
export async function POST(req: Request): Promise<Response> {
  const upstreamResponse = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ''}`,
    },
    body: await req.text(),
  });

  const encoder = new TextEncoder();

  const ndjsonStream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const snapshot of streamSseJson(upstreamResponse, {
          schema: InvoiceExtractSchema,
          format: 'openai',
          emit: 'changes',
        })) {
          controller.enqueue(
            encoder.encode(
              `${JSON.stringify({
                status: snapshot.status,
                data: snapshot.data,
                completedFields: snapshot.completedFields,
                fields: snapshot.fields,
              })}\n`,
            ),
          );
        }
      } catch (err) {
        controller.enqueue(
          encoder.encode(
            `${JSON.stringify({
              status: 'error',
              message: err instanceof Error ? err.message : 'Stream failed',
            })}\n`,
          ),
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(ndjsonStream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
  });
}
