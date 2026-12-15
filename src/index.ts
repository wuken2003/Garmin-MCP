import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";
import { GarminError, garminGet } from "./garmin";
import { GitHubHandler } from "./github-handler";
import type { Props } from "./utils";

const dateStr = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
	.describe("Date in YYYY-MM-DD");

const rangeSchema = z.object({
	startDate: dateStr,
	endDate: dateStr,
});

function toUtcDay(s: string): number {
	const [y, m, d] = s.split("-").map(Number);
	const t = Date.UTC(y, m - 1, d);
	const back = new Date(t);
	if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
		throw new Error(`Invalid calendar date: ${s}`);
	}
	return t / 86_400_000;
}

function checkRange(startDate: string, endDate: string) {
	if (toUtcDay(endDate) < toUtcDay(startDate)) {
		throw new Error("startDate must be on or before endDate");
	}
}

// Garmin's sleep range endpoint returns HTTP 400 above 32 days (inclusive), so query in 31-day pieces.
const SLEEP_CHUNK_DAYS = 31;
// Workers Free allows 50 external subrequests per request; leave room for token refresh and retries.
const SLEEP_MAX_CHUNKS = 40;

const fromUtcDay = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);

async function getSleepRange(startDate: string, endDate: string): Promise<unknown[]> {
	checkRange(startDate, endDate);
	const first = toUtcDay(startDate);
	const last = toUtcDay(endDate);
	if (Math.ceil((last - first + 1) / SLEEP_CHUNK_DAYS) > SLEEP_MAX_CHUNKS) {
		throw new Error(`Date range too large: max ${SLEEP_CHUNK_DAYS * SLEEP_MAX_CHUNKS} days per call`);
	}

	const days: unknown[] = [];
	// Sequential on purpose: Garmin does not document its rate limits.
	for (let from = first; from <= last; from += SLEEP_CHUNK_DAYS) {
		const part = await garminGet(env, "/sleep-service/sleep/dailySleepSummariesByDate", {
			startDate: fromUtcDay(from),
			endDate: fromUtcDay(Math.min(from + SLEEP_CHUNK_DAYS - 1, last)),
		});
		if (!Array.isArray(part)) throw new GarminError("Unexpected sleep response from Garmin");
		days.push(...part);
	}
	return days;
}

type ToolResult ={ content: { type: "text"; text: string }[]; isError?: boolean };

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
	try {
		const data = await fn();
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	} catch (e) {
		const msg =
			e instanceof GarminError || e instanceof Error ? e.message : "Unknown error";
		return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
	}
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

function createServer() {
	const server = new McpServer({ name: "Garmin MCP (read-only)", version: "1.0.0" });
	const props = getMcpAuthContext()?.props as Props | undefined;

	// Second line of defence: no tools unless the token belongs to the allowed GitHub user.
	if (!props || props.login.toLowerCase() !== env.ALLOWED_GITHUB_LOGIN.trim().toLowerCase()) {
		return server;
	}

	server.registerTool(
		"get_activities",
		{
			description: "List Garmin activities between two dates (inclusive). Paginate with start/limit.",
			inputSchema: rangeSchema.extend({
				start: z.number().int().min(0).default(0).describe("Offset for pagination"),
				limit: z.number().int().min(1).max(100).default(20).describe("Max items (1-100)"),
			}),
			annotations: readOnly,
		},
		async ({ startDate, endDate, start, limit }) =>
			run(async () => {
				checkRange(startDate, endDate);
				return garminGet(env, "/activitylist-service/activities/search/activities", {
					startDate,
					endDate,
					start,
					limit,
				});
			}),
	);

	server.registerTool(
		"get_activity_detail",
		{
			description: "Get details of a single Garmin activity by its numeric activity ID.",
			inputSchema: z.object({ activityId: z.number().int().positive() }),
			annotations: readOnly,
		},
		async ({ activityId }) =>
			run(() => garminGet(env, `/activity-service/activity/${activityId}`)),
	);

	server.registerTool(
		"get_sleep",
		{
			description: "Get daily sleep summaries between two dates (inclusive).",
			inputSchema: rangeSchema,
			annotations: readOnly,
		},
		async ({ startDate, endDate }) => run(() => getSleepRange(startDate, endDate)),
	);

	server.registerTool(
		"get_hrv",
		{
			description: "Get heart rate variability (HRV) daily summaries between two dates (inclusive).",
			inputSchema: rangeSchema,
			annotations: readOnly,
		},
		async ({ startDate, endDate }) =>
			run(async () => {
				checkRange(startDate, endDate);
				return garminGet(env, `/hrv-service/hrv/daily/${startDate}/${endDate}`);
			}),
	);

	server.registerTool(
		"get_daily_summary",
		{
			description: "Get daily wellness summaries (steps, calories, heart rate, etc.) between two dates (inclusive).",
			inputSchema: rangeSchema,
			annotations: readOnly,
		},
		async ({ startDate, endDate }) =>
			run(async () => {
				checkRange(startDate, endDate);
				return garminGet(env, "/usersummary-service/v2/dailysummaries", {
					startDate,
					endDate,
				});
			}),
	);

	return server;
}

const mcpHandler = createMcpHandler(createServer);
const apiHandler = {
	fetch(request: Request, bindings: Env, ctx: ExecutionContext) {
		return mcpHandler(request, bindings, ctx);
	},
} satisfies ExportedHandler<Env>;

export default new OAuthProvider<Env>({
	apiHandler,
	apiRoute: "/mcp",
	authorizeEndpoint: "/authorize",
	clientRegistrationEndpoint: "/register",
	defaultHandler: GitHubHandler as any,
	tokenEndpoint: "/token",
	// The URL MCP clients connect to. Every token is bound to it.
	resourceMetadata: { resource: env.MCP_RESOURCE },
});
