import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import multer from "multer";
import { env } from "../env.js";

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, tmpdir());
  },
  filename: (_req, _file, cb) => {
    cb(null, `doclens-${randomUUID()}`);
  },
});

export const uploadSingleFile = multer({
  storage,
  limits: {
    fileSize: env.MAX_FILE_MB * 1024 * 1024,
    files: 1,
  },
}).single("file");
