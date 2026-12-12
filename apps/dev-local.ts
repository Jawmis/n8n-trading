import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { resolve } from "node:path";

const appDir = import.meta.dir;
const composeArgs = ["compose", "-f", resolve(appDir, "local-paper-compose.yml")];
const envPath = resolve(appDir, ".env.local");
const children: ReturnType<typeof spawn>[] = [];

function portIsFree(port: number) {
  return new Promise<boolean>((resolvePromise) => {
    const server = createServer();
    server.once("error", () => resolvePromise(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolvePromise(true)));
  });
}

async function choosePort(preferred: string, reserved: Set<number>) {
  const start = Number(preferred);
  if (!Number.isInteger(start) || start < 1 || start > 65_535) throw new Error(`Invalid local port: ${preferred}`);
  for (let port = start; port <= 65_535; port++) {
    if (!reserved.has(port) && await portIsFree(port)) return port;
  }
  throw new Error(`No free local port found starting at ${start}`);
}

function run(command: string, args: string[], options: { cwd?: string; input?: string; inherit?: boolean } = {}) {
  return new Promise<string>((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: options.cwd ?? appDir, env: process.env, stdio: options.inherit ? "inherit" : ["pipe", "pipe", "pipe"] });
    let output = "";
    child.stdout?.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr?.on("data", (chunk) => { output += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolvePromise(output.trim()) : reject(new Error(`${command} ${args.join(" ")} failed (${code}): ${output.slice(-1200)}`)));
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

function compose(args: string[], options: { input?: string; inherit?: boolean } = {}) {
  return run("docker", [...composeArgs, ...args], options);
}

async function ensureEnv() {
  let current = "";
  try { current = await readFile(envPath, "utf8"); } catch { /* First local run. */ }
  const values = new Map(current.split(/\r?\n/).filter(Boolean).map((line) => {
    const separator = line.indexOf("=");
    return separator > 0 ? [line.slice(0, separator), line.slice(separator + 1)] as const : ["", ""] as const;
  }));
  const defaults: Record<string, string> = {
    MONGO_URL: "mongodb://127.0.0.1:27017/trading?replicaSet=rs0",
    JWT_SECRET: randomBytes(48).toString("base64url"),
    CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    SIGNUP_INVITATION_CODE: randomBytes(12).toString("hex"),
    PORT: "3000",
    EXECUTOR_HEALTH_PORT: "3001",
    HOST: "127.0.0.1",
    EXECUTOR_HEALTH_HOST: "127.0.0.1",
    VITE_PORT: "5173",
    CLIENT_URL: "http://127.0.0.1:5173",
    TRADING_MODE: "paper",
    LIVE_TRADING_ENABLED: "false",
    PAPER_STARTING_BALANCE_USD: "10000",
    PAPER_TAKER_FEE_BPS: "80",
    PAPER_EXTRA_SLIPPAGE_BPS: "10",
    PRICE_FEED_MAX_AGE_MS: "10000",
    MAX_ORDER_QUANTITY: "10",
    MAX_ORDER_NOTIONAL: "1000000",
    VITE_API_URL: "http://127.0.0.1:3000",
  };
  for (const [key, value] of Object.entries(defaults)) if (!values.has(key)) values.set(key, value);
  const reservedPorts = new Set<number>();
  for (const key of ["PORT", "EXECUTOR_HEALTH_PORT", "VITE_PORT"]) {
    const selected = await choosePort(values.get(key)!, reservedPorts);
    reservedPorts.add(selected);
    values.set(key, String(selected));
  }
  values.set("CLIENT_URL", `http://127.0.0.1:${values.get("VITE_PORT")}`);
  values.set("VITE_API_URL", `http://127.0.0.1:${values.get("PORT")}`);
  await writeFile(envPath, `${[...values].filter(([key]) => key).map(([key, value]) => `${key}=${value}`).join("\n")}\n`, { mode: 0o600 });
  for (const [key, value] of values) if (key) process.env[key] = value;
  if (process.env.TRADING_MODE !== "paper" || process.env.LIVE_TRADING_ENABLED !== "false") {
    throw new Error("Local runner requires TRADING_MODE=paper and LIVE_TRADING_ENABLED=false");
  }
  console.log(`Local signup invitation code: ${values.get("SIGNUP_INVITATION_CODE")}`);
}

async function startMongo() {
  await compose(["up", "-d", "mongo"], { inherit: true });
  const deadline = Date.now() + 60_000;
  let mongoReady = false;
  while (Date.now() < deadline) {
    try { await compose(["exec", "-T", "mongo", "mongosh", "--quiet", "--eval", "db.adminCommand({ping:1}).ok"]); mongoReady = true; break; }
    catch { await Bun.sleep(1000); }
  }
  if (!mongoReady) throw new Error("MongoDB did not become ready within 60 seconds");
  const init = "try { rs.status() } catch (e) { rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}) }";
  await compose(["exec", "-T", "mongo", "mongosh", "--quiet", "--eval", init]);
  const primaryCheck = "db.hello().isWritablePrimary";
  const readyDeadline = Date.now() + 60_000;
  while (Date.now() < readyDeadline) {
    try {
      const output = await compose(["exec", "-T", "mongo", "mongosh", "--quiet", "--eval", primaryCheck]);
      if (output.endsWith("true")) return;
    } catch { /* Replica set election still in progress. */ }
    await Bun.sleep(1000);
  }
  throw new Error("MongoDB replica set did not become primary within 60 seconds");
}

function startProcess(command: string, args: string[], cwd: string) {
  const child = spawn(command, args, { cwd, env: process.env, stdio: "inherit", detached: process.platform !== "win32" });
  children.push(child);
  child.on("exit", (code) => {
    if (!stopping) void stop(code ?? 1);
  });
}

let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch { child.kill("SIGTERM"); }
  }
  await Promise.all(children.map((child) => new Promise<void>((resolvePromise) => {
    if (child.exitCode !== null) resolvePromise();
    else child.once("exit", () => resolvePromise());
  })));
  process.exit(code);
}

async function backup() {
  await mkdir(resolve(appDir, ".local-paper/backups"), { recursive: true });
  const dump = `const names=db.getCollectionNames(); const out={format:'mongo-shell-ejson-v1',database:db.getName(),collections:names.map(name=>({name,documents:db.getCollection(name).find().toArray(),indexes:db.getCollection(name).getIndexes().filter(i=>i.name!=='_id_')}))}; print(EJSON.stringify(out));`;
  const content = await compose(["exec", "-T", "mongo", "mongosh", "--quiet", "--eval", dump]);
  const file = resolve(appDir, `.local-paper/backups/paper-${new Date().toISOString().replaceAll(":", "-")}.ejson`);
  await writeFile(file, `${content}\n`, { mode: 0o600 });
  console.log(`Saved MongoDB backup: ${file}`);
}

async function restore(file?: string) {
  if (process.argv[4] !== "--confirm") throw new Error("Restore replaces the local trading database. Repeat as: bun dev-local.ts restore <backup.ejson> --confirm");
  if (!file) throw new Error("Provide a backup .ejson file");
  const content = await readFile(resolve(file), "utf8");
  const script = `const backup=EJSON.parse(${JSON.stringify(content.trim())}); if(backup.format!=='mongo-shell-ejson-v1'||backup.database!=='trading') throw new Error('Invalid backup'); db.dropDatabase(); for(const c of backup.collections){const col=db.getCollection(c.name); if(c.documents.length) col.insertMany(c.documents); for(const i of c.indexes) col.createIndex(i.key,{name:i.name,unique:i.unique===true,sparse:i.sparse===true,expireAfterSeconds:i.expireAfterSeconds,partialFilterExpression:i.partialFilterExpression});} print('Restored '+backup.collections.length+' collections');`;
  await compose(["exec", "-T", "mongo", "mongosh", "--quiet", "--eval", script], { inherit: true });
}

const command = process.argv[2] ?? "start";
if (command === "start") {
  await ensureEnv();
  await startMongo();
  process.env.MONGO_URL ||= "mongodb://127.0.0.1:27017/trading?replicaSet=rs0";
  console.log(`Starting local paper trading: API http://127.0.0.1:${process.env.PORT}, client http://127.0.0.1:${process.env.VITE_PORT}, executor health :${process.env.EXECUTOR_HEALTH_PORT}, MongoDB replica set :27017.`);
  startProcess("bun", ["--watch", "backend/index.ts"], appDir);
  startProcess("bun", ["--watch", "executor/index.ts"], appDir);
  startProcess("bun", ["run", "dev", "--", "--host", "127.0.0.1", "--port", process.env.VITE_PORT!, "--strictPort"], resolve(appDir, "client"));
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
} else if (command === "stop") {
  await compose(["down"], { inherit: true });
} else if (command === "backup") {
  await backup();
} else if (command === "restore") {
  await restore(process.argv[3]);
} else {
  throw new Error("Usage: bun dev-local.ts [start|stop|backup|restore <file> --confirm]");
}
