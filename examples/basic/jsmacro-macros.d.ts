/**
 * Optional ambient declarations for IDE support only.
 * JSMacro itself never reads or generates `.d.ts` files.
 */
declare module "jsmacro" {
  export function optimize<T>(value: T): T;
  export function json<T>(value: T): string;
  export function match<T, R>(subject: T, patterns: Record<string, () => R>): R;
  export function devOnly<R>(fn: () => R): R | undefined;
  export function html(strings: TemplateStringsArray, ...values: unknown[]): string;
  export function sql(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): {
    text: string;
    values: unknown[];
  };
}
