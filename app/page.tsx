"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { SAMPLES } from "@/lib/samples";
import { RISK_WEIGHT, type Check, type CheckGroup, type CheckStatus, type Decision, type Invoice, type Packet, type Step, type StreamEvent } from "@/lib/types";

// ---------- Labels and colours ----------

const DECISION: Record<Decision, { label: string; text: string; tone: Tone }> = {
  approve: { label: "Approve funding", text: "text-emerald-700", tone: "pass" },
  review: { label: "Hold for human review", text: "text-amber-600", tone: "flag" },
  reject: { label: "Do not fund", text: "text-rose-700", tone: "fail" },
};

const STATUS: Record<CheckStatus, { label: string; plural: string; chip: string; dot: string; icon: IconName }> = {
  pass: { label: "Pass", plural: "passed", chip: "bg-emerald-600 text-white", dot: "bg-emerald-500", icon: "check" },
  flag: { label: "Flag", plural: "flagged", chip: "bg-amber-400 text-amber-950", dot: "bg-amber-400", icon: "flag" },
  fail: { label: "Fail", plural: "failed", chip: "bg-rose-600 text-white", dot: "bg-rose-500", icon: "x" },
  unknown: { label: "Unknown", plural: "unknown", chip: "bg-slate-500 text-white", dot: "bg-slate-400", icon: "help" },
};
const STATUS_ORDER: CheckStatus[] = ["pass", "flag", "fail", "unknown"];

// Packet sections, in the order the pipeline produces them.
const GROUP_IDS: CheckGroup[] = ["document", "loan_file", "supplier", "project"];
const GROUPS: Record<CheckGroup, { title: string; by: string; working: string }> = {
  document: { title: "Document checks", by: "Deterministic rules, no model", working: "Checking the arithmetic" },
  loan_file: { title: "Loan file match", by: "Lender's own records (demo data), deterministic rules, no model", working: "Matching against the loan file" },
  supplier: { title: "Supplier verification", by: "Supplier agent, independent web sources", working: "The supplier agent is gathering evidence" },
  project: { title: "Project verification", by: "Project agent, NYC permit records and independent web sources", working: "The project agent is gathering evidence" },
};

type NodeId = "extract" | CheckGroup | "decision";
const NODES: Record<NodeId, { title: string; by: string; icon: IconName; agent: string }> = {
  extract: { title: "Read the invoice", by: "Claude extracts every field", icon: "doc", agent: "invoice-extractor" },
  document: { title: "Document rules", by: "Arithmetic and fields, no model", icon: "rules", agent: "document-checker" },
  loan_file: { title: "Loan file match", by: "Lender's records, no model", icon: "bank", agent: "loan-file" },
  supplier: { title: "Supplier agent", by: "Claude and independent web sources", icon: "truck", agent: "supplier-verifier" },
  project: { title: "Project agent", by: "Claude, NYC permits and the web", icon: "building", agent: "project-verifier" },
  decision: { title: "Funding decision", by: "Rules: any fail blocks funding", icon: "scale", agent: "funding-decision" },
};
const COLUMNS: NodeId[][] = [["extract"], ["document", "loan_file"], ["supplier", "project"], ["decision"]];

const AGENT: Record<string, { label: string; cls: string }> = {
  "invoice-extractor": { label: "Extractor", cls: "bg-sky-400/15 text-sky-300 ring-sky-400/30" },
  "document-checker": { label: "Document rules", cls: "bg-slate-400/15 text-slate-300 ring-slate-400/30" },
  "loan-file": { label: "Loan file", cls: "bg-amber-400/15 text-amber-300 ring-amber-400/30" },
  "supplier-verifier": { label: "Supplier agent", cls: "bg-violet-400/15 text-violet-300 ring-violet-400/30" },
  "project-verifier": { label: "Project agent", cls: "bg-teal-400/15 text-teal-300 ring-teal-400/30" },
  "funding-decision": { label: "Decision", cls: "bg-white/15 text-white ring-white/30" },
};

const TOOL_LABEL: Record<string, string> = { web_search: "Web search", nyc_permit_lookup: "NYC permit lookup" };
const STEP_ICON: Record<Step["kind"], IconName> = { llm: "spark", tool: "search", check: "rules", decision: "scale" };

type Tone = "pass" | "flag" | "fail";
type NodeState = "idle" | "waiting" | "running" | "done" | "error";

// ---------- Run state ----------

interface GroupResult {
  checks: Check[];
  summary: string;
  at: number;
}

interface Run {
  startedAt: number;
  endedAt: number | null;
  steps: Step[];
  invoice: Invoice | null;
  invoiceAt: number | null;
  groups: Partial<Record<CheckGroup, GroupResult>>;
  evidence: Packet["evidence"];
  status: string | null;
  packet: Packet | null;
  error: string | null;
}

const newRun = (at: number): Run => ({
  startedAt: at,
  endedAt: null,
  steps: [],
  invoice: null,
  invoiceAt: null,
  groups: {},
  evidence: { loanFile: null, permits: [], permitSources: [] },
  status: null,
  packet: null,
  error: null,
});

function apply(run: Run, ev: StreamEvent, at: number): Run {
  switch (ev.type) {
    case "step":
      return { ...run, steps: [...run.steps, ev.step] };
    case "invoice":
      return { ...run, invoice: ev.invoice, invoiceAt: at };
    case "checks":
      return { ...run, groups: { ...run.groups, [ev.group]: { checks: ev.checks, summary: ev.summary, at } }, evidence: { ...run.evidence, ...ev.evidence } };
    case "status":
      return { ...run, status: ev.message };
    case "packet": {
      const p = ev.packet;
      const summaries: Record<CheckGroup, string> = { document: "", loan_file: p.summaries.loanFile, supplier: p.summaries.supplier, project: p.summaries.project };
      const groups = { ...run.groups };
      for (const g of GROUP_IDS) groups[g] ??= { checks: p.checks.filter((c) => c.group === g), summary: summaries[g], at };
      return { ...run, packet: p, invoice: p.invoice, invoiceAt: run.invoiceAt ?? at, groups, evidence: p.evidence, status: null, endedAt: at };
    }
    case "error":
      return { ...run, error: ev.message, endedAt: at };
  }
}

const worst = (checks: Check[]): Tone => (checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status !== "pass") ? "flag" : "pass");

interface NodeView {
  state: NodeState;
  tone: Tone | null;
  note: string;
  elapsedMs: number | null;
  checks: Check[];
}

function nodeView(id: NodeId, run: Run | null, now: number): NodeView {
  const meta = NODES[id];
  if (!run) return { state: "idle", tone: null, note: meta.by, elapsedMs: null, checks: [] };
  const live = run.endedAt == null;
  const span = (from: number | null, to: number | null) => (from == null ? null : Math.max(0, (to ?? run.endedAt ?? now) - from));
  const stopped = (v: NodeView): NodeView => (!live && v.state === "running" ? { ...v, state: "error", note: "Stopped before it finished" } : !live && v.state === "waiting" ? { ...v, note: "Did not run" } : v);

  if (id === "extract") {
    if (run.invoice) return { state: "done", tone: "pass", note: `${run.invoice.line_items.length} line items read`, elapsedMs: span(run.startedAt, run.invoiceAt), checks: [] };
    return stopped({ state: "running", tone: null, note: "Reading the invoice", elapsedMs: span(run.startedAt, null), checks: [] });
  }

  if (id === "decision") {
    if (run.packet) return { state: "done", tone: DECISION[run.packet.decision].tone, note: DECISION[run.packet.decision].label, elapsedMs: null, checks: [] };
    const ready = GROUP_IDS.every((g) => run.groups[g]);
    return stopped({ state: ready ? "running" : "waiting", tone: null, note: ready ? (run.status ?? "Weighing the evidence") : meta.by, elapsedMs: null, checks: [] });
  }

  const result = run.groups[id];
  const isAgent = id === "supplier" || id === "project";
  if (result) {
    const elapsedMs = isAgent ? span(run.invoiceAt, result.at) : null;
    if (!result.checks.length) return { state: "error", tone: null, note: "No verdict. Counts against approval.", elapsedMs, checks: [] };
    const count = (s: CheckStatus) => result.checks.filter((c) => c.status === s).length;
    const note = STATUS_ORDER.filter((s) => count(s)).map((s) => `${count(s)} ${STATUS[s].plural}`).join(", ");
    return { state: "done", tone: worst(result.checks), note, elapsedMs, checks: result.checks };
  }
  if (!run.invoice) return stopped({ state: "waiting", tone: null, note: meta.by, elapsedMs: null, checks: [] });
  const last = run.steps.findLast((s) => s.agent === meta.agent);
  const note = !last ? "Planning what to check" : last.kind === "tool" ? `${TOOL_LABEL[last.name] ?? last.name}: ${last.input}` : last.name;
  return stopped({ state: "running", tone: null, note, elapsedMs: isAgent ? span(run.invoiceAt, null) : null, checks: [] });
}

// ---------- Small helpers ----------

const money = (n: number | null | undefined) => (n == null ? "-" : n.toLocaleString("en-US", { style: "currency", currency: "USD" }));
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

function hostOf(u: string) {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
}

function readFile(file: File): Promise<{ mediaType: string; data: string; name: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ mediaType: file.type, data: String(r.result).split(",")[1] ?? "", name: file.name });
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

// A clock that ticks only while something is running.
function useNow(active: boolean) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function useCountUp(target: number, ms = 700) {
  const [value, setValue] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    const from = shown.current;
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      shown.current = from + (target - from) * (1 - Math.pow(1 - p, 3));
      setValue(shown.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return Math.round(value);
}

type IconName = "check" | "x" | "flag" | "help" | "search" | "doc" | "rules" | "bank" | "truck" | "building" | "scale" | "spark" | "shield" | "alert" | "upload";

const ICONS: Record<IconName, ReactNode> = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  flag: (
    <>
      <path d="M5 21V4" />
      <path d="M5 4h12l-2.5 4 2.5 4H5" />
    </>
  ),
  help: (
    <>
      <path d="M9.2 9a2.9 2.9 0 1 1 4.2 2.6c-.9.5-1.4 1.1-1.4 2.1" />
      <path d="M12 17.5h.01" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="M20 20l-4.5-4.5" />
    </>
  ),
  doc: (
    <>
      <path d="M7 3h7l4 4v14H7z" />
      <path d="M14 3v4h4M10 12h5M10 16h5" />
    </>
  ),
  rules: <path d="M4 6h3M10 6h10M4 12h3M10 12h10M4 18h3M10 18h10" />,
  bank: (
    <>
      <path d="M3 10l9-6 9 6z" />
      <path d="M6 10v8M10 10v8M14 10v8M18 10v8M3 20h18" />
    </>
  ),
  truck: (
    <>
      <path d="M2 6h11v10H2zM13 10h5l3 3v3h-8" />
      <circle cx="6.5" cy="18" r="1.8" />
      <circle cx="17" cy="18" r="1.8" />
    </>
  ),
  building: (
    <>
      <path d="M5 21V4h9v17M14 10h5v11M3 21h18" />
      <path d="M8.5 8h2M8.5 12h2M8.5 16h2" />
    </>
  ),
  scale: (
    <>
      <path d="M12 4v16M7 20h10M5 7h14" />
      <path d="M5 7l-3 6a3 3 0 0 0 6 0zM19 7l-3 6a3 3 0 0 0 6 0z" />
    </>
  ),
  spark: <path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z" />,
  shield: (
    <>
      <path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6z" />
      <path d="M9 12l2.2 2.2L15 10.4" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4l9 16H3z" />
      <path d="M12 10v4M12 17h.01" />
    </>
  ),
  upload: <path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M5 19h14" />,
};

function Icon({ name, className = "h-4 w-4" }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {ICONS[name]}
    </svg>
  );
}

const Dots = () => (
  <span className="dots" aria-hidden>
    <span />
    <span />
    <span />
  </span>
);

// ---------- Page ----------

export default function Home() {
  const [text, setText] = useState(SAMPLES[0].text);
  const [sampleId, setSampleId] = useState<string | null>(SAMPLES[0].id);
  const [file, setFile] = useState<File | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  // The invoice card folds down once a run starts, so the live feed is in view.
  const [editing, setEditing] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const running = !!run && run.endedAt == null;
  const now = useNow(running);

  async function start() {
    setRun(newRun(Date.now()));
    setEditing(false);
    const push = (ev: StreamEvent) => {
      const at = Date.now();
      setRun((r) => r && apply(r, ev, at));
    };
    try {
      const body = file ? { file: await readFile(file) } : { text };
      const res = await fetch("/api/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.error ?? `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) push(JSON.parse(line) as StreamEvent);
      }
    } catch (e) {
      push({ type: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      const at = Date.now();
      setRun((r) => (r && r.endedAt == null ? { ...r, endedAt: at, error: r.error ?? "The connection closed before the packet was finished." } : r));
    }
  }

  const scanning = running && !run?.invoice;
  const folded = !!run && !editing;
  const source = file ? file.name : (SAMPLES.find((s) => s.id === sampleId)?.label ?? "Pasted invoice");

  return (
    <div className="min-h-screen">
      <div className="backdrop" />

      <header className="border-b border-white/10">
        <div className="mx-auto flex max-w-[92rem] flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-sky-400 to-indigo-400 text-slate-950 shadow-lg shadow-sky-500/30">
              <Icon name="shield" className="h-6 w-6" />
            </span>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-white">Invoice Verifier</h1>
              <p className="text-sm text-slate-400">Fraud signals for construction materials invoices, before a lender funds them or an insurer pays out on them.</p>
            </div>
          </div>
          <p className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300">
            <span className="live-dot text-emerald-400" />
            Every agent step is traced in PRISM
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-[92rem] space-y-5 px-5 py-5">
        <Flow run={run} now={now} />

        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <section className="space-y-5">
            <div className="panel rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <h2 className="min-w-0 truncate text-sm font-semibold text-white">
                  Invoice{folded && <span className="font-normal text-slate-400"> · {source}</span>}
                </h2>
                {folded ? (
                  <span className="flex shrink-0 gap-2">
                    <button type="button" disabled={running} onClick={() => setEditing(true)} className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-slate-300 hover:border-white/30 disabled:cursor-not-allowed disabled:opacity-50">
                      Change invoice
                    </button>
                    <button type="button" disabled={running} onClick={start} className="rounded-lg border border-sky-400/50 bg-sky-400/10 px-2.5 py-1 text-xs font-semibold text-sky-200 hover:border-sky-300 disabled:cursor-not-allowed disabled:opacity-50">
                      {running ? "Verifying" : "Verify again"}
                    </button>
                  </span>
                ) : (
                  <span className="text-xs text-slate-400">Untrusted input. Nothing printed on it counts as evidence.</span>
                )}
              </div>
              <div className={`mt-3 grid grid-cols-2 gap-2 ${folded ? "hidden" : ""}`}>
                {SAMPLES.map((s) => {
                  const on = sampleId === s.id && !file;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      disabled={running}
                      onClick={() => {
                        setText(s.text);
                        setSampleId(s.id);
                        setFile(null);
                        if (fileRef.current) fileRef.current.value = "";
                      }}
                      className={`rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${on ? "border-sky-400/70 bg-sky-400/10" : "border-white/10 bg-white/[0.03] hover:border-white/30"}`}
                    >
                      <span className="block text-xs font-semibold text-white">{s.label}</span>
                      <span className="mt-0.5 line-clamp-2 block text-[11px] leading-snug text-slate-400">{s.hint}</span>
                    </button>
                  );
                })}
              </div>
              <div className={`relative mt-3 overflow-hidden rounded-xl border border-white/10 ${scanning ? "scan" : ""}`}>
                <textarea
                  value={file ? `Uploaded file: ${file.name}` : text}
                  onChange={(e) => {
                    setText(e.target.value);
                    setSampleId(null);
                  }}
                  disabled={!!file || running}
                  spellCheck={false}
                  className={`block w-full resize-none bg-slate-950/60 p-3 font-mono text-xs leading-relaxed text-slate-300 transition-[height] duration-500 focus:outline-none ${folded ? "h-24" : "h-72"}`}
                  placeholder="Paste invoice text here"
                />
              </div>
              <div className={`mt-3 flex flex-wrap items-center justify-between gap-3 ${folded ? "hidden" : ""}`}>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-300 hover:border-white/30">
                  <Icon name="upload" />
                  <span className="max-w-[14rem] truncate">{file ? file.name : "Upload a PDF or image"}</span>
                  <input ref={fileRef} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="sr-only" />
                </label>
                <button type="button" onClick={start} disabled={running || (!file && !text.trim())} className="cta flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-slate-950">
                  {running ? (
                    <>
                      Verifying <Dots />
                    </>
                  ) : run ? (
                    "Verify again"
                  ) : (
                    "Verify invoice"
                  )}
                </button>
              </div>
            </div>

            <Feed run={run} now={now} />
          </section>

          <section className="space-y-3">
            {run?.error && (
              <div className="rise flex items-start gap-3 rounded-2xl border border-rose-400/50 bg-rose-500/10 p-4 text-sm text-rose-100">
                <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
                <div>
                  <p className="font-semibold">The run did not finish</p>
                  <p className="text-rose-200">{run.error}</p>
                </div>
              </div>
            )}
            <PacketView key={run?.startedAt ?? 0} run={run} now={now} />
          </section>
        </div>
      </main>
    </div>
  );
}

// ---------- Pipeline strip ----------

function Flow({ run, now }: { run: Run | null; now: number }) {
  const views = Object.fromEntries((Object.keys(NODES) as NodeId[]).map((id) => [id, nodeView(id, run, now)])) as Record<NodeId, NodeView>;
  const live = !!run && run.endedAt == null;
  const total = run ? Math.max(0, (run.endedAt ?? now) - run.startedAt) : 0;
  const failedSteps = run?.steps.filter((s) => s.status === "error").length ?? 0;

  const wire = (to: NodeId[]) => {
    const states = to.map((id) => views[id].state);
    if (states.some((s) => s === "running")) return "active";
    if (states.every((s) => s === "done" || s === "error")) return "done";
    return "idle";
  };

  return (
    <section className="panel rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold text-white">Verification pipeline</h2>
          {run && (
            <span className={`flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium tabular-nums ${live ? "bg-sky-400/15 text-sky-300" : run.packet ? "bg-emerald-400/15 text-emerald-300" : "bg-rose-400/15 text-rose-300"}`}>
              {live && <span className="live-dot" />}
              {live ? `Running ${secs(total)}` : run.packet ? `Finished in ${secs(total)}` : `Stopped after ${secs(total)}`}
            </span>
          )}
          {run && run.steps.length > 0 && (
            <span className="text-xs tabular-nums text-slate-400">
              {run.steps.length} steps, {failedSteps ? <span className="font-semibold text-rose-300">{failedSteps} failed</span> : "none failed"}
            </span>
          )}
        </div>
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
          {STATUS_ORDER.map((s) => (
            <li key={s} className="flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${STATUS[s].dot}`} />
              {STATUS[s].label}
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-4 grid items-center gap-3 lg:grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)_2rem_minmax(0,1.2fr)_2rem_minmax(0,1fr)] lg:gap-2">
        {COLUMNS.map((col, i) => (
          <FlowColumn key={col.join()} wire={i > 0 ? wire(col) : null}>
            {col.map((id) => (
              <FlowNode key={id} id={id} view={views[id]} />
            ))}
          </FlowColumn>
        ))}
      </div>
    </section>
  );
}

function FlowColumn({ wire, children }: { wire: string | null; children: ReactNode }) {
  return (
    <>
      {wire && <div className="wire hidden lg:block" data-state={wire} />}
      <div className="flex flex-col gap-2">{children}</div>
    </>
  );
}

function FlowNode({ id, view }: { id: NodeId; view: NodeView }) {
  const meta = NODES[id];
  const badge: IconName = view.state === "error" ? "alert" : view.tone === "pass" ? "check" : view.tone === "flag" ? "flag" : view.tone === "fail" ? "x" : meta.icon;
  return (
    <div key={view.state} className="node rounded-xl p-3" data-state={view.state} data-tone={view.tone ?? undefined}>
      <div className="flex items-center gap-3">
        <span className="node-badge relative grid h-9 w-9 shrink-0 place-items-center rounded-lg">
          <Icon name={badge} className="h-5 w-5" />
          {view.state === "running" && <span className="ring-spin" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[13px] font-semibold text-white">{meta.title}</span>
            {view.elapsedMs != null && <span className="shrink-0 text-[11px] tabular-nums text-slate-400">{secs(view.elapsedMs)}</span>}
          </p>
          <p className="truncate text-[11px] text-slate-400" title={view.note}>
            {view.note}
          </p>
        </div>
      </div>
      {view.checks.length > 0 && (
        <div className="mt-2 flex gap-1">
          {view.checks.map((c, i) => (
            <span key={i} title={`${c.name}: ${STATUS[c.status].label}`} style={{ animationDelay: `${i * 80}ms` }} className={`pop h-1.5 flex-1 rounded-full ${STATUS[c.status].dot}`} />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Live activity ----------

function Feed({ run, now }: { run: Run | null; now: number }) {
  const steps = run?.steps ?? [];
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [steps.length]);

  const working = run ? (["extract", "supplier", "project", "decision"] as NodeId[]).filter((id) => nodeView(id, run, now).state === "running") : [];
  const failed = steps.filter((s) => s.status === "error").length;

  return (
    <div className="panel rounded-2xl">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <h2 className="text-sm font-semibold text-white">What the agents did</h2>
        {steps.length > 0 && (
          <span className="flex items-center gap-3 text-xs tabular-nums">
            <span className="flex items-center gap-1 text-emerald-300">
              <Icon name="check" className="h-3.5 w-3.5" />
              {steps.length - failed} worked
            </span>
            <span className={`flex items-center gap-1 ${failed ? "font-semibold text-rose-300" : "text-slate-500"}`}>
              <Icon name="x" className="h-3.5 w-3.5" />
              {failed} failed
            </span>
          </span>
        )}
      </div>
      {!run ? (
        <p className="px-4 py-4 text-sm text-slate-400">Each model call, web search and permit lookup appears here as it happens, with what worked and what failed.</p>
      ) : (
        <ol ref={listRef} className="feed max-h-[30rem] space-y-1.5 overflow-y-auto p-2">
          {steps.map((s) => (
            <StepRow key={s.id} step={s} />
          ))}
          {working.map((id) => (
            <li key={id} className="slide-in flex items-center gap-2 rounded-lg px-2 py-2 text-xs text-sky-300">
              <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${AGENT[NODES[id].agent].cls}`}>{AGENT[NODES[id].agent].label}</span>
              working
              <Dots />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function StepRow({ step: s }: { step: Step }) {
  const agent = AGENT[s.agent] ?? { label: s.agent, cls: "bg-white/10 text-slate-200 ring-white/20" };
  const bad = s.status === "error";
  return (
    <li className={`slide-in rounded-lg border px-2.5 py-2 ${bad ? "border-rose-400/50 bg-rose-500/10" : "border-transparent bg-white/[0.03]"}`}>
      <div className="flex items-center gap-2">
        <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${bad ? "bg-rose-500 text-white" : "bg-emerald-500/20 text-emerald-300"}`}>
          <Icon name={bad ? "x" : "check"} className="h-3 w-3" />
        </span>
        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${agent.cls}`}>{agent.label}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-white">
          <Icon name={STEP_ICON[s.kind]} className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="truncate">{TOOL_LABEL[s.name] ?? s.name}</span>
        </span>
        {bad && <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-rose-300">failed</span>}
        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-slate-500">{secs(s.durationMs)}</span>
      </div>
      {s.kind === "tool" && s.input && <p className="mt-1 break-words pl-7 font-mono text-xs text-sky-200">{s.input}</p>}
      {s.output && <p className={`mt-1 line-clamp-2 whitespace-pre-line break-words pl-7 text-xs ${bad ? "text-rose-200" : "text-slate-400"}`}>{s.output}</p>}
    </li>
  );
}

// ---------- Evidence packet ----------

function PacketView({ run, now }: { run: Run | null; now: number }) {
  const inv = run?.invoice ?? null;
  const packet = run?.packet ?? null;
  const checks = GROUP_IDS.flatMap((g) => run?.groups[g]?.checks ?? []);
  const risk = packet?.riskScore ?? Math.min(100, checks.reduce((s, c) => s + RISK_WEIGHT[c.status], 0));
  const sectionsIn = GROUP_IDS.filter((g) => run?.groups[g]).length;
  const decision = packet ? DECISION[packet.decision] : null;

  return (
    <div className="paper overflow-hidden rounded-2xl" data-sealed={!!packet}>
      <div className="flex min-h-[6.5rem] items-start justify-between gap-4 border-b border-slate-900/10 px-6 pb-4 pt-5">
        <div className="min-w-0">
          <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-slate-500">Evidence packet{packet ? ` · ${packet.runId.slice(0, 8)}` : ""}</p>
          {inv ? (
            <div className="rise">
              <h2 className="mt-1 truncate text-xl font-semibold tracking-tight">{inv.supplier.name ?? "Unnamed supplier"}</h2>
              <p className="truncate text-sm text-slate-600">
                {[inv.invoice_number && `Invoice ${inv.invoice_number}`, money(inv.total), inv.project.name ?? inv.project.address].filter(Boolean).join(" · ")}
              </p>
            </div>
          ) : (
            <>
              <h2 className="mt-1 text-xl font-semibold tracking-tight text-slate-400">{run ? "Reading the invoice" : "No invoice yet"}</h2>
              <p className="text-sm text-slate-500">{run ? "The packet fills in as each check lands." : "Pick a sample or paste an invoice, then run the verification."}</p>
            </>
          )}
        </div>
        <div className="shrink-0 pt-1">
          {decision ? (
            <span className={`stamp max-w-[13rem] text-lg ${decision.text}`}>{decision.label}</span>
          ) : (
            <span className="block rounded-lg border-2 border-dashed border-slate-900/20 px-3 py-2 text-center text-xs font-semibold uppercase tracking-widest text-slate-400">
              Decision
              <br />
              {run && run.endedAt == null ? "pending" : run ? "not reached" : "awaits"}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-4 border-b border-slate-900/10 px-6 py-4">
        <Gauge value={risk} idle={!checks.length} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {STATUS_ORDER.map((s) => (
              <Tally key={s} status={s} n={checks.filter((c) => c.status === s).length} />
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-1">
            {checks.map((c, i) => (
              <span key={`${c.group}-${i}`} title={`${c.name}: ${STATUS[c.status].label}`} className={`pop grid h-5 w-5 place-items-center rounded ${STATUS[c.status].chip}`}>
                <Icon name={STATUS[c.status].icon} className="h-3 w-3" />
              </span>
            ))}
            {run && !packet && run.endedAt == null && <span className="shimmer h-5 w-16 rounded" />}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {packet
              ? `All four evidence sets in. Finished in ${(packet.durationMs / 1000).toFixed(0)}s.`
              : run
                ? `${sectionsIn} of 4 evidence sets in${run.status ? `. ${run.status}.` : "."}`
                : "Four evidence sets go into every packet: document rules, the loan file, the supplier and the project."}
          </p>
        </div>
      </div>

      <div className="grid gap-x-6 gap-y-3 border-b border-slate-900/10 px-6 py-4 text-sm sm:grid-cols-3">
        <Field label="Supplier" value={inv?.supplier.name} ready={!!inv} i={0} />
        <Field label="Invoice" value={inv && [inv.invoice_number, inv.invoice_date].filter(Boolean).join(" · ")} ready={!!inv} i={1} />
        <Field label="Total" value={inv && money(inv.total)} ready={!!inv} i={2} />
        <Field label="Project" value={inv && (inv.project.name ?? inv.project.address)} ready={!!inv} i={3} />
        <Field label="Billed to" value={inv?.bill_to.name} ready={!!inv} i={4} />
        <Field label="Ship to" value={inv?.ship_to_address} ready={!!inv} i={5} />
      </div>

      {GROUP_IDS.map((g) => (
        <Section key={g} id={g} run={run} now={now} />
      ))}

      {packet && (
        <div className="rise space-y-3 px-6 py-4">
          <details className="rounded-lg border border-slate-900/10 bg-white/50 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold">Decision memo</summary>
            <p className="mt-2 whitespace-pre-line text-sm text-slate-700">{packet.memo}</p>
          </details>
          <p className="flex items-start gap-2 text-xs text-slate-600">
            <span className={`live-dot mt-1 shrink-0 ${packet.prism.enabled && !packet.prism.errors.length ? "text-emerald-600" : "text-amber-500"}`} />
            <span>
              <span className="font-semibold text-slate-900">PRISM: </span>
              {packet.prism.enabled
                ? packet.prism.errors.length
                  ? `Tracing is on, but ${packet.prism.errors.length} request(s) failed: ${packet.prism.errors.join("; ")}`
                  : `${packet.prism.sent} agent traces sent. Session ${packet.runId}`
                : "Tracing is not configured on this deployment."}
            </span>
          </p>
        </div>
      )}
    </div>
  );
}

function Gauge({ value, idle }: { value: number; idle: boolean }) {
  const shown = useCountUp(value);
  const r = 30;
  const c = 2 * Math.PI * r;
  const stroke = idle ? "#94a3b8" : value >= RISK_WEIGHT.fail ? "#e11d48" : value > 0 ? "#f59e0b" : "#059669";
  return (
    <div className="flex items-center gap-3">
      <div className="relative h-20 w-20">
        <svg viewBox="0 0 72 72" className="h-20 w-20 -rotate-90">
          <circle cx="36" cy="36" r={r} fill="none" stroke="rgba(28,35,51,0.1)" strokeWidth="7" />
          <circle className="gauge-arc" cx="36" cy="36" r={r} fill="none" stroke={stroke} strokeWidth="7" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(value, idle ? 0 : 3) / 100)} />
        </svg>
        <span className="absolute inset-0 grid place-items-center text-2xl font-semibold tabular-nums">{idle ? "-" : shown}</span>
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Risk score</p>
        <p className="text-xs text-slate-500">out of 100</p>
      </div>
    </div>
  );
}

function Tally({ status, n }: { status: CheckStatus; n: number }) {
  const shown = useCountUp(n, 400);
  return (
    <p className={`flex items-baseline gap-1.5 ${n ? "" : "opacity-40"}`}>
      <span className={`h-2.5 w-2.5 self-center rounded-full ${STATUS[status].dot}`} />
      <span className="text-xl font-semibold tabular-nums">{shown}</span>
      <span className="text-xs text-slate-600">{STATUS[status].plural}</span>
    </p>
  );
}

function Field({ label, value, ready, i }: { label: string; value: string | null | undefined; ready: boolean; i: number }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">{label}</p>
      {ready ? (
        <p className="rise truncate font-medium" style={{ animationDelay: `${i * 60}ms` }} title={value ?? ""}>
          {value || "-"}
        </p>
      ) : (
        <span className="shimmer mt-1 block h-4 w-3/4 rounded" />
      )}
    </div>
  );
}

function Section({ id, run, now }: { id: CheckGroup; run: Run | null; now: number }) {
  const g = GROUPS[id];
  const result = run?.groups[id];
  const view = nodeView(id, run, now);
  const permits = id === "project" ? (run?.evidence.permits ?? []) : [];
  const loan = id === "loan_file" ? (run?.evidence.loanFile ?? null) : null;
  const stepCount = run?.steps.filter((s) => s.agent === NODES[id].agent).length ?? 0;

  return (
    <div className="border-b border-slate-900/10 last:border-b-0">
      <div className="flex items-start justify-between gap-3 px-6 pt-4">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Icon name={NODES[id].icon} className="h-4 w-4 text-slate-500" />
            {g.title}
          </h3>
          <p className="text-xs text-slate-500">{g.by}</p>
        </div>
        {result && result.checks.length > 0 && (
          <div className="flex shrink-0 gap-1">
            {STATUS_ORDER.map((s) => {
              const n = result.checks.filter((c) => c.status === s).length;
              return n ? (
                <span key={s} className={`pop rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums ${STATUS[s].chip}`}>
                  {n} {STATUS[s].plural}
                </span>
              ) : null;
            })}
          </div>
        )}
      </div>

      {!result ? (
        <div className="px-6 pb-4 pt-3">
          {view.state === "running" ? (
            <>
              <p className="flex items-center gap-2 text-xs font-medium text-sky-700">
                <Dots />
                {g.working}
                {stepCount > 0 && `, ${stepCount} step${stepCount === 1 ? "" : "s"} so far`}
              </p>
              <span className="shimmer mt-3 block h-3 w-11/12 rounded" />
              <span className="shimmer mt-2 block h-3 w-8/12 rounded" />
            </>
          ) : (
            <p className="text-xs text-slate-400">{view.state === "error" ? "Stopped before a result came back." : run?.endedAt != null ? "Did not run." : run ? "Waiting for the invoice to be read." : "Waiting for an invoice."}</p>
          )}
        </div>
      ) : result.checks.length === 0 ? (
        <p className="rise mx-6 mb-4 mt-3 flex items-start gap-2 rounded-lg bg-rose-600/10 px-3 py-2 text-sm text-rose-800">
          <Icon name="alert" className="mt-0.5 shrink-0" />
          <span>
            <span className="font-semibold">No result. This counts against approval. </span>
            {result.summary}
          </span>
        </p>
      ) : (
        <div className="pb-2">
          {result.summary && <p className="rise px-6 pt-2 text-sm text-slate-700">{result.summary}</p>}
          <ul className="mt-2 divide-y divide-slate-900/5">
            {result.checks.map((c, i) => (
              <CheckRow key={i} check={c} i={i} />
            ))}
          </ul>
        </div>
      )}

      {loan && (
        <div className="rise mx-6 mb-4 grid gap-x-6 gap-y-1 rounded-lg border border-slate-900/10 bg-white/50 px-4 py-3 text-xs sm:grid-cols-2">
          <p className="font-semibold sm:col-span-2">
            Loan file record {loan.loanId}: {loan.project}
          </p>
          <p className="text-slate-600">Borrower: {loan.borrower}</p>
          <p className="text-slate-600">General contractor: {loan.generalContractor}</p>
          <p className="text-slate-600">Job site: {loan.jobSite}</p>
          <p className="text-slate-600">{loan.purchaseOrder ? `Purchase order ${loan.purchaseOrder.po}: ${loan.purchaseOrder.supplier}, ${money(loan.purchaseOrder.amount)}` : "No purchase order on file matches the invoice."}</p>
        </div>
      )}

      {permits.length > 0 && (
        <div className="rise mx-6 mb-4 rounded-lg border border-slate-900/10 bg-white/50 px-4 py-3">
          <p className="text-xs font-semibold">
            Permit records pulled: {permits.length} from NYC Department of Buildings
            {run?.evidence.permitSources[0] && (
              <a href={run.evidence.permitSources[0]} target="_blank" rel="noreferrer" className="ml-2 font-normal text-sky-700 underline decoration-sky-300 hover:decoration-sky-700">
                open the record
              </a>
            )}
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-xs">
              <thead className="text-slate-500">
                <tr>
                  <th className="py-1 pr-3 font-medium">Work</th>
                  <th className="py-1 pr-3 font-medium">Permit holder</th>
                  <th className="py-1 pr-3 font-medium">Owner</th>
                  <th className="py-1 pr-3 font-medium">Issued</th>
                  <th className="py-1 pr-3 font-medium">Expires</th>
                  <th className="py-1 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/5 text-slate-700">
                {permits.slice(0, 8).map((p) => (
                  <tr key={p.permit} title={p.description}>
                    <td className="py-1 pr-3">{p.workType}</td>
                    <td className="py-1 pr-3">{p.permittee}</td>
                    <td className="py-1 pr-3">{p.owner}</td>
                    <td className="py-1 pr-3 tabular-nums">{p.issued ?? "-"}</td>
                    <td className="py-1 pr-3 tabular-nums">{p.expires ?? "-"}</td>
                    <td className="py-1">{p.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function CheckRow({ check, i }: { check: Check; i: number }) {
  const s = STATUS[check.status];
  return (
    <li className="rise flex gap-3 px-6 py-2.5" style={{ animationDelay: `${120 + i * 90}ms` }}>
      <span className={`mt-0.5 flex h-fit w-[5.25rem] shrink-0 items-center justify-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ${s.chip}`}>
        <Icon name={s.icon} className="h-3 w-3" />
        {s.label}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold">{check.name}</p>
        <p className="text-sm text-slate-700">{check.finding}</p>
        {check.sources.length > 0 && (
          <p className="mt-1 flex flex-wrap gap-1.5 text-xs">
            {check.sources.map((u) => (
              <a key={u} href={u} target="_blank" rel="noreferrer" className="max-w-full truncate rounded-full border border-slate-900/15 bg-white/60 px-2 py-0.5 text-sky-800 hover:border-sky-600">
                {hostOf(u)}
              </a>
            ))}
          </p>
        )}
      </div>
    </li>
  );
}
