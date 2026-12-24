import { runSchedulerContractSuite } from "@dafeiyu/contracts/testing";
import { createSchedulerService } from "@dafeiyu/scheduler";

runSchedulerContractSuite(createSchedulerService);
