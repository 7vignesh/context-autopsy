export { findExportedFunction, parseSource, syntaxErrors } from "./ast.js";
export { VERIFIER_VERSION, bodyRuleSchema, checkSchema, verificationSpecSchema } from "./spec.js";
export type {
  BodyRule,
  Check,
  CheckOutcome,
  CheckResult,
  EvidenceRef,
  Result,
  Verdict,
  VerificationSpec,
} from "./spec.js";
export { buildVerdict, inconclusiveVerdict, verify } from "./verify.js";
export type { Files } from "./verify.js";
