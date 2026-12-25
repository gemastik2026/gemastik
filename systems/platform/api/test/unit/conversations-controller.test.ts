import { describe, expect, it, vi } from "vitest";
import { instantiate } from "../helpers/runtime";
import { AppError } from "../../src/common/errors";
import { generateBindingToken } from "../../src/conversations/binding";
import { ConversationsController } from "../../src/conversations/conversations.controller";

const cookieKey = Buffer.alloc(32, 7).toString("base64");
const config = {
  CITIZEN_COOKIE_NAME: "citizen_session",
  GOV_AGENT_COOKIE_HASH_KEY: cookieKey,
};
const conversationId = "00000000-0000-4000-8000-000000000001";

type SearchInput = { conversationId: string; bindingHash: string; query: string };

function requestWithBinding() {
  const { token } = generateBindingToken(cookieKey);
  return {
    header: (name: string) =>
      name.toLowerCase() === "cookie" ? `citizen_session=${token}` : undefined,
  };
}

function createController() {
  const searchServices = vi.fn((input: SearchInput) => Promise.resolve(input));
  const controller = instantiate(ConversationsController, [
    { searchServices },
    { getOrThrow: () => config },
  ]);
  return { controller, searchServices };
}

async function callServices(
  controller: ConversationsController,
  query: unknown,
  request: unknown,
): Promise<unknown> {
  const method: unknown = Reflect.get(controller, "services");
  if (typeof method !== "function") throw new Error("services tidak tersedia");
  const result: unknown = await Reflect.apply(method, controller, [conversationId, query, request]);
  return result;
}

describe("ConversationsController.services", () => {
  it("treats non-string query values as an empty search", async () => {
    const { controller, searchServices } = createController();

    await callServices(controller, ["bukan", "string"], requestWithBinding());

    expect(searchServices).toHaveBeenCalledTimes(1);
    expect(searchServices).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId, query: "" }),
    );
  });

  it("truncates long search queries to 200 characters", async () => {
    const { controller, searchServices } = createController();

    await callServices(controller, "a".repeat(10_000), requestWithBinding());

    const input = searchServices.mock.calls[0]?.[0];
    expect(input?.query).toHaveLength(200);
  });

  it("rejects requests without a valid binding cookie", async () => {
    const { controller, searchServices } = createController();
    const request = { header: () => undefined };

    const error = await callServices(controller, "layanan", request).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw new Error("Bukan AppError");
    expect(error.status).toBe(401);
    expect(error.code).toBe("UNAUTHORIZED");
    expect(searchServices).not.toHaveBeenCalled();
  });
});
