// PRISM by Block Convey: one trace per agent, with a span for every step it took.
// Docs: https://blockconvey.com/docs — POST /api/traces and POST /api/spans/ingest.
import type { Step } from "./types";

const HOST = process.env.PRISMTRACE_HOST || "https://api.prism.blockconvey.com";

export function prismEnabled() {
  return Boolean(process.env.PRISMTRACE_API_KEY && process.env.PRISMTRACE_PROJECT_ID);
}

async function post(path: string, body: unknown): Promise<string | null> {
  try {
    const res = await fetch(HOST + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PRISMtrace-Key": process.env.PRISMTRACE_API_KEY!,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return `${path} ${res.status} ${text.slice(0, 200)}`;
    }
    return null;
  } catch (e) {
    return `${path} ${e instanceof Error ? e.message : String(e)}`;
  }
}

export interface AgentTrace {
  agentId: string;
  agentName: string;
  model: string;
  input: string;
  output: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  steps: Step[];
  metadata?: Record<string, unknown>;
}

const SPAN_TYPE: Record<Step["kind"], string> = {
  llm: "llm",
  tool: "tool",
  check: "tool",
  decision: "chain",
};

// Sends the trace, then its spans. Returns a list of error strings (empty on success).
export async function sendAgentTrace(runId: string, t: AgentTrace): Promise<string[]> {
  if (!prismEnabled()) return [];
  const project_id = process.env.PRISMTRACE_PROJECT_ID!;
  const trace_id = `${runId}-${t.agentId}`;
  const errors: string[] = [];

  const traceErr = await post("/api/traces", {
    project_id,
    trace_id,
    session_id: runId,
    agent_id: t.agentId,
    agent_name: t.agentName,
    model: t.model,
    input_messages: [{ role: "user", content: t.input }],
    output_message: t.output,
    latency_ms: t.latencyMs,
    token_count_input: t.inputTokens,
    token_count_output: t.outputTokens,
    metadata: t.metadata ?? {},
  });
  if (traceErr) errors.push(traceErr);

  if (t.steps.length) {
    const spanErr = await post("/api/spans/ingest", {
      trace_id,
      project_id,
      session_id: runId,
      spans: t.steps.map((s) => ({
        span_id: s.id,
        name: s.name,
        span_type: SPAN_TYPE[s.kind],
        start_time: s.startedAt,
        end_time: s.endedAt,
        duration_ms: s.durationMs,
        status: s.status,
        input_text: s.input.slice(0, 8000),
        output_text: s.output.slice(0, 8000),
        model: s.kind === "llm" ? t.model : undefined,
      })),
    });
    if (spanErr) errors.push(spanErr);
  }
  return errors;
}
