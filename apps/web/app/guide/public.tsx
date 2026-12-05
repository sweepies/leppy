"use client";

import { useEffect, useState } from "react";
import type { R } from "@/lib/format";
import { Guide } from "../board/guide";

export function PublicGuide() {
  const [guide, setGuide] = useState<R | null>(null);
  useEffect(() => {
    void fetch("/board/guide")
      .then((r) => r.json())
      .then(setGuide)
      .catch(() => {});
  }, []);
  return (
    <div className="page">
      <header className="top">
        <p className="who">
          <img src="/leppy-avatar.jpg" alt="" width={28} height={28} />
          <span>
            <b>Leppy</b> · Guide
          </span>
        </p>
      </header>
      {guide ? <Guide guide={guide} /> : <div className="skel" style={{ height: 320 }} />}
    </div>
  );
}
