import { tool } from "ai";
import type { Tool, ToolSet } from "ai";
import { z } from "zod";
import { WorkspaceError } from "./workspace/errors.js";
import type { Workspace } from "./workspace/workspace.js";

/** Scalar, non-content description of a tool call, safe to keep in execution history. */
export type ToolSummary = Readonly<Record<string, string | number | boolean>>;

export interface RegisteredTool {
  readonly tool: Tool;
  /** Called with validated input. Must not include file contents or free text. */
  readonly summarize?: (input: never) => ToolSummary;
}

/** An explicit registry. Only tools listed here can be called. */
export type ToolRegistry = Readonly<Record<string, RegisteredTool>>;

export function registryToToolSet(registry: ToolRegistry): ToolSet {
  return Object.fromEntries(Object.entries(registry).map(([name, entry]) => [name, entry.tool]));
}

const path = z.string().min(1).max(200);
const MAX_TEXT = 8_000;

export const WORKSPACE_TOOL_NAMES = [
  "list_files",
  "read_file",
  "search_files",
  "apply_patch",
] as const;

const listFilesInput = z.strictObject({
  path: path
    .optional()
    .describe('Directory to list, relative to the project root. Defaults to ".".'),
  recursive: z.boolean().optional().describe("List nested directories too."),
});

const readFileInput = z.strictObject({
  path,
  startLine: z.number().int().min(1).max(100_000).optional(),
  endLine: z.number().int().min(1).max(100_000).optional(),
});

const searchFilesInput = z.strictObject({
  query: z
    .string()
    .min(1)
    .max(100)
    .describe("Literal text to search for. Not a regular expression."),
  path: path.optional().describe('Directory to search in. Defaults to ".".'),
  caseSensitive: z.boolean().optional(),
  maxResults: z.number().int().min(1).max(50).optional(),
});

const applyPatchInput = z.strictObject({
  path,
  edits: z
    .array(
      z.strictObject({
        oldText: z
          .string()
          .min(1)
          .max(MAX_TEXT)
          .describe("Exact text to replace. Must occur exactly once."),
        newText: z.string().max(MAX_TEXT),
      }),
    )
    .min(1)
    .max(10)
    .optional()
    .describe("Replacements for an existing file."),
  newFileContent: z
    .string()
    .max(MAX_TEXT * 4)
    .optional()
    .describe("Full content for a new file. The file must not exist."),
});

/**
 * Builds the four workspace tools. They operate only on the given workspace, return relative
 * paths only, and surface failures as WorkspaceError messages that are safe to show the model.
 */
export function createWorkspaceRegistry(workspace: Workspace): ToolRegistry {
  return {
    list_files: {
      tool: tool({
        description: "List files and directories inside the project.",
        inputSchema: listFilesInput,
        execute: async (input, { abortSignal }) =>
          workspace.list(input.path ?? ".", input.recursive ?? false, abortSignal),
      }),
      summarize: (input: z.infer<typeof listFilesInput>) => ({
        path: input.path ?? ".",
        recursive: input.recursive ?? false,
      }),
    },
    read_file: {
      tool: tool({
        description: "Read a text file from the project, optionally a line range.",
        inputSchema: readFileInput,
        execute: async (input, { abortSignal }) =>
          workspace.read(
            input.path,
            {
              ...(input.startLine !== undefined ? { startLine: input.startLine } : {}),
              ...(input.endLine !== undefined ? { endLine: input.endLine } : {}),
            },
            abortSignal,
          ),
      }),
      summarize: (input: z.infer<typeof readFileInput>) => ({ path: input.path }),
    },
    search_files: {
      tool: tool({
        description: "Search project files for literal text. Returns matching lines.",
        inputSchema: searchFilesInput,
        execute: async (input, { abortSignal }) =>
          workspace.search(
            input.query,
            {
              ...(input.path !== undefined ? { path: input.path } : {}),
              ...(input.caseSensitive !== undefined ? { caseSensitive: input.caseSensitive } : {}),
              ...(input.maxResults !== undefined ? { maxResults: input.maxResults } : {}),
            },
            abortSignal,
          ),
      }),
      summarize: (input: z.infer<typeof searchFilesInput>) => ({
        path: input.path ?? ".",
        queryLength: input.query.length,
      }),
    },
    apply_patch: {
      tool: tool({
        description:
          "Edit an existing file with exact-match replacements (edits), or create a new file (newFileContent). Provide exactly one of the two.",
        inputSchema: applyPatchInput,
        execute: async (input, { abortSignal }) =>
          workspace.patch(
            input.path,
            {
              ...(input.edits !== undefined ? { edits: input.edits } : {}),
              ...(input.newFileContent !== undefined
                ? { newFileContent: input.newFileContent }
                : {}),
            },
            abortSignal,
          ),
      }),
      summarize: (input: z.infer<typeof applyPatchInput>) => ({
        path: input.path,
        edits: input.edits?.length ?? 0,
        createsFile: input.newFileContent !== undefined,
      }),
    },
  };
}

/** Error code carried by a failed tool call, for execution history. */
export function toolErrorCode(error: unknown): string {
  return error instanceof WorkspaceError ? error.code : "unexpected";
}
