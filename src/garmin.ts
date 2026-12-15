// Garmin Personal API client: API key -> access token (cached in KV) -> read-only GETs.
// Sources: developer.garmin.com/gc-developer-program/personal/personal-api (token endpoint)
// and github.com/garmin/connect-personal-api-python (data endpoints, bearer auth, raw-JWT token body).

const BASE_URL = "https://personal.connectapi.garmin.com";
const TOKEN_URL = `${BASE_URL}/personalapitoken-service/personal-api/personal-api-key/token`;
const KV_KEY = "garmin:access_token";
const REFRESH_MARGIN_SEC = 3600; // renew when < 1h left (same as Garmin's Python client)

type CachedToken = { token: string; exp: number };

export class GarminError extends Error {
	constructor(
		message: string,
		public status?: number,
	) {
		super(message);
		this.name = "GarminError";
	}
}

/** Reads the `exp` claim (unix seconds) from a JWT without verifying it. */
function jwtExp(jwt: string): number | null {
	try {
		const payload = jwt.split(".")[1];
		const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
		const json = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
		const exp = JSON.parse(json).exp;
		return typeof exp === "number" ? exp : null;
	} catch {
		return null;
	}
}

async function fetchNewToken(env: Env): Promise<CachedToken> {
	if (!env.GARMIN_API_KEY) throw new GarminError("GARMIN_API_KEY is not configured");
	const res = await fetch(TOKEN_URL, {
		method: "POST",
		headers: { Accept: "*/*", Authorization: `ApiKey ${env.GARMIN_API_KEY}` },
	});
	if (!res.ok) {
		// Never echo the response body verbatim into tool output; status is enough.
		throw new GarminError(
			res.status === 401 || res.status === 403
				? "Garmin rejected the API key (expired or revoked?). Create a new key and update GARMIN_API_KEY."
				: `Garmin token endpoint failed (HTTP ${res.status})`,
			res.status,
		);
	}
	const token = (await res.text()).trim();
	if (!token) throw new GarminError("Garmin token endpoint returned an empty body");
	const now = Math.floor(Date.now() / 1000);
	return { token, exp: jwtExp(token) ?? now + 24 * 3600 };
}

async function getToken(env: Env, forceRefresh = false): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	if (!forceRefresh) {
		const cached = await env.OAUTH_KV.get<CachedToken>(KV_KEY, "json");
		if (cached?.token && cached.exp - now > REFRESH_MARGIN_SEC) return cached.token;
	}
	const fresh = await fetchNewToken(env);
	const ttl = Math.max(60, fresh.exp - now - REFRESH_MARGIN_SEC);
	await env.OAUTH_KV.put(KV_KEY, JSON.stringify(fresh), { expirationTtl: ttl });
	return fresh.token;
}

/** Read-only GET against the Garmin Personal API. Retries once with a new token on 401. */
export async function garminGet(
	env: Env,
	path: string,
	query: Record<string, string | number | undefined> = {},
): Promise<unknown> {
	const url = new URL(path, BASE_URL);
	for (const [k, v] of Object.entries(query)) {
		if (v !== undefined) url.searchParams.set(k, String(v));
	}

	for (let attempt = 0; attempt < 2; attempt++) {
		const token = await getToken(env, attempt > 0);
		const res = await fetch(url, {
			method: "GET",
			headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
		});
		if (res.status === 401 && attempt === 0) {
			await env.OAUTH_KV.delete(KV_KEY);
			continue;
		}
		if (!res.ok) {
			const body = (await res.text()).slice(0, 500);
			throw new GarminError(`Garmin API HTTP ${res.status}: ${body}`, res.status);
		}
		// Some endpoints answer with an empty body (e.g. 204) when there is no data.
		const text = await res.text();
		return text ? JSON.parse(text) : null;
	}
	throw new GarminError("Garmin API unauthorized after token refresh", 401);
}
