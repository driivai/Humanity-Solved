"use client";

import { useEffect, useState } from "react";
import { formatCountdown } from "@/lib/dailyHack";

/** Counts down to `until` (ISO time) once a second. Shows "a new one is up" at zero. */
export function Countdown({ until, initialSeconds, className }: { until: string; initialSeconds: number; className?: string }) {
  const [seconds, setSeconds] = useState(initialSeconds);
  useEffect(() => {
    const deadline = Date.parse(until);
    const tick = () => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [until]);
  if (seconds <= 0) return <span className={className}>A new Daily Hack is up. Refresh to see it.</span>;
  return (
    <span className={className}>
      Next Daily Hack in{" "}
      <time dateTime={until} className="tabular-nums" suppressHydrationWarning>
        {formatCountdown(seconds)}
      </time>
    </span>
  );
}
