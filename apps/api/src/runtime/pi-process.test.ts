
import { PiProcessManager } from "./pi-process-manager.ts";

const manager = new PiProcessManager();
const processId = "test-session-1";

async function main() {
  console.log("Starting Pi process...");

  manager.start(processId);

  // Listen for incoming messages from Pi.
  const unsubscribe = manager.subscribe(processId, (message) => {
    console.log("Pi message:", JSON.stringify(message, null, 2));
  });

  // Give Pi a moment to initialize before sending the command.
  await Bun.sleep(1000);

  console.log("Sending get_state command...");

  manager.send(processId, {
    id: "test-1",
    type: "get_state",
  });

  // Wait for the response to arrive.
  await Bun.sleep(3000);

  const messages = manager.getMessages(processId);

  const response = messages.find(
    (message) =>
      message.id === "test-1" &&
      message.type === "response",
  );

  if (!response) {
    console.error("Pi RPC test failed: No response received.");
  } else {
    console.log("Pi RPC test passed!");
  }

  console.log("Total messages received:", messages.length);

  unsubscribe();
  manager.stop(processId);
}

main().catch((error) => {
  console.error("Integration test failed:", error);
  manager.stopAll();
  process.exitCode = 1;
});
