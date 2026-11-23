import { isAppExecutable } from "../lib/appExecutable.js";

// El ejecutable de quien posee org.knivchit.App debe llamarse «knivchit» (sin « (deleted)»).
// Igual que el lado Rust (exe_name_of): se compara por NOMBRE, límite conocido REN-08/FIN-03.
const cases = [
  ["/tmp/.mount_x/usr/bin/knivchit", true],
  ["/usr/bin/knivchit", true],
  ["/usr/bin/gjs", false],
  ["/home/u/knivchit-fake", false],
  ["/x/knivchit (deleted)", false],
  ["/x/Knivchit", false],
  ["", false],
  [null, false],
  [undefined, false],
];
for (const [path, expected] of cases) {
  const got = isAppExecutable(path);
  if (got !== expected) {
    printerr(`FAIL: isAppExecutable(${JSON.stringify(path)}) = ${got}, esperaba ${expected}`);
    imports.system.exit(1);
  }
}
print("PASS: isAppExecutable reconoce solo el ejecutable «knivchit»");
