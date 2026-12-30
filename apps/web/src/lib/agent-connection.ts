/**
 * What a person pastes into their agent to connect it (ADR 0317). The door speaks MCP over HTTP and
 * the key goes in a header (ADR 0262), so there are only two values: the address and the header.
 */

/** The header the door reads the key from. */
export const agentAuthorization = (key: string): string => `Bearer ${key}`;

/**
 * The block most MCP clients read from their configuration file: a list of servers by name, each
 * one with its address and its headers.
 */
export function agentClientConfig(address: string, key: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        mixto: {
          type: "http",
          url: address,
          headers: { Authorization: agentAuthorization(key) },
        },
      },
    },
    null,
    2,
  );
}
