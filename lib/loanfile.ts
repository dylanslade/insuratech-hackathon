// The lender's own loan file: the funded projects, their purchase orders and
// the invoices already funded. In production this comes from the lender's
// loan system or the subcontractor's Procore or Sage account. Here it is a
// small seeded register, DEMO DATA, so the checks have something to match.
//
// These checks are plain code. Text on the invoice cannot change the result.
import type { Check, Invoice, LoanFileMatch } from "./types";

interface PurchaseOrder {
  po: string;
  supplier: string;
  amount: number;
}

interface Loan {
  loanId: string;
  borrower: string;
  project: string;
  generalContractor: string;
  jobSite: string;
  jobSiteZip: string;
  poPrefix: string;
  purchaseOrders: PurchaseOrder[];
  // Invoices already funded on this loan, as "supplier|invoice number".
  funded: { supplier: string; invoice: string }[];
}

export const LOAN_FILE: Loan[] = [
  {
    loanId: "LN-2041",
    borrower: "Northline Mechanical LLC",
    project: "Meta Richland Parish Data Center - Mechanical Package B",
    generalContractor: "Turner Construction / DPR Construction / Mortenson (joint venture)",
    jobSite: "LA-183, Holly Ridge, LA 71269",
    jobSiteZip: "71269",
    poPrefix: "NM-HYP",
    purchaseOrders: [
      { po: "NM-HYP-0398", supplier: "Ferguson Enterprises", amount: 61_480 },
      { po: "NM-HYP-0412", supplier: "Ferguson Enterprises", amount: 85_241 },
    ],
    funded: [{ supplier: "Ferguson Enterprises", invoice: "8829415" }],
  },
  {
    loanId: "LN-2067",
    borrower: "Northline Mechanical LLC",
    project: "P.S. 4K new school building - plumbing",
    generalContractor: "Forte Construction Corp",
    jobSite: "4012 Fort Hamilton Parkway, Brooklyn, NY 11218",
    jobSiteZip: "11218",
    poPrefix: "NM-PS4",
    purchaseOrders: [{ po: "NM-PS4-0031", supplier: "Ferguson Enterprises", amount: 51_107 }],
    funded: [],
  },
];

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const poKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const company = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !["llc", "inc", "corp", "corporation", "co", "company", "ltd", "lp"].includes(w))
    .join(" ");
const sameCompany = (a: string, b: string) => {
  const x = company(a);
  const y = company(b);
  return Boolean(x && y) && (x === y || x.startsWith(y + " ") || y.startsWith(x + " "));
};
const lastZip = (s: string | null) => s?.match(/\b\d{5}(?=(-\d{4})?\b)/g)?.pop() ?? null;

export function loanFileChecks(inv: Invoice): { checks: Check[]; match: LoanFileMatch | null; summary: string } {
  const check = (name: string, status: Check["status"], finding: string): Check => ({ group: "loan_file", name, status, finding, sources: [] });
  const po = inv.project.po_number?.trim();

  if (!po) {
    return {
      checks: [check("Purchase order on file", "unknown", "The invoice carries no purchase order number, so it cannot be tied to a funded project.")],
      match: null,
      summary: "No purchase order number on the invoice.",
    };
  }

  const key = poKey(po);
  const loan = LOAN_FILE.find((l) => l.purchaseOrders.some((p) => poKey(p.po) === key)) ?? LOAN_FILE.find((l) => key.startsWith(poKey(l.poPrefix)));
  if (!loan) {
    return {
      checks: [check("Purchase order on file", "flag", `No funded loan has purchase order ${po}. The invoice cannot be tied to a funded project.`)],
      match: null,
      summary: `Purchase order ${po} is not in the loan file.`,
    };
  }

  const order = loan.purchaseOrders.find((p) => poKey(p.po) === key) ?? null;
  const supplier = inv.supplier.name ?? "";
  const checks: Check[] = [];

  checks.push(
    order
      ? check("Purchase order on file", "pass", `${order.po} is on loan ${loan.loanId} for ${loan.project}.`)
      : check("Purchase order on file", "flag", `${po} looks like a ${loan.project} order, but it is not in the purchase order register for loan ${loan.loanId}.`),
  );

  if (order) {
    checks.push(
      sameCompany(supplier, order.supplier)
        ? check("Supplier matches the purchase order", "pass", `${order.po} was issued to ${order.supplier}.`)
        : check("Supplier matches the purchase order", "fail", `${order.po} was issued to ${order.supplier}, but this invoice is from ${supplier || "an unnamed supplier"}.`),
    );
    if (inv.total == null) {
      checks.push(check("Amount within the purchase order", "unknown", "No invoice total could be read."));
    } else {
      checks.push(
        inv.total <= order.amount * 1.02
          ? check("Amount within the purchase order", "pass", `Invoice total ${money(inv.total)} is within the ${money(order.amount)} order.`)
          : check("Amount within the purchase order", "flag", `Invoice total ${money(inv.total)} is more than the ${money(order.amount)} order.`),
      );
    }
  } else {
    const known = loan.purchaseOrders.some((p) => sameCompany(supplier, p.supplier));
    checks.push(
      known
        ? check("Supplier matches the purchase order", "unknown", `${supplier} has other orders on loan ${loan.loanId}, but not this one.`)
        : check("Supplier matches the purchase order", "flag", `${supplier || "This supplier"} has no purchase order on loan ${loan.loanId}.`),
    );
  }

  const shipZip = lastZip(inv.ship_to_address) ?? lastZip(inv.project.address);
  checks.push(
    !shipZip
      ? check("Job site matches the loan file", "unknown", `No delivery zip code on the invoice to compare with the funded job site (${loan.jobSite}).`)
      : shipZip === loan.jobSiteZip
        ? check("Job site matches the loan file", "pass", `Delivery is to zip ${shipZip}, the funded job site (${loan.jobSite}).`)
        : check("Job site matches the loan file", "fail", `Delivery is to zip ${shipZip}, but the funded job site is ${loan.jobSite}.`),
  );

  const dup = inv.invoice_number && loan.funded.some((f) => f.invoice === inv.invoice_number!.trim() && sameCompany(supplier, f.supplier));
  checks.push(
    !inv.invoice_number
      ? check("Not already funded", "unknown", "No invoice number to compare with invoices already funded.")
      : dup
        ? check("Not already funded", "fail", `Invoice ${inv.invoice_number} from ${supplier} was already funded on loan ${loan.loanId}.`)
        : check("Not already funded", "pass", `Invoice ${inv.invoice_number} is not among the ${loan.funded.length} invoice(s) already funded on loan ${loan.loanId}.`),
  );

  return {
    checks,
    match: { loanId: loan.loanId, borrower: loan.borrower, project: loan.project, generalContractor: loan.generalContractor, jobSite: loan.jobSite, purchaseOrder: order },
    summary: `Loan ${loan.loanId}, ${loan.borrower}, ${loan.project}.${order ? ` Order ${order.po} to ${order.supplier} for ${money(order.amount)}.` : ""}`,
  };
}
