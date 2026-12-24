import { runLedgerContractSuite } from "@dafeiyu/contracts/testing";
import { createBrainService } from "@dafeiyu/brain";
runLedgerContractSuite(({ seed, state_db, clock, directory }) => {
  const { ledger, processor } = createBrainService({
    state_db,
    clock,
    markdown_root: directory,
    llm: {
      invoke() {
        throw Error("Unexpected LLM call");
      },
    },
  });
  state_db.runInTransaction((tx) =>
    processor.commitChangesInTx(tx, {
      matters: [],
      conflicts: [],
      todos: [],
      notifications: [],
      local_views: [],
      pending_memories: [],
      ...seed,
    }),
  );
  return ledger;
});
