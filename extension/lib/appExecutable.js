// ¿El ejecutable de un proceso es el de Knivchit? Función pura (sin gi://). Se compara por
// NOMBRE, como el lado Rust (exe_name_of): un AppImage corre desde una ruta de montaje variable.
// Límite conocido (REN-08/FIN-03): un binario del mismo usuario llamado «knivchit» pasa.
const APP_EXE_NAME = "knivchit";

export function isAppExecutable(exePath) {
  if (typeof exePath !== "string" || exePath.endsWith(" (deleted)")) return false;
  return exePath.split("/").pop() === APP_EXE_NAME;
}
