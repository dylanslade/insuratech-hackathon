import { z } from "zod";

export const InvoiceSchema = z.object({
  invoice_number: z.string().nullable(),
  invoice_date: z.string().nullable(),
  due_date: z.string().nullable(),
  supplier: z.object({
    name: z.string().nullable(),
    address: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    website: z.string().nullable(),
    tax_id: z.string().nullable(),
  }),
  bill_to: z.object({
    name: z.string().nullable(),
    address: z.string().nullable(),
  }),
  project: z.object({
    name: z.string().nullable(),
    address: z.string().nullable(),
    general_contractor: z.string().nullable(),
    owner: z.string().nullable(),
    po_number: z.string().nullable(),
  }),
  ship_to_address: z.string().nullable(),
  line_items: z.array(
    z.object({
      description: z.string(),
      quantity: z.number().nullable(),
      unit: z.string().nullable(),
      unit_price: z.number().nullable(),
      amount: z.number().nullable(),
    }),
  ),
  subtotal: z.number().nullable(),
  tax: z.number().nullable(),
  freight: z.number().nullable(),
  total: z.number().nullable(),
  payment_instructions: z.string().nullable(),
});

export type Invoice = z.infer<typeof InvoiceSchema>;

export type CheckStatus = "pass" | "flag" | "fail" | "unknown";
// Points each check status adds to the risk score. Shared by the decision rules
// and the live score in the UI.
export const RISK_WEIGHT: Record<CheckStatus, number> = { pass: 0, unknown: 8, flag: 15, fail: 35 };
export type CheckGroup = "document" | "loan_file" | "supplier" | "project";

export interface Check {
  group: CheckGroup;
  name: string;
  status: CheckStatus;
  finding: string;
  sources: string[];
}

// A permit from a public register, as pulled by the project agent.
export interface PermitRecord {
  permit: string;
  jobFiling: string;
  address: string;
  workType: string;
  permittee: string;
  owner: string;
  status: string;
  issued: string | null;
  expires: string | null;
  estimatedCost: number | null;
  description: string;
}

// What the lender's loan file holds for the purchase order on the invoice.
export interface LoanFileMatch {
  loanId: string;
  borrower: string;
  project: string;
  generalContractor: string;
  jobSite: string;
  purchaseOrder: { po: string; supplier: string; amount: number } | null;
}

export type Decision = "approve" | "review" | "reject";

export interface Step {
  id: string;
  agent: string;
  kind: "llm" | "tool" | "check" | "decision";
  name: string;
  input: string;
  output: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  status: "ok" | "error";
}

export interface Packet {
  runId: string;
  invoice: Invoice;
  checks: Check[];
  riskScore: number;
  decision: Decision;
  memo: string;
  summaries: { supplier: string; project: string; loanFile: string };
  // The records the checks were run against, kept with the packet.
  evidence: { loanFile: LoanFileMatch | null; permits: PermitRecord[]; permitSources: string[] };
  steps: Step[];
  prism: { enabled: boolean; sent: number; errors: string[] };
  durationMs: number;
}

// "invoice" and "checks" arrive as each stage finishes, so the packet can be
// shown filling in before the final "packet" event.
export type StreamEvent =
  | { type: "step"; step: Step }
  | { type: "invoice"; invoice: Invoice }
  | { type: "checks"; group: CheckGroup; checks: Check[]; summary: string; evidence?: Partial<Packet["evidence"]> }
  | { type: "status"; message: string }
  | { type: "packet"; packet: Packet }
  | { type: "error"; message: string };
