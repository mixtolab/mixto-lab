/**
 * El contrato de herramienta de los agentes (ADR 0258): lo que declara cada una, el registro, cómo
 * se ejecuta una llamada y la suite que toda herramienta pasa.
 */
export * from "./manifest";
export * from "./names";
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
