import { createFilesConnector } from "@mixto/connector-files";
import { createConnectorRegistry } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { sampleConnectorId } from "./connector";

describe("the connector of the sample", () => {
  it("is the installed one that takes a CSV and asks for nothing", () => {
    const registry = createConnectorRegistry();
    expect(sampleConnectorId(registry)).toBeUndefined();
    const files = createFilesConnector();
    registry.register(files);
    expect(sampleConnectorId(registry)).toBe(files.manifest.id);
  });
});
