---
"@pagopa/hexagonal-core": patch
---

**Bugfix** FiscalCodeSchema now rejects lowercase and mixed-case fiscal codes instead of accepting them unchanged. Uppercase codes matching the legacy format remain accepted.
