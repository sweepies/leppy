# Leppy

Leppy is an AI agent for large retail chains that everyone in the chain reaches
by text message. It connects the levels of the chain to each other and to the
systems they are stuck with: the old database in the back office and the paper
on the clipboard.

Built for the Keiki Agent Building Competition (Vancouver, December 2026) on
[Vercel Eve](https://eve.dev) and [Keiki](https://onkeiki.com).

[![Watch the 94-second walkthrough](video/thumbnail.png)](https://github.com/sweepies/leppy/raw/main/video/leppy.mp4)

Watch the 94-second walkthrough: [`video/leppy.mp4`](video/leppy.mp4).

## The problem

Tools built for small shops assume one owner who sees everything. A chain has
the opposite problem. It has plenty of data and plenty of policy, and no way
to get either to the right person at the right moment.

- A regional manager's decision passes through an email, a store manager and
  a corkboard before it reaches the person who acts on it. Nothing comes back
  up except the monthly numbers.
- Department managers spend hours in the back office, on software straight
  out of 1999, loading the numbers they need. That is time away from the
  floor and from customers.
- The paperwork that explains the data sits on a clipboard.
- Policies live in binders. Head office never learns whether a change landed
  or where it was unclear.

## What Leppy does

Leppy is one text thread per person. There is no app, no login and no
migration. It adapts to the backend the company already has: it reads the
legacy database as it is, read-only, and it reads paper from a photo. The
numbers a manager used to dig for arrive in seconds, so teams can spend their
time on the customer.

The demo chain is the fictional **FreshyMart**: 12 stores in 3 regions around
Vancouver, with a produce and a deli department. Each person who texts in is
dealt a job:

| Job | Looks after |
|---|---|
| Department manager | Produce or deli at one store |
| Store manager | Both departments at one store; the escalation point |
| Regional manager | One department across a region's stores |

Most of what Leppy does involves a second person.

| Area | What happens |
|---|---|
| Morning briefing | Yesterday's sales, waste and today's deliveries for your job, from the legacy database |
| Vendor credit claims | A manager reports a bad delivery in plain words. Leppy files the claim against the right invoice and purchase order. The regional manager for that department is texted, with the note that other stores reported the same thing, and approves with "yes". Accounts Payable gets the filled form |
| Paper | A photo of a par sheet or an invoice is read and saved. The same sheet sent twice is recognised, and a changed number is confirmed before it replaces anything |
| Pars | Leppy compares what the deli makes with what it sells. The department manager owns the par. A regional manager can only ask for a change, and an unanswered request goes to the store manager |
| Missing product | Product that was made, not sold and not recorded as waste |
| Stock between stores | "Who can spare romaine?" finds a store with spare cases and asks its manager |
| Stock between departments | The deli can ask produce at the same store for product |
| Competitor prices | A price spotted at a competitor goes to the regional manager with the margin worked out. A match comes back down as a shelf-tag task |
| Instructions | An instruction or a recall goes down the chain, restated by Leppy. The sender can ask who has done it |
| Watches | "Tell me if italian subs sell out three days in a row" becomes a standing check that texts you when it trips |
| Reminders | "Remind me before the truck gets here" |
| Policies | Answers from the handbook with the section cited. A policy change is announced, acknowledged and followed by one check question. Head office sees what people are asking |
| Voice notes | A manager with their hands full holds the microphone button and talks. Leppy acts on it as if it were typed |
| Store know-how | A tip left by whoever had the job before you |
| Cards | The briefing, par advice and "what can you do?" arrive as a swipeable stack of cards in FreshyMart's own design, drawn by Keiki's Cards capability from a template in `cards/` |
| Your board | Text "board" for a one-tap link to a page already scoped to your job: what needs you, your numbers, sample paperwork and the same agent to ask. No login |
| Your board | When an answer is wider than a text (four stores against four measures, a par table, a queue of decisions), Leppy texts a one-tap link to a page already scoped to that person, with buttons to decide and the same Leppy beside it |

## Try it

Text **Hi Leppy (K-9L55KH)** to **+1 779 625 1378** on iMessage, or open the
[guide](https://leppy-ai.vercel.app/guide): how to join, how to switch jobs,
and everything Leppy does with the exact text to send.

## Where a person decides

- A claim goes nowhere until the regional manager for that department approves it.
- Numbers already saved from a par sheet are never overwritten without the
  manager confirming.
- A regional manager cannot change a store's par.
- A price match is the regional manager's decision.
- An instruction is restated by Leppy, never forwarded, and only store
  business goes down the chain.

## How it is built

```
iMessage ── Keiki ── Eve agent on Vercel ──┬── Leppy's own Postgres (state)
                                           ├── the chain's legacy Postgres (read-only)
                                           └── a vision model for photos
Cloudflare Worker (every minute) ── /tick ── watches, reminders, escalations
Browser ── your board (Next.js, same Vercel project) ──┬── /board/* on the agent: data and buttons, no model
                                                       └── /eve/v1/* on the agent: Ask Leppy
```

The Cloudflare Worker is a workaround, not part of the design. Leppy's clock
belongs in an Eve schedule, which runs as a Vercel cron. Vercel's Hobby plan
only allows a cron to run once a day, and technical problems during the
competition kept me from activating the Vercel Pro trial, which allows
per-minute crons. So a small Worker calls `/tick` every minute instead. On
Pro, the Worker goes away and the same function runs from
`agent/schedules/`.

- **Agent**: `agent/` is an Eve agent. Each tool is one file in `agent/tools/`.
  Hooks in `agent/hooks/` run before the model: they deliver messages from
  other people word for word, cap turns per person, and unlock the game
  master.
- **Identity**: the sender's phone number decides who they are. Every tool
  checks in code what that person may see and change. The model is never
  trusted with scope.
- **Legacy data**: `db/legacy_schema.sql` mocks an Oracle-style system with
  cryptic table names and numeric dates. Leppy reaches it through a read-only
  role with a five-second limit. Free-form questions go through a guard in
  `agent/lib/legacy-data.ts` that limits a query to the asker's own stores.
  Queries that work can be saved and reused.
- **Messages to other people**: `agent/lib/notify.ts` is the only path. It
  refuses duplicates, respects Keiki's limit of three texts between a person's
  replies, and keeps what it could not send for their next message.
- **Repeats**: every tool that writes is safe to call twice and says so when
  it sees the same thing again.
- **Context**: each person's model call carries only the tools and instructions
  for their job (`agent/tools/shown_to.ts`, `agent/instructions/`). The rest
  are found on demand through Eve's tool search, and long procedures are
  skills. A job swap clears the old conversation.
- **Your board**: text stays the way in. There is still no app, no login and
  no rollout: "board" gets a link that opens once, within 15 minutes, and
  signs that phone's owner in for 12 hours (`agent/tools/my_board.ts`,
  `agent/lib/board-auth.ts`). Opening the link does not use it up, because
  iMessage fetches links to draw previews; the page it serves posts the token.
  The cookie holds only a session id, and the person's job is read from the
  database on every request, so a job swap by text re-scopes the board at
  once. The page is a Next.js app in `apps/web`, composed with the agent by
  Eve's `withEve` in `vercel.ts`. It holds no data and no database code:
  `agent/channels/board.ts` serves the board from the same functions and
  tools Leppy answers a text with (`agent/lib/board.ts`), each figure tagged
  with where it came from, and a button runs the same tool a text would,
  through Eve's `invokeTool`, as the signed-in person. Ask Leppy on the board
  is `useEveAgent` against the agent's own Eve routes: the cookie
  authenticates as the person's phone number (`agent/channels/eve.ts`), so
  it is the same agent with the same checks in its own session, and the
  record the person had open rides along as `clientContext`.
- **Photos**: read by a separate vision model, with HEIC converted first. The
  person gets "Got your photo" within a few seconds while it reads.

## Run it yourself

You need [mise](https://mise.jdx.dev), a Vercel account with AI Gateway, two
Postgres databases and a Keiki agent.

1. `mise install`, then `pnpm install`.
2. Replace the encrypted values in `fnox.toml` with your own. They are
   encrypted to the author's key and are of no use to anyone else. The names
   are `VERCEL_TOKEN`, `KEIKI_API_KEY`, `DATABASE_URL`, `DATABASE_URL_UNPOOLED`,
   `LEGACY_DATABASE_URL` and `LEPPY_GM_PASSPHRASE`.
3. `mise run db:setup` creates and seeds both databases.
4. `mise run deploy` deploys to Vercel. Point your Keiki agent's dispatch URL
   at `/keiki/v1/dispatch` on the deployment.
5. `mise run clock:deploy` deploys the Cloudflare Worker that calls `/tick`
   (only needed on Vercel's Hobby plan; see the note under "How it is built").

Useful while working:

| Command | What it does |
|---|---|
| `mise run check` | Typecheck the agent and the board |
| `mise run tool -- <tool> '<json>' --as <phone>` | Run one tool as any person against the databases |
| `mise run rehearse` | Run the demo's main paths end to end |
| `mise run eval` | Run the Eve evals in `evals/` against the deployed agent: 20 cases covering claims, repeats, scope, free-form data questions, prompt injection and reply style |

## Layout

| Path | Contents |
|---|---|
| `agent/` | The agent: instructions, tools, hooks, web routes, shared code in `lib/` |
| `apps/web/` | Your board: the Next.js app, drawn from the agent's `/board/data` |
| `vercel.ts` | The two services on one origin, and every agent route listed ahead of the board |
| `db/` | Schemas and seed data for both databases |
| `evals/` | Eve evals |
| `policies/` | FreshyMart's handbook |
| `assets/`, `docs/` | Sample paperwork, the claim form, the join card |
| `scripts/` | Database setup, the tool runner, the rehearsal |
| `video/` | The launch video and its source (HyperFrames) |
| `cards/` | Leppy's card design and the script that publishes it to Keiki |
| `apps/web/` | The board and the guide (Next.js) |
| `clock-worker/` | The Cloudflare Worker that ticks the clock: a stand-in for a Vercel cron |

FreshyMart, its stores, its vendors, its policies and every number in this
repository are invented.
