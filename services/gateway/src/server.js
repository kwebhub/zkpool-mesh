import { buildServer } from "./app.js";

const PORT = Number(process.env.GATEWAY_PORT || 4000);
const HOST = process.env.GATEWAY_HOST || "0.0.0.0";

const server = buildServer({ logger: true });

server.listen(PORT, HOST, () => {
  console.log(
    JSON.stringify({
      level: "info",
      msg: "zkpool-gateway listening",
      host: HOST,
      port: PORT,
      upstreams: {
        backend: process.env.GATEWAY_BACKEND_URL || process.env.BACKEND_URL || "http://127.0.0.1:4001",
        prover: process.env.GATEWAY_PROVER_URL || process.env.PROVER_URL || "http://127.0.0.1:4002",
        merkle: process.env.GATEWAY_MERKLE_URL || process.env.MERKLE_URL || "http://127.0.0.1:4003",
      },
    })
  );
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
