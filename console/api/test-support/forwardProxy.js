// A minimal forwarding reverse proxy, run as its OWN process by the reverse-proxy sign-in tests.
// It behaves like nginx's `proxy_add_x_forwarded_for`: whatever X-Forwarded-For the client sent is
// kept and the address that actually connected to the proxy is appended on the right.
//   node forwardProxy.js <listenPort> <upstreamPort>
// It prints "listening" once it accepts connections. Not collected by `node --test`.
import http from "node:http";

const [listenPort, upstreamPort] = process.argv.slice(2).map(Number);

const server = http.createServer((req, res) => {
  const peer = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  const prior = req.headers["x-forwarded-for"];
  const headers = { ...req.headers, "x-forwarded-for": prior ? `${prior}, ${peer}` : peer };
  const upstream = http.request({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: req.url, headers }, (up) => {
    res.writeHead(up.statusCode, up.headers);
    up.pipe(res);
  });
  upstream.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(upstream);
});
server.listen(listenPort, "127.0.0.1", () => console.log("listening"));
