import type { User } from "./identity";
import { knowHowForWelcome } from "./store-notes";

// What a new person is invited to try first, as Leppy says it to them.
export const TRY_THIS: Record<string, string> = {
  PRD: "Try this: your Earthy Boys truck just unloaded only 12 of the 15 cases of romaine, and 2 of those are slimy. Tell me about it the way you would on the floor.",
  DLI: "Try this: ask me where your sandwich waste is coming from, then ask what to make tomorrow.",
  store_manager: "Try this: ask me what your departments have reported this morning and what is on your list. Price changes, recalls and requests from other stores come to you as well as to your department managers.",
  regional_manager_PRD: "Try this: claims from your stores are about to arrive. Ask me what's waiting, look for what they have in common, then tell your produce managers what to do about it.",
  regional_manager_DLI: "Try this: ask me where sandwich waste is highest across your stores and where product is going missing, then send your deli managers new pars.",
};

/** The line for a person's job: a regional manager's depends on their department, a department manager's is their department's. */
function tryThis(user: User): string | undefined {
  if (user.role === "regional_manager") return TRY_THIS[`regional_manager_${user.dept_cd}`];
  return TRY_THIS[user.dept_cd ?? user.role];
}

/** What a person is told when they take up a role: the first thing to try, and tips left by whoever held it before. */
export async function welcomeFor(user: User): Promise<{ try_this: string | undefined; store_tips: string[] | undefined }> {
  const tips = await knowHowForWelcome(user);
  return { try_this: tryThis(user), store_tips: tips.length ? tips : undefined };
}
