// Fails unless every host rejects TLS 1.0/1.1 and accepts TLS 1.2/1.3.
import tls from "node:tls";

const hosts = process.argv.slice(2);
if (hosts.length === 0) hosts.push("trydevin.ai", "www.trydevin.ai");

const expected = { TLSv1: false, "TLSv1.1": false, "TLSv1.2": true, "TLSv1.3": true };

function handshake(host, version) {
  return new Promise((resolve) => {
    const socket = tls.connect({
      host,
      port: 443,
      servername: host,
      minVersion: version,
      maxVersion: version,
      ciphers: "DEFAULT:@SECLEVEL=0",
      timeout: 10_000,
    });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("secureConnect", () => done(socket.getProtocol() === version));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}

let failed = false;
for (const host of hosts) {
  for (const [version, shouldConnect] of Object.entries(expected)) {
    const connected = await handshake(host, version);
    const ok = connected === shouldConnect;
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${host} ${version}: ${connected ? "accepted" : "rejected"}`);
  }
}
process.exit(failed ? 1 : 0);
