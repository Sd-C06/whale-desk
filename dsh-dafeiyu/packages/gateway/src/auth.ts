import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { assertText, DafeiyuError, invalid } from "@dafeiyu/contracts";

export function bearerGate(owner: string, clawbot: string) {
  assertText(owner, "owner_bearer_token");
  assertText(clawbot, "clawbot_bearer_token");
  if (owner === clawbot) invalid("Expected distinct bearer tokens");
  const ownerHeader = Buffer.from("Bearer " + owner);
  const clawbotHeader = Buffer.from("Bearer " + clawbot);
  return (request: IncomingMessage, path: string) => {
    const expected = path.startsWith("/api/clawbot/") ? clawbotHeader : ownerHeader;
    const header = Buffer.from(request.headers.authorization ?? "");
    if (request.headersDistinct.authorization?.length !== 1 || header.length !== expected.length || !timingSafeEqual(header, expected))
      throw new DafeiyuError("UNAUTHORIZED", "Invalid bearer token", false);
  };
}
