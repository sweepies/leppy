-- Reminders: additions to the existing `reminders` table.
--
-- A reminder is a timer ("in 10 minutes") or is tied to a delivery or a
-- catering pickup in the customer's data. `body` (already there) is the
-- finished text the clock sends, `source` (already there) names the event
-- ('po:900412', 'catering:77012') and is null for a timer, and `sent_at`
-- (already there) is set when the clock claims the row.

alter table reminders add column if not exists cancelled_at   timestamptz;
-- 'timer', 'delivery_today', 'delivery_tomorrow' or 'catering_pickup'.
alter table reminders add column if not exists kind           text not null default 'timer';
-- What the person asked to be reminded of, and the same words lower-cased
-- with punctuation removed, which is how a repeat is recognised.
alter table reminders add column if not exists what           text;
alter table reminders add column if not exists what_key       text;
-- Event reminders: how long before the event, in story minutes, the event in
-- words ("the 10:00 Earthy Boys Produce delivery") and its date in the story.
alter table reminders add column if not exists minutes_before integer;
alter table reminders add column if not exists event_label    text;
alter table reminders add column if not exists event_date     date;

-- What one person has waiting.
create index if not exists reminders_pending on reminders (user_id) where sent_at is null and cancelled_at is null;
-- One waiting reminder per person for the same event and lead time.
create unique index if not exists reminders_one_per_event on reminders (user_id, source, minutes_before) where sent_at is null and cancelled_at is null and source is not null;
