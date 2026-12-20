export function existsSync(): boolean {
  return false;
}
export function readFileSync(): string {
  return "";
}
export function statSync(): { isFile: () => boolean } {
  return { isFile: () => false };
}
export function mkdirSync(): void {}
export function writeFileSync(): void {}
export function unlinkSync(): void {}
export function readdirSync(): string[] {
  return [];
}
export default { existsSync, readFileSync, statSync, mkdirSync, writeFileSync, unlinkSync, readdirSync };