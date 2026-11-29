// Usage: node scripts/serve.js [http-port] [https-port]
//        node scripts/serve.js --http [port]
//        node scripts/serve.js --https [port]
// Serves web/ over HTTP and HTTPS on all interfaces. HTTPS uses a self-signed
// certificate, allowing phones on the same Wi-Fi to use the camera.
import express from "express";
import { createServer as createHttps } from "node:https";
import { createServer as createHttp } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../web/", import.meta.url));
const certDir = fileURLToPath(new URL("../.certs/", import.meta.url));
const httpOnly = process.argv.includes("--http");
const httpsOnly = process.argv.includes("--https");
const ports = process.argv.slice(2).filter((arg) => /^\d+$/.test(arg)).map(Number);
const httpPort = httpOnly ? (ports[0] ?? 9080) : (ports[0] ?? 9080);
const httpsPort = httpsOnly ? (ports[0] ?? 9443) : (ports[1] ?? 9443);
const serveHttp = !httpsOnly;
const serveHttps = !httpOnly;
const key = join(certDir, "key.pem");
const cert = join(certDir, "cert.pem");

if (serveHttps && (!existsSync(key) || !existsSync(cert))) {
  mkdirSync(certDir, { recursive: true });
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365",
    "-subj", "/CN=mapper3d", "-keyout", key, "-out", cert,
  ], { stdio: "ignore" });
}

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set("Cache-Control", "no-cache");
  next();
});
app.use(express.static(root, { index: "index.html", fallthrough: true }));
app.use((req, res) => res.status(404).type("text").send("Not found"));

const addresses = [];
for (const list of Object.values(networkInterfaces())) {
  for (const address of list ?? []) {
    if (address.family === "IPv4" && !address.internal) addresses.push(address.address);
  }
}

function printUrl(protocol, port) {
  for (const address of addresses) {
    console.log(`${protocol}://${address}:${port}/index.html`);
  }
}

if (serveHttp) {
  createHttp(app).listen(httpPort, "0.0.0.0", () => {
    console.log(`HTTP listening on port ${httpPort}`);
    printUrl("http", httpPort);
  });
}

if (serveHttps) {
  createHttps({ key: readFileSync(key), cert: readFileSync(cert) }, app)
    .listen(httpsPort, "0.0.0.0", () => {
      console.log(`HTTPS listening on port ${httpsPort}`);
      printUrl("https", httpsPort);
      console.log("The certificate is self-signed: accept the browser warning once.");
    });
}
