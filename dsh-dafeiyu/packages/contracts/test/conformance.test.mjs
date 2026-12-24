import {
  InMemoryArchiveReferenceFake, InMemorySchedulerReferenceFake, InMemoryMemoryReferenceFake,
  InMemoryLedgerReferenceFake, InMemoryOwnerChatBridgeReferenceFake,
  runArchiveContractSuite, runSchedulerContractSuite, runMemoryContractSuite,
  runLedgerContractSuite, runOwnerChatBridgeContractSuite,
} from "@dafeiyu/contracts/testing";

runArchiveContractSuite(({ clock, seed }) => new InMemoryArchiveReferenceFake({ clock, ...seed }));
runSchedulerContractSuite(ctx => new InMemorySchedulerReferenceFake(ctx));
runMemoryContractSuite(async ctx => {
  const old = new InMemoryMemoryReferenceFake({ state_db: ctx.state_db, active_bank: ctx.legacy_banks[0] });
  await old.upsertCuratedDocument(ctx.legacy_document);
  return new InMemoryMemoryReferenceFake(ctx);
});
runLedgerContractSuite(ctx => new InMemoryLedgerReferenceFake(ctx));
runOwnerChatBridgeContractSuite(() => new InMemoryOwnerChatBridgeReferenceFake());
