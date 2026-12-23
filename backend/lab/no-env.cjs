// Defense in depth for dependencies which probe a package's env file on import.
// Only the runner's newly created empty.env is available. This never changes files.
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const blocked = (file) =>
  /(^|[\\/])(?:[^\\/]*\.env(?:\..*)?)$/i.test(String(file)) && String(file) !== process.env.DOTENV_CONFIG_PATH;
for (const [obj, method] of [
  [fs, "readFileSync"],
  [fs, "readFile"],
  [fs.promises, "readFile"],
  [fs, "existsSync"],
]) {
  const original = obj[method];
  obj[method] = function (file, ...args) {
    if (!blocked(file)) return original.call(this, file, ...args);
    if (method === "existsSync") return false;
    const error = Object.assign(new Error("Env file disabled in synthetic lab"), { code: "ENOENT" });
    if (method === "readFile" && obj === fs.promises) return Promise.reject(error);
    if (method === "readFile") return args.at(-1)(error);
    throw error;
  };
}
syncBuiltinESMExports();
