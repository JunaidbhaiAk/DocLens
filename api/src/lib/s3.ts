import { S3Client } from "@aws-sdk/client-s3";
import { env } from "../env.js";

export const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  forcePathStyle: env.S3_FORCE_PATH_STYLE,
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  },
  // Attempts include the first one.
  maxAttempts: 3,
  requestHandler: {
    // Storage is on the same network, and a user may be waiting for all three attempts.
    connectionTimeout: 1_000,
    // Until the response headers arrive (an upload is at most MAX_FILE_MB). Without the flag the
    // SDK only warns and keeps waiting.
    requestTimeout: 30_000,
    throwOnRequestTimeout: true,
    // Silence on the socket, which is what ends a download that stalls after its headers.
    socketTimeout: 30_000,
  },
});
