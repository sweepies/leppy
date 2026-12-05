import type { Job } from "./caller";
import type { User } from "./identity";
import { LEPPY_JOIN_CODE, LEPPY_NUMBER } from "./site";

// Everything Leppy does, one line each with something to text. Two things read
// this list, so they cannot drift: the cards `what_can_you_do` sends, and the
// guide (the public /guide page and the Guide view on the board).

export type Ability = { area: string; does: string; try: string; for: (u: User) => boolean };

const atStore = (u: User) => u.role !== "regional_manager";
const produceAtStore = (u: User) => atStore(u) && (u.role === "store_manager" || u.dept_cd === "PRD");
const deliAtStore = (u: User) => atStore(u) && (u.role === "store_manager" || u.dept_cd === "DLI");
const regional = (u: User) => u.role === "regional_manager";
const deliRegional = (u: User) => regional(u) && u.dept_cd === "DLI";
const produceRegional = (u: User) => regional(u) && u.dept_cd === "PRD";
const deli = (u: User) => deliAtStore(u) || deliRegional(u);
const everyone = () => true;

export const ABILITIES: Ability[] = [
  { area: "Your morning", does: "Yesterday's numbers and what is arriving today", try: "good morning", for: everyone },
  { area: "Bad deliveries", does: "A problem in plain words becomes a vendor claim", try: "the truck only unloaded 12 of 15 romaine and 2 are slimy", for: produceAtStore },
  { area: "Claims", does: "Claims from your stores, with the pattern across them", try: "what's waiting?", for: regional },
  { area: "Paper", does: "Send a photo of an invoice or a par sheet and I read it", try: "send me a sample invoice", for: atStore },
  { area: "What to make", does: "What the deli makes against what it sells", try: "what should I make less of?", for: deliAtStore },
  { area: "Pars across stores", does: "Which stores are over-making, and a nudge to fix it", try: "which stores need their pars fixed?", for: deliRegional },
  { area: "Missing product", does: "Made, not sold and never recorded as waste", try: "where is product going missing?", for: deli },
  { area: "Stock", does: "Find a store with spare cases and ask its manager", try: "who can spare romaine?", for: produceAtStore },
  { area: "Across the region", does: "On hand at every store, in days of cover", try: "how much romaine do my stores have?", for: produceRegional },
  { area: "Between departments", does: "Ask the other department at your store for product", try: "ask produce for 2 cases of romaine for a catering order", for: (u) => u.role === "dept_manager" && u.dept_cd === "DLI" },
  { area: "Competitor prices", does: "A price you spot goes up with the margin worked out", try: "Whole Foods has romaine hearts at 3.49", for: produceAtStore },
  { area: "Price decisions", does: "Match or hold a competitor's price, and the stores are told", try: "any competitor prices waiting?", for: regional },
  { area: "Instructions", does: "Send one down the chain and see who has done it", try: "tell my stores to check romaine dates today", for: regional },
  { area: "Any number", does: "Ask the old system anything, in your own words", try: "how much romaine did we throw out last week?", for: everyone },
  { area: "Watches", does: "A standing check that texts you when it trips", try: "tell me if italian subs sell out 3 days in a row", for: deli },
  { area: "Reminders", does: "A nudge before the truck or a pickup", try: "remind me before the truck gets here", for: atStore },
  { area: "The handbook", does: "Policy answers with the section they come from", try: "how long do I have to report a short delivery?", for: everyone },
  { area: "Policy changes", does: "Announce a change and see who has read and understood it", try: "what are people asking the handbook?", for: regional },
  { area: "Hands full", does: "Hold the microphone and say it. A voice note works like a text", try: "(send a voice note)", for: everyone },
  { area: "Another job", does: "See the chain from a different seat", try: "swap", for: everyone },
];

type Seat = Pick<User, "role" | "dept_cd">;
const SEATS: [Job, Seat][] = [
  ["produce_manager", { role: "dept_manager", dept_cd: "PRD" }],
  ["deli_manager", { role: "dept_manager", dept_cd: "DLI" }],
  ["store_manager", { role: "store_manager", dept_cd: null }],
  ["produce_regional_manager", { role: "regional_manager", dept_cd: "PRD" }],
  ["deli_regional_manager", { role: "regional_manager", dept_cd: "DLI" }],
];

const text = (say: string, does: string) => ({ say, does });

/** The guide: what Leppy is, how to try the demo, and every ability with the jobs it is for. */
export function guide() {
  return {
    number: LEPPY_NUMBER,
    join: `Hi Leppy (K-${LEPPY_JOIN_CODE})`,
    demo: [
      text("swap", "Deals you a different job"),
      text("make me the produce manager", "Produce at one store"),
      text("make me the deli manager", "The deli at one store"),
      text("make me the store manager", "Both departments at one store"),
      text("make me the produce regional manager", "Produce across a region"),
      text("make me the deli regional manager", "The deli across a region"),
      text("what can you do?", "Cards for your job"),
      text("board", "A link to your board"),
      text("send me a sample invoice", "Paperwork to send back as a photo"),
      { say: null, does: "Hold the microphone: a voice note works like a text" },
    ],
    two_phones: [text("the truck only unloaded 12 of 15 romaine and 2 are slimy", "As a produce manager: files a claim"), text("swap to produce regional manager", "Become the person who decides it"), text("approve it", "The claim goes to Accounts Payable")],
    abilities: ABILITIES.map((a) => ({ area: a.area, does: a.does, say: a.try.startsWith("(") ? null : a.try, jobs: SEATS.filter(([, seat]) => a.for(seat as User)).map(([job]) => job) })),
    how: ["Reads the 1999 system, read-only.", "Reads paper from a photo.", "Every decision is a person's."],
  };
}
