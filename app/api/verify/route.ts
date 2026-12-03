import { verifyInvoice } from "@/lib/pipeline";
import type { StreamEvent } from "@/lib/types";

export const maxDuration = 300;

// Streams the agents' steps as they happen (one JSON object per line),
// then the finished evidence packet.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { text?: string; file?: { mediaType: string; data: string; name?: string } } | null;
  if (!body || (!body.text?.trim() && !body.file?.data)) {
    return Response.json({ error: "Send invoice text or a file." }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: StreamEvent) => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      try {
        const packet = await verifyInvoice({ text: body.text?.trim() || undefined, file: body.file }, (step) => send({ type: "step", step }), send);
        send({ type: "packet", packet });
      } catch (e) {
        send({ type: "error", message: e instanceof Error ? e.message : String(e) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  });
}
