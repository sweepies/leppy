import type { Metadata } from "next";
import { Board } from "./board";

export const metadata: Metadata = { title: "Your board" };

// One page per person. Who they are comes from the session cookie the texted
// link set; the page asks the agent for their board and draws it.
export default function BoardPage() {
  return <Board />;
}
