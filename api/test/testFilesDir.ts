import { tmpdir } from "node:os";
import { join } from "node:path";

/** Scratch folder for test files that are built on disk. */
export const TEST_FILES_DIR = join(tmpdir(), "doclens-test-files");
