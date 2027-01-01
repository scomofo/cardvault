import { resolve } from "node:path";
import { restoreSnapshot } from "../src/server/services/backups.js";

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error("Usage: npm run restore:backup -- <snapshot-folder> <new-folder>");
  process.exitCode = 1;
} else {
  try {
    const path = await restoreSnapshot(resolve(input), resolve(output));
    console.log("Verified database and photos restored to", path);
    console.log("Stop CardVault before switching CARDVAULT_DB_PATH to the restored database.");
  } catch (error) {
    console.error("Recovery stopped.", error.message);
    process.exitCode = 1;
  }
}
