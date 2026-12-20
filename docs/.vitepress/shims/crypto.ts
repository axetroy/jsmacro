export function createHash() {
  let data = "";
  return {
    update(input: string) {
      data += String(input);
      return this;
    },
    digest() {
      return "playground-hash";
    },
  };
}
export default { createHash };