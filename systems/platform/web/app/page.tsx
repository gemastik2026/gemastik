"use client";

import { GovAgent } from "@/components/gov-agent";
import { Hero } from "@/components/hero";
import { ServiceSections } from "@/components/service-sections";

export default function Home() {
  return (
    <GovAgent>
      {({ openAgent, submitHeroMessage, openHeroAttachmentPicker, heroEntryRef }) => (
        <main>
          <Hero
            openAgent={openAgent}
            submitHeroMessage={submitHeroMessage}
            openHeroAttachmentPicker={openHeroAttachmentPicker}
            heroEntryRef={heroEntryRef}
          />
          <ServiceSections />
        </main>
      )}
    </GovAgent>
  );
}
