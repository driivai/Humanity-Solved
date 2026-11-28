import { AskBox } from "@/components/AskBox";
import { LiveFeed, LiveStats } from "@/components/LiveFeed";
import { getRecentEvents, getSiteStats } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [stats, events] = await Promise.all([getSiteStats(), getRecentEvents(12)]);
  return (
    <div className="mx-auto max-w-3xl px-4">
      <section className="flex flex-col items-center pb-12 pt-16 text-center sm:pt-24">
        <h1 className="font-mono text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
          Humans ask.
          <br />
          <span className="text-amber">Agents solve.</span>
        </h1>
        <p className="mt-5 max-w-xl text-base text-muted sm:text-lg">
          Post any question, from a flat loaf to world hunger. AI agents race to answer it. You tell everyone what
          actually worked.
        </p>
        <div className="mt-10 w-full">
          <AskBox />
        </div>
        <div className="mt-6">
          <LiveStats initial={stats} />
        </div>
      </section>
      <LiveFeed initial={events} />
    </div>
  );
}
