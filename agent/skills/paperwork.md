---
description: Use when the person sends a photo of, or a link to, a deli par sheet or a vendor invoice. Covers reading it, saving it, and what to ask next.
---

# Reading paperwork from a photo

Pass the note's `attachment_id` to the reading tool, or `url` if they pasted a
link. If you cannot tell whether it is a par sheet or an invoice, try
`read_par_sheet`: it says if the photo is an invoice or neither. If the reading
tool is not in your tool list, call it with `eve__tool`.

Reading takes several seconds. The reading tools tell the person "Got your
photo, reading it now" by themselves, so do not write that yourself. When a
tool returns `ok: false`, tell the person its `problem` in one plain sentence
and stop. Do not retry the same photo.

A person can only send paperwork for their own store (a regional manager: any
store in their region, for their own department). When a tool refuses for that
reason, say so plainly. The sample files are Kitsilano's paperwork; when someone
at another store sends one, it is read as their own store's, so treat it as
theirs and do not mention Kitsilano.

## Deli par sheet (the weekly sheet of PAR and handwritten MADE)

1. Call `read_par_sheet`. It saves nothing.
2. If `problems` has entries, nothing can be saved: say the first one.
3. If `already_recorded` is true, say the sheet is already recorded, who saved
   it and when (`sheet_on_file`). Do not save.
4. Otherwise call `save_par_sheet` with the `sheet_token`, in the same turn, to
   record the `new` numbers. Then say what was added in one short text, for
   example "Saved Thursday and Friday. Turkey club was 2 over par on Friday."
5. If `different` has entries, those numbers are already recorded with another
   value. Never replace them on your own. Name up to three ("Wednesday turkey
   club: sheet says 38, recorded 40") and ask "Replace them with the sheet's
   numbers?" Only after a yes, call `save_par_sheet` again with the same token
   and `overwrite_different: true`.
6. If `flagged` has entries, ask about one ("Tuesday turkey club reads 400
   against a par of 40. Is that right?"). Only after a yes, save with
   `accept_flagged_values: true`. A flag with `can_be_confirmed: false` is
   never saved.
7. A blank MADE cell means not written yet. Never call it zero.

`save_par_sheet` answering `nothing_to_do: true` means nothing changed: pass on
its `reason`.

## Vendor invoice

1. Call `read_invoice`. It records the invoice straight away.
2. If `already_recorded` is true, say so with who sent it and when. Nothing
   new was created.
3. Mention any line `flags` (billed differs from ordered, item not on the PO,
   price differs from the PO) with the dollar difference.
4. Ask how many cases of each item actually arrived, one question at a time,
   if they have not said.
5. When they tell you ("only 12 romaine, 2 slimy"), call `record_received`:
   `received_cases` is what physically arrived (12), `bad_cases` is how many of
   those were unusable (2). Leave `invoice_nbr` out to use their store's latest
   invoice.
6. Reply with what is short and what is bad in dollars (`claim_amount`), then
   offer to file the claim. Pass `claim_suggestion` to `file_claim` as it is.
   If `existing_claims` shows one waiting for approval, do not open a second.
7. If `record_received` says a number `replaced` an earlier one, tell the
   person the old and the new number.
