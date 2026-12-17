/**
 * Before any test file runs: the migrated test database is built once and kept as a file the workers load
 * (`@fa/db/testing`, audit O-09), instead of each worker's first file building its own at the same moment.
 */
import { ensureMigratedDataDirFile } from "./packages/db/src/testing";

export default async function setup(): Promise<void> {
  await ensureMigratedDataDirFile();
}
