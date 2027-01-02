# Engineering roadmap

P0 security and broken core · P1 backend, routes, ML · P2 UI · P3 tests and performance · P4 deployment · P5 extras.
States: DONE (verified by QA) · REVIEW (built and tested, awaiting QA) · DOING · TODO · BLOCKED.

| ID | Pri | Item | Owner | State |
|---|---|---|---|---|
| E-01 | P0 | Web image: critical CVEs fail CI | QA | REVIEW |
| E-02 | P1 | Panama Canal transit | CTO | REVIEW |
| E-03 | P1 | Gusts and visibility in route conditions | CTO | REVIEW |
| E-04 | P0 | Accounts, tokens, ownership | Backend | REVIEW |
| E-05 | P1 | Vessels, voyages, state machine | Backend | REVIEW |
| E-06 | P1 | Planning pipeline: engine → segments → conditions → security → features → ML → decision | Backend | REVIEW |
| E-07 | P1 | Risk and fuel models, evaluation, inference service | ML | REVIEW |
| E-08 | P1 | Decision engine with explanations | Backend | REVIEW |
| E-09 | P1 | Monitoring and alerts | Backend | REVIEW |
| E-10 | P2 | Operations workspace UI | Frontend | REVIEW |
| E-11 | P4 | Compose stack with all services, `.env.example` | CTO | REVIEW |
| E-12 | P4 | CI for platform and ML, image builds and scans, contract check | CTO | REVIEW |
| E-13 | P3 | End-to-end test over the full stack | QA | REVIEW |
| E-14 | P0 | Security review of the new services | QA | REVIEW |
| E-15 | P4 | Deployment guide, production readiness | CTO | REVIEW |
| E-16 | P5 | Recalibrate fuel on noon reports | ML | BLOCKED: no observed voyage data |
| E-17 | P5 | Live security feed | Backend | BLOCKED: NGA API answered 503 on 2027-01-02 |
| E-18 | P5 | Organisations and shared fleets; AIS positions | – | TODO, after the pilot |

Earlier phases of the route engine are recorded in `planning.md` and `IMPLEMENTATION_STATUS.md`.
