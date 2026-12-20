---
name: story-2393-companies-grouped-documents-linked
description: #2393 E2E facts - Companies always grouped by trade (no chips/Group by/Filters/Trade column), Documents Linked select, retired URL params
metadata:
  type: project
---

- Companies: groups come from rows, so a trade with no company has NO group (`companies-group-toggle-<tradeId|__none__>`); heading text carries "(n)". A search opens every group; collapse made during a search is not stored, collapse made with empty `q` is stored (session) and returns after clearing the search.
- Trade-dependent assertions now use `list.groupToggle(tradeId)` plus a company seeded into that trade and `q=<company name>`, not chips.
- Removed POM API: `VendorsPage.{chip,tradeChip,allChips,selectChip,chooseMoreTrade,setGroupBy,selectTrade,tradeChips,chipMoreButton}`, `ObjectListControl.{chipMoreButton,chipMoreOption,chooseChipMore}`; `chip/selectChip/setGroupBy` stay for other lists.
- Documents: `linkedSelect` (`documents-library-filter-linked`), `selectLinked('' | 'yes' | 'no')`; mock honours `onlyLinked` (400 if both flags). Picker (`PaperlessPickerModal`) keeps tags and hide-linked.
- Company page Trade fact now links to `/companies?q=<trade name>`.
- Sort test O2 uses Name desc (deterministic); Still to pay / Last on site sort stay covered by L6 and company-page L2.
