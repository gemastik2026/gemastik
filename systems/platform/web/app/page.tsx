"use client";

import { GovAgent } from "@/components/gov-agent";
import { Hero } from "@/components/hero";

export default function Home() {
  return (
    <GovAgent>
      {({ submitHeroMessage, openHeroAttachmentPicker, heroEntryRef }) => (
        <main>
          <Hero
            submitHeroMessage={submitHeroMessage}
            openHeroAttachmentPicker={openHeroAttachmentPicker}
            heroEntryRef={heroEntryRef}
          />
        </main>
      )}
    </GovAgent>
  );
}
