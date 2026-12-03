// Deterministic document checks. No model involved, so these cannot be talked
// out of their answer by text inside the invoice.
import type { Check, Invoice } from "./types";

const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.02, Math.abs(b) * 0.001);
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

export function documentChecks(inv: Invoice): Check[] {
  const checks: Check[] = [];

  // Line arithmetic: quantity x unit price = amount
  const bad = inv.line_items.filter(
    (l) => l.quantity != null && l.unit_price != null && l.amount != null && !near(l.quantity * l.unit_price, l.amount),
  );
  const checkable = inv.line_items.filter((l) => l.quantity != null && l.unit_price != null && l.amount != null);
  if (!inv.line_items.length) {
    checks.push({ group: "document", name: "Line item arithmetic", status: "unknown", finding: "No line items could be read from the invoice.", sources: [] });
  } else if (bad.length) {
    checks.push({
      group: "document",
      name: "Line item arithmetic",
      status: "fail",
      finding: bad
        .map((l) => `"${l.description}": ${l.quantity} x ${money(l.unit_price!)} = ${money(l.quantity! * l.unit_price!)}, invoice says ${money(l.amount!)}`)
        .join("; "),
      sources: [],
    });
  } else {
    checks.push({ group: "document", name: "Line item arithmetic", status: checkable.length ? "pass" : "unknown", finding: checkable.length ? `${checkable.length} line items multiply out correctly.` : "Line items have no quantity or unit price to check.", sources: [] });
  }

  // Totals: sum of lines = subtotal; subtotal + tax + freight = total
  const lineSum = inv.line_items.reduce((s, l) => s + (l.amount ?? 0), 0);
  if (inv.total == null) {
    checks.push({ group: "document", name: "Totals add up", status: "unknown", finding: "No invoice total could be read.", sources: [] });
  } else {
    const subtotal = inv.subtotal ?? lineSum;
    const expected = subtotal + (inv.tax ?? 0) + (inv.freight ?? 0);
    const problems: string[] = [];
    if (inv.subtotal != null && inv.line_items.length && !near(lineSum, inv.subtotal)) {
      problems.push(`line items sum to ${money(lineSum)} but subtotal says ${money(inv.subtotal)}`);
    }
    if (!near(expected, inv.total)) {
      problems.push(`subtotal, tax and freight come to ${money(expected)} but total says ${money(inv.total)}`);
    }
    checks.push({
      group: "document",
      name: "Totals add up",
      status: problems.length ? "fail" : "pass",
      finding: problems.length ? problems.join("; ") : `Subtotal, tax and freight add up to the ${money(inv.total)} total.`,
      sources: [],
    });
  }

  // Required fields a lender needs before funding
  const missing = [
    !inv.invoice_number && "invoice number",
    !inv.invoice_date && "invoice date",
    !inv.supplier.name && "supplier name",
    !inv.supplier.address && "supplier address",
    !(inv.project.name || inv.project.address || inv.ship_to_address) && "project or delivery address",
  ].filter(Boolean) as string[];
  checks.push({
    group: "document",
    name: "Required fields present",
    status: missing.length ? "flag" : "pass",
    finding: missing.length ? `Missing: ${missing.join(", ")}.` : "Invoice number, date, supplier and project details are all present.",
    sources: [],
  });

  // Dates
  if (inv.invoice_date) {
    const d = new Date(inv.invoice_date);
    if (!Number.isNaN(d.getTime())) {
      const days = (Date.now() - d.getTime()) / 86_400_000;
      if (days < -1) {
        checks.push({ group: "document", name: "Invoice date", status: "flag", finding: `Invoice is dated in the future (${inv.invoice_date}).`, sources: [] });
      } else if (days > 120) {
        checks.push({ group: "document", name: "Invoice date", status: "flag", finding: `Invoice is ${Math.round(days)} days old (${inv.invoice_date}).`, sources: [] });
      } else {
        checks.push({ group: "document", name: "Invoice date", status: "pass", finding: `Dated ${inv.invoice_date}, ${Math.max(0, Math.round(days))} days ago.`, sources: [] });
      }
    }
  }

  return checks;
}
