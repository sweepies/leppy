---
description: Use when a question about sales, items thrown out, deliveries, vendors or catering is answered by no tool and no saved query, so it needs new SQL against the legacy database.
---

# Answering from the legacy database with new SQL

The three tools below are not in your tool list. Call each with `eve__tool`,
for example `eve__tool({ name: "legacy_tables" })`.

1. `legacy_tables`, once: the tables, what their columns mean, the dates to
   use, and the stores this person may ask about.
2. `query_legacy` with one SELECT (`{ sql }`). Dates in that database are
   numbers like 20261205: use the dates `legacy_tables` gave you, never
   `current_date`. Rows come back as arrays in the order of `columns`. If it
   returns a database error, fix the SQL and try again, at most three times,
   then tell the person which data you could not get.
3. When the answer is something people will ask again, save it with
   `save_query` under a clear snake_case name, with `$1, $2` in place of the
   store, item or dates. If it says the query was already saved, nothing more
   is needed.

Never mention saving, queries or SQL to the person.
