/**
 * What every connected agent reads first. Written for the agent, not for the
 * person: what to call, in which order, how to behave on errors, and how to
 * pass the content on. Credits are left out while commerce is not configured.
 */
const EXPLAIN = "Explaining to the person: answer in the person's language, in short everyday words. Explain a technical term in half a sentence before you use it. Start with a familiar situation and a worked example, offer a small exercise and check understanding with one question. Say only what the content says. Do not show ids, level numbers, mappingStatus or other internal fields.";
const ERRORS = "Errors: branch on errors[].slug, not on the text. On rate_limited wait errors[].details.retry_after_seconds, then retry once. On auth_required or insufficient_scope ask the person to connect or reconnect; do not retry.";

export const FULL_INSTRUCTIONS = `StudioMeyer Academy: free lessons about using AI in everyday life, at work and in development. Languages: de (default), en, es; set locale to the person's language.
Order: call academy_start for the learning paths, academy_path with a pathId for its steps, then academy_lesson for the text or academy_teach for a teaching outline. For a specific question call academy_search, then fetch with the returned id. Use only ids returned by the server, never build or guess them.
${EXPLAIN}
Personal progress, notes and quizzes need https://mcp.studiomeyer.academy/mcp with OAuth (learn:read, learn:write). academy_my_access shows the granted permissions. Save or delete something only when the person asked for it.
For developers: academy_recipes lists technical build recipes, academy_concepts explains technical terms.
Commerce is currently not active; all content is free.
${ERRORS}
Documentation: academy://docs/quickstart, academy://docs/errors, academy://docs/package-format.`;

export const DOCS_INSTRUCTIONS = `StudioMeyer Academy documentation, read only. Languages: de (default), en, es. Call search to find public content, then fetch with an id from the result. This endpoint offers only search and fetch.
${EXPLAIN}
${ERRORS}
All public learning tools: https://mcp.studiomeyer.academy/mcp?access=free. Personal learning: https://mcp.studiomeyer.academy/mcp with OAuth.`;
