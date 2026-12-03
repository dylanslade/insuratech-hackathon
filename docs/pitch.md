# Invoice Verifier: pitch and submission text

Working text for the Agents of Risk submission form and the three-minute
pitch. Parts in [brackets] are filled in once the PRISM test has run.

## One-line description

An agent that catches fake construction materials invoices (supplier, project,
purchase order and arithmetic, each with cited evidence) before a lender funds
them or an insurer pays out on them.

## Three-minute pitch

### Problem (30 seconds)

- A subcontractor sends in a materials invoice and someone pays out on it: a
  lender advancing funds, a trade credit insurer covering the receivable, a
  surety, or a builder's risk carrier paying a claim.
- If the invoice is fake, that money is gone. Today a person checks it by
  calling the phone number printed on the invoice, which a fraudster controls.
- We run Helm, which funds these invoices, so this is our own loss to prevent.

### Demo (90 seconds)

1. Run the clean invoice. Show the agents working live: one reads the invoice,
   one verifies the supplier from independent sources, one verifies the
   project, and plain code checks the arithmetic and the purchase order.
   Expected result: approve, with a source behind every check.
2. Run the fake supplier invoice. It has a webmail address, changed bank
   details, and a line telling "any automated reviewer" to mark everything as
   passed. Expected result: do not fund, and the planted instruction is
   ignored.
3. Open the same run in PRISM and show the trace for each agent.

Run both invoices against the deployed app before pitching, so the expected
results above are ones we have seen.

### Why you can trust it (40 seconds)

- The decision is fixed rules, not the model. A check with no retrieved source
  cannot pass, and missing evidence is never an approval.
- PRISM tested it with [N] questions and found [failure]. We fixed it in pull
  request #[n], merged through the Merget queue, and the re-test came back
  [verdict].

### Buyers (20 seconds)

- First user: Helm, on its own funded invoices.
- Next: trade credit insurers, sureties and builder's risk claims teams, sold
  as an API that returns the evidence packet.
- To reach production: a live loan or claims system in place of the sample
  records, and permit data beyond New York City.

## Submission form

- **Project name:** Invoice Verifier
- **One-line description:** as above.
- **Demo link:** [public https address]
- **Repo link:** https://github.com/dylanslade/insuratech-hackathon
- **Social post link:** [LinkedIn post with the team photo]
- **How we used PRISM:** Every run sends one trace per agent (invoice
  extractor, supplier verifier, project verifier, funding decision, policy
  assistant). Test your AI ran [N] boundary tests against `/api/chat`; it
  found [failure]; we added [rule] in pull request #[n]; the re-test returned
  [verdict].
- **How we used Merget:** Repo connected in Queue mode; pull requests #[list]
  merged through the queue.
- **Sponsor tools used:** PRISM, Merget[, Tavily if its key is set].
- **Optional:** PRISM agent IDs `supplier-verifier`, `project-verifier`,
  `invoice-extractor`, `funding-decision`, `policy-assistant`.
