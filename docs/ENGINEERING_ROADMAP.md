# Engineering roadmap

P0 security and broken core · P1 backend, routes, ML · P2 UI · P3 tests and performance · P4 deployment · P5 extras.
States: DONE (verified by QA) · REVIEW (built, awaiting QA) · DOING · TODO · BLOCKED.

| ID | Pri | Item | Owner | State |
|---|---|---|---|---|
| E-01 | P0 | Web image: critical CVEs fail CI | QA | REVIEW |
| E-02 | P1 | Panama Canal transit | CTO | REVIEW |
| E-03 | P1 | Gusts and visibility in route conditions | CTO | REVIEW |
| E-04 | P0 | Accounts, tokens, ownership | Backend | DOING |
| E-05 | P1 | Vessels, voyages, state machine | Backend | DOING |
| E-06 | P1 | Planning pipeline: engine → segments → conditions → security → features → ML → decision | Backend | DOING |
| E-07 | P1 | Risk and fuel models, evaluation, inference service | ML | DOING |
| E-08 | P1 | Decision engine with explanations | Backend | DOING |
| E-09 | P1 | Monitoring and alerts | Backend | DOING |
| E-10 | P2 | Operations workspace UI | Frontend | DOING |
| E-11 | P4 | Compose stack with all services, `.env.example` | CTO | TODO |
| E-12 | P4 | CI for platform and ML, image builds and scans, contract check | CTO | DOING |
| E-13 | P3 | End-to-end test over the full stack | QA | TODO |
| E-14 | P0 | Security review of the new services | QA | TODO |
| E-15 | P4 | Deployment guide, production readiness | CTO | TODO |
| E-16 | P5 | Recalibrate fuel on noon reports | ML | BLOCKED: no observed voyage data |
| E-17 | P5 | Live security feed | Backend | BLOCKED: NGA API answered 503 on 2027-01-02 |
| E-18 | P5 | Organisations and shared fleets; AIS positions | – | TODO, after the pilot |

Earlier phases of the route engine are recorded in `planning.md` and `IMPLEMENTATION_STATUS.md`.
