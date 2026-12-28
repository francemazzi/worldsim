import { InMemoryMemoryStore } from "../../src/stores/InMemoryMemoryStore.js";
import { describeMemoryStoreContract } from "../contracts/memoryStoreContract.js";
import { describePersistenceStoreContract } from "../contracts/persistenceStoreContract.js";
import { describeVectorStoreContract } from "../contracts/vectorStoreContract.js";
import { InMemoryPersistenceStore } from "../helpers/InMemoryPersistenceStore.js";
import { InMemoryVectorStore } from "../helpers/InMemoryVectorStore.js";

// The databases go through the same contracts in tests/integration/stores.
describeMemoryStoreContract("InMemoryMemoryStore", async () => new InMemoryMemoryStore());
describeVectorStoreContract("InMemoryVectorStore (test helper)", async () => new InMemoryVectorStore());
describePersistenceStoreContract("InMemoryPersistenceStore (test helper)", async () => new InMemoryPersistenceStore());
