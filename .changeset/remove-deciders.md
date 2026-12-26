---
"alignfirst": minor
---

Breaking: removed the `deciders` setting of the `dispatcher` section in `alignfirst.json`. A configuration that still holds it is rejected: delete the property. A dispatcher takes an answer, a review or a request to merge from the user, whom it recognizes from the context. `alignfirst setup guide assistant-project` now says who can influence the work of an assistant, and what protects it.
