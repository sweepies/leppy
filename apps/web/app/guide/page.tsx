import type { Metadata } from "next";
import { PublicGuide } from "./public";

export const metadata: Metadata = { title: "Leppy guide", description: "Everything Leppy does and how to try it." };

// The guide, for anyone: a judge may open it from a text before ever opening a board.
export default function GuidePage() {
  return <PublicGuide />;
}
