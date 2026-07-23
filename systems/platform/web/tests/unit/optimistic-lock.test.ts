import { describe, expect, it } from "vitest";
import { createAgentDraftSaveService } from "@/lib/agents/service";
import { validDraft } from "./agent-schema.test";

describe("optimistic agent draft locking", () => {
  it("rejects a stale save without overwriting the current draft", async () => {
    let lockVersion = 3;
    const repository = createAgentDraftSaveService({
      async saveDraft({ expectedLockVersion }) {
        if (expectedLockVersion !== lockVersion) {
          throw { code: "40001", message: "EDIT_CONFLICT" };
        }
        lockVersion += 1;
        return lockVersion;
      },
    });

    await repository.save(validDraft, 3);
    await expect(repository.save(validDraft, 3)).rejects.toMatchObject({ code: "EDIT_CONFLICT" });
  });
});
