// Fails unless every host rejects TLS 1.0/1.1 and accepts TLS 1.2/1.3.
import tls from "node:tls";

const hosts = process.argv.slice(2);
if (hosts.length === 0) hosts.push("trydevin.ai", "www.trydevin.ai");

const expected = { TLSv1: false, "TLSv1.1": false, "TLSv1.2": true, "TLSv1.3": true };

// Resolves "accepted", "rejected" (the server refused), or "inconclusive" (local or network error).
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
    let tcpConnected = false;
    socket.once("connect", () => {
      tcpConnected = true;
    });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once("secureConnect", () =>
      done(socket.getProtocol() === version ? "accepted" : "rejected"),
    );
    socket.once("error", (error) => {
      const refusedByServer =
        tcpConnected && (/_ALERT_/.test(error.code ?? "") || error.code === "ECONNRESET");
      done(refusedByServer ? "rejected" : `inconclusive (${error.code ?? error.message})`);
    });
    socket.once("timeout", () => done("inconclusive (timeout)"));
  });
}

let failed = false;
for (const host of hosts) {
  for (const [version, shouldConnect] of Object.entries(expected)) {
    const result = await handshake(host, version);
    const ok = result === (shouldConnect ? "accepted" : "rejected");
    if (!ok) failed = true;
    console.log(`${ok ? "ok  " : "FAIL"} ${host} ${version}: ${result}`);
  }
}
process.exit(failed ? 1 : 0);
