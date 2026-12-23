import { z } from "zod";
export function registerCandidateReviewTools(server, runner) {
  const tools = [
    {
      name: "prepare_candidate_review",
      description:
        "Prepare topic candidates from one YouTube video using the configured LLM and Jev. Returns saved progress. No video is rendered. For an explicit retry, use a new requestId.",
      shape: { url: z.string().min(1).max(2048), requestId: z.string().uuid() },
      call: (args) => runner.prepare(args),
    },
    {
      name: "retry_candidate_review",
      description:
        "Only after explicit user approval, retry a timed-out candidate drafting attempt using its saved transcript and a new request ID. This may incur costs. Get the original review first.",
      shape: { reviewId: z.string().uuid(), requestId: z.string().uuid() },
      call: (args) => runner.retry(args),
    },
    {
      name: "get_candidate_review",
      description:
        "Read saved topic candidates, evidence, question definitions, raw Jev answers, and progress. Does not repeat processing.",
      shape: { reviewId: z.string().uuid() },
      call: (args) => runner.get(args),
    },
    {
      name: "select_candidate_review",
      description:
        "Save the topic the user explicitly chose from this exact review. Does not write a script or render a video.",
      shape: {
        reviewId: z.string().uuid(),
        reviewHash: z.string().min(1).max(100),
        candidateId: z.string().min(1).max(120),
      },
      call: (args) => runner.select(args),
    },
  ];
  for (const { name, description, shape, call } of tools)
    server.registerTool(
      name,
      { description, inputSchema: z.strictObject(shape) },
      async (args) => {
        try {
          const result = await call(args);
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: { contractVersion: 1, ...result },
          };
        } catch {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Candidate review could not complete this action. Check configuration, review identity, and saved progress.",
              },
            ],
          };
        }
      },
    );
}
