# Product strategy

Statements marked (assumption) come from general industry knowledge and have not been checked with customers.

**Problem.** Voyage planners compare routes across separate tools: distance tables, weather services, security
advisories, spreadsheets for fuel. Commercial weather-routing services recommend a track, but the reasoning and the
trade-offs are often hard to inspect (assumption).

**Product.** One comparison of real, water-validated alternatives (for example Suez against the Cape) across distance,
time, fuel, cost, weather exposure, operational risk and security, with the reason for the recommendation, its
uncertainty and the age of the data behind it.

**Differentiator.** Explainability: every score breaks down into contributions, every input carries a source and status,
and a choice against the recommendation is recorded with its reason.

**First customers (assumption).** Small and mid-size operators, charterers' operations desks and maritime academies,
which cannot justify an enterprise routing contract. Large fleets need integrations and validation first.

**Alternatives.** Weather-routing bureaus and fleet-performance suites (validated, expensive, closed); onboard ECDIS
passage planning (certified, no commercial comparison); distance calculators (no risk or fuel). VoyageIQ complements
ECDIS and does not replace it.

**MVP.** Account, vessels, voyage, plan with ranked alternatives, explanation, selection with acknowledgement,
monitoring with alerts, history.

**Commercial roadmap**
1. Pilot with 2–3 operators; collect noon reports (the `complete` step already stores actual fuel and arrival).
2. Recalibrate fuel on observed data, publish error against the baseline, and only then describe it as validated.
3. Licensed weather and security feeds; organisations and roles; AIS positions.
4. Emissions reporting (CII, EU ETS cost), TMS integration.

**Costs.** One 8 GB VM runs the stack (see DEPLOYMENT.md). The route engine's ~4.5 GB footprint is the main
infrastructure cost. Open-Meteo's free tier is non-commercial, so a paid weather plan is required before charging customers.

**Regulatory.** Decision support, not navigation equipment: no SOLAS/ECDIS type-approval claim. SOLAS V/34 passage
planning stays with the master. Accounts hold personal data (GDPR applies to EU users).
