import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { createServer } from "node:http";

export function hostIdentity(status) {
  const self = status?.Self;
  const hostname = self?.DNSName?.toLowerCase().replace(/\.$/, "");
  const owner = status?.User?.[self?.UserID]?.LoginName;
  if (status?.BackendState !== "Running" || status.CurrentTailnet?.MagicDNSEnabled === false ||
      !self?.UserID || self.Online === false || self.Tags?.length ||
      !/^(?:[a-z0-9-]+\.)+ts\.net$/.test(hostname || "") ||
      typeof owner !== "string" || !/^[\x21-\x7e]+$/.test(owner) || owner.includes(",")) {
    throw new Error("Connect Tailscale on this computer with a personal, untagged account and enable MagicDNS.");
  }
  return { hostname, owner };
}

// Serve replaces client-supplied identity headers. This trust boundary requires
// a loopback listener on a computer whose other local users/processes we trust.
export function allowPrivateRequest(req, { hostname, owner }) {
  const { host, origin } = req.headers;
  if (!hostname || !owner || req.socket.remoteAddress !== "127.0.0.1" ||
      req.headers["tailscale-user-login"] !== owner) return false;
  const localTarget = "127.0.0.1:" + req.socket.localPort;
  if (host !== hostname && host !== hostname + ":443" && host !== localTarget) return false;
  if (origin !== undefined) return origin === "https://" + hostname;
  return req.method === "GET" || req.method === "HEAD";
}

export function privateServer(app, identity) {
  return createServer((req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (!allowPrivateRequest(req, identity)) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Access denied. Connect with the CardVault host's Tailscale account.");
      return;
    }
    // Keep one shared owner rate limit without trusting arbitrary forwarded IPs.
    delete req.headers["x-forwarded-for"];
    delete req.headers.forwarded;
    app(req, res);
  });
}

export function selectDatabase({ home, repo, configured, initialize = false, desktop = [] }) {
  const target = join(home, "CardVault", "data", "cardvault.db");
  const db = configured || target;
  if (!isAbsolute(db)) throw new Error("Use an absolute database path.");
  for (const dir of ["public", "dist"]) {
    const folder = join(repo, dir);
    if (!existsSync(folder)) continue;
    let ancestor = db;
    while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) ancestor = dirname(ancestor);
    const path = relative(realpathSync(folder), realpathSync(ancestor));
    if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)) {
      throw new Error("Keep the collection outside public and dist.");
    }
  }
  if (initialize) {
    if (configured || [join(repo, "data", "cardvault.db"), ...desktop].some(p => existsSync(p)) ||
        (existsSync(dirname(target)) && readdirSync(dirname(target)).length)) {
      throw new Error("Found existing CardVault data or a configured path. Stop and back up your collection first. See docs/Private-Hosting.md.");
    }
    return target;
  }
  if (!existsSync(db) || !statSync(db).isFile() || statSync(db).size === 0) {
    throw new Error("No existing collection at " + db + ". Check the full database path. Use npm run host -- --new only for an empty collection.");
  }
  return db;
}

export function checkPinnedHost(saved, current) {
  if (saved === undefined) return;
  if (!saved || ["owner", "hostname", "database"].some(field => saved[field] !== current[field])) {
    throw new Error("This host was set up for another account, address or database. Check your sign-in and docs/Private-Hosting.md before switching.");
  }
}

export function assertUnusedServe(config) {
  if (config && Object.values(config).some(value => value && (typeof value !== "object" || Object.keys(value).length))) {
    throw new Error("Tailscale Serve or Funnel is already configured. Leave that service intact and use a dedicated host.");
  }
}
