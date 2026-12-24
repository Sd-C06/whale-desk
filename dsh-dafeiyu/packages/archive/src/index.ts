import type { ArchiveService, ArchiveServiceOptions, PhoneNotificationArchive } from "@dafeiyu/contracts";
import { SqliteArchive } from "./store.js";
import { storage } from "./schema.js";
export { readConversationCatalog } from "./conversation-names.js";

export function createArchiveService(opts: ArchiveServiceOptions): ArchiveService & PhoneNotificationArchive {
  return storage(() => new SqliteArchive(opts));
}
