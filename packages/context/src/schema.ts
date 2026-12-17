import { z } from "zod";

/** Bump when the stored shape of a revision changes. */
export const CONTEXT_SCHEMA_VERSION = 1;

export const CONTEXT_LIMITS = Object.freeze({
  maxContentChars: 8_000,
  maxTags: 8,
  maxSourceRefChars: 200,
  maxQueryChars: 500,
  maxTopK: 20,
});

export const SOURCE_TYPES = ["memory", "documentation", "conversation", "decision"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const PROJECT_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TAG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const SOURCE_REF_PATTERN = /^[A-Za-z0-9._:/#@+-]+$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const timestamp = z
  .string()
  .regex(ISO_UTC)
  .refine((value) => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value, {
    message: "must be a real UTC timestamp",
  });

const id = z.string().regex(ID_PATTERN);
const content = z
  .string()
  .min(1)
  .max(CONTEXT_LIMITS.maxContentChars)
  .refine((value) => value.trim().length > 0 && !value.includes("\0"), {
    message: "must contain text and no NUL characters",
  });

const fields = {
  content,
  sourceType: z.enum(SOURCE_TYPES),
  sourceRef: z.string().min(1).max(CONTEXT_LIMITS.maxSourceRefChars).regex(SOURCE_REF_PATTERN),
  project: z.string().regex(PROJECT_PATTERN),
  tags: z.array(z.string().regex(TAG_PATTERN)).max(CONTEXT_LIMITS.maxTags).optional(),
  validFrom: timestamp.optional(),
  validUntil: timestamp.optional(),
  /** The item that replaces this one. Recorded on a new revision, never by editing an old one. */
  supersededBy: id.optional(),
};

const validityOrdered = (value: {
  validFrom?: string | undefined;
  validUntil?: string | undefined;
}): boolean =>
  value.validFrom === undefined ||
  value.validUntil === undefined ||
  value.validFrom <= value.validUntil;

/** What a caller supplies. Identity, revision numbers and hashes are assigned by `createRevision`. */
export const contextItemInputSchema = z
  .strictObject({ itemId: id.optional(), createdAt: timestamp.optional(), ...fields })
  .refine(validityOrdered, { message: "validFrom must not be after validUntil" });

export type ContextItemInput = z.input<typeof contextItemInputSchema>;

/**
 * One immutable version of a context item. Retrieval scores, ranks and assembly decisions are
 * not part of it: they live in separate retrieval and assembly records.
 */
export const contextRevisionSchema = z
  .strictObject({
    itemId: id,
    revisionId: z.string().regex(/^[A-Za-z0-9._-]{1,64}@[0-9]{1,6}$/),
    revisionNumber: z.number().int().min(1).max(999_999),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    createdAt: timestamp,
    schemaVersion: z.literal(CONTEXT_SCHEMA_VERSION),
    ...fields,
  })
  .refine(validityOrdered, { message: "validFrom must not be after validUntil" });

export type ContextItemRevision = Readonly<Omit<z.output<typeof contextRevisionSchema>, "tags">> & {
  readonly tags: readonly string[];
};
