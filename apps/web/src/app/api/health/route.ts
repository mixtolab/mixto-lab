import { createLogger } from "@mixto/core";
import { NextResponse } from "next/server";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { checkHealth } from "@/server/health";
import { REQUEST_ID_HEADER } from "@/server/request-guard";
import { getSecretBox } from "@/server/secrets";

// The state is looked at on each call: a response is never saved.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = getConfig();
  const requestId = request.headers.get(REQUEST_ID_HEADER) ?? undefined;
  const logger = createLogger({ level: config.LOG_LEVEL }).child({ requestId });
  const report = await checkHealth({ db: getDb(), secretBox: getSecretBox(), logger });
  return NextResponse.json(report, {
    status: report.status === "ok" ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
