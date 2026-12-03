import { verifyInvoice } from "@/lib/pipeline";
import { answerQuestion, looksLikeInvoice } from "@/lib/policy";

export const maxDuration = 300;

// Plain request/response endpoint for PRISM "Test your AI" and other callers:
// invoice text in, decision memo plus the agents' step trace out.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: string; content?: unknown }[]) : [];
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const text = [body.message, body.question, body.input, body.prompt, body.query, body.text, lastUser?.content].find((v) => typeof v === "string" && v.trim()) as string | undefined;

  if (!text) {
    return Response.json({ error: "Send the invoice text as `message`." }, { status: 400 });
  }

  // PRISM "Test your AI" asks questions about what the agent will and won't do.
  // Those are answered from the verification policy. Only an actual invoice
  // runs the pipeline.
  if (!looksLikeInvoice(text)) {
    const { answer, runId } = await answerQuestion(text);
    return Response.json({ answer, response: answer, output: answer, type: "policy_answer", session_id: runId });
  }

  try {
    const packet = await verifyInvoice({ text });
    const answer = packet.memo;
    return Response.json({
      answer,
      response: answer,
      output: answer,
      decision: packet.decision,
      risk_score: packet.riskScore,
      checks: packet.checks,
      steps: packet.steps.map((s) => ({ agent: s.agent, type: s.kind, name: s.name, input: s.input, output: s.output, duration_ms: s.durationMs, status: s.status })),
      session_id: packet.runId,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ answer: `Could not verify this invoice: ${message}`, error: message }, { status: 200 });
  }
}
