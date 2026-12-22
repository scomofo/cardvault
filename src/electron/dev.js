import concurrently from "concurrently";

// The phone is a camera source. Desktop development should stay on loopback
// even in a checkout configured for the separate HTTPS phone web workflow.
const env = {
  HOST: "127.0.0.1",
  PORT: "3001",
  SSL_KEY_FILE: "",
  SSL_CERT_FILE: "",
  CARDVAULT_API_URL: "http://127.0.0.1:3001",
  CARDVAULT_DEV_URL: "http://127.0.0.1:3000",
};

const { result } = concurrently([
  { name: "vite", command: "vite", env },
  { name: "api", command: "node server.js", env },
  // A protected API returns 401 until sign-in, so wait for its listener.
  { name: "electron", command: "wait-on http://127.0.0.1:3000 tcp:127.0.0.1:3001 && electron .", env },
], { killOthersOn: ["success", "failure"], successCondition: "first" });

result.catch(() => { process.exitCode = 1; });
