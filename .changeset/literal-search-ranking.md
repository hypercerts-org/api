---
'@hypercerts-org/happyview-modules': patch
---

`sortBy=relevance` now preserves punctuation when ranking word prefixes on all six searches. For example, a search for `green.org` ranks `Evergreen.org` ahead of `Green-Org` when only the latter's description contains `green.org`. The set of matches and the default chronological order are unchanged.
