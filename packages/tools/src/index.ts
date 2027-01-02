/**
 * The agents' tool contract (ADR 0258): what each one declares, the registry, how a call is run and
 * the suite every tool passes.
 */

export { closestNames } from "@mixto/core/close-names";
export * from "./manifest";
export * from "./registry";
export {
  isRejection,
  okReplySchema,
  TOOL_MAX_ERROR_BYTES,
  TOOL_REPLY_NOTICE,
  type ToolCut,
  type ToolErrorOptions,
  type ToolReply,
  type ToolReplyError,
  toolError,
} from "./reply";
export * from "./run";
export * from "./suite";
