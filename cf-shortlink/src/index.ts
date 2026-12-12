const TARGET_ORIGIN = "https://first-takbir-forty-days.first-takbir-app.workers.dev";

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const target = `${TARGET_ORIGIN}${url.pathname}${url.search}`;
		return Response.redirect(target, 302);
	},
} satisfies ExportedHandler;
