import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { GitHubHandler } from "./github-handler";
import { registerTools } from "./tools";
import type { Props } from "./utils";

function createServer() {
	const server = new McpServer({ name: "Garmin MCP (read-only)", version: "1.1.0" });
	const props = getMcpAuthContext()?.props as Props | undefined;

	// Second line of defence: no tools unless the token belongs to the allowed GitHub user.
	if (!props || props.login.toLowerCase() !== env.ALLOWED_GITHUB_LOGIN.trim().toLowerCase()) {
		return server;
	}

	registerTools(server, env);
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
