// Read-only MCP tools for the Garmin Personal API.
// Paths, parameters and range limits follow Garmin's published spec:
// https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { GarminError, garminGet } from "./garmin";

// Workers Free allows 50 external subrequests per request; leave room for token refresh and retries.
const MAX_CHUNKS = 40;

const dateStr = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
	.describe("Date in YYYY-MM-DD");

const rangeSchema = z.object({ startDate: dateStr, endDate: dateStr });
const activityIdSchema = z.object({ activityId: z.number().int().positive() });

const readOnly = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: true,
};

function toUtcDay(s: string): number {
	const [y, m, d] = s.split("-").map(Number);
	const t = Date.UTC(y, m - 1, d);
	const back = new Date(t);
	if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
		throw new Error(`Invalid calendar date: ${s}`);
	}
	return t / 86_400_000;
}

const fromUtcDay = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);

function checkDate(date: string): string {
	toUtcDay(date);
	return date;
}

function checkRange(startDate: string, endDate: string) {
	if (toUtcDay(endDate) < toUtcDay(startDate)) {
		throw new Error("startDate must be on or before endDate");
	}
}

/** For endpoints that return an array and cap the range: query in pieces and concatenate. */
async function chunked(
	startDate: string,
	endDate: string,
	chunkDays: number,
	fetchPart: (from: string, to: string) => Promise<unknown>,
): Promise<unknown[]> {
	checkRange(startDate, endDate);
	const first = toUtcDay(startDate);
	const last = toUtcDay(endDate);
	if (Math.ceil((last - first + 1) / chunkDays) > MAX_CHUNKS) {
		throw new Error(`Date range too large: max ${chunkDays * MAX_CHUNKS} days per call`);
	}
	const out: unknown[] = [];
	// Sequential on purpose: Garmin does not document its rate limits.
	for (let from = first; from <= last; from += chunkDays) {
		const part = await fetchPart(fromUtcDay(from), fromUtcDay(Math.min(from + chunkDays - 1, last)));
		if (part === null) continue; // no data in this piece
		if (!Array.isArray(part)) throw new GarminError("Unexpected response from Garmin");
		out.push(...part);
	}
	return out;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
	try {
		const data = await fn();
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	} catch (e) {
		const msg = e instanceof Error ? e.message : "Unknown error";
		return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
	}
}

export function registerTools(server: McpServer, env: Env) {
	const get = (path: string, query?: Record<string, string | number | undefined>) =>
		garminGet(env, path, query);

	/** Tool without arguments. */
	const plainTool = (name: string, description: string, fn: () => Promise<unknown>) =>
		server.registerTool(
			name,
			{ description, inputSchema: z.object({}), annotations: readOnly },
			async () => run(fn),
		);

	/** Tool taking one calendar date. */
	const dateTool = (name: string, description: string, fn: (date: string) => Promise<unknown>) =>
		server.registerTool(
			name,
			{ description, inputSchema: z.object({ date: dateStr }), annotations: readOnly },
			async ({ date }) => run(async () => fn(checkDate(date))),
		);

	/** Tool taking an inclusive date range. */
	const rangeTool = (
		name: string,
		description: string,
		fn: (startDate: string, endDate: string) => Promise<unknown>,
	) =>
		server.registerTool(
			name,
			{ description, inputSchema: rangeSchema, annotations: readOnly },
			async ({ startDate, endDate }) =>
				run(async () => {
					checkRange(startDate, endDate);
					return fn(startDate, endDate);
				}),
		);

	// --- Activities ---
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
				return get("/activitylist-service/activities/search/activities", {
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
			description: "Get details of a single activity by its numeric activity ID.",
			inputSchema: activityIdSchema,
			annotations: readOnly,
		},
		async ({ activityId }) => run(() => get(`/activity-service/activity/${activityId}`)),
	);

	server.registerTool(
		"get_activity_workouts",
		{
			description: "Get the workouts performed during an activity.",
			inputSchema: activityIdSchema,
			annotations: readOnly,
		},
		async ({ activityId }) => run(() => get(`/activity-service/activity/${activityId}/workouts`)),
	);

	plainTool("get_activity_types", "List all activity types Garmin supports.", () =>
		get("/activity-service/activity/activityTypes/simple"),
	);

	rangeTool("get_wellness_activities", "Wellness activity summaries for a date range.", (s, e) =>
		get(`/wellnessactivity-service/activity/summary/range/${s}/${e}`),
	);

	// --- Sleep and recovery ---
	rangeTool("get_sleep", "Daily sleep summaries for a date range.", (s, e) =>
		chunked(s, e, 31, (startDate, endDate) =>
			get("/sleep-service/sleep/dailySleepSummariesByDate", { startDate, endDate }),
		),
	);

	dateTool("get_sleep_detail", "Detailed sleep data for one day.", (date) =>
		get("/sleep-service/sleep/dailySleep", { date }),
	);

	rangeTool("get_hrv", "Heart rate variability (HRV) daily summaries for a date range.", (s, e) =>
		get(`/hrv-service/hrv/daily/${s}/${e}`),
	);

	dateTool("get_hrv_detail", "Detailed HRV readings for one day.", (date) =>
		get(`/hrv-service/hrv/${date}`),
	);

	rangeTool("get_body_battery", "Daily Body Battery reports for a date range.", (s, e) =>
		chunked(s, e, 31, (startDate, endDate) =>
			get("/wellness-service/wellness/bodyBattery/reports/daily", { startDate, endDate }),
		),
	);

	rangeTool("get_stress", "Daily stress data for a date range.", (s, e) =>
		chunked(s, e, 28, (from, to) => get(`/usersummary-service/stats/stress/daily/${from}/${to}`)),
	);

	dateTool("get_spo2", "Blood oxygen (SpO2) readings for one day.", (date) =>
		get(`/wellness-service/wellness/daily/spo2acclimation/${date}`),
	);

	// --- Daily health ---
	rangeTool(
		"get_daily_summary",
		"Daily wellness summaries (steps, calories, heart rate, etc.) for a date range of up to 1 year.",
		(startDate, endDate) => get("/usersummary-service/v2/dailysummaries", { startDate, endDate }),
	);

	dateTool("get_day_summary", "Full wellness summary for one day.", (calendarDate) =>
		get("/usersummary-service/usersummary/daily", { calendarDate }),
	);

	rangeTool("get_steps", "Daily step counts for a date range.", (s, e) =>
		chunked(s, e, 28, (from, to) => get(`/usersummary-service/stats/steps/daily/${from}/${to}`)),
	);

	rangeTool("get_hydration", "Daily hydration data for a date range.", (s, e) =>
		chunked(s, e, 31, (from, to) =>
			get(`/usersummary-service/stats/hydration/daily/${from}/${to}`),
		),
	);

	dateTool("get_heart_rate", "All-day heart rate data for one day.", (date) =>
		get("/wellness-service/wellness/dailyHeartRate", { date }),
	);

	// --- Fitness and body ---
	server.registerTool(
		"get_vo2max",
		{
			description: "Daily VO2 Max data for a date range.",
			inputSchema: rangeSchema.extend({
				sport: z.string().optional().describe("Optional sport filter"),
			}),
			annotations: readOnly,
		},
		async ({ startDate, endDate, sport }) =>
			run(async () => {
				checkRange(startDate, endDate);
				return get(`/metrics-service/metrics/maxmet/daily/${startDate}/${endDate}`, { sport });
			}),
	);

	dateTool("get_fitness_age", "Latest Fitness Age as of a date.", (date) =>
		get(`/fitnessage-service/fitnessage/v2/${date}`),
	);

	plainTool("get_heart_rate_zones", "Configured heart rate zones.", () =>
		get("/biometric-service/heartRateZones/v2"),
	);

	rangeTool("get_weight_summary", "Daily latest weights and range average.", (s, e) =>
		get(`/weight-service/weight/range/${s}/${e}`),
	);

	rangeTool("get_weight_entries", "Every weight entry in a date range.", (s, e) =>
		chunked(s, e, 364, (from, to) => get(`/weight-service/weight/all/${from}/${to}`)),
	);

	rangeTool("get_weight_goals", "Weight goals in effect during a date range.", (s, e) =>
		get(`/goal-service/goal/user/effective/weightgoal/${s}/${e}`),
	);

	// --- Nutrition, cycle tracking, settings ---
	dateTool("get_nutrition_log", "Food log and nutrition goals for one day.", (date) =>
		get(`/nutrition-service/food/logs/${date}`),
	);

	dateTool("get_menstrual_summary", "Menstrual cycle summary for one day.", (date) =>
		get(`/periodichealth-service/menstrualcycle/summary/${date}`),
	);

	dateTool("get_menstrual_day", "Detailed menstrual cycle day view.", (date) =>
		get(`/periodichealth-service/menstrualcycle/dayview/${date}`),
	);

	plainTool("get_user_settings", "User profile settings (units, locale, etc.).", () =>
		get("/userprofile-service/userprofile/settings"),
	);
}
