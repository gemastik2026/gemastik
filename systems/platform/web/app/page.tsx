"use client";

import { GovAgent } from "@/components/gov-agent";
import { Hero } from "@/components/hero";

export default function Home() {
  return (
    <GovAgent>
      {({ submitHeroMessage, openAgent, submitHeroAttachments, heroEntryRef }) => (
        <main>
          <Hero
            submitHeroMessage={submitHeroMessage}
            openAgent={openAgent}
            submitHeroAttachments={submitHeroAttachments}
            heroEntryRef={heroEntryRef}
          />
        </main>
      )}
    </GovAgent>
  );
}
