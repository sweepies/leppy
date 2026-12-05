-- Voice notes. One row per distinct clip Leppy has transcribed, so the same
-- clip sent again is answered from here without a second model call.
-- paperwork_reads cannot hold these: its `kind` allows only par sheets and
-- invoices, and its `reading` is the structured data read from a photo.
create table if not exists voice_transcripts (
  org_id      bigint not null references orgs,
  audio_sha   text not null,                  -- sha-256 of the clip exactly as it was sent
  transcript  text not null,
  seconds     int,                            -- how long the clip plays, when the file says
  audio_ref   text,                           -- the Keiki attachment id it first came from
  model       text not null,
  heard_from  bigint not null references users on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (org_id, audio_sha)
);
