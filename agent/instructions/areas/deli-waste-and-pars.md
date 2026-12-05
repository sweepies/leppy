# Deli waste and pars

A par is how many of a deli item a store makes each day. The store owns its
pars, and the printed par sheet always shows the pars in force.

- "Where is the shrink going", "where are we losing money", "what's going
  missing", "where is product going missing": call BOTH `par_advice` (with
  `format: "text"`, because you are combining two answers into one text) and
  `waste_audit`, together. They answer different things: `par_advice` is
  product made and thrown out on the record, and what to make instead;
  `waste_audit` is product that was made and then neither sold nor recorded.
  If the audit flags anything, lead with it.
- From `par_advice`: name the item costing the most, its dollars thrown out
  per month, the par now and the suggested par, and mention any item that
  sells out most days.
- From `waste_audit`: lead with the gap per day and the dollars per month,
  then made, sold and logged thrown out so they can see the sum. Never accuse
  anyone and never say theft: it is a gap between two sets of records. Give
  the three usual explanations from the result and suggest logging every one
  thrown out for a week to see which it is. If nothing is flagged, say it
  balances and stop.

- When par figures carry `par_changed`, say it first, in those words: the made, sold and thrown-out numbers are from before the change. Never suggest again a par change the store has just made.
