import { describe, expect, test } from "bun:test";
import { PiProcessManager } from "./pi-process-manager";

describe("PiProcessManager", () => {
  test("starts Pi and receives an RPC response", async () => {
    const manager = new PiProcessManager();
    const processId = crypto.randomUUID();

    try {
      await manager.start(processId, {
        cwd: process.cwd(),
      });

      const response = await manager.sendAndWait(processId, {
        type: "get_state",
      });

      expect(response).toBeDefined();
      expect(response.type).toBe("response");
      expect(response.success).toBe(true);
    } finally {
      await manager.stop(processId);
    }
  });
});